// git の呼び出しと、レビュアーに渡す差分の生成。
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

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
