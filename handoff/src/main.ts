#!/usr/bin/env bun
// 今の AI の会話を別の AI へ引き継ぎ、画面を入れ替える。AI には何も推論させない。
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { readAgy } from "./agy";
import { readClaude } from "./claude";
import { readCodex } from "./codex";
import { AGENTS, type Agent, type Transcript } from "./item";
import { locateTranscript } from "./locate";
import { findAgent, listProcesses, runningWork } from "./processes";
import {
	capture,
	closeBlock,
	type PaneProcess,
	type ProgramState,
	paneProcess,
	programStates,
	sendLine,
	splitShell,
} from "./rex";
import { connect, promptFor, save } from "./store";

const USAGE = [
	"使い方: handoff <claude|codex|agy> [オプション] [最初の依頼]",
	"  --block <ID>  引き継ぎ元のペイン（省略時は自分のペイン）",
	"  --force       動いている作業があっても続ける",
	"  --dry-run     引き継ぎの文書だけを作り、画面は変えない",
	"  --hook <ID>   会話の入力欄から呼ばれたとき、その会話の ID（AI 本体の作業中の判定を省く）",
].join("\n");

/** 動いている作業があり、確認が要るときの終了コード。 */
const NEEDS_CONFIRM = 3;
const READERS: Record<Agent, (text: string) => Transcript> = {
	claude: readClaude,
	codex: readCodex,
	agy: readAgy,
};

interface Options {
	target: Agent;
	request: string;
	block: string;
	force: boolean;
	dryRun: boolean;
	/** 入力欄から呼ばれたときの、呼び出し元の会話の ID。 */
	hook?: string;
}

function parseOptions(argv: string[]): Options | null {
	const { values, positionals } = parseArgs({
		args: argv,
		allowPositionals: true,
		options: {
			block: { type: "string" },
			force: { type: "boolean", default: false },
			"dry-run": { type: "boolean", default: false },
			hook: { type: "string" },
		},
	});
	const target = AGENTS.find((a) => a === positionals[0]);
	if (!target) return null;
	const block = values.block ?? process.env.REX_BLOCK;
	if (!block)
		throw new Error("Rex のペインの中で実行すること（REX_BLOCK が無い）");
	// rex は自分のペインがあるセッションの中だけを探すため、対象のペインに合わせる。
	process.env.REX_BLOCK = block;
	return {
		target,
		request: positionals.slice(1).join(" ").trim(),
		block,
		force: values.force,
		dryRun: values["dry-run"],
		hook: values.hook,
	};
}

/** 画面を閉じると失われるものを並べる。 */
export function warnings(
	isBusy: boolean,
	states: ProgramState[],
	work: string[],
	hook: boolean,
): string[] {
	const active = states.filter(
		(s) => s.state === "working" || s.state === "blocked",
	);
	const found: string[] = [];
	// 入力欄から呼ばれた時点では、AI 本体は必ず手が空いている。
	if (!hook && (isBusy || active.some((s) => s.id === "")))
		found.push("AI が作業中、または返事を待っている");
	for (const s of active)
		if (s.id !== "") found.push(`裏のタスク: ${s.title || s.id}`);
	for (const command of work) found.push(`プロセス: ${command}`);
	return found;
}

/** Claude Code の権限の規則で使う絶対パス（//home/… または //c/Users/…）にする。 */
function toRulePath(dir: string): string {
	return `/${dir.replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`)}`;
}

/** 起動するコマンド。bash・zsh・PowerShell のどれでも同じ意味になる書き方に限る。 */
export function launchCommand(target: Agent, path: string): string {
	const dir = path.slice(0, path.lastIndexOf("/"));
	const prompt = `'${promptFor(path)}'`;
	return {
		// --add-dir は起動のたびに信頼の確認が出るため、読み取りだけを許可する。
		claude: `claude ${prompt} --allowedTools 'Read(${toRulePath(dir)}/**)'`,
		codex: `codex ${prompt}`,
		agy: `agy --add-dir '${dir}' -i ${prompt}`,
	}[target];
}

/** 条件を満たすまで待つ。時間切れなら false を返す。 */
async function waitFor(
	check: () => boolean,
	timeoutMs: number,
): Promise<boolean> {
	const until = Date.now() + timeoutMs;
	while (Date.now() < until) {
		if (check()) return true;
		await Bun.sleep(200);
	}
	return false;
}

/** 新しいペインで相手を起動する。起動を確かめるまで、元のペインには触らない。 */
async function launch(
	options: Options,
	pane: PaneProcess,
	path: string,
): Promise<void> {
	const next = splitShell(options.block, pane.cwd);
	await waitFor(() => capture(next) !== "", 5_000);
	sendLine(next, launchCommand(options.target, path));
	const isUp = () => {
		const root = paneProcess(next)?.root;
		return (
			root !== undefined &&
			findAgent(listProcesses(), root)?.agent === options.target
		);
	};
	const started = await waitFor(isUp, 15_000);
	await Bun.sleep(1_500);
	if (!started || !isUp())
		throw new Error(
			`${options.target} の起動を確かめられない。元の画面は残してある（引き継ぎ: ${path}）`,
		);
}

async function run(options: Options): Promise<number> {
	const pane = paneProcess(options.block);
	const procs = listProcesses();
	const source = pane && findAgent(procs, pane.root);
	if (!pane || !source)
		throw new Error("このペインで動いている AI が見つからない");
	const file = locateTranscript(source.agent, source.proc, pane.cwd);
	// 裏へ移した会話には、別のペインの ID が渡ることがある。違う画面を閉じないよう、ここで止める。
	if (options.hook && !file.endsWith(`${options.hook}.jsonl`))
		throw new Error(
			"この会話を映している画面を特定できない。Rex のコマンドパレットから引き継ぐこと",
		);
	const { items, busy } = READERS[source.agent](readFileSync(file, "utf8"));
	if (items.length === 0) throw new Error("引き継ぐ会話がまだ無い");

	const found = warnings(
		busy,
		programStates(options.block),
		runningWork(procs, pane.root, source.proc, process.pid),
		options.hook !== undefined,
	);
	const list = found.map((w) => `- ${w}`);
	if (list.length > 0 && !options.force && !options.dryRun) {
		console.log(["画面を閉じると、次のものが止まる:", ...list].join("\n"));
		return NEEDS_CONFIRM;
	}
	const path = save(connect(file, items), options.request);
	if (options.dryRun) {
		console.log([path, ...list].join("\n"));
		return 0;
	}
	await launch(options, pane, path);
	closeBlock(options.block);
	return 0;
}

async function main(): Promise<number> {
	try {
		const options = parseOptions(process.argv.slice(2));
		if (options) return await run(options);
		console.error(USAGE);
	} catch (error) {
		console.error(
			`エラー: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	return 1;
}

if (import.meta.main) process.exitCode = await main();
