// MCP サーバーは、実際のエージェントと同じく node の子プロセスとして起動し、標準入出力でやり取りして確かめる。
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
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

/** サーバーを起動してメッセージをまとめて送り、応答を並べて返す。 */
function talk(messages: Message[], env: Record<string, string> = {}): Reply[] {
	const script = JSON.stringify(join(PUB_ROOT, "memory", "mcp.js"));
	return run(["node", "-e", `require(${script}).main()`], {
		cwd,
		env: { HOME: home, USERPROFILE: home, ...env },
		stdin: messages
			.map((message) => `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
			.join(""),
	})
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
}

/** agy の SessionStart hook を、会話の番号と作業ディレクトリを渡して動かす。 */
function startAgyConversation(
	conversationId: string,
	project: string,
	env: Record<string, string> = {},
): void {
	const script = JSON.stringify(join(PUB_ROOT, "hooks", "agy-memory.js"));
	run(["node", "-e", `require(${script})`], {
		env: { HOME: home, USERPROFILE: home, ...env },
		stdin: JSON.stringify({ conversationId, cwd: project }),
	});
}

function call(tool: string, args: Message, meta?: Message): Message {
	const params = { name: tool, arguments: args, _meta: meta };
	return { id: 1, method: "tools/call", params };
}

const save = (meta?: Message) => call("save", NOTE, meta);

const RELAY = { AGY_MEMORY_NO_RUN: "1" };

/** 作業ディレクトリに対応するメモの場所。 */
const noteOf = (project: string) =>
	join(
		home,
		".claude",
		"projects",
		slugOf(project),
		"memory",
		"feedback_use_bun.md",
	);

const metaFor = (sandboxCwd: string) => ({
	"codex/sandbox-state-meta": { sandboxCwd },
});

const agyMeta = (id: string, root = id) => ({
	"antigravity.google/conversation_id": id,
	"antigravity.google/root_conversation_id": root,
});

test("接続の手順に答え、作業ディレクトリの受け渡しを宣言する", () => {
	const replies = talk([
		{ id: 0, method: "server/discover" },
		{
			id: 1,
			method: "initialize",
			params: { protocolVersion: "2025-11-25", capabilities: {} },
		},
		{ method: "notifications/initialized" },
		{ id: 2, method: "tools/list" },
		{ id: 3, method: "ping" },
	]);
	// 応答の無いメッセージ（通知）を除き、送った順に返る
	expect(replies.map(({ id }) => id)).toEqual([0, 1, 2, 3]);
	const [discover, initialize, list, ping] = replies;
	// 新しい版の探索には未対応と答え、クライアントに initialize へ切り替えさせる
	expect(discover.error?.code).toBe(-32601);
	expect(initialize.result?.protocolVersion).toBe("2025-11-25");
	expect(initialize.result?.capabilities?.experimental).toEqual({
		"codex/sandbox-state-meta": {},
	});
	expect(list.result?.tools?.map(({ name }) => name)).toEqual(["read", "save"]);
	expect(ping.result).toEqual({});
});

test("知らない版を求められたら、対応する版を返す", () => {
	const [reply] = talk([
		{
			id: 1,
			method: "initialize",
			params: { protocolVersion: "2099-01-01" },
		},
	]);
	expect(reply.result?.protocolVersion).toBe("2025-06-18");
});

test("呼び出しに付いた作業ディレクトリのメモリへ保存し、同じ場所から読む", () => {
	const project = tempDir();
	const meta = metaFor(pathToFileURL(project).href);
	const [saved, read] = talk([
		save(meta),
		call("read", { name: "use-bun" }, meta),
	]);
	const file = noteOf(project);
	expect(saved.result?.isError).toBeUndefined();
	expect(saved.result?.content?.[0].text).toBe(`保存した: ${file}`);
	expect(read.result?.content?.[0].text).toBe(readFileSync(file, "utf8"));
	expect(read.result?.content?.[0].text).toContain("本文");
});

test("断った理由は、ツールの結果として返す", () => {
	const [, again] = talk([save(metaFor(cwd)), save(metaFor(cwd))]);
	expect(again.result?.isError).toBe(true);
	expect(again.result?.content?.[0].text).toContain("まだ保存していない");
});

test("agy では、会話ごとに hook が控えた場所のメモリを使う", () => {
	const [old, first, second] = [tempDir(), tempDir(), tempDir()];
	startAgyConversation("c-1", old);
	startAgyConversation("c-1", first);
	startAgyConversation("c-2", second);
	talk([save(agyMeta("c-2"))]);
	expect(existsSync(noteOf(second))).toBe(true);
	expect(existsSync(noteOf(first))).toBe(false);
	// サブエージェントの会話は控えが無いため、大元の会話の場所を使う
	talk([save(agyMeta("c-3", "c-1"))]);
	expect(existsSync(noteOf(first))).toBe(true);
	// 同じ会話を 2 回控えたら、後の場所を使う
	expect(existsSync(noteOf(old))).toBe(false);
});

test("作業ディレクトリが分からなければ、どこにも書かない", () => {
	startAgyConversation("c-1", cwd);
	for (const reply of talk([
		save(),
		save(agyMeta("c-2")),
		save(agyMeta("c")),
	])) {
		expect(reply.result?.isError).toBe(true);
	}
	expect(existsSync(join(home, ".claude"))).toBe(false);
});

test("relay が動かす agy には、ツールを見せず、会話も控えない", () => {
	startAgyConversation("c-1", cwd, RELAY);
	const [list, reply] = talk(
		[{ id: 0, method: "tools/list" }, save(agyMeta("c-1"))],
		RELAY,
	);
	expect(list.result?.tools).toEqual([]);
	expect(reply.error?.code).toBe(-32602);
	expect(readdirSync(home)).toEqual([]);
});

test("無いツールの呼び出しはプロトコルのエラーにする", () => {
	const [reply] = talk([call("other", {})]);
	expect(reply.error?.code).toBe(-32602);
});
