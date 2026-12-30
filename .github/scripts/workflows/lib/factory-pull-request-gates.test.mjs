/**
 * Every workflow that opens pull requests has a file allow-list and a held or text-only acceptance
 * gate.
 *
 * - A held gate: the acceptance build of the workflow's branch runs nothing until a maintainer
 *   comments `buildkite test this` (see dev-docs/high-level/agentic-workflows.md, "Acceptance tests
 *   on factory pull requests"). The workflow may open pull requests only from that branch prefix.
 * - A text-only gate: every path the workflow may change is one the acceptance pipeline skips as
 *   text only (docs_only_change in .buildkite/acceptance-test-selection.sh).
 *
 * A new workflow that opens pull requests must be added to FACTORIES below; see "Adding a new
 * agentic workflow" in dev-docs/high-level/agentic-workflows.md.
 *
 * Every lock is read inside a test, never while the tests are being registered, so a lock that
 * cannot be read fails a test instead of dropping the tests that depend on it.
 *
 * The held-gate cases run the real acceptance.sh and pre-exit hook in a scratch directory with a
 * fake `make`, `git` and `go` on PATH and nothing else from the repository, so nothing paid can run.
 */
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../../..');
const WORKFLOWS = path.join(repoRoot, '.github/workflows');
const SCRIPT = path.join(repoRoot, '.buildkite/acceptance-test-selection.sh');
const ACCEPTANCE = path.join(repoRoot, '.buildkite/acceptance.sh');
const PRE_EXIT = path.join(repoRoot, '.buildkite/hooks/pre-exit');
const DOCS_STEP = 'dev-docs/high-level/agentic-workflows.md, "Adding a new agentic workflow"';

/** Every workflow that opens pull requests, with its branch prefix and acceptance gate. */
const FACTORIES = {
  'code-factory-issue.lock.yml': { prefix: 'code-factory/', constants: './intake/code-factory-constants.js', gate: 'refused' },
  'reproducer-factory-issue.lock.yml': { prefix: 'reproducer-factory/', constants: './intake/reproducer-factory-constants.js', gate: 'refused' },
  'change-factory-issue.lock.yml': { prefix: 'change-factory/', constants: './intake/change-factory-constants.js', gate: 'text-only' },
};

/** The branch a factory run opens its pull request from, for issue 1, built from its constants. */
function issueBranch(factory) {
  const { ISSUE_BRANCH_PREFIX } = require(factory.constants);
  assert.equal(typeof ISSUE_BRANCH_PREFIX, 'string', `${factory.constants} has no ISSUE_BRANCH_PREFIX`);
  assert.ok(ISSUE_BRANCH_PREFIX.startsWith(factory.prefix), `${ISSUE_BRANCH_PREFIX} does not start with ${factory.prefix}`);
  return `${ISSUE_BRANCH_PREFIX}1`;
}

/** The safe-output handler config of a lock, as its safe_outputs job receives it, or null. */
function handlerConfig(name, lockText) {
  const lines = lockText.split('\n').filter((l) => /^\s*GH_AW_SAFE_OUTPUTS_HANDLER_CONFIG:/.test(l));
  if (lines.length === 0) return null;
  assert.equal(lines.length, 1, `${name} has more than one GH_AW_SAFE_OUTPUTS_HANDLER_CONFIG`);
  const match = /^\s*GH_AW_SAFE_OUTPUTS_HANDLER_CONFIG: (".*")\s*$/.exec(lines[0]);
  assert.ok(match, `${name} has a GH_AW_SAFE_OUTPUTS_HANDLER_CONFIG in a shape this test cannot read`);
  return JSON.parse(JSON.parse(match[1]));
}

/** Safe outputs that put changes on a pull request branch. */
const PULL_REQUEST_OUTPUTS = ['create_pull_request', 'push_to_pull_request_branch', 'create_agent_session', 'assign_to_agent'];
const PULL_REQUEST_OUTPUT_TEXT = new RegExp(PULL_REQUEST_OUTPUTS.flatMap((o) => [o, o.replace(/_/g, '-')]).join('|'));

/**
 * Every lock whose workflow can put changes on a pull request branch, with its create_pull_request
 * config (undefined when it uses another of PULL_REQUEST_OUTPUTS). Called only inside tests: an
 * unreadable lock fails the test that asked.
 */
function pullRequestLocks() {
  const locks = [];
  for (const name of readdirSync(WORKFLOWS).filter((f) => f.endsWith('.lock.yml')).sort()) {
    const text = readFileSync(path.join(WORKFLOWS, name), 'utf8');
    const config = handlerConfig(name, text);
    if (config && PULL_REQUEST_OUTPUTS.some((o) => Object.hasOwn(config, o))) {
      locks.push({ name, createPullRequest: config.create_pull_request });
    } else {
      assert.doesNotMatch(text, PULL_REQUEST_OUTPUT_TEXT, `${name} mentions a pull request output but has no readable handler config for it`);
    }
  }
  return locks;
}

function lockFor(name) {
  const found = pullRequestLocks().find((l) => l.name === name);
  assert.ok(found, `${name} does not open pull requests`);
  assert.ok(found.createPullRequest, `${name} has no create_pull_request config`);
  return found.createPullRequest;
}

/** The path prefixes docs_only_change treats as text only, read from the script. */
function textOnlyPrefixes() {
  const script = readFileSync(SCRIPT, 'utf8');
  const start = script.indexOf('docs_only_change() {');
  assert.notEqual(start, -1, 'the script has no docs_only_change');
  const body = script.slice(start, script.indexOf('\n}\n', start));
  const matches = [...body.matchAll(/grep -qvE '\^\(([^)]*)\)'/g)];
  assert.equal(matches.length, 1, 'docs_only_change should have exactly one text-only path pattern');
  const prefixes = matches[0][1].split('|').map((p) => p.replace(/\\\./g, '.'));
  for (const p of prefixes) assert.match(p, /^[a-z.][a-z.-]*\/$/, `unexpected text-only prefix ${p}`);
  return prefixes;
}

/**
 * Runs acceptance.sh or the pre-exit hook in a scratch directory that holds only the Buildkite
 * scripts, with fake `make`, `git` and `go` that all fail. Returns { status, output, marker }.
 */
function runBuildkite(which, env) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'factory-gates-'));
  try {
    mkdirSync(path.join(dir, '.buildkite/hooks'), { recursive: true });
    mkdirSync(path.join(dir, 'bin-fake'));
    writeFileSync(path.join(dir, '.buildkite/acceptance-test-selection.sh'), readFileSync(SCRIPT));
    writeFileSync(path.join(dir, '.buildkite/acceptance.sh'), readFileSync(ACCEPTANCE));
    writeFileSync(path.join(dir, '.buildkite/hooks/pre-exit'), readFileSync(PRE_EXIT));
    // Each fake prints its name and fails, so a script that gets past its gate stops at the first
    // tool it calls.
    for (const tool of ['make', 'go', 'git']) {
      writeFileSync(path.join(dir, 'bin-fake', tool), `#!/bin/bash\necho "FAKE-${tool.toUpperCase()} $*"\nexit 1\n`, { mode: 0o755 });
    }
    const script = which === 'acceptance' ? '.buildkite/acceptance.sh' : '.buildkite/hooks/pre-exit';
    const result = spawnSync('bash', [script], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        PATH: `${path.join(dir, 'bin-fake')}:/usr/bin:/bin`,
        TMPDIR: dir,
        BUILDKITE_STEP_KEY: 'acceptance-tests',
        TERRAFORM_PROVIDER_API_KEY_SECRET: 'not-a-real-key',
        ...env,
      },
    });
    assert.equal(result.error, undefined, `${script} did not run: ${result.error?.message}`);
    return {
      status: result.status,
      output: `${result.stdout}${result.stderr}`,
      marker: existsSync(path.join(dir, '.buildkite/.skip-acceptance-sweep')),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const webhookBuild = (branch) => ({ BUILDKITE_SOURCE: 'webhook', BUILDKITE_BRANCH: branch, BUILDKITE_PULL_REQUEST: '7' });

/** Asserts that a webhook build of `branch` runs nothing: no tests, no sweep. */
function assertHeld(branch) {
  const acceptance = runBuildkite('acceptance', webhookBuild(branch));
  assert.equal(acceptance.status, 1, `${branch}: ${acceptance.output}`);
  assert.match(acceptance.output, /^\+\+\+ Not running acceptance tests: nobody has asked for this build$/m, branch);
  assert.doesNotMatch(acceptance.output, /FAKE-/, branch);
  assert.equal(acceptance.marker, true, branch);
  const preExit = runBuildkite('pre-exit', webhookBuild(branch));
  assert.equal(preExit.status, 0, `${branch}: ${preExit.output}`);
  assert.match(preExit.output, /^--- Skip sweep \(no comment asked for this build of a factory branch\)$/m, branch);
  assert.doesNotMatch(preExit.output, /FAKE-/, branch);
}

describe('factory pull request gates', () => {
  test('every workflow lock can be read, and every one that opens pull requests is listed', () => {
    const locks = pullRequestLocks();
    for (const { name } of locks) {
      assert.ok(
        Object.hasOwn(FACTORIES, name),
        `${name} opens pull requests but is not in FACTORIES. Give it a file allow-list and a held or text-only acceptance gate, then add it here: see ${DOCS_STEP}.`,
      );
    }
    for (const name of Object.keys(FACTORIES)) {
      assert.ok(locks.some((l) => l.name === name), `${name} is listed but does not open pull requests`);
    }
  });

  for (const [name, factory] of Object.entries(FACTORIES)) {
    describe(name, () => {
      test('has a known gate and a branch prefix that matches its constants', () => {
        assert.ok(['refused', 'text-only'].includes(factory.gate), `${name} has unknown gate ${factory.gate}`);
        issueBranch(factory);
      });

      test('has a file allow-list', () => {
        const allowed = lockFor(name).allowed_files;
        assert.ok(Array.isArray(allowed) && allowed.length > 0, `${name} has no allowed_files`);
        for (const pattern of allowed) {
          // Each pattern names a path from the repository root: it starts with a literal segment and
          // never steps up a directory.
          assert.ok(typeof pattern === 'string' && /^[A-Za-z0-9._-]*[A-Za-z0-9_-][A-Za-z0-9._-]*(\/|$)/.test(pattern), `${name}: ${JSON.stringify(pattern)} does not start with a path segment`);
          assert.ok(!pattern.split('/').includes('..'), `${name}: ${JSON.stringify(pattern)} steps up a directory`);
        }
      });

      test('opens pull requests only from its own branch prefix', () => {
        const branches = lockFor(name).allowed_branches;
        if (factory.gate === 'refused') {
          // A workflow with a held gate lists the branches it opens pull requests from.
          assert.ok(Array.isArray(branches) && branches.length > 0, `${name} has no allowed_branches`);
        }
        if (branches === undefined) return;
        assert.ok(Array.isArray(branches) && branches.length > 0, `${name} has an empty allowed_branches`);
        for (const branch of branches) assert.ok(branch.startsWith(factory.prefix), `${branch} does not start with ${factory.prefix}`);
      });

      if (factory.gate === 'refused') {
        test('its acceptance build runs nothing until a maintainer asks', () => {
          // The branch from its constants, and every branch the lock lists, with each expression
          // taken as issue 1.
          const branches = new Set([issueBranch(factory), ...(lockFor(name).allowed_branches ?? []).map((b) => b.replace(/\$\{\{[^}]*\}\}/g, '1'))]);
          for (const branch of branches) assertHeld(branch);
        });
      }

      if (factory.gate === 'text-only') {
        test('may change only paths the acceptance pipeline skips as text only', () => {
          const prefixes = textOnlyPrefixes();
          assert.ok(prefixes.includes('openspec/') && prefixes.includes('docs/'), JSON.stringify(prefixes));
          for (const pattern of lockFor(name).allowed_files) {
            assert.ok(prefixes.some((p) => pattern.startsWith(p)), `${pattern} is not under ${prefixes.join(', ')}`);
          }
        });
      }
    });
  }

  test('the held-gate check tells a held branch from one that runs', () => {
    // An ordinary branch is not refused: acceptance.sh goes on past the gate and stops at the first
    // fake tool, so the check above can fail.
    const acceptance = runBuildkite('acceptance', webhookBuild('feature/some-change'));
    assert.doesNotMatch(acceptance.output, /Not running acceptance tests/);
    assert.match(acceptance.output, /FAKE-MAKE vendor/);
    assert.match(runBuildkite('pre-exit', webhookBuild('feature/some-change')).output, /FAKE-MAKE sweep/);
  });
});
