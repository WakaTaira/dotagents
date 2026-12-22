// 台帳（ledger.sqlite）。触るのは郵便係だけで、エージェントには見せない。
// 再実行したときに済んだ段階を飛ばすための記録も兼ねる。
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
	type Axis,
	normalizeQuote,
	type RawFinding,
	type Severity,
} from "./review";

export type FindingStatus = "open" | "fixed" | "resolved" | "disputed";
export type FindingAxis = Axis | "guard" | "user";

export interface Finding {
	id: string;
	axis: FindingAxis;
	severity: Severity;
	file: string;
	line: number;
	quote: string;
	problem: string;
	status: FindingStatus;
	reason: string;
	round: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tasks (
	name TEXT PRIMARY KEY, base TEXT NOT NULL, implementer TEXT NOT NULL,
	protected_json TEXT NOT NULL, created_at TEXT NOT NULL,
	impl_session TEXT, closed_at TEXT, revise_start INTEGER, blocked_reason TEXT
);
CREATE TABLE IF NOT EXISTS stages (
	task TEXT NOT NULL, round INTEGER NOT NULL, stage TEXT NOT NULL, detail TEXT,
	PRIMARY KEY (task, round, stage)
);
CREATE TABLE IF NOT EXISTS findings (
	task TEXT NOT NULL, id TEXT NOT NULL, axis TEXT NOT NULL, severity TEXT NOT NULL,
	file TEXT NOT NULL, line INTEGER NOT NULL, quote TEXT NOT NULL, problem TEXT NOT NULL,
	status TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', round INTEGER NOT NULL,
	PRIMARY KEY (task, id)
);
CREATE TABLE IF NOT EXISTS notes (
	task TEXT NOT NULL, at TEXT NOT NULL, text TEXT NOT NULL
);
`;

/** 古い台帳の tasks に後から足した列と型。無ければ ALTER TABLE で足す。 */
const ADDED_TASK_COLUMNS: Record<string, string> = {
	impl_session: "TEXT",
	closed_at: "TEXT",
	revise_start: "INTEGER",
	blocked_reason: "TEXT",
};

/** ブロッキングとして数える重大度。 */
const BLOCKING: readonly string[] = ["critical", "major"];

export class Ledger {
	private constructor(
		private readonly db: Database,
		readonly task: string,
	) {}

	static open(path: string, task: string): Ledger {
		mkdirSync(dirname(path), { recursive: true });
		const db = new Database(path, { create: true });
		// 同じリポジトリの worktree で台帳を共有し、並行して開かれることがあるため待ち合わせる
		db.exec("PRAGMA busy_timeout = 10000;");
		enableWal(db);
		db.exec(SCHEMA);
		addMissingColumns(db);
		return new Ledger(db, task);
	}

	close(): void {
		this.db.close();
	}

	/** タスクの基点を記録する。既にあれば記録済みの値を返す（再実行で base がずれないように）。 */
	ensureTask(
		base: string,
		implementer: string,
		protectedPrint: Record<string, string>,
	) {
		const row = this.db
			.query("SELECT base, protected_json FROM tasks WHERE name = ?")
			.get(this.task) as { base: string; protected_json: string } | null;
		if (row)
			return { base: row.base, protectedPrint: JSON.parse(row.protected_json) };
		this.db
			.query(
				"INSERT INTO tasks (name, base, implementer, protected_json, created_at) VALUES (?, ?, ?, ?, ?)",
			)
			.run(this.task, base, implementer, JSON.stringify(protectedPrint), now());
		return { base, protectedPrint };
	}

	/** 記録済みの差分の起点。タスクが台帳に無ければ null。 */
	base(): string | null {
		return this.taskColumn("base");
	}

	/** 実装役の会話 ID。無ければ null。 */
	implSession(): string | null {
		return this.taskColumn("impl_session");
	}

	setImplSession(id: string | null): void {
		this.db
			.query("UPDATE tasks SET impl_session = ? WHERE name = ?")
			.run(id, this.task);
	}

	/** タスクを締めた時刻。締めていなければ null。 */
	closedAt(): string | null {
		return this.taskColumn("closed_at");
	}

	/** タスクを締める。以後は実装役の会話を再開しない。 */
	markClosed(): void {
		this.db
			.query(
				"UPDATE tasks SET closed_at = ?, impl_session = NULL WHERE name = ?",
			)
			.run(now(), this.task);
	}

	/** 今の差し戻しのバッチの最初のラウンド。差し戻したことが無ければ null。 */
	reviseStart(): number | null {
		const row = this.db
			.query("SELECT revise_start AS v FROM tasks WHERE name = ?")
			.get(this.task) as { v: number | null } | null;
		return row?.v ?? null;
	}

	/** 差し戻しのバッチの最初のラウンドを記録する。中断から再開しても変えない。 */
	setReviseStart(round: number): void {
		this.db
			.query("UPDATE tasks SET revise_start = ? WHERE name = ?")
			.run(round, this.task);
	}

	/** 実装役が申告した詰まりの理由。詰まっていなければ null。 */
	blockedReason(): string | null {
		return this.taskColumn("blocked_reason");
	}

	setBlockedReason(reason: string | null): void {
		this.db
			.query("UPDATE tasks SET blocked_reason = ? WHERE name = ?")
			.run(reason, this.task);
	}

	/** 段階を記録した最後のラウンド。何も無ければ 0。 */
	lastRound(): number {
		const row = this.db
			.query("SELECT MAX(round) AS r FROM stages WHERE task = ?")
			.get(this.task) as { r: number | null } | null;
		return row?.r ?? 0;
	}

	private taskColumn(
		column: "base" | "impl_session" | "closed_at" | "blocked_reason",
	): string | null {
		const row = this.db
			.query(`SELECT ${column} AS v FROM tasks WHERE name = ?`)
			.get(this.task) as { v: string | null } | null;
		return row?.v ?? null;
	}

	/** 保護ファイルの基準の指紋。受入テストを作り終えた時点の値を入れる。 */
	protectedPrint(): Record<string, string> {
		const row = this.db
			.query("SELECT protected_json FROM tasks WHERE name = ?")
			.get(this.task) as { protected_json: string } | null;
		return row ? JSON.parse(row.protected_json) : {};
	}

	setProtectedPrint(print: Record<string, string>): void {
		this.db
			.query("UPDATE tasks SET protected_json = ? WHERE name = ?")
			.run(JSON.stringify(print), this.task);
	}

	stageDone(round: number, stage: string): boolean {
		return (
			this.db
				.query(
					"SELECT 1 FROM stages WHERE task = ? AND round = ? AND stage = ?",
				)
				.get(this.task, round, stage) !== null
		);
	}

	markStage(round: number, stage: string, detail = ""): void {
		this.db
			.query("INSERT OR REPLACE INTO stages VALUES (?, ?, ?, ?)")
			.run(this.task, round, stage, detail);
	}

	stageDetail(round: number, stage: string): string | null {
		const row = this.db
			.query(
				"SELECT detail FROM stages WHERE task = ? AND round = ? AND stage = ?",
			)
			.get(this.task, round, stage) as { detail: string } | null;
		return row?.detail ?? null;
	}

	/**
	 * ユーザーの指摘を登録する。既存の重複寄せは効かせつつ、寄せた先の中身はユーザーの指摘で上書きし、
	 * 状態にかかわらず開き直す（ユーザーの判断がレビュアーや実装役の判定・異議に優先する）。
	 */
	addUserFinding(raw: RawFinding, round: number): string {
		const id = this.addFinding("user", raw, round);
		this.db
			.query(
				"UPDATE findings SET axis = 'user', severity = ?, line = ?, problem = ?, status = 'open', reason = '' WHERE task = ? AND id = ?",
			)
			.run(raw.severity, raw.line, raw.problem, this.task, id);
		return id;
	}

	/** 指摘を登録する。同じ (file, 引用) の既存があればその ID に寄せ、解消済みなら開き直す。 */
	addFinding(axis: FindingAxis, raw: RawFinding, round: number): string {
		const existing = this.findings().find((f) => sameFinding(f, raw));
		if (existing) {
			if (existing.status === "resolved") this.setStatus(existing.id, "open");
			return existing.id;
		}
		const id = this.nextId();
		this.db
			.query(
				"INSERT INTO findings VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', '', ?)",
			)
			.run(
				this.task,
				id,
				axis,
				raw.severity,
				raw.file,
				raw.line,
				raw.quote,
				raw.problem,
				round,
			);
		return id;
	}

	setStatus(id: string, status: FindingStatus, reason = ""): void {
		this.db
			.query(
				"UPDATE findings SET status = ?, reason = ? WHERE task = ? AND id = ?",
			)
			.run(status, reason, this.task, id);
	}

	findings(): Finding[] {
		return this.db
			.query("SELECT * FROM findings WHERE task = ? ORDER BY id")
			.all(this.task) as Finding[];
	}

	/** まだ片付いていない指摘（open と、直したと申告されたが未確認の fixed）。 */
	pending(): Finding[] {
		return this.findings().filter(
			(f) => f.status === "open" || f.status === "fixed",
		);
	}

	/** 凍結（disputed）を除いた、Critical / Major の未解決の件数。 */
	blockingCount(): number {
		return this.pending().filter((f) => BLOCKING.includes(f.severity)).length;
	}

	note(text: string): void {
		this.db
			.query("INSERT INTO notes VALUES (?, ?, ?)")
			.run(this.task, now(), text);
	}

	notes(): string[] {
		return (
			this.db
				.query("SELECT at, text FROM notes WHERE task = ? ORDER BY rowid")
				.all(this.task) as {
				at: string;
				text: string;
			}[]
		).map((n) => `${n.at} ${n.text}`);
	}

	private nextId(): string {
		const n = this.findings().length + 1;
		return `F-${String(n).padStart(3, "0")}`;
	}
}

/** 同じ (file, 引用) の指摘か。引用は空白の違いを無視する。 */
function sameFinding(f: Finding, raw: RawFinding): boolean {
	return (
		f.file === raw.file && normalizeQuote(f.quote) === normalizeQuote(raw.quote)
	);
}

const WAL_ATTEMPTS = 100;

/** WAL に切り替える。この切り替えは busy_timeout が効かず、同時に開かれると即座に失敗するため、自分で待って試し直す。 */
function enableWal(db: Database): void {
	for (let i = 1; ; i++) {
		try {
			db.exec("PRAGMA journal_mode = WAL;");
			return;
		} catch (error) {
			if (i >= WAL_ATTEMPTS || !/locked/i.test((error as Error).message))
				throw error;
			Bun.sleepSync(50);
		}
	}
}

function addMissingColumns(db: Database): void {
	const present = new Set(
		(db.query("PRAGMA table_info(tasks)").all() as { name: string }[]).map(
			(c) => c.name,
		),
	);
	for (const [column, type] of Object.entries(ADDED_TASK_COLUMNS)) {
		if (present.has(column)) continue;
		try {
			db.exec(`ALTER TABLE tasks ADD COLUMN ${column} ${type}`);
		} catch (error) {
			// 並行して開いた別のプロセスが先に足していれば、それでよい
			if (!/duplicate column/i.test((error as Error).message)) throw error;
		}
	}
}

function now(): string {
	return new Date().toISOString();
}
