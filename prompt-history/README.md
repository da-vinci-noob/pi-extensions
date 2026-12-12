# Prompt History

Press **Ctrl+R** in Pi's terminal editor to search your saved user prompts across sessions, including the current session. Type one or more words to narrow the list; every word must match, in any order. Use **↑/↓** to browse, **Enter** to insert the highlighted prompt as a draft, or **Esc** to cancel.

## Installation

Once published, run this in your terminal:

```sh
pi install npm:@da-vinci-noob/pi-prompt-history
```

Then run `/reload` inside Pi.

**What you'll see:** The picker shows matching prompts and a match count. Selecting one restores its full text, including line breaks. It does not submit the prompt or switch sessions.

![Pi's Prompt history picker with a search box, four saved prompts, and an Enter inserts into editor hint.](screenshot.png)

## How it works

```mermaid
flowchart TD
    Open["Press Ctrl+R in the editor"] --> History["Search saved prompts across sessions"]
    History -->|Enter on a match| Insert["Insert the full prompt as an unsent draft"]
    History -->|Esc| Cancel["Close the picker without changing the draft"]
```
