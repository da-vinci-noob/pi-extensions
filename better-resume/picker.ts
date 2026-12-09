import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { open, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { getAgentDir, SessionManager, type ExtensionCommandContext, type SessionInfo } from "@earendil-works/pi-coding-agent";
import { fuzzyMatch, Input, matchesKey, stripTerminalSequences, truncateToWidth } from "@earendil-works/pi-tui";

const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const time = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const previewChunkBytes = 128 * 1024;
const maxQuery = 256;

// Session text and paths are data, never terminal markup.
function plain(text: string): string {
	return stripTerminalSequences(text).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ");
}

function excerpt(text: string, limit = 240): string {
	const clean = plain(text.slice(0, limit * 2)).replace(/\s+/g, " ").trim();
	return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

function title(session: SessionInfo): string {
	return excerpt(session.name || session.firstMessage) || "Untitled session";
}

function dayOf(value: Date): string {
	return Number.isFinite(value.getTime()) ? date.format(value) : "Unknown date";
}

function readPins(path: string): Set<string> {
	try {
		const value: unknown = JSON.parse(readFileSync(path, "utf8"));
		if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
			throw new Error("Expected an array of session paths");
		}
		return new Set(value);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Set();
		throw error;
	}
}

function togglePin(path: string, sessionPath: string): Set<string> {
	const pins = readPins(path);
	if (!pins.delete(sessionPath)) pins.add(sessionPath);
	mkdirSync(dirname(path), { recursive: true });
	const temporary = `${path}.${randomUUID()}.tmp`;
	try {
		writeFileSync(temporary, JSON.stringify([...pins]) + "\n", { mode: 0o600, flag: "wx" });
		renameSync(temporary, path);
	} finally {
		rmSync(temporary, { force: true });
	}
	return pins;
}

function localDay(value: Date): number {
	return Number.isFinite(value.getTime()) ? new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime() : -Infinity;
}

function rank(sessions: SessionInfo[], query: string, pins: Set<string>, transcriptIndex: Map<string, string>) {
	const term = query.trim().toLowerCase();
	return sessions.flatMap((session) => {
		const pinned = pins.has(session.path);
		if (!term) return [{ session, pinned, tier: 0, score: 0 }];
		const fields = [session.id, session.cwd, title(session)].map((field) => field.toLowerCase());
		if (fields.includes(term)) return [{ session, pinned, tier: 0, score: 0 }];
		if (fields.some((field) => field.includes(term))) return [{ session, pinned, tier: 1, score: 0 }];
		let transcript = transcriptIndex.get(session.path);
		if (transcript === undefined) {
			transcript = session.allMessagesText.toLowerCase();
			transcriptIndex.set(session.path, transcript);
		}
		if (transcript.includes(term)) return [{ session, pinned, tier: 2, score: 0 }];
		const scores = fields.map((field) => fuzzyMatch(term, field)).filter((match) => match.matches);
		return scores.length ? [{ session, pinned, tier: 3, score: Math.min(...scores.map((match) => match.score)) }] : [];
	}).sort((a, b) => a.tier - b.tier || Number(b.pinned) - Number(a.pinned)
		|| (a.pinned ? 0 : localDay(b.session.modified) - localDay(a.session.modified))
		|| a.score - b.score || b.session.modified.getTime() - a.session.modified.getTime());
}

function sessionRows(ranked: ReturnType<typeof rank>, expanded: Set<string>, flat: boolean) {
	const leaf = (row: (typeof ranked)[number]) => ({ ...row, depth: 0, children: 0 });
	if (flat) return ranked.map(leaf);
	const paths = new Set(ranked.map(row => resolve(row.session.path)));
	const children = new Map<string, typeof ranked>();
	const roots: typeof ranked = [];
	for (const row of ranked) {
		const parent = row.session.parentSessionPath && resolve(row.session.parentSessionPath);
		if (!row.pinned && parent && parent !== resolve(row.session.path) && paths.has(parent)) {
			const family = children.get(parent) ?? [];
			family.push(row);
			children.set(parent, family);
		} else roots.push(row);
	}
	const rows: ReturnType<typeof leaf>[] = [];
	const visited = new Set<string>();
	const stack = roots.reverse().map(row => ({ row, depth: 0, show: true }));
	while (stack.length) {
		const { row, depth, show } = stack.pop()!;
		const path = resolve(row.session.path);
		if (visited.has(path)) continue;
		visited.add(path);
		const family = children.get(path) ?? [];
		if (show) rows.push({ ...row, depth, children: family.length });
		for (let i = family.length - 1; i >= 0; i--) {
			stack.push({ row: family[i], depth: depth + 1, show: show && expanded.has(path) });
		}
	}
	// Corrupt parent cycles should not make a session unreachable.
	return rows.concat(ranked.filter(row => !visited.has(resolve(row.session.path))).map(leaf));
}

async function* newestSessionLines(path: string, signal: AbortSignal) {
	const file = await open(path, "r");
	try {
		const fragments: Buffer[] = [];
		for (let end = (await file.stat()).size; end > 0;) {
			signal.throwIfAborted();
			const start = Math.max(0, end - previewChunkBytes);
			const chunk = Buffer.alloc(end - start);
			for (let offset = 0; offset < chunk.length;) {
				const { bytesRead } = await file.read(chunk, offset, chunk.length - offset, start + offset);
				if (!bytesRead) throw new Error("Session file changed while reading the preview");
				offset += bytesRead;
			}
			signal.throwIfAborted();

			for (let right = chunk.length; right > 0;) {
				const newline = chunk.lastIndexOf(10, right - 1);
				const part = chunk.subarray(newline + 1, right);
				if (newline < 0 && start > 0) {
					fragments.push(part);
					break;
				}
				// Decode after joining so UTF-8 split at a chunk boundary is preserved.
				if (fragments.length) {
					fragments.push(part);
					const line = Buffer.concat(fragments.reverse()).toString("utf8");
					fragments.length = 0;
					yield line;
				} else if (part.length) yield part.toString("utf8");
				right = newline;
			}
			end = start;
		}
	} finally {
		await file.close();
	}
}

async function recentConversation(path: string, signal: AbortSignal) {
	// shortcut: previews use file order; use a branch index if branch-exact previews are needed.
	const earlier: string[] = [];
	let lastPrompt: string | undefined;
	let lastReply: string | undefined;
	for await (const line of newestSessionLines(path, signal)) {
		try {
			const entry = JSON.parse(line);
			if (entry?.type !== "message") continue;
			const { role, content } = entry.message;
			if (role !== "user" && role !== "assistant") continue;
			const newest = !lastPrompt && !lastReply;
			const latestPrompt = role === "user" && !lastPrompt;
			if (!newest && !latestPrompt && earlier.length >= 4) continue;
			const text = typeof content === "string" ? excerpt(content) : Array.isArray(content)
				? excerpt(content.slice(0, 32).flatMap((block) => block?.type === "text" && typeof block.text === "string" ? [block.text.slice(0, 240)] : []).join(" ")) : "";
			if (!text) continue;
			if (latestPrompt) lastPrompt = text;
			else if (newest) lastReply = text;
			else earlier.unshift(`${role === "user" ? "You" : "Assistant"}: ${text}`);
			if (lastPrompt && earlier.length === 4) break;
		} catch {
			// The last line may still be getting written.
		}
	}
	return { lastPrompt, lastReply, earlier };
}

export async function openResume(args: string, ctx: ExtensionCommandContext): Promise<void> {
	if (ctx.mode !== "tui") {
		ctx.ui.notify("Better Resume requires interactive Pi.", "warning");
		return;
	}
	const ui = ctx.ui;
	const cwd = ctx.cwd;
	const current = ctx.sessionManager.getSessionFile();
	const currentPaths = new Set(current ? [resolve(current)] : []);
	async function markCurrent(sessions: SessionInfo[]) {
		if (!current) return sessions;
		// Only check filesystem identity for plausible aliases of the active session file.
		const aliases = sessions.filter(({ path }) => !currentPaths.has(resolve(path)) && basename(path) === basename(current));
		if (!aliases.length) return sessions;
		const active = await stat(current, { bigint: true }).catch(() => undefined);
		if (!active) return sessions;
		await Promise.all(aliases.map(async ({ path }) => {
			const file = await stat(path, { bigint: true }).catch(() => undefined);
			if (file && file.dev === active.dev && file.ino === active.ino) currentPaths.add(resolve(path));
		}));
		return sessions;
	}
	const sessionDir = ctx.sessionManager.getSessionDir() || undefined;
	// The read-only command context exposes the effective dir, not getCustomSessionDir().
	// create() calculates the native default without writing until a message is appended.
	const customDir = sessionDir === SessionManager.create(cwd).getSessionDir() ? undefined : sessionDir;
	const loadAll = (signal?: AbortSignal) => SessionManager.listAll(customDir, undefined, signal).then(markCurrent);
	const query = args.trim();
	const idArg = /^--id\s+(\S+)$/.exec(query);
	if (/^--id(?:\s|$)/.test(query) && !idArg) {
		ui.notify("Usage: --id <session ID prefix>", "warning");
		return;
	}

	try {
		const local = await markCurrent(await SessionManager.list(cwd, customDir));
		let collision: SessionInfo[] | undefined;
		let selected: SessionInfo | undefined;
		let all: SessionInfo[] | undefined;
		if (idArg) {
			const prefix = idArg[1].toLowerCase();
			const matching = (session: SessionInfo) => session.id.toLowerCase().startsWith(prefix);
			const localMatches = local.filter(matching);
			const matches = localMatches.length ? localMatches : (all = await loadAll()).filter(matching);
			if (!matches.length) {
				ui.notify(`No session ID starts with ${excerpt(idArg[1])}.`, "warning");
				return;
			}
			if (matches.length === 1) selected = matches[0];
			else collision = matches;
		}

		if (!selected) selected = await ui.custom<SessionInfo | undefined>((tui, theme, keys, done) => {
			const pinPath = join(getAgentDir(), "better-resume-pins.json");
			const input = new Input({ prompt: "Search: ", placeholder: "name, transcript, project, ID" });
			const transcriptIndex = new Map<string, string>();
			const expanded = new Set<string>();
			input.setValue(collision ? "" : plain(query).slice(0, maxQuery));
			const controller = new AbortController();
			let scopeAll = !!all;
			let loading = false;
			let scopeError = "";
			let pinError = "";
			let pins = new Set<string>();
			try { pins = readPins(pinPath); } catch { pinError = "Cannot read pins"; }
			let index = 0;
			let first = 0;
			let page = 1;
			let rows = availableRows();
			let previewPath: string | undefined;
			let conversation: Awaited<ReturnType<typeof recentConversation>> | null | undefined;
			let previewController: AbortController | undefined;

			function availableRows() {
				const query = input.getValue().trim();
				const ranked = rank(collision ?? (scopeAll ? all ?? local : local), query, pins, transcriptIndex);
				return sessionRows(ranked, expanded, !!collision || !!query);
			}
			function refreshPreview() {
				const path = rows[index]?.session.path;
				if (path === previewPath) return;
				previewPath = path;
				conversation = undefined;
				previewController?.abort();
				if (!path) return;
				const request = previewController = new AbortController();
				void recentConversation(path, request.signal).catch(() => null).then((result) => {
					if (request.signal.aborted) return;
					conversation = result;
					tui.requestRender();
				});
			}
			function rebuild(keepSelection = false) {
				const path = rows[index]?.session.path;
				rows = availableRows();
				index = keepSelection ? Math.max(0, rows.findIndex((row) => row.session.path === path)) : 0;
				first = 0;
				refreshPreview();
			}
			function toggleScope() {
				scopeAll = !scopeAll;
				if (scopeAll && !all && !loading) {
					loading = true;
					scopeError = "";
					void loadAll(controller.signal).then((sessions) => { all = sessions; }, () => {
						scopeError = "Could not load all sessions · Tab to retry";
					}).finally(() => {
						if (controller.signal.aborted) return;
						loading = false;
						if (scopeAll) rebuild(true);
						tui.requestRender();
					});
				}
				rebuild(true);
			}
			refreshPreview();
			return {
				get focused() { return input.focused; },
				set focused(value: boolean) { input.focused = value; },
				invalidate() { input.invalidate(); },
				dispose() { controller.abort(); previewController?.abort(); },
				handleInput(data: string) {
					if (keys.matches(data, "tui.select.cancel")) { done(undefined); return; }
					if (keys.matches(data, "tui.select.confirm")) {
						if (rows[index]) done(rows[index].session);
						return;
					}
					if (keys.matches(data, "tui.input.tab")) {
						if (!collision) toggleScope();
					} else if (matchesKey(data, "ctrl+o")) {
						const row = rows[index];
						if (row?.children) {
							const path = resolve(row.session.path);
							if (!expanded.delete(path)) expanded.add(path);
							rebuild(true);
						}
					} else if (matchesKey(data, "ctrl+p")) {
						if (rows[index]) {
							try { pins = togglePin(pinPath, rows[index].session.path); pinError = ""; }
							catch { pinError = "Cannot save pins"; }
							rebuild(true);
						}
					} else {
						const shift = keys.matches(data, "tui.select.up") ? -1 : keys.matches(data, "tui.select.down") ? 1
							: keys.matches(data, "tui.select.pageUp") ? -page : keys.matches(data, "tui.select.pageDown") ? page : 0;
						if (shift) {
							index = Math.max(0, Math.min(rows.length - 1, index + shift));
							refreshPreview();
						} else {
							const before = input.getValue();
							input.handleInput(data);
							const value = input.getValue();
							const clean = plain(value).slice(0, maxQuery);
							if (clean !== value) input.setValue(clean);
							if (clean !== before) rebuild();
						}
					}
					tui.requestRender();
				},
				render(width: number): string[] {
					const wide = width >= 96;
					const available = Math.max(1, Math.min(25, tui.terminal.rows - 5));
					const currentCard = rows[index]?.session;
					const previewHeight = currentCard && !wide ? Math.min(10, Math.max(0, available - 4)) : 0;
					const listHeight = available - previewHeight;
					const listWidth = wide ? Math.floor(width * 0.51) : width;
					const list: string[] = [];
					const accents = (text: string) => theme.fg("accent", text);
					const muted = (text: string) => theme.fg("muted", text);
					page = Math.max(1, Math.floor(listHeight / 3));
					first = Math.max(0, Math.min(index, Math.max(first, index - page + 1)));
					let lastGroup = "";
					for (let i = first; i < rows.length; i++) {
						const { session, pinned, tier, depth, children } = rows[i];
						const group = depth && lastGroup ? lastGroup : `${pinned ? "Pinned" : dayOf(session.modified)}${input.getValue().trim() ? ` · ${["Exact", "Contains", "Transcript", "Fuzzy"][tier]}` : ""}`;
						const indent = "  ".repeat(Math.min(depth, 5));
						const marker = `${i === index ? ">" : " "} ${indent}${pinned ? "* " : ""}`;
						const path = resolve(session.path);
						const family = children ? `${expanded.has(path) ? "▾" : "▸"} ${children} · ` : depth ? "↳ " : "";
						const currentMark = currentPaths.has(path) ? "[current] " : "";
						const card = `${marker}${family}${currentMark}${title(session)}`;
						if (list.length && list.length + (group === lastGroup ? 2 : 3) > listHeight) break;
						if (group !== lastGroup && listHeight >= 3) list.push(muted(group));
						list.push(i === index ? accents(theme.bold(card)) : card);
						if (listHeight >= 2) list.push(muted(`  ${indent}${excerpt(session.id, 12)} · ${excerpt(session.cwd) || "Unknown project"}`));
						lastGroup = group;
					}
					if (!list.length) list.push(muted("No matching sessions"));

					const preview = currentCard ? [
						accents("Session preview"),
						...(conversation?.lastPrompt ? [`Last prompt: ${conversation.lastPrompt}`] : []),
						...(conversation?.lastReply ? [`Last message: Assistant: ${conversation.lastReply}`] : []),
						...(!conversation?.lastPrompt && !conversation?.lastReply ? [muted(conversation === undefined
							? "Loading preview…" : conversation === null ? "Preview unavailable." : "No text in the preview window.")] : []),
						`ID: ${excerpt(currentCard.id)}`,
						`Project: ${excerpt(currentCard.cwd) || "Unknown"}`,
						`${dayOf(currentCard.modified)}${Number.isFinite(currentCard.modified.getTime()) ? `, ${time.format(currentCard.modified)}` : ""} · ${currentCard.messageCount} messages`,
						`Opening: ${excerpt(currentCard.firstMessage)}`,
						...(conversation?.earlier.length ? [muted("Earlier conversation"), ...conversation.earlier] : []),
					] : [];
					const body = wide && preview.length ? Array.from({ length: Math.min(available, Math.max(list.length, preview.length)) }, (_, i) =>
						truncateToWidth(list[i] ?? "", listWidth, "…", true) + muted(" │ ")
						+ truncateToWidth(preview[i] ?? "", width - listWidth - 3),
					) : [...list, ...preview.slice(0, previewHeight)];
					const scope = scopeAll ? "All projects" : "This project";
					const heading = `Resume · ${collision ? `ID collision (${scope})` : scope} · ${rows.length ? index + 1 : 0}/${rows.length}`;
					const status = (scopeAll && (loading ? "Loading all sessions…" : scopeError)) || pinError;
					return [accents(theme.bold(heading)), ...input.render(width), ...body,
						muted(status || `${rows[index]?.children ? "Ctrl+O children · " : ""}${collision ? "" : "Tab scope · "}↑/↓ move · Enter resume · Ctrl+P pin · Esc close`),
					].map((line) => truncateToWidth(line, width));
				},
			};
		}, { blocked: { kind: "question", message: "Choose a session to resume" } });

		if (!selected || currentPaths.has(resolve(selected.path))) return;
		const target = selected;
		// Let native Pi offer cwd recovery explicitly instead of invoking its switch-time fork prompt here.
		const targetDirectory = target.cwd ? await stat(target.cwd, { bigint: true }).catch(() => undefined) : undefined;
		if (target.cwd && !targetDirectory?.isDirectory()) {
			const command = plain(target.path) === target.path ? `pi --session '${target.path.replace(/'/g, "'\\''")}'` : "pi --resume";
			ui.notify(`Project directory unavailable: ${excerpt(target.cwd)}. From the desired fallback folder, use ${command} for Pi's native recovery options.`, "warning");
			return;
		}
		if (targetDirectory && resolve(target.cwd) !== resolve(cwd)) {
			// Directory identity treats macOS /var and /private/var (and project symlinks) alike.
			const here = await stat(cwd, { bigint: true }).catch(() => undefined);
			if ((!here || here.dev !== targetDirectory.dev || here.ino !== targetDirectory.ino) && !await ui.confirm(
				"Resume in another project?", `Switch from ${excerpt(cwd)} to ${excerpt(target.cwd)}?`,
			)) return;
		}
		const file = await stat(target.path).catch(() => undefined);
		if (!file?.isFile() || !file.size) {
			ui.notify("Session file is no longer available. Reopen the picker to refresh.", "warning");
			return;
		}
		await ctx.switchSession(target.path);
	} catch (error) {
		ui.notify(`Better Resume: ${excerpt(error instanceof Error ? error.message : String(error))}`, "error");
	}
}
