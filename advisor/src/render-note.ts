import type { Theme } from "@earendil-works/pi-coding-agent";
import { Box, stripTerminalSequences, Text } from "@earendil-works/pi-tui";

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"' };
const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });

function clean(value: string): string {
	return stripTerminalSequences(value.replace(/&(amp|lt|gt|quot);/g, (_, key) => entities[key]))
		.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "").trim();
}

// Render the saved envelope, not a second copy of the note. The model still gets the original XML.
export function renderAdvisorNote(content: unknown, outputPad: number, theme: Theme) {
	if (typeof content !== "string") return;
	const source = content.trim();
	const notes = [...source.matchAll(/<advisory(?: advisor="([^"]*)")?(?: severity="(nit|concern|blocker)")? guidance="weigh, don't blindly obey">\n([\s\S]*?)\n<\/advisory>/g)];
	if (!notes.length || notes.map(note => note[0]).join("\n") !== source) return;

	const box = new Box(outputPad, 1, text => theme.bg("customMessageBg", text));
	const label = (text: string) => theme.bold(theme.fg("toolTitle", text));
	for (const [index, [, advisor = "", severity = "nit", body]] of notes.entries()) {
		const text = clean(body);
		const heading = /^#{1,6}[ \t]+(.+)\n/.exec(text);
		const prose = heading ? text.slice(heading[0].length).trimStart() : text;
		const boundary = /\n[ \t]*\n/.exec(prose);
		const summaryEnd = boundary?.index ?? (heading ? prose.length : sentences.segment(prose).containing(0)?.segment.length ?? 0);
		const summary = prose.slice(0, summaryEnd).trimEnd();
		const details = prose.slice(summaryEnd).trim();
		const color = severity === "blocker" ? "error" : severity === "concern" ? "warning" : "muted";
		const author = clean(advisor).replace(/[\n\t]/g, " ");
		box.addChild(new Text([
			theme.bold(theme.fg(color, `Severity: ${severity.toUpperCase()}`)),
			label(heading?.[1].trim() || "Advisor finding"),
			...(author ? [theme.fg("muted", `Advisor: ${author}`)] : []),
			...(summary ? ["", label("Summary"), summary] : []),
			...(details ? ["", label("Details"), details] : []),
		].join("\n"), 0, index ? 1 : 0));
	}
	return box;
}
