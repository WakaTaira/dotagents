// MCP サーバーの定義を Claude（~/.claude.json）・agy（mcp_config.json）・Codex（config.toml）へ配る。
// 解決した環境変数の値は出力しない。警告には変数名だけを載せる。
import { chmodSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { syncCodexMcp } from "./codex-mcp";
import type { Context } from "./context";
import {
	formatJson,
	isPlainObject,
	type JsonObject,
	readJsonObject,
	readTextOrNull,
	sameJsonText,
	writeJson,
} from "./fsutil";
import { agyConfigDirs } from "./links";
import { FatalError, type Reporter } from "./report";

type Harness = "claude" | "agy" | "codex";
export type ServerMap = Record<string, JsonObject>;

/**
 * 環境ごとに読む定義ファイル。同名のサーバーは後のファイルが勝つ。
 * Codex の MCP サーバーはホストごとに config.toml で管理するため、共通の定義は配らない。
 */
const SERVER_FILES: Record<Harness, string[]> = {
	claude: ["common.json", "claude.json"],
	agy: ["common.json", "agy.json"],
	codex: ["codex.json"],
};

/** Claude 側で解決する env の値の形（値全体が 1 つの変数）。既存 sync-mcp と同じ。 */
const CLAUDE_ENV_VAR = /^\$([A-Z_][A-Z0-9_]*)$/;

/** agy 側で解決する変数参照（`$VAR` と `${VAR}`、文字列の途中も含む）。 */
const AGY_VAR_REF =
	/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;

/** Windows 固有のため環境間で共有しないサーバー名。 */
const LOCAL_ONLY_NAME = /windows/i;

const SECRET_FILE_MODE = 0o600;

/** MCP の同期を行う。 */
export function syncMcp(ctx: Context, report: Reporter): void {
	syncClaudeMcp(ctx, loadServers(ctx, "claude"), report);
	syncAgyMcp(ctx, loadServers(ctx, "agy"), report);
	syncCodexMcp(ctx, loadServers(ctx, "codex"), report);
}

/** 環境に配るサーバーを定義ファイルから集める。 */
function loadServers(ctx: Context, harness: Harness): ServerMap {
	const servers: ServerMap = {};
	for (const file of SERVER_FILES[harness]) {
		const path = join(ctx.root, "mcp", file);
		const config = readJsonObject(path);
		if (config === null) continue;
		Object.assign(servers, serversOf(config, path));
	}
	return forOs(servers, ctx.os);
}

/**
 * サーバーの `os`（対象 OS の配列）を見て、今の OS 向けでないものを除き、`os` 自体は取り去る。
 * `os` が無いサーバーはすべての OS に配る。
 */
function forOs(servers: ServerMap, os: Context["os"]): ServerMap {
	const result: ServerMap = {};
	for (const [name, server] of Object.entries(servers)) {
		const { os: targets, ...rest } = server;
		if (Array.isArray(targets) && !targets.includes(os)) continue;
		result[name] = rest;
	}
	return result;
}

/** 設定ファイルの mcpServers を検証して取り出す。 */
function serversOf(config: JsonObject, path: string): ServerMap {
	const servers = config.mcpServers ?? {};
	if (!isPlainObject(servers)) {
		throw new FatalError(`${path} の mcpServers がオブジェクトではない`);
	}
	for (const [name, server] of Object.entries(servers)) {
		if (!isPlainObject(server)) {
			throw new FatalError(`${path} のサーバー ${name} がオブジェクトではない`);
		}
	}
	return servers as ServerMap;
}

/** 環境変数を読む。空文字は未設定として扱う（既存 sync-mcp と同じ）。 */
function lookupEnv(name: string): string | undefined {
	const value = process.env[name];
	return value ? value : undefined;
}

// ---- Claude 向け ----

/** ~/.claude.json の mcpServers へマージする。他のキーと既存サーバーは消さない。 */
function syncClaudeMcp(
	ctx: Context,
	servers: ServerMap,
	report: Reporter,
): void {
	const desired = prepareClaudeServers(servers, report);
	if (Object.keys(desired).length === 0) return;
	const path = join(ctx.home, ".claude.json");
	const target = readJsonObject(path) ?? {};
	const current = isPlainObject(target.mcpServers) ? target.mcpServers : {};
	const { next, updated } = diffClaudeServers(current, desired);
	if (updated.length > 0) {
		target.mcpServers = next;
		writeJson(path, target);
		for (const name of updated) report.change(`MCP(claude): ${name} を更新`);
	}
	restrictSecretMode(path, report);
}

/**
 * 解決した秘密を含むファイルのモードを 0600 に揃える（Windows では何もしない）。
 * ~/.claude.json は Claude Code が 0644 で作ることがあるため、同期のたびに確かめる。
 */
function restrictSecretMode(path: string, report: Reporter): void {
	if (process.platform === "win32" || readTextOrNull(path) === null) return;
	if (hasSecretMode(path)) return;
	chmodSync(path, SECRET_FILE_MODE);
	report.change(`MCP: ${path} のモードを 0600 にした`);
}

/** 取り込むサーバーを選び、env を解決する。ローカル専用の名前は除く。 */
function prepareClaudeServers(servers: ServerMap, report: Reporter): ServerMap {
	const prepared: ServerMap = {};
	for (const [name, raw] of Object.entries(servers)) {
		if (LOCAL_ONLY_NAME.test(name)) continue;
		prepared[name] = resolveClaudeHeaders(
			name,
			resolveClaudeEnv(name, raw, report),
			report,
		);
	}
	return prepared;
}

/**
 * headers の変数参照（`${VAR}` と `$VAR`）を同期の時点で解決する。
 * Claude は起動時の環境変数で展開するが、T3 Code 等から起動されると変数が届かず、
 * `${VAR}` がそのまま送られて認証に失敗するため、値を書き込んでおく（~/.claude.json は 0600）。
 * 未設定の変数があれば headers を元のまま残し、起動時の展開に任せる。
 */
function resolveClaudeHeaders(
	name: string,
	server: JsonObject,
	report: Reporter,
): JsonObject {
	if (!isPlainObject(server.headers)) return server;
	const missing = new Set<string>();
	const headers = resolveRefs(server.headers, missing);
	if (missing.size > 0) {
		report.warn(
			`MCP(claude): ${name} の headers は ${[...missing].join(", ")} が未設定のため解決しない`,
		);
		return server;
	}
	return { ...server, headers };
}

/**
 * 既存の mcpServers に取り込み後の定義を重ねた結果と、内容が変わるサーバー名を返す。
 * 既存サーバーは消さない。入力は書き換えない。
 */
function diffClaudeServers(
	current: JsonObject,
	desired: ServerMap,
): { next: JsonObject; updated: string[] } {
	const next: JsonObject = { ...current };
	const updated: string[] = [];
	for (const [name, server] of Object.entries(desired)) {
		if (sameJsonText(current[name], server)) continue;
		next[name] = server;
		updated.push(name);
	}
	return { next, updated };
}

/** env の `$VAR` を解決する。未設定の変数はそのキーごと env から外す。 */
function resolveClaudeEnv(
	name: string,
	raw: JsonObject,
	report: Reporter,
): JsonObject {
	const server = structuredClone(raw);
	if (!isPlainObject(server.env)) return server;
	const env = server.env;
	for (const [key, value] of Object.entries(env)) {
		const match = typeof value === "string" ? CLAUDE_ENV_VAR.exec(value) : null;
		if (!match?.[1]) continue;
		const resolved = lookupEnv(match[1]);
		if (resolved !== undefined) {
			env[key] = resolved;
		} else {
			delete env[key];
			report.warn(
				`MCP(claude): ${name} の ${match[1]} が未設定のため env から除外`,
			);
		}
	}
	return server;
}

// ---- agy 向け ----

/**
 * mcp_config.json を生成物として丸ごと書く。~/.gemini/config に加え、T3 Code が agy ごとに作る
 * 専用の設定フォルダにも書く（T3 は空の mcp_config.json を置くため、書かないと MCP が使えない）。
 */
function syncAgyMcp(ctx: Context, servers: ServerMap, report: Reporter): void {
	const result: ServerMap = {};
	for (const [name, raw] of Object.entries(servers)) {
		const server = toAgyServer(name, raw, report);
		if (server !== null) result[name] = server;
	}
	const text = formatJson({ mcpServers: result });
	for (const dir of agyConfigDirs(ctx)) {
		writeSecretFile(join(dir, "mcp_config.json"), text, report);
	}
}

/**
 * 元の定義の env と headers の変数参照を先に解決し、未設定の変数が無いサーバーだけを agy の形式へ変換する。
 * 変換で落ちる項目（http の env 等）も検査の対象に含める。未設定があれば書かない（null を返す）。
 */
function toAgyServer(
	name: string,
	raw: JsonObject,
	report: Reporter,
): JsonObject | null {
	const server = structuredClone(raw);
	const missing = new Set<string>();
	for (const key of ["env", "headers"]) {
		const values = server[key];
		if (isPlainObject(values)) server[key] = resolveRefs(values, missing);
	}
	if (missing.size > 0) {
		report.warn(
			`MCP(agy): ${name} は ${[...missing].join(", ")} が未設定のため書かない`,
		);
		return null;
	}
	return convertTransport(server);
}

/** http のサーバーを `{serverUrl, headers}` に変える。それ以外はそのまま。 */
function convertTransport(server: JsonObject): JsonObject {
	if (server.type !== "http") return server;
	const converted: JsonObject = { serverUrl: server.url };
	if (server.headers !== undefined) converted.headers = server.headers;
	return converted;
}

/** オブジェクトの文字列値に含まれる変数参照を解決する。未設定の変数名は missing に足す。 */
function resolveRefs(values: JsonObject, missing: Set<string>): JsonObject {
	const resolved: JsonObject = {};
	for (const [key, value] of Object.entries(values)) {
		resolved[key] =
			typeof value === "string" ? substitute(value, missing) : value;
	}
	return resolved;
}

function substitute(text: string, missing: Set<string>): string {
	return text.replace(AGY_VAR_REF, (whole, braced?: string, bare?: string) => {
		const name = braced ?? bare;
		if (!name) return whole;
		const value = lookupEnv(name);
		if (value === undefined) {
			missing.add(name);
			return "";
		}
		return value;
	});
}

/**
 * 秘密を含みうるファイルを、内容が変わるときだけ書く。
 * Windows 以外では、書く前後ともモードを 0600 に保つ。
 */
function writeSecretFile(path: string, text: string, report: Reporter): void {
	const restrict = process.platform !== "win32";
	mkdirSync(dirname(path), { recursive: true });
	const existing = readTextOrNull(path);
	if (restrict && existing !== null && !hasSecretMode(path)) {
		chmodSync(path, SECRET_FILE_MODE);
		report.change(`MCP(agy): ${path} のモードを 0600 にした`);
	}
	if (existing === text) return;
	writeFileSync(path, text, restrict ? { mode: SECRET_FILE_MODE } : {});
	if (restrict) chmodSync(path, SECRET_FILE_MODE);
	report.change(`MCP(agy): ${path} を更新`);
}

function hasSecretMode(path: string): boolean {
	return (statSync(path).mode & 0o777) === SECRET_FILE_MODE;
}
