# OMP-style Advisor for Pi

An opt-in, passive reviewer for Pi 1.7, installed under `~/.pi/agent/extensions/omp-advisor/`. It is independent of `pi-advisor-flow` (`/advisor`, `/advisor-manual`, `ask_advisor`) and does not modify its settings. OMP implements the original behavior in its native Advisor runtime (`docs/advisor-watchdog.md`, `src/advisor/runtime.ts`, and `src/session/session-advisors.ts` in the OMP checkout).

After `/reload`, use:

```text
/omp-advisor
/omp-advisor on luna
/omp-advisor on agent-end
/omp-advisor on provider/model
/omp-advisor status
/omp-advisor off
```

Selecting a model asks for consent before enabling reviews. The default cadence reviews completed turns, including tool-call turns; `agent-end` reviews at the final boundary. Run `/omp-advisor` (or `/omp-advisor on`) to show all available models. In the terminal picker, type to filter by provider or model ID, use ↑/↓ to move, and press Enter to select. A partial name such as `luna` pre-fills the search; a full `provider/model` key skips the picker. RPC clients receive a plain selection dialog. You can also use `/omp-advisor on provider/model agent-end` to set the model and cadence directly. `pi --omp-advisor provider/model` enables turn review at interactive or RPC startup. Activation is in memory only; reload, resume, and new sessions start off. Print and JSON modes are not supported.

Reviews run in the background, one at a time, with a 25-second deadline. If more turns finish while the reviewer is busy, it reviews the latest bounded snapshot rather than falling behind on every update. A concrete finding becomes a visible, severity-labelled advisory message in the primary's context at a safe append point. Malformed notes are discarded with a warning, not injected as raw output. Both a review failure and silence leave primary work alone. It never blocks tools, starts a new primary turn, or restarts an interrupted run. Advice that arrives after the run ends is visible immediately and available to the model on the next user request. Turn mode can make up to one additional model request per completed turn; use `agent-end` for fewer calls.

**Disclosure:** The reviewer provider receives up to 1,000 characters of the latest user message and 10 recent assistant text excerpts or tool-name/status records since that message. Text is not redacted and still may contain sensitive information. No tool arguments/results, thinking, images, git data, or direct workspace reads are sent. Advisor notes are saved in the Pi transcript as normal custom messages. There is no `WATCHDOG.yml` roster, workspace-tool grant, fallback chain, or automatic continuation in this port.

To verify without live provider charges, run `NODE_PATH="$HOME/.pi/agent/install/releases/$(pi --version)/node_modules" bun test ~/.pi/agent/extensions/omp-advisor/index.test.ts` and `python3 ~/.pi/agent/extensions/omp-advisor/test/isolated_pi.py --timeout`. The second command starts the real Pi RPC host with a temporary home and synthetic models; it also reports whether another extension's requested continuation causes an early `agent-end` review.
