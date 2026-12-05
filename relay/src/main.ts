// 郵便係の入口。`bun <root>/pub/relay/src/main.ts <サブコマンド>` で起動する。
import { runTask } from "./loop";
import { allModels, pickReviewer } from "./models";
import { loadTask } from "./task";

const USAGE = [
	"使い方:",
	"  relay run <task.json>   実装とレビューの往復を回し、結果を JSON で出す",
	"  relay models            実装役ごとのレビュアーの対応を表示する",
].join("\n");

async function main(argv: string[]): Promise<number> {
	const [command, ...rest] = argv;
	if (command === "models") {
		for (const m of allModels())
			console.log(`${m.padEnd(9)} -> ${pickReviewer(m)}`);
		return 0;
	}
	if (command === "run" && rest.length === 1) {
		const result = await runTask(loadTask(rest[0]));
		console.log(JSON.stringify(result));
		return result.outcome === "agreed" ? 0 : 2;
	}
	console.error(USAGE);
	return command === "help" || command === "--help" ? 0 : 1;
}

process.exitCode = await main(process.argv.slice(2));
