// 郵便係のうち、LLM と Rex を使わずに確かめられる部分の単体テスト。
import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentError, describeFailure } from "../src/agents";
import { changedOutside } from "../src/git";
import { Ledger } from "../src/ledger";
import {
	candidatesFor,
	pickFor,
	pickReviewer,
	reviewerCandidates,
	vendorOf,
} from "../src/models";
import {
	parseReply,
	parseReview,
	type RawFinding,
	verifyQuote,
} from "../src/review";
import { parseStatusEvent } from "../src/rex";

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
	test("実装役と別ベンダーの最上位がレビュアーになる", () => {
		expect(pickReviewer("opus")).toBe("carbon");
		expect(pickReviewer("haiku")).toBe("carbon");
		expect(pickReviewer("neon")).toBe("fable");
	});
	test("別ベンダーは上位 2 つまで、尽きたら同じベンダー（実装役自身を除く）へ落ちる", () => {
		expect(reviewerCandidates("hydrogen")).toEqual([
			"fable",
			"opus",
			"carbon",
			"neon",
		]);
		expect(reviewerCandidates("neon")).toEqual(["fable", "opus", "carbon"]);
		expect(reviewerCandidates("opus")).toEqual(["carbon", "neon", "fable"]);
		expect(pickReviewer("opus", new Set(["carbon"]))).toBe("neon");
		expect(pickReviewer("neon", new Set(["fable", "opus"]))).toBe("carbon");
		expect(() =>
			pickReviewer("neon", new Set(["fable", "opus", "carbon"])),
		).toThrow();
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
		expect(parseStatusEvent(line)).toEqual({ block: "block:1", state: "done" });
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
