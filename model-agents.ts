import * as fs from "node:fs/promises";
import * as path from "node:path";
import { getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import {
	type BuildSystemPromptOptions,
	type ExtensionAPI,
	type ExtensionContext,
	getAgentDir,
	getDocsPath,
} from "@earendil-works/pi-coding-agent";
import { replaceControlCharacters, stripTerminalSequences, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

type ContextFiles = NonNullable<BuildSystemPromptOptions["contextFiles"]>;

interface ContextSource {
	label: string;
	file?: string;
	content?: string;
	description?: string;
}

const SOURCE_PREVIEW_BYTES = 256 * 1024;

function singleLine(value: string): string {
	return replaceControlCharacters(stripTerminalSequences(value)).trim();
}

async function sourceText(source: ContextSource): Promise<string> {
	if (source.content !== undefined) return source.content || "(Empty file)";
	if (!source.file || !path.isAbsolute(source.file)) return "No standalone source file is exposed by Pi for this item.";
	try {
		const file = await fs.open(source.file, "r");
		try {
			const stat = await file.stat();
			if (!stat.isFile()) return "Source is not a regular file.";
			const bytes = Buffer.alloc(Math.min(stat.size, SOURCE_PREVIEW_BYTES));
			const { bytesRead } = await file.read(bytes);
			const text = bytes.toString("utf8", 0, bytesRead) || "(Empty file)";
			return stat.size > SOURCE_PREVIEW_BYTES ? `${text}\n\n[Preview stops at 256 KiB; open the source file for the rest.]` : text;
		} finally {
			await file.close();
		}
	} catch {
		return "Could not read this source file. It may have moved or become unreadable.";
	}
}

async function showSource(ui: ExtensionContext["ui"], source: ContextSource): Promise<void> {
	const body = stripTerminalSequences(await sourceText(source))
		.split(/\r\n|[\r\n\u2028\u2029]/).map((line) => replaceControlCharacters(line.replace(/\t/g, "    "))).join("\n");
	await ui.custom<void>((tui, theme, kb, done) => {
		let offset = 0;
		let cachedWidth = -1;
		let lines: string[] = [];
		let page = 1;
		const metadata = [source.file, source.description].filter((value): value is string => !!value).map(singleLine);
		return {
			capturesViewportInput: true,
			invalidate() {},
			render(width) {
				if (cachedWidth !== width) {
					lines = wrapTextWithAnsi(body, Math.max(1, width));
					cachedWidth = width;
				}
				const header = metadata.flatMap((value) => wrapTextWithAnsi(value, Math.max(1, width)));
				page = Math.max(1, Math.min(20, tui.terminal.rows - header.length - 8));
				offset = Math.min(offset, Math.max(0, lines.length - page));
				return [
					theme.fg("accent", singleLine(source.label)),
					...header.map((line) => theme.fg("muted", line)),
					"",
					...lines.slice(offset, offset + page),
					theme.fg("dim", `${offset + 1}–${Math.min(offset + page, lines.length)}/${lines.length} · ↑↓ / PgUp PgDn scroll · Esc back`),
				].map((line) => truncateToWidth(line, width, "…"));
			},
			handleInput(data) {
				if (kb.matches(data, "tui.select.cancel")) return done();
				if (kb.matches(data, "tui.select.up")) offset--;
				else if (kb.matches(data, "tui.select.down")) offset++;
				else if (kb.matches(data, "tui.select.pageUp")) offset -= page;
				else if (kb.matches(data, "tui.select.pageDown")) offset += page;
				else return;
				offset = Math.max(0, offset);
				tui.requestRender();
			},
		};
	});
}

// A provider or model ID, including one containing a slash, occupies one directory.
function directoryName(id: string): string {
	return encodeURIComponent(id).replace(/^\.{1,2}$/, (dots) => "%2E".repeat(dots.length));
}

export default function (pi: ExtensionAPI) {
	const cliArgs = process.argv.slice(2);
	const end = cliArgs.indexOf("--");
	const noContextFiles = cliArgs.slice(0, end < 0 ? undefined : end)
		.some((arg) => arg === "--no-context-files" || arg === "-nc");
	const agentDir = path.resolve(getAgentDir());
	const modelDir = path.join(agentDir, "model-agents");
	const profilePrefix = `<project_instructions path="${modelDir}${path.sep}`;

	const resolveContext = async (files: ContextFiles, model: ExtensionContext["model"]): Promise<ContextFiles> => {
		if (noContextFiles || !model?.provider || !model.id) return files;
		const file = path.join(modelDir, directoryName(model.provider), directoryName(model.id), "AGENTS.md");
		let content: string;
		try {
			content = await fs.readFile(file, "utf8");
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "ENOENT" || code === "ENOTDIR") return files;
			throw error;
		}
		return [
			{ path: file, content: content.replace(/^\uFEFF/, "") },
			...files.filter((entry) => path.dirname(path.resolve(entry.path)) !== agentDir),
		];
	};

	pi.registerCommand("context", {
		description: "Inspect AGENTS files, skills, and command source [filter]",
		async handler(args, ctx) {
			if (ctx.mode !== "tui") {
				ctx.ui.notify("/context requires the interactive terminal", "warning");
				return;
			}
			const options = ctx.getSystemPromptOptions();
			let files = options.contextFiles ?? [];
			let note = "";
			try {
				files = await resolveContext(files, ctx.model);
			} catch {
				note = "Model-specific AGENTS is unreadable; showing default context.";
			}
			const skills = options.skills ?? [];
			const commands = pi.getCommands();
			const model = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "no model";
			const recordedPrompt = getCurrentSystemPrompt(ctx.sessionManager.buildSessionProjection().messages);
			const sources: ContextSource[] = [
				...files.map(({ path: file, content }) => ({
					label: `AGENTS · ${file}`,
					file,
					content,
					description: "Instruction text selected for the next turn",
				})),
				...skills.map((skill) => ({
					label: `Skill · ${skill.name}`,
					file: skill.filePath,
					description: skill.disableModelInvocation ? "Not advertised to the model" : skill.description,
				})),
				...commands.map((command) => ({
					label: `Command · /${command.name}`,
					file: command.sourceInfo.path,
					description: command.description,
				})),
				{ label: "Built-in command reference", file: path.join(getDocsPath(), "slash-commands.md") },
				{
					label: "System · base prompt inputs and active tools",
					content: [
						`Model: ${model}`, `Working directory: ${options.cwd}`,
						`Active tools: ${pi.getActiveTools().join(", ") || "none"}`,
						...(options.customPrompt ? ["Custom system prompt:", options.customPrompt] : []),
						...(options.appendSystemPrompt ? ["Appended system instructions:", options.appendSystemPrompt] : []),
						...Object.entries(options.sections ?? {}).flatMap(([key, text]) => [key, text]),
					].join("\n\n"),
				},
				...(recordedPrompt ? [{ label: "System · last recorded prompt", content: recordedPrompt }] : []),
			];
			const terms = args.trim().toLowerCase().split(/\s+/).filter(Boolean);
			const visible = sources.filter((source) => terms.every((term) => `${source.label} ${source.file ?? ""}`.toLowerCase().includes(term)));
			if (visible.length === 0) {
				ctx.ui.notify("No context items match that filter", "info");
				return;
			}
			const title = `Context · ${singleLine(model)} · ${files.length} AGENTS · ${skills.length} skills · ${commands.length} resource commands`;
			const labels = visible.map((source) => singleLine(source.label));
			if (note) ctx.ui.notify(note, "warning");
			while (true) {
				const choice = await ctx.ui.select(title, labels);
				if (choice === undefined) return;
				const source = visible[labels.indexOf(choice)];
				if (source) await showSource(ctx.ui, source);
			}
		},
	});

	if (noContextFiles) return;
	pi.on("before_agent_start", async (event, ctx) => {
		const options = event.systemPromptOptions;
		options.contextFiles = await resolveContext(options.contextFiles, ctx.model);
	});

	// Models that see mid-conversation system patches should get only the current
	// project-context section, not earlier models' global instructions as well.
	pi.on("context_with_system", ({ messages }) => {
		if (messages[0]?.role !== "system") return;
		let latest: string | null | undefined;
		let profileSeen = false;
		for (const message of messages) {
			if (message.role !== "system" || message.sections?.project_context === undefined) continue;
			latest = message.sections.project_context;
			profileSeen ||= latest?.includes(profilePrefix) ?? false;
		}
		if (!profileSeen) return;

		return {
			messages: messages.flatMap((message, index) => {
				if (message.role !== "system" || (index !== 0 && message.sections?.project_context === undefined)) return [message];
				const sections = { ...message.sections };
				if (index === 0 && latest != null) sections.project_context = latest;
				else delete sections.project_context;
				if (index !== 0 && !message.content.length && !message.toolsAdded?.length && !message.toolsRemoved?.length && Object.keys(sections).length === 0) return [];
				return [{ ...message, sections }];
			}),
		};
	});
}
