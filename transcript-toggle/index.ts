import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Component, getKeybindings, isKeyRelease } from "@earendil-works/pi-tui";

const modeEntryType = "transcript-toggle-mode";
const hideThinking = Symbol.for("@da-vinci-noob/pi-transcript-toggle/hideThinking");

type Mode = "expanded" | "collapsed" | "click" | "sync";
const MODES: Record<Mode, string> = {
	expanded: "Always expanded",
	collapsed: "Always collapsed",
	click: "Click to toggle",
	sync: "Sync with tool output (Ctrl+O)",
};
const DEFAULT_MODE: Mode = "expanded";

type Container = Component & { children: Component[]; addChild(child: Component): void };
type Transcript = Container & { [hideThinking]?: boolean };
type Assistant = Component & {
	contentContainer: Container;
	hideThinkingBlock?: boolean;
	setHideThinkingBlock(hidden: boolean): void;
};
type Clickable = Component & { child?: Component; onMouse?: (event: unknown) => unknown };

function isContainer(component: Component | undefined): component is Container {
	return !!component && "children" in component && Array.isArray(component.children) &&
		"addChild" in component && typeof component.addChild === "function";
}

/** Pi mounts the document root first: header, loaded resources, then the transcript. */
function findTranscript(tui: { children: Component[] }): Transcript | undefined {
	for (const root of tui.children) {
		if (!isContainer(root) || root.children.length < 3) continue;
		const [header, resources, chat] = root.children;
		if (isContainer(header) && isContainer(resources) && isContainer(chat)) return chat as Transcript;
	}
	return undefined;
}

function savedMode(ctx: ExtensionContext): Mode {
	let mode: Mode = DEFAULT_MODE;
	for (const entry of ctx.sessionManager.getEntries()) {
		if (entry.type !== "custom" || entry.customType !== modeEntryType) continue;
		const value = (entry.data as { mode?: unknown } | undefined)?.mode;
		if (typeof value === "string" && Object.hasOwn(MODES, value)) mode = value as Mode;
	}
	return mode;
}

export default function transcriptToggle(pi: ExtensionAPI) {
	let detach: ((keepVisibility: boolean) => void) | undefined;
	let applyMode: ((mode: Mode) => void) | undefined;

	pi.registerCommand("thinking-blocks", {
		description: "Set thinking block mode: expanded, collapsed, click, or sync",
		getArgumentCompletions: (prefix) =>
			(Object.keys(MODES) as Mode[])
				.filter((mode) => mode.startsWith(prefix.trim().toLowerCase()))
				.map((mode) => ({ value: mode, label: mode, description: MODES[mode] })),
		handler: async (args, ctx) => {
			const requested = (args ?? "").trim().toLowerCase();
			if (requested && !Object.hasOwn(MODES, requested)) {
				ctx.ui.notify(`Usage: /thinking-blocks [${Object.keys(MODES).join("|")}]`, "error");
				return;
			}
			let mode = requested as Mode | undefined;
			if (!mode) {
				const picked = await ctx.ui.select("Thinking blocks", Object.values(MODES));
				if (!picked) return;
				mode = (Object.keys(MODES) as Mode[]).find((key) => MODES[key] === picked);
			}
			if (!mode) return;
			if (!applyMode) {
				ctx.ui.notify("Transcript Toggle is not active in this session.", "warning");
				return;
			}
			applyMode(mode);
			pi.appendEntry(modeEntryType, { mode });
			ctx.ui.notify(`Thinking blocks: ${MODES[mode]}`, "info");
		},
	});

	pi.on("session_start", (event, ctx) => {
		if (ctx.mode !== "tui") return;
		detach?.(event.reason === "reload");
		const initialMode = savedMode(ctx);

		ctx.ui.setWidget("transcript-toggle", (tui) => {
			const empty = { render: () => [], invalidate: () => {} };
			const chat = findTranscript(tui);
			if (!chat) {
				ctx.ui.notify("Transcript Toggle could not find Pi's transcript.", "warning");
				return empty;
			}
			if (event.reason !== "reload") delete chat[hideThinking];
			let currentMode = initialMode;
			const wrappedRegions = new WeakSet<object>();
			const mounted = new WeakMap<Component, { syncVisibility(): void; restore(): void }>();

			const mount = (message: Component) => {
				if (mounted.has(message)) return;
				const assistant = message as Partial<Assistant>;
				const content = assistant.contentContainer;
				const setHideThinkingBlock = assistant.setHideThinkingBlock;
				if (!isContainer(content) || typeof setHideThinkingBlock !== "function") return;

				let nativeHidden = assistant.hideThinkingBlock ?? false;
				const setNative = (hidden: boolean) => setHideThinkingBlock.call(assistant, hidden);
				const applyCurrent = () => {
					if (currentMode === "expanded") setNative(false);
					else if (currentMode === "collapsed") setNative(true);
					else if (currentMode === "click") setNative(nativeHidden);
					else setNative(chat[hideThinking] ?? nativeHidden);
				};
				const gateClick = (block: Component) => {
					// Pi wraps only thinking runs in a MouseRegion with this shape.
					const region = block as Clickable;
					if (typeof region.onMouse === "function" && region.child && !wrappedRegions.has(region)) {
						const original = region.onMouse;
						region.onMouse = (click) => (currentMode === "click" ? original(click) : undefined);
						wrappedRegions.add(region);
					}
					return block;
				};

				const addBlock = content.addChild;
				const addGated = (block: Component) => addBlock.call(content, gateClick(block));
				content.addChild = addGated;
				for (const block of content.children) gateClick(block);

				const setNativeVisibility = (hidden: boolean) => {
					nativeHidden = hidden;
					if (currentMode === "sync") {
						delete chat[hideThinking];
						setNative(hidden);
					} else {
						applyCurrent();
					}
				};
				assistant.setHideThinkingBlock = setNativeVisibility;
				applyCurrent();
				mounted.set(message, {
					syncVisibility: applyCurrent,
					restore() {
						if (content.addChild === addGated) content.addChild = addBlock;
						if (assistant.setHideThinkingBlock === setNativeVisibility) assistant.setHideThinkingBlock = setHideThinkingBlock;
						message.invalidate();
					},
				});
			};

			const addChild = chat.addChild;
			const addMessage = (message: Component) => {
				mount(message);
				addChild.call(chat, message);
			};
			chat.addChild = addMessage;
			for (const message of chat.children) mount(message);

			const setMode = (mode: Mode) => {
				currentMode = mode;
				if (mode === "sync") chat[hideThinking] = !ctx.ui.getToolsExpanded();
				for (const message of chat.children) mounted.get(message)?.syncVisibility();
				tui.requestRender();
			};
			applyMode = setMode;

			const unsubscribe = ctx.ui.onTerminalInput((data) => {
				if (isKeyRelease(data) || !getKeybindings().matches(data, "app.tools.expand")) return;
				const before = ctx.ui.getToolsExpanded();
				// Let Pi handle the key first so a dialog can still use it for its own action.
				queueMicrotask(() => {
					if (chat.addChild !== addMessage || currentMode !== "sync") return;
					const expanded = ctx.ui.getToolsExpanded();
					if (before === expanded) return;
					chat[hideThinking] = !expanded;
					for (const message of chat.children) mounted.get(message)?.syncVisibility();
					tui.requestRender();
				});
			});
			detach = (keepVisibility) => {
				unsubscribe();
				applyMode = undefined;
				if (chat.addChild === addMessage) chat.addChild = addChild;
				for (const message of chat.children) mounted.get(message)?.restore();
				if (!keepVisibility) delete chat[hideThinking];
				detach = undefined;
			};
			tui.requestRender();
			return empty;
		}, { placement: "belowEditor" });
	});

	pi.on("session_shutdown", (event) => detach?.(event.reason === "reload"));
}
