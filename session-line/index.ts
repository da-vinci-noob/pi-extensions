import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
	type ContextUsage,
	CustomEditor,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	replaceControlCharacters,
	sliceByColumn,
	stripTerminalSequences,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";

const home = os.homedir();
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const sgr = /^\x1b\[[0-9;:]*m$/;
const advisorTools = new Set(["advisor", "ask_advisor"]);
// Match OMP's Nerd Font symbols; keep portable glyphs for unpatched terminal fonts.
const icons = process.env.PI_STATUS_ICONS === "unicode"
	? { model: "⬢", folder: "⌑", branch: "⑂", context: "◫", advisor: "✦", advisorOff: "✧" }
	: { model: "", folder: "", branch: "", context: "", advisor: "", advisorOff: "" };

function plain(text: string): string {
	return replaceControlCharacters(stripTerminalSequences(text)).trim();
}

function titleSource(text: string): string {
	const cleaned = stripTerminalSequences(text).replace(/```[\s\S]*?(?:```|$)/g, "").trim();
	if (!/[\p{L}\p{N}]/u.test(cleaned) || /^[\/!]/.test(cleaned)) return "";
	if (/^(?:hi|hello|hey|thanks|thank you|ok(?:ay)?|yes|no|continue|go ahead)[.!?]*$/i.test(cleaned)) return "";
	return cleaned.length <= 2000 ? cleaned : `${cleaned.slice(0, 1300)}\n…\n${cleaned.slice(-690)}`.toWellFormed();
}

function statusText(text: string): string {
	// Keep extension colors, not cursor moves, hyperlinks, or other terminal controls.
	return text
		.split(/(\x1b\[[0-9;:]*m)/)
		.map((part) => sgr.test(part) ? part : replaceControlCharacters(stripTerminalSequences(part)))
		.join("")
		.trim();
}

function sessionCost(session: ExtensionContext["sessionManager"]): number {
	let total = 0;
	for (const entry of session.getEntries()) {
		let cost: number | undefined;
		if (entry.type === "message" && (entry.message.role === "assistant" || entry.message.role === "toolResult")) {
			cost = entry.message.usage?.cost?.total;
		} else if (entry.type === "usage" || entry.type === "compaction" || entry.type === "branch_summary") {
			cost = entry.usage?.cost?.total;
		}
		if (cost !== undefined && Number.isFinite(cost)) total += cost;
	}
	return total;
}

export default function (pi: ExtensionAPI) {
	let needsTitle = false;
	let titleRequest: AbortController | undefined;
	const stopTitle = () => {
		needsTitle = false;
		titleRequest?.abort();
	};
	const nameFrom = (text: string, ctx: ExtensionContext): boolean => {
		if (!needsTitle || titleRequest) return false;
		const prompt = titleSource(text);
		const { model, modelRegistry, sessionManager } = ctx;
		if (!prompt || !model) return false;
		const request = new AbortController();
		titleRequest = request;
		const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]);
		void (async () => {
			try {
				const systemPrompt = await fs.readFile(new URL("./session-title.md", import.meta.url), { encoding: "utf8", signal });
				const response = await modelRegistry.streamSimple(model, {
					systemPrompt,
					messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
				}, { maxTokens: 256, cacheRetention: "none", sessionId: randomUUID(), signal }).result();
				if (signal.aborted || response.stopReason !== "stop" || sessionManager.getSessionName()) return;
				const reply = response.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("");
				const title = plain(/<title>([^<>\r\n]+)<\/title>/i.exec(reply)?.[1] ?? "");
				const comparable = (value: string) => plain(value).replace(/\s+/g, " ").replace(/[.!?]+$/, "").toLowerCase();
				const normalized = comparable(title);
				if (!normalized || normalized === "none" || normalized === comparable(prompt) || normalized === comparable(prompt.split("\n")[0])) return;
				pi.setSessionName(truncateToWidth(title, 56, "…"));
			} catch {
				// Naming must not interrupt the conversation or fall back to echoing the prompt.
			} finally {
				if (titleRequest === request) titleRequest = undefined;
			}
		})();
		return true;
	};
	pi.on("session_info_changed", stopTitle);
	pi.on("session_shutdown", stopTitle);
	pi.on("input", (event, ctx) => {
		if (event.source === "interactive") nameFrom(event.text, ctx);
	});
	pi.on("session_start", (_event, ctx) => {
		needsTitle = false;
		if (ctx.mode !== "tui") return;
		const { ui, sessionManager } = ctx;
		const hasAdvisor = pi.getAllTools().some((tool) => advisorTools.has(tool.name));
		if (!sessionManager.getSessionName()) {
			const entries = sessionManager.getEntries();
			// An explicit blank session name is also a user choice.
			needsTitle = !entries.some((entry) => entry.type === "session_info");
			if (needsTitle && process.env.PI_OFFLINE !== "1") {
				for (const entry of entries) {
					if (entry.type !== "message" || entry.message.role !== "user") continue;
					const content = entry.message.content;
					const text = typeof content === "string"
						? content
						: content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n");
					if (nameFrom(text, ctx)) break;
				}
			}
		}
		const previousEditor = ui.getEditorComponent();
		ui.setEditorComponent((tui, theme, keybindings) => {
			const editor = previousEditor?.(tui, theme, keybindings)
				?? new CustomEditor(tui, theme, keybindings, { embedWorkingStatus: true });
			const render = editor.render.bind(editor);
			editor.render = (width) => {
				const lines = render(width);
				const top = lines[0];
				const name = plain(sessionManager.getSessionName() ?? "");
				if (!top || !name) return lines;

				// Only replace trailing border cells, leaving Pi's working and scroll indicators intact.
				const free = /─+$/.exec(stripTerminalSequences(top))?.[0].length ?? 0;
				const room = Math.min(free - 4, Math.floor(width / 2));
				if (room < 4) return lines;
				const badge = ui.theme.fg("thinkingMax", ` ${truncateToWidth(name, room, "…")} `);
				const end = visibleWidth(top) - 1;
				const left = sliceByColumn(top, 0, end - visibleWidth(badge), true);
				return [left + badge + sliceByColumn(top, end, 1, true), ...lines.slice(1)];
			};
			return editor;
		});
		ui.setFooter((tui, _theme, footerData) => {
			let lastLeaf: string | null | undefined;
			let lastModel: ExtensionContext["model"];
			let cost = 0;
			let context: ContextUsage | undefined;
			return {
				dispose: footerData.onBranchChange(() => tui.requestRender()),
				invalidate() {},
				render(width) {
					const theme = ui.theme;
					const model = ctx.model;
					const leaf = sessionManager.getLeafId();
					// The session log is append-only; don't scan it on every keypress.
					if (leaf !== lastLeaf) cost = sessionCost(sessionManager);
					if (leaf !== lastLeaf || model !== lastModel) context = ctx.getContextUsage();
					lastLeaf = leaf;
					lastModel = model;

					const divider = theme.fg("dim", " · ");
					const branch = plain(footerData.getGitBranch() ?? "");
					const window = context?.contextWindow ?? model?.contextWindow;
					const percent = context?.percent;
					const contextColor = (percent ?? 0) >= 90 ? "error" : (percent ?? 0) >= 70 ? "warning" : "muted";
					const branchStat = branch ? theme.fg("success", `${icons.branch} ${truncateToWidth(branch, Math.max(8, Math.floor(width / 5)), "…")}`) : "";
					const contextStat = window ? theme.fg(contextColor, `${icons.context} ${percent == null ? "?" : `${percent.toFixed(1)}%`}/${compact.format(window)}`) : "";
					const costStat = cost > 0 ? theme.fg("warning", `~$${cost < 0.005 ? cost.toPrecision(1) : cost.toFixed(2)}`) : "";
					const brand = width >= 48 ? theme.fg("dim", "π") + divider : "";
					const advisorOn = hasAdvisor && pi.getActiveTools().some((name) => advisorTools.has(name));
					const advisor = hasAdvisor ? theme.fg(
						advisorOn ? "success" : "muted",
						` ${advisorOn ? icons.advisor : icons.advisorOff}${width >= 60 ? ` advisor ${advisorOn ? "on" : "off"}` : ""}`,
					) : "";
					let stats = [branchStat, contextStat, costStat].filter(Boolean).join(divider);
					if (advisor) {
						const statsLimit = width - visibleWidth(brand + advisor) - 9;
						if (visibleWidth(stats) > statsLimit) stats = [contextStat, costStat].filter(Boolean).join(divider);
						if (visibleWidth(stats) > statsLimit) stats = contextStat;
						if (visibleWidth(stats) > statsLimit) stats = "";
					}

					const cwd = sessionManager.getCwd();
					const folder = plain(cwd === home || cwd.startsWith(`${home}${path.sep}`) ? `~${cwd.slice(home.length)}` : cwd);
					const room = Math.max(0, width - visibleWidth(brand + advisor) - (stats ? visibleWidth(divider + stats) : 0));
					const label = `${icons.model} ${plain(model?.name || model?.id || "No model")}`;
					const thinking = model ? ` [${ctx.thinkingLevel}]` : "";
					const modelWidth = Math.min(visibleWidth(label) + thinking.length, Math.max(room - 12, Math.floor(room / 2)));
					const pathWidth = room - modelWidth - visibleWidth(divider) - 2;
					let project = "";
					if (pathWidth >= 7 && folder) {
						const folderWidth = visibleWidth(folder);
						const shown = folderWidth > pathWidth
							? `…${sliceByColumn(folder, folderWidth - pathWidth + 1, pathWidth - 1, true)}`
							: folder;
						project = theme.fg("text", `${icons.folder} ${shown}`);
					}
					const labelWidth = project ? modelWidth : room;
					const suffix = labelWidth > thinking.length ? thinking : "";
					const identity = theme.fg("thinkingMax", truncateToWidth(label, labelWidth - suffix.length, "…") + suffix) + advisor;
					const line = truncateToWidth(brand + [identity, project, stats].filter(Boolean).join(divider), width, "…");
					const statuses = [...footerData.getExtensionStatuses()].sort(([a], [b]) => a.localeCompare(b))
						.map(([, text]) => statusText(text)).filter((text) => visibleWidth(text) > 0);
					const status = statuses.join(`\x1b[0m${divider}`);
					return status ? [line, truncateToWidth(status, width, "…")] : [line];
				},
			};
		});
	});
}
