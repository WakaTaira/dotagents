// MCP サーバーは、Codex と同じく node の子プロセスとして起動し、標準入出力でやり取りして確かめる。
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { slugOf } from "../project.js";
import { cleanUp, PUB_ROOT, run, tempDir } from "./helpers";

let home: string;
let cwd: string;
beforeEach(() => {
	home = tempDir();
	cwd = tempDir();
});
afterEach(cleanUp);

const NOTE = {
	name: "use-bun",
	type: "feedback",
	title: "題",
	description: "一言",
	body: "本文",
};

type Message = Record<string, unknown>;
interface Reply {
	id: number;
	result?: {
		protocolVersion?: string;
		capabilities?: { experimental: object };
		tools?: { name: string; inputSchema: { required: string[] } }[];
		content?: { text: string }[];
		isError?: boolean;
	};
	error?: { code: number };
}

/** メッセージをまとめて送り、応答を並べて返す。 */
function talk(...messages: Message[]): Reply[] {
	const script = join(PUB_ROOT, "memory", "mcp.js");
	return run(["node", "-e", `require(${JSON.stringify(script)}).main()`], {
		env: { HOME: home, USERPROFILE: home },
		stdin: messages
			.map((message) => `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
			.join(""),
	})
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
}

function call(args: Message, meta?: Message): Message {
	const params = { name: "save", arguments: args, _meta: meta };
	return { id: 1, method: "tools/call", params };
}

const metaFor = (sandboxCwd: string) => ({
	"codex/sandbox-state-meta": { sandboxCwd },
});

test("接続の手順に答え、作業ディレクトリの受け渡しを宣言する", () => {
	const replies = talk(
		{ id: 0, method: "server/discover" },
		{
			id: 1,
			method: "initialize",
			params: { protocolVersion: "2025-11-25", capabilities: {} },
		},
		{ method: "notifications/initialized" },
		{ id: 2, method: "tools/list" },
		{ id: 3, method: "ping" },
	);
	// 応答の無いメッセージ（通知）を除き、送った順に返る
	expect(replies.map(({ id }) => id)).toEqual([0, 1, 2, 3]);
	const [discover, initialize, list, ping] = replies;
	// 新しい版の探索には未対応と答え、クライアントに initialize へ切り替えさせる
	expect(discover.error?.code).toBe(-32601);
	expect(initialize.result?.protocolVersion).toBe("2025-11-25");
	expect(initialize.result?.capabilities?.experimental).toEqual({
		"codex/sandbox-state-meta": {},
	});
	expect(list.result?.tools?.map(({ name }) => name)).toEqual(["save"]);
	expect(ping.result).toEqual({});
});

test("知らない版を求められたら、対応する版を返す", () => {
	const [reply] = talk({
		id: 1,
		method: "initialize",
		params: { protocolVersion: "2099-01-01" },
	});
	expect(reply.result?.protocolVersion).toBe("2025-06-18");
});

test("渡された作業ディレクトリのメモリに保存する", () => {
	const meta = metaFor(pathToFileURL(cwd).href);
	const [reply] = talk(call(NOTE, meta));
	const file = join(
		home,
		".claude",
		"projects",
		slugOf(cwd),
		"memory",
		"feedback_use_bun.md",
	);
	expect(reply.result?.isError).toBeUndefined();
	expect(reply.result?.content?.[0].text).toBe(`保存した: ${file}`);
	expect(readFileSync(file, "utf8")).toContain("本文");
});

test("断った理由は、ツールの結果として返す", () => {
	const meta = metaFor(cwd);
	const [, again] = talk(call(NOTE, meta), call(NOTE, meta));
	expect(again.result?.isError).toBe(true);
	expect(again.result?.content?.[0].text).toContain("まだ保存していない");
});

test("作業ディレクトリが分からなければ、どこにも書かない", () => {
	const [reply] = talk(call(NOTE));
	expect(reply.result?.isError).toBe(true);
	expect(existsSync(join(home, ".claude"))).toBe(false);
});

test("無いツールの呼び出しはプロトコルのエラーにする", () => {
	const [reply] = talk({
		id: 1,
		method: "tools/call",
		params: { name: "other" },
	});
	expect(reply.error?.code).toBe(-32602);
});
