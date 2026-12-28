import { expect, test } from "bun:test";
import { readAgy } from "../src/agy";
import { readClaude } from "../src/claude";
import { readCodex } from "../src/codex";
import { renderHandoff, selectItems } from "../src/select";

const lines = (...rows: object[]) =>
	rows.map((r) => JSON.stringify(r)).join("\n");
const say = (uuid: string, parentUuid: string | null, content: string) => ({
	type: "user",
	uuid,
	parentUuid,
	message: { content },
});

test("Claude: 巻き戻した依頼と差し込みの行を除き、途中で送った依頼を拾う", () => {
	const { items } = readClaude(
		lines(
			say("a", null, "最初"),
			say("b", "a", "捨てた依頼"),
			{
				type: "assistant",
				uuid: "b2",
				parentUuid: "b",
				message: { content: [{ type: "text", text: "捨てた返事" }] },
			},
			say("c", "a", "言い直した依頼"),
			say("d", "c", "<system-reminder>差し込み</system-reminder>"),
			say("e", "d", "/handoff codex"),
			{
				type: "attachment",
				uuid: "f",
				parentUuid: "e",
				attachment: { type: "queued_command", prompt: "追加の依頼" },
			},
		),
	);
	expect(items.map((i) => i.text)).toEqual([
		"最初",
		"言い直した依頼",
		"追加の依頼",
	]);
});

test("Claude: コマンドと結果を組にし、長い出力は末尾を残す", () => {
	const { items } = readClaude(
		lines(
			{
				type: "assistant",
				uuid: "a",
				parentUuid: null,
				message: {
					content: [
						{
							type: "tool_use",
							id: "t",
							name: "Bash",
							input: { command: "make" },
						},
					],
				},
			},
			{
				type: "user",
				uuid: "b",
				parentUuid: "a",
				message: {
					content: [
						{
							type: "tool_result",
							tool_use_id: "t",
							is_error: true,
							content: `Exit code 2\n${"x".repeat(5000)}結論`,
						},
					],
				},
			},
		),
	);
	expect(items).toHaveLength(1);
	expect(items[0].text).toStartWith("Command: make\nExit code: 2\n[truncated]");
	expect(items[0].text).toEndWith("結論");
});

test("Codex: 終わっていないターンを作業中とみなす", () => {
	const event = (payload: object) => ({ type: "event_msg", payload });
	const command = {
		type: "CommandExecution",
		command: ["/bin/bash", "-lc", "ls"],
		exit_code: 0,
		aggregated_output: "a.txt",
	};
	const rows = [
		event({ type: "task_started" }),
		event({ type: "item_completed", item: command }),
	];
	const running = readCodex(lines(...rows));
	expect(running.busy).toBe(true);
	expect(running.items[0].text).toBe("Command: ls\nExit code: 0\na.txt");
	const done = readCodex(lines(...rows, event({ type: "task_complete" })));
	expect(done.busy).toBe(false);
});

test("agy: 依頼の本文だけを取り出し、結果を呼び出し順に対応づける", () => {
	const { items, busy } = readAgy(
		lines(
			{
				type: "USER_INPUT",
				content: "<USER_REQUEST>\n見て\n</USER_REQUEST>\n<X>不要</X>",
			},
			{
				type: "PLANNER_RESPONSE",
				tool_calls: [
					{ name: "read_file", args: { Path: '"/a"' } },
					{ name: "run_command", args: { CommandLine: '"ls"' } },
				],
			},
			{ type: "GENERIC", content: "中身" },
			{
				type: "GENERIC",
				content: "Command exited with code 1.\n\nCommand output:\nだめ",
			},
			{ type: "PLANNER_RESPONSE", content: "終わり" },
		),
	);
	expect(busy).toBe(false);
	expect(items.map((i) => i.text)).toEqual([
		"見て",
		"Tool call: read_file (arguments and result not included)",
		"Command: ls\nExit code: 1\nだめ",
		"終わり",
	]);
});

test("選別: 予算が足りないときは、最初と最後の依頼と最後の返事を優先する", () => {
	const item = (n: number, kind: "user_message" | "assistant_message") => ({
		id: `L${n}`,
		kind,
		text: String(n).repeat(100),
	});
	const items = [
		item(1, "user_message"),
		item(2, "assistant_message"),
		item(3, "user_message"),
		item(4, "assistant_message"),
		item(5, "user_message"),
	];
	expect([...selectItems(items, 520)].sort()).toEqual([0, 3, 4]);
});

test("文書は上限に収まり、依頼を末尾に置く", () => {
	const items = Array.from({ length: 500 }, (_, i) => ({
		id: `L${i}`,
		kind: "assistant_message" as const,
		text: "あ".repeat(200),
	}));
	const text = renderHandoff({ sources: ["/x.jsonl"], items }, "続けて");
	expect(Buffer.byteLength(text)).toBeLessThan(64_000);
	expect(text.trimEnd()).toEndWith("# 新しい依頼\n\n続けて");
});
