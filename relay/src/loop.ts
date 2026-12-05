// 実装とレビューの往復を、上限回数つきで回す。判定はすべてコードで行う。
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	AgentError,
	ask,
	askAgain,
	describeFailure,
	launchFor,
	waitReady,
} from "./agents";
import {
	changedOutside,
	changedPaths,
	diffFromBase,
	dirtySnapshot,
	fingerprint,
	resolveRef,
} from "./git";
import { type Finding, Ledger } from "./ledger";
import {
	acceptanceLetter,
	fixLetter,
	implementLetter,
	REWRITE_RED,
	REWRITE_REVIEW,
	reviewLetter,
} from "./letters";
import { candidatesFor, pickFor, type Role, sameVendor } from "./models";
import { roundDir, type TaskPaths, taskPaths } from "./paths";
import {
	type Axis,
	parseReply,
	parseReview,
	type ReviewOut,
	verifyQuote,
} from "./review";
import {
	closePane,
	findSession,
	killSession,
	newSession,
	openPane,
	type Pane,
	StatusWatcher,
} from "./rex";
import type { Task } from "./task";

const AXES: readonly Axis[] = ["spec", "safety"];
const IMPLEMENT_TIMEOUT_MS = 60 * 60_000;
const REVIEW_TIMEOUT_MS = 30 * 60_000;
const TEST_TIMEOUT_MS = 30 * 60_000;
const GUARD_QUOTE = "(protected file was modified)";

export type Outcome = "agreed" | "max_rounds" | "failed" | "acceptance_only";

export interface RunResult {
	outcome: Outcome;
	rounds: number;
	resultPath: string;
	diffPath: string;
}

/** 1 タスクを最初から（または台帳の続きから）最後まで回す。 */
export async function runTask(task: Task): Promise<RunResult> {
	const paths = taskPaths(task.repoKey, task.name);
	mkdirSync(paths.taskDir, { recursive: true });
	const ledger = Ledger.open(paths.ledger, task.name);
	const run = new Run(task, paths, ledger);
	try {
		return await run.execute();
	} finally {
		run.dispose();
		ledger.close();
	}
}

class Run {
	private session = "";
	private watcher: StatusWatcher | null = null;
	private implementer: Pane | null = null;
	private readonly unavailable = new Set<string>();
	private base = "";
	private protectedPrint: Record<string, string> = {};
	private rounds = 0;

	constructor(
		private readonly task: Task,
		private readonly paths: TaskPaths,
		private readonly ledger: Ledger,
	) {}

	async execute(): Promise<RunResult> {
		this.base = this.ledger.ensureTask(
			resolveRef(this.task.worktree, this.task.base ?? "HEAD"),
			this.task.implementer,
			{},
		).base;
		try {
			await this.startSession();
			await this.acceptanceOnce();
			this.fixProtectedBaseline();
			if (this.task.acceptance?.only) return this.finish("acceptance_only");
			await this.implementOnce();
			return await this.reviewLoop();
		} catch (error) {
			if (error instanceof AgentError) {
				writeFileSync(
					join(this.paths.taskDir, "error-screen.txt"),
					error.screen,
				);
			}
			this.ledger.note(`中断: ${(error as Error).message}`);
			return this.finish("failed");
		}
	}

	dispose(): void {
		this.watcher?.close();
		if (this.session) killSession(this.session);
	}

	/** タスク専用の Rex セッションを立て、実装役を起動する。前回の残りは閉じる。 */
	private async startSession(): Promise<void> {
		const label = `relay·${this.task.repoKey}·${this.task.name}`;
		const stale = findSession(label);
		if (stale) killSession(stale);
		const model = this.task.implementer;
		this.implementer = newSession(
			label,
			`impl · ${model}`,
			this.task.worktree,
			launchFor(model, this.paths.root),
		);
		this.session = this.implementer.session;
		this.watcher = new StatusWatcher(this.session);
		log(`セッション ${label} を開始`);
		await waitReady(this.implementer);
	}

	/**
	 * 受入テスト作成役に、実装より先にテストを書かせる。作成役は実装役と別ベンダーの上位から選ぶ。
	 * 触ってよいのは acceptance.dir だけで、外を変えたらタスクを止める。実装前に通るテストは 1 回だけ書き直させる。
	 */
	private async acceptanceOnce(): Promise<void> {
		const acceptance = this.task.acceptance;
		if (!acceptance || this.ledger.stageDone(0, "acceptance")) return;
		const dir = this.ensureRoundDir(0);
		const before = dirtySnapshot(this.task.worktree);
		await this.withFallback("acceptance", "受入テスト作成", async (model) => {
			const pane = openPane(
				this.session,
				`accept · ${model}`,
				this.task.worktree,
				launchFor(model, this.paths.root),
			);
			try {
				await waitReady(pane);
				log(`受入テストを ${model} に依頼`);
				const outPath = join(dir, "acceptance-out.md");
				const body = acceptanceLetter({
					worktree: this.task.worktree,
					spec: this.task.spec,
					dir: acceptance.dir,
					test: this.task.test,
					outPath,
				});
				await ask(
					pane,
					this.requireWatcher(),
					join(dir, "acceptance-in.md"),
					outPath,
					body,
					IMPLEMENT_TIMEOUT_MS,
				);
				this.assertInside(before, acceptance.dir);
				if (this.runTests(dir, "acceptance-test.log").ok) {
					log("受入テストが実装前に通ったので書き直させる");
					await askAgain(
						pane,
						this.requireWatcher(),
						outPath,
						REWRITE_RED,
						IMPLEMENT_TIMEOUT_MS,
					);
					this.assertInside(before, acceptance.dir);
					if (this.runTests(dir, "acceptance-test.log").ok) {
						this.ledger.note(
							"⚠ 受入テストが実装前から通っている（書き直させても red にならなかった）。テストが何も検証していない可能性がある",
						);
					}
				}
			} finally {
				closePane(pane);
			}
		});
		this.ledger.markStage(0, "acceptance");
	}

	/** 受入テスト作成役が acceptance.dir の外を変えていたら止める。 */
	private assertInside(before: Record<string, string>, dir: string): void {
		const outside = changedOutside(
			before,
			dirtySnapshot(this.task.worktree),
			dir,
		);
		if (outside.length > 0) {
			throw new Error(
				`受入テスト作成役が ${dir} の外を変更した: ${outside.join(", ")}`,
			);
		}
	}

	/** 保護ファイルの基準を、受入テストを作り終えた時点で固定する（再実行では台帳の値を使う）。 */
	private fixProtectedBaseline(): void {
		if (!this.ledger.stageDone(0, "protect")) {
			this.ledger.setProtectedPrint(
				fingerprint(this.task.worktree, this.task.protectedPaths),
			);
			this.ledger.markStage(0, "protect");
		}
		this.protectedPrint = this.ledger.protectedPrint();
	}

	private async implementOnce(): Promise<void> {
		if (this.ledger.stageDone(0, "implement")) return;
		const dir = this.ensureRoundDir(0);
		log("実装を依頼");
		await ask(
			this.requireImplementer(),
			this.requireWatcher(),
			join(dir, "impl-in.md"),
			join(dir, "impl-out.md"),
			implementLetter({
				...this.implementContext(),
				outPath: join(dir, "impl-out.md"),
			}),
			IMPLEMENT_TIMEOUT_MS,
		);
		this.ledger.markStage(0, "implement");
	}

	private async reviewLoop(): Promise<RunResult> {
		for (let round = 1; round <= this.task.maxRounds; round++) {
			this.rounds = round;
			const dir = this.ensureRoundDir(round);
			const diffPath = join(dir, "diff.patch");
			writeFileSync(diffPath, diffFromBase(this.task.worktree, this.base));
			this.checkGuard(round);
			if (!this.ledger.stageDone(round, "review")) {
				await Promise.all(
					AXES.map((axis) => this.review(round, axis, diffPath)),
				);
				this.ledger.markStage(round, "review");
			}
			const tests = this.runTests(dir);
			log(
				`r${round}: ブロッキング ${this.ledger.blockingCount()} 件、テスト ${tests.ok ? "成功" : "失敗"}`,
			);
			if (this.ledger.blockingCount() === 0 && tests.ok)
				return this.finish("agreed");
			if (round === this.task.maxRounds) break;
			if (!this.ledger.stageDone(round, "fix")) {
				await this.fix(round, tests);
				this.ledger.markStage(round, "fix");
			}
		}
		return this.finish("max_rounds");
	}

	/** 保護対象のファイルが書き換えられていたら、取り下げられない Critical として載せる。 */
	private checkGuard(round: number): void {
		const now = fingerprint(this.task.worktree, this.task.protectedPaths);
		const changed = new Set(changedPaths(this.protectedPrint, now));
		for (const file of changed) {
			const raw = {
				file,
				line: 1,
				severity: "critical" as const,
				quote: GUARD_QUOTE,
				problem: "Protected file was modified. Restore it exactly.",
			};
			const id = this.ledger.addFinding("guard", raw, round);
			this.ledger.setStatus(id, "open");
		}
		for (const f of this.ledger.findings()) {
			if (f.axis === "guard" && !changed.has(f.file))
				this.ledger.setStatus(f.id, "resolved");
		}
	}

	/** 1 軸のレビューを、使えるレビュアーが尽きるまで落としながら試す。 */
	private async review(
		round: number,
		axis: Axis,
		diffPath: string,
	): Promise<void> {
		const out = await this.withFallback(
			"review",
			`${axis} r${round} のレビュー`,
			(model) => this.reviewWith(model, round, axis, diffPath),
		);
		this.recordReview(round, axis, out);
	}

	/**
	 * レビュアー・受入テスト作成役の仕事を、候補の順に試す。
	 * 失敗したモデルはこの実行の間は外し（クォータ切れはまず戻らないため）、次の候補へ落とす。
	 * 実装役と同じベンダーに落ちたときは、結果に必ず残す。
	 */
	private async withFallback<T>(
		role: Role,
		purpose: string,
		work: (model: string) => Promise<T>,
	): Promise<T> {
		for (;;) {
			const model = pickFor(role, this.task.implementer, this.unavailable);
			if (sameVendor(model, this.task.implementer)) {
				this.ledger.note(
					`⚠ 別ベンダーが尽きたため、${purpose}を実装役（${this.task.implementer}）と同じベンダーの ${model} に任せた`,
				);
			}
			try {
				return await work(model);
			} catch (error) {
				if (!(error instanceof AgentError)) throw error;
				this.unavailable.add(model);
				const why = describeFailure(error);
				this.ledger.note(`${model} が使えず次へ落とした（${purpose}）: ${why}`);
				log(`${model} を外した: ${why}`);
				if (
					candidatesFor(role, this.task.implementer).every((m) =>
						this.unavailable.has(m),
					)
				) {
					throw error;
				}
			}
		}
	}

	private async reviewWith(
		model: string,
		round: number,
		axis: Axis,
		diffPath: string,
	): Promise<ReviewOut> {
		const dir = roundDir(this.paths, round);
		const pane = openPane(
			this.session,
			`review-${axis} r${round} · ${model}`,
			this.task.worktree,
			launchFor(model, this.paths.root),
		);
		try {
			await waitReady(pane);
			const outPath = join(dir, `review-${axis}-out.md`);
			const previous = this.ledger
				.findings()
				.filter((f) => f.axis === axis && f.status !== "resolved");
			log(`r${round}: ${axis} のレビューを ${model} に依頼`);
			const body = reviewLetter({
				axis,
				worktree: this.task.worktree,
				spec: this.task.spec,
				diffPath,
				previous,
				outPath,
			});
			let text = await ask(
				pane,
				this.requireWatcher(),
				join(dir, `review-${axis}-in.md`),
				outPath,
				body,
				REVIEW_TIMEOUT_MS,
			);
			let parsed = parseReview(text);
			if (!parsed) {
				text = await askAgain(
					pane,
					this.requireWatcher(),
					outPath,
					REWRITE_REVIEW,
					REVIEW_TIMEOUT_MS,
				);
				parsed = parseReview(text);
			}
			if (!parsed)
				throw new AgentError("レビュー出力を 2 回とも読めなかった", text);
			return parsed;
		} finally {
			closePane(pane);
		}
	}

	/** 判定と新しい指摘を台帳に入れる。引用が実在しない指摘は捨てる。 */
	private recordReview(round: number, axis: Axis, out: ReviewOut): void {
		const mine = new Map(
			this.ledger
				.findings()
				.filter((f) => f.axis === axis)
				.map((f) => [f.id, f]),
		);
		for (const v of out.verdicts) {
			const f = mine.get(v.id);
			if (f && (f.status === "fixed" || f.status === "open"))
				this.ledger.setStatus(f.id, v.status);
		}
		let dropped = 0;
		for (const raw of out.findings) {
			if (!verifyQuote(this.task.worktree, raw)) {
				dropped++;
				continue;
			}
			this.ledger.addFinding(axis, raw, round);
		}
		if (dropped > 0)
			this.ledger.note(
				`${axis} r${round}: 引用が実在しない指摘を ${dropped} 件捨てた`,
			);
	}

	private runTests(
		dir: string,
		fileName = "test.log",
	): { ok: boolean; log: string } {
		const logPath = join(dir, fileName);
		const r = Bun.spawnSync(["bash", "-lc", this.task.test], {
			cwd: this.task.worktree,
			stdout: "pipe",
			stderr: "pipe",
			timeout: TEST_TIMEOUT_MS,
		});
		writeFileSync(
			logPath,
			`$ ${this.task.test}\nexit: ${r.exitCode}\n\n${r.stdout}\n${r.stderr}`,
		);
		return { ok: r.exitCode === 0, log: logPath };
	}

	/** 実装役に直させ、返事で状態を更新する。保護ファイルの指摘は異議を受け付けない。 */
	private async fix(
		round: number,
		tests: { ok: boolean; log: string },
	): Promise<void> {
		const dir = roundDir(this.paths, round);
		const findings = this.ledger.pending();
		const outPath = join(dir, "impl-out.md");
		log(`r${round}: 修正を依頼（${findings.length} 件）`);
		const body = fixLetter({
			...this.implementContext(),
			outPath,
			round,
			findings,
			testsOk: tests.ok,
			testLog: tests.log,
		});
		const text = await ask(
			this.requireImplementer(),
			this.requireWatcher(),
			join(dir, "impl-in.md"),
			outPath,
			body,
			IMPLEMENT_TIMEOUT_MS,
		);
		const replies = parseReply(text);
		for (const f of findings) {
			const reply = replies.get(f.id);
			if (!reply) continue;
			if (reply.status === "disputed" && f.axis !== "guard")
				this.ledger.setStatus(f.id, "disputed", reply.reason);
			if (reply.status === "fixed") this.ledger.setStatus(f.id, "fixed");
		}
	}

	private finish(outcome: Outcome): RunResult {
		const diffPath = join(this.paths.taskDir, "final.diff");
		try {
			writeFileSync(diffPath, diffFromBase(this.task.worktree, this.base));
		} catch (error) {
			this.ledger.note(`最終差分を取れなかった: ${(error as Error).message}`);
		}
		writeFileSync(
			this.paths.result,
			resultMarkdown(
				this.task,
				outcome,
				this.rounds,
				this.ledger,
				this.paths,
				diffPath,
			),
		);
		log(`終了: ${outcome}（${this.rounds} ラウンド）`);
		return {
			outcome,
			rounds: this.rounds,
			resultPath: this.paths.result,
			diffPath,
		};
	}

	private implementContext() {
		return {
			worktree: this.task.worktree,
			spec: this.task.spec,
			test: this.task.test,
			protectedPaths: this.task.protectedPaths,
		};
	}

	private ensureRoundDir(round: number): string {
		const dir = roundDir(this.paths, round);
		mkdirSync(dir, { recursive: true });
		return dir;
	}

	private requireImplementer(): Pane {
		if (!this.implementer) throw new Error("実装役のペインが無い");
		return this.implementer;
	}

	private requireWatcher(): StatusWatcher {
		if (!this.watcher) throw new Error("イベントの監視が始まっていない");
		return this.watcher;
	}
}

function findingRow(f: Finding): string {
	const reason = f.reason ? ` — ${f.reason}` : "";
	return `- ${f.id} [${f.axis}/${f.severity}] \`${f.file}:${f.line}\` ${f.problem}${reason}`;
}

/** オーケストレーターに返す result.md。要約ではなく、原文の場所を示す。 */
function resultMarkdown(
	task: Task,
	outcome: Outcome,
	rounds: number,
	ledger: Ledger,
	paths: TaskPaths,
	diffPath: string,
): string {
	const all = ledger.findings();
	const section = (title: string, items: Finding[]) =>
		`## ${title}（${items.length}）\n\n${items.map(findingRow).join("\n") || "- なし"}\n`;
	return [
		`# relay 結果: ${task.name}`,
		"",
		`- 結果: ${outcome}`,
		`- ラウンド: ${rounds} / ${task.maxRounds}`,
		`- 実装役: ${task.implementer}`,
		`- 差分: ${diffPath}`,
		`- 郵便受け: ${paths.taskDir}`,
		`- 台帳: ${paths.ledger}`,
		...(task.acceptance
			? [
					`- 受入テスト: ${task.acceptance.dir}（対応表と手動確認の項目は ${roundDir(paths, 0)}/acceptance-out.md）`,
				]
			: []),
		"",
		section(
			"未解決",
			all.filter((f) => f.status === "open" || f.status === "fixed"),
		),
		section(
			"異議（裁定が必要）",
			all.filter((f) => f.status === "disputed"),
		),
		section(
			"解消済み",
			all.filter((f) => f.status === "resolved"),
		),
		`## 記録\n\n${
			ledger
				.notes()
				.map((n) => `- ${n}`)
				.join("\n") || "- なし"
		}\n`,
	].join("\n");
}

function log(message: string): void {
	console.error(`[relay ${new Date().toLocaleTimeString("ja-JP")}] ${message}`);
}
