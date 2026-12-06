import { CustomEditor, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { openResume } from "./picker.ts";

// A distinct dispatch name avoids Pi's built-in command collision warning.
const dispatchName = "_better-resume";

export default function betterResume(pi: ExtensionAPI) {
	let picking = false;
	pi.registerCommand(dispatchName, {
		description: "Internal action for the /resume picker",
		async handler(args, ctx) {
			if (ctx.mode !== "tui" || picking) return;
			if (!ctx.isIdle() || ctx.hasPendingMessages()) {
				ctx.ui.notify("Wait for the current turn before resuming another session.", "warning");
				return;
			}
			picking = true;
			try { await openResume(args, ctx); }
			finally { picking = false; }
		},
	});

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		const previous = ctx.ui.getEditorComponent();
		ctx.ui.setEditorComponent((tui, theme, keys) => {
			const editor = previous?.(tui, theme, keys) ?? new CustomEditor(tui, theme, keys, { embedWorkingStatus: true });
			const handle = editor.handleInput.bind(editor);
			const dispatch = (args: string, native: () => void) => {
				if (!pi.getCommands().some(command => command.source === "extension" && command.name === dispatchName)) {
					native();
					return;
				}
				pi.sendUserMessage(`/${dispatchName} ${args}`.trimEnd(), { expandPromptTemplates: true });
			};
			editor.handleInput = data => {
				const submit = editor.onSubmit;
				const native = () => submit?.call(editor, "/resume");
				if (keys.matches(data, "app.session.resume") && !keys.matches(data, "tui.editor.historyPrevious") && !keys.matches(data, "tui.editor.historyNext")) {
					dispatch("", native);
					return;
				}
				// Pi 1.8 handles bare /resume in the host before extension dispatch.
				// Intercept the actual editor submission, not Enter (which can accept autocomplete).
				const intercept = (text: string) => {
					const match = /^\/resume(?:\s+([\s\S]*))?$/.exec(text.trim());
					if (!match) submit?.call(editor, text);
					else if (match[1] === "--native") native();
					else dispatch(match[1] ?? "", native);
				};
				editor.onSubmit = intercept;
				try { handle(data); }
				finally { if (editor.onSubmit === intercept) editor.onSubmit = submit; }
			};
			return editor;
		});
	});
}
