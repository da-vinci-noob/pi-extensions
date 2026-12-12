# Pi extensions

Independent extensions for [Pi](https://github.com/earendil-works/pi). Install only the ones you want.

## Installation

1. Choose an extension from the [list below](#extensions). Its README has the exact install command.
2. Once the package is published, run its command in your terminal. For example, to install **Session Line**:

   ```sh
   pi install npm:@da-vinci-noob/pi-session-line
   ```

3. Run `/reload` inside Pi to load the extension.

**Manual installation:** Copy the extension directory into `~/.pi/agent/extensions/`, follow any dependency instructions in its README, and run `/reload`. Don’t also install the npm copy.

If you manually installed an older standalone `.ts` version, remove that copy before installing its new directory. Orca-managed `@orca-managed-pi-extension` files are generated and tracked by Orca, so they are gitignored here.

## Extensions

| Extension | What it is and what it does |
| --------- | --------------------------- |
| [`extended-context/`](extended-context/) | `/extended-context [on\|off\|status\|refresh]` raises the active model's context window to the full known input limit instead of the pricing-tier cut-off, and reports the resulting compaction threshold. See [startup setup](extended-context/README.md#enable-on-startup). |
| [`model-agents/`](model-agents/) | `/context [filter]` inspects the AGENTS files, skills and slash commands actually fed to the model, and swaps in a per-model `~/.pi/agent/model-agents/<provider>/<model>/AGENTS.md` for the active model. |
| [`model-picker-prices/`](model-picker-prices/) | Decorates the `/model` picker with per-million input/output prices, cache rates and a cost detail pane for every model. |
| [`prompt-history/`](prompt-history/) | `ctrl+r` cross-session prompt history: scans every saved transcript, filters by multiple terms, and inserts the chosen prompt into the editor. |
| [`session-line/`](session-line/) | Session Line: an OMP-inspired footer showing the model and thinking level, folder, branch, context usage, and advisor status below the editor. Generates a 3–6 word session title from the first prompt. |
| [`advisor/`](advisor/) | OMP-style advisor that reviews the transcript with a second agent using the model and tools configured in `WATCHDOG.yml`. Displays findings by severity and shows review activity in the footer. See [startup setup](advisor/README.md#enabled-from-the-file). |
| [`repo-flow/`](repo-flow/) | `/repo-flow [request]` maps the runtime components and traces one real execution path, writing `architecture.html` and `flow.html` with change markings against `HEAD`. |
| [`better-resume/`](better-resume/) | Replaces interactive `/resume` with a session browser. Search transcripts, pin sessions, switch between project and global views, preview conversations, or jump by session ID. |
| [`better-rewind/`](better-rewind/) | Press Esc Esc to browse the current transcript, search turns, and inspect sibling branches. Fork at the selected turn without discarding the original session. |

## Where the extensions show up

```mermaid
flowchart TD
    accTitle: Pi extensions and their visible output
    accDescr: Nine extensions grouped by model and context, session navigation, and status and review.
    Pi["Pi extensions"]
    Pi --- Models["Models and context<br/>Extended Context → window and compaction status<br/>Model Agents → instructions and skills in /context<br/>Model Picker Prices → token costs in /model"]
    Pi --- Sessions["Session navigation<br/>Prompt History → saved prompts in the editor<br/>Better Resume → session browser and preview<br/>Better Rewind → turn picker and fork"]
    Pi --- Output["Status, review, and repo maps<br/>Session Line → session title and footer<br/>Advisor → findings in chat<br/>Repo Flow → architecture and flow HTML"]
```

## Example session: resume, compare models, and fork

```mermaid
sequenceDiagram
    actor User
    participant Pi
    User->>Pi: Open /resume
    Pi-->>User: Show saved sessions and a transcript preview
    User->>Pi: Resume a session, then open /model
    Pi-->>User: Show model prices and cache rates
    User->>Pi: Choose a model, then run /extended-context status
    Pi-->>User: Report the active window and compaction threshold
    User->>Pi: Open /rewind and choose an earlier reply
    Pi-->>User: Fork the session and preserve the original
    User->>Pi: Press Ctrl+R and choose a saved prompt
    Pi-->>User: Insert it as a draft without submitting it
```

Each extension README has a diagram for its own workflow, with usage details and expected output. The screenshots were captured offline with sample data.
