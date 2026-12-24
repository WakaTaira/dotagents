// 共有メモリのテストの共通部。一時フォルダの用意と、実際の実行環境である node での起動を担う。
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const PUB_ROOT = resolve(import.meta.dir, "../..");

const created: string[] = [];

/** 一時フォルダを作る。cleanUp でまとめて消す。 */
export function tempDir(): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "shared-memory-")));
	created.push(dir);
	return dir;
}

export function cleanUp(): void {
	for (const dir of created.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** コマンドを、実機の設定が混ざらない環境変数で実行し、標準出力を返す。 */
export function run(
	cmd: string[],
	options: { cwd?: string; env?: Record<string, string>; stdin?: string } = {},
): string {
	const proc = Bun.spawnSync({
		cmd,
		cwd: options.cwd,
		env: { PATH: process.env.PATH ?? "", ...options.env },
		stdin: Buffer.from(options.stdin ?? ""),
		stdout: "pipe",
		stderr: "pipe",
	});
	if (proc.exitCode !== 0) {
		throw new Error(`${cmd.join(" ")} が失敗した: ${proc.stderr.toString()}`);
	}
	return proc.stdout.toString();
}

/** 利用者の設定に左右されない git。 */
export function git(cwd: string, ...args: string[]): void {
	const identity = { NAME: "test", EMAIL: "test@example.invalid" };
	const env: Record<string, string> = {
		HOME: cwd,
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_NOSYSTEM: "1",
	};
	for (const [key, value] of Object.entries(identity)) {
		env[`GIT_AUTHOR_${key}`] = value;
		env[`GIT_COMMITTER_${key}`] = value;
	}
	run(["git", "-c", "protocol.file.allow=always", ...args], { cwd, env });
}
