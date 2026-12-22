// agy の PreToolUse hook。relay が起動した agy が保護パスを読もうとしたら、許可画面を出させずに拒否する。
// 拒否しないときは終了コード 1 で終える。agy はこれを hook の失敗とみなし、通常の許可判定に戻る。
// 素通しのつもりで "allow" を返すと自動許可になって権限が広がり、`{}` は agy 1.5.29 以前で拒否と扱われる。
import { relative, resolve } from "node:path";

/** relay が起動したセッションの印。この環境変数が無ければ何もしない。 */
export const RELAY_AGENT_ENV = "RELAY_AGENT";

/** hook をかけるツール名。 */
export const GUARDED_TOOL = "read_file";

/**
 * agy が auto でも読み取りの確認を出す、ワークスペース直下の名前（1.5.29 の実機で確認）。
 * 下の階層の同名ファイルと .env.example は確認が出ないため、拒否もしない（.git だけは場所を問わず拒否する）。
 */
const PROTECTED_NAME =
	/^(?:\.git|\.vscode|\.npmrc|\.netrc|\.env(?:\.(?!example$).+)?)$/;

/**
 * path が、いずれかのワークスペース直下の保護対象か、場所を問わず .git（またはその中）を指すか。
 * 元リポジトリの .git はサンドボックス内の git のために読み取りを許可しており（agy-sandbox.ts）、
 * ファイルとして開くことはここで止める。
 */
export function isProtectedRead(path: string, workspaces: string[]): boolean {
	if (path.split(/[\\/]/).includes(".git")) return true;
	return workspaces.some((root) => {
		const top = relative(root, resolve(root, path)).split(/[\\/]/)[0];
		return PROTECTED_NAME.test(top);
	});
}

/** hook の入力から判定を返す。拒否しないなら null。 */
export function guardDecision(
	input: unknown,
): { decision: "deny"; reason: string } | null {
	const data = input as {
		toolCall?: { name?: unknown; args?: { Path?: unknown } };
		workspacePaths?: unknown;
	} | null;
	const path = data?.toolCall?.args?.Path;
	const workspaces = data?.workspacePaths;
	if (data?.toolCall?.name !== GUARDED_TOOL) return null;
	if (typeof path !== "string" || !Array.isArray(workspaces)) return null;
	if (!isProtectedRead(path, workspaces.map(String))) return null;
	return {
		decision: "deny",
		reason:
			"relay: this path is protected and cannot be read as a file. For repository state run `git -C <worktree> ...` instead. If that is not possible, skip it and continue the task.",
	};
}

if (import.meta.main) {
	const decision = process.env[RELAY_AGENT_ENV]
		? guardDecision(await Bun.stdin.json())
		: null;
	if (decision) console.log(JSON.stringify(decision));
	else process.exitCode = 1;
}
