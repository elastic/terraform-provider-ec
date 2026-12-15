# High-level developer docs

These pages are the "starting point" docs for contributors and code-review automation.
They intentionally stay high-level and link to deeper, canonical docs elsewhere in the repo.

- Repo structure: [`repo-structure.md`](./repo-structure.md)
- Development workflow: [`development-workflow.md`](./development-workflow.md)
- Testing: [`testing.md`](./testing.md)
- Coding standards: [`coding-standards.md`](./coding-standards.md)
- Generated clients: [`generated-clients.md`](./generated-clients.md)
- Documentation: [`documentation.md`](./documentation.md)
- Contributing: [`contributing.md`](./contributing.md)
- OpenSpec authoring (Purpose / SHALL / Scenarios): [`openspec-requirements.md`](./openspec-requirements.md)
- OpenSpec change loop (explore / propose / apply / sync / archive): [`openspec-workflows.md`](./openspec-workflows.md)
- SDLC label taxonomy (routing / factory / phase / gate / topic): [`label-taxonomy.md`](./label-taxonomy.md)
- The "Copilot" repository ruleset and Renovate rebasing (what keeps Renovate PRs moving, and what it costs): [`copilot-ruleset.md`](./copilot-ruleset.md)
- Libra AI code review (which PRs it reviews, what is excluded, how to turn it off): [`libra.md`](./libra.md)
- The `reproducer-factory` workflow (repro PRs and when their acceptance test runs): [`reproducer-factory.md`](./reproducer-factory.md)
- Merge queue on `master` (what runs for a queue entry, its settings, how to undo it): [`merge-queue.md`](./merge-queue.md)
- Agentic workflows (what each is for, how to stop one, how to add a new one): [`agentic-workflows.md`](./agentic-workflows.md)

> Docs for the agentic workflows of later phases of the LLM-driven SDLC epic (continuous-quality
> scanners, the OpenSpec implementation loop, and the `verify-openspec` gate) will be added here as
> they land.
