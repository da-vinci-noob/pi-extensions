import { CustomEditor, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { pickRewind } from "./picker.ts";

const undoKey = Symbol.for("pi.better-rewind.undo");
// Pi reloads the extension on a fork; only the new session can offer its undo.
const state = globalThis as typeof globalThis & { [undoKey]?: { target: string; source: string; draft: string } };

export default function betterRewind(pi: ExtensionAPI) {
	let picking = false;
	pi.registerCommand("rewind", {
		description: "Browse and rewind the current transcript, or /rewind undo",
		getArgumentCompletions: (prefix) =>
			"undo".startsWith(prefix.trim())
				? [{ value: "undo", label: "undo", description: "Return to the previous session" }] : null,
		async handler(args, ctx) {
			if (ctx.mode !== "tui" || picking) return;
			if (!ctx.isIdle() || ctx.hasPendingMessages()) {
				ctx.ui.notify("Wait for the current turn before rewinding.", "warning");
				return;
			}
			picking = true;
			try {
				if (args.trim() === "undo") {
					const undo = state[undoKey];
					if (!undo || undo.target !== ctx.sessionManager.getSessionId()) {
						ctx.ui.notify("No rewind to undo in this session.", "info");
						return;
					}
					await ctx.switchSession(undo.source, { withSession: async next => {
						delete state[undoKey];
						next.ui.setEditorText(undo.draft);
						next.ui.notify("Returned to the original session.", "info");
					} });
					return;
				}
				if (args.trim()) {
					ctx.ui.notify("Usage: /rewind [undo]", "info");
					return;
				}
				const target = await pickRewind(ctx);
				if (!target || !ctx.isIdle() || ctx.hasPendingMessages()) return;
				if (target.position === "at" && target.entryId === ctx.sessionManager.getLeafId()) {
					ctx.ui.notify("Already at this point.", "info");
					return;
				}
				const source = ctx.sessionManager.getSessionFile();
				const draft = ctx.ui.getEditorText();
				const entry = ctx.sessionManager.getEntry(target.entryId);
				const content = target.position === "before" && entry?.type === "message" && entry.message.role === "user"
					? entry.message.content : undefined;
				const text = typeof content === "string" ? content : content?.flatMap(part => part.type === "text" ? [part.text] : []).join("");
				const hasImages = Array.isArray(content) && content.some(part => part.type === "image");
				await ctx.fork(target.entryId, { position: target.position, withSession: async next => {
					if (source) state[undoKey] = { source, draft, target: next.sessionManager.getSessionId() };
					else delete state[undoKey];
					if (text !== undefined) next.ui.setEditorText(text);
					next.ui.notify(source ? "Rewound in a new session. /rewind undo to return." : "Rewound in this temporary session.", "info");
					if (hasImages) next.ui.notify("Pi restored the prompt text only. Reattach any images before sending.", "warning");
				} });
			} catch (error) {
				ctx.ui.notify(`Rewind failed: ${error instanceof Error ? error.message : String(error)}`, "error");
			} finally { picking = false; }
		},
	});

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		const previous = ctx.ui.getEditorComponent();
		let lastEscape = 0;
		ctx.ui.setEditorComponent((tui, theme, keys) => {
			const editor = previous?.(tui, theme, keys) ?? new CustomEditor(tui, theme, keys, { embedWorkingStatus: true });
			const handle = editor.handleInput.bind(editor);
			const withAutocomplete = editor as typeof editor & Pick<CustomEditor, "isShowingAutocomplete">;
			editor.handleInput = data => {
				if (!keys.matches(data, "app.interrupt") || pi.getSettings().doubleEscapeAction === "none" ||
					!ctx.isIdle() || ctx.hasPendingMessages() || editor.getText().trim() || withAutocomplete.isShowingAutocomplete?.()) {
					lastEscape = 0;
					handle(data);
					return;
				}
				const now = Date.now();
				if (lastEscape && now - lastEscape < 500) {
					lastEscape = 0;
					if (pi.getCommands().some(command => command.source === "extension" && command.name === "rewind")) {
						pi.sendUserMessage("/rewind", { expandPromptTemplates: true });
					}
				} else {
					lastEscape = now;
					// Pi's idle flag doesn't include a user-started shell command. Let the
					// first Esc reach its native handler so Bash cancellation still works.
					handle(data);
				}
			};
			return editor;
		});
	});
}
