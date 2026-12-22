// 1 回の実行（run / revise）の起動・合流・待ち受け・停止。
// 本体は systemd のユニットで動き、進捗と結果を郵便受けの runs/<実行 ID>/ に書く。
// 呼び出し側はそのファイルを読んで待つだけなので、途中で消えても本体には影響しない。
import { createHash, randomBytes } from "node:crypto";
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { log, setLogFile } from "./log";
import { type RunResult, recordAbort, reviseTask, runTask } from "./loop";
import { taskPaths } from "./paths";
import type { RawFinding } from "./review";
import type { Task } from "./task";
import { activeRunId, canUseUnits, startUnit, stopUnit } from "./unit";

/** ユニットの中で本体を動かす内部サブコマンド。 */
export const BODY_COMMAND = "__body";

const POLL_MS = 500;
/** ユニットの生死を確かめる間隔（ポーリング何回ごとか）。 */
const LIVENESS_EVERY = 6;
/** systemd への問い合わせが続けて失敗したときに諦める回数。 */
const MAX_QUERY_FAILURES = 20;
const START_ATTEMPTS = 3;

/** 本体が残す結果。run / revise が受け付けられなかったときは error だけが入る。 */
export type JobOutput = { result: RunResult } | { error: string };

/** 1 回の実行の記録の置き場所。 */
export interface RunFiles {
	id: string;
	dir: string;
	log: string;
	output: string;
	findings: string;
	stop: string;
	delivered: string;
}

function runsDir(task: Task): string {
	return join(taskPaths(task.repoKey, task.name).taskDir, "runs");
}

export function runFiles(task: Task, id: string): RunFiles {
	const dir = join(runsDir(task), id);
	return {
		id,
		dir,
		log: join(dir, "run.log"),
		output: join(dir, "output.json"),
		findings: join(dir, "findings.json"),
		stop: join(dir, "stop-reason"),
		delivered: join(dir, "delivered"),
	};
}

/** タスクのユニット名。郵便受けの場所を混ぜ、同名の別リポジトリや別の XDG_STATE_HOME と衝突させない。 */
export function unitName(task: Task): string {
	const { taskDir } = taskPaths(task.repoKey, task.name);
	const safe = `${task.repoKey}-${task.name}`
		.replace(/[^A-Za-z0-9._-]/g, "_")
		.slice(0, 120);
	const hash = createHash("sha256").update(taskDir).digest("hex").slice(0, 8);
	return `relay-${safe}-${hash}.service`;
}

/** 名前順が時刻順になる実行 ID。 */
function newRunId(): string {
	const stamp = new Date().toISOString().replace(/[-:.]/g, "");
	return `${stamp}-${randomBytes(3).toString("hex")}`;
}

/** 新しい実行の置き場所を作る。 */
function createRun(task: Task): RunFiles {
	const files = runFiles(task, newRunId());
	mkdirSync(files.dir, { recursive: true });
	return files;
}

/** 最新の実行を指す runs/latest を張り替える。 */
function pointLatest(task: Task, files: RunFiles): void {
	const link = join(runsDir(task), "latest");
	rmSync(link, { force: true });
	symlinkSync(files.id, link);
}

export function readOutput(files: RunFiles): JobOutput | null {
	if (!existsSync(files.output)) return null;
	return JSON.parse(readFileSync(files.output, "utf8")) as JobOutput;
}

/** 読む側が書きかけを見ないよう、別名で書いてから置き換える。 */
function writeOutput(files: RunFiles, output: JobOutput): void {
	const temp = `${files.output}.${process.pid}.tmp`;
	writeFileSync(temp, `${JSON.stringify(output)}\n`);
	renameSync(temp, files.output);
}

/** 結果を呼び出し側に渡し終えた印を付ける。 */
export function markDelivered(files: RunFiles): void {
	writeFileSync(files.delivered, "");
}

/** 直近の実行が、誰にも渡っていない結果を残していれば返す。待つ側が消えた間に終わった場合に当たる。 */
export function undelivered(task: Task): RunFiles | null {
	if (!existsSync(runsDir(task))) return null;
	const last = readdirSync(runsDir(task))
		.filter((name) => name !== "latest")
		.sort()
		.at(-1);
	if (!last) return null;
	const files = runFiles(task, last);
	const output = readOutput(files);
	if (!output || !("result" in output) || existsSync(files.delivered))
		return null;
	return files;
}

/** 今動いている実行。無ければ null。 */
export function activeRun(task: Task): RunFiles | null {
	if (!canUseUnits()) return null;
	const id = activeRunId(unitName(task));
	return id === null ? null : runFiles(task, id);
}

/** 本体。ユニットの中、または前面で動き、結果を必ずファイルに残す。 */
export async function runBody(task: Task, files: RunFiles): Promise<JobOutput> {
	pointLatest(task, files);
	let output: JobOutput;
	try {
		const result = existsSync(files.findings)
			? await reviseTask(
					task,
					JSON.parse(readFileSync(files.findings, "utf8")) as RawFinding[],
				)
			: await runTask(task);
		output = { result };
	} catch (error) {
		log(`異常終了: ${(error as Error).stack ?? error}`);
		output = { error: (error as Error).message };
	}
	writeOutput(files, output);
	return output;
}

export interface Finished {
	files: RunFiles;
	output: JobOutput;
}

/**
 * run。動いている実行があれば合流し、渡っていない結果があればそれを返し、どちらも無ければ新しく始める。
 */
export async function runJob(task: Task, taskPath: string): Promise<Finished> {
	const running = activeRun(task);
	if (running) return joinJob(task, running);
	const left = undelivered(task);
	if (left) {
		log(`前回の実行（${left.id}）の結果がまだ渡っていないため、それを返す`);
		return { files: left, output: readOutput(left) as JobOutput };
	}
	return startJob(task, taskPath, null);
}

/** revise。動いている実行には指摘を足せないため、合流せずエラーにする。 */
export async function reviseJob(
	task: Task,
	taskPath: string,
	findings: RawFinding[],
): Promise<Finished> {
	if (activeRun(task)) throw new Error(runningMessage(task));
	return startJob(task, taskPath, findings);
}

export function runningMessage(task: Task): string {
	return `実行中のタスク: ${task.name}（\`run\` で待ち受けに合流するか、\`stop\` で止める）`;
}

function joinJob(task: Task, files: RunFiles): Promise<Finished> {
	log(`実行中の本体に合流する（ログ: ${files.log}）`);
	return waitJob(task, files, sizeOf(files.log));
}

async function startJob(
	task: Task,
	taskPath: string,
	findings: RawFinding[] | null,
): Promise<Finished> {
	const files = createRun(task);
	if (findings) writeFileSync(files.findings, JSON.stringify(findings));
	if (!canUseUnits()) return runForeground(task, files);
	const argv = [
		process.execPath,
		join(import.meta.dir, "main.ts"),
		BODY_COMMAND,
		taskPath,
		files.id,
	];
	let problem = "";
	for (let i = 0; i < START_ATTEMPTS; i++) {
		const failed = startUnit(unitName(task), files.id, files.log, argv);
		if (failed === null) {
			log(`本体を ${unitName(task)} で開始（ログ: ${files.log}）`);
			return waitJob(task, files, 0);
		}
		problem = failed;
		// ほぼ同時に始めた別の呼び出しに先を越されたときは、そちらに合流する
		const other = activeRun(task);
		if (other) {
			rmSync(files.dir, { recursive: true, force: true });
			if (findings) throw new Error(runningMessage(task));
			return joinJob(task, other);
		}
		await Bun.sleep(POLL_MS);
	}
	rmSync(files.dir, { recursive: true, force: true });
	throw new Error(`本体のユニットを起動できない: ${problem}`);
}

async function runForeground(task: Task, files: RunFiles): Promise<Finished> {
	setLogFile(files.log);
	log(`systemd のユーザーユニットを使わず前面で実行する（ログ: ${files.log}）`);
	try {
		return { files, output: await runBody(task, files) };
	} finally {
		setLogFile(null);
	}
}

/** 結果のファイルができるまで待ち、その間のログを標準エラーへ流す。 */
async function waitJob(
	task: Task,
	files: RunFiles,
	logOffset: number,
): Promise<Finished> {
	let offset = logOffset;
	let failures = 0;
	for (let tick = 1; ; tick++) {
		offset = relayLog(files.log, offset);
		const output = readOutput(files);
		if (output) {
			relayLog(files.log, offset);
			return { files, output };
		}
		if (tick % LIVENESS_EVERY === 0) {
			try {
				if (activeRunId(unitName(task)) !== files.id)
					return { files, output: settle(task, files) };
				failures = 0;
			} catch (error) {
				if (++failures >= MAX_QUERY_FAILURES) throw error;
			}
		}
		await Bun.sleep(POLL_MS);
	}
}

/** 終わったのに結果が無い実行（停止・強制終了）を failed として締めくくる。結果があればそれを返す。 */
function settle(task: Task, files: RunFiles): JobOutput {
	const existing = readOutput(files);
	if (existing) return existing;
	const reason = existsSync(files.stop)
		? readFileSync(files.stop, "utf8")
		: `本体が結果を残さずに終了した（ログ: ${files.log}）`;
	const output = { result: recordAbort(task, reason) };
	writeOutput(files, output);
	return output;
}

/** 動いている本体を止める。止めた実行の結果は failed になり、次の run で続きから再開できる。 */
export function stopJob(task: Task): Finished | null {
	const files = activeRun(task);
	if (!files) return null;
	writeFileSync(files.stop, "relay-post stop で停止した");
	stopUnit(unitName(task));
	const output = settle(task, files);
	markDelivered(files);
	return { files, output };
}

function sizeOf(path: string): number {
	return existsSync(path) ? statSync(path).size : 0;
}

/** path の offset 以降を標準エラーへ流し、次の offset を返す。 */
function relayLog(path: string, offset: number): number {
	const length = sizeOf(path) - offset;
	if (length <= 0) return offset;
	const buffer = Buffer.alloc(length);
	const fd = openSync(path, "r");
	try {
		const read = readSync(fd, buffer, 0, length, offset);
		process.stderr.write(buffer.subarray(0, read));
		return offset + read;
	} finally {
		closeSync(fd);
	}
}
