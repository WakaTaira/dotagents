// agy（Antigravity CLI）の会話記録を読む。
import {
	commandText,
	fileText,
	type Item,
	parseLines,
	type Row,
	type Transcript,
	toolText,
} from "./item";

const FILE_TOOLS = new Set(["write_file", "edit_file"]);

/** 引数は JSON の文字列として二重に包まれている。 */
function arg(call: Row, name: string): string {
	const value = call.args?.[name];
	try {
		return String(JSON.parse(value));
	} catch {
		return String(value ?? "");
	}
}

function userText(content: string): string {
	const body = content.match(/<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/);
	return body ? body[1] : content;
}

function toolItem(id: string, call: Row, result: string): Item {
	if (call.name === "run_command") {
		const code = result.match(/exited with code (-?\d+)/)?.[1];
		const output = result.split(/^Command output:\n/m)[1] ?? result;
		return {
			id,
			kind: "command_execution",
			text: commandText(
				arg(call, "CommandLine"),
				code === undefined ? undefined : Number(code),
				output,
			),
		};
	}
	if (FILE_TOOLS.has(call.name))
		return { id, kind: "file_change", text: fileText([arg(call, "Path")]) };
	return { id, kind: "dynamic_tool", text: toolText(call.name) };
}

export function readAgy(text: string): Transcript {
	const items: Item[] = [];
	// ツールの結果には呼び出しの番号が無いため、呼び出した順に対応づける。
	let waiting: { id: string; call: Row }[] = [];
	const flush = () => {
		for (const { id, call } of waiting) items.push(toolItem(id, call, ""));
		waiting = [];
	};
	let busy = false;
	for (const { line, row } of parseLines(text)) {
		const id = `L${line}`;
		const content = typeof row.content === "string" ? row.content : "";
		if (row.type === "GENERIC") {
			const next = waiting.shift();
			if (next) items.push(toolItem(next.id, next.call, content));
			busy = true;
		} else if (row.type === "USER_INPUT") {
			flush();
			items.push({ id, kind: "user_message", text: userText(content) });
			busy = true;
		} else if (row.type === "PLANNER_RESPONSE") {
			flush();
			if (content.trim())
				items.push({ id, kind: "assistant_message", text: content });
			waiting = (row.tool_calls ?? []).map((call: Row) => ({ id, call }));
			busy = waiting.length > 0;
		}
	}
	flush();
	return { items, busy };
}
