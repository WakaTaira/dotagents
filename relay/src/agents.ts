// エージェント（Claude Code / agy）の起動、起動直後の確認画面の処理、手紙の受け渡し。
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { modelId, vendorOf } from "./models";
import {
	capture,
	type Launch,
	type Pane,
	type StatusWatcher,
	sendKeys,
	sendLine,
} from "./rex";

/**
 * モデルに合わせた起動コマンド。口調は外す。
 * CLAUDE_CODE_DISABLE_TERMINAL_TITLE は付けない（Rex への working / done の通知まで止まり、完了を検出できなくなる）。
 */
export function launchFor(model: string, stateRoot: string): Launch {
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
				JSON.stringify({ outputStyle: "default" }),
			],
			env: {},
		};
	}
	return {
		argv: ["agy", "--model", id, "--add-dir", stateRoot, "--mode", "auto"],
		env: {},
	};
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

/** 1 行送って done を待つ。通知が来ない・終わらないときは画面を添えて AgentError。 */
async function sendAndWait(
	pane: Pane,
	watcher: StatusWatcher,
	line: string,
	timeoutMs: number,
): Promise<void> {
	const done = watcher.waitDone(pane.block, timeoutMs);
	sendLine(pane, line);
	const result = await done;
	if (result === "silent") {
		throw new AgentError(
			"送信後に作業開始（working）の通知が来ない",
			capture(pane),
		);
	}
	if (result === "timeout") {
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
	const quota = QUOTA_HINT.test(tail(error.screen, 40));
	return quota
		? `クォータ切れ・利用制限の可能性（${error.message}）`
		: error.message;
}
