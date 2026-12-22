// task.json の読み込みと検証。オーケストレーターが書く唯一の入力。
// レビュアーを指定する欄は意図的に持たない（郵便係が実装役から機械的に選ぶ）。
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { gitCommonDir } from "./git";
import { vendorOf } from "./models";

export interface Task {
	/** タスク名。郵便受けのディレクトリ名と Rex のセッション名に使う。 */
	name: string;
	/** 実装役が作業する worktree の絶対パス。 */
	worktree: string;
	/** 差分の起点。省略時は初回実行時の HEAD を台帳に固定する。 */
	base?: string;
	/** 仕様書（spec.md）の絶対パス。 */
	spec: string;
	/** 実装役のモデル名（models.ts の一覧から）。 */
	implementer: string;
	/** 郵便係が自分で回すテストコマンド。worktree で bash -lc に渡す。 */
	test: string;
	/** 実装役が書き換えてはいけないファイル（受入テストなど）。worktree からの相対パス。acceptance.dir も含む。 */
	protectedPaths: string[];
	/** 受入テスト作成役を走らせるときの設定。省略時は作らない。 */
	acceptance?: Acceptance;
	/** 重い項目か（設計書だけでは不安、または設計が重い）。true なら Gemini 側のレビュアーを Carbon から選ぶ。 */
	heavy: boolean;
	/** レビュー往復の上限回数。 */
	maxRounds: number;
	/** 郵便受けの repo 単位のキー（git の共通ディレクトリから求める）。 */
	repoKey: string;
}

export interface Acceptance {
	/** 受入テストを置くディレクトリ（worktree からの相対パス）。作成役が触ってよいのはここだけ。 */
	dir: string;
	/** true なら受入テストを作ったところで止める（実装とレビューに進まない）。 */
	only: boolean;
}

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const DEFAULT_MAX_ROUNDS = 3;

/** task.json を読み、検証済みの Task を返す。相対パスは task.json の場所から解決する。 */
export function loadTask(path: string): Task {
	const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
	const here = dirname(resolve(path));
	const name = requireString(raw, "name");
	if (!NAME_PATTERN.test(name))
		throw new Error(`name に使えない文字がある: ${name}`);
	const worktree = resolve(here, requireString(raw, "worktree"));
	if (!existsSync(worktree) || !statSync(worktree).isDirectory()) {
		throw new Error(`worktree が無い: ${worktree}`);
	}
	const spec = resolve(here, requireString(raw, "spec"));
	if (!existsSync(spec)) throw new Error(`spec が無い: ${spec}`);
	const implementer = requireString(raw, "implementer");
	vendorOf(implementer);
	if ("reviewer" in raw)
		throw new Error("reviewer は指定できない（郵便係が自動で選ぶ）");
	const acceptance = readAcceptance(raw);
	const protectedPaths = readProtected(raw);
	if (acceptance && !protectedPaths.includes(acceptance.dir)) {
		protectedPaths.push(acceptance.dir);
	}
	return {
		name,
		worktree,
		base: optionalString(raw, "base"),
		spec,
		implementer,
		test: requireString(raw, "test"),
		protectedPaths,
		acceptance,
		heavy: readHeavy(raw),
		maxRounds: readMaxRounds(raw),
		repoKey: repoKeyOf(worktree),
	};
}

function readAcceptance(raw: Record<string, unknown>): Acceptance | undefined {
	const value = raw.acceptance;
	if (value === undefined) return undefined;
	if (typeof value !== "object" || value === null) {
		throw new Error(
			"task.json の acceptance は { dir, only } のオブジェクトにする",
		);
	}
	const obj = value as Record<string, unknown>;
	const dir = requireString(obj, "dir").replace(/\/+$/, "");
	assertRelative(dir);
	if (obj.only !== undefined && typeof obj.only !== "boolean") {
		throw new Error("task.json の acceptance.only は真偽値にする");
	}
	return { dir, only: obj.only === true };
}

function assertRelative(p: string): void {
	if (isAbsolute(p) || p.split(/[\\/]/).includes("..")) {
		throw new Error(`worktree 内の相対パスにする: ${p}`);
	}
}

function requireString(raw: Record<string, unknown>, key: string): string {
	const value = raw[key];
	if (typeof value !== "string" || value.trim() === "") {
		throw new Error(`task.json の ${key} は空でない文字列にする`);
	}
	return value;
}

function optionalString(
	raw: Record<string, unknown>,
	key: string,
): string | undefined {
	return raw[key] === undefined ? undefined : requireString(raw, key);
}

function readProtected(raw: Record<string, unknown>): string[] {
	const value = raw.protectedPaths ?? [];
	if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) {
		throw new Error("task.json の protectedPaths は文字列の配列にする");
	}
	for (const p of value) assertRelative(p);
	return [...value];
}

function readHeavy(raw: Record<string, unknown>): boolean {
	const value = raw.heavy ?? false;
	if (typeof value !== "boolean") {
		throw new Error("task.json の heavy は真偽値にする");
	}
	return value;
}

function readMaxRounds(raw: Record<string, unknown>): number {
	const value = raw.maxRounds ?? DEFAULT_MAX_ROUNDS;
	if (
		typeof value !== "number" ||
		!Number.isInteger(value) ||
		value < 1 ||
		value > 10
	) {
		throw new Error("task.json の maxRounds は 1〜10 の整数にする");
	}
	return value;
}

/** 同じリポジトリの worktree 同士で台帳を共有するため、git の共通ディレクトリの親の名前を使う。 */
function repoKeyOf(worktree: string): string {
	return basename(dirname(gitCommonDir(worktree)));
}
