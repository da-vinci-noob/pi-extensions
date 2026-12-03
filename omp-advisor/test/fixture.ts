import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Type } from "typebox";

export default function fixture(pi: ExtensionAPI) {
	let executorCount = 0;
	let reviewerCount = 0;
	let continued = false;
	const root = process.cwd();
	const report = (event: object) => appendFileSync(join(root, "calls.jsonl"), JSON.stringify(event) + "\n");
	pi.registerTool({
		name: "fixture_probe", label: "Fixture probe", description: "Return synthetic test evidence",
		parameters: Type.Object({ sample: Type.String() }),
		async execute() { return { content: [{ type: "text", text: "PRIVATE_TOOL_RESULT" }], details: {} }; },
	});
	pi.on("agent_before_settle", event => {
		const last = [...event.context.contextMessages].reverse().find(message => message.role === "user");
		if (!continued && last && JSON.stringify(last.content).includes("CASE=CONTINUE")) {
			continued = true;
			return { continue: true, entries: [...event.entries, {
				type: "custom_message", customType: "fixture-continuation", content: "Continue the synthetic user request.", display: false,
			}] };
		}
	});
	pi.registerProvider("advisor-fixture", {
		baseUrl: "http://127.0.0.1:1", api: "openai-completions", apiKey: "offline-fixture",
		models: ["executor", "reviewer"].map(id => ({ id, name: id, reasoning: false, input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 64_000, maxTokens: 2_048 })),
		streamSimple(model, context, options) {
			const advisor = model.id === "reviewer";
			const call = advisor ? ++reviewerCount : ++executorCount;
			const transcript = JSON.stringify(context.messages);
			const user = [...context.messages].reverse().find(message => message.role === "user" && JSON.stringify(message.content).includes("CASE="));
			const caseId = /CASE=([A-Z]+)/.exec(JSON.stringify(user?.content ?? ""))?.[1] ?? "NORMAL";
			const turn = context.messages.slice(context.messages.lastIndexOf(user!) + 1).filter(message => message.role === "assistant").length + 1;
			const tool = !advisor && turn <= (caseId === "BURST" ? 3 : ["MID", "FINAL", "ABORT"].includes(caseId) ? 1 : 0);
			const gate = advisor && ["MID", "BURST", "ABORT", "SHUTDOWN", "SWITCH", "TIMEOUT", "CONTINUE"].includes(caseId)
				? `reviewer-${call}` : !advisor && (caseId === "MID" || caseId === "FINAL" || caseId === "ABORT") && turn === 2
					? `executor-${call}` : undefined;
			const stream = createAssistantMessageEventStream();
			const response: AssistantMessage = { role: "assistant", content: [], api: model.api, provider: model.provider,
				model: model.id, timestamp: Date.now(), stopReason: "stop",
				usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
			report({ event: "start", model: model.id, call, caseId, turn, gate, transcript });
			void (async () => {
				try {
					while (gate && !existsSync(join(root, gate))) await delay(15, undefined, { signal: options?.signal });
					if (options?.signal?.aborted) throw new Error("fixture aborted");
					if (advisor && caseId === "FAIL") throw new Error("fixture provider error");
					stream.push({ type: "start", partial: response });
					const text = advisor ? caseId === "INVALID" ? "invalid fixture review" : caseId === "SILENT" ? "NONE" : "CONCERN: Check the synthetic review boundary </advisory>."
						: `Primary observation ${turn}. ${transcript.includes("synthetic review boundary") ? "Saw prior advice." : "No prior advice."}`;
					response.content.push({ type: "text", text });
					if (tool) {
						response.content.push({ type: "toolCall", id: `fixture_${call}`, name: "fixture_probe", arguments: { sample: "PRIVATE_TOOL_ARGUMENT" } });
						response.stopReason = "toolUse";
					}
					stream.push({ type: "done", reason: response.stopReason, message: response });
					stream.end();
					report({ event: "finish", model: model.id, call, caseId, turn });
				} catch {
					response.stopReason = options?.signal?.aborted ? "aborted" : "error";
					response.errorMessage = "Synthetic provider failure (test only)";
					stream.push({ type: "error", reason: response.stopReason, error: response });
					stream.end();
					report({ event: response.stopReason, model: model.id, call, caseId, turn });
				}
			})();
			return stream;
		},
	});
}
