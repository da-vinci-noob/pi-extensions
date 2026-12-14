# Transcript Toggle

**Ctrl+O** expands or collapses both thinking blocks and tool output in Pi's main transcript. Clicking a thinking block no longer toggles it. Tool clicks, text selection, and links are unchanged.

The extension follows Pi's configured tool-output shortcut. Its thinking visibility override survives `/reload` without changing your saved preference. Pi's thinking-only controls still own that preference.

## Installation

Pi's extension API does not expose thinking blocks, so the extension hooks the transcript components at runtime. It verifies the layout and assistant-message API it needs, and turns itself off with a warning if a Pi update changes them. Verified on Pi 1.9.0 and 1.10.0; CI runs the latest Pi release.

Try it from this checkout:

```sh
pi -e ./transcript-toggle/index.ts
```

For persistent use, copy `transcript-toggle/index.ts` to `~/.pi/agent/extensions/transcript-toggle.ts` and run `/reload`. No extra dependencies are required.

Once published, you can use `pi install npm:@da-vinci-noob/pi-transcript-toggle` instead.

## Testing

Run `uv run --with pexpect==4.9.0 --with pyte==0.8.2 python transcript-toggle/test/smoke.py` with stock Pi on your PATH. The test runs offline with a synthetic provider in an isolated agent directory. Shared CI runs the same test against the unpacked npm package.
