# Pi repo-flow

Run `/reload` in Pi, then run `/repo-flow` from a Git working tree:

- `/repo-flow` maps the runtime components and traces one real execution path, prioritizing behavior affected by uncommitted changes.
- `/repo-flow request authentication` focuses the trace on a specific feature or entry point.
- `/repo-flow --default-style request authentication` explicitly approves Diagram Design's default skin for this run if the project has no selected or customized style. It doesn't change settings.

The command starts a normal Pi agent turn with the active model. It doesn't inject source or diffs itself, but source and patches the agent reads are processed by your configured model. Diagram Design must be installed at `~/.pi/agent/git/github.com/cathrynlavery/diagram-design/skills/diagram-design/`.

The requested HTML files are `architecture.html` and `flow.html` in a private temporary directory outside the repo. When topology changes, the architecture artifact compares the pinned `HEAD` baseline to the working tree. Flow steps use text and outline treatments to distinguish additions, changed behavior, removed branches, and unchanged behavior implemented in edited code. A clean repo gets diagrams without change markings; a repo without commits has no baseline. Source tracing is model-assisted, so use the citations to check material claims.

Delete the extension directory and run `/reload` to remove the command. Run `python3 smoke_test.py` to test Git probing and Pi dispatch without calling a model.
