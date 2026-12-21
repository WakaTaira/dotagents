// 作業依頼書 docs/briefs/dotagents-unify.md の「受け入れ条件」15 項目を、項目ごとに 1 本のテストへ写したもの。
// テスト名とコメントの Given / When / Then は依頼書の文言と 1:1 で対応させている。
import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	basePrivate,
	basePub,
	createFixture,
	type Fixture,
	type FixtureSpec,
	gitInitAndCommit,
	isAbsent,
	isLink,
	nonSummaryLines,
	outputStyle,
	parseSummary,
	readJson,
	removeFixture,
	resolvedTarget,
	runCli,
	skill,
} from "./helpers";

// 子プロセスを複数回起動するテストがあるため、既定の 5 秒より長く取る。
const TIMEOUT_MS = 60_000;

const fixtures: Fixture[] = [];

function setup(spec: FixtureSpec): Fixture {
	const fx = createFixture(spec);
	fixtures.push(fx);
	return fx;
}

afterEach(() => {
	for (const fx of fixtures.splice(0)) removeFixture(fx);
});

/**
 * 受け入れ条件 1・2・6・15 が共有する偽 repo。
 * common / claude / agy に 1 件ずつスキルを置き、取得元が pub・private の両方にまたがるようにする。
 */
function standardRepo(): FixtureSpec {
	return {
		private: basePrivate({
			"skills/claude/skill-claude/SKILL.md": skill("skill-claude"),
			"skills/agy/skill-agy/SKILL.md": skill("skill-agy"),
			"agents/private-agent.md": "# private agent\n",
			"agents/PROVENANCE.md": "# provenance (private)\n",
		}),
		pub: basePub({
			"skills/common/skill-common/SKILL.md": skill("skill-common"),
			"agents/pub-agent.md": "# pub agent\n",
			"agents/PROVENANCE.md": "# provenance (pub)\n",
		}),
	};
}

function listDir(path: string): string[] {
	try {
		return readdirSync(path).sort();
	} catch {
		return [];
	}
}

describe("dotagents 受け入れ条件", () => {
	test(
		"AC-01 Given 空の HOME と common/claude/agy に 1 件ずつスキルがある偽 repo / When sync / Then ~/.claude/skills は common と claude だけ、~/.gemini/config/skills は common と agy だけ",
		() => {
			// Given: 空の HOME と、common / claude / agy に 1 件ずつスキルがある偽 repo
			const fx = setup(standardRepo());

			// When: sync
			runCli(fx, ["sync"]);

			// Then: ~/.claude/skills には common と claude のスキルだけがあり、
			//       ~/.gemini/config/skills には common と agy のスキルだけがある
			const claudeSkills = join(fx.home, ".claude", "skills");
			const agySkills = join(fx.home, ".gemini", "config", "skills");
			expect(listDir(claudeSkills)).toEqual(["skill-claude", "skill-common"]);
			expect(listDir(agySkills)).toEqual(["skill-agy", "skill-common"]);
			expect(resolvedTarget(join(claudeSkills, "skill-common"))).toBe(
				join(fx.pubRoot, "skills", "common", "skill-common"),
			);
			expect(resolvedTarget(join(claudeSkills, "skill-claude"))).toBe(
				join(fx.privateRoot, "skills", "claude", "skill-claude"),
			);
			expect(resolvedTarget(join(agySkills, "skill-common"))).toBe(
				join(fx.pubRoot, "skills", "common", "skill-common"),
			);
			expect(resolvedTarget(join(agySkills, "skill-agy"))).toBe(
				join(fx.privateRoot, "skills", "agy", "skill-agy"),
			);
		},
		TIMEOUT_MS,
	);

	test(
		"AC-02 Given 同上 / When sync / Then CLAUDE.md と ~/.gemini/AGENTS.md が private の AGENTS.md を指し、~/.gemini/config/rules に pub の rules があり、~/.claude/agents に PROVENANCE.md が無い",
		() => {
			// Given: 同上（AC-01 と同じ偽 repo と空の HOME）
			const fx = setup(standardRepo());

			// When: sync
			runCli(fx, ["sync"]);

			// Then: ~/.claude/CLAUDE.md と ~/.gemini/AGENTS.md が private の AGENTS.md を指し、
			const agentsMd = join(fx.privateRoot, "AGENTS.md");
			const claudeMd = join(fx.home, ".claude", "CLAUDE.md");
			const geminiAgentsMd = join(fx.home, ".gemini", "AGENTS.md");
			expect(isLink(claudeMd)).toBe(true);
			expect(resolvedTarget(claudeMd)).toBe(agentsMd);
			expect(isLink(geminiAgentsMd)).toBe(true);
			expect(resolvedTarget(geminiAgentsMd)).toBe(agentsMd);

			//       ~/.gemini/config/rules/ に pub の rules の .md があり、
			const agyRule = join(
				fx.home,
				".gemini",
				"config",
				"rules",
				"test-rule.md",
			);
			expect(resolvedTarget(agyRule)).toBe(
				join(fx.pubRoot, "rules", "test-rule.md"),
			);

			//       ~/.claude/agents/ に PROVENANCE.md が無い
			// （agents の同期自体が行われたことを確かめたうえで、PROVENANCE.md の不在を判定する）
			const claudeAgents = join(fx.home, ".claude", "agents");
			expect(listDir(claudeAgents)).toContain("pub-agent.md");
			expect(isAbsent(join(claudeAgents, "PROVENANCE.md"))).toBe(true);
		},
		TIMEOUT_MS,
	);

	test(
		"AC-03 Given pub と private の skills/common に同名のスキル / When sync / Then リンク先は private",
		() => {
			// Given: pub と private の skills/common に同名のスキル
			const fx = setup({
				private: basePrivate({
					"skills/common/same-name/SKILL.md": skill("same-name"),
				}),
				pub: basePub({
					"skills/common/same-name/SKILL.md": skill("same-name"),
				}),
			});

			// When: sync
			runCli(fx, ["sync"]);

			// Then: リンク先は private
			const expected = join(fx.privateRoot, "skills", "common", "same-name");
			expect(
				resolvedTarget(join(fx.home, ".claude", "skills", "same-name")),
			).toBe(expected);
			expect(
				resolvedTarget(
					join(fx.home, ".gemini", "config", "skills", "same-name"),
				),
			).toBe(expected);
		},
		TIMEOUT_MS,
	);

	test(
		"AC-04 Given ~/.claude/skills/x がリンクでない実ディレクトリ / When sync / Then 中身は変わらず、警告が 1 件出て、終了コードは 0",
		() => {
			// Given: ~/.claude/skills/x がリンクでない実ディレクトリ（repo 側にも同名のスキル x がある）
			const localContent = "ローカルで手置きした中身\n";
			const fx = setup({
				private: basePrivate(),
				pub: basePub({ "skills/common/x/SKILL.md": skill("x") }),
				home: { ".claude/skills/x/LOCAL.md": localContent },
			});

			// When: sync
			const result = runCli(fx, ["sync"]);

			// Then: その中身は変わらず、警告が 1 件出て、終了コードは 0
			const x = join(fx.home, ".claude", "skills", "x");
			expect(isLink(x)).toBe(false);
			expect(statSync(x).isDirectory()).toBe(true);
			expect(readdirSync(x)).toEqual(["LOCAL.md"]);
			expect(readFileSync(join(x, "LOCAL.md"), "utf8")).toBe(localContent);
			// 警告行（WARN を含む行）のうち、x のパスに触れるものがちょうど 1 行であることを直接検査する。
			const warningsAboutX = result.output
				.split("\n")
				.filter((line) => line.includes("WARN"))
				.filter((line) => line.includes("skills/x") || line.includes(x));
			expect(warningsAboutX).toHaveLength(1);
			expect(result.exitCode).toBe(0);
		},
		TIMEOUT_MS,
	);

	test(
		"AC-05 Given ~/.claude/skills に .claude/repo を含む先の切れたリンクと無関係な先の切れたリンク / When sync / Then 前者は消え、後者は残る",
		() => {
			// Given: ~/.claude/skills に、.claude/repo を含む先を指す切れたリンクと、無関係な先を指す切れたリンク
			const fx = setup({ private: basePrivate(), pub: basePub() });
			const skillsDir = join(fx.home, ".claude", "skills");
			mkdirSync(skillsDir, { recursive: true });
			// 管理下の判定はパス要素単位で行う仕様のため、前者は旧配置 <HOME>/.claude/repo 配下の存在しないパス、
			// 後者は名前だけ紛らわしい <HOME>/.config/dotagents-backup 配下のパスとする。
			const managedTarget = join(
				fx.home,
				".claude",
				"repo",
				"pub",
				"skills",
				"old-skill",
			);
			const foreignTarget = join(fx.home, ".config", "dotagents-backup", "x");
			const managedLink = join(skillsDir, "old-skill");
			const foreignLink = join(skillsDir, "foreign-skill");
			symlinkSync(managedTarget, managedLink);
			symlinkSync(foreignTarget, foreignLink);

			// When: sync
			runCli(fx, ["sync"]);

			// Then: 前者は消え、後者は残る
			expect(isAbsent(managedLink)).toBe(true);
			expect(isLink(foreignLink)).toBe(true);
			expect(readlinkSync(foreignLink)).toBe(foreignTarget);
		},
		TIMEOUT_MS,
	);

	test(
		"AC-06 Given 一度 sync した HOME / When もう一度 sync / Then 出力の変更が 0 件",
		() => {
			// Given: 一度 sync した HOME
			const fx = setup(standardRepo());
			runCli(fx, ["sync"]);

			// When: もう一度 sync
			const result = runCli(fx, ["sync"]);

			// Then: 出力の変更が 0 件
			const summary = parseSummary(result.output);
			expect(summary).not.toBeNull();
			expect(summary?.changes).toBe(0);
		},
		TIMEOUT_MS,
	);

	test(
		"AC-07 Given common/os(linux)/host(h1) の 3 層とローカルの settings / When DOTAGENTS_OS=linux DOTAGENTS_HOST=h1 で sync / Then a:3、keep:true、env が X・Y・Z の 3 つ",
		() => {
			// Given: common に {a:1, env:{X:"c"}}、os/linux に {a:2, env:{Y:"l"}}、host/h1 に {a:3}、
			//        ローカルの settings に {keep:true, env:{Z:"z"}}
			const fx = setup({
				private: basePrivate({
					"settings/claude/common.json": { a: 1, env: { X: "c" } },
					"settings/claude/os/linux.json": { a: 2, env: { Y: "l" } },
					"settings/claude/host/h1.json": { a: 3 },
				}),
				pub: basePub(),
				home: { ".claude/settings.json": { keep: true, env: { Z: "z" } } },
			});

			// When: DOTAGENTS_OS=linux DOTAGENTS_HOST=h1 で sync
			runCli(fx, ["sync"], { os: "linux", host: "h1" });

			// Then: settings は a:3、keep:true、env が X・Y・Z の 3 つ
			const settings = readJson(join(fx.home, ".claude", "settings.json"));
			expect(settings.a).toBe(3);
			expect(settings.keep).toBe(true);
			expect(settings.env).toEqual({ X: "c", Y: "l", Z: "z" });
		},
		TIMEOUT_MS,
	);

	test(
		"AC-08 Given 同上で DOTAGENTS_OS=windows、os/windows に {b:1} / When sync / Then settings に b:1 があり、env に Y が無い",
		() => {
			// Given: 同上（AC-07 の 3 層とローカルの settings）で DOTAGENTS_OS=windows、os/windows に {b:1}
			const fx = setup({
				private: basePrivate({
					"settings/claude/common.json": { a: 1, env: { X: "c" } },
					"settings/claude/os/linux.json": { a: 2, env: { Y: "l" } },
					"settings/claude/os/windows.json": { b: 1 },
					"settings/claude/host/h1.json": { a: 3 },
				}),
				pub: basePub(),
				home: { ".claude/settings.json": { keep: true, env: { Z: "z" } } },
			});

			// When: sync
			runCli(fx, ["sync"], { os: "windows", host: "h1" });

			// Then: settings に b:1 があり、env に Y が無い
			const settings = readJson(join(fx.home, ".claude", "settings.json"));
			expect(settings.b).toBe(1);
			expect(settings.env).toBeDefined();
			expect(settings.env).not.toHaveProperty("Y");
		},
		TIMEOUT_MS,
	);

	test(
		"AC-09 Given mcp/common.json に $FAKE_A と $FAKE_MISSING のサーバー、mcp/claude.json に 1 件、~/.claude.json に他のキーと既存サーバー / When FAKE_A=v で sync / Then mcpServers に 3 件と既存サーバー、FAKE_A は v、FAKE_MISSING は env から外れ、他のキーは元のまま",
		() => {
			// Given: mcp/common.json に env が $FAKE_A の stdio サーバーと $FAKE_MISSING のサーバー、
			//        mcp/claude.json にもう 1 件、~/.claude.json に他のキーと既存サーバー
			const otherKeys = {
				numStartups: 7,
				projects: { "/tmp/fake-project": { allowedTools: [] } },
			};
			const existingServer = { command: "fake-existing-cmd", args: ["--keep"] };
			const fx = setup({
				private: basePrivate({
					"mcp/common.json": {
						mcpServers: {
							"fake-stdio": {
								type: "stdio",
								command: "fake-cmd-a",
								args: [],
								env: { FAKE_A: "$FAKE_A" },
							},
							"fake-missing": {
								type: "stdio",
								command: "fake-cmd-m",
								args: [],
								env: { FAKE_MISSING: "$FAKE_MISSING" },
							},
						},
					},
					"mcp/claude.json": {
						mcpServers: {
							"fake-claude-only": {
								type: "http",
								url: "https://example.invalid/claude-only",
							},
						},
					},
				}),
				pub: basePub(),
				home: {
					".claude.json": {
						...otherKeys,
						mcpServers: { "fake-existing": existingServer },
					},
				},
			});

			// When: FAKE_A=v で sync（FAKE_MISSING は未設定）
			runCli(fx, ["sync"], { env: { FAKE_A: "v" } });

			// Then: ~/.claude.json の mcpServers に 3 件と既存サーバーがあり、FAKE_A は v に解決され、
			//       FAKE_MISSING は env から外れ、他のキーは元のまま
			const claudeJson = readJson(join(fx.home, ".claude.json"));
			const servers = claudeJson.mcpServers as Record<
				string,
				{ env?: Record<string, string> }
			>;
			expect(Object.keys(servers ?? {}).sort()).toEqual(
				[
					"fake-claude-only",
					"fake-existing",
					"fake-missing",
					"fake-stdio",
				].sort(),
			);
			expect(servers["fake-stdio"]?.env?.FAKE_A).toBe("v");
			expect(servers["fake-missing"]?.env ?? {}).not.toHaveProperty(
				"FAKE_MISSING",
			);
			expect(servers["fake-existing"]).toEqual(existingServer);
			expect(claudeJson.numStartups).toEqual(otherKeys.numStartups);
			expect(claudeJson.projects).toEqual(otherKeys.projects);
		},
		TIMEOUT_MS,
	);

	test(
		// biome-ignore lint/suspicious/noTemplateCurlyInString: 依頼書の ${VAR} 記法をテスト名へ写すため
		"AC-10 Given mcp/common.json に Bearer ${FAKE_TOKEN} と ${FAKE_MISSING} の http サーバー、mcp/agy.json に 1 件 / When FAKE_TOKEN=t で sync / Then mcp_config.json に 2 件だけ、http は serverUrl を持ち type を持たず headers は Bearer t、Linux ではモード 0600",
		() => {
			// Given: mcp/common.json に headers が `Bearer ${FAKE_TOKEN}` の http サーバーと
			//        `${FAKE_MISSING}` を使う http サーバー、mcp/agy.json に 1 件
			const fx = setup({
				private: basePrivate({
					"mcp/common.json": {
						mcpServers: {
							"fake-http": {
								type: "http",
								url: "https://example.invalid/token",
								// biome-ignore lint/suspicious/noTemplateCurlyInString: MCP 設定の ${VAR} 記法をリテラルで置く必要がある
								headers: { Authorization: "Bearer ${FAKE_TOKEN}" },
							},
							"fake-http-missing": {
								type: "http",
								url: "https://example.invalid/missing",
								// biome-ignore lint/suspicious/noTemplateCurlyInString: MCP 設定の ${VAR} 記法をリテラルで置く必要がある
								headers: { Authorization: "Bearer ${FAKE_MISSING}" },
							},
						},
					},
					"mcp/agy.json": {
						mcpServers: {
							"fake-agy-only": { command: "fake-agy-cmd", args: ["--fake"] },
						},
					},
				}),
				pub: basePub(),
			});

			// When: FAKE_TOKEN=t で sync（FAKE_MISSING は未設定）
			runCli(fx, ["sync"], { os: "linux", env: { FAKE_TOKEN: "t" } });

			// Then: ~/.gemini/config/mcp_config.json に 2 件だけがあり、http サーバーは serverUrl を持ち type を持たず、
			//       headers は `Bearer t`。Linux ではモードが 0600
			const configPath = join(fx.home, ".gemini", "config", "mcp_config.json");
			const config = readJson(configPath);
			const servers = config.mcpServers as Record<
				string,
				Record<string, unknown>
			>;
			expect(Object.keys(servers ?? {}).sort()).toEqual([
				"fake-agy-only",
				"fake-http",
			]);
			expect(servers["fake-http"]?.serverUrl).toBe(
				"https://example.invalid/token",
			);
			expect(servers["fake-http"]).not.toHaveProperty("type");
			expect(servers["fake-http"]?.headers).toEqual({
				Authorization: "Bearer t",
			});
			// ファイルモードは POSIX の概念のため、Windows 以外でだけ検査する。
			if (process.platform !== "win32") {
				expect(statSync(configPath).mode & 0o777).toBe(0o600);
			}
		},
		TIMEOUT_MS,
	);

	test(
		// biome-ignore lint/suspicious/noTemplateCurlyInString: MCP 設定の ${VAR} 記法をテスト名へ写すため
		"AC-10b Given Bearer ${FAKE_TOKEN} と ${FAKE_MISSING} の http サーバー、T3 の agy 専用フォルダに空の mcp_config.json / When FAKE_TOKEN=t で sync / Then ~/.claude.json の headers は Bearer t（未設定の方は元のまま）、T3 の mcp_config.json にも書かれる",
		() => {
			// Given: headers に変数参照を持つ http サーバー 2 件と、T3 Code が置く空の mcp_config.json
			const t3Config =
				".t3/userdata/providers/antigravity/fakehash/config/mcp_config.json";
			const fx = setup({
				private: basePrivate({
					"mcp/common.json": {
						mcpServers: {
							"fake-http": {
								type: "http",
								url: "https://example.invalid/token",
								// biome-ignore lint/suspicious/noTemplateCurlyInString: MCP 設定の ${VAR} 記法をリテラルで置く必要がある
								headers: { Authorization: "Bearer ${FAKE_TOKEN}" },
							},
							"fake-http-missing": {
								type: "http",
								url: "https://example.invalid/missing",
								// biome-ignore lint/suspicious/noTemplateCurlyInString: MCP 設定の ${VAR} 記法をリテラルで置く必要がある
								headers: { Authorization: "Bearer ${FAKE_MISSING}" },
							},
						},
					},
				}),
				pub: basePub(),
				home: { [t3Config]: "" },
			});

			// When: FAKE_TOKEN=t で sync（FAKE_MISSING は未設定）
			runCli(fx, ["sync"], { os: "linux", env: { FAKE_TOKEN: "t" } });

			// Then: Claude 側は解決できた headers だけ値になり、未設定の方は起動時の展開に任せて元のまま
			const claude = readJson(join(fx.home, ".claude.json"))
				.mcpServers as Record<string, Record<string, unknown>>;
			expect(claude["fake-http"]?.headers).toEqual({
				Authorization: "Bearer t",
			});
			expect(claude["fake-http-missing"]?.headers).toEqual({
				// biome-ignore lint/suspicious/noTemplateCurlyInString: 未解決のまま残ることを確かめる
				Authorization: "Bearer ${FAKE_MISSING}",
			});
			// Then: T3 の agy 専用フォルダにも ~/.gemini/config と同じ内容が書かれる
			const t3 = readJson(join(fx.home, t3Config)).mcpServers as Record<
				string,
				Record<string, unknown>
			>;
			expect(t3["fake-http"]?.headers).toEqual({ Authorization: "Bearer t" });
			if (process.platform !== "win32") {
				expect(statSync(join(fx.home, ".claude.json")).mode & 0o777).toBe(
					0o600,
				);
				expect(statSync(join(fx.home, t3Config)).mode & 0o777).toBe(0o600);
			}
		},
		TIMEOUT_MS,
	);

	test(
		"AC-10c Given os: [linux] のサーバーと os 指定なしのサーバー / When linux と windows で sync / Then linux では両方（os キーは書かない）、windows では os 指定なしだけ",
		() => {
			const spec = (): FixtureSpec => ({
				private: basePrivate({
					"mcp/common.json": {
						mcpServers: {
							"fake-linux-only": {
								type: "stdio",
								command: "fake-cmd",
								os: ["linux"],
							},
							"fake-any": { type: "stdio", command: "fake-any" },
						},
					},
				}),
				pub: basePub(),
			});
			const claudeServers = (fx: ReturnType<typeof setup>) =>
				readJson(join(fx.home, ".claude.json")).mcpServers as Record<
					string,
					Record<string, unknown>
				>;

			// When / Then: linux では両方が配られ、os キーは取り去られる
			const linux = setup(spec());
			runCli(linux, ["sync"], { os: "linux" });
			const onLinux = claudeServers(linux);
			expect(Object.keys(onLinux).sort()).toEqual([
				"fake-any",
				"fake-linux-only",
			]);
			expect(onLinux["fake-linux-only"]).not.toHaveProperty("os");
			const agy = readJson(
				join(linux.home, ".gemini", "config", "mcp_config.json"),
			).mcpServers as Record<string, unknown>;
			expect(Object.keys(agy).sort()).toEqual(["fake-any", "fake-linux-only"]);

			// When / Then: windows では os 指定なしだけが配られる
			const windows = setup(spec());
			runCli(windows, ["sync"], { os: "windows" });
			expect(Object.keys(claudeServers(windows))).toEqual(["fake-any"]);
		},
		TIMEOUT_MS,
	);

	/** 受け入れ条件 11〜14 が共有する口調まわりの偽 repo。 */
	function styleRepo(home: FixtureSpec["home"] = {}): FixtureSpec {
		return {
			private: basePrivate({
				"styles.json": { default: "kuro-nee", agy: ["kuro-nee"] },
				"output-styles/kuro-nee.md": outputStyle(
					"クロねえ",
					"# クロねえ\n\nクロねえの本文",
				),
				"output-styles/gen.md": outputStyle("ゲン", "# ゲン\n\nゲンの本文"),
				"output-styles/mei.md": outputStyle("メイ", "# メイ\n\nメイの本文"),
			}),
			pub: basePub(),
			home: { ".claude/settings.json": {}, ...home },
		};
	}

	const stateFile = (fx: Fixture) =>
		join(fx.home, ".local", "state", "dotagents", "style");
	const agyStyleRule = (fx: Fixture) =>
		join(fx.home, ".gemini", "config", "rules", "output-style.md");
	const legacyGeminiMd = (fx: Fixture) => join(fx.home, ".gemini", "GEMINI.md");
	const claudeSettings = (fx: Fixture) =>
		join(fx.home, ".claude", "settings.json");

	test(
		"AC-11 Given kuro-nee.md（name: クロねえ）と gen.md、styles.json の agy に kuro-nee だけ / When style use kuro-nee / Then rules/output-style.md に trigger: always_on と # 応答の声色 が書かれ、旧 GEMINI.md が掃除され、outputStyle が クロねえ、状態ファイルが kuro-nee",
		() => {
			// Given: output-styles に kuro-nee.md（name: クロねえ）と gen.md、styles.json の agy に kuro-nee だけ。
			// 旧配置の ~/.gemini/GEMINI.md と T3 プロファイルも用意しておく。
			const fx = setup(
				styleRepo({
					".gemini/GEMINI.md": "# 応答の声色\n\n旧配置の口調\n",
					".t3/userdata/providers/antigravity/prof1/config/rules/.keep": "",
				}),
			);

			// When: style use kuro-nee
			runCli(fx, ["style", "use", "kuro-nee"]);

			// Then: ~/.gemini/config/rules/output-style.md と T3 プロファイル配下に生成され、
			//       trigger: always_on を持ち元ファイルの frontmatter を含まず、旧 GEMINI.md は消える
			const t3StyleRule = join(
				fx.home,
				".t3",
				"userdata",
				"providers",
				"antigravity",
				"prof1",
				"config",
				"rules",
				"output-style.md",
			);
			for (const path of [agyStyleRule(fx), t3StyleRule]) {
				const content = readFileSync(path, "utf8");
				expect(
					content.startsWith("---\ntrigger: always_on\n---\n\n# 応答の声色"),
				).toBe(true);
				expect(content).not.toContain("name: クロねえ");
				expect(content).not.toContain("keep-coding-instructions");
			}
			expect(isAbsent(legacyGeminiMd(fx))).toBe(true);
			expect(readJson(claudeSettings(fx)).outputStyle).toBe("クロねえ");
			expect(readFileSync(stateFile(fx), "utf8").trim()).toBe("kuro-nee");
		},
		TIMEOUT_MS,
	);

	test(
		"AC-12 Given 上の状態（style use kuro-nee 済み） / When style use gen / Then rules/output-style.md が無く、outputStyle が gen.md の name",
		() => {
			// Given: 上の状態（AC-11 の偽 repo で style use kuro-nee を済ませた状態）
			const fx = setup(styleRepo());
			runCli(fx, ["style", "use", "kuro-nee"]);

			// When: style use gen
			runCli(fx, ["style", "use", "gen"]);

			// Then: ~/.gemini/config/rules/output-style.md が無く、settings の outputStyle が gen.md の name
			expect(isAbsent(agyStyleRule(fx))).toBe(true);
			expect(readJson(claudeSettings(fx)).outputStyle).toBe("ゲン");
		},
		TIMEOUT_MS,
	);

	test(
		"AC-13 Given 状態ファイルが kuro-nee、outputStyle が別の名前 / When style current / Then 標準出力が kuro-nee、標準エラーに警告、終了コード 0",
		() => {
			// Given: 状態ファイルが kuro-nee、settings の outputStyle が別の名前
			const fx = setup(
				styleRepo({
					".local/state/dotagents/style": "kuro-nee\n",
					".claude/settings.json": { outputStyle: "ゲン" },
				}),
			);

			// When: style current
			const result = runCli(fx, ["style", "current"]);

			// Then: 標準出力が kuro-nee、標準エラーに警告、終了コード 0
			expect(result.stdout.trim()).toBe("kuro-nee");
			expect(result.stderr.trim().length).toBeGreaterThan(0);
			expect(result.exitCode).toBe(0);
		},
		TIMEOUT_MS,
	);

	test(
		"AC-14 Given 状態ファイルが無く、~/.gemini/agy-output-style.active が mei / When style current / Then 標準出力が mei",
		() => {
			// Given: 状態ファイルが無く、~/.gemini/agy-output-style.active が mei
			const fx = setup(
				styleRepo({ ".gemini/agy-output-style.active": "mei\n" }),
			);
			expect(isAbsent(stateFile(fx))).toBe(true);

			// When: style current
			const result = runCli(fx, ["style", "current"]);

			// Then: 標準出力が mei
			expect(result.stdout.trim()).toBe("mei");
		},
		TIMEOUT_MS,
	);

	test(
		"AC-15 Given private に未コミットの変更がある git repo / When sync --pull / Then pull を飛ばす警告が出て、リンクは張られ、終了コードは 0",
		() => {
			// Given: private に未コミットの変更がある git repo（リモートは無い）
			const fx = setup(standardRepo());
			gitInitAndCommit(fx.privateRoot);
			writeFileSync(
				join(fx.privateRoot, "AGENTS.md"),
				"# AGENTS（未コミットの変更）\n",
			);

			// When: sync --pull
			const result = runCli(fx, ["sync", "--pull"]);

			// Then: pull を飛ばす警告が出て、リンクは張られ、終了コードは 0
			// 警告文の書式は仕様で決まっていないため、集計の警告件数と「pull」に触れる行の存在で判定する。
			const summary = parseSummary(result.output);
			expect(summary).not.toBeNull();
			expect(summary?.warnings ?? 0).toBeGreaterThanOrEqual(1);
			expect(
				nonSummaryLines(result.output).some((line) => /pull/i.test(line)),
			).toBe(true);
			expect(resolvedTarget(join(fx.home, ".claude", "CLAUDE.md"))).toBe(
				join(fx.privateRoot, "AGENTS.md"),
			);
			expect(
				resolvedTarget(join(fx.home, ".claude", "skills", "skill-common")),
			).toBe(join(fx.pubRoot, "skills", "common", "skill-common"));
			expect(result.exitCode).toBe(0);
		},
		TIMEOUT_MS,
	);
});
