// git の呼び出しと、レビュアーに渡す差分の生成。
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

/** git を実行して標準出力を返す。allowExit に含まれない終了コードはエラーにする。 */
export function git(
	cwd: string,
	args: string[],
	allowExit: number[] = [0],
): string {
	const r = Bun.spawnSync(["git", "-C", cwd, ...args], {
		stdout: "pipe",
		stderr: "pipe",
	});
	if (!allowExit.includes(r.exitCode)) {
		throw new Error(
			`git ${args.join(" ")} が失敗: ${r.stderr.toString().trim()}`,
		);
	}
	return r.stdout.toString();
}

/** 同じリポジトリの worktree 同士で共有される、git の共通ディレクトリの絶対パス。 */
export function gitCommonDir(worktree: string): string {
	const dir = git(worktree, ["rev-parse", "--git-common-dir"]).trim();
	return resolve(worktree, dir);
}

/** ref をコミット ID に解決する。 */
export function resolveRef(cwd: string, ref: string): string {
	return git(cwd, ["rev-parse", "--verify", `${ref}^{commit}`]).trim();
}

/** base から作業ツリーまでの差分。未追跡の新規ファイルも含める。 */
export function diffFromBase(cwd: string, base: string): string {
	const tracked = git(cwd, ["diff", "--no-color", base]);
	const untracked = git(cwd, [
		"ls-files",
		"--others",
		"--exclude-standard",
		"-z",
	])
		.split("\0")
		.filter(Boolean)
		.map((file) =>
			git(cwd, ["diff", "--no-color", "--no-index", "/dev/null", file], [0, 1]),
		);
	return [tracked, ...untracked].join("");
}

/** 保護対象のファイル群の指紋。ディレクトリは中のファイルをすべて含める。 */
export function fingerprint(
	cwd: string,
	paths: string[],
): Record<string, string> {
	const out: Record<string, string> = {};
	for (const p of paths) collectHashes(cwd, p, out);
	return out;
}

function collectHashes(
	cwd: string,
	rel: string,
	out: Record<string, string>,
): void {
	const abs = join(cwd, rel);
	if (!existsSync(abs)) {
		out[rel] = "missing";
		return;
	}
	if (statSync(abs).isDirectory()) {
		for (const child of readdirSync(abs).sort())
			collectHashes(cwd, join(rel, child), out);
		return;
	}
	out[rel] = createHash("sha256").update(readFileSync(abs)).digest("hex");
}

/** 指紋を比べ、変わったパスを返す。 */
export function changedPaths(
	before: Record<string, string>,
	after: Record<string, string>,
): string[] {
	const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
	return [...keys].filter((k) => before[k] !== after[k]).sort();
}

/** 作業ツリーで変更・追加・削除されているファイルと、その中身の指紋。 */
export function dirtySnapshot(cwd: string): Record<string, string> {
	const entries = git(cwd, [
		"status",
		"--porcelain=v1",
		"-z",
		"--untracked-files=all",
	])
		.split("\0")
		.filter(Boolean);
	const files: string[] = [];
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i];
		files.push(entry.slice(3));
		// 改名・複写は次の要素が元のパスなので読み飛ばす
		if (entry[0] === "R" || entry[0] === "C") i++;
	}
	return fingerprint(cwd, files);
}

/** before から after で変わったパスのうち、dir の外にあるもの。 */
export function changedOutside(
	before: Record<string, string>,
	after: Record<string, string>,
	dir: string,
): string[] {
	const prefix = `${dir}/`;
	return changedPaths(before, after).filter(
		(p) => p !== dir && !p.startsWith(prefix),
	);
}
