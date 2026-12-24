// 共有メモリを読み書きする MCP サーバー（stdio）。node だけで動き、外部の依存を持たない。
// メモリは作業フォルダの外にあるため、Codex は書き込みをサンドボックスで止め、agy は 1 件読むだけでも確認を求める。
// ~/.claude/projects を許可すれば通るが、全プロジェクトのメモリと会話の記録まで触れるようになってしまう。
// そこで許可は広げず、今のプロジェクトのメモリの読み書きだけを、このサーバーに任せる。
const readline = require("node:readline");
const { fileURLToPath } = require("node:url");
const { recordedDirectory } = require("./agy-conversations.js");
const { memoryDir } = require("./project.js");
const { NOTE_TYPES, RequestError, readNote, saveNote } = require("./store.js");

/** 対応する MCP の版。使う機能はどの版でも同じため、要求された版をそのまま返す。 */
const PROTOCOL_VERSIONS = [
	"2024-11-05",
	"2025-03-26",
	"2025-06-18",
	"2025-11-25",
];
const DEFAULT_PROTOCOL_VERSION = "2025-06-18";

/** 宣言しておくと、Codex がツールの呼び出しごとに会話の作業ディレクトリを `_meta` で渡す。 */
const SANDBOX_STATE = "codex/sandbox-state-meta";

/** agy がツールの呼び出しごとに `_meta` で渡す会話の番号。サブエージェントの会話には、大元の会話の番号も付く。 */
const AGY_CONVERSATION = "antigravity.google/conversation_id";
const AGY_ROOT_CONVERSATION = "antigravity.google/root_conversation_id";

const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

const text = (description) => ({ type: "string", description });

/** agy では会話を圧縮すると索引が消え、渡し直されない。そのため、索引そのものもこのツールで開けることを案内する。 */
const READ_TOOL = {
	name: "read",
	title: "共有メモリを読む",
	description:
		"Claude Code と共有する、このプロジェクトのメモを 1 件、全文で返す。索引（MEMORY.md）の各行は見出しにすぎず、理由・手順・例外はメモにしか無いため、関係する行があれば、答える前・手を付ける前に読む。会話の中に索引が見当たらないとき（要約されて消えた後など）は、先に MEMORY.md を読む。",
	inputSchema: {
		type: "object",
		properties: {
			name: text(
				"索引にあるファイル名（例: project_foo.md）。メモの本文にある [[name]] の名前でもよい",
			),
		},
		required: ["name"],
		additionalProperties: false,
	},
	annotations: { readOnlyHint: true, openWorldHint: false },
};

const SAVE_TOOL = {
	name: "save",
	title: "共有メモリに保存",
	description: `Claude Code と共有する、このプロジェクトのメモリに事実を 1 件保存する。置き場所・書式・索引（MEMORY.md）はこのツールが揃えるため、メモリのファイルを直接編集しない。

頼まれるのを待たず、次のことが起きたらその場で保存する。
- ユーザーが作業の仕方を直した、または確信の持てなかったやり方を認めた → feedback
- ユーザー本人の役割・好み・知識が新しく分かった → user
- 進行中の作業の決定・期限・制約で、コードや git から読み取れないものが出た → project
- 外部の資料・ダッシュボード・チケットの場所が出た → reference
- ユーザーが「覚えておいて」と言った → 内容に合う種類

保存するのは、この会話で新しく分かったことだけである。索引やメモを読んで答えたこと、コード・git 履歴・AGENTS.md から分かること、この会話だけで用が済むことは保存しない。索引に同じ主題の行があれば、新しく作らず、name にそのファイル名を渡して追記する。元の内容は消えないため、変わったことや誤りの訂正だけを書く。秘密（API キー・トークン・パスワード）の値は決して書かない。`,
	inputSchema: {
		type: "object",
		properties: {
			name: text(
				"英小文字の短い kebab-case。既存のメモに追記するときは、索引にあるファイル名（例: project_foo.md）",
			),
			type: { type: "string", enum: NOTE_TYPES },
			title: text("索引に出す短い題"),
			description: text(
				"1 行の要約。後で思い出すかどうかの判断に使い、索引にもこのまま載る。追記するときは、元の内容も含めた今の状態を要約する",
			),
			body: text(
				"事実の本文。feedback と project は続けて **Why:** と **How to apply:** の行を書く。相対日付は絶対日付に直す。関連するメモは [[name]] で繋ぐ",
			),
			section: text(
				"索引に節があるとき、行を足す節の見出し。省略すると種類から選ぶ",
			),
		},
		required: ["name", "type", "title", "description", "body"],
		additionalProperties: false,
	},
	annotations: {
		readOnlyHint: false,
		destructiveHint: false,
		idempotentHint: false,
		openWorldHint: false,
	},
};

/** JSON-RPC のエラーとして返す、呼び出し方そのものの誤り。 */
class RpcError extends Error {
	constructor(code, message) {
		super(message);
		this.code = code;
	}
}

function initialize({ protocolVersion }) {
	return {
		protocolVersion: PROTOCOL_VERSIONS.includes(protocolVersion)
			? protocolVersion
			: DEFAULT_PROTOCOL_VERSION,
		capabilities: { tools: {}, experimental: { [SANDBOX_STATE]: {} } },
		serverInfo: { name: "shared-memory", version: "1.0.0" },
	};
}

/**
 * 会話の作業ディレクトリ。Codex は呼び出しに付けて渡し、agy の会話は hook の控えから引く。
 * 分からないとき、このプロセスの作業ディレクトリでは代用しない。1 つのサーバーを複数の会話が共有しうるため、
 * 別のプロジェクトのメモリを触ってしまうためである。
 */
function conversationDirectory(meta = {}) {
	const cwd =
		meta[SANDBOX_STATE]?.sandboxCwd ??
		recordedDirectory(meta[AGY_CONVERSATION]) ??
		recordedDirectory(meta[AGY_ROOT_CONVERSATION]);
	if (typeof cwd !== "string") {
		throw new RequestError(
			"会話の作業ディレクトリが分からず、どのプロジェクトのメモリか決められない。この会話では共有メモリを使えない。",
		);
	}
	return cwd.startsWith("file:") ? fileURLToPath(cwd) : cwd;
}

function describeSaved({ path, created, indexTooLong }) {
	const lines = [`${created ? "保存した" : "追記した"}: ${path}`];
	if (indexTooLong) {
		lines.push(
			"索引が Claude Code の読み込む上限（200 行・25KB）を超えた。古いメモの整理をユーザーに勧めること。",
		);
	}
	return lines.join("\n");
}

/** ツールの定義と、メモリのフォルダと引数を受け取って結果の本文を返す処理。 */
const ALL_TOOLS = [
	{ definition: READ_TOOL, run: readNote },
	{
		definition: SAVE_TOOL,
		run: (dir, input) => describeSaved(saveNote(dir, input)),
	},
];

/** relay が動かす agy には、普段の会話の記憶を混ぜないため、ツールを見せない（hook も同じ変数で止まる）。 */
const TOOLS = process.env.AGY_MEMORY_NO_RUN ? [] : ALL_TOOLS;

/** ツールの失敗は、エージェントが読んで直せるように結果の本文で返す。 */
function callTool(params) {
	const tool = TOOLS.find(({ definition }) => definition.name === params.name);
	if (!tool) {
		throw new RpcError(INVALID_PARAMS, `ツールが無い: ${params.name}`);
	}
	try {
		const dir = memoryDir(conversationDirectory(params._meta));
		const result = tool.run(dir, params.arguments ?? {});
		return { content: [{ type: "text", text: result }] };
	} catch (error) {
		const reason =
			error instanceof RequestError
				? error.message
				: `メモリの読み書きに失敗した: ${error.message}`;
		return { content: [{ type: "text", text: reason }], isError: true };
	}
}

const METHODS = new Map([
	["initialize", initialize],
	["ping", () => ({})],
	["tools/list", () => ({ tools: TOOLS.map(({ definition }) => definition) })],
	["tools/call", callTool],
]);

/** 1 件のメッセージを処理し、応答を返す。通知には応答しない（null を返す）。 */
function respond({ id, method, params }) {
	if (id === undefined) return null;
	const handler = METHODS.get(method);
	const reply = { jsonrpc: "2.0", id };
	if (!handler) {
		const message = `対応していないメソッド: ${method}`;
		return { ...reply, error: { code: METHOD_NOT_FOUND, message } };
	}
	try {
		return { ...reply, result: handler(params ?? {}) };
	} catch (error) {
		if (!(error instanceof RpcError)) throw error;
		return { ...reply, error: { code: error.code, message: error.message } };
	}
}

/** 標準入力の 1 行を 1 件のメッセージとして処理し続ける。入力が閉じると終わる。 */
function main() {
	readline.createInterface({ input: process.stdin }).on("line", (line) => {
		if (line.trim() === "") return;
		const response = respond(JSON.parse(line));
		if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
	});
}

module.exports = { main };
