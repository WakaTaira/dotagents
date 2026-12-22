// agy のサンドボックスの中で git と基本コマンドを動かすための、セッション限定の読み取り許可。
// サンドボックスの外での実行（BypassSandbox）を減らすためのもので、書き込みは許可しない。
import { existsSync } from "node:fs";
import { relative } from "node:path";
import { gitCommonDir } from "./git";

/** NixOS で要る場所。agy が自分でマウントしないため、無いと起動できない（google-antigravity/antigravity-cli#1753）。 */
const NIX_PATHS = ["/nix/store", "/run/current-system"];

/** worktree で作業する agy に渡す許可ルールの一覧。 */
export function agySandboxGrants(worktree: string): string[] {
	const paths = NIX_PATHS.filter((path) => existsSync(path));
	const common = gitCommonDir(worktree);
	// リンクされた worktree の git は、作業フォルダの外にある元リポジトリの .git を読む。
	if (relative(worktree, common).startsWith("..")) paths.push(common);
	return paths.map((path) => `read_file(${path})`);
}
