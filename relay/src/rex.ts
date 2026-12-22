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

/** 実行中のプログラムが報告する状態（Claude Code / agy は working / done / blocked を出す）。 */
export interface StatusEvent {
	block: string;
	state: string;
	/** 状態の記録の ID。プログラム自身の記録は空文字。 */
	id: string;
	/** blocked の種類（permission / question / auth）。 */
	kind?: string;
	msg?: string;
}

type StateListener = (event: StatusEvent) => void;

/**
 * 待ち合わせの結果。
 * silent は送ってから一度も working が来なかったこと、blocked は許可・質問・認証の画面で止まったこと。
 */
export type WaitResult =
	| { kind: "done" | "timeout" | "silent" }
	| { kind: "blocked"; reason: string };

/** 待ち合わせの時間の設定。 */
export interface WaitLimits {
	/** 応答全体の制限時間。 */
	timeoutMs: number;
	/** この時間内に working が来なければ silent とする。 */
	startMs?: number;
	/** blocked がこの時間続いたら止まったとみなす。人が Rex から答えて動き出す場合は待ち続ける。 */
	blockedMs?: number;
}

/**
 * セッションのイベントを流し続け、ブロックごとの状態の変化を待ち合わせる。
 * 待ち合わせは送信より前に登録すること（done を取りこぼさないため）。
 */
export class StatusWatcher {
	private readonly proc: ReturnType<typeof Bun.spawn>;
	private readonly listeners = new Map<string, Set<StateListener>>();

	constructor(
		session: string,
		argv: string[] = ["rex", "events", "-s", session, "--json"],
	) {
		this.proc = Bun.spawn(argv, {
			stdout: "pipe",
			stderr: "ignore",
		});
		void this.pump();
	}

	/**
	 * block が working を経て done になるまで待つ。
	 * working を挟まない done（起動直後の通知など）は送った手紙の完了ではないので無視する。
	 * startMs 以内に working が来なければ silent（状態の通知が届いていない）を返し、黙って待ち続けない。
	 * blocked が blockedMs 続いたら、制限時間を待たずに返す。
	 */
	waitDone(
		block: string,
		{ timeoutMs, startMs = 120_000, blockedMs = 10_000 }: WaitLimits,
	): Promise<WaitResult> {
		return new Promise((resolveWait) => {
			const timer = setTimeout(() => finish({ kind: "timeout" }), timeoutMs);
			const startTimer = setTimeout(() => finish({ kind: "silent" }), startMs);
			const blocked = new Map<string, ReturnType<typeof setTimeout>>();
			let sawWorking = false;
			const listener: StateListener = (event) => {
				clearTimeout(blocked.get(event.id));
				if (event.state === "blocked") {
					const reason = blockedReason(event);
					blocked.set(
						event.id,
						setTimeout(() => finish({ kind: "blocked", reason }), blockedMs),
					);
				} else if (event.state === "working") {
					sawWorking = true;
					clearTimeout(startTimer);
				} else if (event.state === "done" && sawWorking)
					finish({ kind: "done" });
			};
			const finish = (result: WaitResult) => {
				clearTimeout(timer);
				clearTimeout(startTimer);
				for (const t of blocked.values()) clearTimeout(t);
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
			listener(event);
	}
}

/** 止まった理由を 1 行にする。例: "permission: Approve ReadFile: ..." */
function blockedReason(event: StatusEvent): string {
	return [event.kind ?? "unknown", event.msg].filter(Boolean).join(": ");
}

/** rex events の 1 行から、program_status_changed のブロックと状態を取り出す。 */
export function parseStatusEvent(line: string): StatusEvent | null {
	try {
		const data = JSON.parse(line);
		const inner = data?.payload?.event;
		if (inner?.type !== "block_event") return null;
		const p = inner.payload;
		if (p?.name !== "program_status_changed") return null;
		const record = p.payload?.record;
		const state = record?.state;
		if (typeof p.block_id !== "string" || typeof state !== "string")
			return null;
		return {
			block: p.block_id,
			state,
			id: typeof p.payload.id === "string" ? p.payload.id : "",
			...(typeof record.kind === "string" ? { kind: record.kind } : {}),
			...(typeof record.msg === "string" ? { msg: record.msg } : {}),
		};
	} catch {
		return null;
	}
}
