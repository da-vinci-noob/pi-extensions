# Pi extensions

Extensions for [Pi](https://github.com/earendil-works/pi) (`@earendil-works/pi-coding-agent`), loaded from `~/.pi/agent/extensions/`. Drop a file (or a directory with an `index.ts`) here and run `/reload`.

Each extension is self-contained and opt-in. Orca-managed `@orca-managed-pi-extension` files are generated and tracked by Orca, so they are gitignored here.

## Extensions

| Extension | What it is and what it does |
| --------- | --------------------------- |
| `extended-context.ts` | `/extended-context [on\|off\|status\|refresh]` raises the active model's context window to the full published input limit from models.dev instead of the pricing-tier cut-off, and reports the resulting compaction threshold. |
