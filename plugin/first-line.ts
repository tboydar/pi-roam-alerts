/** The longest line of content an alert shows. */
export const LINE_MAX = 140;

/** The first line of words in Markdown `text`, its marks taken off, cut to `LINE_MAX`; `undefined` for none. */
export function firstLine(text: string): string | undefined {
	let code = false;
	for (const raw of text.split("\n")) {
		if (/^\s*(```|~~~)/.test(raw)) {
			code = !code;
			continue;
		}
		if (code) continue;
		const line = raw
			.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
			.replace(/^\s*(?:(?:#{1,6}|>|[-*+]|\d+[.)])\s+)+/, "")
			.replace(/\*\*|__|`/g, "")
			.replace(/\s+/g, " ")
			.trim();
		// A rule or a table's border has no words.
		if (!/[\p{L}\p{N}]/u.test(line)) continue;
		const letters = [...line];
		return letters.length <= LINE_MAX
			? line
			: `${letters
					.slice(0, LINE_MAX - 1)
					.join("")
					.trimEnd()}…`;
	}
	return undefined;
}
