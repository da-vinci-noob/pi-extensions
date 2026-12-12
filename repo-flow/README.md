# Pi repo-flow

Run `/reload` in Pi, then run `/repo-flow` from a Git working tree:

## Installation

Once published, run this in your terminal:

```sh
pi install npm:@da-vinci-noob/pi-repo-flow
```

Then run `/reload` inside Pi.

- `/repo-flow` maps the runtime components and traces one real execution path, prioritizing behavior affected by uncommitted changes.
- `/repo-flow request authentication` focuses the trace on a specific feature or entry point.
- `/repo-flow --default-style request authentication` explicitly approves Diagram Design's default skin for this run if the project has no selected or customized style. It doesn't change settings.

The command starts a normal Pi agent turn with the active model. It doesn't inject source or diffs itself, but source and patches the agent reads are processed by your configured model. Diagram Design must be installed at `~/.pi/agent/git/github.com/cathrynlavery/diagram-design/skills/diagram-design/`.

**What you'll see:** The agent reports paths to `architecture.html` and `flow.html` in a private temporary directory outside the repo. Open them in a browser to see the component map and the traced feature path. When topology changes, the architecture artifact compares the pinned `HEAD` baseline to the working tree. Flow steps use text and outline treatments to distinguish additions, changed behavior, removed branches, and unchanged behavior implemented in edited code. A clean repo gets diagrams without change markings; a repo without commits has no baseline. Source tracing is model-assisted, so use the citations to check material claims.

## How it works

```mermaid
sequenceDiagram
    actor User
    participant Pi as Pi agent
    participant Repo as Git working tree
    User->>Pi: Run /repo-flow with an optional feature name
    Pi->>Repo: Trace the runtime path and compare with HEAD when available
    Repo-->>Pi: Source files and Git changes
    Pi-->>User: Report paths to architecture.html and flow.html
    Note over User: Open the files in a browser to inspect the diagrams
```

Delete the extension directory and run `/reload` to remove the command. Run `python3 smoke_test.py` to test Git probing and Pi dispatch without calling a model.
