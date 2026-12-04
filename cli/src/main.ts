// dotagents の入口。`bun <root>/pub/cli/src/main.ts <サブコマンド>` で起動する。
import { loadContext } from "./context";
import { FatalError } from "./report";
import { runStyleCommand } from "./style";
import { runSync } from "./sync";

const USAGE = [
	"使い方:",
	"  dotagents sync [--pull]",
	"  dotagents style list | current | use <id|none>",
].join("\n");

/** サブコマンドを振り分け、終了コードを返す。 */
function main(argv: string[]): number {
	const [command, ...rest] = argv;
	if (command === "help" || command === "--help" || command === "-h") {
		console.log(USAGE);
		return 0;
	}
	if (command !== "sync" && command !== "style") {
		console.error(USAGE);
		return 1;
	}
	try {
		const ctx = loadContext();
		return command === "sync" ? runSync(ctx, rest) : runStyleCommand(ctx, rest);
	} catch (error) {
		if (!(error instanceof FatalError)) throw error;
		console.error(`エラー: ${error.message}`);
		return 1;
	}
}

process.exitCode = main(process.argv.slice(2));
