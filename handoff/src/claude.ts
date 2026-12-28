// Claude Code の会話記録を読む。
import {
	commandText,
	fileText,
	type Item,
	parseLines,
	type Row,
	type Transcript,
	toolText,
} from "./item";

/** 入力をコマンドとして残すツールと、その入力の取り出し方。 */
const COMMAND_INPUT: Record<string, (input: Row) => string> = {
	Bash: (i) => i.command,
	PowerShell: (i) => i.command,
	REPL: (i) => i.code,
	Poll: () => "(REPL の出力の受け取り)",
};
const FILE_TOOLS = new Set(["Edit", "Write", "NotebookEdit"]);

/** 人が打った文ではない、Claude Code が差し込んだ user の行と、引き継ぎの操作そのもの。 */
const INJECTED =
	/^\s*(\/handoff\b|<(command-name|command-message|local-command|system-reminder|task-notification|bash-))/;

function plainText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((c) => c?.type === "text")
		.map((c) => c.text)
		.join("\n");
}

function isPrompt(row: Row): boolean {
	if (row.type !== "user" || row.isMeta || row.isCompactSummary) return false;
	const text = plainText(row.message?.content);
	return text.trim() !== "" && !INJECTED.test(text);
}

/**
 * 巻き戻しで捨てられた行の uuid を集める。
 * 最後の行からさかのぼった本線に無い依頼と、その子孫が対象になる。並列のツール結果は
 * 本線から外れるが、捨てられた依頼の子孫ではないため残る。
 */
function rewoundRows(rows: Row[]): Set<string> {
	const parentOf = new Map<string, string | null>();
	for (const r of rows)
		if (r.uuid)
			parentOf.set(r.uuid, r.parentUuid ?? r.logicalParentUuid ?? null);
	const main = new Set<string>();
	let at: string | null | undefined = rows.findLast((r) => r.uuid)?.uuid;
	while (at && !main.has(at)) {
		main.add(at);
		at = parentOf.get(at);
	}
	const dropped = new Set<string>();
	for (const r of rows) {
		if (!r.uuid) continue;
		const parent = parentOf.get(r.uuid);
		if ((!main.has(r.uuid) && isPrompt(r)) || (parent && dropped.has(parent)))
			dropped.add(r.uuid);
	}
	return dropped;
}

function toolItem(id: string, use: Row, result: Row | undefined): Item {
	const input = use.input ?? {};
	const command = COMMAND_INPUT[use.name]?.(input);
	if (typeof command === "string") {
		const output = plainText(result?.content);
		const code = output.match(/^Exit code (\d+)/)?.[1];
		const succeeded = result && !result.is_error ? 0 : undefined;
		return {
			id,
			kind: "command_execution",
			text: commandText(command, code ? Number(code) : succeeded, output),
		};
	}
	const path = input.file_path ?? input.notebook_path;
	if (FILE_TOOLS.has(use.name) && path)
		return { id, kind: "file_change", text: fileText([path]) };
	return { id, kind: "dynamic_tool", text: toolText(use.name) };
}

/** ツールの結果を、呼び出しの番号で引けるようにする。 */
function toolResults(rows: Row[]): Map<string, Row> {
	const results = new Map<string, Row>();
	for (const r of rows) {
		if (r.type !== "user" || !Array.isArray(r.message?.content)) continue;
		for (const c of r.message.content)
			if (c.type === "tool_result") results.set(c.tool_use_id, c);
	}
	return results;
}

function rowItems(id: string, row: Row, results: Map<string, Row>): Item[] {
	if (isPrompt(row))
		return [{ id, kind: "user_message", text: plainText(row.message.content) }];
	// 作業の途中で送られた依頼は、user の行ではなく添付として残る。
	if (row.attachment?.type === "queued_command") {
		const prompt = plainText(row.attachment.prompt);
		return prompt.trim() && !INJECTED.test(prompt)
			? [{ id, kind: "user_message", text: prompt }]
			: [];
	}
	if (row.type !== "assistant") return [];
	return (row.message?.content ?? []).flatMap((c: Row): Item[] => {
		if (c.type === "tool_use") return [toolItem(id, c, results.get(c.id))];
		return c.type === "text" && c.text.trim()
			? [{ id, kind: "assistant_message", text: c.text }]
			: [];
	});
}

export function readClaude(text: string): Transcript {
	const lines = [...parseLines(text)].filter(({ row }) => !row.isSidechain);
	const rows = lines.map((l) => l.row);
	const dropped = rewoundRows(rows);
	const results = toolResults(rows);
	const items = lines
		.filter(({ row }) => !dropped.has(row.uuid))
		.flatMap(({ line, row }) => rowItems(`L${line}`, row, results));
	// 作業中かどうかは Rex が持つ状態で判定するため、ここでは扱わない。
	return { items, busy: false };
}
