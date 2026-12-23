import { afterEach, expect, test } from "bun:test";
import { readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	basePrivate,
	basePub,
	createFixture,
	type Fixture,
	isLink,
	outputStyle,
	removeFixture,
	runCli,
} from "./acceptance/helpers";

const fixtures: Fixture[] = [];
afterEach(() => {
	for (const fx of fixtures.splice(0)) removeFixture(fx);
});

function setup() {
	const fx = createFixture({
		private: basePrivate({
			"output-styles/alt.md": outputStyle("別名", "別の口調"),
		}),
		pub: basePub(),
		home: { ".codex/repo/AGENTS.md": "元の設定" },
	});
	fixtures.push(fx);
	const path = join(fx.home, ".codex", "AGENTS.md");
	return { fx, path, content: () => readFileSync(path, "utf8") };
}

test("旧リンクを置換し、共通指示と口調本文を同期する。none でも共通指示は残る", () => {
	const { fx, path, content } = setup();
	symlinkSync("repo/AGENTS.md", path);
	expect(runCli(fx, ["sync"]).exitCode).toBe(0);
	expect(isLink(path)).toBe(false);
	expect(readFileSync(join(fx.home, ".codex/repo/AGENTS.md"), "utf8")).toBe(
		"元の設定",
	);
	expect(content()).toContain("# AGENTS（テスト用）");
	expect(content()).toContain("クロねえの本文");
	expect(content()).not.toContain("keep-coding-instructions");
	expect(runCli(fx, ["style", "use", "alt"]).exitCode).toBe(0);
	expect(content()).toContain("別の口調");
	expect(content()).not.toContain("クロねえの本文");
	const current = runCli(fx, ["style", "current"]);
	expect(current.stdout.trim()).toBe("alt");
	expect(current.stderr).toBe("");
	writeFileSync(join(fx.privateRoot, "AGENTS.md"), "更新後の指示");
	expect(runCli(fx, ["style", "current"]).stderr).toContain("AGENTS.md");
	expect(runCli(fx, ["sync"]).exitCode).toBe(0);
	expect(content()).toContain("更新後の指示");
	expect(content()).toContain("別の口調");
	expect(runCli(fx, ["sync"]).stdout).not.toContain(path);
	expect(runCli(fx, ["style", "use", "none"]).exitCode).toBe(0);
	expect(content()).toContain("更新後の指示");
	expect(content()).not.toContain("別の口調");
	expect(content()).not.toContain("応答の声色");
});

test("未管理のファイルとリンクは同期・切り替えの対象外", () => {
	for (const link of [false, true]) {
		const { fx, path, content } = setup();
		if (link) symlinkSync(join(fx.privateRoot, "AGENTS.md"), path);
		else writeFileSync(path, "個別の指示");
		const before = content();
		for (const args of [["sync"], ["style", "use", "alt"]]) {
			expect(runCli(fx, args).stderr).toContain(path);
			expect(content()).toBe(before);
			expect(isLink(path)).toBe(link);
		}
	}
});
