import type { Api, Model } from "@earendil-works/pi-ai";
import {
	createAgentSession, DefaultResourceLoader, getAgentDir, SessionManager,
	type AgentSession, type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { Type } from "typebox";
import type { AdvisorConfig } from "./config.ts";
import { EmissionGuard, type Note, type Severity } from "./guard.ts";

const SYSTEM_PROMPT = new URL("../prompts/system.md", import.meta.url);
const REVIEW_TIMEOUT_MS = 90_000;
const EFFORTS = new Set(["minimal", "low", "medium", "high", "xhigh", "max"]);

export interface ProviderSnapshot {
	id: string;
	config: NonNullable<ReturnType<import("@earendil-works/pi-coding-agent").ExtensionContext["modelRegistry"]["getRegisteredProviderConfig"]>>;
}

export interface ReviewerCallbacks {
	onNotes(notes: Note[]): void;
	onActivity(active: boolean): void;
	onFailure(message: string): void;
	/** Append-only JSONL beside the owning session, or undefined when none is persisted. */
	transcriptFile(): string | undefined;
}

/** Cumulative assistant-turn cost, restored from the advisor transcript on resume. */
function transcriptCost(file: string | undefined): number {
	if (!file) return 0;
	let total = 0;
	try {
		for (const line of readFileSync(file, "utf8").split("\n")) {
			if (!line.trim()) continue;
			const entry = JSON.parse(line) as { type?: string; message?: { role?: string; usage?: { cost?: { total?: number } } } };
			if (entry.type === "message" && entry.message?.role === "assistant") total += entry.message.usage?.cost?.total ?? 0;
		}
	} catch {
		// Missing or unreadable transcript: start from zero cost.
	}
	return total;
}

export class Reviewer {
	#config: AdvisorConfig;
	#models: Model<Api>[];
	#modelIndex = 0;
	#callbacks: ReviewerCallbacks;
	#providers: ProviderSnapshot[];
	#guidance: string;
	#session: AgentSession | undefined;
	#guard: EmissionGuard;
	#cursor = 0;
	#busy = false;
	#queue: string[] = [];
	#backlog = 0;
	#waiters: { below: number; resolve: () => void }[] = [];
	#completed = 0;
	#notes: Note[] = [];
	#spent = 0;

	constructor(config: AdvisorConfig, models: readonly Model<Api>[], callbacks: ReviewerCallbacks, providers: ProviderSnapshot[] = [], guidance = "") {
		this.#config = config;
		this.#models = [...models];
		this.#callbacks = callbacks;
		this.#providers = providers;
		this.#guidance = guidance;
		this.#guard = new EmissionGuard(config.maxNotesPerUpdate);
		this.#spent = transcriptCost(callbacks.transcriptFile());
	}

	get config(): AdvisorConfig {
		return this.#config;
	}

	get busy(): boolean {
		return this.#busy;
	}

	/** Deltas captured but not yet reviewed; an in-flight review still counts one batch. */
	get backlog(): number {
		return this.#backlog;
	}

	/** Resolve once the backlog falls below `threshold`, or when aborted. */
	waitForBacklog(threshold: number, signal?: AbortSignal): Promise<void> {
		if (this.#backlog < threshold) return Promise.resolve();
		return new Promise(resolve => {
			let settled = false;
			const finish = () => {
				if (settled) return;
				settled = true;
				signal?.removeEventListener("abort", onAbort);
				resolve();
			};
			const onAbort = () => {
				this.#waiters = this.#waiters.filter(w => w !== waiter);
				finish();
			};
			const waiter = { below: threshold, resolve: finish };
			this.#waiters.push(waiter);
			signal?.addEventListener("abort", onAbort, { once: true });
		});
	}

	#release(force = false) {
		const remaining: { below: number; resolve: () => void }[] = [];
		for (const waiter of this.#waiters) {
			if (force || this.#backlog < waiter.below) waiter.resolve();
			else remaining.push(waiter);
		}
		this.#waiters = remaining;
	}

	get cursor(): number {
		return this.#cursor;
	}

	/** Seed the delta cursor so an advisor enabled mid-session does not replay history. */
	seed(messages: readonly unknown[]) {
		this.#cursor = messages.length;
	}

	async #build(): Promise<AgentSession> {
		if (this.#session) return this.#session;
		const guidance = [this.#guidance, this.#config.instructions].filter(part => part.trim()).join("\n\n");
		const systemPrompt = `${await readFile(SYSTEM_PROMPT, "utf8")}${guidance ? `\nEspecially pay attention to:\n<attention>\n${guidance}\n</attention>\n` : ""}`;
		const loader = new DefaultResourceLoader({
			cwd: process.cwd(), agentDir: getAgentDir(), noExtensions: true, noSkills: true,
			noPromptTemplates: true, noThemes: true, noContextFiles: true, systemPrompt,
			// Dynamic providers live only in the host registry, so re-register them for the reviewer.
			extensionFactories: [(pi) => {
				for (const { id, config } of this.#providers) pi.registerProvider(id, config);
			}],
		});
		await loader.reload();
		const advise: ToolDefinition = {
			name: "advise",
			label: "Advise",
			description: "Send one concrete piece of advice to the agent you are watching.",
			parameters: Type.Object({
				note: Type.String({ description: "Terse, specific, actionable advice." }),
				severity: Type.Optional(Type.Union([
					Type.Literal("nit"), Type.Literal("concern"), Type.Literal("blocker"),
				])),
			}),
			execute: async (_id, params) => {
				const severity = (params.severity ?? "nit") as Severity;
				const verdict = this.#guard.admit(params.note, severity);
				if (!verdict.ok) return { content: [{ type: "text", text: verdict.reason }], details: { accepted: false } };
				this.#notes.push({ note: params.note.trim(), severity, advisor: this.#config.slug === "advisor" ? undefined : this.#config.name });
				return { content: [{ type: "text", text: "Accepted for delivery." }], details: { accepted: true } };
			},
		};
		const requested = this.#config.model?.split(":")[1];
		const thinkingLevel = requested && EFFORTS.has(requested) ? (requested as "low") : undefined;
		const created = await createAgentSession({
			cwd: process.cwd(), agentDir: getAgentDir(), model: this.#models[this.#modelIndex],
			...(thinkingLevel ? { thinkingLevel } : {}),
			tools: [...this.#config.tools, "advise"], noTools: "all",
			customTools: [advise], resourceLoader: loader, sessionManager: SessionManager.inMemory(),
		});
		this.#session = created.session;
		return this.#session;
	}

	/** Queue a delta; deltas that arrive while reviewing are coalesced. */
	enqueue(delta: string) {
		if (!delta.trim()) return;
		this.#backlog++;
		this.#queue.push(delta);
		void this.#drain();
	}

	async #drain(): Promise<void> {
		if (this.#busy) return;
		this.#busy = true;
		this.#callbacks.onActivity(true);
		try {
			while (this.#queue.length) {
				const queued = this.#queue.splice(0);
				await this.#review(queued.join("\n\n"));
				this.#backlog = Math.max(0, this.#backlog - queued.length);
				this.#release();
			}
		} finally {
			this.#busy = false;
			this.#callbacks.onActivity(false);
		}
	}

	async #review(delta: string): Promise<void> {
		this.#notes = [];
		this.#guard.beginUpdate();
		const final = this.#config.reviewMode === "agent-end";
		const prompt = `${final ? "[final boundary]" : "[in progress — more steps follow]"}\nUp to ${this.#config.maxNotesPerUpdate} non-blockers this update; blocker is exempt. Stay silent when the agent is on track.\n\n${delta}`;
		// Two attempts on the primary, then one per fallback. A fallback stays active
		// until reset, so a broken primary is not re-tried on every boundary.
		const first = this.#modelIndex;
		const plan = first === 0
			? [0, 0, ...this.#models.slice(1).map((_, i) => i + 1)]
			: [first, ...this.#models.slice(first + 1).map((_, i) => first + 1 + i)];
		let failure = "Reviewer model returned an error";
		for (const index of plan) {
			if (index !== this.#modelIndex) {
				await this.dispose();
				this.#modelIndex = index;
			}
			try {
				const session = await this.#build();
				const before = session.messages.length;
				const timeout = AbortSignal.timeout(REVIEW_TIMEOUT_MS);
				await Promise.race([
					session.prompt(prompt),
					new Promise((_, reject) => timeout.addEventListener("abort", () => reject(new Error(`timed out after ${REVIEW_TIMEOUT_MS / 1000}s`)), { once: true })),
				]);
				// Pi resolves prompt() even when the provider ends the run with an error.
				const reply = session.messages.at(-1);
				if (reply?.role === "assistant" && reply.stopReason === "error") {
					throw new Error(reply.errorMessage || "Reviewer model returned an error");
				}
				await this.#record(session.messages.slice(before));
				if (this.#notes.length) this.#callbacks.onNotes(this.#notes);
				this.#completed++;
				return;
			} catch (error) {
				await this.dispose();
				failure = error instanceof Error ? error.message : String(error);
			}
		}
		this.#callbacks.onFailure(failure.slice(0, 200));
		this.#release(true);
	}

	/** Persist finalized reviewer messages and add their cost to the cumulative ledger. */
	async #record(messages: readonly { role?: string; usage?: { cost?: { total?: number } } }[]): Promise<void> {
		for (const message of messages) {
			if (message.role === "assistant") this.#spent += message.usage?.cost?.total ?? 0;
		}
		const file = this.#callbacks.transcriptFile();
		if (!file || messages.length === 0) return;
		try {
			await mkdir(dirname(file), { recursive: true });
			await appendFile(file, messages.map(message => JSON.stringify({ type: "message", message })).join("\n") + "\n");
		} catch {
			// Observability only: a failed transcript write never drops a review.
		}
	}

	async dispose() {
		this.#session?.dispose();
		this.#session = undefined;
	}

	/** Stop for good: release catch-up waiters before disposing. */
	async close() {
		this.#release(true);
		await this.dispose();
	}

	/** Drop the reviewer's memory and replay cursor after a transcript rewrite. */
	async reset(newCursor: number) {
		await this.dispose();
		this.#modelIndex = 0;
		this.#cursor = newCursor;
		this.#queue.length = 0;
		this.#backlog = 0;
		this.#release(true);
		this.#guard.reset();
	}

	advance(to: number) {
		this.#cursor = Math.max(this.#cursor, to);
	}

	/** Compact usage for the footer, or undefined before the first review. */
	usage(): { percent: number | null; cost: number } | undefined {
		if (!this.#session) return undefined;
		const context = this.#session.getContextUsage();
		return { percent: context?.percent ?? null, cost: this.#spent };
	}

	dump(): string {
		const stats = this.#session?.getSessionStats();
		const usage = this.#session?.getContextUsage();
		const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`);
		const tokens = stats ? `${k(stats.tokens.total)} tok` : "no tokens yet";
		const cost = this.#spent > 0 ? `$${this.#spent.toFixed(4)}` : "$0";
		const context = usage?.percent != null ? `${usage.percent.toFixed(1)}% of ${k(usage.contextWindow)}` : "context unknown";
		const model = this.#models[this.#modelIndex];
		return `${this.#config.name} (${model.provider}/${model.id}, ${this.#config.reviewMode}, interval ${this.#config.reviewInterval}, tools ${this.#config.tools.join(",") || "none"}, reviews ${this.#completed}${this.#busy ? ", reviewing" : ""}) · ${context} · ${tokens} · ${cost}`;
	}
}
