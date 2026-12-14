import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Component, getKeybindings, isKeyRelease } from "@earendil-works/pi-tui";

const hideThinking = Symbol.for("@da-vinci-noob/pi-transcript-toggle/hideThinking");

type Container = Component & { children: Component[]; addChild(child: Component): void };
type Transcript = Container & { [hideThinking]?: boolean };
type Assistant = Component & { contentContainer: Container; setHideThinkingBlock(hidden: boolean): void };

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

function unwrapThinkingClick(block: Component): Component {
	// AssistantMessageComponent wraps only its thinking runs in a MouseRegion.
	const region = block as Component & { child?: Component; onMouse?: unknown };
	return typeof region.onMouse === "function" && region.child ? region.child : block;
}

export default function transcriptToggle(pi: ExtensionAPI) {
	let detach: ((keepVisibility: boolean) => void) | undefined;

	pi.on("session_start", (event, ctx) => {
		if (ctx.mode !== "tui") return;
		detach?.(event.reason === "reload");

		ctx.ui.setWidget("transcript-toggle", (tui) => {
			const empty = { render: () => [], invalidate: () => {} };
			const chat = findTranscript(tui);
			if (!chat) {
				ctx.ui.notify("Transcript Toggle could not find Pi's transcript.", "warning");
				return empty;
			}
			if (event.reason !== "reload") delete chat[hideThinking];

			const mounted = new WeakMap<Component, { setHidden(hidden: boolean): void; restore(): void }>();
			const mount = (message: Component) => {
				if (mounted.has(message)) return;
				const assistant = message as Partial<Assistant>;
				const content = assistant.contentContainer;
				const setHideThinkingBlock = assistant.setHideThinkingBlock;
				if (!isContainer(content) || typeof setHideThinkingBlock !== "function") return;

				const addBlock = content.addChild;
				const addWithoutClick = (block: Component) => addBlock.call(content, unwrapThinkingClick(block));
				const setHidden = (hidden: boolean) => setHideThinkingBlock.call(assistant, hidden);
				const setNativeVisibility = (hidden: boolean) => {
					delete chat[hideThinking];
					setHidden(hidden);
				};
				content.addChild = addWithoutClick;
				assistant.setHideThinkingBlock = setNativeVisibility;
				content.children = content.children.map(unwrapThinkingClick);
				const hidden = chat[hideThinking];
				if (hidden !== undefined) setHidden(hidden);
				mounted.set(message, {
					setHidden,
					restore() {
						if (content.addChild === addWithoutClick) content.addChild = addBlock;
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

			const unsubscribe = ctx.ui.onTerminalInput((data) => {
				if (isKeyRelease(data) || !getKeybindings().matches(data, "app.tools.expand")) return;
				const before = ctx.ui.getToolsExpanded();
				// Let Pi handle the key first so a dialog can still use it for its own action.
				queueMicrotask(() => {
					if (chat.addChild !== addMessage) return;
					const expanded = ctx.ui.getToolsExpanded();
					if (before === expanded) return;
					chat[hideThinking] = !expanded;
					for (const message of chat.children) mounted.get(message)?.setHidden(!expanded);
					tui.requestRender();
				});
			});
			detach = (keepVisibility) => {
				unsubscribe();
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
