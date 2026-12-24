// エージェント（Claude Code / agy）の起動、起動直後の確認画面の処理、手紙の受け渡し。
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { GUARDED_TOOL, RELAY_AGENT_ENV } from "./agy-guard";
import { modelId, vendorOf } from "./models";
import {
	capture,
	type Launch,
	type Pane,
	type StatusWatcher,
	sendKeys,
	sendLine,
} from "./rex";

/** 会話の続きを扱う指定。resume は再開する会話 ID、newId は新規に使う会話 ID（Claude のみ）。 */
export interface Conversation {
	resume?: string;
	newId?: string;
}

/** relay の agy セッションで読み込まないグローバルルール一覧。 */
export const RELAY_EXCLUDED_AGY_RULES = ["output-style.md"] as const;

/**
 * stateRoot/.agents/rules.json を用意し、relay 起動時に agy が口調のルールを読まないようにする。
 * agy は --add-dir で渡したフォルダ配下の .agents/rules.json の exclude をグローバルルールへも適用する。
 */
export function ensureAgyRulesExclude(stateRoot: string): void {
	writeAgyConfig(stateRoot, "rules.json", {
		exclude: [...RELAY_EXCLUDED_AGY_RULES],
	});
}

/**
 * stateRoot/.agents/hooks.json を用意し、relay が起動した agy が保護パスを読もうとしたら画面を出さずに拒否させる。
 * --add-dir で渡したフォルダの hooks.json はそのセッションだけに効くため、普段使う agy には影響しない。
 */
export function ensureAgyGuard(stateRoot: string): void {
	const script = join(import.meta.dir, "agy-guard.ts");
	writeAgyConfig(stateRoot, "hooks.json", {
		"relay-guard": {
			PreToolUse: [
				{
					matcher: GUARDED_TOOL,
					hooks: [
						{
							type: "command",
							command: `${shellQuote(process.execPath)} ${shellQuote(script)}`,
							timeout: 10,
						},
					],
				},
			],
		},
	});
}

function shellQuote(text: string): string {
	return `'${text.replaceAll("'", "'\\''")}'`;
}

/** stateRoot/.agents に agy の設定ファイルを書く。中身が同じなら触らない。 */
function writeAgyConfig(stateRoot: string, name: string, value: unknown): void {
	const dir = join(stateRoot, ".agents");
	const path = join(dir, name);
	const content = `${JSON.stringify(value, null, 2)}\n`;
	if (existsSync(path) && readFileSync(path, "utf8") === content) return;
	mkdirSync(dir, { recursive: true });
	writeFileSync(path, content);
}

/**
 * モデルに合わせた起動コマンド。口調と自動メモリは外す。
 * AGY_MEMORY_NO_RUN は、共有メモリの索引を差し込む hook と、読み書きする MCP サーバーの両方を止める。
 * CLAUDE_CODE_DISABLE_TERMINAL_TITLE は付けない（Rex への working / done の通知まで止まり、完了を検出できなくなる）。
 * agyGrants は agy のセッション限定の許可ルールで、--settings で渡すため保存されない。
 * resume があれば再開の引数を付け、newId は無視する。agy は起動時に ID を指定できないため newId を使わない。
 */
export function launchFor(
	model: string,
	stateRoot: string,
	conversation: Conversation = {},
	agyGrants: string[] = [],
): Launch {
	const id = modelId(model);
	if (vendorOf(model) === "claude") {
		return {
			argv: [
				"claude",
				"--model",
				id,
				"--add-dir",
				stateRoot,
				"--permission-mode",
				"auto",
				"--settings",
				JSON.stringify({ outputStyle: "default", autoMemoryEnabled: false }),
				...claudeConversationArgs(conversation),
			],
			env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
		};
	}
	return {
		argv: [
			"agy",
			"--model",
			id,
			"--add-dir",
			stateRoot,
			"--mode",
			"auto",
			"--settings",
			JSON.stringify({ permissions: { allow: agyGrants } }),
			...(conversation.resume ? ["--conversation", conversation.resume] : []),
		],
		env: { AGY_MEMORY_NO_RUN: "1", [RELAY_AGENT_ENV]: "1" },
	};
}

function claudeConversationArgs(c: Conversation): string[] {
	if (c.resume) return ["--resume", c.resume];
	if (c.newId) return ["--session-id", c.newId];
	return [];
}

/** agy の会話記録の置き場所。 */
export function agyBrainRoot(): string {
	return join(homedir(), ".gemini", "antigravity-cli", "brain");
}

const AGY_TRANSCRIPTS = ["transcript_full.jsonl", "transcript.jsonl"];

/**
 * agy の会話記録から、inPath（初回の依頼の絶対パス）を含む会話の ID を探す。
 * 複数当たれば最も新しく更新されたものを採る。見つからなければ null。
 */
export function findAgyConversation(
	inPath: string,
	brainRoot: string = agyBrainRoot(),
): string | null {
	if (!existsSync(brainRoot)) return null;
	let best: { id: string; mtime: number } | null = null;
	for (const id of readdirSync(brainRoot)) {
		const mtime = matchingTranscriptMtime(join(brainRoot, id), inPath);
		if (mtime !== null && (!best || mtime > best.mtime)) best = { id, mtime };
	}
	return best?.id ?? null;
}

/**
 * 会話の記録が inPath を含めば、その更新時刻を返す。含まない・読めないなら null。
 * brain は他の agy の会話と共有のため、読む間に消えたものは黙って飛ばす。
 */
function matchingTranscriptMtime(
	conversationDir: string,
	inPath: string,
): number | null {
	try {
		const transcript = agyTranscript(conversationDir);
		if (!transcript || !readFileSync(transcript, "utf8").includes(inPath))
			return null;
		return statSync(transcript).mtimeMs;
	} catch {
		return null;
	}
}

/** 会話ディレクトリの記録ファイル（transcript_full.jsonl を優先）。無ければ null。 */
function agyTranscript(conversationDir: string): string | null {
	const logs = join(conversationDir, ".system_generated", "logs");
	for (const name of AGY_TRANSCRIPTS) {
		const path = join(logs, name);
		if (existsSync(path) && statSync(path).isFile()) return path;
	}
	return null;
}

/** 起動直後に出る確認画面と、その通し方。上から順に照合する。 */
const DIALOGS: { match: RegExp; keys: string[] }[] = [
	// Claude: --add-dir の信頼確認（既定の選択が「No」）
	{ match: /Yes, add it/, keys: ["down", "enter"] },
	// Claude: フォルダの信頼確認（既定の選択が「No, exit」）
	{ match: /❯ No, exit/, keys: ["down", "enter"] },
	// agy: フォルダの信頼確認（既定の選択が「Yes」）
	{ match: /> Yes, I trust this folder/, keys: ["enter"] },
	// 不定期のお知らせ画面
	{ match: /Esc to close/, keys: ["escape"] },
];

/** 入力を受け付ける状態の目印。Claude はフッター、agy はショートカット案内。 */
const READY = /shift\+tab to cycle|\? for shortcuts/;

/** 会話の再開に失敗したときの画面の目印。待ち切らずに失敗として扱う。 */
const LAUNCH_ERROR =
	/No conversation found|conversation (?:was )?not found|could not (?:resume|find conversation)/i;

const POLL_MS = 1000;
const READY_TIMEOUT_MS = 120_000;

/** 確認画面を通し、入力を受け付ける状態になるまで待つ。 */
export async function waitReady(pane: Pane): Promise<void> {
	const deadline = Date.now() + READY_TIMEOUT_MS;
	while (Date.now() < deadline) {
		const screen = tail(capture(pane), 30);
		const dialog = DIALOGS.find((d) => d.match.test(screen));
		if (dialog) {
			sendKeys(pane, ...dialog.keys);
			await Bun.sleep(POLL_MS * 2);
			continue;
		}
		if (READY.test(screen)) return;
		if (LAUNCH_ERROR.test(screen))
			throw new AgentError("起動時にエラーが出た", capture(pane));
		await Bun.sleep(POLL_MS);
	}
	throw new AgentError(
		`起動が終わらない（${READY_TIMEOUT_MS / 1000} 秒）`,
		capture(pane),
	);
}

function tail(text: string, lines: number): string {
	return text.split("\n").slice(-lines).join("\n");
}

export class AgentError extends Error {
	constructor(
		message: string,
		readonly screen: string,
	) {
		super(message);
	}
}

/** 許可・質問・認証の画面で止まった失敗。郵便係は代わりに答えない。 */
export class BlockedError extends AgentError {}

/** rex send で流す 1 行。長い指示はすべて in.md に書く。 */
export function letterLine(inPath: string, outPath: string): string {
	return `Read ${inPath} and do exactly what it says. Write your result to ${outPath}. Then reply only "DONE" and stop.`;
}

/**
 * in.md を書いて 1 行で知らせ、done を待って out.md を読む。
 * done で out.md が無ければ 1 回だけ催促する。それでも無ければ AgentError。
 */
export async function ask(
	pane: Pane,
	watcher: StatusWatcher,
	inPath: string,
	outPath: string,
	body: string,
	timeoutMs: number,
): Promise<string> {
	writeFileSync(inPath, body);
	rmSync(outPath, { force: true });
	const prompts = [
		letterLine(inPath, outPath),
		`You stopped without writing ${outPath}. Write it now as instructed in ${inPath}, then reply only "DONE".`,
	];
	for (const prompt of prompts) {
		await sendAndWait(pane, watcher, prompt, timeoutMs);
		const out = readIfPresent(outPath);
		if (out !== null) return out;
	}
	throw new AgentError(`${outPath} が書かれなかった`, capture(pane));
}

/** ペインに追いの指示を出して out.md を書き直させる（パースできなかったとき用）。 */
export async function askAgain(
	pane: Pane,
	watcher: StatusWatcher,
	outPath: string,
	instruction: string,
	timeoutMs: number,
): Promise<string> {
	rmSync(outPath, { force: true });
	await sendAndWait(
		pane,
		watcher,
		`${instruction} Rewrite ${outPath}, then reply only "DONE".`,
		timeoutMs,
	);
	const out = readIfPresent(outPath);
	if (out === null)
		throw new AgentError(`${outPath} が書き直されなかった`, capture(pane));
	return out;
}

/** 1 行送って done を待つ。通知が来ない・確認画面で止まった・終わらないときは画面を添えて AgentError。 */
async function sendAndWait(
	pane: Pane,
	watcher: StatusWatcher,
	line: string,
	timeoutMs: number,
): Promise<void> {
	const done = watcher.waitDone(pane.block, { timeoutMs });
	sendLine(pane, line);
	const result = await done;
	if (result.kind === "blocked") {
		throw new BlockedError(
			`確認画面で止まった（${result.reason}）`,
			capture(pane),
		);
	}
	if (result.kind === "silent") {
		throw new AgentError(
			"送信後に作業開始（working）の通知が来ない",
			capture(pane),
		);
	}
	if (result.kind === "timeout") {
		throw new AgentError(
			`応答が ${timeoutMs / 60000} 分で終わらない`,
			capture(pane),
		);
	}
}

function readIfPresent(path: string): string | null {
	if (!existsSync(path)) return null;
	const text = readFileSync(path, "utf8");
	return text.trim() === "" ? null : text;
}

/**
 * クォータ切れ・利用制限らしい画面の目印。CLI の文言は版で変わるため、緩く拾う。
 * 判定は記録のためだけに使い、どの失敗でも次の候補へ落とす点は変わらない。
 */
const QUOTA_HINT =
	/usage limit|limit reached|hit your .*limit|quota|rate.?limit|resource.?exhausted|out of credits|resets? (at|in)/i;

/** 失敗の理由を、クォータ切れかどうかを添えて 1 行にする。 */
export function describeFailure(error: AgentError): string {
	if (error instanceof BlockedError) return error.message;
	const quota = QUOTA_HINT.test(tail(error.screen, 40));
	return quota
		? `クォータ切れ・利用制限の可能性（${error.message}）`
		: error.message;
}
