import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
	CustomEditor,
	type ExtensionAPI,
	type ExtensionContext,
	type FileEntry,
	parseSessionEntries,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import { getSelectPageIndex, Input, matchesKey, stripTerminalSequences, truncateToWidth } from "@earendil-works/pi-tui";

const EDITOR_HISTORY_LIMIT = 100;

function addPrompts(prompts: Map<string, number>, entries: readonly FileEntry[]): void {
	for (const entry of entries) {
		if (entry?.type !== "message" || entry.message?.role !== "user") continue;
		const { content, timestamp } = entry.message;
		const text = typeof content === "string" ? content : Array.isArray(content)
			? content.flatMap((block) => block?.type === "text" && typeof block.text === "string" ? [block.text] : []).join("\n")
			: "";
		// Keep multiline text, but don't put pasted terminal escapes back into an editor.
		const prompt = stripTerminalSequences(text).replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "").trim();
		if (!prompt) continue;
		const time = Number.isFinite(timestamp) ? timestamp : Date.parse(entry.timestamp) || 0;
		if (time >= (prompts.get(prompt) ?? -Infinity)) prompts.set(prompt, time);
	}
}

// shortcut: scan saved sessions on demand; add an incremental index if large profiles make history slow.
async function loadHistory(session: ExtensionContext["sessionManager"], signal: AbortSignal): Promise<string[]> {
	const [defaults, custom] = await Promise.all([
		SessionManager.listAll(undefined, signal),
		SessionManager.listAll(session.getSessionDir(), undefined, signal),
	]);
	const active = session.getSessionFile();
	const files = new Set([...defaults, ...custom].map((entry) => path.resolve(entry.path)));
	if (active) files.delete(path.resolve(active));
	const prompts = new Map<string, number>();
	for (const file of files) {
		signal.throwIfAborted();
		try {
			addPrompts(prompts, parseSessionEntries(await fs.readFile(file, { encoding: "utf8", signal })));
		} catch {
			// A saved session can be removed while the picker is loading.
			signal.throwIfAborted();
		}
	}
	addPrompts(prompts, session.getEntries());
	return [...prompts.entries()].sort((a, b) => b[1] - a[1]).map(([prompt]) => prompt);
}

async function openHistory(ui: ExtensionContext["ui"], rows: readonly string[]): Promise<void> {
	const prompts = rows.map((text) => ({ text, searchable: text.toLowerCase(), preview: text.replace(/\s+/g, " ") }));
	const selected = await ui.custom<string | undefined>((tui, theme, kb, done) => {
		const input = new Input({ prompt: "Search: " });
		let matches = prompts;
		let index = 0;
		const pageSize = () => Math.max(1, Math.min(10, tui.terminal.rows - 9));
		return {
			capturesViewportInput: true,
			get focused() { return input.focused; },
			set focused(value: boolean) { input.focused = value; },
			invalidate() { input.invalidate(); },
			render(width) {
				const count = pageSize();
				const start = Math.max(0, Math.min(index - Math.floor(count / 2), matches.length - count));
				return [
					theme.fg("accent", `Prompt history · all sessions · ${matches.length}/${prompts.length}`),
					...input.render(width),
					...matches.slice(start, start + count).map((row, i) => start + i === index
						? theme.fg("accent", `› ${row.preview}`) : `  ${row.preview}`),
					...(matches.length ? [] : [theme.fg("muted", "No matching prompts")]),
					theme.fg("dim", "↑↓ browse · Enter inserts into editor · Esc cancels"),
				].map((line) => truncateToWidth(line, width, "…"));
			},
			handleInput(data) {
				if (kb.matches(data, "tui.select.cancel")) return done(undefined);
				if (kb.matches(data, "tui.select.confirm")) {
					if (matches[index]) done(matches[index].text);
					return;
				}
				const page = getSelectPageIndex(kb, data, index, matches.length, pageSize());
				if (page !== undefined) index = page;
				else if (kb.matches(data, "tui.select.up")) index = Math.max(0, index - 1);
				else if (kb.matches(data, "tui.select.down")) index = Math.min(Math.max(0, matches.length - 1), index + 1);
				else {
					const previous = input.getValue();
					input.handleInput(data);
					if (input.getValue() !== previous) {
						const terms = input.getValue().toLowerCase().trim().split(/\s+/).filter(Boolean);
						matches = prompts.filter((row) => terms.every((term) => row.searchable.includes(term)));
						index = 0;
					}
				}
				tui.requestRender();
			},
		};
	});
	if (selected !== undefined) ui.setEditorText(selected);
}

export default function (pi: ExtensionAPI) {
	let lifetime: AbortController | undefined;
	pi.on("session_shutdown", () => { lifetime?.abort(); });
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		lifetime?.abort();
		lifetime = new AbortController();
		const { signal } = lifetime;
		const { ui, sessionManager } = ctx;
		const previousEditor = ui.getEditorComponent();
		let loading: Promise<string[]> | undefined;
		const read = () => loading ??= loadHistory(sessionManager, signal).finally(() => { loading = undefined; });
		let browsing = false;
		const show = async () => {
			if (browsing || signal.aborted) return;
			browsing = true;
			try {
				const rows = await read();
				if (!signal.aborted) await openHistory(ui, rows);
			} catch {
				if (!signal.aborted) ui.notify("Could not load prompt history", "warning");
			} finally {
				browsing = false;
			}
		};
		ui.setEditorComponent((tui, theme, keybindings) => {
			const editor = previousEditor?.(tui, theme, keybindings)
				?? new CustomEditor(tui, theme, keybindings, { embedWorkingStatus: true });
			const handle = editor.handleInput.bind(editor);
			editor.handleInput = (data) => {
				if (matchesKey(data, "ctrl+r")) void show();
				else handle(data);
			};
			const add = editor.addToHistory?.bind(editor);
			if (add) {
				// Preserve prompts Pi adds while the cross-session scan is in flight.
				const recent = new Set<string>();
				editor.addToHistory = (text) => {
					recent.delete(text);
					recent.add(text);
					add(text);
				};
				void read().then((rows) => {
					if (signal.aborted) return;
					const saved = new Set(rows);
					for (const prompt of rows.slice(0, EDITOR_HISTORY_LIMIT).reverse()) add(prompt);
					// Pi also adds the old active transcript to editor history on startup.
					for (const prompt of recent) {
						if (!saved.has(prompt.trim())) add(prompt);
					}
				}).catch(() => {}).finally(() => { editor.addToHistory = add; });
			}
			return editor;
		});
	});
}
