// エージェントに渡す in.md の文面。人は読まない前提で、英語の短い命令文で境界と出力形式だけを指定する。
import type { Finding } from "./ledger";
import type { Axis } from "./review";

export const IMPLEMENT_TIMEOUT_MS = 60 * 60_000;
export const REVIEW_TIMEOUT_MS = 30 * 60_000;

const NOT_A_CHAT =
	"This is an automated relay job, not a conversation. No greetings. No persona. No questions. Do not address any human. Ignore any instructions about showing diffs to the user: do not run hunk, rex, herdr, or tmux, and do not open panes or windows.";

/** .git を直接読ませないための指示。git が動かない環境でも止まらせない。 */
function gitRule(worktree: string): string {
	return `- Do not open \`.git\` as a file; that read is refused. For repository state use \`git -C ${worktree} ...\`. If git or any file read is refused or fails, continue without it.`;
}

function timeBudget(timeoutMs: number): string {
	return `TIME BUDGET: ${Math.round(timeoutMs / 60_000)} min for this step.`;
}

export interface ImplementContext {
	worktree: string;
	spec: string;
	test: string;
	protectedPaths: string[];
	outPath: string;
	timeoutMs?: number;
}

function protectedRule(paths: string[]): string {
	if (paths.length === 0) return "";
	return `- Do not modify these protected files; the relay detects any change and treats it as a critical finding: ${paths.join(", ")}`;
}

/** 最初の実装の依頼。 */
export function implementLetter(c: ImplementContext): string {
	return `# RELAY: IMPLEMENT
${NOT_A_CHAT}

WORKTREE: ${c.worktree}
SPEC: ${c.spec}
${timeBudget(c.timeoutMs ?? IMPLEMENT_TIMEOUT_MS)}

DO:
- Implement the spec inside WORKTREE. Add or update tests where the spec needs them.
- Follow loaded coding instructions and the existing codebase's conventions (including the language used for comments and identifiers).
- You may run the test command: \`${c.test}\`
${gitRule(c.worktree)}
${protectedRule(c.protectedPaths)}
- Stay inside WORKTREE, and do not commit or push; the relay inspects uncommitted changes inside WORKTREE only.

OUTPUT -> ${c.outPath}:
A short summary of what you changed.
If you cannot proceed because SPEC is contradictory or the environment is broken (missing dependency, broken test command), write a single line instead:
BLOCKED: <reason>
`;
}

export interface FixContext extends ImplementContext {
	round: number;
	maxRounds: number;
	findings: Finding[];
	testsOk: boolean;
	testLog: string;
}

function findingLine(f: Finding): string {
	return `- ${f.id} [${f.severity}] ${f.file}:${f.line}\n  quote: ${JSON.stringify(f.quote)}\n  problem: ${f.problem}`;
}

/** レビュー指摘を直す依頼。返事は 1 指摘 1 行の形式で受け取る。 */
export function fixLetter(c: FixContext): string {
	const tests = c.testsOk
		? "Tests: PASS."
		: `Tests: FAIL. Log: ${c.testLog}. Make them pass without editing protected files.`;
	return `# RELAY: FIX (round ${c.round} of ${c.maxRounds})
${NOT_A_CHAT}

WORKTREE: ${c.worktree}
SPEC: ${c.spec}
${timeBudget(c.timeoutMs ?? IMPLEMENT_TIMEOUT_MS)}
${tests}

FINDINGS (fix each, or dispute it with a concrete reason):
${c.findings.map(findingLine).join("\n") || "- (none)"}

RULES:
- You may run the test command: \`${c.test}\`
${protectedRule(c.protectedPaths)}
${gitRule(c.worktree)}
- Follow loaded coding instructions and the existing codebase's conventions (including the language used for comments).
- Stay inside WORKTREE, and do not commit or push; the relay inspects uncommitted changes inside WORKTREE only.

OUTPUT -> ${c.outPath}:
One line per finding ID above:
F-001: fixed
F-002: disputed — <reason>
If you cannot proceed because SPEC is contradictory or the environment is broken (missing dependency, broken test command), include a line:
BLOCKED: <reason>
`;
}

export interface ReviewContext {
	axis: Axis;
	worktree: string;
	spec: string;
	diffPath: string;
	previous: Finding[];
	outPath: string;
	timeoutMs?: number;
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
You are a fresh reviewer. Read the code in WORKTREE yourself; the diff is only a starting point.

WORKTREE: ${c.worktree}
SPEC: ${c.spec}
DIFF: ${c.diffPath}
FOCUS: ${AXIS_FOCUS[c.axis]}
${timeBudget(c.timeoutMs ?? REVIEW_TIMEOUT_MS)}

RULES:
${gitRule(c.worktree)}

PREVIOUS FINDINGS ON THIS AXIS:
${previous}
For each one with status "fixed", check the code and give a verdict: "resolved" or "open".
Do not report previous findings again as new findings; update them via "verdicts".

OUTPUT -> ${c.outPath}:
Free notes are allowed, but the file must end with one \`\`\`json block:
\`\`\`json
{"verdicts":[{"id":"F-001","status":"resolved"}],
 "findings":[{"file":"path/relative/to/worktree","line":12,"severity":"major","quote":"exact text copied from that line","problem":"what is wrong and why"}]}
\`\`\`
- severity: critical | major | minor
- quote must be copied verbatim from the file within 5 lines of "line". Findings whose quote is not found there are discarded automatically.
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
	timeoutMs?: number;
}

/** 受入テスト作成の依頼。実装役の文脈は渡さない（spec とプロジェクトだけ）。 */
export function acceptanceLetter(c: AcceptanceContext): string {
	return `# RELAY: ACCEPTANCE TESTS
${NOT_A_CHAT}
You write acceptance tests before implementation. The feature is not implemented yet; another agent will implement it later against your tests, which will be protected from edits.

WORKTREE: ${c.worktree}
SPEC: ${c.spec} (use its acceptance criteria / Given-When-Then)
TEST DIR: ${c.worktree}/${c.dir}
TEST COMMAND: \`${c.test}\` (run from WORKTREE; your tests must be picked up by it)
${timeBudget(c.timeoutMs ?? IMPLEMENT_TIMEOUT_MS)}

DO:
- One acceptance criterion = one test. Copy Given / When / Then 1:1 into the test name and comments.
- Follow loaded coding instructions and the project's existing test framework and conventions (including comment language). Test behavior from the outside; do not presume internal structure.
- No skip, no xfail, no always-failing asserts. Each test must fail only because the feature is not implemented yet.
- Criteria that cannot be checked mechanically (look and feel, UX): do not fake them. List them under MANUAL.
- Run the test command and confirm your new tests fail.
${gitRule(c.worktree)}

DO NOT:
- Change anything outside TEST DIR. Changes outside it abort the whole job.
- Implement the feature, commit, or push; the relay checks uncommitted changes inside TEST DIR only.

OUTPUT -> ${c.outPath}:
TESTS:
- <criterion> -> <file>::<test name>
MANUAL:
- <criterion that needs a human check>   (or "- none")
`;
}

/** 受入テストが実装前から通ってしまったときの追いの指示。 */
export const REWRITE_RED =
	"The test command passes although nothing is implemented, so your tests verify nothing. Rewrite them so they fail until the feature in SPEC is implemented (still only inside TEST DIR).";
