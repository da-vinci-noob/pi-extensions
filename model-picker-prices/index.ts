// shortcut: Pi has no hook for /model, so decorate the exported 1.7 picker and its private list state; recheck after updates.
import type { Api, Model, ModelCostRates } from "@earendil-works/pi-ai";
import { type ExtensionAPI, ModelSelectorComponent, type Theme } from "@earendil-works/pi-coding-agent";
import {
	type Container,
	getKeybindings,
	getSelectPageIndex,
	type Input,
	matchesKey,
	replaceControlCharacters,
	stripTerminalSequences,
	Text,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";

const PRICE_WIDTH = 12;
const PAGE_SIZE = 10;
const PANE_THRESHOLD = 72;
const PROVIDER_HINT = "↑↓ providers · Enter/→ models · type to search · Esc close";
const MODEL_HINT = "← providers · ↑↓ models · Enter select · Esc close";

/** `3`, `0.25`, `12.5`: one per-million rate; `?` when the catalog number is unusable. */
function formatRate(rate: number): string {
	if (!Number.isFinite(rate) || rate < 0) return "?";
	if (rate > 0 && rate < 0.01) {
		return rate.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 20 });
	}
	const fixed = rate >= 100 ? String(Math.round(rate)) : rate >= 10 ? rate.toFixed(1) : rate.toFixed(2);
	return fixed.includes(".") ? fixed.replace(/\.?0+$/, "") : fixed;
}

/** `$3/15` per-million input/output; `—` when the catalog lists no rate. */
function formatPrice(cost: ModelCostRates): string {
	return cost.input > 0 || cost.output > 0 ? `$${formatRate(cost.input)}/${formatRate(cost.output)}` : "—";
}

/** `$2 in · $10 out · $0.1 cache per M`, or `price not listed`. */
function formatDetail(cost: ModelCostRates): string {
	if (!(cost.input > 0 || cost.output > 0)) return "price not listed";
	const parts = [`$${formatRate(cost.input)} in`, `$${formatRate(cost.output)} out`];
	if (cost.cacheRead > 0) parts.push(`$${formatRate(cost.cacheRead)} cache`);
	if (cost.cacheWrite > 0) parts.push(`$${formatRate(cost.cacheWrite)} cache write`);
	return `${parts.join(" · ")} per M`;
}

interface ModelItem {
	provider: string;
	model: Model<Api>;
}

interface PickerInternals {
	activeModels: ModelItem[];
	filteredModels: ModelItem[];
	selectedIndex: number;
	listContainer: Container;
	modelRuntime: {
		getProviders(): readonly { id: string }[];
		getProviderAuthStatus(id: string): { configured: boolean };
	};
	tui: { terminal?: { rows: number }; requestRender(): void };
	invalidate(): void;
	getSearchInput(): Input;
	filterModels(query: string, preferredModel?: Model<Api>): void;
	updateList(): void;
	render: ModelSelectorComponent["render"];
	handleInput: ModelSelectorComponent["handleInput"];
	handleMouse: ModelSelectorComponent["handleMouse"];
	__modelPickerPrices?: boolean;
	__modelProviderPane?: boolean;
}

interface ProviderRow {
	id?: string;
	count: number;
	configured: boolean;
}

interface ProviderPane {
	provider?: string;
	focused: boolean;
	source?: ModelItem[];
	rows: ProviderRow[];
	top: number;
	visible: number;
}

const panes = new WeakMap<PickerInternals, ProviderPane>();

function providerPane(picker: PickerInternals): ProviderPane {
	let pane = panes.get(picker);
	if (!pane) {
		pane = { focused: !picker.getSearchInput().getValue(), rows: [], top: 0, visible: 0 };
		panes.set(picker, pane);
	}
	if (pane.source !== picker.activeModels) {
		const counts = new Map<string, number>();
		for (const { provider } of picker.activeModels) counts.set(provider, (counts.get(provider) ?? 0) + 1);
		const ids = new Set([...picker.modelRuntime.getProviders().map(({ id }) => id), ...counts.keys()]);
		const providers = Array.from(ids, (id) => ({
			id,
			count: counts.get(id) ?? 0,
			configured: counts.has(id) || picker.modelRuntime.getProviderAuthStatus(id).configured,
		}));
		providers.sort((a, b) => Number(b.configured) - Number(a.configured) || a.id.localeCompare(b.id));
		pane.rows = [{ count: picker.activeModels.length, configured: true }, ...providers];
		pane.source = picker.activeModels;
	}
	return pane;
}

function selectProvider(picker: PickerInternals, pane: ProviderPane, row: ProviderRow): void {
	if (pane.provider !== row.id) {
		const selected = picker.filteredModels[picker.selectedIndex]?.model;
		pane.provider = row.id;
		picker.selectedIndex = 0;
		picker.filterModels(picker.getSearchInput().getValue(), selected);
	}
	picker.tui.requestRender();
}

function sidebarWidth(width: number): number {
	return Math.min(28, Math.floor(width / 4));
}

function pad(text: string, width: number): string {
	return truncateToWidth(text, width, "…", true);
}

function textOf(text: Text): string {
	return (text as unknown as { text: string }).text;
}

/** Right-align each visible row's price and describe the highlighted model. */
function addPrices(picker: PickerInternals): void {
	const rows = picker.filteredModels;
	const start = Math.max(0, Math.min(picker.selectedIndex - Math.floor(PAGE_SIZE / 2), rows.length - PAGE_SIZE));
	const end = Math.min(start + PAGE_SIZE, rows.length);
	const children = picker.listContainer.children;

	for (let index = 0; index < end - start; index++) {
		const row = children[index];
		const item = rows[start + index];
		if (!(row instanceof Text) || !item) continue;
		const line = textOf(row);
		const price = truncateToWidth(formatPrice(item.model.cost), PRICE_WIDTH);
		const cell = " ".repeat(PRICE_WIDTH - visibleWidth(price)) + price;
		children[index] = {
			invalidate() {
				row.invalidate();
			},
			render(width: number) {
				if (width < 44) return row.render(width);
				return [`${pad(line, width - PRICE_WIDTH - 1)} ${cell}`];
			},
		};
	}

	const selected = rows[picker.selectedIndex];
	const nameIndex = children.findIndex((child, i) => i >= end - start && child instanceof Text && stripTerminalSequences(textOf(child)).startsWith("  Model Name:"));
	if (!selected || nameIndex < 0) return;
	const details = [`  ${formatDetail(selected.model.cost)}`];
	for (const tier of selected.model.cost.tiers ?? []) {
		const threshold = tier.inputTokensAbove.toLocaleString("en-US");
		details.push(`  Above ${threshold} input tokens: ${formatDetail(tier)}`);
	}
	for (const [offset, line] of details.entries()) {
		children.splice(nameIndex + 1 + offset, 0, new Text(line, 0, 0));
	}
}

export default function (pi: ExtensionAPI) {
	const picker = ModelSelectorComponent.prototype as unknown as PickerInternals;
	const { updateList, filterModels, render, handleInput, handleMouse } = picker;
	if (picker.__modelProviderPane || ![updateList, filterModels, render, handleInput, handleMouse].every((fn) => typeof fn === "function")) return;
	picker.__modelProviderPane = true;

	let currentTheme: (() => Theme) | undefined;
	pi.on("session_start", (_event, ctx) => {
		const ui = ctx.ui;
		currentTheme = () => ui.theme;
	});
	const color = (token: "accent" | "success" | "muted" | "borderMuted", text: string) => currentTheme?.().fg(token, text) ?? text;

	// Do not stack pricing decorators when /reload brings this in over the prices-only version.
	if (!picker.__modelPickerPrices) {
		picker.__modelPickerPrices = true;
		picker.updateList = function (this: PickerInternals) {
			updateList.call(this);
			if (this.listContainer?.children && this.filteredModels) addPrices(this);
		};
	}

	picker.filterModels = function (this: PickerInternals, query, preferredModel) {
		const provider = panes.get(this)?.provider;
		if (provider === undefined) return filterModels.call(this, query, preferredModel);
		// Keep Pi's own fuzzy search and refresh/selection logic, scoped to this provider.
		const active = this.activeModels;
		this.activeModels = active.filter((item) => item.provider === provider);
		try {
			filterModels.call(this, query, preferredModel);
		} finally {
			this.activeModels = active;
		}
	};

	picker.render = function (this: PickerInternals, width) {
		if (!this.activeModels || !this.modelRuntime?.getProviders) return render.call(this, width);
		const pane = providerPane(this);
		if (pane.focused) this.getSearchInput().focused = false;
		const index = pane.rows.findIndex((row) => row.id === pane.provider);
		const selected = pane.rows[index];
		const title = pane.provider === undefined ? "All available models" : replaceControlCharacters(pane.provider);
		const count = this.filteredModels.length;
		const summary = selected?.configured === false ? `${title} · not configured · /login` : `${title} · ${count} model${count === 1 ? "" : "s"}`;
		const hint = pane.focused ? PROVIDER_HINT : MODEL_HINT;
		if (width < PANE_THRESHOLD) {
			pane.visible = 1;
			const lines = [...render.call(this, width)];
			lines[0] = truncateToWidth(color("accent", ` ${pane.focused ? "› " : ""}Providers: ${summary}`), width);
			return [...lines, truncateToWidth(color("muted", hint), width)];
		}
		const side = sidebarWidth(width);
		const right = width - side - 5;
		const models = render.call(this, right);
		// Keep the native input at its original row so mouse events still hit it.
		const height = Math.max(models.length - 1, Math.min(18, (this.tui.terminal?.rows ?? 24) - 6));
		pane.visible = Math.max(1, height - 3);
		pane.top = Math.max(0, Math.min(pane.top, Math.max(0, pane.rows.length - pane.visible)));
		if (index < pane.top) pane.top = Math.max(0, index);
		if (index >= pane.top + pane.visible) pane.top = index - pane.visible + 1;
		const border = (text: string) => color("borderMuted", text);
		const lines = [border("╭─ ") + color("accent", "Models") + border(` ${"─".repeat(side - 9)}┬${"─".repeat(right + 2)}╮`)];
		for (let y = 1; y <= height; y++) {
			const row = y >= 3 && y < pane.visible + 3 ? pane.rows[pane.top + y - 3] : undefined;
			let left = y === 1 ? color(pane.focused ? "accent" : "muted", " Providers") : y === 2 ? border(" " + "─".repeat(side - 2)) : "";
			if (row) {
				const active = row.id === pane.provider;
				const mark = active ? color("accent", "›") : " ";
				const dot = row.id === undefined ? "" : color(row.configured ? "success" : "muted", row.configured ? "● " : "○ ");
				const count = row.configured ? String(row.count) : "";
				const name = replaceControlCharacters(row.id ?? "All models");
				const label = active ? color("accent", name) : row.configured ? name : color("muted", name);
				left = pad(`${mark} ${dot}${label}`, side - count.length - 1) + color("muted", count);
			}
			const content = y === 1 ? color("accent", summary) : y < models.length - 1 ? models[y] ?? "" : "";
			lines.push(border("│") + pad(left, side) + border("│") + " " + pad(content, right) + " " + border("│"));
		}
		lines.push(border(`├${"─".repeat(side)}┴${"─".repeat(right + 2)}┤`));
		lines.push(border("│") + pad(color("muted", ` ${hint}`), width - 2) + border("│"));
		lines.push(border(`╰${"─".repeat(width - 2)}╯`));
		return lines;
	};

	picker.handleInput = function (this: PickerInternals, data) {
		const pane = panes.get(this);
		if (!pane) return handleInput.call(this, data);
		const kb = getKeybindings();
		if (matchesKey(data, "left")) {
			pane.focused = true;
			this.getSearchInput().focused = false;
			return this.tui.requestRender();
		}
		if (pane.focused) {
			const index = Math.max(0, pane.rows.findIndex((row) => row.id === pane.provider));
			const length = pane.rows.length;
			const next = kb.matches(data, "tui.select.down") ? (index + 1) % length
				: kb.matches(data, "tui.select.up") ? (index + length - 1) % length
				: getSelectPageIndex(kb, data, index, length, Math.max(1, pane.visible));
			if (next !== undefined) return selectProvider(this, pane, pane.rows[next]);
			pane.focused = false;
			this.getSearchInput().focused = true;
			if (matchesKey(data, "right") || kb.matches(data, "tui.select.confirm")) return this.tui.requestRender();
		}
		handleInput.call(this, data);
	};

	picker.handleMouse = function (this: PickerInternals, event) {
		const pane = panes.get(this);
		if (!pane || event.width < PANE_THRESHOLD) return handleMouse.call(this, event);
		const side = sidebarWidth(event.width);
		if (event.x > 0 && event.x <= side && event.y >= 3 && event.y < pane.visible + 3 && event.type === "press" && event.button === "left") {
			const row = pane.rows[pane.top + event.y - 3];
			if (!row) return;
			pane.focused = true;
			this.getSearchInput().focused = false;
			selectProvider(this, pane, row);
			return { handled: true, target: { component: this, originX: event.screenX - event.x, originY: event.screenY - event.y, width: event.width, height: event.height } };
		}
		const x = event.x - side - 3;
		const width = event.width - side - 5;
		if (x < 0 || x >= width) return;
		const result = handleMouse.call(this, { ...event, x, width });
		if (result?.focus) pane.focused = false;
		return result;
	};
}
