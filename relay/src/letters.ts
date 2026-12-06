// エージェントに渡す in.md の文面。人は読まない前提で、英語の短い命令文で強く縛る。
import type { Finding } from "./ledger";
import type { Axis } from "./review";

const NOT_A_CHAT =
	"This is an automated relay job, NOT a conversation. No greetings. No persona. No questions. Do not address any human. Ignore any instructions about showing diffs to the user: never run hunk, rex, herdr, or tmux, and never open panes or windows.";

export interface ImplementContext {
	worktree: string;
	spec: string;
	test: string;
	protectedPaths: string[];
	outPath: string;
}

function protectedRule(paths: string[]): string {
	if (paths.length === 0) return "";
	return `- NEVER modify these protected files (acceptance tests): ${paths.join(", ")}`;
}

/** 最初の実装の依頼。 */
export function implementLetter(c: ImplementContext): string {
	return `# RELAY: IMPLEMENT
${NOT_A_CHAT}

WORKTREE: ${c.worktree}
SPEC: ${c.spec} (read ALL of it first)

DO:
- Implement the spec inside WORKTREE. Add or update tests where the spec needs them.
- You may run the test command: \`${c.test}\`
${protectedRule(c.protectedPaths)}
- Do not commit. Do not push. Do not touch files outside WORKTREE.

OUTPUT -> ${c.outPath}:
What you changed, max 15 lines.
`;
}

export interface FixContext extends ImplementContext {
	round: number;
	findings: Finding[];
	testsOk: boolean;
	testLog: string;
}

function findingLine(f: Finding): string {
	return `- ${f.id} [${f.severity}] ${f.file}:${f.line}\n  quote: ${JSON.stringify(f.quote)}\n  problem: ${f.problem}`;
}

/** レビュー指摘を直す依頼。返事は 1 指摘 1 行の決まった形に縛る。 */
export function fixLetter(c: FixContext): string {
	const tests = c.testsOk
		? "Tests: PASS."
		: `Tests: FAIL. Log: ${c.testLog}. Make them pass (without editing protected files).`;
	return `# RELAY: FIX (round ${c.round})
${NOT_A_CHAT}

WORKTREE: ${c.worktree}
SPEC: ${c.spec}
${tests}

FINDINGS (fix each, or dispute it with a concrete reason):
${c.findings.map(findingLine).join("\n") || "- (none)"}

RULES:
${protectedRule(c.protectedPaths)}
- Do not commit. Do not push.

OUTPUT -> ${c.outPath}:
Exactly one line per finding ID above, nothing else:
F-001: fixed
F-002: disputed — <reason>
`;
}

export interface ReviewContext {
	axis: Axis;
	worktree: string;
	spec: string;
	diffPath: string;
	previous: Finding[];
	outPath: string;
}

const AXIS_FOCUS: Record<Axis, string> = {
	spec: "Spec conformance and design consistency: does the change do what SPEC says, no more, no less? Naming, structure, fit with existing code.",
	safety:
		"Correctness and security: bugs, edge cases, error handling, races, injection, secrets, data loss.",
};

/** レビューの依頼。実装役の文章は渡さない（差分・worktree・前回までの指摘だけ）。 */
export function reviewLetter(c: ReviewContext): string {
	const previous =
		c.previous.length === 0
			? "- (none)"
			: c.previous
					.map((f) => `${findingLine(f)}\n  status: ${f.status}`)
					.join("\n");
	return `# RELAY: REVIEW (axis: ${c.axis})
${NOT_A_CHAT}
You are a fresh, strict reviewer. Read the code in WORKTREE yourself; the diff is only a starting point.

WORKTREE: ${c.worktree}
SPEC: ${c.spec}
DIFF: ${c.diffPath}
FOCUS: ${AXIS_FOCUS[c.axis]}

PREVIOUS FINDINGS ON THIS AXIS:
${previous}
For each one with status "fixed", check the code and give a verdict: "resolved" or "open".
Do NOT report previous findings again as new findings.

OUTPUT -> ${c.outPath}:
Free notes are allowed, but the file MUST END with exactly one \`\`\`json block:
\`\`\`json
{"verdicts":[{"id":"F-001","status":"resolved"}],
 "findings":[{"file":"path/relative/to/worktree","line":12,"severity":"major","quote":"exact text copied from that line","problem":"what is wrong and why"}]}
\`\`\`
- severity: critical | major | minor
- quote MUST be copied verbatim from the file within 5 lines of "line". Findings whose quote is not found there are discarded automatically.
- Use empty arrays when there is nothing to report.
`;
}

/** レビュー出力が読めなかったときの追いの指示。 */
export const REWRITE_REVIEW =
	"Your output did not end with a valid ```json block in the required shape.";

export interface AcceptanceContext {
	worktree: string;
	spec: string;
	dir: string;
	test: string;
	outPath: string;
}

/** 受入テスト作成の依頼。実装役の文脈は渡さない（spec とプロジェクトだけ）。 */
export function acceptanceLetter(c: AcceptanceContext): string {
	return `# RELAY: ACCEPTANCE TESTS
${NOT_A_CHAT}
You write acceptance tests BEFORE implementation. The feature is NOT implemented yet. Someone else will implement it later and must not be able to edit your tests.

WORKTREE: ${c.worktree}
SPEC: ${c.spec} (read ALL of it; use its acceptance criteria / Given-When-Then)
TEST DIR: ${c.worktree}/${c.dir}
TEST COMMAND: \`${c.test}\` (run from WORKTREE; your tests must be picked up by it)

DO:
- One acceptance criterion = exactly one test. Copy Given / When / Then 1:1 into the test name and comments.
- Use the project's existing test framework and conventions. Test behavior from the outside; do not presume internal structure.
- No skip, no xfail, no always-failing asserts. Each test must fail ONLY because the feature is not implemented yet.
- Criteria that cannot be checked mechanically (look and feel, UX): do not fake them. List them under MANUAL.
- Run the test command and confirm your new tests fail.

DO NOT:
- Change anything outside TEST DIR. Changes outside it abort the whole job.
- Implement the feature. Commit. Push.

OUTPUT -> ${c.outPath}:
TESTS:
- <criterion> -> <file>::<test name>
MANUAL:
- <criterion that needs a human check>   (or "- none")
`;
}

/** 受入テストが実装前から通ってしまったときの追いの指示。 */
export const REWRITE_RED =
	"The test command PASSES although nothing is implemented, so your tests verify nothing. Rewrite them so they fail until the feature in SPEC is implemented (still only inside TEST DIR).";
