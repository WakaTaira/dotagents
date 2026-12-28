// ペインの中のプロセスを調べ、AI の本体と、閉じると止まる作業を見つける。
import type { Agent } from "./item";

export interface Proc {
	pid: number;
	ppid: number;
	/** 起動からの秒数。 */
	age: number;
	args: string;
}

const WINDOWS_QUERY =
	"[Console]::OutputEncoding=[Text.Encoding]::UTF8; $now=Get-Date; Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, [int]($now - $_.CreationDate).TotalSeconds, $(if ($_.CommandLine) { $_.CommandLine -replace '\\s+', ' ' } else { $_.Name }) }";

export function listProcesses(): Proc[] {
	const argv =
		process.platform === "win32"
			? ["powershell.exe", "-NoProfile", "-Command", WINDOWS_QUERY]
			: ["ps", "-eo", "pid=,ppid=,etimes=,args=", "-ww"];
	const r = Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe" });
	if (r.exitCode !== 0)
		throw new Error(`プロセスの一覧を取れない: ${r.stderr.toString().trim()}`);
	return parseProcesses(r.stdout.toString());
}

/** 「pid ppid 秒数 コマンド」の行を読む。複数行のコマンドの 2 行目以降は、前の行の続きとして扱う。 */
export function parseProcesses(text: string): Proc[] {
	const found: Proc[] = [];
	for (const line of text.split(/\r?\n/)) {
		const m = line.match(/^\s*(\d+)\s+(\d+)\s+(-?\d+)\s(.*)$/);
		const last = found.at(-1);
		if (m)
			found.push({ pid: +m[1], ppid: +m[2], age: +m[3], args: m[4].trim() });
		else if (line.trim() && last) last.args += ` ${line.trim()}`;
	}
	return found;
}

/** 起動したプログラムとその第 1 引数から、どの AI かを判定する。 */
export function agentOf(args: string): Agent | null {
	const words = [...args.matchAll(/"([^"]+)"|(\S+)/g)]
		.slice(0, 2)
		.map((m) => (m[1] ?? m[2]).replaceAll("\\", "/"));
	if (words.length === 0) return null;
	const names = words.map((w) =>
		w.slice(w.lastIndexOf("/") + 1).replace(/\.(exe|js)$/, ""),
	);
	// 第 1 引数まで見るのは、node や bun が実行する形（node .../bin/codex）に限る。
	const candidates = /^(node|bun)$/.test(names[0]) ? names : names.slice(0, 1);
	const isClaudePath = words.some((w) =>
		/\/claude-code\/cli\.js$|\/claude\/versions\/[^/]+$/.test(w),
	);
	if (candidates.includes("claude") || isClaudePath) return "claude";
	if (candidates.includes("codex")) return "codex";
	return candidates.includes("agy") ? "agy" : null;
}

/** claude -p や codex exec のような非対話の実行。AI が起動した作業であり、本体ではない。 */
const isOneShot = (args: string) => /\s(-p|--print|exec)(\s|$)/.test(args);

const childrenOf = (procs: Proc[], pid: number) =>
	procs.filter((p) => p.ppid === pid && p.pid !== pid);

/** root から近い順に AI の本体を探す。包みのプロセス（node → codex）があれば、中の本体を返す。 */
export function findAgent(
	procs: Proc[],
	root: number,
): { proc: Proc; agent: Agent } | null {
	let level = procs.filter((p) => p.pid === root);
	while (level.length > 0) {
		for (const proc of level) {
			const agent = agentOf(proc.args);
			if (agent) return { proc: innermost(procs, proc, agent), agent };
		}
		level = level.flatMap((p) => childrenOf(procs, p.pid));
	}
	return null;
}

/** Claude Code が裏の会話のために動かす、自身の部品。画面を閉じても会話は裏で続く。 */
const isClaudePart = (args: string) =>
	/\s(--bg-spare|--bg-pty-host|daemon run)(\s|$)/.test(args);

function innermost(procs: Proc[], proc: Proc, agent: Agent): Proc {
	const inner = childrenOf(procs, proc.pid).find(
		(p) =>
			agentOf(p.args) === agent && !isOneShot(p.args) && !isClaudePart(p.args),
	);
	return inner ? innermost(procs, inner, agent) : proc;
}

/** 自分自身から親をたどった一覧。 */
function ancestry(procs: Proc[], pid: number): Proc[] {
	const chain: Proc[] = [];
	let at = procs.find((p) => p.pid === pid);
	while (at && !chain.includes(at)) {
		chain.push(at);
		const parent = at.ppid;
		at = procs.find((p) => p.pid === parent);
	}
	return chain;
}

/** 起動直後に立ち上がる補助のプロセス（MCP サーバーなど）とみなす秒数。 */
const STARTUP_SEC = 15;
/** 状態表示や hook など、一瞬で終わるものを拾わないための秒数。 */
const MOMENT_SEC = 3;

/** ペインを閉じると止まる作業のコマンドを返す。self は自分（handoff）の pid。 */
export function runningWork(
	procs: Proc[],
	root: number,
	agent: Proc,
	self: number,
): string[] {
	const isHelper = (p: Proc) =>
		!p.args.includes("shell-snapshots") &&
		(/mcp/i.test(p.args) || p.age >= agent.age - STARTUP_SEC);
	const byAgent = childrenOf(procs, agent.pid).filter((p) => !isHelper(p));

	// AI を起動したシェルの側で、バックグラウンドで動く作業。
	const chain = ancestry(procs, agent.pid);
	const parents = chain.slice(1, chain.findIndex((p) => p.pid === root) + 1);
	const byShell = parents
		.flatMap((p) => childrenOf(procs, p.pid))
		.filter((p) => !chain.includes(p));

	const own = ancestry(procs, self);
	return [...byAgent, ...byShell]
		.filter((p) => !own.includes(p) && !isClaudePart(p.args))
		.filter((p) => p.age >= MOMENT_SEC)
		.map((p) => label(procs, p));
}

/** 包みのシェルではなく、中で動いているコマンドを見せる。 */
function label(procs: Proc[], proc: Proc): string {
	const child = childrenOf(procs, proc.pid)[0];
	if (child) return label(procs, child);
	return proc.args.length > 120 ? `${proc.args.slice(0, 117)}...` : proc.args;
}
