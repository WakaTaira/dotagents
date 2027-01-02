// Grok の口調ルール（~/.grok/rules/output-style.md）の生成を確かめる。
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	basePrivate,
	basePub,
	createFixture,
	type FileTree,
	type Fixture,
	isAbsent,
	outputStyle,
	parseSummary,
	removeFixture,
	runCli,
} from "./acceptance/helpers";

const fixtures: Fixture[] = [];
afterEach(() => {
	for (const fx of fixtures.splice(0)) removeFixture(fx);
});

function setup(home: FileTree) {
	const fx = createFixture({
		private: basePrivate({
			"output-styles/alt.md": outputStyle("別名", "別の口調"),
		}),
		pub: basePub(),
		home,
	});
	fixtures.push(fx);
	return { fx, path: join(fx.home, ".grok/rules/output-style.md") };
}

test("口調だけを生成し、切り替えと none に追従する", () => {
	const { fx, path } = setup({ ".grok/config.toml": "[cli]\n" });
	expect(runCli(fx, ["sync"]).exitCode).toBe(0);
	const text = readFileSync(path, "utf8");
	expect(text).toStartWith("# 応答の声色\n");
	expect(text).toContain("クロねえの本文");
	expect(text).not.toContain("keep-coding-instructions");
	expect(text).not.toContain("# AGENTS（テスト用）");
	expect(parseSummary(runCli(fx, ["sync"]).output)?.changes).toBe(0);
	expect(runCli(fx, ["style", "use", "alt"]).exitCode).toBe(0);
	expect(readFileSync(path, "utf8")).toContain("別の口調");
	expect(runCli(fx, ["style", "use", "none"]).exitCode).toBe(0);
	expect(isAbsent(path)).toBe(true);
	expect(readFileSync(join(fx.home, ".grok/config.toml"), "utf8")).toBe(
		"[cli]\n",
	);
});

test("Grok を導入していないホストでは ~/.grok を作らない", () => {
	const { fx } = setup({});
	expect(runCli(fx, ["sync"]).exitCode).toBe(0);
	expect(isAbsent(join(fx.home, ".grok"))).toBe(true);
});
