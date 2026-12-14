# Transcript Toggle

**Ctrl+O** expands or collapses thinking blocks and tool output together in Pi's main transcript. Clicking a thinking block is disabled in that mode. Tool clicks, text selection, and links are unchanged.

## Thinking block modes

Use `/thinking-blocks` to open a picker, or pass a mode directly:

| Mode | Command | Behavior |
| --- | --- | --- |
| Always expanded (default) | `/thinking-blocks expanded` | Thinking is always visible. Clicking it does nothing. Ctrl+O toggles tool output only. |
| Always collapsed | `/thinking-blocks collapsed` | Thinking shows only the `Thinking...` label. Clicking it does nothing. Ctrl+O toggles tool output only. |
| Click to toggle | `/thinking-blocks click` | Clicking a thinking block toggles that block. Ctrl+O toggles tool output only. |
| Sync with tool output | `/thinking-blocks sync` | Ctrl+O expands or collapses both thinking and tool output together. Clicking thinking does nothing. |

New sessions start in **Always expanded**. The chosen mode is stored in the session and survives `/reload` and resuming that session. These modes override the saved Pi `hideThinkingBlock` setting for display; tool-output `Ctrl+O` follows Pi's configured `app.tools.expand` shortcut.

## Installation

Pi's extension API does not expose thinking blocks, so the extension hooks the transcript components at runtime. It verifies the layout and assistant-message API it needs, and turns itself off with a warning if a Pi update changes them. Verified on Pi 1.9.0 and 1.10.0; CI runs the latest Pi release.

Try it from this checkout:

```sh
pi -e ./transcript-toggle/index.ts
```

For persistent use, copy `transcript-toggle/index.ts` to `~/.pi/agent/extensions/transcript-toggle.ts` and run `/reload`. No extra dependencies are required.

Install the published package instead:

```sh
pi install npm:@da-vinci-noob/pi-transcript-toggle
```

## Testing

Run `uv run --with pexpect==4.9.0 --with pyte==0.8.2 python transcript-toggle/test/smoke.py` with stock Pi on your PATH. The test runs offline with a synthetic provider in an isolated agent directory. Shared CI runs the same test against its shared Pi `@latest` install.
