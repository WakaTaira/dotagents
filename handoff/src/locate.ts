// 動いている AI の会話記録を探す。
import {
	closeSync,
	existsSync,
	openSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	readSync,
	statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { codexMeta } from "./codex";
import type { Agent } from "./item";
import type { Proc } from "./processes";

/** 起動時刻の丸めのずれを吸収する秒数。 */
const CLOCK_SLACK_SEC = 5;

export function locateTranscript(
	agent: Agent,
	proc: Proc,
	cwd: string,
): string {
	const find = { claude: claudePath, codex: codexPath, agy: agyPath }[agent];
	const path = find(proc, cwd);
	if (path) return path;
	throw new Error(
		`${agent} の会話記録が見つからない（まだ何も話していない会話は引き継げない）`,
	);
}

/** 画面に出ている会話の ID。裏へ移した会話を映しているときは、その裏の会話を指す。 */
function claudeSessionId(root: string, proc: Proc): string | null {
	const read = (...path: string[]) => {
		const file = join(root, ...path);
		return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
	};
	const session = read("sessions", `${proc.pid}.json`);
	const job =
		session?.parkedJobId ?? proc.args.match(/\sattach\s+([\da-f]+)/)?.[1];
	const shown = job ? read("jobs", job, "state.json") : session;
	return shown?.sessionId ?? null;
}

function claudePath(proc: Proc): string | null {
	const root = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
	const sessionId = claudeSessionId(root, proc);
	if (!sessionId) return null;
	const projects = join(root, "projects");
	const paths = readdirSync(projects).map((dir) =>
		join(projects, dir, `${sessionId}.jsonl`),
	);
	return paths.find((path) => existsSync(path)) ?? null;
}

/** プロセスが開いているファイル。Linux 以外では分からないため空を返す。 */
function openFiles(pid: number): string[] {
	const dir = `/proc/${pid}/fd`;
	if (!existsSync(dir)) return [];
	return readdirSync(dir).flatMap((fd) => {
		try {
			return [readlinkSync(join(dir, fd))];
		} catch {
			// 一覧を取った後に閉じられたファイル。
			return [];
		}
	});
}

function firstLine(path: string): string {
	const fd = openSync(path, "r");
	try {
		// Codex の先頭行には基本の指示文が丸ごと入るため、大きめに読む。
		const buffer = Buffer.alloc(1_000_000);
		const size = readSync(fd, buffer, 0, buffer.length, 0);
		return buffer.toString("utf8", 0, size).split("\n", 1)[0];
	} finally {
		closeSync(fd);
	}
}

const changedAt = (path: string) => statSync(path).mtimeMs;

const isSince = (path: string, proc: Proc) =>
	changedAt(path) >= Date.now() - (proc.age + CLOCK_SLACK_SEC) * 1000;

function newest(paths: string[]): string | null {
	return paths.toSorted((a, b) => changedAt(b) - changedAt(a))[0] ?? null;
}

function codexPath(proc: Proc, cwd: string): string | null {
	const isUser = (path: string) => codexMeta(firstLine(path))?.isUser === true;
	const opened = openFiles(proc.pid).filter(
		(path) => /rollout-.*\.jsonl$/.test(path) && isUser(path),
	);
	if (opened.length > 0) return newest(opened);
	const home = process.env.CODEX_HOME || join(homedir(), ".codex");
	const root = join(home, "sessions");
	if (!existsSync(root)) return null;
	const names = [...new Bun.Glob("**/rollout-*.jsonl").scanSync({ cwd: root })];
	const recent = names
		.map((name) => join(root, name))
		.filter((path) => isSince(path, proc) && isUser(path))
		.filter((path) => codexMeta(firstLine(path))?.cwd === cwd);
	return newest(recent);
}

function agyPath(proc: Proc, cwd: string): string | null {
	const root = join(homedir(), ".gemini", "antigravity-cli");
	const transcript = (id: string) =>
		join(root, "brain", id, ".system_generated", "logs", "transcript.jsonl");
	const opened = openFiles(proc.pid)
		.map((path) => path.match(/\/(?:conversations|presence)\/([\da-f-]{36})\./))
		.flatMap((m) => (m ? [transcript(m[1])] : []))
		.filter((path) => existsSync(path));
	if (opened.length > 0) return newest(opened);
	const cache = join(root, "cache", "last_conversations.json");
	if (!existsSync(cache)) return null;
	const id = JSON.parse(readFileSync(cache, "utf8"))[cwd];
	const path = id ? transcript(id) : null;
	return path && existsSync(path) && isSince(path, proc) ? path : null;
}
