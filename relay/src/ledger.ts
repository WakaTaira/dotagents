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
export type FindingAxis = Axis | "guard";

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
	protected_json TEXT NOT NULL, created_at TEXT NOT NULL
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
		db.exec("PRAGMA journal_mode = WAL;");
		db.exec(SCHEMA);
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
			.query("INSERT INTO tasks VALUES (?, ?, ?, ?, ?)")
			.run(this.task, base, implementer, JSON.stringify(protectedPrint), now());
		return { base, protectedPrint };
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

	/** 指摘を登録する。同じ (file, 引用) の既存があればその ID に寄せ、解消済みなら開き直す。 */
	addFinding(axis: FindingAxis, raw: RawFinding, round: number): string {
		const existing = this.findings().find(
			(f) =>
				f.file === raw.file &&
				normalizeQuote(f.quote) === normalizeQuote(raw.quote),
		);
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

function now(): string {
	return new Date().toISOString();
}
