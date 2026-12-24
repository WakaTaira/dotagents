// agy が確認なしで使ってよいものを、agy の config.json に許可として足す。
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "./context";
import {
	isPlainObject,
	type JsonObject,
	readJsonObject,
	sameJsonText,
	writeJson,
} from "./fsutil";
import { agyConfigDirs } from "./links";
import type { Reporter } from "./report";

/** 共有メモリの MCP サーバー（memory/mcp.js）。許可が無いと、メモを 1 件読むたびに確認が出る。 */
const SHARED_MEMORY_GRANT = "mcp(shared_memory/*)";

/**
 * NixOS でサンドボックスに見せる場所。agy は自分の実行ファイルしかマウントせず、/nix/store が見えないと
 * 動的リンカを見つけられずに起動できない（google-antigravity/antigravity-cli#1753。上流で直ったら不要になる）。
 * /run/current-system が無いと ls や cat などの基本コマンドが見つからない。
 */
const NIX_PATHS = ["/nix/store", "/run/current-system"];

/** このホストの agy に出す許可。 */
function hostGrants(): string[] {
	const onNixos = NIX_PATHS.every((path) => existsSync(path));
	const nixPaths = onNixos ? NIX_PATHS : [];
	return [SHARED_MEMORY_GRANT, ...nixPaths.map((path) => `read_file(${path})`)];
}

/** 既存の設定と許可を残したまま、足りない許可だけを加えた設定を返す。 */
export function withGrants(config: JsonObject, grants: string[]): JsonObject {
	const user = objectOf(config.userSettings);
	const global = objectOf(user.globalPermissionGrants);
	const allow = Array.isArray(global.allow) ? global.allow : [];
	const missing = grants.filter((grant) => !allow.includes(grant));
	if (missing.length === 0) return config;
	return {
		...config,
		userSettings: {
			...user,
			globalPermissionGrants: { ...global, allow: [...allow, ...missing] },
		},
	};
}

function objectOf(value: unknown): JsonObject {
	return isPlainObject(value) ? value : {};
}

/** 許可を足す。config.json は agy が作るファイルのため、無ければ作らずに次の同期へ任せる。 */
export function syncAgyGrants(ctx: Context, report: Reporter): void {
	const grants = hostGrants();
	for (const dir of agyConfigDirs(ctx)) {
		const path = join(dir, "config.json");
		const config = readJsonObject(path);
		if (config === null) continue;
		const next = withGrants(config, grants);
		if (sameJsonText(config, next)) continue;
		writeJson(path, next);
		report.change(`GRANTS(agy): ${path} を更新`);
	}
}
