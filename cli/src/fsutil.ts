// JSON とファイルの読み書きの共通処理。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { FatalError } from "./report";

export type JsonObject = Record<string, unknown>;

/** プレーンなオブジェクトかを判定する。 */
export function isPlainObject(value: unknown): value is JsonObject {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** テキストを読む。ファイルが無ければ null。BOM は除く。 */
export function readTextOrNull(path: string): string | null {
	if (!existsSync(path)) return null;
	return readFileSync(path, "utf8").replace(/^﻿/, "");
}

/**
 * JSON オブジェクトのファイルを読む。ファイルが無ければ null。
 * 構文エラーとオブジェクト以外は FatalError とする。
 * パーサのメッセージは秘密の断片を含みうるため、エラー文に載せない。
 */
export function readJsonObject(path: string): JsonObject | null {
	const text = readTextOrNull(path);
	if (text === null) return null;
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		throw new FatalError(`${path} の JSON に構文エラーがある`);
	}
	if (!isPlainObject(value)) {
		throw new FatalError(`${path} の最上位が JSON オブジェクトではない`);
	}
	return value;
}

/** 書き出し用の JSON 文字列（2 スペース・末尾改行）。 */
export function formatJson(value: unknown): string {
	return `${JSON.stringify(value, null, 2)}\n`;
}

/**
 * JSON.stringify した文字列が一致するか。キー順も比較に含む（順序だけ違うオブジェクトは別物とみなす）。
 * 同期処理は既存のキー順を保って書くため、変更の有無の判定にはこれで足りる。
 */
export function sameJsonText(a: unknown, b: unknown): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

/** JSON をファイルへ書く。 */
export function writeJson(path: string, value: unknown): void {
	writeFileSync(path, formatJson(value));
}
