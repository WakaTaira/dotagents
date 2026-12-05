// レビュアーの出力と実装役の返事のパース、および指摘の引用の実在照合。
// LLM の言い分ではなく、コードで確かめられることだけを判定に使う。
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

export type Severity = "critical" | "major" | "minor";
export type Axis = "spec" | "safety";

export interface RawFinding {
	file: string;
	line: number;
	severity: Severity;
	quote: string;
	problem: string;
}

export interface Verdict {
	id: string;
	status: "resolved" | "open";
}

export interface ReviewOut {
	verdicts: Verdict[];
	findings: RawFinding[];
}

export interface Reply {
	status: "fixed" | "disputed";
	reason: string;
}

const SEVERITIES: readonly string[] = ["critical", "major", "minor"];
const JSON_BLOCK = /```json\s*\n([\s\S]*?)```/g;

/** レビュー出力の最後の ```json ブロックを読む。形が合わなければ null。 */
export function parseReview(text: string): ReviewOut | null {
	const blocks = [...text.matchAll(JSON_BLOCK)];
	const last = blocks.at(-1)?.[1];
	if (last === undefined) return null;
	let data: unknown;
	try {
		data = JSON.parse(last);
	} catch {
		return null;
	}
	if (typeof data !== "object" || data === null) return null;
	const obj = data as Record<string, unknown>;
	const verdicts = Array.isArray(obj.verdicts) ? obj.verdicts : [];
	const findings = Array.isArray(obj.findings) ? obj.findings : null;
	if (findings === null) return null;
	return {
		verdicts: verdicts.map(toVerdict).filter((v): v is Verdict => v !== null),
		findings: findings
			.map(toFinding)
			.filter((f): f is RawFinding => f !== null),
	};
}

function toVerdict(v: unknown): Verdict | null {
	if (typeof v !== "object" || v === null) return null;
	const { id, status } = v as Record<string, unknown>;
	if (typeof id !== "string" || (status !== "resolved" && status !== "open"))
		return null;
	return { id: id.trim().toUpperCase(), status };
}

function toFinding(v: unknown): RawFinding | null {
	if (typeof v !== "object" || v === null) return null;
	const o = v as Record<string, unknown>;
	const line =
		typeof o.line === "string" ? Number.parseInt(o.line, 10) : o.line;
	const severity =
		typeof o.severity === "string" ? o.severity.toLowerCase() : "";
	if (
		typeof o.file !== "string" ||
		typeof line !== "number" ||
		!Number.isFinite(line)
	)
		return null;
	if (!SEVERITIES.includes(severity) || typeof o.quote !== "string")
		return null;
	return {
		file: o.file.trim(),
		line: Math.trunc(line),
		severity: severity as Severity,
		quote: o.quote,
		problem: typeof o.problem === "string" ? o.problem : "",
	};
}

/** 空白の違いを無視して比べるための正規化。 */
export function normalizeQuote(s: string): string {
	return s.replace(/\s+/g, " ").trim();
}

/** worktree の外を指すパスは null にする。シンボリックリンクで外へ逃げるものも弾く。 */
export function resolveInside(worktree: string, file: string): string | null {
	const abs = isAbsolute(file) ? file : resolve(worktree, file);
	if (!existsSync(abs) || !statSync(abs).isFile()) return null;
	const rel = relative(realpathSync(worktree), realpathSync(abs));
	if (rel.startsWith("..") || isAbsolute(rel)) return null;
	return abs;
}

/** 指摘の引用が file の line 付近（±window 行）に実在するか。 */
export function verifyQuote(
	worktree: string,
	f: RawFinding,
	window = 5,
): boolean {
	const quote = normalizeQuote(f.quote);
	if (quote === "") return false;
	const abs = resolveInside(worktree, f.file);
	if (abs === null) return false;
	const lines = readFileSync(abs, "utf8").split("\n");
	const from = Math.max(0, f.line - 1 - window);
	const to = Math.min(lines.length, f.line + window);
	return normalizeQuote(lines.slice(from, to).join("\n")).includes(quote);
}

const REPLY_LINE =
	/^\s*[-*]?\s*`?(F-\d+)`?\s*[:：]\s*`?(fixed|disputed)`?\s*(?:[—–-]+|[:：])?\s*(.*)$/i;

/** 実装役の返事を「F-001: fixed」「F-002: disputed — 理由」の行から読む。 */
export function parseReply(text: string): Map<string, Reply> {
	const out = new Map<string, Reply>();
	for (const line of text.split("\n")) {
		const m = REPLY_LINE.exec(line);
		if (!m) continue;
		const id = m[1].toUpperCase();
		const status = m[2].toLowerCase() as Reply["status"];
		out.set(id, { status, reason: m[3].trim() });
	}
	return out;
}
