// 実装とレビューの往復を、上限回数つきで回す。判定はすべてコードで行う。
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	AgentError,
	ask,
	askAgain,
	type Conversation,
	describeFailure,
	ensureAgyGuard,
	ensureAgyRulesExclude,
	findAgyConversation,
	launchFor,
	waitReady,
} from "./agents";
import { agySandboxGrants } from "./agy-sandbox";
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
	IMPLEMENT_TIMEOUT_MS,
	implementLetter,
	REVIEW_TIMEOUT_MS,
	REWRITE_RED,
	REWRITE_REVIEW,
	reviewLetter,
} from "./letters";
import { log } from "./log";
import {
	candidatesFor,
	pickFor,
	type Role,
	reviewRole,
	sameVendor,
	vendorOf,
} from "./models";
import { roundDir, type TaskPaths, taskPaths } from "./paths";
import {
	type Axis,
	parseBlocked,
	parseReply,
	parseReview,
	type RawFinding,
	type ReviewOut,
	verifyQuote,
} from "./review";
import {
	closePane,
	findSession,
	killSession,
	type Launch,
	newSession,
	openPane,
	type Pane,
	StatusWatcher,
} from "./rex";
import type { Task } from "./task";

export { IMPLEMENT_TIMEOUT_MS, REVIEW_TIMEOUT_MS };

const AXES: readonly Axis[] = ["spec", "safety"];
const TEST_TIMEOUT_MS = 30 * 60_000;
const GUARD_QUOTE = "(protected file was modified)";
/** 差し戻しのラウンドの段階名。run の "fix"（レビューのあとの修正）と区別する。 */
const REVISE_FIX = "revise-fix";
/** 差し戻しのラウンドを始めた印。修正より前に記録する。 */
const REVISE_ROUND = "revise-round";
/** 差し戻しのラウンドで、レビューとテストの判定まで終えた印。 */
const ROUND_END = "end";
/** 差し戻しのラウンドを合意で終えた印。 */
const REVISE_AGREED = "revise-agreed";

export type Outcome =
	| "agreed"
	| "max_rounds"
	| "blocked"
	| "failed"
	| "acceptance_only";

/** 台帳の通しラウンド番号を、現在のバッチ（通常実行または差し戻し）内の往復番号に直す。 */
export function batchRound(round: number, reviseStart: number | null): number {
	return reviseStart === null ? round : round - reviseStart + 1;
}

export interface RunResult {
	outcome: Outcome;
	rounds: number;
	resultPath: string;
	diffPath: string;
	/** revise で、引用が見つからず捨てたユーザーの指摘の件数。 */
	rejected?: number;
}

/** 1 タスクを最初から（または台帳の続きから）最後まで回す。 */
export async function runTask(task: Task): Promise<RunResult> {
	return withRun(task, (run) => run.execute());
}

/** ユーザーの指摘で差し戻し、実装役の会話を再開して直させる。締めたタスクや未実行のタスクはエラー。 */
export async function reviseTask(
	task: Task,
	findings: RawFinding[],
): Promise<RunResult> {
	return withRun(task, (run, ledger) => {
		if (ledger.closedAt())
			throw new Error(`締めたタスクは差し戻せない: ${task.name}`);
		if (!ledger.stageDone(0, "implement"))
			throw new Error(`初回の実装が済んでいないタスク: ${task.name}`);
		return run.revise(findings);
	});
}

/** タスクを締めたかどうか。 */
export function isClosed(task: Task): boolean {
	const paths = taskPaths(task.repoKey, task.name);
	const ledger = Ledger.open(paths.ledger, task.name);
	try {
		return ledger.closedAt() !== null;
	} finally {
		ledger.close();
	}
}

/** タスクを締める。実装役の会話 ID を捨て、Rex のセッションが残っていれば閉じる。worktree とブランチは残す。 */
export function closeTask(task: Task): void {
	const paths = taskPaths(task.repoKey, task.name);
	const ledger = Ledger.open(paths.ledger, task.name);
	try {
		if (ledger.base() === null)
			throw new Error(`まだ run していないタスク: ${task.name}`);
		ledger.markClosed();
	} finally {
		ledger.close();
	}
	closeLeftSession(sessionLabel(task));
}

/**
 * 本体が結果を残さずに終わったタスク（明示的な停止・強制終了）を failed として記録する。
 * 残った Rex セッションも閉じ、エージェントだけが動き続けないようにする。
 */
export function recordAbort(task: Task, reason: string): RunResult {
	closeLeftSession(sessionLabel(task));
	const paths = taskPaths(task.repoKey, task.name);
	const ledger = Ledger.open(paths.ledger, task.name);
	try {
		return new Run(task, paths, ledger).abort(reason);
	} finally {
		ledger.close();
	}
}

/** 残っている Rex セッションを閉じる。Rex が動いていないなどで閉じられなくても、締めは済んでいるので警告に留める。 */
function closeLeftSession(label: string): void {
	try {
		const session = findSession(label);
		if (session) killSession(session);
	} catch (error) {
		console.error(
			`Rex のセッション ${label} を閉じられなかった: ${(error as Error).message}`,
		);
	}
}

function sessionLabel(task: Task): string {
	return `relay·${task.repoKey}·${task.name}`;
}

async function withRun(
	task: Task,
	body: (run: Run, ledger: Ledger) => Promise<RunResult>,
): Promise<RunResult> {
	const paths = taskPaths(task.repoKey, task.name);
	mkdirSync(paths.taskDir, { recursive: true });
	ensureAgyRulesExclude(paths.root);
	ensureAgyGuard(paths.root);
	const ledger = Ledger.open(paths.ledger, task.name);
	const run = new Run(task, paths, ledger);
	try {
		return await body(run, ledger);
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
	private rejected: number | undefined;
	/** 新規に起動した Claude の会話 ID。最初の依頼を送り終えるまで台帳に入れない（会話が保存される前に再開しないため）。 */
	private pendingSession: string | undefined;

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
		if (this.ledger.blockedReason() !== null) {
			this.rounds = this.recordedRounds();
			return this.finish("blocked");
		}
		return this.guarded(async () => {
			await this.startSession();
			await this.acceptanceOnce();
			this.fixProtectedBaseline();
			if (this.task.acceptance?.only) return this.finish("acceptance_only");
			if (await this.implementOnce()) return this.finish("blocked");
			if (this.ledger.reviseStart() !== null) return await this.reviseLoop();
			return await this.reviewLoop();
		});
	}

	/** 外から止められた実行を failed として締めくくる。 */
	abort(reason: string): RunResult {
		this.base = this.ledger.base() ?? "";
		this.rounds = this.recordedRounds();
		this.ledger.note(`中断: ${reason}`);
		return this.finish("failed");
	}

	/** 台帳に残っている最後のラウンドから、現在のバッチで進んだ往復数を求める。 */
	private recordedRounds(): number {
		const latest = this.ledger.lastRound();
		if (latest === 0) return 0;
		return batchRound(latest, this.ledger.reviseStart());
	}

	/** 差し戻しのバッチの上限のラウンド。maxRounds を増やせば上限も延びる。 */
	private reviseLast(start: number): number {
		return start + this.task.maxRounds - 1;
	}

	/** 差し戻しのバッチが、合意・上限・詰まりで終わる前（中断を含む）か。 */
	private reviseUnfinished(): boolean {
		if (this.ledger.blockedReason() !== null) return false;
		const start = this.ledger.reviseStart();
		if (start === null) return false;
		const latest = this.ledger.lastRound();
		if (!this.ledger.stageDone(latest, ROUND_END)) return true;
		return (
			!this.ledger.stageDone(latest, REVISE_AGREED) &&
			latest < this.reviseLast(start)
		);
	}

	/**
	 * ユーザーの指摘を台帳に足し、新しいバッチとして台帳の最後のラウンドの次から「修正 → レビュー → テスト」を回す。
	 * 未完了のバッチがあればエラーにする。引用は毎回照合し、見つからない指摘は捨て、全件捨てたら何もせず failed にする。
	 */
	async revise(raws: RawFinding[]): Promise<RunResult> {
		if (this.reviseUnfinished())
			throw new Error(
				`未完了の差し戻しがある。\`relay-post run\` で続きを再開せよ: ${this.task.name}`,
			);
		this.base = this.ledger.base() ?? "";
		this.protectedPrint = this.ledger.protectedPrint();
		const verified = raws.filter((raw) => verifyQuote(this.task.worktree, raw));
		this.rejected = raws.length - verified.length;
		if (this.rejected > 0)
			this.ledger.note(
				`差し戻し: 引用が見つからない指摘を捨てた（${this.rejected} 件）`,
			);
		if (verified.length === 0) return this.finish("failed");
		this.ledger.setBlockedReason(null);
		const start = this.ledger.lastRound() + 1;
		this.ledger.markStage(start, REVISE_ROUND);
		this.ledger.setReviseStart(start);
		for (const raw of verified) this.ledger.addUserFinding(raw, start);
		log(
			`差し戻し: ユーザーの指摘 ${verified.length} 件を r${start} から直させる`,
		);
		return this.guarded(async () => {
			await this.startSession();
			return await this.reviseLoop();
		});
	}

	/** 中断を記録して failed にする。AgentError なら画面を残す。 */
	private async guarded(work: () => Promise<RunResult>): Promise<RunResult> {
		try {
			return await work();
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
		this.stopSession();
	}

	/**
	 * タスク専用の Rex セッションを立て、実装役を起動する。前回の残りは閉じる。
	 * 台帳に会話 ID があれば再開し、再開できなければ新しい会話で起動し直す。
	 */
	private async startSession(): Promise<void> {
		const label = sessionLabel(this.task);
		const stale = findSession(label);
		if (stale) killSession(stale);
		const saved = this.ledger.implSession();
		if (saved) {
			try {
				await this.launchImplementer(label, { resume: saved });
				log(`セッション ${label} を開始（実装役の会話を再開）`);
				return;
			} catch (error) {
				// 再開の起動はすぐ終了してペインごと消えることがあり、rex の失敗（AgentError でない）も含めて新規へ落とす
				if (error instanceof AgentError)
					writeFileSync(
						join(this.paths.taskDir, "resume-error-screen.txt"),
						error.screen,
					);
				this.ledger.note(
					`実装役の会話（${saved}）を再開できず新規で起動: ${(error as Error).message}`,
				);
				this.ledger.setImplSession(null);
				this.stopSession();
				// rex の途中で失敗するとセッションの ID を受け取れていないため、ラベルで探して閉じる
				closeLeftSession(label);
			}
		}
		const newId =
			vendorOf(this.task.implementer) === "claude"
				? crypto.randomUUID()
				: undefined;
		await this.launchImplementer(label, { newId });
		this.pendingSession = newId;
		log(`セッション ${label} を開始`);
	}

	/** このタスクの worktree で動かすための起動コマンド。 */
	private launch(model: string, conversation?: Conversation): Launch {
		const grants =
			vendorOf(model) === "gemini" ? agySandboxGrants(this.task.worktree) : [];
		return launchFor(model, this.paths.root, conversation, grants);
	}

	/** 実装役のペインでセッションを立て、入力を受け付けるまで待つ。 */
	private async launchImplementer(
		label: string,
		conversation: Conversation,
	): Promise<void> {
		const model = this.task.implementer;
		this.implementer = newSession(
			label,
			`impl · ${model}`,
			this.task.worktree,
			this.launch(model, conversation),
		);
		this.session = this.implementer.session;
		this.watcher = new StatusWatcher(this.session);
		await waitReady(this.implementer);
	}

	/** 立てたセッションと監視を片付ける。 */
	private stopSession(): void {
		this.watcher?.close();
		this.watcher = null;
		const session = this.session;
		this.session = "";
		this.implementer = null;
		if (!session) return;
		try {
			killSession(session);
		} catch (error) {
			// 起動したプログラムが終了して、セッションが既に消えていることがある
			log(`セッションを閉じられなかった: ${(error as Error).message}`);
		}
	}

	/**
	 * 実装役に依頼を送り終えたあとに、会話 ID を台帳に残す。
	 * Claude は起動時に決めた ID を、agy は会話記録から探した ID を入れる。
	 */
	private rememberConversation(inPath: string): void {
		if (this.ledger.implSession()) return;
		if (vendorOf(this.task.implementer) === "claude") {
			if (this.pendingSession) this.ledger.setImplSession(this.pendingSession);
			return;
		}
		let id: string | null = null;
		try {
			id = findAgyConversation(inPath);
		} catch (error) {
			this.ledger.note(
				`agy の会話記録を読めなかった: ${(error as Error).message}`,
			);
		}
		if (id) this.ledger.setImplSession(id);
		else
			this.ledger.note(
				`agy の会話 ID が見つからない（${inPath}）。次回は新しい会話で起動する`,
			);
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
				this.launch(model),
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
					timeoutMs: IMPLEMENT_TIMEOUT_MS,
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

	private async implementOnce(): Promise<boolean> {
		if (this.ledger.stageDone(0, "implement")) return false;
		const dir = this.ensureRoundDir(0);
		const inPath = join(dir, "impl-in.md");
		const outPath = join(dir, "impl-out.md");
		log("実装を依頼");
		const text = await ask(
			this.requireImplementer(),
			this.requireWatcher(),
			inPath,
			outPath,
			implementLetter({
				...this.implementContext(),
				outPath,
				timeoutMs: IMPLEMENT_TIMEOUT_MS,
			}),
			IMPLEMENT_TIMEOUT_MS,
		);
		this.rememberConversation(inPath);
		this.ledger.markStage(0, "implement");
		return this.checkBlocked(0, text);
	}

	private async reviewLoop(): Promise<RunResult> {
		for (let round = 1; round <= this.task.maxRounds; round++) {
			this.rounds = round;
			const tests = await this.reviewAndTest(round);
			if (this.ledger.blockingCount() === 0 && tests.ok)
				return this.finish("agreed");
			if (round === this.task.maxRounds) break;
			if (!this.ledger.stageDone(round, "fix")) {
				if (await this.fix(round, tests)) return this.finish("blocked");
				this.ledger.markStage(round, "fix");
			}
		}
		return this.finish("max_rounds");
	}

	/**
	 * 差し戻しのバッチの往復。各ラウンドは「修正 → レビュー → テスト → 合意 / 上限」の順で回す。
	 * 起点と上限は台帳のバッチの起点から決め、判定まで済んだラウンドは飛ばす（最後に判定したラウンドは確かめ直す）。
	 */
	private async reviseLoop(): Promise<RunResult> {
		const start = this.ledger.reviseStart();
		if (start === null) throw new Error("差し戻しのバッチが台帳に無い");
		const last = this.reviseLast(start);
		const latest = this.ledger.lastRound();
		for (let round = start; round <= last; round++) {
			this.rounds = batchRound(round, start);
			if (this.ledger.stageDone(round, ROUND_END) && round < latest) continue;
			const tests = await this.reviseRound(round);
			if (tests === "blocked") return this.finish("blocked");
			if (this.ledger.blockingCount() === 0 && tests.ok) {
				this.ledger.markStage(round, REVISE_AGREED);
				return this.finish("agreed");
			}
		}
		return this.finish("max_rounds");
	}

	/** 差し戻しの 1 ラウンド。済んだ段階は飛ばす。詰まり申告時は "blocked" を返す。 */
	private async reviseRound(
		round: number,
	): Promise<{ ok: boolean; log: string } | "blocked"> {
		const dir = this.ensureRoundDir(round);
		this.ledger.markStage(round, REVISE_ROUND);
		if (!this.ledger.stageDone(round, REVISE_FIX)) {
			if (await this.fix(round, this.runTests(dir, "pre-fix-test.log")))
				return "blocked";
			this.ledger.markStage(round, REVISE_FIX);
		}
		const tests = await this.reviewAndTest(round);
		this.ledger.markStage(round, ROUND_END);
		return tests;
	}

	/** 差分を取り、保護ファイルを確かめ、2 軸のレビュー（済んでいれば飛ばす）とテストを回す。 */
	private async reviewAndTest(
		round: number,
	): Promise<{ ok: boolean; log: string }> {
		const dir = this.ensureRoundDir(round);
		const diffPath = join(dir, "diff.patch");
		writeFileSync(diffPath, diffFromBase(this.task.worktree, this.base));
		this.checkGuard(round);
		if (!this.ledger.stageDone(round, "review")) {
			await Promise.all(AXES.map((axis) => this.review(round, axis, diffPath)));
			this.ledger.markStage(round, "review");
		}
		const tests = this.runTests(dir);
		log(
			`r${round}: ブロッキング ${this.ledger.blockingCount()} 件、テスト ${tests.ok ? "成功" : "失敗"}`,
		);
		return tests;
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
			reviewRole(this.task.heavy),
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
				const screen = join(
					this.paths.taskDir,
					`fallback-screen-${role}-${model}.txt`,
				);
				writeFileSync(screen, error.screen);
				this.ledger.note(
					`${model} が使えず次へ落とした（${purpose}）: ${why}（画面: ${screen}）`,
				);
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
			this.launch(model),
		);
		try {
			await waitReady(pane);
			const outPath = join(dir, `review-${axis}-out.md`);
			const previous = this.ledger
				.findings()
				.filter((f) => judgedBy(f, axis) && f.status !== "resolved");
			log(`r${round}: ${axis} のレビューを ${model} に依頼`);
			const body = reviewLetter({
				axis,
				worktree: this.task.worktree,
				spec: this.task.spec,
				diffPath,
				previous,
				outPath,
				timeoutMs: REVIEW_TIMEOUT_MS,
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
				.filter((f) => judgedBy(f, axis))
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

	/** 実装役に直させ、返事で状態を更新する。保護ファイルの指摘は異議を受け付けない。詰まり申告時は true を返す。 */
	private async fix(
		round: number,
		tests: { ok: boolean; log: string },
	): Promise<boolean> {
		const dir = roundDir(this.paths, round);
		const findings = this.ledger.pending();
		const outPath = join(dir, "impl-out.md");
		const inPath = join(dir, "impl-in.md");
		log(`r${round}: 修正を依頼（${findings.length} 件）`);
		const body = fixLetter({
			...this.implementContext(),
			outPath,
			timeoutMs: IMPLEMENT_TIMEOUT_MS,
			round: batchRound(round, this.ledger.reviseStart()),
			maxRounds: this.task.maxRounds,
			findings,
			testsOk: tests.ok,
			testLog: tests.log,
		});
		const text = await ask(
			this.requireImplementer(),
			this.requireWatcher(),
			inPath,
			outPath,
			body,
			IMPLEMENT_TIMEOUT_MS,
		);
		this.rememberConversation(inPath);
		const replies = parseReply(text);
		for (const f of findings) {
			const reply = replies.get(f.id);
			if (!reply) continue;
			if (reply.status === "disputed" && f.axis !== "guard")
				this.ledger.setStatus(f.id, "disputed", reply.reason);
			if (reply.status === "fixed") this.ledger.setStatus(f.id, "fixed");
		}
		return this.checkBlocked(round, text);
	}

	/** 実装役の出力に BLOCKED 行があれば台帳に記録して true を返す。 */
	private checkBlocked(round: number, text: string): boolean {
		const reason = parseBlocked(text);
		if (reason === null) return false;
		this.ledger.setBlockedReason(reason);
		this.ledger.note(`詰まり（r${round}）: ${reason}`);
		log(`r${round}: 実装役が詰まりを申告: ${reason}`);
		return true;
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
			...(this.rejected === undefined ? {} : { rejected: this.rejected }),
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

/** その軸のレビュアーが判定する指摘か。ユーザーの指摘は仕様軸のレビュアーが判定する。 */
function judgedBy(f: Finding, axis: Axis): boolean {
	return f.axis === axis || (f.axis === "user" && axis === "spec");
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
	const blocked = outcome === "blocked" ? ledger.blockedReason() : null;
	const section = (title: string, items: Finding[]) =>
		`## ${title}（${items.length}）\n\n${items.map(findingRow).join("\n") || "- なし"}\n`;
	return [
		`# relay 結果: ${task.name}`,
		"",
		`- 結果: ${outcome}`,
		...(blocked ? [`- 詰まりの理由: ${blocked}`] : []),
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
