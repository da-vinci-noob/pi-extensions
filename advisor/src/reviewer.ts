import type { Api, Model } from "@earendil-works/pi-ai";
import {
	createAgentSession, DefaultResourceLoader, getAgentDir, SessionManager,
	type AgentSession, type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { readFile } from "node:fs/promises";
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
}

export class Reviewer {
	#config: AdvisorConfig;
	#model: Model<Api>;
	#callbacks: ReviewerCallbacks;
	#providers: ProviderSnapshot[];
	#guidance: string;
	#session: AgentSession | undefined;
	#guard: EmissionGuard;
	#cursor = 0;
	#busy = false;
	#queue: string[] = [];
	#completed = 0;
	#notes: Note[] = [];

	constructor(config: AdvisorConfig, model: Model<Api>, callbacks: ReviewerCallbacks, providers: ProviderSnapshot[] = [], guidance = "") {
		this.#config = config;
		this.#model = model;
		this.#callbacks = callbacks;
		this.#providers = providers;
		this.#guidance = guidance;
		this.#guard = new EmissionGuard(config.maxNotesPerUpdate);
	}

	get config(): AdvisorConfig {
		return this.#config;
	}

	get busy(): boolean {
		return this.#busy;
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
			cwd: process.cwd(), agentDir: getAgentDir(), model: this.#model,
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
		this.#queue.push(delta);
		void this.#drain();
	}

	async #drain(): Promise<void> {
		if (this.#busy) return;
		this.#busy = true;
		this.#callbacks.onActivity(true);
		try {
			while (this.#queue.length) {
				const batch = this.#queue.splice(0).join("\n\n");
				await this.#review(batch);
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
		for (let attempt = 0; attempt < 2; attempt++) {
			try {
				const session = await this.#build();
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
				if (this.#notes.length) this.#callbacks.onNotes(this.#notes);
				this.#completed++;
				return;
			} catch (error) {
				if (attempt === 0) {
					await this.dispose();
					continue;
				}
				const detail = error instanceof Error ? error.message : String(error);
				this.#callbacks.onFailure(detail.slice(0, 200));
			}
		}
	}

	async dispose() {
		this.#session?.dispose();
		this.#session = undefined;
	}

	/** Drop the reviewer's memory and replay cursor after a transcript rewrite. */
	async reset(newCursor: number) {
		await this.dispose();
		this.#cursor = newCursor;
		this.#queue.length = 0;
		this.#guard.reset();
	}

	advance(to: number) {
		this.#cursor = Math.max(this.#cursor, to);
	}

	/** Compact usage for the footer, or undefined before the first review. */
	usage(): { percent: number | null; cost: number } | undefined {
		if (!this.#session) return undefined;
		const stats = this.#session.getSessionStats();
		const context = this.#session.getContextUsage();
		return { percent: context?.percent ?? null, cost: stats.cost };
	}

	dump(): string {
		const stats = this.#session?.getSessionStats();
		const usage = this.#session?.getContextUsage();
		const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`);
		const tokens = stats ? `${k(stats.tokens.total)} tok` : "no tokens yet";
		const cost = stats && stats.cost > 0 ? `$${stats.cost.toFixed(4)}` : "$0";
		const context = usage?.percent != null ? `${usage.percent.toFixed(1)}% of ${k(usage.contextWindow)}` : "context unknown";
		return `${this.#config.name} (${this.#config.model ?? "default"}, ${this.#config.reviewMode}, interval ${this.#config.reviewInterval}, tools ${this.#config.tools.join(",") || "none"}, reviews ${this.#completed}${this.#busy ? ", reviewing" : ""}) · ${context} · ${tokens} · ${cost}`;
	}
}
