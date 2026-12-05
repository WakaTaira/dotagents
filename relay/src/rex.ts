// Rex の CLI の薄い包み。郵便係はこれだけを使ってエージェントのペインを操作する。

export interface Pane {
	session: string;
	window: string;
	block: string;
}

export interface Launch {
	argv: string[];
	env: Record<string, string>;
}

/** rex を実行して標準出力を返す。失敗はエラーにする。 */
function rex(args: string[]): string {
	const r = Bun.spawnSync(["rex", ...args], { stdout: "pipe", stderr: "pipe" });
	if (r.exitCode !== 0) {
		throw new Error(
			`rex ${args.slice(0, 2).join(" ")} が失敗: ${r.stderr.toString().trim()}`,
		);
	}
	return r.stdout.toString();
}

function envArgs(env: Record<string, string>): string[] {
	return Object.entries(env).flatMap(([k, v]) => ["--env", `${k}=${v}`]);
}

/** 同じラベルのセッションがあれば ID を返す。 */
export function findSession(label: string): string | null {
	const data = JSON.parse(rex(["ls", "--json"])) as {
		sessions: { session_id: string; label: string }[];
	};
	return data.sessions.find((s) => s.label === label)?.session_id ?? null;
}

/** 専用セッションを作り、最初のペインでコマンドを起動する。一覧の末尾に送る。 */
export function newSession(
	label: string,
	windowLabel: string,
	cwd: string,
	launch: Launch,
): Pane {
	const out = JSON.parse(
		rex([
			"new",
			label,
			"--window",
			windowLabel,
			"--cwd",
			cwd,
			...envArgs(launch.env),
			"--json",
			"--",
			...launch.argv,
		]),
	) as {
		session_id: string;
		initial_windows: { window_id: string; block_ids: string[] }[];
	};
	const first = out.initial_windows[0];
	rex(["session", "move", out.session_id, "--index", "999"]);
	return {
		session: out.session_id,
		window: first.window_id,
		block: first.block_ids[0],
	};
}

/** 既存セッションに新しいウィンドウ（タブ）を開いてコマンドを起動する。 */
export function openPane(
	session: string,
	windowLabel: string,
	cwd: string,
	launch: Launch,
): Pane {
	const out = JSON.parse(
		rex([
			"run",
			"-s",
			session,
			"--focus=false",
			"--cwd",
			cwd,
			...envArgs(launch.env),
			"--json",
			"--",
			...launch.argv,
		]),
	) as { window_id: string; block_ids: string[] };
	rex(["window", "rename", "-s", session, out.window_id, windowLabel]);
	return { session, window: out.window_id, block: out.block_ids[0] };
}

/** 1 行を送って Enter を押す。 */
export function sendLine(pane: Pane, text: string): void {
	rex(["send", "-b", pane.block, text]);
	rex(["send-key", "-b", pane.block, "enter"]);
}

export function sendKeys(pane: Pane, ...keys: string[]): void {
	for (const key of keys) rex(["send-key", "-b", pane.block, key]);
}

/** 画面とスクロールバックを文字で取る。 */
export function capture(pane: Pane): string {
	return rex(["capture", "-b", pane.block, "--trim"]);
}

export function closePane(pane: Pane): void {
	rex(["block", "close", pane.block]);
}

export function killSession(session: string): void {
	rex(["kill", session]);
}

/** 実行中のプログラムが報告する状態（Claude Code / agy は working / done を出す）。 */
type StateListener = (state: string) => void;

/** 待ち合わせの結果。silent は送ってから一度も working が来なかったこと。 */
export type WaitResult = "done" | "timeout" | "silent";

/**
 * セッションのイベントを流し続け、ブロックごとの状態の変化を待ち合わせる。
 * 待ち合わせは送信より前に登録すること（done を取りこぼさないため）。
 */
export class StatusWatcher {
	private readonly proc: ReturnType<typeof Bun.spawn>;
	private readonly listeners = new Map<string, Set<StateListener>>();

	constructor(session: string) {
		this.proc = Bun.spawn(["rex", "events", "-s", session, "--json"], {
			stdout: "pipe",
			stderr: "ignore",
		});
		void this.pump();
	}

	/**
	 * block が working を経て done になるまで待つ。
	 * working を挟まない done（起動直後の通知など）は送った手紙の完了ではないので無視する。
	 * startMs 以内に working が来なければ "silent"（状態の通知が届いていない）を返し、黙って待ち続けない。
	 */
	waitDone(
		block: string,
		timeoutMs: number,
		startMs = 120_000,
	): Promise<WaitResult> {
		return new Promise((resolveWait) => {
			const timer = setTimeout(() => finish("timeout"), timeoutMs);
			const startTimer = setTimeout(() => finish("silent"), startMs);
			let sawWorking = false;
			const listener: StateListener = (state) => {
				if (state === "working") {
					sawWorking = true;
					clearTimeout(startTimer);
				} else if (state === "done" && sawWorking) finish("done");
			};
			const finish = (result: WaitResult) => {
				clearTimeout(timer);
				clearTimeout(startTimer);
				this.listeners.get(block)?.delete(listener);
				resolveWait(result);
			};
			if (!this.listeners.has(block)) this.listeners.set(block, new Set());
			this.listeners.get(block)?.add(listener);
		});
	}

	close(): void {
		this.proc.kill();
	}

	private async pump(): Promise<void> {
		const decoder = new TextDecoder();
		let buffer = "";
		const stdout = this.proc.stdout as ReadableStream<Uint8Array>;
		for await (const chunk of stdout) {
			buffer += decoder.decode(chunk, { stream: true });
			let nl = buffer.indexOf("\n");
			while (nl >= 0) {
				this.dispatch(buffer.slice(0, nl));
				buffer = buffer.slice(nl + 1);
				nl = buffer.indexOf("\n");
			}
		}
	}

	private dispatch(line: string): void {
		const event = parseStatusEvent(line);
		if (!event) return;
		for (const listener of [...(this.listeners.get(event.block) ?? [])])
			listener(event.state);
	}
}

/** rex events の 1 行から、program_status_changed のブロックと状態を取り出す。 */
export function parseStatusEvent(
	line: string,
): { block: string; state: string } | null {
	try {
		const data = JSON.parse(line);
		const inner = data?.payload?.event;
		if (inner?.type !== "block_event") return null;
		const p = inner.payload;
		if (p?.name !== "program_status_changed") return null;
		const state = p.payload?.record?.state;
		if (typeof p.block_id !== "string" || typeof state !== "string")
			return null;
		return { block: p.block_id, state };
	} catch {
		return null;
	}
}
