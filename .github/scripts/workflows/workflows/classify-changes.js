module.exports = async function ({ github, context, core }) {
  let changedFiles = [];

  if (context.eventName === 'pull_request') {
    try {
      const files = await github.paginate(github.rest.pulls.listFiles, {
        owner: context.repo.owner,
        repo: context.repo.repo,
        pull_number: context.payload.pull_request.number,
        per_page: 100,
      });
      // Renames expose the destination in filename and the source in
      // previous_filename; keep both so a move out of a watched path still
      // triggers workflow CI.
      changedFiles = files.flatMap((f) =>
        [f.filename, f.previous_filename].filter((p) => typeof p === 'string' && p.length > 0),
      );
    } catch (err) {
      core.warning(`Failed to list PR files: ${err.message}; defaulting to workflow_changes=true.`);
      core.setOutput('workflow_changes', 'true');
      return;
    }
  } else if (context.eventName === 'push') {
    core.setOutput('workflow_changes', 'true');
    core.info('Push event: unconditionally running workflows CI.');
    return;
  } else {
    // workflow_dispatch, merge_group or other events: conservative default. A merge queue entry
    // therefore always runs the workflow tests, whatever the pull request changed.
    core.setOutput('workflow_changes', 'true');
    core.info(`${context.eventName}: defaulting to workflow_changes=true.`);
    return;
  }

  const workflowChanges =
    changedFiles.length === 0 ||
    changedFiles.some(
      // .buildkite/ is here because lib/buildkite-acceptance-test-selection.test.mjs tests
      // .buildkite/acceptance-test-selection.sh; a PR touching only that script must still run it.
      (f) => f.startsWith('.github/') || f.startsWith('.buildkite/') || f === 'build/Makefile.test',
    );
  core.setOutput('workflow_changes', workflowChanges ? 'true' : 'false');
};
