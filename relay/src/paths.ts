// 郵便受けと台帳の置き場所。すべてリポジトリの外（~/.local/state/relay）に置く。
import { homedir } from "node:os";
import { join } from "node:path";

/** 郵便受け全体の根。XDG_STATE_HOME があればそれに従う。 */
export function stateRoot(): string {
	const base = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
	return join(base, "relay");
}

/** 1 タスク分の郵便受けの場所。 */
export interface TaskPaths {
	root: string;
	repoDir: string;
	taskDir: string;
	ledger: string;
	result: string;
}

export function taskPaths(repoKey: string, taskName: string): TaskPaths {
	const root = stateRoot();
	const repoDir = join(root, repoKey);
	const taskDir = join(repoDir, taskName);
	return {
		root,
		repoDir,
		taskDir,
		ledger: join(repoDir, "ledger.sqlite"),
		result: join(taskDir, "result.md"),
	};
}

/** ラウンドごとのディレクトリ。r0 は最初の実装。 */
export function roundDir(paths: TaskPaths, round: number): string {
	return join(paths.taskDir, `r${round}`);
}
