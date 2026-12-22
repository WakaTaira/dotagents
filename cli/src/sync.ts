// `dotagents sync [--pull]`: 手順 1〜7 を順に実行し、集計行を出す。
import type { Context } from "./context";
import { pullRepos } from "./git";
import { syncAgyGrants } from "./grants";
import { syncLinks } from "./links";
import { syncMcp } from "./mcp";
import { FatalError, Reporter } from "./report";
import { syncSettings } from "./settings";
import { buildStatusline } from "./statusline";
import { syncStyle } from "./style";

const SYNC_USAGE = "使い方: dotagents sync [--pull]";

/** sync を実行し、終了コードを返す。処理を続けられない異常（FatalError・I/O エラー等）のときだけ 1。 */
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
		syncAgyGrants(ctx, report);
		syncStyle(ctx, report);
		buildStatusline(ctx, report);
	} catch (error) {
		console.error(`エラー: ${describeError(error)}`);
		console.log(report.summary());
		return 1;
	}
	console.log(report.summary());
	return 0;
}

/**
 * 例外の診断文。FatalError は自前の文面（値を含めないよう書いている）をそのまま使う。
 * それ以外の例外はメッセージ本文に値が混じりうるため、エラーコードとパスだけを載せる。
 */
function describeError(error: unknown): string {
	if (error instanceof FatalError) return error.message;
	const { code, path } = (error ?? {}) as { code?: unknown; path?: unknown };
	const parts = [
		`code=${typeof code === "string" ? code : "UNKNOWN"}`,
		...(typeof path === "string" ? [`path=${path}`] : []),
	];
	return `処理を続けられない (${parts.join(", ")})`;
}
