// `dotagents sync [--pull]`: 手順 1〜6 を順に実行し、集計行を出す。
import type { Context } from "./context";
import { pullRepos } from "./git";
import { syncLinks } from "./links";
import { syncMcp } from "./mcp";
import { FatalError, Reporter } from "./report";
import { syncSettings } from "./settings";
import { buildStatusline } from "./statusline";
import { syncStyle } from "./style";

const SYNC_USAGE = "使い方: dotagents sync [--pull]";

/** sync を実行し、終了コードを返す。処理を続けられない異常のときだけ 1。 */
export function runSync(ctx: Context, args: string[]): number {
	const pull = args.includes("--pull");
	if (args.some((arg) => arg !== "--pull")) {
		console.error(SYNC_USAGE);
		return 1;
	}
	const report = new Reporter();
	try {
		if (pull) pullRepos(ctx, report);
		syncLinks(ctx, report);
		syncSettings(ctx, report);
		syncMcp(ctx, report);
		syncStyle(ctx, report);
		buildStatusline(ctx, report);
	} catch (error) {
		if (!(error instanceof FatalError)) throw error;
		console.error(`エラー: ${error.message}`);
		console.log(report.summary());
		return 1;
	}
	console.log(report.summary());
	return 0;
}
