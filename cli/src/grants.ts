// NixOS の agy のサンドボックスを動かすため、読み取り許可を agy の config.json に足す。
// agy はサンドボックスに自分の実行ファイルしかマウントせず、/nix/store が見えないと動的リンカを
// 見つけられずに起動できない（google-antigravity/antigravity-cli#1753）。上流で直ったら、このファイルは不要になる。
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

/** サンドボックスに見せる場所。/run/current-system が無いと ls や cat などの基本コマンドが見つからない。 */
const NIX_PATHS = ["/nix/store", "/run/current-system"];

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

/** NixOS でだけ許可を足す。config.json は agy が作るファイルのため、無ければ作らずに次の同期へ任せる。 */
export function syncAgyGrants(ctx: Context, report: Reporter): void {
	if (!NIX_PATHS.every((path) => existsSync(path))) return;
	const grants = NIX_PATHS.map((path) => `read_file(${path})`);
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
