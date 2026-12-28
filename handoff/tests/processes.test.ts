import { expect, test } from "bun:test";
import { launchCommand, warnings } from "../src/main";
import {
	agentOf,
	findAgent,
	parseProcesses,
	runningWork,
} from "../src/processes";

test("起動の形から AI を見分ける", () => {
	expect(agentOf("claude")).toBe("claude");
	expect(agentOf("node /home/u/.npm-global/bin/codex resume")).toBe("codex");
	expect(agentOf('"C:\\Users\\u\\.local\\bin\\claude.exe" --x')).toBe("claude");
	expect(agentOf("vim codex")).toBeNull();
	expect(
		agentOf("bash -c source /home/u/.claude/shell-snapshots/x.sh"),
	).toBeNull();
});

const PROCS = parseProcesses(`
  10 1 900 -zsh
  11 10 800 node /bin/codex
  12 11 800 /lib/codex
  13 12 799 node helper.js
  14 12 100 npx some-mcp
  15 12 60 bash -c wrapper
  16 15 60 npm test
  17 10 500 sleep 9999
  18 12 1 git status
  19 12 30 bash -c handoff
  20 19 30 bun main.ts
  99 1 900 other
`);

test("包みの中の本体を見つけ、止まる作業だけを挙げる", () => {
	const found = findAgent(PROCS, 10);
	expect(found?.agent).toBe("codex");
	expect(found?.proc.pid).toBe(12);
	if (!found) throw new Error("見つからない");
	// 起動時からの補助・MCP・一瞬のもの・自分自身は挙げない。
	expect(runningWork(PROCS, 10, found.proc, 20)).toEqual([
		"npm test",
		"sleep 9999",
	]);
});

test("裏へ移した会話を映す画面では、画面側の本体を選び、Claude の部品と MCP を挙げない", () => {
	const procs = parseProcesses(`
  10 1 900 -zsh
  11 10 890 claude
  12 11 889 npm exec @playwright/mcp
  13 11 500 /home/u/.local/bin/claude daemon run --origin transient
  14 13 500 claude bg-pty-host --bg-pty-host /tmp/a
  15 14 500 claude bg-spare --bg-spare /tmp/a
  16 13 20 claude bg-spare --bg-spare /tmp/b
`);
	const found = findAgent(procs, 10);
	expect(found?.proc.pid).toBe(11);
	if (!found) throw new Error("見つからない");
	expect(runningWork(procs, 10, found.proc, 99)).toEqual([]);
});

test("入力欄からの呼び出しでは、本体の作業中を警告しない", () => {
	const states = [
		{ id: "", state: "working", title: "考え中" },
		{ id: "x", state: "working", title: "調査" },
		{ id: "y", state: "done", title: "済み" },
	];
	expect(warnings(false, states, [], true)).toEqual(["裏のタスク: 調査"]);
	expect(warnings(false, states, [], false)).toHaveLength(2);
});

test("Claude には、引き継ぎの文書を読む許可だけを渡す", () => {
	expect(launchCommand("claude", "/s/a.md")).toEndWith(
		" --allowedTools 'Read(//s/**)'",
	);
	expect(launchCommand("claude", "C:/s/a.md")).toEndWith(
		" --allowedTools 'Read(//c/s/**)'",
	);
});
