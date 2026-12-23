import { afterEach, expect, test } from "bun:test";
import { readdirSync, readFileSync, readlinkSync, symlinkSync } from "node:fs";
import { join, relative } from "node:path";
import {
	basePrivate,
	basePub,
	createFixture,
	type Fixture,
	isAbsent,
	parseSummary,
	removeFixture,
	resolvedTarget,
	runCli,
	skill,
} from "./acceptance/helpers";

const fixtures: Fixture[] = [];
afterEach(() => {
	for (const fx of fixtures.splice(0)) removeFixture(fx);
});

function setup() {
	const fx = createFixture({
		private: basePrivate({
			"skills/codex/local/SKILL.md": skill("local"),
			"skills/codex/existing/SKILL.md": skill("existing"),
			"skills/agy/agy-only/SKILL.md": skill("agy-only"),
		}),
		pub: basePub({
			"skills/common/shared/SKILL.md": skill("shared"),
			"skills/common/retired/README.md": "no skill",
			"skills/claude/claude-only/SKILL.md": skill("claude-only"),
		}),
		home: {
			".agents/skills/existing/data": "keep",
			".codex/repo/pub/.agents/skills/shared/SKILL.md": "old",
			".codex/repo/.agents/skills/retired/SKILL.md": "old",
		},
	});
	fixtures.push(fx);
	return {
		fx,
		dir: join(fx.home, ".agents", "skills"),
		legacy: join(fx.home, ".codex", "repo"),
	};
}

test("Codex に共通と専用スキルを配り、旧配置への同名リンクだけを移行する", () => {
	const { fx, dir, legacy } = setup();
	for (const [name, source] of [
		["shared", "pub/.agents/skills/shared"],
		["retired", ".agents/skills/retired"],
		["missing", ".agents/skills/missing"],
	]) {
		symlinkSync(relative(dir, join(legacy, source)), join(dir, name), "dir");
	}
	runCli(fx, ["sync"]);
	expect(readdirSync(dir).sort()).toEqual(["existing", "local", "shared"]);
	expect(resolvedTarget(join(dir, "shared"))).toBe(
		join(fx.pubRoot, "skills/common/shared"),
	);
	expect(resolvedTarget(join(dir, "local"))).toBe(
		join(fx.privateRoot, "skills/codex/local"),
	);
	expect(
		readFileSync(join(legacy, ".agents/skills/retired/SKILL.md"), "utf8"),
	).toBe("old");
	expect(isAbsent(join(fx.home, ".claude/skills/local"))).toBe(true);
	expect(isAbsent(join(fx.home, ".gemini/config/skills/local"))).toBe(true);
	expect(parseSummary(runCli(fx, ["sync"]).output)?.changes).toBe(0);
});

test("Codex の実体と管理外のリンクは同名でも触らない", () => {
	const { fx, dir, legacy } = setup();
	symlinkSync(
		join(legacy, ".agents/skills/retired"),
		join(dir, "shared"),
		"dir",
	);
	symlinkSync(join(fx.home, "missing"), join(dir, "outside"), "dir");
	symlinkSync(join(fx.home, "external"), join(dir, "local"), "dir");
	runCli(fx, ["sync"]);
	expect(resolvedTarget(join(dir, "shared"))).toBe(
		join(legacy, ".agents/skills/retired"),
	);
	expect(readlinkSync(join(dir, "local"))).toBe(join(fx.home, "external"));
	expect(readlinkSync(join(dir, "outside"))).toBe(join(fx.home, "missing"));
	expect(readFileSync(join(dir, "existing/data"), "utf8")).toBe("keep");
});
