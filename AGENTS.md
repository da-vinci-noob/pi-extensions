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
| `<name>/index.ts` | Extension entrypoint: `export default function (pi: ExtensionAPI)`. Keep supporting files in the same directory tree. |
| `README.md` | The index: one table row per extension, describing what it is and what it does |

Keep the table row, the extension's own `README.md` (if it has one), and its behavior in
sync. A prompt file is loaded relative to the module (`new URL("./x.md", import.meta.url)`),
so it must ship in the same directory tree as the code that reads it.

## New extension checklist

1. **Before writing code:** check existing extensions for overlap, verify the relevant Pi API and supported versions, and identify the offline test that will prove the behavior. If using Pi internals, guard and document the supported version.
2. **Add the package:** create `<name>/index.ts`, `package.json`, `README.md`, and `LICENSE`. Add a row to the root README and follow the manifest and dependency rules below.
3. **Wire and verify CI:** add a step to [Extension CI](.github/workflows/extension-ci.yml), or extend a shared test so it covers the new extension. Use synthetic fixtures; shared CI installs one Pi `@latest` release for all tests. Before opening the PR, run the check locally, run `npm pack --dry-run --ignore-scripts` in the extension directory, and load the unpacked tarball from outside the checkout in a fresh offline Pi session.
4. **Hand off the first release:** use the shared publish workflow; do not add a package-specific one. Check whether npm already has a `latest` version and `gitHead` for the package. If there is no baseline, tell the maintainer to complete the first-publish steps below. Do not publish or change registry settings as part of implementation or CI verification.

## Packaging and releases

Each extension directory is an independent npm package, `@da-vinci-noob/pi-<directory>`, with its own version. Keep the shared Git repository; do not publish the root. Keep `keywords: ["pi-package"]`, `pi.extensions: ["./index.ts"]`, the repository subdirectory, and an explicit `files` list in each manifest. Include imported modules, prompts, and referenced assets. Declare Pi-provided modules as `*` peer dependencies and third-party runtime modules as dependencies.

Run `npm pack --dry-run` in each changed package and verify the packed contents load outside the checkout before merging. [Extension CI](.github/workflows/extension-ci.yml) runs the offline `Tests` job on pull requests to `main`. [Test and publish extensions](.github/workflows/test-and-publish.yml) reuses those tests on `main` and publishes only after they pass. The release script compares each extension directory with the commit recorded in its npm `latest` release and publishes only changed extensions, using the next patch version. Registry versions are authoritative; no version-bump commits are generated. Root-only changes do not trigger a release unless there's an earlier unpublished extension change.

**Before enabling publishing:** Protect `main` with a ruleset that requires pull requests, review, and the `Tests` status check from GitHub Actions, blocks force-push/deletion, and has no bypass actors. Select `Tests` in the ruleset after the workflow has reported that check once. Require a trusted maintainer's review for workflow and release-script changes. Create a GitHub environment named `npm-release` and restrict deployment to `main` only. Required environment reviewers are optional; adding them makes each release wait for approval.

For each npm package, configure [Trusted Publishing](https://docs.npmjs.com/trusted-publishers) with GitHub owner `da-vinci-noob`, repository `pi-extensions`, workflow filename `test-and-publish.yml`, and environment `npm-release`. Allow `npm publish`, enable account 2FA, and disallow token publishing in each package's settings if available. Do not add an npm token to GitHub.

**First publish for a new extension:** After merging, verify that the checkout is clean and on `main`. A maintainer runs `npm publish --access public --ignore-scripts` from the new extension's directory, then configures Trusted Publishing as above. Verify `npm view <package>@latest version gitHead --json --prefer-online` reports the release and its commit. The shared workflow stops if any discovered package lacks a valid baseline, so the first post-merge run can fail before this setup. Run it again on `main` after setup; subsequent changed releases publish automatically after CI.

Verification runs without publishing credentials. The publish job checks out the exact verified commit, uses SHA-pinned actions, skips lifecycle scripts, and rejects package manifests with a `publishConfig` override.

To preview releases without uploading anything, run `bash .github/scripts/publish-extensions.sh` from a checkout of `main`. After fixing a failed publish or completing npm setup, run the workflow again on `main`.

Use **Session Line** (`session-line/`, `@da-vinci-noob/pi-session-line`) for the footer's name and **OMP-inspired** when describing its design.

## Conventions

- TypeScript, tabs, no build step; Pi loads the sources directly.
- Dependencies are per extension and are not hoisted: `advisor/` imports `yaml` from its
  own `node_modules/`, which is gitignored. Commit `package.json` and `package-lock.json`,
  and run `npm ci --legacy-peer-deps` in that directory before `/reload`, or the extension fails to load
  on a fresh clone.
- User-facing surface is a slash command (`pi.registerCommand`) or a CLI flag
  (`pi.registerFlag`). A `string` flag value is required — a bare `--flag` is a CLI error,
  so document `--flag=<value>` or register a `boolean`.
- When creating or changing a slash command with subcommands or fixed arguments, add
  `getArgumentCompletions` and exercise the autocomplete popup in an offline Pi test.
  Match the handler's argument normalization, and keep completion helpers inside the
  extension so they ship in its package.
- Long work runs off the critical path: never block a tool call or a turn on a background
  review, and bound it with a deadline plus a queue that keeps only the latest snapshot.
- Session-facing state resets on `session_start` / `session_shutdown`; keep ownership
  guards idempotent because `/reload` re-runs the factory in the same process.
- After creating or updating any extension, always run a smoke test in a fresh,
  isolated Pi session and verify the behavior you changed. Use a temporary `HOME`
  and `PI_CODING_AGENT_DIR`, start Pi with `--offline --no-extensions --no-session`,
  and load the extension explicitly with `-e <path/to/index.ts>` along with any
  required fixtures. If the behavior needs saved sessions, create synthetic
  transcripts in the temporary directory. Use synthetic providers; tests that
  reach a real provider are opt-in and named `live_*`.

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
