/**
 * No runtime-imported prompt file may contain an HTML comment opener or closer.
 *
 * Every agentic workflow hands its Markdown body to the agent through `{{#runtime-import …}}`
 * (compiled into `GH_AW_PROMPT_CONTENT_000N` in the lock). gh-aw's `runtime_import.cjs` (v0.92.0)
 * drops the frontmatter and then removes `/<!--[\s\S]*?-->/g` until nothing changes, ignoring code
 * fences and backticks. Prose that quotes an opener therefore deletes everything up to the next
 * closer, and a quoted full marker vanishes from its sentence, so the agent gets a cut prompt.
 *
 * The prompt tests that read a workflow's `.md` source cannot see this: they read the file, not
 * what the agent receives. This test walks every lock's runtime imports (and the imports nested in
 * them) the way gh-aw resolves them and fails on any opener or closer left in the imported text.
 * See `.github/aw/README.md` → *Prompt bodies: no HTML comment markers*.
 *
 * Out of scope on purpose: `safe-outputs.threat-detection.prompt` lives in the frontmatter, which
 * runtime-import drops, and gh-aw passes it to the detector raw, so its literal marker is fine.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../../..');
const workflowsDir = path.join(repoRoot, '.github/workflows');

const OPENER = '<' + '!--';
const CLOSER = '--' + '>';

/** The macro as the compiler writes it into a lock. */
const LOCK_IMPORT = /\{\{#runtime-import(\?)?\s+([^\s}]+)\s*\}\}/g;
/** gh-aw `runtime_import.cjs` (v0.92.0): the deprecated body-level form it rewrites first. */
const DEPRECATED_IMPORT = /\{\{#import(\?)?(?:[ \t]+|[ \t]*:[ \t]*)([^{}]+?)\}\}/g;
/** gh-aw `runtime_import.cjs` (v0.92.0): the macro it then expands, recursively. */
const NESTED_IMPORT = /\{\{#runtime-import(\?)?[ \t]+([^}]+?)\}\}/g;

const EXPLANATION = [
  `gh-aw's runtime-import removes everything between \`${OPENER}\` and the next \`${CLOSER}\``,
  '(code fences and backticks included) before the agent sees the prompt. Describe the marker in',
  "words instead, e.g. 'the `gha-x` HTML comment marker' or '`<!` immediately followed by `--`'.",
  'See `.github/aw/README.md` → *Prompt bodies: no HTML comment markers*.',
].join('\n');

/** Splits `path:start-end` (gh-aw's line-range form) into its parts. */
function parseTarget(raw) {
  const target = raw.trim();
  const range = /^(.+?):(\d+)-(\d+)$/.exec(target);
  if (!range) return { file: target, start: undefined, end: undefined };
  return { file: range[1], start: Number(range[2]), end: Number(range[3]) };
}

/** Repo-relative path the way gh-aw's `resolveRuntimeImportFilePath` resolves it. */
function resolveImport(file) {
  assert.ok(
    !/^https?:\/\//i.test(file),
    `URL imports are not checked by this test; extend it to fetch and scan ${file}`,
  );
  // gh-aw decides whether to keep an import's frontmatter from the path before it is normalized,
  // so `agents/../workflows/x.md` and `workflows/x.md` differ there. No import uses `..` today;
  // refuse rather than guess.
  assert.ok(
    !file.split(/[\\/]/).includes('..'),
    `runtime import ${file} contains '..'; this test does not model how gh-aw treats it, extend it`,
  );
  let rel = file;
  if (rel.startsWith('/')) {
    rel = rel.replace(/^\/+/, '');
    assert.ok(
      rel.startsWith('.github/') || rel.startsWith('.agents/'),
      `gh-aw rejects runtime import ${file}: an absolute path must be within .github/ or .agents/`,
    );
  }
  if (!rel.startsWith('.github/') && !rel.startsWith('.agents/')) rel = path.posix.join('.github/workflows', rel);
  return path.posix.normalize(rel);
}

/** gh-aw keeps the frontmatter of agent and skill imports (`shouldPreserveFrontMatter`). */
function keepsFrontMatter(rel) {
  return /^(?:\.github\/(?:agents|skills)|\.agents\/(?:agents|skills))\//.test(rel);
}

/**
 * The lines of `content` that reach the agent, with their file line numbers, plus the imports
 * nested in them. Mirrors gh-aw's order: line range first, then frontmatter removal.
 */
function scanImportedFile(content, rel, start, end) {
  let lines = content.split('\n').map((text, i) => ({ line: i + 1, text }));
  if (start !== undefined) {
    assert.ok(start >= 1 && start <= end && end <= lines.length, `${rel}: invalid line range ${start}-${end}`);
    lines = lines.slice(start - 1, end);
  }

  const joined = lines.map((l) => l.text).join('\n');
  const hasFrontMatter = joined.trimStart().startsWith('---\n') || joined.trimStart().startsWith('---\r\n');
  if (hasFrontMatter && !keepsFrontMatter(rel)) {
    let fences = 0;
    lines = lines.filter(({ text }) => {
      if (fences < 2 && text.trim() === '---') {
        fences++;
        return false;
      }
      return fences >= 2;
    });
  }

  const hits = lines.filter(({ text }) => text.includes(OPENER) || text.includes(CLOSER));

  // gh-aw rewrites the deprecated `{{#import …}}` outside single-line backtick spans, then expands
  // every `{{#runtime-import …}}`, backtick spans included.
  const body = lines.map((l) => l.text).join('\n');
  const spans = [];
  const masked = body.replace(/`[^`\n]+`/g, (m) => {
    spans.push(m);
    return `\u0000SPAN${spans.length - 1}\u0000`;
  });
  const normalized = masked
    .replace(DEPRECATED_IMPORT, (_, optional, target) => `{{#runtime-import${optional || ''} ${target.trim()}}}`)
    .replace(/\u0000SPAN(\d+)\u0000/g, (_, i) => spans[Number(i)]);
  const imports = [...normalized.matchAll(NESTED_IMPORT)].map((m) => ({ optional: m[1] === '?', ...parseTarget(m[2]) }));

  return { hits, imports };
}

/** Every runtime-imported file reachable from the locks, scanned; one entry per offending line. */
function findMarkersInRuntimeImports() {
  const locks = readdirSync(workflowsDir).filter((f) => f.endsWith('.lock.yml')).sort();
  assert.ok(locks.length > 0, 'no compiled workflow locks found');

  const queue = [];
  for (const lock of locks) {
    const text = readFileSync(path.join(workflowsDir, lock), 'utf8');
    const found = [...text.matchAll(LOCK_IMPORT)].map((m) => ({ optional: m[1] === '?', ...parseTarget(m[2]) }));
    if (existsSync(path.join(workflowsDir, lock.replace(/\.lock\.yml$/, '.md')))) {
      assert.ok(found.length > 0, `${lock}: no {{#runtime-import …}} found; did gh-aw change the macro format?`);
    }
    queue.push(...found);
  }

  const visited = new Set();
  const offending = [];
  while (queue.length > 0) {
    const { optional, file, start, end } = queue.shift();
    const rel = resolveImport(file);
    const key = start === undefined ? rel : `${rel}:${start}-${end}`;
    if (visited.has(key)) continue;
    visited.add(key);

    const abs = path.join(repoRoot, rel);
    if (!existsSync(abs)) {
      assert.ok(optional, `required runtime import ${file} resolves to ${rel}, which does not exist`);
      continue;
    }
    const { hits, imports } = scanImportedFile(readFileSync(abs, 'utf8'), rel, start, end);
    offending.push(...hits.map(({ line, text }) => `${rel}:${line}: ${text}`));
    queue.push(...imports);
  }
  assert.ok(visited.size > 0, 'no runtime-imported files found');
  return [...new Set(offending)];
}

test('no runtime-imported prompt file contains an HTML comment opener or closer', () => {
  const offending = findMarkersInRuntimeImports();
  assert.deepEqual(offending, [], `${offending.length} line(s) would be cut from the agent prompt:\n${offending.join('\n')}\n\n${EXPLANATION}`);
});

test('the scanner flags markers below the frontmatter, fenced or not, and ignores the frontmatter', () => {
  const scan = (content, rel = '.github/workflows/x.md') => scanImportedFile(content, rel).hits.map((h) => h.line);
  const fm = '---\non: issues\nprompt: "the `' + OPENER + ' gha-x ' + CLOSER + '` marker"\n---\n';

  assert.deepEqual(scan(`${fm}# Title\nA stray \`${OPENER}\` in prose.\n`), [6]);
  assert.deepEqual(scan(`${fm}A note about ${CLOSER}\n`), [5]);
  assert.deepEqual(scan(`${fm}Text\n\n\`\`\`\n${OPENER} gha-x ${CLOSER}\nbody\n\`\`\`\n`), [8]);
  assert.deepEqual(scan(`${fm}Clean body that names the gha-x HTML comment marker.\n`), []);
  // No frontmatter: every line is prompt.
  assert.deepEqual(scan(`${OPENER} first line\n`), [1]);
  // Agent and skill imports keep their frontmatter, which gh-aw then strips comments from too.
  assert.deepEqual(scan(fm, '.github/agents/a.md'), [3]);
  // A line range is sliced before frontmatter detection; reported lines stay file lines.
  assert.deepEqual(
    scanImportedFile(`a\nb\n${fm}c ${CLOSER}\n`, '.github/workflows/x.md', 3, 7).hits.map((h) => h.line),
    [7],
  );
  // Nested imports are found in both forms, outside and (for runtime-import) inside backticks.
  assert.deepEqual(
    scanImportedFile('{{#import: a.md}}\n`{{#import b.md}}`\n`{{#runtime-import? c.md:2-3}}`\n', 'x.md').imports,
    [
      { optional: false, file: 'a.md', start: undefined, end: undefined },
      { optional: true, file: 'c.md', start: 2, end: 3 },
    ],
  );
});
