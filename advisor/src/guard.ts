import type { AgentMessage } from "@earendil-works/pi-agent-core";

export type Severity = "nit" | "concern" | "blocker";
const RANK: Record<Severity, number> = { nit: 0, concern: 1, blocker: 2 };

export function rank(severity: Severity = "nit"): number {
	return RANK[severity];
}

/** Case- and punctuation-insensitive key, so "Stop." and "  stop " collide. */
export function normalizeNote(note: string): string {
	return note.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** Short, content-free notes that flood the transcript without saying anything. */
const NOISE = new Set([
	"stop", "stop here", "stop now", "halt", "abort", "done", "task done", "task complete",
	"complete", "finished", "ok", "okay", "ok done", "no issue", "no issues", "no issue continue",
	"no concerns", "no concern", "nothing to add", "nothing to flag", "nothing to report",
	"no notes", "no further input", "no further input needed", "no further input required",
]);

export interface Note {
	severity: Severity;
	note: string;
	advisor?: string;
}

/**
 * Admission control for `advise`, mirroring OMP: drop noise and repeats, and cap
 * non-blockers per review. Every rejection states its real reason.
 */
export class EmissionGuard {
	#seen = new Map<string, number>();
	#accepted = 0;
	#budget: number;

	constructor(budget: number) {
		this.#budget = Math.max(1, Math.min(32, budget));
	}

	beginUpdate() {
		this.#accepted = 0;
	}

	admit(note: string, severity: Severity = "nit"): { ok: true } | { ok: false; reason: string } {
		const text = note.trim();
		const key = normalizeNote(text);
		if (!key) return { ok: false, reason: "rejected: empty note." };
		if (NOISE.has(key)) return { ok: false, reason: "rejected: content-free note; stay silent instead." };
		const prior = this.#seen.get(key);
		if (prior !== undefined && rank(severity) <= prior) {
			return { ok: false, reason: "rejected: duplicate of advice already delivered." };
		}
		if (severity !== "blocker" && this.#accepted >= this.#budget) {
			return { ok: false, reason: `rejected: per-review budget of ${this.#budget} non-blockers used.` };
		}
		this.#seen.set(key, rank(severity));
		if (severity !== "blocker") this.#accepted++;
		return { ok: true };
	}

	reset() {
		this.#seen.clear();
		this.#accepted = 0;
	}
}

const TOOL_ARG_LIMIT = 400;
const RESULT_LIMIT = 1_200;
const DELTA_LIMIT = 40_000;

function text(blocks: unknown, limit: number): string {
	if (typeof blocks === "string") return blocks.slice(0, limit);
	if (!Array.isArray(blocks)) return "";
	let out = "";
	for (const block of blocks) {
		if (block?.type !== "text" || typeof block.text !== "string") continue;
		out += block.text;
		if (out.length >= limit) break;
	}
	return out.slice(0, limit);
}

/** Render only messages the reviewer has not seen, bounded, without images. */
export function renderDelta(messages: readonly AgentMessage[], from: number, includeReasoning: boolean): string {
	const lines: string[] = [];
	for (const message of messages.slice(from)) {
		if (message.role === "user") {
			const body = text(message.content, 4_000);
			if (body) lines.push(`## user\n${body}`);
		} else if (message.role === "assistant") {
			const parts: string[] = [];
			for (const block of Array.isArray(message.content) ? message.content : []) {
				if (block.type === "text" && block.text?.trim()) parts.push(block.text);
				else if (block.type === "thinking" && includeReasoning && block.thinking?.trim()) parts.push(`_thinking:_ ${block.thinking}`);
				else if (block.type === "toolCall") {
					const args = JSON.stringify(block.arguments ?? {});
					parts.push(`_tool call:_ ${block.name} ${args.length > TOOL_ARG_LIMIT ? `${args.slice(0, TOOL_ARG_LIMIT)}…` : args}`);
				}
			}
			if (parts.length) lines.push(`## assistant\n${parts.join("\n")}`);
		} else if (message.role === "toolResult") {
			const body = text(message.content, RESULT_LIMIT);
			lines.push(`## tool result (${message.toolName}${message.isError ? ", error" : ""})\n${body || "(empty)"}`);
		}
	}
	let out = lines.join("\n\n");
	if (out.length > DELTA_LIMIT) out = `…(earlier update omitted)\n${out.slice(-DELTA_LIMIT)}`;
	return out;
}

export function formatBatch(notes: readonly Note[]): string {
	return notes.map(n => {
		const who = n.advisor ? ` advisor="${escapeAttribute(n.advisor)}"` : "";
		const severity = n.severity ? ` severity="${n.severity}"` : "";
		return `<advisory${who}${severity} guidance="weigh, don't blindly obey">\n${escapeText(n.note)}\n</advisory>`;
	}).join("\n");
}

function escapeText(value: string): string {
	return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\u0000", "");
}

function escapeAttribute(value: string): string {
	return escapeText(value).replaceAll('"', "&quot;");
}
