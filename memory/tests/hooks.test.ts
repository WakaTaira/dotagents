// hook は、登録コマンドと同じく node の子プロセスとして起動して確かめる。
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { slugOf } from "../project.js";
import { cleanUp, git, PUB_ROOT, run, tempDir } from "./helpers";

const INDEX = "- [題](project_x.md) — 一言";

let home: string;
let cwd: string;
beforeEach(() => {
	home = tempDir();
	cwd = tempDir();
});
afterEach(cleanUp);

/** 偽のホームに、プロジェクトの索引を置く。 */
function givenIndex(text: string): string {
	const dir = join(home, ".claude", "projects", slugOf(cwd), "memory");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "MEMORY.md"), `${text}\n`);
	return dir;
}

function codex(input: Record<string, unknown> = {}): string {
	const script = join(PUB_ROOT, "hooks", "codex-memory.js");
	const stdout = run(
		["node", "-e", `require(${JSON.stringify(script)}).main()`],
		{
			env: { HOME: home, USERPROFILE: home },
			stdin: JSON.stringify({ cwd, source: "startup", ...input }),
		},
	);
	if (stdout === "") return "";
	const { hookSpecificOutput } = JSON.parse(stdout);
	expect(hookSpecificOutput.hookEventName).toBe("SessionStart");
	return hookSpecificOutput.additionalContext;
}

function agy(env: Record<string, string> = {}): string {
	const script = join(PUB_ROOT, "hooks", "agy-memory.js");
	const stdout = run(["node", "-e", `require(${JSON.stringify(script)})`], {
		env: { HOME: home, USERPROFILE: home, ...env },
		stdin: JSON.stringify({ cwd }),
	});
	if (stdout === "") return "";
	return JSON.parse(stdout).injectSteps[0].systemMessage.systemMessage;
}

describe("Codex", () => {
	test("索引と、保存に使うツールを伝える", () => {
		const dir = givenIndex(INDEX);
		const message = codex();
		expect(message).toStartWith(`# 共有メモリ（${dir}）\n`);
		expect(message).toContain(`\n\n${INDEX}\n\n（索引はここまで。`);
		expect(message).toContain(`\`cat ${dir}/<ファイル名>\` で読む`);
		expect(message).toContain("shared_memory の save ツール");
	});

	test("linked worktree では本体のリポジトリの索引を渡す", () => {
		git(cwd, "init", "-q", "-b", "main");
		git(cwd, "commit", "-q", "--allow-empty", "-m", "init");
		const worktree = join(tempDir(), "wt");
		git(cwd, "worktree", "add", "-q", worktree, "-b", "topic");
		givenIndex(INDEX);
		expect(codex({ cwd: worktree })).toContain(INDEX);
	});

	test("メモリが無いプロジェクトでは、無いことと保存の仕方だけを伝える", () => {
		const message = codex();
		expect(message).toContain("メモリはまだ無い");
		expect(message).toContain("shared_memory の save ツール");
		expect(message).not.toContain("索引である");
		expect(message).not.toContain("索引はここまで");
	});

	test("再開では、記録に同じ版があれば重ねず、索引が変わっていれば渡し直す", () => {
		givenIndex(INDEX);
		const transcript_path = join(home, "rollout.jsonl");
		const record = (text: string) =>
			writeFileSync(transcript_path, `${JSON.stringify({ text })}\n`);
		record("別の会話");
		const first = codex({ source: "resume", transcript_path });
		expect(first).toContain(INDEX);
		record(first);
		expect(codex({ source: "resume", transcript_path })).toBe("");
		// 圧縮の後は、記録に残っていてもモデルからは見えない
		expect(codex({ source: "compact", transcript_path })).toBe(first);
		givenIndex(`${INDEX}（更新）`);
		expect(codex({ source: "resume", transcript_path })).toContain("（更新）");
	});

	test("再開で記録の場所が分からなければ、渡す側に倒す", () => {
		givenIndex(INDEX);
		for (const transcript_path of [null, join(home, "none.jsonl")]) {
			expect(codex({ source: "resume", transcript_path })).toContain(INDEX);
		}
	});
});

describe("agy", () => {
	test("索引と、フォルダへ直接書くことを伝える", () => {
		const dir = givenIndex(INDEX);
		const message = agy();
		expect(message).toStartWith(`# 共有メモリ（${dir}）\n`);
		expect(message).toContain(`\n\n${INDEX}\n\n（索引はここまで。`);
		expect(message).toContain("このフォルダに書き");
	});

	test("AGY_MEMORY_NO_RUN があれば何も出さない", () => {
		givenIndex(INDEX);
		expect(agy({ AGY_MEMORY_NO_RUN: "1" })).toBe("");
	});
});
