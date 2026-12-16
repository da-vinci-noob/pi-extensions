import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { loadRoster, resolveModel, type Roster } from "./src/config.ts";
import { formatBatch, rank, renderDelta, type Note } from "./src/guard.ts";
import { Reviewer, type ProviderSnapshot } from "./src/reviewer.ts";
import { pickAdvisorModel } from "./src/model-picker.ts";
import { renderAdvisorNote } from "./src/render-note.ts";
import { join } from "node:path";

// Codepoints, not literals: private-use glyphs are easy to lose in an editor.
const EYES = process.env.PI_STATUS_ICONS === "unicode"
	? { open: String.fromCodePoint(0x1f441), closed: String.fromCodePoint(0x1f648) }
	: { open: String.fromCodePoint(0xea70), closed: String.fromCodePoint(0xeae7) };
const IMMUNE_TURNS = 3;

export default function advisor(pi: ExtensionAPI) {
	pi.registerMessageRenderer("advisor-note", ({ content }, { outputPad }, theme) => renderAdvisorNote(content, outputPad, theme));
	pi.registerEntryRenderer<string>("advisor-preview", ({ data }, _options, theme) => renderAdvisorNote(data, 1, theme));

	let roster: Roster | undefined;
	let reviewers: Reviewer[] = [];
	let enabled = false;
	let overrideModel: Model<Api> | undefined;
	let immuneFrom: number | undefined;
	let turns = 0;
	let shown: string | undefined;
	let activeCtx: ExtensionContext | undefined;
	let shuttingDown = false;
	let settling = false;
	let deferredFlush = false;
	// A turn the advisor itself woke must not schedule another review (advisor→primary loop).
	let advisorWoke = false;
	const skipped = new Map<string, number>();
	const held: Note[] = [];
	let lastBatch = "";

	function setEye(ctx: ExtensionContext) {
		const busy = reviewers.some(r => r.busy);
		const glyph = busy ? EYES.open : EYES.closed;
		const usage = reviewers.map(r => r.usage()).filter(Boolean) as { percent: number | null; cost: number }[];
		const percent = usage.map(u => u.percent).filter((p): p is number => p != null);
		const cost = usage.reduce((sum, u) => sum + u.cost, 0);
		const parts: string[] = [];
		if (percent.length) parts.push(`${Math.max(...percent).toFixed(1)}%`);
		if (cost > 0) parts.push(`$${cost.toFixed(4)}`);
		const text = enabled ? `${glyph}${parts.length ? ` ${parts.join(" · ")}` : ""}` : undefined;
		const icon = text ? (ctx.ui.theme?.fg(busy ? "success" : "dim", text) ?? text) : undefined;
		if (icon === shown) return;
		shown = icon;
		ctx.ui.setStatus("advisor", icon);
	}

	function notes(advisor: string, incoming: Note[]) {
		const immune = immuneFrom !== undefined && turns < immuneFrom + IMMUNE_TURNS;
		for (const note of incoming) {
			const severity = immune && note.severity === "concern" ? "nit" : note.severity;
			held.push({ ...note, severity });
		}
		held.sort((a, b) => rank(b.severity) - rank(a.severity));
		if (settling) deferredFlush = true;
		else if (activeCtx) void flush(activeCtx);
	}

	async function flush(ctx: ExtensionContext) {
		if (held.length === 0) return;
		const batch = held.splice(0);
		const content = formatBatch(batch);
		const interrupting = batch.some(n => n.severity !== "nit");
		lastBatch = content;
		if (!ctx.isIdle()) {
			// Streaming: concerns/blockers steer into the live turn; nits wait for the boundary.
			if (!interrupting) {
				held.push(...batch);
				return;
			}
			pi.sendMessage({ customType: "advisor-note", content, display: true }, { deliverAs: "steer" });
			immuneFrom = turns;
			advisorWoke = true;
			return;
		}
		if (interrupting) {
			pi.sendMessage({ customType: "advisor-note", content, display: true }, { triggerTurn: true });
			immuneFrom = turns;
			advisorWoke = true;
		} else {
			pi.sendMessage({ customType: "advisor-note", content, display: true }, { triggerTurn: false });
		}
	}

	/** Per-advisor transcript beside the persisted session, inside a subdirectory Pi's session scan ignores. */
	function transcriptFile(slug: string): string | undefined {
		const manager = activeCtx?.sessionManager;
		if (!manager || manager.getSessionFile() === undefined) return undefined;
		const dir = manager.getSessionDir();
		if (!dir) return undefined;
		return join(dir, "advisor", `${manager.getSessionId()}${slug === "advisor" ? "" : `.${slug}`}.jsonl`);
	}

	function makeReviewers(ctx: ExtensionContext, modelsFor: (advisor: string) => Model<Api>[]) {
		reviewers = (roster?.advisors ?? []).filter(a => a.enabled).flatMap(config => {
			const models = modelsFor(config.slug);
			if (models.length === 0) {
				ctx.ui.notify(`Advisor "${config.name}" has no available model; it stays inactive.`, "warning");
				return [];
			}
			const providers: ProviderSnapshot[] = ctx.modelRegistry.getRegisteredProviderIds().flatMap(id => {
				const config = ctx.modelRegistry.getRegisteredProviderConfig(id);
				return config ? [{ id, config }] : [];
			});
			return [new Reviewer(config, models, {
				onNotes: incoming => {
					if (!shuttingDown) notes(config.name, incoming);
				},
				onActivity: () => {
					if (!shuttingDown) setEye(ctx);
				},
				onFailure: message => {
					if (!shuttingDown) ctx.ui.notify(`Advisor "${config.name}" review failed: ${message}`, "warning");
				},
				transcriptFile: () => transcriptFile(config.slug),
			}, providers, [roster?.sharedInstructions, roster?.watchdog].filter(Boolean).join("\n\n"))];
		});
		// Seed to the current message count so enabling mid-session does not replay history.
		const seeded = ctx.sessionManager.getBranch().filter(entry => entry.type === "message").length;
		for (const reviewer of reviewers) reviewer.seed(Array.from({ length: seeded }));
	}

	async function enable(ctx: ExtensionContext, ref?: string, auto = false) {
		if (shuttingDown || ctx.mode === "print" || ctx.mode === "json") return;
		activeCtx = ctx;
		roster = await loadRoster(ctx.cwd, getAgentDir());
		if (shuttingDown) return;
		const available = ctx.modelRegistry.getAvailable();
		if (ref) {
			overrideModel = resolveModel(ref, available, undefined);
			if (!overrideModel) {
				ctx.ui.notify(`No available model matches ${ref}.`, "error");
				return;
			}
		}
		const unresolved = roster.advisors.filter(a => a.enabled && !resolveModel(a.model, available, overrideModel));
		if (unresolved.length && !overrideModel && auto) {
			ctx.ui.notify("Advisor config has entries without an available model; run /advisor on to pick one.", "warning");
			return;
		}
		if (unresolved.length && !overrideModel) {
			const keys = available.map(m => `${m.provider}/${m.id}`).sort();
			const picked = await pickAdvisorModel(ctx, keys);
			if (shuttingDown || !picked) return;
			overrideModel = resolveModel(picked, available, undefined);
		}
		for (const old of reviewers) await old.close();
		makeReviewers(ctx, slug => {
			const config = roster?.advisors.find(a => a.slug === slug);
			const models: Model<Api>[] = [];
			const push = (model: Model<Api> | undefined) => {
				if (model && !models.some(existing => existing.provider === model.provider && existing.id === model.id)) models.push(model);
			};
			// An explicit ref (/advisor on <model>, --advisor=<model>) overrides the roster's model.
			push(overrideModel ?? resolveModel(config?.model, available, undefined));
			for (const ref of config?.fallbacks ?? []) push(resolveModel(ref, available, undefined));
			return models;
		});
		if (!reviewers.length) {
			ctx.ui.notify("Advisor found no usable reviewer model.", "error");
			return;
		}
		enabled = true;
		turns = 0;
		immuneFrom = undefined;
		held.length = 0;
		setEye(ctx);
		ctx.ui.notify(roster.file
			? `Advisor on: ${reviewers.map(r => r.config.name).join(", ")} (${roster.file}). Sends the watched transcript to the selected model.`
			: `Advisor on: ${reviewers.map(r => r.config.name).join(", ")}. Sends the watched transcript to the selected model.`, "info");
	}

	async function disable(ctx: ExtensionContext) {
		enabled = false;
		immuneFrom = undefined;
		held.length = 0;
		for (const reviewer of reviewers) await reviewer.close();
		reviewers = [];
		if (shuttingDown) return;
		setEye(ctx);
		ctx.ui.notify("Advisor is off for this session.", "info");
	}

	/** Feed one boundary to the eligible reviewers; returns the ones that queued a review. */
	function observe(ctx: ExtensionContext, messages: AgentMessage[], mode: "turn" | "agent-end"): Reviewer[] {
		const scheduled: Reviewer[] = [];
		if (!enabled) return scheduled;
		turns++;
		const skipReview = advisorWoke;
		advisorWoke = false;
		for (const reviewer of reviewers) {
			const config = reviewer.config;
			if (config.reviewMode !== mode) continue;
			const cursor = Math.min(reviewer.cursor, messages.length);
			const delta = renderDelta(messages, cursor, config.includeReasoning);
			reviewer.advance(messages.length);
			// The cursor still advances, so the next scheduled review sees this work.
			if (skipReview || !delta.trim()) continue;
			const count = (skipped.get(config.slug) ?? 0) + 1;
			if (count < config.reviewInterval) {
				skipped.set(config.slug, count);
				continue;
			}
			skipped.set(config.slug, 0);
			reviewer.enqueue(delta);
			scheduled.push(reviewer);
		}
		return scheduled;
	}

	/** Hold the primary boundary until scheduled reviewers catch up, per each reviewer's policy. */
	async function waitBacklog(ctx: ExtensionContext, scheduled: Reviewer[]): Promise<void> {
		const waits = scheduled.flatMap(reviewer => {
			const policy = reviewer.config.syncBacklog ?? roster?.syncBacklog ?? "off";
			if (policy === "off") return [];
			const wait = reviewer.waitForBacklog(policy === "strict" ? 1 : policy, ctx.signal);
			if (policy === "strict") return [wait];
			return [new Promise<void>(resolve => {
				const timer = setTimeout(resolve, 30_000);
				timer.unref?.();
				void wait.then(() => {
					clearTimeout(timer);
					resolve();
				});
			})];
		});
		if (waits.length) await Promise.all(waits);
	}

	pi.registerFlag("advisor", {
		type: "string",
		description: "Enable Advisor at startup (optional provider/model override)",
	});

	/** Auto-arm once models are published; the registry is still empty during session_start. */
	async function autoArm(ctx: ExtensionContext) {
		for (let attempt = 0; attempt < 60 && !shuttingDown; attempt++) {
			if (enabled) return;
			if (ctx.modelRegistry.getAvailable().length > 0) {
				await enable(ctx, undefined, true);
				return;
			}
			// Runtime-neutral sleep: the roster arms under Node/SEA hosts too.
			await new Promise(resolve => setTimeout(resolve, 250));
		}
		if (!shuttingDown) ctx.ui.notify("Advisor config was found, but no models were available to run it.", "warning");
	}

	pi.on("session_start", async (event, ctx) => {
		if (event.reason !== "startup" && event.reason !== "reload") return;
		const ref = pi.getFlag("advisor");
		// String flag: bare --advisor is a CLI error, --advisor= auto-picks a model.
		if (typeof ref === "string") await enable(ctx, ref || undefined, true);
		// A roster file is the opt-in: WATCHDOG.yml enables unless it sets `enabled: false`.
		else {
			const config = await loadRoster(ctx.cwd, getAgentDir());
			if (!shuttingDown && config.file && config.enabledFromFile) {
				roster = config;
				void autoArm(ctx).catch(error => {
					if (!shuttingDown) ctx.ui.notify(`Advisor could not start: ${error}`, "error");
				});
			}
		}
	});

	pi.registerCommand("advisor", {
		description: "Advisor: on [provider/model] | off | status | dump | preview",
		getArgumentCompletions: (prefix) => {
			const hints = {
				on: "Enable advisor", off: "Disable advisor", status: "Show status", dump: "Copy status", preview: "Preview finding card",
			};
			return Object.entries(hints)
				.filter(([action]) => action.startsWith(prefix.trimStart()))
				.map(([action, description]) => ({ value: action, label: action, description }));
		},
		async handler(args, ctx) {
			const [action = "status", ref] = args.trim().split(/\s+/).filter(Boolean);
			if (action === "on") await enable(ctx, ref);
			else if (action === "off") await disable(ctx);
			else if (action === "status") {
				ctx.ui.notify(enabled
					? reviewers.map(r => r.dump()).join("\n")
					: "Advisor is off. Run /advisor on to enable it.", "info");
			} else if (action === "dump") {
				ctx.ui.notify(enabled ? reviewers.map(r => r.dump()).join("\n") : "Advisor is off.", "info");
			} else if (action === "preview") {
				if (ctx.mode !== "tui") {
					ctx.ui.notify("Advisor card preview requires Pi's terminal UI.", "info");
					return;
				}
				pi.appendEntry("advisor-preview", formatBatch([{
					advisor: "Preview", severity: "concern",
					note: "### Advisor display check\nThis is a sample finding.\n\nNo review ran and no model received this preview.",
				}]));
			} else {
				ctx.ui.notify("Usage: /advisor on [provider/model] | off | status | dump | preview", "warning");
			}
		},
	});

	pi.on("turn_end", async (event, ctx) => {
		activeCtx = ctx;
		settling = false;
		const scheduled = observe(ctx, event.context.contextMessages, "turn");
		await waitBacklog(ctx, scheduled);
		void flush(ctx);
		setEye(ctx);
	});
	pi.on("agent_before_settle", async (event, ctx) => {
		activeCtx = ctx;
		settling = true;
		const scheduled = observe(ctx, event.context.contextMessages, "agent-end");
		await waitBacklog(ctx, scheduled);
		await flush(ctx);
	});
	pi.on("agent_settled", (event, ctx) => {
		settling = false;
		activeCtx = ctx;
		if (deferredFlush && !event.aborted) {
			deferredFlush = false;
			void flush(ctx);
		}
		deferredFlush = false;
		setEye(ctx);
	});
	pi.on("session_before_compact", async (_event, ctx) => {
		for (const reviewer of reviewers) await reviewer.reset(ctx.sessionManager.getEntries().length);
	});
	pi.on("session_before_tree", async (_event, ctx) => {
		for (const reviewer of reviewers) await reviewer.reset(ctx.sessionManager.getEntries().length);
	});
	pi.on("session_shutdown", async () => {
		// Detached reviews and startup polling can outlive this extension instance.
		shuttingDown = true;
		activeCtx = undefined;
		held.length = 0;
		enabled = false;
		for (const reviewer of reviewers) await reviewer.close();
		reviewers = [];
	});
}
