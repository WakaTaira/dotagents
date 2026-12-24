import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
} from "./acceptance/helpers";

const fixtures: Fixture[] = [];
afterEach(() => {
	for (const fx of fixtures.splice(0)) removeFixture(fx);
});

const SERVER = {
	command: "node",
	args: ["-e", 'run("C:\\\\x")'],
	default_tools_approval_mode: "approve",
	omit_tools_from: ["deferred"],
};
const TABLE = [
	"[mcp_servers.shared_memory]",
	'command = "node"',
	'args = ["-e", "run(\\"C:\\\\\\\\x\\")"]',
	'default_tools_approval_mode = "approve"',
	'omit_tools_from = ["deferred"]',
].join("\n");

/** config.toml を置いて同期の準備をする。config が undefined なら置かない。 */
function setup(config?: string) {
	const fx = createFixture({
		private: basePrivate({
			"mcp/common.json": { mcpServers: { everywhere: { command: "x" } } },
			"mcp/codex.json": { mcpServers: { shared_memory: SERVER } },
			"settings/codex/hooks.json": { hooks: {} },
			"settings/agy/hooks.json": {},
		}),
		pub: basePub(),
		home: config === undefined ? {} : { ".codex/config.toml": config },
	});
	fixtures.push(fx);
	const path = join(fx.home, ".codex", "config.toml");
	const sync = () => {
		const result = runCli(fx, ["sync"]);
		expect(result.exitCode).toBe(0);
		return result;
	};
	return { fx, path, sync, content: () => readFileSync(path, "utf8") };
}

/** 書き込みを伴う同期の後、もう一度同期しても何も変わらないことを確かめる。 */
function expectSettled(sync: () => { output: string }): void {
	expect(parseSummary(sync().output)?.changes).toBe(0);
}

test("hooks.json をリンクする", () => {
	const { fx, sync } = setup();
	sync();
	expect(resolvedTarget(join(fx.home, ".codex", "hooks.json"))).toBe(
		join(fx.privateRoot, "settings", "codex", "hooks.json"),
	);
});

test("config.toml が無いホストでは作らない", () => {
	const { path, sync } = setup();
	sync();
	expect(isAbsent(path)).toBe(true);
});

test("ほかの設定を 1 文字も変えずに、Codex 用のサーバーだけを末尾に足す", () => {
	for (const config of [
		'model = "m" # 既定\n\n[mcp_servers.other]\ncommand = "o"\n',
		'model = "m"\n',
	]) {
		const { content, sync } = setup(config);
		sync();
		expect(content()).toBe(`${config}\n${TABLE}\n`);
		expectSettled(sync);
	}
});

test("空の config.toml には表だけを書く", () => {
	const { content, sync } = setup("");
	sync();
	expect(content()).toBe(`${TABLE}\n`);
});

test("定義と違う値だけを直し、足された項目・下位の表・周りの設定を残す", () => {
	const { content, sync } = setup(
		[
			'model = "m"',
			"",
			"[mcp_servers.shared_memory] # 古い定義",
			"enabled = false",
			'command = "old"',
			'env = { A = "1" }',
			"",
			"# 次の表の説明",
			"[mcp_servers.shared_memory.tools.save]",
			'approval_mode = "prompt"',
			"",
			"[tui]",
			"x = 1",
			"",
		].join("\n"),
	);
	sync();
	expect(content()).toBe(
		[
			'model = "m"',
			"",
			"[mcp_servers.shared_memory]",
			"enabled = false",
			'command = "node"',
			'env = { A = "1" }',
			...TABLE.split("\n").slice(2),
			"",
			"# 次の表の説明",
			"[mcp_servers.shared_memory.tools.save]",
			'approval_mode = "prompt"',
			"",
			"[tui]",
			"x = 1",
			"",
		].join("\n"),
	);
	expectSettled(sync);
});

test("安全に書き換えられない config.toml は、警告して触らない", () => {
	for (const config of [
		"model = \n",
		'mcp_servers = { other = { command = "o" } }\n',
		'[mcp_servers]\nshared_memory = { command = "old" }\n',
		'[mcp_servers]\nshared_memory.command = "old"\n',
	]) {
		const { path, content, sync } = setup(config);
		const { stderr } = sync();
		expect(stderr).toContain(path);
		expect(content()).toBe(config);
	}
});

test("警告に設定の値を載せない", () => {
	const { sync } = setup('token = "secret-value\n');
	expect(sync().output).not.toContain("secret-value");
});
