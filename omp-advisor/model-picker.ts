import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Input, SelectList, fuzzyFilter, truncateToWidth } from "@earendil-works/pi-tui";

export function pickAdvisorModel(ctx: ExtensionContext, keys: string[], initialQuery = "") {
	const title = "Choose an Advisor model";
	return ctx.ui.custom<string | undefined>((tui, theme, kb, done) => {
		const input = new Input({ prompt: "Search: ", placeholder: "Type a model or provider", placeholderStyle: text => theme.fg("dim", text) });
		const items = keys.map(key => ({ value: key, label: key }));
		input.setValue(initialQuery);
		function filter() {
			const matches = fuzzyFilter(items, input.getValue().trim(), item => item.label);
			const list = new SelectList(matches, 10, {
				selectedPrefix: text => theme.fg("accent", text),
				selectedText: text => theme.fg("accent", text),
				description: text => theme.fg("muted", text),
				scrollInfo: text => theme.fg("dim", text),
				noMatch: () => theme.fg("warning", "  No matching models"),
			});
			list.onSelect = item => done(item.value);
			list.onCancel = () => done(undefined);
			return list;
		}
		let list = filter();
		return {
			capturesViewportInput: list.capturesViewportInput,
			get focused() { return input.focused; },
			set focused(value: boolean) { input.focused = value; },
			handleInput(data: string) {
				if (kb.matches(data, "tui.select.up") || kb.matches(data, "tui.select.down") ||
					kb.matches(data, "tui.select.pageUp") || kb.matches(data, "tui.select.pageDown") ||
					kb.matches(data, "tui.select.confirm") || kb.matches(data, "tui.select.cancel")) {
					list.handleInput(data);
				} else {
					const previous = input.getValue();
					input.handleInput(data);
					if (input.getValue() !== previous) list = filter();
				}
				tui.requestRender();
			},
			render(width: number) {
				return [
					truncateToWidth(theme.fg("accent", theme.bold(title)), width),
					...input.render(width),
					...list.render(width).map(line => truncateToWidth(line, width)),
					truncateToWidth(theme.fg("dim", "↑↓ move · Enter select · Esc cancel"), width),
				];
			},
			invalidate() { input.invalidate(); list.invalidate(); },
		};
	}, { blocked: { kind: "question", message: title } });
}
