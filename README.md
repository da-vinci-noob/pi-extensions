# Pi extensions

Extensions for [Pi](https://github.com/earendil-works/pi) (`@earendil-works/pi-coding-agent`), loaded from `~/.pi/agent/extensions/`. Each extension in this repo has its own directory with an `index.ts`. To install one, copy its directory there and run `/reload`.

If you manually installed an older standalone `.ts` version, remove that copy before installing its new directory. Orca-managed `@orca-managed-pi-extension` files are generated and tracked by Orca, so they are gitignored here.

## Extensions

| Extension | What it is and what it does |
| --------- | --------------------------- |
| [`extended-context/`](extended-context/) | `/extended-context [on\|off\|status\|refresh]` raises the active model's context window to the full known input limit instead of the pricing-tier cut-off, and reports the resulting compaction threshold. See [startup setup](extended-context/README.md#enable-on-startup). |
| [`model-agents/`](model-agents/) | `/context [filter]` inspects the AGENTS files, skills and slash commands actually fed to the model, and swaps in a per-model `~/.pi/agent/model-agents/<provider>/<model>/AGENTS.md` for the active model. |
| [`model-picker-prices/`](model-picker-prices/) | Decorates the `/model` picker with per-million input/output prices, cache rates and a cost detail pane for every model. |
| [`prompt-history/`](prompt-history/) | `ctrl+r` cross-session prompt history: scans every saved transcript, filters by multiple terms, and inserts the chosen prompt into the editor. |
| [`omp-status-bar/`](omp-status-bar/) | OMP-style status bar showing the model, folder, branch, context usage, and advisor status below the editor. Generates a 3–6 word session title from the first prompt. |
| [`advisor/`](advisor/) | OMP-style advisor that reviews the transcript with a second agent using the model and tools configured in `WATCHDOG.yml`. Displays findings by severity and shows review activity in the footer. See [startup setup](advisor/README.md#enabled-from-the-file). |
| [`repo-flow/`](repo-flow/) | `/repo-flow [request]` maps the runtime components and traces one real execution path, writing `architecture.html` and `flow.html` with change markings against `HEAD`. |
| [`better-resume/`](better-resume/) | Replaces interactive `/resume` with a session browser. Search transcripts, pin sessions, switch between project and global views, preview conversations, or jump by session ID. |
| [`better-rewind/`](better-rewind/) | Press Esc Esc to browse the current transcript, search turns, and inspect sibling branches. Fork at the selected turn without discarding the original session. |

## Example: reuse a prompt and try a different approach

```mermaid
sequenceDiagram
    actor User
    participant Pi as Pi terminal
    participant Advisor as Advisor model
    User->>Pi: Open /model
    Pi-->>User: Provider picker with per-million token prices
    Note over Pi: Extended Context and Model Agents apply to the selected model when configured
    User->>Pi: Press Ctrl+R, select an old prompt, then submit it
    Pi-->>User: Reply in chat and context usage in the footer
    opt Advisor enabled
        Pi-)Advisor: New transcript content at the review boundary
        Advisor-->>Pi: Finding, if any
        Pi-->>User: Severity card in chat if a finding is posted
    end
    User->>Pi: Open /rewind and choose an earlier turn
    Pi-->>User: Fork the conversation and keep the original
```

See the extension READMEs for commands and expected output. The screenshots were captured offline with sample data.
