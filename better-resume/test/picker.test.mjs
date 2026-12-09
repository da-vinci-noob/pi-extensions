import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";

assert(process.argv[2], "Pass the path to the installed @earendil-works/pi-coding-agent package");
const parentURL = pathToFileURL(resolve(process.argv[2], "package.json")).href;
const hooks = registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === "@earendil-works/pi-coding-agent" || specifier === "@earendil-works/pi-tui") {
			return nextResolve(specifier, { ...context, parentURL });
		}
		return nextResolve(specifier, context);
	},
});
const root = mkdtempSync(join(tmpdir(), "better-resume-"));
process.env.HOME = root;
process.env.PI_CODING_AGENT_DIR = join(root, "agent");
process.env.PI_OFFLINE = "1";
try {
	const { SessionManager, VERSION, getAgentDir } = await import("@earendil-works/pi-coding-agent");
	const { matchesKey, stripTerminalSequences, visibleWidth } = await import("@earendil-works/pi-tui");
	const { openResume } = await import("../picker.ts");
	assert.equal(VERSION, "1.8.0");
	const cwd = join(root, "local");
	const other = join(root, "other");
	mkdirSync(cwd);
	mkdirSync(other);
	const gone = join(root, "gone's project");
	function session(cwd, id, name, prompt, when, sessionDir) {
		const sm = SessionManager.create(cwd, sessionDir, { id });
		sm.appendSessionInfo(name);
		sm.appendMessage({ role: "user", content: prompt, timestamp: Date.parse(when) });
		return sm;
	}
	const current = session(cwd, "local-a", "Alpha bucket", "Opening text", "2025-02-05T12:00:00Z");
	const exact = session(cwd, "local-b", "Alphabet", "Start work", "2025-02-04T12:00:00Z");
	const outside = session(other, "local-a-remote", "Remote project", "Remote text", "2025-02-06T12:00:00Z");
	const missing = session(gone, "gone-1", "Missing project", "Old text", "2025-02-05T12:00:00Z");
	const large = session(cwd, "large-1", "Long transcript", "Original prompt", "2025-02-02T12:00:00Z");
	large.appendMessage({ role: "user", content: "old text ".repeat(20_000), timestamp: Date.parse("2025-02-02T12:00:01Z") });
	large.appendMessage({ role: "user", content: "Recent text: alphabet and zebrafish \x1b[2J ♥", timestamp: Date.parse("2025-02-02T12:00:02Z") });
	large.appendMessage({
		role: "toolResult", toolCallId: "large-result", toolName: "fixture", isError: false,
		content: [{ type: "text", text: "Tool output ".repeat(35_000) }],
		timestamp: Date.parse("2025-02-02T12:00:02.500Z"),
	});
	for (let i = 0; i < 6; i++) {
		large.appendMessage({
			role: "assistant", content: [{ type: "text", text: i === 5 ? "Latest assistant reply" : `Assistant update ${i}` }],
			provider: "fixture", model: "fixture", api: "openai-completions", stopReason: "stop",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			timestamp: Date.parse("2025-02-02T12:00:03Z") + i * 1000,
		});
	}
	const size = readFileSync(large.getSessionFile()).length;
	assert(size > 128 * 1024);
	const pins = join(getAgentDir(), "better-resume-pins.json");
	const reports = [];
	const switches = [];
	const confirms = [];
	let approved = true;
	let allLoads = 0;
	const listAll = SessionManager.listAll;
	SessionManager.listAll = function (...args) { allLoads++; return listAll.apply(this, args); };

	let show;
	const terminal = { rows: 25 };
	const theme = { fg: (_color, text) => text, bold: (text) => text };
	const keyMap = { "tui.input.tab": "tab", "tui.select.up": "up", "tui.select.down": "down",
		"tui.select.confirm": "enter", "tui.select.cancel": "escape", "tui.select.pageUp": "pageUp", "tui.select.pageDown": "pageDown" };
	const keys = { matches: (data, name) => matchesKey(data, keyMap[name]) };
	const ctx = {
		mode: "tui", cwd, sessionManager: current,
		ui: {
			notify: (text, level) => { assert.notEqual(level, "error", text); reports.push(text); },
			confirm: async (...args) => { confirms.push(args); return approved; },
			custom: (factory, options) => new Promise((done, reject) => {
				assert.equal(options.blocked.kind, "question");
				const component = factory({ terminal, requestRender() {} }, theme, keys, (value) => {
					component.dispose();
					done(value);
				});
				Promise.resolve().then(() => show(component)).catch((error) => { component.dispose(); reject(error); });
			}),
		},
		switchSession: async (...args) => { switches.push(args); return { cancelled: false }; },
	};
	async function eventually(check) {
		for (let i = 0; i < 100; i++) {
			if (check()) return;
			await wait(10);
		}
		assert.fail("Timed out waiting for picker update");
	}
	function render(component, width) {
		const lines = component.render(width);
		for (const line of lines) assert(visibleWidth(line) <= width);
		return stripTerminalSequences(lines.join("\n"));
	}

	show = async (view) => {
		const wide = render(view, 114);
		assert.match(wide, /This project/);
		assert.match(wide, /│ Session preview/);
		assert.match(wide, /> \[current\] Alpha bucket/);
		assert.doesNotMatch(wide, /Remote project/);
		assert.equal(allLoads, 0);
		await eventually(() => render(view, 48).includes("Last prompt: Opening text"));
		assert.doesNotMatch(render(view, 48), /│|Last message:/);
		view.handleInput("\x10");
		assert.deepEqual(JSON.parse(readFileSync(pins, "utf8")), [current.getSessionFile()]);
		assert.match(render(view, 114), /Pinned/);
		view.handleInput("\t");
		await eventually(() => render(view, 114).includes("Remote project"));
		view.handleInput("\t");
		assert.doesNotMatch(render(view, 114), /Remote project/);
		view.handleInput("\t");
		assert.match(render(view, 114), /Remote project/);
		assert.equal(allLoads, 1);
		view.handleInput("\x1b");
	};
	await openResume("", ctx);

	show = (view) => {
		const lines = render(view, 114);
		assert.match(lines, /> Alphabet/);
		assert.match(lines, /Transcript[\s\S]*Long transcript/);
		assert.match(lines, /Fuzzy[\s\S]*Alpha bucket/);
		assert(lines.indexOf("Alphabet") < lines.indexOf("Long transcript"));
		assert(lines.indexOf("Long transcript") < lines.indexOf("Alpha bucket"));
		view.handleInput("\r");
	};
	await openResume("alphabet", ctx);
	assert.deepEqual(switches.pop(), [exact.getSessionFile()]);

	show = async (view) => {
		await eventually(() => render(view, 114).includes("Last message: Assistant: Latest assistant reply"));
		const screen = render(view, 114);
		assert.match(screen, /Last prompt: Recent text: alphabet and zebrafish ♥/);
		assert.match(screen, /Opening: Original prompt/);
		assert.match(screen, /Earlier conversation[\s\S]*Assistant: Assistant update 4/);
		assert.doesNotMatch(screen, /old text|Assistant update 0|Tool output/);
		terminal.rows = 14;
		const narrow = render(view, 48);
		assert.match(narrow, /Last prompt: Recent text/);
		assert.match(narrow, /Last message: Assistant: Latest assistant reply/);
		terminal.rows = 25;
		view.handleInput("\x1b");
	};
	const before = readFileSync(large.getSessionFile());
	await openResume("ZEBRAFISH", ctx); // literal text in a later message, not the title or opening
	assert.deepEqual(readFileSync(large.getSessionFile()), before);
	show = (view) => {
		assert.match(render(view, 114), /No matching sessions/);
		view.handleInput("\x1b");
	};
	await openResume("zbrfsh", ctx); // a fuzzy transcript match must not appear

	show = (view) => {
		assert.match(render(view, 114), /ID collision/);
		assert.doesNotMatch(render(view, 114), /Remote project/);
		view.handleInput("\x1b[B");
		view.handleInput("\r");
	};
	await openResume("--id local-", ctx);
	assert.deepEqual(switches.pop(), [exact.getSessionFile()]);
	await openResume("--id local-a", ctx);
	assert.equal(allLoads, 1);
	assert.equal(switches.length, 0); // already current, even with an overlapping ID elsewhere
	approved = false;
	await openResume("--id local-a-r", ctx);
	assert.equal(confirms.length, 1);
	assert.equal(switches.length, 0);
	approved = true;
	await openResume("--id local-a-r", ctx);
	assert.deepEqual(switches.pop(), [outside.getSessionFile()]);
	await openResume("--id gone", ctx);
	assert.match(reports.at(-1), /native recovery options/);
	assert.equal(switches.length, 0);
	assert.equal(confirms.length, 2);
	assert.match(readFileSync(missing.getSessionFile(), "utf8"), /Missing project/);

	const realCwd = realpathSync(cwd);
	const alias = realCwd !== cwd ? realCwd : join(root, "cwd-alias");
	if (realCwd === cwd) symlinkSync(cwd, alias, "dir");
	const aliased = session(alias, "aliased-1", "Another path to this project", "Alias fixture", "2025-02-05T12:00:00Z");
	await openResume("--id aliased", ctx);
	assert.deepEqual(switches.pop(), [aliased.getSessionFile()]);
	assert.equal(confirms.length, 2); // /var vs /private/var on macOS, symlink elsewhere
	show = (view) => {
		assert.match(render(view, 114), /\[current\] Alpha bucket/);
		view.handleInput("\x1b");
	};
	const currentFile = current.getSessionFile();
	const aliasSessionDir = join(root, "session-dir-alias");
	symlinkSync(current.getSessionDir(), aliasSessionDir, "dir");
	await openResume("", { ...ctx, sessionManager: {
		getSessionFile: () => join(aliasSessionDir, basename(currentFile)),
		getSessionDir: () => current.getSessionDir(),
	} });
	await openResume("--id", ctx);
	assert.match(reports.at(-1), /Usage/);

	writeFileSync(pins, "invalid pin data");
	show = (view) => {
		assert.match(render(view, 114), /Cannot read pins/);
		view.handleInput("\x10");
		assert.match(render(view, 114), /Cannot save pins/);
		view.handleInput("\x1b");
	};
	await openResume("", ctx);
	assert.equal(readFileSync(pins, "utf8"), "invalid pin data");

	const customDir = join(root, "shared-sessions");
	const localCustom = session(cwd, "custom-a", "Custom local", "First", "2025-02-05T12:00:00Z", customDir);
	session(other, "custom-b", "Custom remote", "Second", "2025-02-05T12:00:00Z", customDir);
	show = async (view) => {
		assert.match(render(view, 114), /\[current\] Custom local/);
		assert.doesNotMatch(render(view, 114), /Custom remote|Alpha bucket/);
		view.handleInput("\t");
		await eventually(() => render(view, 114).includes("Custom remote"));
		assert.doesNotMatch(render(view, 114), /Alpha bucket/);
		view.handleInput("\x1b");
	};
	await openResume("", { ...ctx, sessionManager: localCustom });

	const child = session(cwd, "custom-child", "Explore fixture", "Child search text", "2025-02-05T12:00:02Z", customDir);
	const orphan = session(cwd, "custom-orphan", "Visible standalone fork", "Orphan fixture", "2025-02-05T11:59:00Z", customDir);
	for (const [item, parentSession] of [[child, localCustom.getSessionFile()], [orphan, join(root, "missing-parent.jsonl")]]) {
		const path = item.getSessionFile();
		const [header, ...entries] = readFileSync(path, "utf8").split("\n");
		writeFileSync(path, [JSON.stringify({ ...JSON.parse(header), parentSession }), ...entries].join("\n"));
	}
	const customCtx = { ...ctx, sessionManager: localCustom };
	show = (view) => {
		let screen = render(view, 114);
		assert.match(screen, /> ▸ 1 · \[current\] Custom local/);
		assert.match(screen, /Visible standalone fork/);
		assert.doesNotMatch(screen, /Explore fixture/);
		view.handleInput("\x0f");
		screen = render(view, 114);
		assert.match(screen, /▾ 1 · .*Custom local[\s\S]*↳ Explore fixture/);
		view.handleInput("\x0f");
		assert.doesNotMatch(render(view, 114), /Explore fixture/);
		view.handleInput("\x1b");
	};
	await openResume("", customCtx);
	show = (view) => {
		assert.match(render(view, 114), /> Explore fixture/);
		view.handleInput("\x1b");
	};
	await openResume("child search text", customCtx);
	await openResume("--id custom-child", customCtx);
	assert.deepEqual(switches.pop(), [child.getSessionFile()]);
	console.log("Better Resume offline checks passed with Pi", VERSION);
} finally {
	hooks.deregister();
	rmSync(root, { recursive: true, force: true });
}
