// Rex の CLI の薄い包み。
function rex(args: string[]): string {
	const r = Bun.spawnSync(["rex", ...args], {
		stdout: "pipe",
		stderr: "pipe",
		env: process.env,
	});
	if (r.exitCode !== 0)
		throw new Error(
			`rex ${args.slice(0, 2).join(" ")} が失敗: ${r.stderr.toString().trim()}`,
		);
	return r.stdout.toString();
}

export interface PaneProcess {
	/** ペインの根元のプロセス（通常はシェル）。 */
	root: number;
	/** 前面のプログラムの作業フォルダ。 */
	cwd: string;
}

export function paneProcess(block: string): PaneProcess | null {
	const p = JSON.parse(rex(["block", "call", "-b", block, "process"]));
	if (!p.child) return null;
	return { root: p.child.pid, cwd: p.foreground?.cwd ?? p.child.cwd };
}

export interface ProgramState {
	/** AI 本体の状態なら空文字、裏のタスクならその ID。 */
	id: string;
	state: string;
	title: string;
}

export function programStates(block: string): ProgramState[] {
	const { records } = JSON.parse(
		rex(["block", "call", "-b", block, "program_status"]),
	);
	return (records ?? []).map(
		(r: { id?: string; state: string; title?: string; msg?: string }) => ({
			id: r.id ?? "",
			state: r.state,
			title: r.title ?? r.msg ?? "",
		}),
	);
}

/** 隣にシェルのペインを開き、フォーカスを移す。 */
export function splitShell(block: string, cwd: string): string {
	const out = JSON.parse(rex(["split", "-b", block, "-c", cwd, "--json"]));
	return out.block_ids[0];
}

export function capture(block: string): string {
	return rex(["capture", "-b", block, "--trim"]).trim();
}

export function sendLine(block: string, text: string): void {
	rex(["send", "-b", block, text]);
	rex(["send-key", "-b", block, "enter"]);
}

export function closeBlock(block: string): void {
	rex(["block", "close", block]);
}
