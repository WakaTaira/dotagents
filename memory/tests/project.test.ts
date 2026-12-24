// 期待値は、同じ構成のフォルダで Claude Code 2.1.358 を起動し、作られたメモリのフォルダを見て決めた。
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { memoryDir, projectRoot, slugOf } from "../project.js";
import { cleanUp, git, tempDir } from "./helpers";

afterEach(cleanUp);

/** 空のコミットを 1 つ持つリポジトリを作る。 */
function repository(path: string): string {
	mkdirSync(path, { recursive: true });
	git(path, "init", "-q", "-b", "main");
	git(path, "commit", "-q", "--allow-empty", "-m", "init");
	return path;
}

describe("projectRoot", () => {
	test("リポジトリの中では、サブフォルダも linked worktree も本体の直下になる", () => {
		const base = tempDir();
		const main = repository(join(base, "main"));
		mkdirSync(join(main, "sub", "dir"), { recursive: true });
		git(main, "worktree", "add", "-q", "../wt", "-b", "topic");
		for (const cwd of [main, join(main, "sub", "dir"), join(base, "wt")]) {
			expect(projectRoot(cwd)).toBe(main);
		}
	});

	test("相対パスで記録された worktree も本体の直下になる", () => {
		const base = tempDir();
		const main = repository(join(base, "main"));
		git(main, "worktree", "add", "-q", "../wt", "-b", "topic");
		writeFileSync(
			join(base, "wt", ".git"),
			"gitdir: ../main/.git/worktrees/wt\n",
		);
		writeFileSync(
			join(main, ".git", "worktrees", "wt", "gitdir"),
			"../../../../wt/.git\n",
		);
		expect(projectRoot(join(base, "wt"))).toBe(main);
	});

	test("submodule は自身の作業フォルダ、その worktree は共有の git ディレクトリになる", () => {
		const base = tempDir();
		repository(join(base, "module"));
		const parent = repository(join(base, "super"));
		git(parent, "submodule", "--quiet", "add", "../module", "pub");
		const pub = join(parent, "pub");
		git(pub, "worktree", "add", "-q", join(base, "wt"), "-b", "topic");
		expect(projectRoot(pub)).toBe(pub);
		expect(projectRoot(join(base, "wt"))).toBe(
			join(parent, ".git", "modules", "pub"),
		);
	});

	test("bare リポジトリの worktree は bare リポジトリ自身になる", () => {
		const base = tempDir();
		const main = repository(join(base, "main"));
		git(base, "clone", "-q", "--bare", main, "bare.git");
		git(join(base, "bare.git"), "worktree", "add", "-q", "../wt", "main");
		expect(projectRoot(join(base, "wt"))).toBe(join(base, "bare.git"));
	});

	test("リポジトリの外では作業フォルダ自身になり、リンクは実体に解決する", () => {
		const base = tempDir();
		mkdirSync(join(base, "plain", "child"), { recursive: true });
		symlinkSync(join(base, "plain"), join(base, "link"), "dir");
		expect(projectRoot(join(base, "link", "child"))).toBe(
			join(base, "plain", "child"),
		);
	});

	test("Codex が一時的に置く空の .git は、リポジトリとみなさない", () => {
		const base = tempDir();
		const plain = join(base, "plain");
		const main = repository(join(base, "main"));
		const sub = join(main, "sub");
		for (const dir of [join(base, ".git"), plain, join(sub, ".git")]) {
			mkdirSync(dir, { recursive: true });
		}
		expect(projectRoot(plain)).toBe(plain);
		expect(projectRoot(sub)).toBe(main);
	});

	test("ほかのプロジェクトを指すだけの偽の .git には従わない", () => {
		const base = tempDir();
		const victim = repository(join(base, "victim"));
		git(victim, "worktree", "add", "-q", "../wt", "-b", "topic");
		const fake = join(base, "fake");
		mkdirSync(join(fake, "dir"), { recursive: true });
		writeFileSync(join(fake, "dir", "commondir"), join(victim, ".git"));
		writeFileSync(join(fake, "dir", "gitdir"), join(fake, ".git"));
		for (const pointer of ["dir", join(victim, ".git", "worktrees", "wt")]) {
			writeFileSync(join(fake, ".git"), `gitdir: ${pointer}\n`);
			expect(projectRoot(fake)).toBe(fake);
		}
	});
});

describe("slugOf", () => {
	test("英数字以外を 1 文字ずつ - に変える", () => {
		expect(slugOf("/home/me/main.repo_x")).toBe("-home-me-main-repo-x");
		expect(slugOf("/w/日本語 フォルダ")).toBe("-w---------");
		expect(slugOf("C:\\Users\\me\\app")).toBe("C--Users-me-app");
	});

	test("長いパスは 200 文字で切ってハッシュを付ける", () => {
		const path = `/tmp/slug-test/${"abcdefghij".repeat(12)}/${"klmnopqrst".repeat(12)}`;
		const slug = slugOf(path);
		expect(slug).toHaveLength(207);
		expect(slug.endsWith("-dmn60j")).toBe(true);
	});
});

test("memoryDir は Claude Code のプロジェクトのフォルダの中を指す", () => {
	const cwd = tempDir();
	expect(memoryDir(cwd)).toBe(
		join(homedir(), ".claude", "projects", slugOf(cwd), "memory"),
	);
});
