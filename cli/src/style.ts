// 口調（output style）の選択状態と、agy 向けの生成物 GEMINI.md を扱う。
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Context } from "./context";
import { readJsonObject, readTextOrNull, writeJson } from "./fsutil";
import { FatalError, Reporter } from "./report";
import { claudeSettingsPath } from "./settings";

interface StylesConfig {
	default: string;
	agy: string[];
}

/** 口調を付けないことを表す id。 */
const NONE = "none";

/** id が none のときに Claude へ渡す outputStyle。 */
const CLAUDE_DEFAULT_STYLE = "default";

const GEMINI_HEADING = "# 応答の声色";
const GEMINI_NOTE =
	"以下は応答の声色だけを変更する。作業手順、ツールの使い方、安全要件、コーディング規約、事実性は必ず維持すること。";

// ---- 場所 ----

function stateFilePath(ctx: Context): string {
	return join(ctx.home, ".local", "state", "dotagents", "style");
}

/** 旧 agy-style の選択状態。新しい状態ファイルが無いときの移行元。 */
function legacyActivePath(ctx: Context): string {
	return join(ctx.home, ".gemini", "agy-output-style.active");
}

function geminiMdPath(ctx: Context): string {
	return join(ctx.home, ".gemini", "GEMINI.md");
}

function styleDir(ctx: Context): string {
	return join(ctx.root, "output-styles");
}

function styleFilePath(ctx: Context, id: string): string {
	return join(styleDir(ctx), `${id}.md`);
}

// ---- 読み込み ----

/** styles.json を読む。無ければ null。形が違えば FatalError。 */
function loadStylesConfig(ctx: Context): StylesConfig | null {
	const path = join(ctx.root, "styles.json");
	const raw = readJsonObject(path);
	if (raw === null) return null;
	const agy = raw.agy ?? [];
	if (
		typeof raw.default !== "string" ||
		!Array.isArray(agy) ||
		!agy.every((id) => typeof id === "string")
	) {
		throw new FatalError(
			`${path} は {"default": 文字列, "agy": 文字列の配列} の形である必要がある`,
		);
	}
	return { default: raw.default, agy };
}

function requireStylesConfig(ctx: Context): StylesConfig {
	const config = loadStylesConfig(ctx);
	if (config === null) {
		throw new FatalError(`${join(ctx.root, "styles.json")} が無い`);
	}
	return config;
}

/** ファイルの先頭行を返す。ファイルが無いか空なら null。 */
function readFirstLine(path: string): string | null {
	const line = readTextOrNull(path)?.split(/\r?\n/, 1)[0]?.trim();
	return line ? line : null;
}

/** 選択中の id。状態ファイル → 旧 agy-style の状態 → styles.json の default の順に決める。 */
function currentStyleId(ctx: Context, config: StylesConfig): string {
	return (
		readFirstLine(stateFilePath(ctx)) ??
		readFirstLine(legacyActivePath(ctx)) ??
		config.default
	);
}

/** output-styles/*.md の id を並べる。 */
function listStyleIds(ctx: Context): string[] {
	const dir = styleDir(ctx);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((name) => name.endsWith(".md"))
		.map((name) => name.slice(0, -".md".length))
		.sort();
}

/**
 * frontmatter と本文に分ける。
 * 既存 agy-style の awk と同じく、先頭行が `---` のときだけ次の `---` までを frontmatter とする。
 */
function splitFrontmatter(text: string): {
	frontmatter: string[];
	body: string[];
} {
	const lines = text.split(/\r?\n/);
	if (lines.at(-1) === "") lines.pop();
	if (lines[0] !== "---") return { frontmatter: [], body: lines };
	const end = lines.indexOf("---", 1);
	if (end === -1) return { frontmatter: lines.slice(1), body: [] };
	return { frontmatter: lines.slice(1, end), body: lines.slice(end + 1) };
}

/** frontmatter の name。無ければ id をそのまま使う。 */
function styleName(ctx: Context, id: string): string {
	const text = readFileSync(styleFilePath(ctx, id), "utf8");
	for (const line of splitFrontmatter(text).frontmatter) {
		const match = /^name:\s*(.*)$/.exec(line);
		if (!match?.[1]) continue;
		const value = match[1].trim().replace(/^(["'])(.*)\1$/, "$2");
		if (value) return value;
	}
	return id;
}

/** id に対応する Claude の outputStyle。 */
function claudeOutputStyle(ctx: Context, id: string): string {
	return id === NONE ? CLAUDE_DEFAULT_STYLE : styleName(ctx, id);
}

// ---- render ----

/** GEMINI.md の中身。既存 agy-style と同じ形にする。 */
function geminiMdText(styleText: string): string {
	const body = splitFrontmatter(styleText).body;
	const lines = [GEMINI_HEADING, "", GEMINI_NOTE, "", ...body];
	return lines.map((line) => `${line}\n`).join("");
}

/** 選択中の口調で GEMINI.md を作り直す。agy の対象外・none なら消す。 */
function renderGeminiMd(
	ctx: Context,
	config: StylesConfig,
	id: string,
	report: Reporter,
): void {
	const path = geminiMdPath(ctx);
	const source = styleFilePath(ctx, id);
	const forAgy = id !== NONE && config.agy.includes(id);
	if (forAgy && !existsSync(source)) {
		report.warn(`${source} が無いため GEMINI.md に口調を付けない`);
	}
	if (!forAgy || !existsSync(source)) {
		removeGeminiMd(path, report);
		return;
	}
	const text = geminiMdText(readFileSync(source, "utf8"));
	if (readTextOrNull(path) === text) return;
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
	report.change(`STYLE: ${path} を更新`);
}

function removeGeminiMd(path: string, report: Reporter): void {
	if (!existsSync(path)) return;
	rmSync(path);
	report.change(`STYLE: ${path} を削除`);
}

/** sync の手順 5。styles.json が無ければ警告して飛ばす。 */
export function syncStyle(ctx: Context, report: Reporter): void {
	const config = loadStylesConfig(ctx);
	if (config === null) {
		report.warn(
			`${join(ctx.root, "styles.json")} が無いため口調の生成を飛ばす`,
		);
		return;
	}
	renderGeminiMd(ctx, config, currentStyleId(ctx, config), report);
}

// ---- サブコマンド ----

const STYLE_USAGE = "使い方: dotagents style list | current | use <id|none>";

/** `dotagents style ...` を実行し、終了コードを返す。 */
export function runStyleCommand(ctx: Context, args: string[]): number {
	const [action, ...rest] = args;
	if (action === "list" && rest.length === 0) return styleList(ctx);
	if (action === "current" && rest.length === 0) return styleCurrent(ctx);
	if (action === "use" && rest.length === 1 && rest[0]) {
		return styleUse(ctx, rest[0]);
	}
	console.error(STYLE_USAGE);
	return 1;
}

function styleList(ctx: Context): number {
	const active = currentStyleId(ctx, requireStylesConfig(ctx));
	for (const id of listStyleIds(ctx)) {
		console.log(id === active ? `${id} (active)` : id);
	}
	return 0;
}

/** id を出す。settings の outputStyle と食い違えば警告するが止めない。 */
function styleCurrent(ctx: Context): number {
	const id = currentStyleId(ctx, requireStylesConfig(ctx));
	console.log(id);
	const expected = knownStyle(ctx, id) ? claudeOutputStyle(ctx, id) : null;
	const actual = readJsonObject(claudeSettingsPath(ctx))?.outputStyle;
	if (expected === null) {
		console.error(`WARN: 選択中の口調 ${id} が output-styles に無い`);
	} else if ((actual ?? CLAUDE_DEFAULT_STYLE) !== expected) {
		console.error(
			`WARN: ~/.claude/settings.json の outputStyle（${String(actual ?? "未設定")}）が選択中の口調（${expected}）と食い違っている`,
		);
	}
	return 0;
}

function knownStyle(ctx: Context, id: string): boolean {
	return id === NONE || listStyleIds(ctx).includes(id);
}

/** 選択状態を書き、render し、Claude の outputStyle を揃える。 */
function styleUse(ctx: Context, id: string): number {
	const config = requireStylesConfig(ctx);
	if (!knownStyle(ctx, id)) {
		console.error(`エラー: 未知の口調 id: ${id}`);
		return 1;
	}
	const statePath = stateFilePath(ctx);
	mkdirSync(dirname(statePath), { recursive: true });
	writeFileSync(statePath, `${id}\n`);
	console.log(`STYLE: ${statePath} を ${id} にした`);
	renderGeminiMd(ctx, config, id, new Reporter());
	setClaudeOutputStyle(ctx, claudeOutputStyle(ctx, id));
	return 0;
}

/** ~/.claude/settings.json の outputStyle だけを書き換える。 */
function setClaudeOutputStyle(ctx: Context, name: string): void {
	const path = claudeSettingsPath(ctx);
	const settings = readJsonObject(path) ?? {};
	if (settings.outputStyle === name) return;
	settings.outputStyle = name;
	mkdirSync(dirname(path), { recursive: true });
	writeJson(path, settings);
	console.log(`STYLE: ${path} の outputStyle を ${name} にした`);
}
