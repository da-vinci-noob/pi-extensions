import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	pi.registerProvider("offline-thinking", {
		baseUrl: "http://127.0.0.1:1", apiKey: "offline-fixture", api: "openai-completions",
		models: [{ id: "fixture", name: "fixture", reasoning: true, input: ["text"], cost, contextWindow: 64000, maxTokens: 2048 }],
		streamSimple(model, context) {
			const stream = createAssistantMessageEventStream();
			const result = context.messages.some((message) => message.role === "toolResult");
			const reply: AssistantMessage = {
				role: "assistant", api: model.api, model: model.id, provider: model.provider, timestamp: Date.now(),
				usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
				stopReason: result ? "stop" : "toolUse",
				content: result ? [{ type: "text", text: "FIXTURE_ANSWER" }] : [
					{ type: "thinking", thinking: "FIXTURE_THOUGHT" },
					{ type: "toolCall", id: "fixture-tool", name: "bash", arguments: { command: "printf 'FIXTURE_TOOL_%02d\\n' $(seq 1 12)" } },
				],
			};
			stream.push({ type: "start", partial: reply });
			stream.push({ type: "done", reason: result ? "stop" : "toolUse", message: reply });
			stream.end();
			return stream;
		},
	});
}
