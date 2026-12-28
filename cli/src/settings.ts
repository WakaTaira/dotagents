// Claude の settings を common → os → host の 3 層で重ね、~/.claude/settings.json に適用する。
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Context } from "./context";
import {
	isPlainObject,
	type JsonObject,
	readJsonObject,
	sameJsonText,
	writeJson,
} from "./fsutil";
import type { Reporter } from "./report";

/**
 * 丸ごと置き換えず子キー単位でマージするキー。
 * マシン固有の env と、Rex 等の外部ツールがローカルに登録した hook を残すため。
 */
const MERGE_KEYS = new Set(["env", "hooks"]);

/** ~/.claude/settings.json の場所。 */
export function claudeSettingsPath(ctx: Context): string {
	return join(ctx.home, ".claude", "settings.json");
}

/** 1 つの層を下地へ重ねた結果を返す。トップレベルは置き換え、MERGE_KEYS だけ子キーでマージする。 */
export function overlay(base: JsonObject, layer: JsonObject): JsonObject {
	const result: JsonObject = { ...base };
	for (const [key, value] of Object.entries(layer)) {
		result[key] = applyKey(key, result[key], value);
	}
	return result;
}

function applyKey(key: string, current: unknown, incoming: unknown): unknown {
	if (
		MERGE_KEYS.has(key) &&
		isPlainObject(current) &&
		isPlainObject(incoming)
	) {
		return { ...current, ...incoming };
	}
	return incoming;
}

/** 配布元のファイルを使う設定か。 */
const pointsToSource = (value: unknown) =>
	JSON.stringify(value)?.includes("dotagents") ?? false;

/**
 * 配布元を向いているのに、共有側から無くなった env と hook を除く。
 * それ以外のローカルの設定は、誰が書いたか区別できないため残す。
 */
export function dropOrphans(local: JsonObject, shared: JsonObject): JsonObject {
	const result: JsonObject = { ...local };
	const listed = (key: string) =>
		isPlainObject(shared[key]) ? shared[key] : {};
	if (isPlainObject(local.env)) {
		result.env = Object.fromEntries(
			Object.entries(local.env).filter(
				([name, value]) => name in listed("env") || !pointsToSource(value),
			),
		);
	}
	if (isPlainObject(local.hooks)) {
		result.hooks = Object.fromEntries(
			Object.entries(local.hooks).flatMap(([event, groups]) => {
				if (event in listed("hooks") || !pointsToSource(groups))
					return [[event, groups]];
				const rest = withoutSourceHooks(groups);
				return rest.length > 0 ? [[event, rest]] : [];
			}),
		);
	}
	return result;
}

/** hook のまとまりから、配布元を向くものだけを除く。 */
function withoutSourceHooks(groups: unknown): unknown[] {
	if (!Array.isArray(groups)) return [];
	return groups.flatMap((group) => {
		if (!pointsToSource(group)) return [group];
		if (!isPlainObject(group) || !Array.isArray(group.hooks)) return [];
		const hooks = group.hooks.filter((hook) => !pointsToSource(hook));
		return hooks.length > 0 ? [{ ...group, hooks }] : [];
	});
}

/** 層のファイルの並び（重ねる順）。 */
function layerPaths(ctx: Context): string[] {
	const dir = join(ctx.root, "settings", "claude");
	return [
		join(dir, "common.json"),
		join(dir, "os", `${ctx.os}.json`),
		join(dir, "host", `${ctx.host}.json`),
	];
}

/** 存在する層を順に重ねる。どの層も無ければ null。 */
function mergeLayers(ctx: Context): JsonObject | null {
	let merged: JsonObject | null = null;
	for (const path of layerPaths(ctx)) {
		const layer = readJsonObject(path);
		if (layer === null) continue;
		merged = overlay(merged ?? {}, layer);
	}
	return merged;
}

/** 重ねた層を ~/.claude/settings.json に適用する。内容が変わるときだけ書く。 */
export function syncSettings(ctx: Context, report: Reporter): void {
	const merged = mergeLayers(ctx);
	if (merged === null) return;
	const path = claudeSettingsPath(ctx);
	const local = readJsonObject(path);
	if (local === null && Object.keys(merged).length === 0) return;
	const next = overlay(dropOrphans(local ?? {}, merged), merged);
	if (local !== null && sameJsonText(local, next)) return;
	mkdirSync(dirname(path), { recursive: true });
	writeJson(path, next);
	report.change(`SETTINGS: ${path} を更新`);
}
