/** Synthetic provider + fixture repository for the Advisor parity tests. */
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { formatBatch } from "../src/guard.ts";
import { renderAdvisorNote } from "../src/render-note.ts";

export default function fixture(pi: ExtensionAPI) {
	pi.registerCommand("check-advisor-card", {
		async handler(_args, ctx) {
			const content = formatBatch([
				{ advisor: 'Review "A"', severity: "concern", note: "### Check signing\nSigning cannot find its key.\n\nCheck `a < b` & &lt;.\x1b[31m" },
				{ severity: "nit", note: "An older note with no heading. Keep the rest visible." },
			]);
			const passthrough = (_color: string, text: string) => text;
			const theme = { bg: passthrough, fg: passthrough, bold: (text: string) => text } as Parameters<typeof renderAdvisorNote>[2];
			const card = renderAdvisorNote(content, 1, theme);
			const rendered = card?.render(64).join("\n") ?? "";
			assert.ok(!rendered.includes("\x1b[31m"));
			const text = stripTerminalSequences(rendered).split("\n").map(line => line.trim()).join("\n");
			assert.match(text, /Severity: CONCERN\nCheck signing\nAdvisor: Review "A"\n\nSummary\nSigning cannot find its key\.\n\nDetails\nCheck `a < b` & &lt;\./);
			assert.match(text, /Severity: NIT\nAdvisor finding\n\nSummary\nAn older note with no heading\.\n\nDetails\nKeep the rest visible\./);
			ctx.ui.notify("Advisor card passed", "info");
		},
	});
	let executorCalls = 0;
	let reviewerCalls = 0;
	const root = process.cwd();
	const log = (row: object) => appendFileSync(join(root, "calls.jsonl"), `${JSON.stringify(row)}\n`);
	const seenToolCalls = (context: any) => {
		let count = 0;
		for (const message of context.messages ?? []) {
			if (!Array.isArray(message.content)) continue;
			for (const block of message.content) if (block?.type === "toolCall") count++;
		}
		return count;
	};
	pi.registerTool({
		name: "fixture_marker", label: "Fixture marker", description: "Synthetic evidence",
		parameters: Type.Object({ tag: Type.String() }),
		async execute() { return { content: [{ type: "text", text: "FIXTURE_TOOL_OK" }], details: {} }; },
	});
	pi.registerProvider("advisor-fixture", {
		baseUrl: "http://127.0.0.1:1", api: "openai-completions", apiKey: "offline-fixture",
		models: ["executor", "reviewer", "reviewer2"].map(id => ({ id, name: id, reasoning: false, input: ["text"],
			cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 0.5 }, contextWindow: 64_000, maxTokens: 2_048 })),
		streamSimple(model, context, options) {
			const advisor = model.id.startsWith("reviewer");
			const call = advisor ? ++reviewerCalls : ++executorCalls;
			const transcript = JSON.stringify(context.messages);
			const step = seenToolCalls(context);
			const scenario = /SCENARIO=([A-Z]+)/.exec(transcript)?.[1] ?? "CONCERN";
			// Pi 1.8 carries the system prompt as structured sections on the system message.
			const systemText = (context.messages ?? [])
				.filter((message: any) => message.role === "system")
				.map((message: any) => JSON.stringify(message))
				.join("\n");
			log({ model: model.id, call, step, scenario, system: systemText.slice(0, 6000) });
			const stream = createAssistantMessageEventStream();
			const response: AssistantMessage = {
				role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
				timestamp: Date.now(), stopReason: "stop",
				usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			};
			queueMicrotask(async () => {
				const late = advisor && scenario === "LATE" && step === 2;
				try {
					if (late) {
						const release = join(root, "release-review");
						for (let attempt = 0; attempt < 500 && !existsSync(release); attempt++) await delay(20);
						assert.ok(existsSync(release), "review was not released");
					}
					if (advisor) {
						if (scenario === "FAIL" || (scenario === "FAILPRIMARY" && model.id === "reviewer")) throw new Error("fixture provider failed");
						// Step 0: inspect the workspace with a granted tool. Step 1: advise.
						if (step === 0) {
							response.content.push({ type: "toolCall", id: `read_${call}`, name: "read", arguments: { path: "note.txt" } });
						} else if (step === 1) {
							const severity = scenario === "NIT" ? "nit" : "concern";
							response.content.push({ type: "toolCall", id: `advise_${call}`, name: "advise", arguments: { note: `Guard the queue in ${scenario}.`, severity } });
						} else if (step === 2 && scenario === "DUPLICATE") {
							response.content.push({ type: "toolCall", id: `advise_dup_${call}`, name: "advise", arguments: { note: "Guard the queue in DUPLICATE.", severity: "concern" } });
						} else {
							response.content.push({ type: "text", text: "review complete" });
						}
					} else {
						response.content.push({ type: "text", text: `executor reply ${call}` });
					}
					if (response.content.some(block => block.type === "toolCall")) response.stopReason = "toolUse";
					stream.push({ type: "start", partial: response });
					stream.push({ type: "done", reason: response.stopReason, message: response });
					stream.end();
				} catch {
					response.stopReason = "error";
					response.errorMessage = "synthetic failure";
					stream.push({ type: "error", reason: "error", error: response });
					stream.end();
				} finally {
					if (late) writeFileSync(join(root, "review-finished"), "");
				}
			});
			return stream;
		},
	});
}
