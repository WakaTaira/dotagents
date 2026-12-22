// 実行の起動・合流・停止と、許可画面で止まったときの扱いを、偽の rex と本物の systemd で確かめる。
import { afterAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../src/git";
import { StatusWatcher } from "../src/rex";
import { canUseUnits, FOREGROUND_ENV, parseActiveRunId } from "../src/unit";
import type { Behavior } from "./fake-rex";

const MAIN = join(import.meta.dir, "../src/main.ts");
const FAKE_REX = join(import.meta.dir, "fake-rex.ts");
const TEST_LIMIT_MS = 60_000;
const temps: string[] = [];
afterAll(() => {
	for (const d of temps) rmSync(d, { recursive: true, force: true });
});

/** 使い捨ての repo・郵便受け・偽の rex を備えた試験場。 */
class Yard {
	readonly root = mkdtempSync(join(tmpdir(), "relay-job-"));
	readonly task = join(this.root, "task.json");
	readonly runs = join(this.root, "state/relay/repo/job/runs");

	constructor(behavior: Partial<Behavior> = {}) {
		temps.push(this.root);
		const repo = join(this.root, "repo");
		const bin = join(this.root, "bin");
		mkdirSync(repo);
		mkdirSync(bin);
		git(repo, ["init", "-q"]);
		const identity = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
		git(repo, [...identity, "commit", "-q", "--allow-empty", "-m", "init"]);
		writeFileSync(join(this.root, "spec.md"), "# spec\n");
		writeFileSync(
			this.task,
			JSON.stringify({
				name: "job",
				worktree: "repo",
				spec: "spec.md",
				implementer: "opus",
				test: "true",
			}),
		);
		writeFileSync(
			join(this.root, "behavior.json"),
			JSON.stringify({ delayMs: 50, blocked: [], ...behavior }),
		);
		const rex = join(bin, "rex");
		writeFileSync(
			rex,
			`#!/bin/sh\nexec '${process.execPath}' '${FAKE_REX}' '${this.root}' "$@"\n`,
		);
		chmodSync(rex, 0o755);
	}

	spawn(args: string[], env: Record<string, string> = {}) {
		return Bun.spawn([process.execPath, MAIN, ...args], {
			env: {
				...process.env,
				PATH: `${join(this.root, "bin")}:${process.env.PATH}`,
				XDG_STATE_HOME: join(this.root, "state"),
				...env,
			},
			stdout: "pipe",
			stderr: "pipe",
		});
	}

	async cli(args: string[], env: Record<string, string> = {}) {
		const p = this.spawn(args, env);
		const [out, err, code] = await Promise.all([
			new Response(p.stdout).text(),
			new Response(p.stderr).text(),
			p.exited,
		]);
		const last = out.trim().split("\n").at(-1) ?? "";
		return {
			code,
			err,
			out,
			result: last.startsWith("{") ? JSON.parse(last) : null,
		};
	}

	/** 実装役に最初の手紙が届いた回数。二重起動していないことの確認に使う。 */
	implementRequests(): number {
		const inbox = join(this.root, "inbox.jsonl");
		if (!existsSync(inbox)) return 0;
		return readFileSync(inbox, "utf8")
			.split("\n")
			.filter((l) => l.includes("r0/impl-in.md")).length;
	}

	has(name: string): boolean {
		return existsSync(join(this.runs, "latest", name));
	}
}

async function until(condition: () => boolean): Promise<void> {
	const deadline = Date.now() + 20_000;
	while (!condition()) {
		if (Date.now() > deadline) throw new Error("条件が満たされない");
		await Bun.sleep(50);
	}
}

describe.skipIf(!canUseUnits())("systemd のユニットでの実行", () => {
	test.concurrent(
		"呼び出し側を kill しても本体は続き、再度の run で二重起動せず合流する",
		async () => {
			const yard = new Yard({ delayMs: 2500 });
			const first = yard.spawn(["run", yard.task]);
			await until(() => yard.implementRequests() === 1);
			first.kill("SIGKILL");
			await first.exited;
			const second = await yard.cli(["run", yard.task]);
			expect(second.err).toContain("実行中の本体に合流する");
			expect(second.result?.outcome).toBe("agreed");
			expect(second.code).toBe(0);
			expect(yard.implementRequests()).toBe(1);
		},
		TEST_LIMIT_MS,
	);

	test.concurrent(
		"待つ側がいない間に終わった結果は、次の run が一度だけそのまま受け取る",
		async () => {
			const yard = new Yard({ delayMs: 500 });
			const first = yard.spawn(["run", yard.task]);
			await until(() => yard.implementRequests() === 1);
			first.kill("SIGKILL");
			await until(() => yard.has("output.json"));
			expect(yard.has("delivered")).toBe(false);
			const second = await yard.cli(["run", yard.task]);
			expect(second.err).toContain("まだ渡っていない");
			expect(second.result?.outcome).toBe("agreed");
			expect(yard.has("delivered")).toBe(true);
			expect(readFileSync(join(yard.runs, "latest/run.log"), "utf8")).toContain(
				"終了: agreed",
			);
			const third = await yard.cli(["run", yard.task]);
			expect(third.err).not.toContain("まだ渡っていない");
			expect(third.result?.outcome).toBe("agreed");
		},
		TEST_LIMIT_MS,
	);

	test.concurrent(
		"同時に始めた 2 つの run は 1 つの本体を共有する",
		async () => {
			const yard = new Yard({ delayMs: 1500 });
			const both = await Promise.all([
				yard.cli(["run", yard.task]),
				yard.cli(["run", yard.task]),
			]);
			expect(both.map((r) => r.result?.outcome ?? r.err)).toEqual([
				"agreed",
				"agreed",
			]);
			expect(yard.implementRequests()).toBe(1);
		},
		TEST_LIMIT_MS,
	);

	test.concurrent(
		"stop で本体と Rex セッションが止まり、待つ側に failed が返り、run で再開できる",
		async () => {
			const yard = new Yard({ delayMs: 4000 });
			const waiting = yard.cli(["run", yard.task]);
			await until(() => yard.implementRequests() === 1);

			const findings = join(yard.root, "findings.json");
			writeFileSync(
				findings,
				JSON.stringify([{ file: "a", line: 1, quote: "q", problem: "p" }]),
			);
			const [revise, close] = await Promise.all([
				yard.cli(["revise", yard.task, findings]),
				yard.cli(["close", yard.task]),
			]);
			expect([revise.code, close.code]).toEqual([1, 1]);
			expect(revise.err).toContain("実行中のタスク");

			const stopped = await yard.cli(["stop", yard.task]);
			expect(stopped.out).toContain("止めた");
			expect(existsSync(join(yard.root, "session"))).toBe(false);
			const first = await waiting;
			expect(first.result?.outcome).toBe("failed");
			expect(first.code).toBe(2);
			expect(readFileSync(first.result.resultPath, "utf8")).toContain(
				"relay-post stop で停止した",
			);

			const idle = await yard.cli(["stop", yard.task]);
			expect(idle.out).toContain("実行中ではない");
			const resumed = await yard.cli(["run", yard.task]);
			expect(resumed.result?.outcome).toBe("agreed");
		},
		TEST_LIMIT_MS,
	);

	test.concurrent(
		"受け付けられない revise は、理由を添えて終了コード 1 で返る",
		async () => {
			const yard = new Yard();
			const findings = join(yard.root, "findings.json");
			writeFileSync(
				findings,
				JSON.stringify([{ file: "a", line: 1, quote: "q", problem: "p" }]),
			);
			const r = await yard.cli(["revise", yard.task, findings]);
			expect(r.code).toBe(1);
			expect(r.err).toContain("初回の実装が済んでいないタスク");
		},
		TEST_LIMIT_MS,
	);
});

describe("前面での実行", () => {
	test.concurrent(
		"レビュアーが許可画面で止まったら、制限時間を待たずに次の候補へ落とす",
		async () => {
			const yard = new Yard({ blocked: ["gemini-4-carbon-high"] });
			const r = await yard.cli(["run", yard.task], { [FOREGROUND_ENV]: "1" });
			expect(r.result?.outcome).toBe("agreed");
			const md = readFileSync(r.result.resultPath, "utf8");
			expect(md).toContain("carbon が使えず次へ落とした");
			expect(md).toContain("permission: Approve ReadFile");
			expect(yard.has("run.log")).toBe(true);
			expect(yard.has("output.json")).toBe(true);
		},
		TEST_LIMIT_MS,
	);

	test.concurrent(
		"実装役が許可画面で止まったら failed にし、画面を残す",
		async () => {
			const yard = new Yard({ blocked: ["opus"] });
			const r = await yard.cli(["run", yard.task], { [FOREGROUND_ENV]: "1" });
			expect(r.code).toBe(2);
			expect(r.result?.outcome).toBe("failed");
			expect(readFileSync(r.result.resultPath, "utf8")).toContain(
				"確認画面で止まった（permission: Approve ReadFile）",
			);
			const screen = join(yard.runs, "../error-screen.txt");
			expect(readFileSync(screen, "utf8")).toContain("Allow access");
		},
		TEST_LIMIT_MS,
	);
});

describe("parseActiveRunId", () => {
	test("動いているユニットの Description から実行 ID を読む", () => {
		const show = (state: string, description: string) =>
			parseActiveRunId(`ActiveState=${state}\nDescription=${description}\n`);
		expect(show("active", "relay run 2026-ab")).toBe("2026-ab");
		expect(show("deactivating", "relay run 2026-ab")).toBe("2026-ab");
		expect(show("inactive", "relay-x.service")).toBeNull();
		expect(show("failed", "relay run 2026-ab")).toBeNull();
	});
});

describe("StatusWatcher の blocked の待ち合わせ", () => {
	/** 決めた順に状態を流すスクリプトを rex events の代わりに監視する。 */
	function watch(script: string): StatusWatcher {
		const say = `say() { echo '{"payload":{"event":{"type":"block_event","payload":{"block_id":"b","name":"program_status_changed","payload":{"id":"","record":'"$1"'}}}}}'; }`;
		return new StatusWatcher("s", [
			"sh",
			"-c",
			`${say}\nsleep 0.1\n${script}\nsleep 5`,
		]);
	}
	const working = `say '{"state":"working"}'`;
	const blocked = `say '{"state":"blocked","kind":"permission","msg":"approve Bash"}'`;
	const done = `say '{"state":"done"}'`;

	test("blocked が続けば理由つきで返す", async () => {
		const w = watch(`${working}\n${blocked}`);
		expect(await w.waitDone("b", { timeoutMs: 4000, blockedMs: 100 })).toEqual({
			kind: "blocked",
			reason: "permission: approve Bash",
		});
		w.close();
	});
	test("すぐに動き出した blocked は止まったとみなさない", async () => {
		const w = watch(
			`${working}\n${blocked}\nsleep 0.1\n${working}\nsleep 0.6\n${done}`,
		);
		expect(await w.waitDone("b", { timeoutMs: 4000, blockedMs: 500 })).toEqual({
			kind: "done",
		});
		w.close();
	});
});
