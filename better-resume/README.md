# Better Resume

Replaces `/resume` in Pi 1.8.0’s terminal UI with a searchable session browser and conversation preview. Install `better-resume/` in Pi’s extensions directory and run `/reload`. The existing resume keybinding, if set, opens the same picker. Pi’s startup `--resume` is unchanged.

## Installation

Once published, run this in your terminal:

```sh
pi install npm:@da-vinci-noob/pi-better-resume
```

Then run `/reload` inside Pi.

![Pi's Resume picker showing a searchable session list beside the selected session's latest prompt and message.](screenshot.png)

- `/resume` opens the picker; `/resume <query>` starts with a search. `/resume --native` opens Pi’s original picker, including its missing-folder recovery flow.
- Start in the current project. **Tab** loads all projects on demand and toggles scope. A custom Pi session directory is respected.
- Type to search titles, project paths, IDs, or the full user/assistant text indexed by Pi. Exact metadata matches and metadata substrings come first, then literal transcript matches. Fuzzy matching is limited to metadata. Within a match tier, pinned cards come first, then sessions grouped by last activity day.
- Use **↑/↓** and **Page Up/Down** to move, **Ctrl+P** to toggle a pin, **Enter** to resume, or **Esc** to close. The current session is marked. Pins live in `better-resume-pins.json` in Pi’s agent directory, separate from session files.
- Related sessions are nested under their parent and collapsed by default. Select a parent and press **Ctrl+O** to show or hide its children. Search and ID jumps still see every session; pinned children and children whose parent is outside the current view remain visible.
- The selected preview sits beside the cards on wide terminals and below them on narrow terminals. It puts the last user prompt and latest text message at the top. When the newest message is a user prompt, it's shown as `Last prompt` rather than repeated as `Last message`. Below that are metadata, the opening prompt, and up to four earlier excerpts as space permits. The picker reads backward past tool output to find the latest prompt. Excerpts follow file order, not the active branch.
- `--id <prefix>` tries the current project first, then all projects if there are no local matches. A unique match proceeds directly; multiple matches open a picker restricted to those candidates. Switching to a different project directory requires confirmation; aliases of the same directory do not. If a project directory is gone, the picker gives native Pi recovery instructions instead of continuing elsewhere or making a copy.

## How it works

```mermaid
flowchart TD
    Open["Open /resume"] --> Local["Browse this project's sessions"]
    Local -->|Tab| Global["Browse all projects"]
    Local --> Preview["Search and preview a session"]
    Global --> Preview
    Preview -->|Enter| Scope{"Different project folder?"}
    Scope -->|No| Resume["Resume the selected session"]
    Scope -->|Yes| Confirm["Confirm the folder switch, then resume"]
```

Offline test (Node 22.19+): `node better-resume/test/picker.test.mjs /path/to/node_modules/@earendil-works/pi-coding-agent`

With both session-view extensions installed, `python3 tests/session_views.py` exercises the real terminal integration offline at wide and narrow widths.
