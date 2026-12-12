# Extended context for Pi

`/extended-context on` uses the full known context window instead of the pricing-tier cut-off. Premium token pricing may apply above the standard window.

## Installation

Once published, run this in your terminal:

```sh
pi install npm:@da-vinci-noob/pi-extended-context
```

Then run `/reload` inside Pi.

**What you'll see:** `/extended-context` (or `/extended-context status`) reports the active model and its current window, the standard and full windows if they differ, and the token threshold at which Pi will compact the session. It does not change the saved setting. Some models have no larger known window.

## Enable on startup

From this directory, copy [`extended-context.json.example`](extended-context.json.example) into your Pi agent directory:

```sh
cp -i extended-context.json.example ~/.pi/agent/extended-context.json
```

Run `/reload`, then run `/extended-context refresh` once to cache the published input limits from models.dev for future sessions. Until you refresh, `true` enables extended context using only Pi's model catalog, which may still show a smaller window. Check the active window with `/extended-context status`. `/extended-context off` saves the off setting for future sessions.

## How it works

```mermaid
flowchart TD
    Start["Start Pi, reload, or switch models"] --> Enabled{"Extended context enabled?"}
    Enabled -->|No| Standard["Apply the standard window"]
    Enabled -->|Yes| Full["Apply an eligible cached input limit or Pi's catalog window"]
    Standard --> Status["/extended-context status shows the window and compaction threshold"]
    Full --> Status
```

Offline test from the repository root: `python3 extended-context/test/toggle.py`.
