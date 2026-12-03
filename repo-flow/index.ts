import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

const skillFile = path.join(os.homedir(), ".pi/agent/git/github.com/cathrynlavery/diagram-design/skills/diagram-design/SKILL.md");

export default function repoFlow(pi: ExtensionAPI) {
	pi.registerCommand("repo-flow", {
		description: "Trace code with the active model and draw architecture and execution flow with Diagram Design [--default-style] [focus]",
		async handler(args, ctx) {
			if (!ctx.isIdle()) {
				ctx.ui.notify("Wait for the current turn to finish before running /repo-flow.", "warning");
				return;
			}
			const defaultStyle = /^--default-style(?:\s|$)/.test(args.trim());
			const focus = (defaultStyle ? args.trim().slice("--default-style".length) : args).trim();
			const git = (cwd: string, ...argv: string[]) => pi.exec(
				"git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...argv],
				{ cwd, timeout: 15_000, maxBuffer: 8 * 1024 * 1024 },
			);
			try {
				const root = await git(ctx.cwd, "rev-parse", "--show-toplevel");
				if (root.code !== 0) {
					ctx.ui.notify("/repo-flow needs a Git working tree.", "error");
					return;
				}
				const repo = root.stdout.replace(/\r?\n$/, "");
				const [head, changes] = await Promise.all([
					git(repo, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"),
					git(repo, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=none"),
				]);
				if (head.killed || head.truncated || changes.code !== 0 || changes.killed || changes.truncated) {
					ctx.ui.notify("Could not read Git status or the baseline revision within the command limits.", "error");
					return;
				}
				if (!(await fs.stat(skillFile).catch(() => undefined))?.isFile()) {
					ctx.ui.notify(`Diagram Design is required. Skill not found at:\n${skillFile}`, "error");
					return;
				}
				const instructions = await fs.readFile(new URL("./request.md", import.meta.url), "utf8");
				const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "pi-repo-diagrams-"));
				const metadata = {
					repo,
					baseline: head.code === 0 ? head.stdout.trim() : null,
					hasUncommittedChanges: changes.stdout.length > 0,
					focus,
					skillFile,
					outputDir,
					allowDefaultStyleForThisRun: defaultStyle,
				};
				pi.sendUserMessage([
					{ type: "text", text: instructions },
					{ type: "text", text: JSON.stringify(metadata) },
				]);
			} catch (error) {
				const detail = error instanceof Error ? error.message : String(error);
				ctx.ui.notify(`Could not start repository analysis: ${JSON.stringify(detail)}`, "error");
			}
		},
	});
}
