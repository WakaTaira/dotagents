// Codex の会話記録（rollout）を読む。
import {
	commandText,
	fileText,
	type Item,
	parseLines,
	type Row,
	type Transcript,
	toolText,
} from "./item";

function contentText(content: unknown): string {
	if (!Array.isArray(content)) return "";
	return content
		.filter((c) => typeof c?.text === "string")
		.map((c) => c.text)
		.join("\n");
}

/** シェルの起動部分（bash -lc など）を除いた、実際のコマンドを返す。 */
function commandLine(command: unknown): string {
	if (!Array.isArray(command)) return String(command ?? "");
	return command.length === 3 && /^-\w*c$/.test(command[1])
		? command[2]
		: command.join(" ");
}

function toItem(id: string, item: Row): Item | null {
	switch (item?.type) {
		case "UserMessage":
			return { id, kind: "user_message", text: contentText(item.content) };
		case "AgentMessage":
			return { id, kind: "assistant_message", text: contentText(item.content) };
		case "CommandExecution":
			return {
				id,
				kind: "command_execution",
				text: commandText(
					commandLine(item.command),
					item.exit_code ?? undefined,
					item.aggregated_output ?? "",
				),
			};
		case "FileChange":
			return {
				id,
				kind: "file_change",
				text: fileText(Object.keys(item.changes ?? {})),
			};
		case "McpToolCall":
			return { id, kind: "dynamic_tool", text: toolText(item.tool) };
		default:
			return null;
	}
}

export function readCodex(text: string): Transcript {
	const items: Item[] = [];
	let busy = false;
	for (const { line, row } of parseLines(text)) {
		if (row.type !== "event_msg") continue;
		const { type, item } = row.payload ?? {};
		if (type === "task_started") busy = true;
		if (type === "task_complete" || type === "turn_aborted") busy = false;
		const found = type === "item_completed" ? toItem(`L${line}`, item) : null;
		if (found?.text.trim()) items.push(found);
	}
	return { items, busy };
}

/** 会話の先頭行から、作業フォルダと、サブエージェントの会話かどうかを読む。 */
export function codexMeta(
	firstLine: string,
): { cwd: string; isUser: boolean } | null {
	try {
		const { type, payload } = JSON.parse(firstLine);
		if (type !== "session_meta") return null;
		return { cwd: payload.cwd, isUser: payload.thread_source !== "subagent" };
	} catch {
		return null;
	}
}
