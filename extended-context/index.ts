import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { getBuiltinModels, getBuiltinProviders } from "@earendil-works/pi-ai/providers/all";
import {
	DEFAULT_COMPACTION_SETTINGS,
	type ExtensionAPI,
	type ExtensionContext,
	getAgentDir,
} from "@earendil-works/pi-coding-agent";

const commands = {
	on: "Enable extended context", off: "Disable extended context", status: "Show current status", refresh: "Refresh public context limits",
};
const priceLegs = ["input", "output", "cacheRead", "cacheWrite"] as const;
const publicCatalogUrl = "https://models.dev/api.json";
function standardWindow(model: Model<Api>): number {
	return (model.cost.tiers ?? []).reduce((limit, tier) =>
		tier.inputTokensAbove > 0 && priceLegs.some((leg) => tier[leg] > model.cost[leg])
			? Math.min(limit, tier.inputTokensAbove)
			: limit, model.contextWindow);
}

function record(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function tokenLimit(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function publicInputLimits(value: unknown): Record<string, number> {
	const limits: Record<string, number> = Object.create(null);
	for (const [provider, data] of Object.entries(record(value))) {
		for (const [id, entry] of Object.entries(record(record(data).models))) {
			const { input, context } = record(record(entry).limit);
			if (tokenLimit(input)) limits[`${provider}/${id}`] = tokenLimit(context) ? Math.min(input, context) : input;
		}
	}
	return limits;
}

async function readState(file: string): Promise<unknown> {
	try {
		return JSON.parse(await fs.readFile(file, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

async function saveState(file: string, value: boolean | Record<string, number>): Promise<void> {
	const tmp = `${file}.${randomUUID()}.tmp`;
	try {
		await fs.writeFile(tmp, `${JSON.stringify(value)}\n`, { flag: "wx", mode: 0o600 });
		await fs.rename(tmp, file);
	} finally {
		await fs.rm(tmp, { force: true });
	}
}

export default function (pi: ExtensionAPI) {
	const agentDir = getAgentDir();
	const file = path.join(agentDir, "extended-context.json");
	const limitsFile = path.join(agentDir, "extended-context-limits.json");
	let enabled = false;
	let publicLimits: Record<string, unknown> = {};

	function fullWindow(model: Model<Api>): number {
		const limit = publicLimits[`${model.provider}/${model.id}`];
		if (!tokenLimit(limit) || limit <= model.contextWindow) return model.contextWindow;
		// Don't widen a proxy, custom model, or a window the user explicitly changed.
		const provider = getBuiltinProviders().find((id) => id === model.provider);
		const builtin = provider && getBuiltinModels(provider).find((entry) =>
			entry.id === model.id && entry.api === model.api && entry.baseUrl === model.baseUrl);
		return builtin && builtin.contextWindow === model.contextWindow ? limit : model.contextWindow;
	}

	const catalogModel = (ctx: ExtensionContext) => {
		const model = ctx.model;
		return model && ctx.modelRegistry.find(model.provider, model.id);
	};

	async function apply(ctx: ExtensionContext): Promise<void> {
		const active = ctx.model;
		const catalog = catalogModel(ctx);
		if (!active || !catalog) return;
		const contextWindow = enabled ? fullWindow(catalog) : standardWindow(catalog);
		if (active.contextWindow === contextWindow) return;

		const thinking = pi.getThinkingLevel();
		// Same provider/id: Pi updates the session's model without emitting another model_select.
		if (!await pi.setModel({ ...active, contextWindow })) throw new Error("Pi could not update the active model's context window");
		if (pi.getThinkingLevel() !== thinking) pi.setThinkingLevel(thinking);
	}

	function showStatus(ctx: ExtensionContext): void {
		const state = `Extended context ${enabled ? "on" : "off"}`;
		const model = ctx.model;
		const catalog = catalogModel(ctx);
		if (!model || !catalog) {
			ctx.ui.notify(`${state}. ${model ? "No catalog limits for the active model" : "No active model"}.`, "info");
			return;
		}
		const id = `${model.provider}/${model.id}`;
		const format = (tokens: number) => tokens.toLocaleString("en-US");
		const standard = standardWindow(catalog);
		const maximum = fullWindow(catalog);
		const compaction = pi.getSettings().compaction;
		const reserve = compaction?.modelOverrides?.[id]?.reserveTokens ?? compaction?.reserveTokens ?? DEFAULT_COMPACTION_SETTINGS.reserveTokens;
		const threshold = Math.max(0, model.contextWindow - reserve);
		const tiers = standard < maximum
			? `Standard ${format(standard)}; full ${format(maximum)} tokens${maximum > catalog.contextWindow ? " (published input limit)" : ""}${enabled ? "; premium pricing may apply" : ""}.`
			: "No larger window is known for this model and route.";
		const compactionInfo = compaction?.enabled === false ? "Auto-compaction disabled." : `Auto-compaction threshold: ${format(threshold)} tokens.`;
		const over = compaction?.enabled !== false && (ctx.getContextUsage()?.tokens ?? 0) > threshold;
		ctx.ui.notify(`${state} · ${id}: ${format(model.contextWindow)} tokens. ${tiers} ${compactionInfo}${over ? " The current context is over that threshold." : ""}`, over ? "warning" : "info");
	}

	pi.on("session_start", async (_event, ctx) => {
		const state = await readState(file);
		if (state !== undefined && typeof state !== "boolean") throw new Error("Expected true or false in extended-context.json");
		enabled = state === true;
		publicLimits = record(await readState(limitsFile));
		await apply(ctx);
	});
	pi.on("model_select", async (_event, ctx) => { await apply(ctx); });
	pi.registerCommand("extended-context", {
		description: "Show or configure the full context window [on|off|status|refresh] (default: status)",
		getArgumentCompletions: (prefix) => {
			const value = prefix.trim().toLowerCase();
			return Object.entries(commands).filter(([arg]) => arg.startsWith(value))
				.map(([arg, description]) => ({ value: arg, label: arg, description }));
		},
		async handler(args, ctx) {
			const action = args.trim().toLowerCase() || "status";
			if (!Object.hasOwn(commands, action)) {
				ctx.ui.notify("Usage: /extended-context [on|off|status|refresh]", "warning");
				return;
			}
			if (action !== "status") {
				if (!ctx.isIdle()) {
					ctx.ui.notify("Wait for the current response or compaction to finish first.", "warning");
					return;
				}
				if (action === "refresh") {
					const response = await fetch(publicCatalogUrl, { signal: AbortSignal.timeout(10_000) });
					if (!response.ok) throw new Error(`Could not refresh public context limits (HTTP ${response.status})`);
					const limits = publicInputLimits(await response.json());
					if (Object.keys(limits).length === 0) throw new Error("The public catalog returned no input limits");
					await saveState(limitsFile, limits);
					publicLimits = limits;
				} else {
					const next = action === "on";
					if (next !== enabled) {
						await saveState(file, next);
						enabled = next;
					}
				}
				await apply(ctx);
			}
			showStatus(ctx);
		},
	});
}
