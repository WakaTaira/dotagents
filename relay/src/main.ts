// 郵便係の入口。`bun <root>/pub/relay/src/main.ts <サブコマンド>` で起動する。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	activeRun,
	BODY_COMMAND,
	type Finished,
	markDelivered,
	reviseJob,
	runBody,
	runFiles,
	runJob,
	runningMessage,
	stopJob,
} from "./job";
import { closeTask, isClosed, type RunResult } from "./loop";
import { allModels, candidatesFor } from "./models";
import { NOTIFY_USAGE, runNotify } from "./notify";
import { parseUserFindings } from "./review";
import { loadTask } from "./task";

const USAGE = [
	"使い方:",
	"  relay run <task.json>   実装とレビューの往復を回し、結果を JSON で出す",
	"  relay revise <task.json> <findings.json>",
	"                          ユーザーの指摘で差し戻し、実装役の会話を再開して直させる",
	"  relay stop <task.json>  実行中の本体を止める（次の run で続きから再開する）",
	"  relay close <task.json> タスクを締める（以後は再開しない。worktree とブランチは残す）",
	"  relay models            実装役ごとのレビュアーと受入テスト作成役の候補（落とす順）を表示する",
	NOTIFY_USAGE,
].join("\n");

async function main(argv: string[]): Promise<number> {
	const [command, ...rest] = argv;
	if (command === "models") {
		for (const m of allModels()) {
			const review = candidatesFor("review", m).join(" > ");
			const heavy = candidatesFor("heavyReview", m).join(" > ");
			const accept = candidatesFor("acceptance", m).join(" > ");
			console.log(
				`${m.padEnd(9)} review: ${review}  /  heavy: ${heavy}  /  acceptance: ${accept}`,
			);
		}
		return 0;
	}
	if (command === "notify") return runNotify(rest[0]);
	if (command === "run" && rest.length === 1) {
		const task = loadTask(rest[0]);
		if (isClosed(task)) {
			console.log(`締め済み: ${task.name}`);
			return 0;
		}
		return await report(await runJob(task, resolve(rest[0])));
	}
	if (command === "revise" && rest.length === 2) {
		const task = loadTask(rest[0]);
		const findings = parseUserFindings(
			JSON.parse(readFileSync(rest[1], "utf8")),
		);
		try {
			return await report(await reviseJob(task, resolve(rest[0]), findings));
		} catch (error) {
			// 締めたタスク・未完了の差し戻しなど、受け付けられない差し戻しは終了コード 1 で返す
			console.error((error as Error).message);
			return 1;
		}
	}
	if (command === BODY_COMMAND && rest.length === 2) {
		const task = loadTask(rest[0]);
		await runBody(task, runFiles(task, rest[1]));
		return 0;
	}
	if (command === "stop" && rest.length === 1) {
		const task = loadTask(rest[0]);
		const stopped = stopJob(task);
		console.log(
			stopped ? `止めた: ${task.name}` : `実行中ではない: ${task.name}`,
		);
		return 0;
	}
	if (command === "close" && rest.length === 1) {
		const task = loadTask(rest[0]);
		if (activeRun(task)) {
			console.error(runningMessage(task));
			return 1;
		}
		closeTask(task);
		console.log(`締めた: ${task.name}`);
		return 0;
	}
	console.error(USAGE);
	return command === "help" || command === "--help" ? 0 : 1;
}

/**
 * 結果の JSON を最終行に出し、終了コードを返す（合意・受入テストのみは 0、上限・詰まり・中断は 2）。
 * 受け付けられなかった実行は、理由を標準エラーに出して 1 を返す。
 */
async function report({ files, output }: Finished): Promise<number> {
	if ("error" in output) {
		console.error(output.error);
		return 1;
	}
	await printLine(JSON.stringify(output.result));
	markDelivered(files);
	return exitCodeOf(output.result);
}

/** 標準出力に 1 行出す。相手が消えていて書けなければエラーにし、渡し終えたことにしない。 */
function printLine(line: string): Promise<void> {
	return new Promise((done, fail) => {
		process.stdout.write(`${line}\n`, (error) =>
			error ? fail(error) : done(),
		);
	});
}

function exitCodeOf(result: RunResult): number {
	switch (result.outcome) {
		case "agreed":
		case "acceptance_only":
			return 0;
		case "max_rounds":
		case "blocked":
		case "failed":
			return 2;
	}
}

process.exitCode = await main(process.argv.slice(2));
