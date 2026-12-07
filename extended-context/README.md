# Extended context for Pi

`/extended-context on` uses the full known context window instead of the pricing-tier cut-off. Premium token pricing may apply above the standard window.

**What you'll see:** `/extended-context status` reports the active model and its current window, the standard and full windows if they differ, and the token threshold at which Pi will compact the session. Some models have no larger known window.

## Enable on startup

From this directory, copy [`extended-context.json.example`](extended-context.json.example) into your Pi agent directory:

```sh
cp -i extended-context.json.example ~/.pi/agent/extended-context.json
```

Run `/reload`, then `/extended-context status` to check the active window. Run `/extended-context refresh` to cache published input limits from models.dev; otherwise the extension uses Pi's model catalog. `/extended-context off` saves the off setting for future sessions.
