import type { ExtensionCommandContext, Theme } from "@earendil-works/pi-coding-agent";
import { Input, matchesKey, replaceControlCharacters, stripTerminalSequences, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { contentText, type Selection, Transcript, type Turn } from "./transcript.ts";

function renderTurn(turn: Turn, theme: Theme, width: number, limit: number, selected: boolean, expanded: boolean): string[] {
	const boxed = selected && width >= 5 && limit >= 4;
	const inner = boxed ? width - 2 : width;
	const rows = limit - (boxed ? 2 : 0);
	const body: string[] = [];
	const add = (label: string, text: string, style: (line: string) => string, max = rows) => {
		const count = Math.min(max, rows - body.length);
		if (count <= 0) return;
		// shortcut: previews are bounded by the viewport; add inner scrolling if full output inspection is needed.
		const sample = `${label}${text}`.slice(0, Math.max(1024, inner * count * 4));
		const safe = stripTerminalSequences(sample).split(/\r?\n/).map(replaceControlCharacters).join("\n");
		const lines = wrapTextWithAnsi(safe, inner);
		const preview = lines.slice(0, count);
		if (lines.length > count || sample.length < label.length + text.length) {
			preview[preview.length - 1] = `${truncateToWidth(preview.at(-1) ?? "", inner - 1, "")}…`;
		}
		for (const line of preview) body.push(style(truncateToWidth(line, inner, "…", true)));
	};
	const marker = selected && !boxed ? "› " : "";
	if (turn.message.role === "user") {
		add(`${marker}${rows === 1 ? "You: " : "You\n"}`, contentText(turn.message.content) || "[empty prompt]", line => theme.style(line, { fg: "userMessageText", bg: "userMessageBg" }), expanded ? rows : 5);
	} else {
		add(`${marker}Assistant${turn.selection ? "" : " · incomplete tools"}`, "", line => theme.fg("accent", line));
		for (const block of turn.message.content) {
			if (block.type === "text") add("", block.text, line => theme.fg("text", line), expanded ? rows : 4);
			else if (block.type === "thinking" && expanded) add("Thinking: ", block.thinking, line => theme.fg("thinkingText", line));
			else if (block.type === "toolCall") add("↳ ", `${block.name}${expanded ? ` ${JSON.stringify(block.arguments)}` : ""}`, line => theme.fg("toolTitle", line));
		}
		for (const result of turn.results) {
			const label = `↳ ${result.toolName} ${result.isError ? "error" : "result"}`;
			const text = contentText(result.content);
			add(`${label}${text ? expanded ? "\n" : ": " : ""}`, text, line => theme.fg(result.isError ? "error" : "toolOutput", line), expanded ? rows : 1);
		}
	}
	if (!boxed) return body;
	const border = (line: string) => theme.fg("accent", line);
	const rule = "─".repeat(inner);
	return [border(`╭${rule}╮`), ...body.map(line => border("│") + line + border("│")), border(`╰${rule}╯`)];
}

/** Pick a transcript cut point without changing the editor or session. */
export async function pickRewind(ctx: ExtensionCommandContext): Promise<{ entryId: string; position: "before" | "at" } | undefined> {
	if (!ctx.hasUI || ctx.mode !== "tui") return;
	const session = ctx.sessionManager;
	const transcript = new Transcript(session.getBranch(), () => session.getTree?.() ?? []);
	if (!transcript.main.length) return;

	return ctx.ui.custom<Selection | undefined>((tui, theme, keys, done) => {
		let input: Input | undefined;
		let expanded = false;
		return {
			focused: false,
			invalidate() { input?.invalidate(); },
			handleInput(data) {
				if (matchesKey(data, "escape") || keys.matches(data, "tui.select.cancel")) {
					if (!input) return done(undefined);
					input = undefined;
					transcript.filter();
				} else if (matchesKey(data, "enter") || keys.matches(data, "tui.select.confirm")) {
					const selection = transcript.turns[transcript.index]?.selection;
					if (selection) return done(selection);
				} else if (matchesKey(data, "ctrl+o")) expanded = !expanded;
				else if (matchesKey(data, "up") || keys.matches(data, "tui.select.up")) transcript.move(-1);
				else if (matchesKey(data, "down") || keys.matches(data, "tui.select.down")) transcript.move(1);
				else if (matchesKey(data, "left")) transcript.move(-1, true);
				else if (matchesKey(data, "right")) transcript.move(1, true);
				else if (input) {
					const previous = input.getValue();
					input.handleInput(data);
					const value = input.getValue();
					if (value !== previous) {
						const safe = replaceControlCharacters(stripTerminalSequences(value));
						if (safe !== value) input.setValue(safe);
						transcript.filter(safe);
					}
				} else if (matchesKey(data, "a") || matchesKey(data, "shift+a")) transcript.showOlder();
				else if (matchesKey(data, "f") || matchesKey(data, "shift+f")) {
					input = new Input({ prompt: "Filter: ", placeholder: "type to search all turns" });
					transcript.filter("");
				} else return;
				tui.requestRender();
			},
			render(width) {
				const height = Math.max(1, tui.terminal.rows);
				const { turns, index, first, variant } = transcript;
				const count = turns.length ? `${index - first + 1}/${turns.length - first}` : "No matching turns";
				const variants = transcript.variants;
				const forks = variants.length;
				const branch = forks ? `   Branch ${variant + 1}/${forks + 1}${variant ? " · sibling" : " · current"}` : "";
				const selected = turns[index];
				const action = selected?.selection?.position === "before" ? "Enter rewind before prompt" : selected?.selection ? "Enter continue here" : "No safe cut here";
				const controls = `↑↓ turns   ←→ ${forks ? "turns / branches" : "prompts"}   Ctrl+O ${expanded ? "collapse" : "expand"}`;
				const footer = [theme.fg("dim", `${action}   Esc ${input ? "clear filter" : "cancel"}`)];
				if (height >= 5) footer.push(theme.fg("dim", `${controls}${transcript.recentStart && !variant && !input ? "   A older" : ""}${input ? "" : "   F filter"}`));
				if (input && height >= 4) {
					input.focused = this.focused;
					footer.push(...input.render(width));
				}
				const heading = theme.fg("accent", ` Rewind   ${count}${branch}`);
				if (height <= 2) return [heading, footer[0]!].slice(0, height).map(line => truncateToWidth(line, width, "…", true));
				const split = forks > 0 && width >= 80 && height >= 8;
				const leftWidth = split ? Math.floor((width - 3) / 2) : width;
				const rightWidth = width - leftWidth - 3;
				const activeWidth = split && variant > 0 ? rightWidth : leftWidth;
				const space = height - footer.length - (split ? 2 : 1);
				const middle = selected ? renderTurn(selected, theme, activeWidth, space, true, expanded) : [];
				const above: string[] = [];
				const below: string[] = [];
				for (let i = index - 1; i >= first && above.length + middle.length < space; i--) {
					const remaining = space - above.length - middle.length;
					above.unshift(...renderTurn(turns[i]!, theme, activeWidth, remaining, false, expanded));
				}
				for (let i = index + 1; i < turns.length && above.length + middle.length + below.length < space; i++) {
					const remaining = space - above.length - middle.length - below.length;
					below.push(...renderTurn(turns[i]!, theme, activeWidth, remaining, false, expanded));
				}
				const padding = Array<string>(space - above.length - middle.length - below.length).fill("");
				const active = [...padding, ...above, ...middle, ...below];
				let body = active;
				if (split) {
					const preview = variant ? transcript.main : variants[0]!;
					const start = variant ? transcript.anchor : 0;
					const previewWidth = variant ? leftWidth : rightWidth;
					const other: string[] = [];
					for (const turn of preview.slice(start, start + 2)) {
						const remaining = Math.min(space, 8) - other.length;
						if (remaining <= 0) break;
						other.push(...renderTurn(turn, theme, previewWidth, remaining, false, false));
					}
					const top = Math.min(padding.length + above.length, space - other.length);
					const join = (left: string, right: string) =>
						truncateToWidth(left, leftWidth, "…", true) + theme.fg("border", " │ ") + truncateToWidth(right, rightWidth, "…", true);
					const currentLabel = theme.fg(variant ? "muted" : "accent", variant ? "Current path · preview" : "Current path");
					const siblingLabel = theme.fg(variant ? "accent" : "muted", variant ? `Sibling ${variant}` : "Sibling 1 · preview");
					body = [join(currentLabel, siblingLabel), ...active.map((line, row) => {
						const peer = other[row - top] ?? "";
						return variant ? join(peer, line) : join(line, peer);
					})];
				}
				return [heading, ...body, ...footer].map(line => truncateToWidth(line, width, "…", true));
			},
		};
	}, {
		overlay: true,
		overlayOptions: { anchor: "top-left", width: "100%", maxHeight: "100%" },
		blocked: { kind: "question", message: "Choose a transcript rewind point" },
	});
}
