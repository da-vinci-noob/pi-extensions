import assert from "node:assert/strict";
import test from "node:test";
import type { SessionEntry, SessionMessageEntry, SessionTreeNode } from "@earendil-works/pi-coding-agent";
import { buildTurns, Transcript } from "./transcript.ts";

const timestamp = new Date(0).toISOString();
const message = (id: string, parentId: string | null, value: SessionMessageEntry["message"]): SessionMessageEntry =>
	({ type: "message", id, parentId, timestamp, message: value });
const user = (id: string, parentId: string | null, content: string) => message(id, parentId, { role: "user", content, timestamp: 0 });
const assistant = (id: string, parentId: string, ...calls: string[]) => message(id, parentId, {
	role: "assistant", timestamp: 0, provider: "anthropic", api: "anthropic-messages", model: "offline-fixture",
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	stopReason: calls.length ? "toolUse" : "stop",
	content: calls.length ? calls.map(id => ({ type: "toolCall", id, name: "fixture", arguments: {} })) : [{ type: "text", text: "reply" }],
});
const result = (id: string, parentId: string, toolCallId: string) => message(id, parentId, {
	role: "toolResult", toolCallId, toolName: "fixture", isError: false, timestamp: 0, content: [{ type: "text", text: "needle output" }],
});
const p1 = user("p1", null, "old prompt");
const a1 = assistant("a1", p1.id, "a", "b");
const r1 = result("r1", a1.id, "b");
const meta: SessionEntry = { type: "label", id: "meta", parentId: r1.id, timestamp, targetId: a1.id, label: "tool run" };
const r2 = result("r2", meta.id, "a");
const p2 = user("p2", r2.id, "current prompt");
const a2 = assistant("a2", p2.id);

test("targets stop before prompts, at replies, and at the final result of a complete batch", () => {
	const turns = buildTurns([p1, a1, r1, meta, r2, p2, a2]);
	assert.deepEqual(turns.map(turn => turn.selection), [
		{ entryId: "p1", position: "before" }, { entryId: "r2", position: "at" },
		{ entryId: "p2", position: "before" }, { entryId: "a2", position: "at" },
	]);
	assert.equal(turns[1]?.results.length, 2);
});

test("does not offer incomplete batches or attach unrelated results to prompts or replies", () => {
	const wrong = result("wrong", r1.id, "unrelated");
	const interrupted = buildTurns([p1, a1, r1, wrong, result("later", wrong.id, "a")]);
	assert.equal(interrupted[1]?.selection, undefined);
	assert.equal(interrupted[1]?.results.length, 1);
	assert.deepEqual(buildTurns([p1, result("orphan", p1.id, "unrelated")])[0]?.selection, { entryId: "p1", position: "before" });
});

test("opens on the newest turn, jumps between prompts, reveals history, and filters older tool output", () => {
	const transcript = new Transcript([p1, a1, r1, meta, r2, p2, a2], () => [], 2);
	const selected = () => transcript.turns[transcript.index]?.selection?.entryId;
	assert.equal(selected(), "a2");
	assert.equal(transcript.first, 2);
	transcript.move(-1, true);
	assert.equal(selected(), "p2");
	transcript.move(-1);
	assert.equal(transcript.first, 0);
	assert.equal(selected(), "r2");
	transcript.move(1);
	transcript.filter("NEEDLE output");
	assert.equal(selected(), "r2");
	transcript.filter("absent word");
	assert.equal(selected(), undefined);
	transcript.filter();
	assert.equal(selected(), "r2");
});

test("visits a sibling through branch metadata and returns to the current branch above the fork", () => {
	const siblingMeta: SessionEntry = { type: "branch_summary", id: "summary", parentId: r2.id, timestamp, fromId: a2.id, summary: "fork" };
	const sibling = user("alt", siblingMeta.id, "alternate prompt");
	const altReply = assistant("alt-reply", sibling.id);
	const node = (entry: SessionEntry, ...children: SessionTreeNode[]): SessionTreeNode => ({ entry, children });
	const tree = [node(p1, node(a1, node(r1, node(meta, node(r2, node(p2, node(a2)), node(siblingMeta, node(sibling, node(altReply))))))))];
	const transcript = new Transcript([p1, a1, r1, meta, r2, p2, a2], () => tree);
	const selected = () => transcript.turns[transcript.index]?.selection?.entryId;
	transcript.move(-1, true);
	transcript.move(1, true);
	assert.equal(selected(), "alt");
	transcript.move(1);
	assert.equal(selected(), "alt-reply");
	transcript.move(-1);
	transcript.move(-1);
	assert.equal(selected(), "r2");
});
