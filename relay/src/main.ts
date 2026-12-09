// 郵便係の入口。`bun <root>/pub/relay/src/main.ts <サブコマンド>` で起動する。
import { readFileSync } from "node:fs";
import {
	closeTask,
	isClosed,
	type RunResult,
	reviseTask,
	runTask,
} from "./loop";
import { allModels, candidatesFor } from "./models";
import { NOTIFY_USAGE, runNotify } from "./notify";
import { parseUserFindings } from "./review";
import { loadTask } from "./task";

const USAGE = [
	"使い方:",
	"  relay run <task.json>   実装とレビューの往復を回し、結果を JSON で出す",
	"  relay revise <task.json> <findings.json>",
	"                          ユーザーの指摘で差し戻し、実装役の会話を再開して直させる",
	"  relay close <task.json> タスクを締める（以後は再開しない。worktree とブランチは残す）",
	"  relay models            実装役ごとのレビュアーと受入テスト作成役の候補（落とす順）を表示する",
	NOTIFY_USAGE,
].join("\n");

async function main(argv: string[]): Promise<number> {
	const [command, ...rest] = argv;
	if (command === "models") {
		for (const m of allModels()) {
			const review = candidatesFor("review", m).join(" > ");
			const accept = candidatesFor("acceptance", m).join(" > ");
			console.log(`${m.padEnd(9)} review: ${review}  /  acceptance: ${accept}`);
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
		return report(await runTask(task));
	}
	if (command === "revise" && rest.length === 2) {
		const task = loadTask(rest[0]);
		const findings = parseUserFindings(
			JSON.parse(readFileSync(rest[1], "utf8")),
		);
		try {
			return report(await reviseTask(task, findings));
		} catch (error) {
			// 締めたタスク・未完了の差し戻しなど、受け付けられない差し戻しは終了コード 1 で返す
			console.error((error as Error).message);
			return 1;
		}
	}
	if (command === "close" && rest.length === 1) {
		const task = loadTask(rest[0]);
		closeTask(task);
		console.log(`締めた: ${task.name}`);
		return 0;
	}
	console.error(USAGE);
	return command === "help" || command === "--help" ? 0 : 1;
}

/** 結果の JSON を最終行に出し、終了コードを返す（合意・受入テストのみは 0、上限・詰まり・中断は 2）。 */
function report(result: RunResult): number {
	console.log(JSON.stringify(result));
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
