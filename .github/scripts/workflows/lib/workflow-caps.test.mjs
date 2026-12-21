/**
 * Every agentic workflow source sets explicit caps: a top-level `timeout-minutes` and a top-level
 * `concurrency` with a `group`. dev-docs/high-level/agentic-workflows.md states the rule; this test
 * enforces it for every gh-aw source, i.e. every `.github/workflows/*.md` with a compiled
 * `.lock.yml` next to it. It checks that the keys are present and that `group` is not empty; it does
 * not check what the values are.
 *
 * The frontmatter is read line by line instead of with a YAML parser, because the repository has no
 * YAML dependency. Only top-level keys count: a `timeout-minutes` nested under `jobs:` or
 * `safe-outputs:` does not satisfy the rule.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
// From .github/scripts/workflows/lib/ up to .github/workflows/.
const workflowsDir = path.resolve(here, '../../../workflows');

/** Returns the frontmatter lines of a gh-aw source, or null when it has none. */
function frontmatterLines(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0].trimEnd() !== '---') return null;
  const end = lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---');
  return end === -1 ? null : lines.slice(1, end);
}

/** True when a YAML scalar (with any trailing comment) is empty or null. */
function isEmpty(value) {
  return /^(""|''|~|null)?\s*(#.*)?$/i.test(value);
}

/** Lists the caps missing from a source's frontmatter, as key names. */
function missingCaps(text) {
  const lines = frontmatterLines(text);
  if (lines === null) return ['frontmatter'];
  const missing = [];

  // Any non-empty value counts: gh-aw also accepts an expression such as `${{ inputs.timeout }}`.
  const timeout = lines.map((l) => /^timeout-minutes:\s*(.*)$/.exec(l)).find(Boolean);
  if (!timeout || isEmpty(timeout[1])) missing.push('timeout-minutes');

  const start = lines.findIndex((l) => /^concurrency:/.test(l));
  let hasGroup = false;
  if (start !== -1) {
    // `concurrency: <group>` is GitHub's short form: the value is the group. A `{…}` flow mapping
    // on the same line needs a non-empty `group` key.
    const flow = /^concurrency:\s*\{(.*?)\}\s*(#.*)?$/.exec(lines[start]);
    const inline = /^concurrency:\s*([^#\s{].*)$/.exec(lines[start]);
    if (flow) {
      const group = /(?:^|,)\s*["']?group["']?\s*:\s*([^,]*)/.exec(flow[1]);
      hasGroup = group !== null && !isEmpty(group[1].trim());
    } else if (inline) {
      hasGroup = !isEmpty(inline[1]);
    } else {
      let childIndent = null; // `group` counts only as a direct child of `concurrency`
      for (const l of lines.slice(start + 1)) {
        if (/^\s*(#.*)?$/.test(l)) continue; // blank or comment line
        if (/^\S/.test(l)) break; // next top-level key ends the block
        const indent = /^\s*/.exec(l)[0].length;
        childIndent ??= indent;
        const group = /^\s+["']?group["']?:\s*(.*)$/.exec(l);
        if (indent === childIndent && group && !isEmpty(group[1])) hasGroup = true;
      }
    }
  }
  if (!hasGroup) missing.push('concurrency.group');

  return missing;
}

const sources = readdirSync(workflowsDir)
  .filter((f) => f.endsWith('.md'))
  .filter((f) => existsSync(path.join(workflowsDir, f.replace(/\.md$/, '.lock.yml'))))
  .sort();

test('finds the agentic workflow sources', () => {
  assert.ok(sources.length > 0, `no .md source with a .lock.yml next to it under ${workflowsDir}`);
});

for (const file of sources) {
  test(`${file} sets timeout-minutes and concurrency`, () => {
    const missing = missingCaps(readFileSync(path.join(workflowsDir, file), 'utf8'));
    assert.deepEqual(missing, [], `.github/workflows/${file} is missing top-level: ${missing.join(', ')}`);
  });
}

// ── the parser itself ─────────────────────────────────────────

const fm = (body) => `---\n${body}\n---\n\n# Prompt\n`;

test('parser accepts both caps, in block and short form', () => {
  assert.deepEqual(missingCaps(fm('timeout-minutes: 1\nconcurrency:\n  group: g\n  x: y')), []);
  assert.deepEqual(missingCaps(fm('# comment\ntimeout-minutes: 1 # why\nname: x\nconcurrency: g')), []);
  assert.deepEqual(missingCaps(fm('timeout-minutes: ${{ inputs.t }}\nconcurrency:\n  "group": g')), []);
  assert.deepEqual(missingCaps(`\uFEFF--- \r\ntimeout-minutes: 1\r\nconcurrency: g\r\n---\r\n`), []);
  assert.deepEqual(missingCaps(fm('timeout-minutes: 1\nconcurrency: {group: g, x: y}')), []);
  assert.deepEqual(missingCaps(fm('timeout-minutes: 1\nconcurrency: {group: ${{ inputs.g }}}')), []);
  assert.deepEqual(missingCaps(fm('timeout-minutes: 1\nconcurrency: { x: y, "group": g } # c')), []);
});

test('parser reports a missing or empty timeout-minutes', () => {
  assert.deepEqual(missingCaps(fm('concurrency:\n  group: g')), ['timeout-minutes']);
  assert.deepEqual(missingCaps(fm('timeout-minutes: # none\nconcurrency:\n  group: g')), ['timeout-minutes']);
  assert.deepEqual(missingCaps(fm('timeout-minutes: NULL\nconcurrency:\n  group: g')), ['timeout-minutes']);
});

test('parser ignores a timeout-minutes that is not top-level', () => {
  assert.deepEqual(
    missingCaps(fm('jobs:\n  guard:\n    timeout-minutes: 1\nconcurrency:\n  group: g')),
    ['timeout-minutes'],
  );
});

test('parser reports a missing concurrency or a concurrency without a group', () => {
  assert.deepEqual(missingCaps(fm('timeout-minutes: 1')), ['concurrency.group']);
  assert.deepEqual(
    missingCaps(fm('timeout-minutes: 1\nconcurrency:\n  x: y\njobs:\n  x:\n    group: not-this')),
    ['concurrency.group'],
  );
  assert.deepEqual(missingCaps(fm('timeout-minutes: 1\nconcurrency: {x: y}')), ['concurrency.group']);
  assert.deepEqual(missingCaps(fm('timeout-minutes: 1\nconcurrency: {xgroup: g}')), ['concurrency.group']);
  assert.deepEqual(missingCaps(fm('timeout-minutes: 1\nconcurrency: {group: "", x: y}')), ['concurrency.group']);
  assert.deepEqual(missingCaps(fm('timeout-minutes: 1\nconcurrency: {group: ""} # }')), ['concurrency.group']);
  for (const empty of ['""', "''", '~', 'null', '"" # c']) {
    assert.deepEqual(missingCaps(fm(`timeout-minutes: 1\nconcurrency: ${empty}`)), ['concurrency.group'], empty);
    assert.deepEqual(missingCaps(fm(`timeout-minutes: 1\nconcurrency:\n  group: ${empty}`)), ['concurrency.group'], empty);
  }
  assert.deepEqual(missingCaps(fm('timeout-minutes: 1\nconcurrency:\n  x:\n    group: g')), ['concurrency.group']);
});

test('parser looks only at the frontmatter', () => {
  assert.deepEqual(missingCaps('# no frontmatter\ntimeout-minutes: 1\n'), ['frontmatter']);
  assert.deepEqual(
    missingCaps(`${fm('name: x')}\ntimeout-minutes: 1\nconcurrency:\n  group: g\n`),
    ['timeout-minutes', 'concurrency.group'],
  );
});
