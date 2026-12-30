/**
 * Which files a code-factory pull request may change, asserted on the compiled lock.
 *
 * Code-factory pull requests stay within provider code, docs and examples. The list lives in the
 * `create-pull-request` frontmatter of `code-factory-issue.md`; what counts is the compiled
 * `create_pull_request.allowed_files` in `code-factory-issue.lock.yml`, so both are pinned here and
 * must agree. The patterns are matched the way gh-aw matches them: `**` crosses `/`, `*` does not,
 * and every pattern is anchored at the repository root.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../../..');
const lock = readFileSync(path.join(repoRoot, '.github/workflows/code-factory-issue.lock.yml'), 'utf8');
const source = readFileSync(path.join(repoRoot, '.github/workflows/code-factory-issue.md'), 'utf8');

const EXPECTED = ['ec/**', 'docs/**', 'examples/**', 'templates/**', 'NOTICE', 'build/NOTICE.tmpl'];

/** The safe-output handler config, as the safe_outputs job receives it. */
function handlerConfig() {
  const match = /^\s*GH_AW_SAFE_OUTPUTS_HANDLER_CONFIG: (".*")\s*$/m.exec(lock);
  assert.ok(match, 'the lock has no GH_AW_SAFE_OUTPUTS_HANDLER_CONFIG');
  return JSON.parse(JSON.parse(match[1]));
}

/** The `allowed-files` list in the workflow source's frontmatter. */
function frontmatterAllowedFiles() {
  const frontmatter = source.split(/^---$/m)[1];
  assert.ok(frontmatter, 'the workflow source has no frontmatter');
  const lines = frontmatter.split('\n').filter((l) => /^\s*allowed-files:/.test(l));
  assert.equal(lines.length, 1, 'expected exactly one allowed-files line in the frontmatter');
  return JSON.parse(lines[0].replace(/^\s*allowed-files:\s*/, ''));
}

/** A path-mode glob as gh-aw compiles it: `**` → `.*`, `*` → `[^/]*`, anchored at both ends. */
function globToRegex(pattern) {
  const escaped = pattern
    .replace(/\\/g, '\\\\')
    .replace(/\./g, '\\.')
    .replace(/[+?^${}()|[\]]/g, '\\$&')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '.*');
  return new RegExp(`^${escaped}$`);
}

const allowed = (file, patterns = EXPECTED) => patterns.map(globToRegex).some((re) => re.test(file));

test('the compiled lock limits code-factory pull requests to the expected paths', () => {
  const createPullRequest = handlerConfig().create_pull_request;
  assert.ok(createPullRequest, 'the lock has no create_pull_request handler');
  assert.deepEqual(createPullRequest.allowed_files, EXPECTED);
});

test('the workflow source and the compiled lock name the same paths', () => {
  assert.deepEqual(frontmatterAllowedFiles(), EXPECTED);
  assert.deepEqual(frontmatterAllowedFiles(), handlerConfig().create_pull_request.allowed_files);
});

test('code-factory pull requests stay within provider code, docs and examples', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
  const matched = tracked.filter((file) => allowed(file));
  assert.ok(matched.length > 0, 'no tracked file matches the allowed paths');
  for (const file of matched) {
    assert.ok(
      /^(ec|docs|examples|templates)\//.test(file) || file === 'NOTICE' || file === 'build/NOTICE.tmpl',
      `${file} is allowed but is not provider code, docs or examples`,
    );
  }
});

test('the patterns match the way gh-aw matches them', () => {
  for (const file of ['ec/x/y.go', 'ec/internal/gen/serverless/x.go', 'docs/resources/x.md', 'examples/a/b.tf', 'templates/x.md.tmpl', 'NOTICE', 'build/NOTICE.tmpl']) {
    assert.equal(allowed(file), true, file);
  }
  for (const file of ['NOTICE.bak', 'build/other', 'x/ec/y.go', '.hidden/x', 'newdir/file', 'ec', 'notice', 'build/NOTICE.tmpl.bak']) {
    assert.equal(allowed(file), false, file);
  }
});
