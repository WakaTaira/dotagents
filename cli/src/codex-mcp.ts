// MCP サーバーの定義（mcp/codex.json）を Codex の設定（~/.codex/config.toml）へ反映する。
// config.toml はホストごとの設定と Codex 自身が書く状態を持つため、管理するサーバーの表だけを書き換える。
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "./context";
import {
	isPlainObject,
	type JsonObject,
	readTextOrNull,
	sameJsonText,
} from "./fsutil";
import type { ServerMap } from "./mcp";
import type { Reporter } from "./report";

/** テキストの中の範囲（終わりは含まない）。 */
interface Span {
	start: number;
	end: number;
}

/** 定義にあるサーバーを config.toml に揃える。Codex を使っていない（ファイルが無い）ホストでは何もしない。 */
export function syncCodexMcp(
	ctx: Context,
	servers: ServerMap,
	report: Reporter,
): void {
	const path = join(ctx.home, ".codex", "config.toml");
	for (const [name, server] of Object.entries(servers)) {
		const text = readTextOrNull(path);
		if (text === null) return;
		const next = withServer(text, name, server);
		if (next === null) {
			report.warn(
				`MCP(codex): ${path} の mcp_servers.${name} を安全に書き換えられないため触らない`,
			);
		} else if (next !== text) {
			writeFileSync(path, next);
			report.change(`MCP(codex): ${name} を更新`);
		}
	}
}

/**
 * サーバーの表を定義に揃えた設定を返す。表に足されたほかの項目と、下位の表（tools 等）は残す。
 * 書き換えの前後でほかの設定が変わらないことを確かめ、確かめられなければ null を返す。
 */
function withServer(
	text: string,
	name: string,
	desired: JsonObject,
): string | null {
	const before = parseToml(text);
	if (before === null) return null;
	const span = tableSpan(text, name);
	if (span === null && !canAppend(before, text, name)) return null;
	const own = span ? serverOf(parseToml(textIn(text, span)), name) : {};
	if (own === undefined) return null;
	const merged = { ...own, ...desired };
	if (sameJsonText(own, merged)) return text;
	const next = replaceSpan(text, span, formatTable(name, merged));
	const after = parseToml(next);
	if (after === null || !hasEntries(serverOf(after, name), merged)) return null;
	return sameJsonText(withoutServer(before, name), withoutServer(after, name))
		? next
		: null;
}

/** 構文エラーなら null。エラーの本文は設定の値を含みうるため捨てる。 */
function parseToml(text: string): JsonObject | null {
	try {
		return Bun.TOML.parse(text) as JsonObject;
	} catch {
		return null;
	}
}

/** `[mcp_servers.<name>]` の見出しから、その表の最後の項目までの範囲。見出しが無ければ null。 */
function tableSpan(text: string, name: string): Span | null {
	const header = new RegExp(
		`^[ \\t]*\\[[ \\t]*mcp_servers[ \\t]*\\.[ \\t]*(?:${name}|"${name}")[ \\t]*\\].*$`,
		"m",
	).exec(text);
	if (header === null) return null;
	const bodyStart = header.index + header[0].length;
	const nextHeader = text.slice(bodyStart).search(/^[ \t]*\[/m);
	const body = text.slice(
		bodyStart,
		nextHeader === -1 ? undefined : bodyStart + nextHeader,
	);
	// 末尾の空行とコメントは、次の表の説明でありうるため範囲に含めない
	const trailing = /(?:\r?\n[ \t]*(?:#.*)?)*$/.exec(body)?.[0].length ?? 0;
	return { start: header.index, end: bodyStart + body.length - trailing };
}

/** 末尾に表を足せる形か。サーバーが別の書き方で定義済みの場合と、mcp_servers がインラインの表の場合は足せない。 */
function canAppend(config: JsonObject, text: string, name: string): boolean {
	if (config.mcp_servers === undefined) return true;
	return (
		serverOf(config, name) === undefined &&
		/^[ \t]*\[[ \t]*mcp_servers[ \t]*[.\]]/m.test(text)
	);
}

function serverOf(
	config: JsonObject | null,
	name: string,
): JsonObject | undefined {
	const servers = config?.mcp_servers;
	const server = isPlainObject(servers) ? servers[name] : undefined;
	return isPlainObject(server) ? server : undefined;
}

/** 指定のサーバーを除いた設定。 */
function withoutServer(config: JsonObject, name: string): JsonObject {
	const { mcp_servers, ...rest } = config;
	if (!isPlainObject(mcp_servers)) return config;
	const { [name]: _, ...others } = mcp_servers;
	return Object.keys(others).length > 0
		? { ...rest, mcp_servers: others }
		: rest;
}

function hasEntries(
	actual: JsonObject | undefined,
	expected: JsonObject,
): boolean {
	return Object.entries(expected).every(([key, value]) =>
		sameJsonText(actual?.[key], value),
	);
}

function textIn(text: string, { start, end }: Span): string {
	return text.slice(start, end);
}

/** 範囲を置き換える。範囲が無ければ、空行を挟んで末尾に足す。 */
function replaceSpan(text: string, span: Span | null, table: string): string {
	if (span) return text.slice(0, span.start) + table + text.slice(span.end);
	const head = text.trimEnd();
	return `${head === "" ? "" : `${head}\n\n`}${table}\n`;
}

function formatTable(name: string, server: JsonObject): string {
	const entries = Object.entries(server).map(
		([key, value]) => `${formatKey(key)} = ${formatValue(value)}`,
	);
	return [`[mcp_servers.${formatKey(name)}]`, ...entries].join("\n");
}

function formatKey(key: string): string {
	return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

/** TOML の値にする。文字列・数値・真偽値は JSON と同じ書き方で表せる。 */
function formatValue(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(formatValue).join(", ")}]`;
	if (!isPlainObject(value)) return JSON.stringify(value);
	const entries = Object.entries(value).map(
		([key, item]) => `${formatKey(key)} = ${formatValue(item)}`,
	);
	return `{ ${entries.join(", ")} }`;
}
