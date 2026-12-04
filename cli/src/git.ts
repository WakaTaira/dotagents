// sync --pull の手順 1: private の pull と pub の submodule update。失敗はすべて警告に留める。
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "./context";
import type { Reporter } from "./report";

interface GitResult {
	ok: boolean;
	stdout: string;
	stderr: string;
}

/** private を pull し、pub を superproject のピンへ追従させる。 */
export function pullRepos(ctx: Context, report: Reporter): void {
	const git = Bun.which("git");
	if (git === null) {
		report.warn("git が無いため pull を飛ばす");
		return;
	}
	if (!existsSync(join(ctx.root, ".git"))) {
		report.warn(`${ctx.root} は git repo ではないため pull を飛ばす`);
		return;
	}
	pullIfClean(git, ctx.root, report);
	updateSubmodule(git, ctx, report);
}

/** dirty なら pull を飛ばして警告する。そうでなければ fast-forward のみで pull する。 */
function pullIfClean(git: string, root: string, report: Reporter): void {
	const status = runGit(git, root, ["status", "--porcelain"]);
	if (!status.ok) {
		report.warn(`${root} の git status が失敗したため pull を飛ばす`);
		return;
	}
	if (status.stdout.trim() !== "") {
		report.warn(`${root} に未コミットの変更があるため pull を飛ばす`);
		return;
	}
	const before = head(git, root);
	const pull = runGit(git, root, ["pull", "--ff-only"]);
	if (!pull.ok) {
		report.warn(
			`${root} の git pull --ff-only が失敗した: ${firstLine(pull.stderr)}`,
		);
		return;
	}
	const after = head(git, root);
	if (before !== after) report.change(`PULL: ${root} を ${after} に更新`);
}

/** pub を superproject のピンへ揃える。 */
function updateSubmodule(git: string, ctx: Context, report: Reporter): void {
	const before = head(git, ctx.pub);
	const result = runGit(git, ctx.root, [
		"submodule",
		"update",
		"--init",
		"--",
		"pub",
	]);
	if (!result.ok) {
		report.warn(
			`pub の git submodule update が失敗した: ${firstLine(result.stderr)}`,
		);
		return;
	}
	const after = head(git, ctx.pub);
	if (before !== after)
		report.change(`SUBMODULE: ${ctx.pub} を ${after} に更新`);
}

/** HEAD のコミット。取れなければ null。 */
function head(git: string, dir: string): string | null {
	if (!existsSync(dir)) return null;
	const result = runGit(git, dir, ["rev-parse", "HEAD"]);
	return result.ok ? result.stdout.trim() : null;
}

/**
 * git を実行する。定期実行で認証の入力待ちに入らないよう、端末からの入力を求めさせない。
 */
function runGit(git: string, cwd: string, args: string[]): GitResult {
	const proc = Bun.spawnSync({
		cmd: [git, ...args],
		cwd,
		env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	return {
		ok: proc.exitCode === 0,
		stdout: proc.stdout.toString(),
		stderr: proc.stderr.toString(),
	};
}

function firstLine(text: string): string {
	return text.trim().split(/\r?\n/, 1)[0] || "（出力なし）";
}
