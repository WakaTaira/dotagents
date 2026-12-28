// 配布元を正とし、一覧に無い「配布元を向くリンク」だけを消すことを確かめる。
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	basePrivate,
	basePub,
	createFixture,
	type Fixture,
	isAbsent,
	isLink,
	parseSummary,
	removeFixture,
	runCli,
	skill,
} from "./acceptance/helpers";

const fixtures: Fixture[] = [];
afterEach(() => {
	for (const fx of fixtures.splice(0)) removeFixture(fx);
});

function setup(): Fixture {
	const fx = createFixture({
		private: basePrivate(),
		pub: basePub({ "skills/common/shared/SKILL.md": skill("shared") }),
	});
	fixtures.push(fx);
	return fx;
}

function link(fx: Fixture, rel: string, target: string): string {
	const path = join(fx.home, rel);
	mkdirSync(dirname(path), { recursive: true });
	symlinkSync(target, path);
	return path;
}

test("撤去した機能のリンクを、切れているかどうかによらず消す", () => {
	const fx = setup();
	const stale = [
		link(fx, ".config/rex/init.lua", join(fx.pubRoot, "rex/init.lua")),
		link(fx, ".local/bin/handoff", join(fx.pubRoot, "handoff/main.ts")),
		link(fx, ".claude/old", join(fx.privateRoot, "AGENTS.md")),
		link(fx, ".codex/output-styles", "../.claude/repo/output-styles"),
	];

	runCli(fx, ["sync"]);

	for (const path of stale) expect(isAbsent(path)).toBe(true);
	expect(isLink(join(fx.home, ".claude/CLAUDE.md"))).toBe(true);
	expect(isLink(join(fx.home, ".claude/skills/shared"))).toBe(true);
	expect(isLink(join(fx.home, ".agents/skills/shared"))).toBe(true);
	expect(parseSummary(runCli(fx, ["sync"]).output)?.changes).toBe(0);
});

test("配布元の外を向くリンクと実体は、切れていても残す", () => {
	const fx = setup();
	const outside = link(fx, ".config/app/conf", join(fx.base, "elsewhere"));
	const similar = link(fx, ".local/bin/tool", `${fx.privateRoot}-other/tool`);
	const real = join(fx.home, ".config/app/real");
	writeFileSync(real, "手書き");

	runCli(fx, ["sync"]);

	expect(isLink(outside)).toBe(true);
	expect(isLink(similar)).toBe(true);
	expect(isAbsent(real)).toBe(false);
});
