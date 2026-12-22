// 郵便係のうち、LLM と Rex を使わずに確かめられる部分の単体テスト。

import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AgentError,
	describeFailure,
	ensureAgyGuard,
	ensureAgyRulesExclude,
	findAgyConversation,
	launchFor,
	RELAY_EXCLUDED_AGY_RULES,
} from "../src/agents";
import { guardDecision, isProtectedRead } from "../src/agy-guard";
import { agySandboxGrants } from "../src/agy-sandbox";
import { changedOutside, git } from "../src/git";
import { Ledger } from "../src/ledger";
import {
	acceptanceLetter,
	fixLetter,
	IMPLEMENT_TIMEOUT_MS,
	implementLetter,
	REVIEW_TIMEOUT_MS,
	REWRITE_RED,
	REWRITE_REVIEW,
	reviewLetter,
} from "../src/letters";
import { batchRound, reviseTask, runTask } from "../src/loop";
import {
	candidatesFor,
	modelId,
	pickFor,
	pickReviewer,
	reviewerCandidates,
	VENDORS,
	vendorOf,
} from "../src/models";
import { taskPaths } from "../src/paths";
import {
	parseBlocked,
	parseReply,
	parseReview,
	parseUserFindings,
	type RawFinding,
	verifyQuote,
} from "../src/review";
import { parseStatusEvent } from "../src/rex";
import { loadTask } from "../src/task";
import { FOREGROUND_ENV } from "../src/unit";

const temps: string[] = [];
function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "relay-test-"));
	temps.push(dir);
	return dir;
}
afterEach(() => {
	for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("models", () => {
	test("Claude の実装には Neon、Gemini の実装には Fable が既定のレビュアーになる", () => {
		expect(pickReviewer("opus")).toBe("neon");
		expect(pickReviewer("haiku")).toBe("neon");
		expect(pickReviewer("neon")).toBe("fable");
	});
	test("重い項目では Claude の実装に Carbon が付き、Gemini の実装は変わらない", () => {
		expect(pickReviewer("opus", new Set(), true)).toBe("carbon");
		expect(reviewerCandidates("opus", true)).toEqual([
			"carbon",
			"neon",
			"fable",
		]);
		expect(pickReviewer("opus", new Set(["carbon"]), true)).toBe("neon");
		expect(reviewerCandidates("neon", true)).toEqual(
			reviewerCandidates("neon"),
		);
	});
	test("別ベンダーは上位 2 つまで、尽きたら同じベンダー（実装役自身を除く）へ落ちる", () => {
		expect(reviewerCandidates("helium")).toEqual([
			"fable",
			"opus",
			"neon",
			"carbon",
		]);
		expect(modelId("helium")).toBe("gemini-helium-high");
		expect(reviewerCandidates("neon")).toEqual(["fable", "opus", "carbon"]);
		expect(reviewerCandidates("opus")).toEqual(["neon", "carbon", "fable"]);
		expect(pickReviewer("opus", new Set(["neon"]))).toBe("carbon");
		expect(pickReviewer("neon", new Set(["fable", "opus"]))).toBe("carbon");
		expect(() =>
			pickReviewer("neon", new Set(["fable", "opus", "carbon"])),
		).toThrow();
	});
	test("Claude のモデルは版を固定せずエイリアスのまま CLI に渡す", () => {
		for (const model of VENDORS.claude) {
			expect(modelId(model)).toBe(model);
			expect(launchFor(model, "/s").argv.slice(0, 3)).toEqual([
				"claude",
				"--model",
				model,
			]);
		}
	});
	test("一覧に無いモデルはエラー", () => {
		expect(() => vendorOf("gpt-5")).toThrow();
	});
});

describe("parseReview", () => {
	test("最後の json ブロックを読み、壊れた要素は捨てる", () => {
		const text = [
			"notes",
			"```json",
			'{"findings":[]}',
			"```",
			"more",
			"```json",
			'{"verdicts":[{"id":"f-001","status":"resolved"},{"id":"F-2","status":"meh"}],',
			' "findings":[{"file":"a.ts","line":"3","severity":"Major","quote":"x","problem":"p"},{"file":"b.ts"}]}',
			"```",
		].join("\n");
		const out = parseReview(text);
		expect(out?.verdicts).toEqual([{ id: "F-001", status: "resolved" }]);
		expect(out?.findings).toEqual([
			{ file: "a.ts", line: 3, severity: "major", quote: "x", problem: "p" },
		]);
	});
	test("json が無い・壊れているなら null", () => {
		expect(parseReview("指摘なし")).toBeNull();
		expect(parseReview("```json\n{oops\n```")).toBeNull();
	});
});

describe("verifyQuote", () => {
	const finding = (over: Partial<RawFinding>): RawFinding => ({
		file: "calc.py",
		line: 2,
		severity: "major",
		quote: "return a - b",
		problem: "",
		...over,
	});
	test("行の付近に実在する引用だけ通す（空白の違いは無視）", () => {
		const wt = tempDir();
		writeFileSync(join(wt, "calc.py"), "def add(a, b):\n    return  a - b\n");
		expect(verifyQuote(wt, finding({}))).toBe(true);
		expect(verifyQuote(wt, finding({ quote: "return a + b" }))).toBe(false);
		expect(verifyQuote(wt, finding({ line: 40 }))).toBe(false);
		expect(verifyQuote(wt, finding({ quote: "  " }))).toBe(false);
	});
	test("worktree の外を指す指摘は通さない", () => {
		const wt = tempDir();
		const outside = tempDir();
		writeFileSync(join(outside, "secret.txt"), "return a - b\n");
		mkdirSync(join(wt, "sub"));
		symlinkSync(join(outside, "secret.txt"), join(wt, "sub", "link.txt"));
		expect(
			verifyQuote(
				wt,
				finding({
					file: `../${outside.split("/").pop()}/secret.txt`,
					line: 1,
				}),
			),
		).toBe(false);
		expect(verifyQuote(wt, finding({ file: "sub/link.txt", line: 1 }))).toBe(
			false,
		);
	});
});

describe("parseReply", () => {
	test("fixed / disputed の行を読む", () => {
		const replies = parseReply(
			[
				"F-001: fixed",
				"- `F-002`: disputed — 仕様で求められていない",
				"雑談",
				"F-003： Fixed",
			].join("\n"),
		);
		expect(replies.get("F-001")).toEqual({ status: "fixed", reason: "" });
		expect(replies.get("F-002")).toEqual({
			status: "disputed",
			reason: "仕様で求められていない",
		});
		expect(replies.get("F-003")?.status).toBe("fixed");
		expect(replies.size).toBe(3);
	});
});

describe("Ledger", () => {
	const raw = (
		quote: string,
		severity: RawFinding["severity"] = "major",
	): RawFinding => ({
		file: "a.ts",
		line: 1,
		severity,
		quote,
		problem: "p",
	});
	test("同じ (file, 引用) は既存の ID に寄せ、解消済みなら開き直す", () => {
		const ledger = Ledger.open(join(tempDir(), "l.sqlite"), "t");
		const id = ledger.addFinding("spec", raw("x  y"), 1);
		expect(ledger.addFinding("safety", raw("x y"), 2)).toBe(id);
		ledger.setStatus(id, "resolved");
		expect(ledger.addFinding("spec", raw("x y"), 3)).toBe(id);
		expect(ledger.findings()[0].status).toBe("open");
		ledger.close();
	});
	test("disputed と minor はブロッキングに数えない", () => {
		const ledger = Ledger.open(join(tempDir(), "l.sqlite"), "t");
		const a = ledger.addFinding("spec", raw("a"), 1);
		ledger.addFinding("spec", raw("b", "minor"), 1);
		const c = ledger.addFinding("safety", raw("c", "critical"), 1);
		expect(ledger.blockingCount()).toBe(2);
		ledger.setStatus(a, "disputed", "r");
		ledger.setStatus(c, "fixed");
		expect(ledger.blockingCount()).toBe(1);
		ledger.close();
	});
	test("base と保護ファイルの指紋は初回の値を保つ", () => {
		const path = join(tempDir(), "l.sqlite");
		const first = Ledger.open(path, "t");
		first.ensureTask("aaa", "opus", { f: "1" });
		first.markStage(0, "implement");
		first.close();
		const again = Ledger.open(path, "t");
		expect(again.ensureTask("bbb", "opus", { f: "2" })).toEqual({
			base: "aaa",
			protectedPrint: { f: "1" },
		});
		expect(again.stageDone(0, "implement")).toBe(true);
		again.close();
	});
});

describe("parseStatusEvent", () => {
	test("program_status_changed からブロックと状態を取り出す", () => {
		const line = JSON.stringify({
			type: "session_event",
			payload: {
				event: {
					type: "block_event",
					payload: {
						block_id: "block:1",
						name: "program_status_changed",
						payload: { record: { state: "done", app: "claude-code" } },
					},
				},
			},
		});
		expect(parseStatusEvent(line)).toEqual({
			block: "block:1",
			state: "done",
			id: "",
		});
		expect(parseStatusEvent('{"type":"session_event"}')).toBeNull();
		expect(parseStatusEvent("not json")).toBeNull();
	});
});

describe("changedOutside", () => {
	test("指定ディレクトリの外で変わったパスだけ返す", () => {
		const before = { "src/a.ts": "1", "tests/acceptance/x.test.ts": "1" };
		const after = {
			"src/a.ts": "1",
			"tests/acceptance/x.test.ts": "2",
			"tests/acceptance/y.test.ts": "3",
			"tests/acceptance-other.ts": "4",
			"package.json": "5",
		};
		expect(changedOutside(before, after, "tests/acceptance")).toEqual([
			"package.json",
			"tests/acceptance-other.ts",
		]);
	});
});

describe("describeFailure", () => {
	test("利用制限らしい画面ならクォータ切れの可能性を添える", () => {
		const quota = new AgentError(
			"書かれなかった",
			"⎿ You've hit your Fable usage limit · resets 9pm",
		);
		expect(describeFailure(quota)).toContain("クォータ切れ");
		expect(describeFailure(new AgentError("書かれなかった", "normal"))).toBe(
			"書かれなかった",
		);
	});
});

describe("受入テスト作成役", () => {
	test("別ベンダーの中上位から選び、最上位は予備にする", () => {
		expect(candidatesFor("acceptance", "haiku")).toEqual([
			"neon",
			"carbon",
			"opus",
			"fable",
		]);
		expect(candidatesFor("acceptance", "neon")).toEqual([
			"opus",
			"fable",
			"carbon",
		]);
		expect(pickFor("acceptance", "opus", new Set(["neon"]))).toBe("carbon");
	});
});

describe("launchFor の会話の指定", () => {
	test("Claude の新規は --session-id を付ける", () => {
		const { argv } = launchFor("opus", "/s", { newId: "uuid-1" });
		expect(argv.slice(-2)).toEqual(["--session-id", "uuid-1"]);
		expect(argv).not.toContain("--resume");
	});
	test("Claude の再開は --resume だけを付ける", () => {
		const { argv } = launchFor("opus", "/s", {
			resume: "uuid-1",
			newId: "uuid-2",
		});
		expect(argv.slice(-2)).toEqual(["--resume", "uuid-1"]);
		expect(argv).not.toContain("--session-id");
	});
	test("agy の再開は --conversation を付け、newId は使わない", () => {
		expect(launchFor("neon", "/s", { resume: "c-1" }).argv.slice(-2)).toEqual([
			"--conversation",
			"c-1",
		]);
		const fresh = launchFor("neon", "/s", { newId: "x" }).argv;
		expect(fresh).not.toContain("--conversation");
		expect(fresh).not.toContain("x");
	});
	test("指定が無ければ会話の引数を付けない", () => {
		const { argv } = launchFor("opus", "/s");
		expect(argv).not.toContain("--resume");
		expect(argv).not.toContain("--session-id");
	});
	test("Claude と agy の両方で口調・自動メモリを無効化する", () => {
		const claude = launchFor("opus", "/s");
		const settingsIdx = claude.argv.indexOf("--settings");
		expect(JSON.parse(claude.argv[settingsIdx + 1])).toEqual({
			outputStyle: "default",
			autoMemoryEnabled: false,
		});
		expect(claude.env).toEqual({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" });

		const agy = launchFor("neon", "/s");
		expect(agy.env).toEqual({ AGY_MEMORY_NO_RUN: "1", RELAY_AGENT: "1" });
	});
	test("ensureAgyRulesExclude が stateRoot/.agents/rules.json に除外一覧を書く", async () => {
		const root = tempDir();
		ensureAgyRulesExclude(root);
		const json = await Bun.file(join(root, ".agents", "rules.json")).json();
		expect(json).toEqual({ exclude: [...RELAY_EXCLUDED_AGY_RULES] });
	});
});

describe("parseUserFindings", () => {
	const ok = { file: "a.ts", line: 3, quote: "x", problem: "p" };
	test("正しい指摘を読み、severity の既定は major", () => {
		expect(parseUserFindings([ok, { ...ok, severity: "critical" }])).toEqual([
			{ ...ok, severity: "major" },
			{ ...ok, severity: "critical" },
		]);
	});
	test("配列でなければエラー", () => {
		expect(() => parseUserFindings({ findings: [ok] })).toThrow();
	});
	test("必須欄が欠けていればエラー", () => {
		for (const key of ["file", "line", "quote", "problem"]) {
			const item: Record<string, unknown> = { ...ok };
			delete item[key];
			expect(() => parseUserFindings([ok, item])).toThrow(key);
		}
	});
	test("型が違えばエラー", () => {
		expect(() => parseUserFindings([{ ...ok, line: "3" }])).toThrow("line");
		expect(() => parseUserFindings([{ ...ok, file: 1 }])).toThrow("file");
		expect(() => parseUserFindings([{ ...ok, severity: "high" }])).toThrow(
			"severity",
		);
		expect(() => parseUserFindings(["a.ts:3"])).toThrow();
	});
});

describe("findAgyConversation", () => {
	function conversation(
		brain: string,
		id: string,
		file: string,
		text: string,
	): void {
		const logs = join(brain, id, ".system_generated", "logs");
		mkdirSync(logs, { recursive: true });
		writeFileSync(join(logs, file), text);
	}
	test("impl-in.md のパスを含む会話の ID を返す", () => {
		const brain = tempDir();
		const inPath = "/state/repo/task/r0/impl-in.md";
		conversation(brain, "other", "transcript_full.jsonl", '{"t":"hello"}\n');
		conversation(
			brain,
			"target",
			"transcript.jsonl",
			`{"t":"Read ${inPath} and do exactly what it says."}\n`,
		);
		expect(findAgyConversation(inPath, brain)).toBe("target");
	});
	test("transcript_full.jsonl を優先して読む", () => {
		const brain = tempDir();
		const inPath = "/state/r0/impl-in.md";
		conversation(brain, "c1", "transcript_full.jsonl", inPath);
		conversation(brain, "c1", "transcript.jsonl", "nothing");
		expect(findAgyConversation(inPath, brain)).toBe("c1");
	});
	test("含む会話が無ければ null", () => {
		const brain = tempDir();
		conversation(brain, "c1", "transcript_full.jsonl", "nothing");
		expect(findAgyConversation("/state/r0/impl-in.md", brain)).toBeNull();
		expect(findAgyConversation("/x", join(brain, "missing"))).toBeNull();
	});
});

describe("Ledger の会話 ID と締め", () => {
	test("impl_session と closed_at を保存して読み出す", () => {
		const path = join(tempDir(), "l.sqlite");
		const ledger = Ledger.open(path, "t");
		ledger.ensureTask("aaa", "opus", {});
		expect(ledger.implSession()).toBeNull();
		expect(ledger.closedAt()).toBeNull();
		ledger.setImplSession("uuid-1");
		ledger.close();
		const again = Ledger.open(path, "t");
		expect(again.implSession()).toBe("uuid-1");
		expect(again.base()).toBe("aaa");
		again.markClosed();
		expect(again.closedAt()).not.toBeNull();
		expect(again.implSession()).toBeNull();
		again.close();
	});
	test("古い台帳（列が無い）を開いても列が足される", () => {
		const path = join(tempDir(), "old.sqlite");
		const db = new Database(path, { create: true });
		db.exec(
			"CREATE TABLE tasks (name TEXT PRIMARY KEY, base TEXT NOT NULL, implementer TEXT NOT NULL, protected_json TEXT NOT NULL, created_at TEXT NOT NULL);",
		);
		db.exec("INSERT INTO tasks VALUES ('t', 'aaa', 'opus', '{}', 'now');");
		db.close();
		const ledger = Ledger.open(path, "t");
		expect(ledger.implSession()).toBeNull();
		ledger.setImplSession("c-1");
		expect(ledger.implSession()).toBe("c-1");
		ledger.markClosed();
		expect(ledger.closedAt()).not.toBeNull();
		expect(ledger.reviseStart()).toBeNull();
		ledger.setReviseStart(3);
		expect(ledger.reviseStart()).toBe(3);
		expect(ledger.blockedReason()).toBeNull();
		ledger.setBlockedReason("spec contradicts");
		expect(ledger.blockedReason()).toBe("spec contradicts");
		ledger.close();
	});
	test("revise_start を保存して読み出す", () => {
		const path = join(tempDir(), "l.sqlite");
		const ledger = Ledger.open(path, "t");
		ledger.ensureTask("aaa", "opus", {});
		expect(ledger.reviseStart()).toBeNull();
		ledger.setReviseStart(2);
		ledger.close();
		const again = Ledger.open(path, "t");
		expect(again.reviseStart()).toBe(2);
		again.close();
	});
	test("lastRound は段階を記録した最後のラウンド", () => {
		const ledger = Ledger.open(join(tempDir(), "l.sqlite"), "t");
		expect(ledger.lastRound()).toBe(0);
		ledger.markStage(0, "implement");
		ledger.markStage(2, "review");
		expect(ledger.lastRound()).toBe(2);
		ledger.close();
	});
});

describe("Ledger のユーザーの指摘", () => {
	const raw = (
		problem: string,
		severity: RawFinding["severity"],
	): RawFinding => ({ file: "a.ts", line: 2, severity, quote: "x", problem });
	test("既存の ID に寄せつつ、異議の指摘も開き直して中身をユーザーの指摘で上書きする", () => {
		const ledger = Ledger.open(join(tempDir(), "l.sqlite"), "t");
		const id = ledger.addFinding("spec", raw("old", "minor"), 1);
		ledger.setStatus(id, "disputed", "r");
		expect(ledger.addUserFinding(raw("new", "major"), 2)).toBe(id);
		const f = ledger.findings()[0];
		expect([f.axis, f.severity, f.problem, f.status, f.reason]).toEqual([
			"user",
			"major",
			"new",
			"open",
			"",
		]);
		expect(ledger.blockingCount()).toBe(1);
		ledger.close();
	});
});

describe("letters", () => {
	const baseCtx = {
		worktree: "/wt",
		spec: "/spec.md",
		test: "bun test",
		protectedPaths: ["tests/acceptance"],
		outPath: "/out.md",
	};
	const sampleFinding = {
		id: "F-001",
		axis: "spec" as const,
		severity: "major" as const,
		file: "a.ts",
		line: 3,
		quote: "const x = 1;",
		problem: "wrong value",
		status: "fixed" as const,
		reason: "",
		round: 1,
	};

	test("実装と修正の手紙にテストコマンドが入る", () => {
		const fix = fixLetter({
			...baseCtx,
			round: 1,
			maxRounds: 3,
			findings: [sampleFinding],
			testsOk: true,
			testLog: "/test.log",
		});
		for (const body of [implementLetter(baseCtx), fix]) {
			expect(body).toContain(`run the test command: \`${baseCtx.test}\``);
		}
	});

	test("4 種の手紙にタイムアウトの分数が入る", () => {
		const implMin = `${IMPLEMENT_TIMEOUT_MS / 60_000} min`;
		const reviewMin = `${REVIEW_TIMEOUT_MS / 60_000} min`;
		expect(implementLetter(baseCtx)).toContain(implMin);
		expect(
			fixLetter({
				...baseCtx,
				round: 1,
				maxRounds: 3,
				findings: [sampleFinding],
				testsOk: false,
				testLog: "/test.log",
			}),
		).toContain(implMin);
		expect(
			reviewLetter({
				axis: "spec",
				worktree: "/wt",
				spec: "/spec.md",
				diffPath: "/diff.patch",
				previous: [sampleFinding],
				outPath: "/out.md",
			}),
		).toContain(reviewMin);
		expect(
			acceptanceLetter({
				worktree: "/wt",
				spec: "/spec.md",
				dir: "tests/acceptance",
				test: "bun test",
				outPath: "/out.md",
			}),
		).toContain(implMin);
	});

	test("4 種の手紙すべてに、.git を直接読まず git -C を使う指示が入る", () => {
		const bodies = [
			implementLetter(baseCtx),
			fixLetter({
				...baseCtx,
				round: 1,
				maxRounds: 3,
				findings: [],
				testsOk: true,
				testLog: "/test.log",
			}),
			reviewLetter({
				...baseCtx,
				axis: "spec",
				diffPath: "/diff.patch",
				previous: [],
			}),
			acceptanceLetter({ ...baseCtx, dir: "tests/acceptance" }),
		];
		for (const body of bodies) {
			expect(body).toContain("Do not open `.git` as a file");
			expect(body).toContain("git -C /wt");
		}
	});

	test("fixLetter に round N of M が入り、差し戻しバッチでは起点から数える", () => {
		const letter = fixLetter({
			...baseCtx,
			round: batchRound(4, 3),
			maxRounds: 3,
			findings: [],
			testsOk: true,
			testLog: "/test.log",
		});
		expect(letter).toContain("round 2 of 3");
		expect(batchRound(2, null)).toBe(2);
		expect(batchRound(3, 3)).toBe(1);
	});

	test("手紙の本文に NEVER と strict が含まれない", () => {
		const bodies = [
			implementLetter(baseCtx),
			fixLetter({
				...baseCtx,
				round: 1,
				maxRounds: 3,
				findings: [sampleFinding],
				testsOk: false,
				testLog: "/test.log",
			}),
			reviewLetter({
				axis: "spec",
				worktree: "/wt",
				spec: "/spec.md",
				diffPath: "/diff.patch",
				previous: [sampleFinding],
				outPath: "/out.md",
			}),
			reviewLetter({
				axis: "safety",
				worktree: "/wt",
				spec: "/spec.md",
				diffPath: "/diff.patch",
				previous: [],
				outPath: "/out.md",
			}),
			acceptanceLetter({
				worktree: "/wt",
				spec: "/spec.md",
				dir: "tests/acceptance",
				test: "bun test",
				outPath: "/out.md",
			}),
			REWRITE_REVIEW,
			REWRITE_RED,
		];
		for (const body of bodies) {
			expect(body).not.toMatch(/\bnever\b/i);
			expect(body).not.toMatch(/\bstrict\b/i);
		}
	});
});

describe("parseBlocked", () => {
	test("BLOCKED: で始まる行から理由を取り出し、無い出力では null を返す", () => {
		expect(parseBlocked("BLOCKED: spec section 2 contradicts section 4")).toBe(
			"spec section 2 contradicts section 4",
		);
		expect(
			parseBlocked("F-001: fixed\n  BLOCKED:   pytest is not installed  \r\n"),
		).toBe("pytest is not installed");
		expect(parseBlocked("Updated calc.ts and added 2 unit tests.")).toBeNull();
		expect(
			parseBlocked("F-001: fixed\nF-002: disputed — out of scope"),
		).toBeNull();
		expect(parseBlocked("Handled BLOCKED: prefix in parser")).toBeNull();
		expect(parseBlocked("BLOCKED:\n- none")).toBeNull();
	});
});

describe("task.json の heavy", () => {
	/** heavy 以外の欄を埋めた task.json を書き、そのパスを返す。 */
	function writeTask(extra: Record<string, unknown>): string {
		const root = tempDir();
		const wt = join(root, "repo");
		mkdirSync(wt, { recursive: true });
		git(wt, ["init", "-q"]);
		writeFileSync(join(root, "spec.md"), "# spec\n");
		const taskPath = join(root, "task.json");
		writeFileSync(
			taskPath,
			JSON.stringify({
				name: "h",
				worktree: "repo",
				spec: "spec.md",
				implementer: "opus",
				test: "true",
				...extra,
			}),
		);
		return taskPath;
	}

	test("省略時は false、true を指定すると重い項目として読む", () => {
		expect(loadTask(writeTask({})).heavy).toBe(false);
		expect(loadTask(writeTask({ heavy: true })).heavy).toBe(true);
	});
	test("真偽値以外はエラーにする", () => {
		expect(() => loadTask(writeTask({ heavy: "yes" }))).toThrow("heavy");
	});
});

describe("blocked タスクの run 再実行", () => {
	test("blocked が記録されたタスクに run しても Rex を起動せず blocked を返す", async () => {
		const root = tempDir();
		const wt = join(root, "repo");
		const stateHome = join(root, "state");
		mkdirSync(wt, { recursive: true });
		git(wt, ["init"]);
		git(wt, ["config", "user.email", "test@example.com"]);
		git(wt, ["config", "user.name", "Test"]);
		git(wt, ["commit", "--allow-empty", "-m", "init"]);
		const specPath = join(root, "spec.md");
		const taskPath = join(root, "task.json");
		writeFileSync(specPath, "# spec\n");
		writeFileSync(
			taskPath,
			JSON.stringify({
				name: "blk",
				worktree: wt,
				spec: specPath,
				implementer: "opus",
				test: "true",
			}),
		);
		const prev = process.env.XDG_STATE_HOME;
		process.env.XDG_STATE_HOME = stateHome;
		try {
			const task = loadTask(taskPath);
			const paths = taskPaths(task.repoKey, task.name);
			const ledger = Ledger.open(paths.ledger, task.name);
			ledger.ensureTask("HEAD", task.implementer, {});
			ledger.markStage(0, "implement");
			ledger.markStage(1, "review");
			ledger.setBlockedReason("missing python3");
			ledger.note("詰まり（r1）: missing python3");
			ledger.close();

			const result = await runTask(task);
			expect(result.outcome).toBe("blocked");
			expect(result.rounds).toBe(1);
			const md = await Bun.file(result.resultPath).text();
			expect(md).toContain("- 結果: blocked");
			expect(md).toContain("- 詰まりの理由: missing python3");

			const cli = Bun.spawnSync(
				["bun", join(import.meta.dir, "../src/main.ts"), "run", taskPath],
				{
					env: {
						...process.env,
						XDG_STATE_HOME: stateHome,
						[FOREGROUND_ENV]: "1",
					},
					stdout: "pipe",
					stderr: "pipe",
				},
			);
			expect(cli.exitCode).toBe(2);
			expect(JSON.parse(cli.stdout.toString().trim()).outcome).toBe("blocked");

			// 差し戻しの途中で blocked になったタスクでも「未完了の差し戻し」で塞がれないことを確かめる
			const again = Ledger.open(paths.ledger, task.name);
			again.setReviseStart(2);
			again.markStage(2, "revise-round");
			again.close();
			const rev = await reviseTask(task, [
				{
					file: "missing.ts",
					line: 1,
					severity: "major",
					quote: "nope",
					problem: "p",
				},
			]);
			expect(rev.outcome).toBe("failed");
			expect(rev.rejected).toBe(1);
		} finally {
			if (prev === undefined) delete process.env.XDG_STATE_HOME;
			else process.env.XDG_STATE_HOME = prev;
		}
	});
});

describe("agy のサンドボックス用の許可", () => {
	const nix = ["/nix/store", "/run/current-system"]
		.filter((p) => existsSync(p))
		.map((p) => `read_file(${p})`);

	test("リンクされた worktree のときだけ元リポジトリの .git を足す", () => {
		const root = realpathSync(tempDir());
		const main = join(root, "main");
		const linked = join(root, "linked");
		git(root, ["init", "-q", main]);
		const id = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
		git(main, [...id, "commit", "-q", "--allow-empty", "-m", "init"]);
		git(main, ["worktree", "add", "-q", linked]);
		expect(agySandboxGrants(main)).toEqual(nix);
		expect(agySandboxGrants(linked)).toEqual([
			...nix,
			`read_file(${join(main, ".git")})`,
		]);
	});

	test("許可は --settings で agy にだけ渡す", () => {
		const grants = ["read_file(/x)"];
		const agy = launchFor("neon", "/s", {}, grants).argv;
		expect(JSON.parse(agy[agy.indexOf("--settings") + 1])).toEqual({
			permissions: { allow: grants },
		});
		const claude = launchFor("opus", "/s", {}, grants).argv;
		expect(claude.join(" ")).not.toContain("read_file(/x)");
	});
});

describe("agy の保護パスの自動拒否", () => {
	const workspaces = ["/state", "/wt"];
	const call = (path: string, name = "read_file") => ({
		toolCall: { name, args: { Path: path } },
		workspacePaths: workspaces,
	});

	test("ワークスペース直下の保護パスと、場所を問わない .git だけを対象にする", () => {
		for (const path of [
			"/wt/.git",
			"/wt/.git/config",
			"/wt/.env",
			"/wt/.env.local",
			"/wt/.vscode/settings.json",
			"/wt/.npmrc",
			".git",
			"/other/.git",
			"/other/.git/config",
			"/wt/sub/.git",
		])
			expect(isProtectedRead(path, workspaces)).toBe(true);
		for (const path of [
			"/wt/.gitignore",
			"/wt/.github/ci.yml",
			"/wt/.env.example",
			"/wt/.envrc",
			"/wt/sub/.env",
			"/wt/src/a.ts",
			"/other/a.git/x",
		])
			expect(isProtectedRead(path, workspaces)).toBe(false);
	});

	test("拒否には代替手段を添え、対象外と壊れた入力は通常の判定に任せる", () => {
		const denied = guardDecision(call("/wt/.git"));
		expect(denied?.decision).toBe("deny");
		expect(denied?.reason).toContain("git -C");
		expect(guardDecision(call("/wt/a.ts"))).toBeNull();
		expect(guardDecision(call("/wt/.git", "write_file"))).toBeNull();
		expect(guardDecision(null)).toBeNull();
		expect(guardDecision({})).toBeNull();
	});

	test("書き出した hook は relay の印があるときだけ拒否し、許可は決して返さない", async () => {
		const root = tempDir();
		ensureAgyGuard(root);
		const config = await Bun.file(join(root, ".agents/hooks.json")).json();
		const group = config["relay-guard"].PreToolUse[0];
		expect(group.matcher).toBe("read_file");
		const run = (path: string, mark: string) => {
			const r = Bun.spawnSync(["sh", "-c", group.hooks[0].command], {
				stdin: Buffer.from(JSON.stringify(call(path))),
				env: { ...process.env, RELAY_AGENT: mark },
			});
			return { code: r.exitCode, out: r.stdout.toString().trim() };
		};
		const denied = run("/wt/.git", "1");
		expect(denied.code).toBe(0);
		expect(JSON.parse(denied.out).decision).toBe("deny");
		expect(run("/wt/a.ts", "1")).toEqual({ code: 1, out: "" });
		expect(run("/wt/.git", "")).toEqual({ code: 1, out: "" });
	});
});
