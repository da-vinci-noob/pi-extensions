# Advisor for Pi

An OMP-style advisor for Pi: a second agent reviews the active conversation using its own model and tools. It posts findings by severity without interrupting the conversation for minor issues.

## Installation

Once published, run this in your terminal:

```sh
pi install npm:@da-vinci-noob/pi-advisor
```

Then run `/reload` inside Pi.

In Pi chat, each finding shows severity first, then its title, reviewer, summary, and any supporting details. The model still receives the original `<advisory>` message. Run `/advisor preview` in Pi’s terminal UI to see a sample card without calling a model.

![Pi chat showing a sample Advisor card with CONCERN severity, a title, reviewer, summary, and details.](screenshot.png)

For a manual installation instead, copy the extension under `~/.pi/agent/extensions/advisor/` and run `npm ci --legacy-peer-deps` in that directory. It uses `/advisor`; disable other extensions that register the same command. Run `/reload` after changing files.

## Configure

`WATCHDOG.yml` (and optional `WATCHDOG.md` review guidance) load from the Pi agent directory and from the repository root down to the current directory, including `.pi/`:

```yaml
instructions: |
  Everyone: prefer diffs that keep tests unified.
syncBacklog: off          # off | 1 | 3 | 5 | strict, inherited by entries
advisors:
  - name: Architecture
    model: anthropic/claude-sonnet-4-5:high
    fallbacks: [openai/gpt-5.5:medium]   # tried in order when the primary fails
    tools: [read, grep, find]
    reviewMode: turn        # turn | agent-end
    reviewInterval: 1       # review every Nth eligible update
    includeReasoning: true
    maxNotesPerUpdate: 4
    syncBacklog: off        # overrides the top-level policy
    instructions: |
      Watch cross-module coupling.
```

- `model` uses `provider/model`, with an optional `:effort` suffix. Without one, `/advisor on` opens the picker.
- `fallbacks` are model refs tried in order when the primary fails; the chosen fallback stays active until the advisor is reset or re-enabled, so a broken primary is not retried every boundary.
- `syncBacklog` makes the primary wait at a turn boundary while the reviewer is behind. A number waits while the backlog is at or above it, capped at 30 seconds; `strict` waits without the cap (aborts and failures still release it). Omitted inherits the top-level policy.
- `tools` defaults to `read`, `grep`, `find`; `advise` is always granted. Any Pi built-in may be granted, including mutating ones.
- An entry with `enabled: false` stays visible in `/advisor status` but runs nothing.
- With no roster, a single default advisor reviews every turn.

## Enabled from the file

To opt in globally, copy [`WATCHDOG.yml.example`](WATCHDOG.yml.example) from this directory:

```sh
cp -i WATCHDOG.yml.example ~/.pi/agent/WATCHDOG.yml
```

If you already have a roster, edit it instead of replacing it. Set `model` to a `provider/model` available in Pi, run `/reload`, then check `/advisor status`. The advisor starts automatically once models are available.

Set `enabled: false` at the top level to keep the roster but leave the advisor off. `/advisor off` applies to the current session only; the next session or reload arms it again.

## Use

```text
/advisor                 enable manually (picker if a model is missing)
/advisor on <model>      enable with an override model
/advisor status          per-advisor model, cadence and review count
/advisor dump            same view, for copying
/advisor off             stop all reviewers
```

The footer shows the eye plus the reviewer's live context share and cost: eye closed when idle, open while reviewing, hidden when off (`👁 0.2% · $0.0004`). `/advisor status` adds tokens and the full context window per advisor. `pi --advisor=<provider/model>` enables at startup; `--advisor=` auto-picks a model. (A bare `--advisor` is rejected by Pi, since a string flag needs a value.)

## Behaviour

```mermaid
sequenceDiagram
    participant Pi as Active Pi session
    participant Advisor as Reviewer
    actor User
    Note over Pi,Advisor: Advisor is enabled and a review is due
    Pi-)Advisor: Send new transcript entries
    opt Reviewer has a finding
        Advisor-->>Pi: Return a severity-ranked note
        Pi-->>User: Show the finding in chat
    end
```

- The reviewer is a real Pi agent with its own model, tools, and in-memory transcript. It receives only the transcript delta since its last review, so it follows the work instead of re-reading it.
- Advice is severity-ranked. `nit` rides the next boundary; `concern` and `blocker` steer into the running turn, or wake the agent when it is idle. After an interrupting note, concerns are downgraded for three turns (`immuneTurns`), while blockers stay exempt — as in OMP.
- A duplicate, content-free (`stop`, `done`, `no issues`), or over-budget note is rejected at the `advise` boundary, and the reviewer is told the real reason.
- Reviews run one at a time per advisor; updates that arrive meanwhile are coalesced. If a review still fails after one retry, Pi shows a warning with the reviewer’s name and the error. The watched agent keeps running. Pending results are discarded when the session ends or Pi reloads.
- A turn the advisor itself woke is never re-reviewed, so advice cannot start an advisor→primary loop.
- Compaction and tree navigation reset the reviewers’ memory and replay cursor. The reviewer’s own session auto-compacts on Pi’s compaction threshold.
- Each review is appended to a per-advisor JSONL file in the session directory under `advisor/<session-id>[.<slug>].jsonl` (a subdirectory, so Pi’s session scan skips it). `/advisor status` and the footer show the cumulative cost restored from that file, so it survives retries and re-enabling.

**Disclosure:** the reviewer model receives the watched transcript (user and assistant text, tool names and arguments, bounded tool results), plus roster and `WATCHDOG.md` guidance. It is a different model call that may go to a different provider. Notes are stored in the Pi transcript.

**Not ported:** subagent scope (Pi has no subagent API to opt agents in), the Jev screen/turn gate (OMP’s eval/judge kernel), and advisor context promotion/re-prime on compaction failure — compaction itself relies on the reviewer session’s Pi auto-compaction.

Verify without provider charges: `python3 ~/.pi/agent/extensions/advisor/test/parity_pi.py`. It runs the real Pi RPC host and real nested reviewer agents against synthetic models in a temporary home.
