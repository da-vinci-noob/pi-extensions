# AGENTS.md

Guidance for agents working in this repository (Pi extensions).

## What this repo is

Source for the Pi extensions in `~/.pi/agent/extensions/`. Pi discovers each top-level
`.ts` file and each directory containing an `index.ts`, then calls its default-exported
factory with the `ExtensionAPI`. Changes only take effect after `/reload` in Pi.

Extension API reference: `docs/extensions.md` in the installed Pi package
(`~/.pi/agent/install/releases/<version>/node_modules/@earendil-works/pi-coding-agent/`).

## Layout

| Path | Shape |
| --- | --- |
| `<name>.ts` | Single-file extension: `export default function (pi: ExtensionAPI)` |
| `<name>/index.ts` | Directory extension, with `src/` for logic, `prompts/` for prompt text, `test/` for harnesses |
| `README.md` | The index: one table row per extension, describing what it is and what it does |

Keep the table row, the extension's own `README.md` (if it has one), and its behavior in
sync. A prompt file is loaded relative to the module (`new URL("./x.md", import.meta.url)`),
so it must ship in the same directory tree as the code that reads it.

## Conventions

- TypeScript, tabs, no build step; Pi loads the sources directly.
- Dependencies are per extension and are not hoisted: `advisor/` imports `yaml` from its
  own `node_modules/`, which is gitignored. Commit `package.json` and `package-lock.json`,
  and run `npm install` in that directory before `/reload`, or the extension fails to load
  on a fresh clone.
- User-facing surface is a slash command (`pi.registerCommand`) or a CLI flag
  (`pi.registerFlag`). A `string` flag value is required — a bare `--flag` is a CLI error,
  so document `--flag=<value>` or register a `boolean`.
- Long work runs off the critical path: never block a tool call or a turn on a background
  review, and bound it with a deadline plus a queue that keeps only the latest snapshot.
- Session-facing state resets on `session_start` / `session_shutdown`; keep ownership
  guards idempotent because `/reload` re-runs the factory in the same process.
- Tests must be offline by default: synthetic providers, a temporary `HOME` /
  `PI_CODING_AGENT_DIR`, `--no-extensions` unless the extension under test is loaded
  explicitly. Anything that reaches a real provider is opt-in and named `live_*`.

## Never commit

- Credentials, `auth.json`, `.env`, or copied agent state — fixtures use obvious dummies
  (`apiKey: "offline-fixture"`).
- Absolute home paths, usernames, emails, or hostnames in docs and test fixtures; use
  `Path.home()`, `$HOME`, or a temp dir.
- `node_modules/` (gitignored) — commit `package.json` and `package-lock.json` instead,
  and note the per-extension `npm install` in that extension's README.
- Files marked `@orca-managed-pi-extension`: Orca generates and tracks them, and this
  repo's `.gitignore` excludes them. Do not edit, move, or commit them here.

## Workflow

One extension (or one focused change) per branch and PR, squash-merged, with a body that
states what the thing is and what it actually does — not just "add extension". Run the
extension's own tests before opening the PR, and check the exit status of the test command
itself (not of a `| tail` after it).
