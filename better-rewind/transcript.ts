import type { SessionEntry, SessionTreeNode } from "@earendil-works/pi-coding-agent";

export type Selection = { entryId: string; position: "before" | "at" };
type Message = Extract<SessionEntry, { type: "message" }>["message"];
export type Turn = {
	start: number;
	end: number;
	message: Extract<Message, { role: "user" | "assistant" }>;
	results: Extract<Message, { role: "toolResult" }>[];
	selection?: Selection;
};

export function buildTurns(entries: readonly SessionEntry[]): Turn[] {
	const turns: Turn[] = [];
	let pending: Set<string> | undefined;
	for (const [i, entry] of entries.entries()) {
		if (entry.type === "message" && entry.message.role === "user") {
			turns.push({ start: i, end: i, message: entry.message, results: [], selection: { entryId: entry.id, position: "before" } });
			pending = undefined;
		} else if (entry.type === "message" && entry.message.role === "assistant") {
			pending = new Set(entry.message.content.flatMap(block => block.type === "toolCall" ? [block.id] : []));
			turns.push({ start: i, end: i, message: entry.message, results: [],
				selection: pending.size === 0 ? { entryId: entry.id, position: "at" } : undefined,
			});
		} else if (entry.type === "message" && entry.message.role === "toolResult" && pending?.delete(entry.message.toolCallId)) {
			const turn = turns.at(-1)!;
			turn.end = i;
			turn.results.push(entry.message);
			if (pending.size === 0) turn.selection = { entryId: entry.id, position: "at" };
		} else if (entry.type !== "usage" && entry.type !== "label" && entry.type !== "session_info") {
			// Never cut through a tool batch or attach an unrelated result across a context boundary.
			pending = undefined;
		}
	}
	return turns;
}

export function contentText(content: Turn["message"]["content"] | Turn["results"][number]["content"]): string {
	return typeof content === "string" ? content : content.map(block => {
		switch (block.type) {
			case "text": return block.text;
			case "thinking": return block.thinking;
			case "toolCall": return `${block.name} ${JSON.stringify(block.arguments)}`;
			case "image": return "[image]";
		}
	}).filter(Boolean).join("\n");
}

export class Transcript {
	readonly main: Turn[];
	anchor: number;
	recentStart: number;
	variant = 0;
	private alternateIndex = 0;
	private siblingsByParent?: Map<string | null, readonly SessionTreeNode[]>;
	private forks = new Map<number, Turn[][]>();
	private matches?: Turn[];
	private searchText = new WeakMap<Turn, string>();

	private entries: readonly SessionEntry[];
	private getTree: () => SessionTreeNode[];

	constructor(entries: readonly SessionEntry[], getTree: () => SessionTreeNode[], recent = 40) {
		this.entries = entries;
		this.getTree = getTree;
		this.main = buildTurns(entries);
		this.anchor = this.main.length - 1;
		this.recentStart = Math.max(0, this.main.length - recent);
	}

	get variants(): Turn[][] {
		if (this.matches || this.anchor < 0) return [];
		const cached = this.forks.get(this.anchor);
		if (cached) return cached;
		if (!this.siblingsByParent) {
			const roots = this.getTree();
			const children = new Map<string | null, readonly SessionTreeNode[]>([[null, roots]]);
			const stack = [...roots];
			while (stack.length) {
				const node = stack.pop()!;
				children.set(node.entry.id, node.children);
				for (const child of node.children) stack.push(child);
			}
			this.siblingsByParent = children;
		}
		const paths: Turn[][] = [];
		const first = (this.main[this.anchor - 1]?.end ?? -1) + 1;
		for (let i = first; i <= this.main[this.anchor]!.start; i++) {
			const current = this.entries[i]!;
			for (const sibling of this.siblingsByParent.get(current.parentId) ?? []) {
				if (sibling.entry.id === current.id) continue;
				const entries: SessionEntry[] = [];
				for (let node: SessionTreeNode | undefined = sibling; node; node = node.children.at(-1)) entries.push(node.entry);
				const turns = buildTurns(entries);
				if (turns.length) paths.push(turns);
			}
		}
		this.forks.set(this.anchor, paths);
		return paths;
	}

	get turns(): readonly Turn[] {
		return this.variant ? this.variants[this.variant - 1]! : this.matches ?? this.main;
	}

	get first(): number {
		return this.variant || this.matches ? 0 : this.recentStart;
	}

	get index(): number {
		if (this.variant) return this.alternateIndex;
		return this.matches ? this.matches.indexOf(this.main[this.anchor]!) : this.anchor;
	}

	showOlder(): void {
		this.recentStart = 0;
	}

	filter(query?: string): void {
		this.variant = 0;
		if (query === undefined) {
			this.matches = undefined;
			return;
		}
		const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
		if (words.length) this.showOlder();
		this.matches = this.main.filter(turn => {
			if (!words.length) return true;
			let text = this.searchText.get(turn);
			if (text === undefined) {
				text = [contentText(turn.message.content), ...turn.results.map(result => `${result.toolName} ${contentText(result.content)}`)].join("\n").toLowerCase();
				this.searchText.set(turn, text);
			}
			return words.every(word => text.includes(word));
		});
		const selected = this.main[this.anchor];
		if (!selected || !this.matches.includes(selected)) {
			const nearest = this.matches.findLast(turn => turn.start < (selected?.start ?? Infinity)) ?? this.matches.at(-1);
			if (nearest) this.anchor = this.main.indexOf(nearest);
		}
	}

	move(delta: -1 | 1, horizontal = false): void {
		if (horizontal && !this.matches) {
			if (delta === 1 && this.variant < this.variants.length) {
				this.variant++;
				this.alternateIndex = 0;
				return;
			}
			if (this.variant) {
				if (delta === -1) this.variant--;
				this.alternateIndex = 0;
				return;
			}
		}
		const turns = this.turns;
		const index = this.index;
		if (index < 0) return;
		for (let at = index + delta; at >= 0 && at < turns.length; at += delta) {
			if (horizontal && turns[at]!.message.role !== "user") continue;
			if (this.variant) this.alternateIndex = at;
			else {
				this.anchor = this.matches ? this.main.indexOf(turns[at]!) : at;
				if (this.anchor < this.recentStart) this.showOlder();
			}
			return;
		}
		if (this.variant && delta === -1) {
			this.variant = 0;
			this.move(-1);
		}
	}
}
