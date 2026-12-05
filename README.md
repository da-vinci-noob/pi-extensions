# Pi extensions

Extensions for [Pi](https://github.com/earendil-works/pi) (`@earendil-works/pi-coding-agent`), loaded from `~/.pi/agent/extensions/`. Drop a file (or a directory with an `index.ts`) here and run `/reload`.

Each extension is self-contained and opt-in. Orca-managed `@orca-managed-pi-extension` files are generated and tracked by Orca, so they are gitignored here.

## Extensions

| Extension | What it is and what it does |
| --------- | --------------------------- |
| `extended-context.ts` | `/extended-context [on\|off\|status\|refresh]` raises the active model's context window to the full published input limit from models.dev instead of the pricing-tier cut-off, and reports the resulting compaction threshold. |
| `model-agents.ts` | `/context [filter]` inspects the AGENTS files, skills and slash commands actually fed to the model, and swaps in a per-model `~/.pi/agent/model-agents/<provider>/<model>/AGENTS.md` for the active model. |
| `model-picker-prices.ts` | Decorates the `/model` picker with per-million input/output prices, cache rates and a cost detail pane for every model. |
| `prompt-history.ts` | `ctrl+r` cross-session prompt history: scans every saved transcript, filters by multiple terms, and inserts the chosen prompt into the editor. |
| `omp-status-bar.ts` (+ `session-title.md`) | OMP-style editor/status bar with model, folder, branch, context usage and advisor icons, plus automatic 3–6 word session titles from the first prompt. |
| `advisor/` | Port of OMP’s Advisor: a second agent with its own model and tools reviews the transcript per `WATCHDOG.yml` and injects severity-ranked advisories. Footer eye: open while reviewing, closed idle, hidden off. |
| `repo-flow/` | `/repo-flow [request]` maps the runtime components and traces one real execution path, writing `architecture.html` and `flow.html` with change markings against `HEAD`. |
