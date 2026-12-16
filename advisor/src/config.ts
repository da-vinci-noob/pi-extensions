import type { Model, Api } from "@earendil-works/pi-ai";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { parse as parseYaml } from "yaml";

export const DEFAULT_TOOLS = ["read", "grep", "find"];
export const DEFAULT_NOTES = 4;

/** Wait policy: `off`, a backlog threshold, or `strict` (no 30s cap). */
export type SyncBacklog = "off" | "strict" | number;

export interface AdvisorConfig {
	name: string;
	slug: string;
	enabled: boolean;
	model?: string;
	/** Models to try, in order, when the primary fails. */
	fallbacks: string[];
	tools: string[];
	reviewMode: "turn" | "agent-end";
	reviewInterval: number;
	includeReasoning: boolean;
	instructions: string;
	maxNotesPerUpdate: number;
	/** Undefined inherits the roster's top-level policy. */
	syncBacklog?: SyncBacklog;
}

export interface Roster {
	advisors: AdvisorConfig[];
	sharedInstructions: string;
	watchdog: string;
	syncBacklog: SyncBacklog;
	file?: string;
	/** Top-level `enabled:`; a roster file generally means "on" unless it says otherwise. */
	enabledFromFile: boolean;
}

function slugify(name: string): string {
	return name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "advisor";
}

async function readIfFile(file: string): Promise<string | undefined> {
	try {
		return await fs.readFile(file, "utf8");
	} catch {
		return undefined;
	}
}

async function findRoot(cwd: string): Promise<string> {
	let dir = cwd;
	for (;;) {
		if (await fs.stat(path.join(dir, ".git")).then(() => true, () => false)) return dir;
		const parent = path.dirname(dir);
		if (parent === dir) return cwd;
		dir = parent;
	}
}

/** Candidate files from the agent dir and every directory from the repo root down to cwd. */
async function candidates(cwd: string, agentDir: string, names: string[]): Promise<string[]> {
	const root = await findRoot(cwd);
	const chain: string[] = [];
	for (let dir = root; ; dir = path.dirname(dir)) {
		chain.push(dir);
		if (dir === cwd || dir === path.dirname(dir)) break;
	}
	const files: string[] = [];
	for (const name of names) {
		files.push(path.join(agentDir, name), path.join(root, name), path.join(root, ".pi", name));
		for (const dir of chain.slice().reverse()) files.push(path.join(dir, name), path.join(dir, ".pi", name));
	}
	return [...new Set(files)];
}

const MODES = new Set(["turn", "agent-end"]);

function parseBacklog(value: unknown): SyncBacklog | undefined {
	if (value === "off" || value === "strict") return value;
	if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
	return undefined;
}

function validate(raw: unknown, topNotes: number): AdvisorConfig[] {
	const doc = raw as { advisors?: unknown } | undefined;
	if (!doc || typeof doc !== "object" || !Array.isArray(doc.advisors)) return [];
	const out: AdvisorConfig[] = [];
	for (const entry of doc.advisors) {
		if (!entry || typeof entry !== "object") continue;
		const e = entry as Record<string, unknown>;
		const name = typeof e.name === "string" && e.name.trim() ? e.name.trim() : "Advisor";
		const tools = Array.isArray(e.tools) ? e.tools.filter((t): t is string => typeof t === "string") : DEFAULT_TOOLS;
		const mode = typeof e.reviewMode === "string" && MODES.has(e.reviewMode) ? (e.reviewMode as AdvisorConfig["reviewMode"]) : "turn";
		const interval = typeof e.reviewInterval === "number" && Number.isSafeInteger(e.reviewInterval) && e.reviewInterval > 0 ? e.reviewInterval : 1;
		const budget = typeof e.maxNotesPerUpdate === "number" ? e.maxNotesPerUpdate : topNotes;
		out.push({
			name,
			slug: slugify(name),
			enabled: e.enabled !== false,
			model: typeof e.model === "string" && e.model.trim() ? e.model.trim() : undefined,
			fallbacks: Array.isArray(e.fallbacks) ? e.fallbacks.filter((f): f is string => typeof f === "string" && f.trim().length > 0).map(f => f.trim()) : [],
			tools: tools.length ? tools : [],
			reviewMode: mode,
			reviewInterval: interval,
			includeReasoning: e.includeReasoning !== false,
			instructions: typeof e.instructions === "string" ? e.instructions.trim() : "",
			maxNotesPerUpdate: Number.isFinite(budget) ? budget : DEFAULT_NOTES,
			syncBacklog: parseBacklog(e.syncBacklog),
		});
		// Unknown keys are ignored rather than failing the whole roster.
	}
	return out;
}

export async function loadRoster(cwd: string, agentDir: string): Promise<Roster> {
	let advisors: AdvisorConfig[] = [];
	let sharedInstructions = "";
	const blocks: string[] = [];
	let file: string | undefined;
	let enabledFromFile = true;
	let syncBacklog: SyncBacklog = "off";

	for (const candidate of await candidates(cwd, agentDir, ["WATCHDOG.yml", "WATCHDOG.yaml"])) {
		const body = await readIfFile(candidate);
		if (!body) continue;
		try {
			const doc = parseYaml(body) as Record<string, unknown> | null;
			if (!doc || typeof doc !== "object") continue;
			file ??= candidate;
			if (doc.enabled === false) enabledFromFile = false;
			syncBacklog = parseBacklog(doc.syncBacklog) ?? syncBacklog;
			if (typeof doc.instructions === "string") sharedInstructions += `${sharedInstructions ? "\n\n" : ""}${doc.instructions.trim()}`;
			const budget = typeof doc.maxNotesPerUpdate === "number" ? doc.maxNotesPerUpdate : DEFAULT_NOTES;
			for (const advisor of validate(doc, budget)) {
				const existing = advisors.findIndex(a => a.slug === advisor.slug);
				if (existing >= 0) advisors[existing] = advisor;
				else advisors.push(advisor);
			}
		} catch {
			// A malformed roster is skipped; other files still load.
		}
	}

	for (const candidate of await candidates(cwd, agentDir, ["WATCHDOG.md"])) {
		const body = await readIfFile(candidate);
		if (body?.trim()) blocks.push(body.trim());
	}

	if (advisors.length === 0) {
		advisors = [{ name: "Advisor", slug: "advisor", enabled: true, fallbacks: [], tools: DEFAULT_TOOLS,
			reviewMode: "turn", reviewInterval: 1, includeReasoning: true, instructions: "", maxNotesPerUpdate: DEFAULT_NOTES }];
	}
	return { advisors, sharedInstructions, watchdog: blocks.join("\n\n"), syncBacklog, file, enabledFromFile };
}

/** Resolve `provider/model[:effort]` against the models Pi reports as available. */
export function resolveModel(ref: string | undefined, available: readonly Model<Api>[], fallback: Model<Api> | undefined): Model<Api> | undefined {
	if (!ref) return fallback;
	const [bare, effort] = ref.split(":");
	const candidates = available.filter(model => `${model.provider}/${model.id}` === bare || model.id === bare);
	const chosen = candidates[0];
	if (!chosen) return undefined;
	return effort ? ({ ...chosen, effort } as Model<Api> & { effort?: string }) : chosen;
}
