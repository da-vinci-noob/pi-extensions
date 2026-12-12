# Better Rewind

Browse the current transcript in Pi 1.8.0’s terminal UI and fork from an earlier turn without losing the original conversation. Install `better-rewind/` in Pi’s extensions directory and run `/reload`. With an empty editor and no active turn, press **Esc Esc** within 500 ms. `/rewind` opens the same view. Pi’s `doubleEscapeAction: "none"` still disables the gesture.

## Installation

Once published, run this in your terminal:

```sh
pi install npm:@da-vinci-noob/pi-better-rewind
```

Then run `/reload` inside Pi.

![Pi's Rewind view with user and assistant turns, a recorded tool result, and an outline around the selected reply.](screenshot.png)

- **↑ / ↓** step through transcript turns; **← / →** jump between prompts. At a fork, **→** opens or cycles sibling paths, **←** returns, and **↑** above a sibling's first turn returns above the fork.
- **Ctrl+O** expands text, thinking, and tool previews; **A** reveals older turns. The picker opens on the latest turn; stepping above the recent history also reveals older turns.
- **F** filters the whole active session branch by case-insensitive substrings (all query terms must occur); **Esc** clears the filter, or closes the picker if no filter is open. **Enter** forks before the outlined prompt (restoring its text as a draft) or through the outlined reply. It does not rerun tools, submit the draft, or revert workspace files. `/rewind undo` returns to the original saved session. Pi’s editor API restores text only; reattach any images before submitting.

Tool results with matching call IDs fold into a complete assistant batch; an incomplete batch is visible but cannot be selected. At a fork, a wide terminal shows the current path on the left and one sibling on the right, with a bounded preview of the unfocused path. Narrow terminals show only the focused path and a branch counter. Siblings follow their newest child chain.

These are themed text previews, not Pi's live transcript renderers. PageUp/PageDown, mouse-wheel scrolling, and click-to-select are not implemented; use the arrow keys to change the selection. Ctrl+O reveals more detail but does not scroll within an oversized turn.

## How it works

```mermaid
flowchart TD
    Open["Open /rewind or press Esc Esc"] --> Browse["Browse the transcript and outline a turn"]
    Browse -->|Enter on a user prompt| Prompt["Fork before the prompt and restore it as a draft"]
    Browse -->|Enter on an assistant reply| Reply["Fork through the reply"]
    Prompt --> Preserve["Keep the original session for /rewind undo"]
    Reply --> Preserve
```

Offline tests: `node --test better-rewind/transcript.test.ts` (Node 24+). With both session-view extensions installed, `python3 tests/session_views.py` also covers the real Esc Esc, fork, and undo flow.
