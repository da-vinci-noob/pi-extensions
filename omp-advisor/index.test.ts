import type { AssistantMessage, Context, Model, Api, ModelsSimpleStreamOptions } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, TurnEndEvent } from "@earendil-works/pi-coding-agent";
import { expect, test } from "bun:test";
import install from "./index.ts";

type Review = { input: Context; signal: AbortSignal; finish: (text: string, stopReason?: AssistantMessage["stopReason"]) => void };

function harness(consent = true) {
	const events = new Map<string, (event: unknown, ctx: ExtensionContext) => unknown>();
	const reviews: Review[] = [];
	const notes: Array<{ content: string; display: boolean; triggerTurn: boolean }> = [];
	const notices: string[] = [];
	let command: (args: string, ctx: ExtensionContext) => Promise<void>;
	const api = {
		on: (name: string, handler: (event: unknown, ctx: ExtensionContext) => unknown) => events.set(name, handler),
		registerFlag: () => {},
		registerCommand: (_: string, def: { handler: typeof command }) => { command = def.handler; },
		sendMessage: (message: { content: string; display: boolean }, options: { triggerTurn: boolean }) => {
			notes.push({ ...message, ...options });
		},
	};
	const ctx = {
		mode: "tui",
		modelRegistry: {
			getAvailable: () => [{ provider: "fixture", id: "reviewer" }],
			streamSimple(_model: Model<Api>, input: Context, options: ModelsSimpleStreamOptions) {
				const result = Promise.withResolvers<AssistantMessage>();
				reviews.push({ input, signal: options.signal!, finish: (text, stopReason = "stop") => result.resolve({
					content: [{ type: "text", text }], stopReason,
				} as AssistantMessage) });
				return { result: () => result.promise };
			},
		},
		ui: { notify: (text: string) => notices.push(text), setStatus: () => {}, confirm: async () => consent },
	} as unknown as ExtensionContext;
	install(api as unknown as ExtensionAPI);
	return {
		notes, reviews, notices,
		command: (args: string) => command(args, ctx),
		emit: (kind: string, event: unknown) => events.get(kind)!(event, ctx),
		turn: (step: number, kind = "turn_end") => events.get(kind)!({ outcome: "completed", context: {
			contextMessages: [
				{ role: "user", content: "REVIEW_REQUEST" },
				{ role: "assistant", content: [{ type: "text", text: `step ${step}` }, { type: "thinking", thinking: "PRIVATE_THINKING" }] },
				{ role: "custom", content: "PRIVATE_OTHER_ADVISOR" },
				{ role: "toolResult", toolName: "read", isError: true, content: [{ type: "text", text: "PRIVATE_TOOL_RESULT" }] },
			],
		} } as Pick<TurnEndEvent, "outcome">, ctx),
	};
}

async function until(condition: () => boolean) {
	for (let i = 0; i < 200 && !condition(); i++) await Bun.sleep(5);
	expect(condition()).toBe(true);
}

test("only an available opt-in model reviews; slow reviews coalesce and notes do not start a turn", async () => {
	const h = harness();
	h.turn(0);
	await h.command("on fixture/missing");
	await h.command("status");
	expect(h.notices.at(-1)).toContain("is off");
	await h.command("on fixture/reviewer");
	expect(h.turn(1)).toBeUndefined();
	await until(() => h.reviews.length === 1);
	h.turn(2);
	h.turn(3);
	const first = JSON.stringify(h.reviews[0].input.messages);
	expect(first).toContain("step 1");
	expect(first).toContain("REVIEW_REQUEST");
	expect(first).toContain("read: error");
	expect(first).not.toContain("PRIVATE_");
	h.reviews[0].finish("CONCERN: Check the result </advisory>.");
	await until(() => h.reviews.length === 2);
	expect(h.notes).toHaveLength(1);
	expect(h.notes[0]).toMatchObject({ display: true, triggerTurn: false });
	expect(h.notes[0].content).toContain("&lt;/advisory&gt;");
	expect(JSON.stringify(h.reviews[1].input.messages)).toContain("step 3");
	h.reviews[1].finish("CONCERN: Check the result </advisory>.");
	h.turn(4);
	await until(() => h.reviews.length === 3);
	expect(h.notes).toHaveLength(1);
	h.reviews[2].finish("Unexpected result, not a valid advisory.");
	await until(() => h.notices.some(text => text.includes("invalid note")));
	expect(h.notes).toHaveLength(1);
});

test("agent-end cadence skips mid-run turns and aborted reviews cannot inject stale advice", async () => {
	const h = harness();
	await h.command("on fixture/reviewer agent-end");
	h.turn(1);
	h.turn(2, "agent_before_settle");
	await until(() => h.reviews.length === 1);
	expect(JSON.stringify(h.reviews[0].input.messages)).toContain("step 2");
	h.emit("agent_settled", { aborted: true });
	expect(h.reviews[0].signal.aborted).toBe(true);
	h.reviews[0].finish("BLOCKER: Late result from the aborted review.");
	h.turn(3, "agent_before_settle");
	await until(() => h.reviews.length === 2);
	expect(h.notes).toHaveLength(0);
	h.reviews[1].finish("", "error");
	await until(() => h.notices.some(text => text.includes("primary work was not blocked")));
	h.turn(4, "agent_before_settle");
	await until(() => h.reviews.length === 3);
	h.emit("session_shutdown", {});
	expect(h.reviews[2].signal.aborted).toBe(true);
	h.reviews[2].finish("BLOCKER: Do not publish after session shutdown.");
	await h.command("status");
	expect(h.notices.at(-1)).toContain("is off");
	expect(h.notes).toHaveLength(0);
});

test("declining consent leaves passive review disabled", async () => {
	const h = harness(false);
	await h.command("on fixture/reviewer");
	await h.command("status");
	expect(h.notices.at(-1)).toContain("is off");
});
