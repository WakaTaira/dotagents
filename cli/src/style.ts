// 口調（output style）の選択状態と、agy・Codex・Grok 向けの生成物を扱う。
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmSync,
	type Stats,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Context } from "./context";
import { readJsonObject, readTextOrNull, writeJson } from "./fsutil";
import { agyConfigDirs } from "./links";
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

const STYLE_RULE_FILENAME = "output-style.md";
const STYLE_HEADING = "# 応答の声色";
const STYLE_NOTE =
	"以下は応答の声色だけを変更する。作業手順、ツールの使い方、安全要件、コーディング規約、事実性は必ず維持すること。ただし、ユーザーとの会話ではない作業（サブエージェントや relay の手紙処理）ではこの声色を使わず平叙文で書くこと。";

// ---- 場所 ----

function stateFilePath(ctx: Context): string {
	return join(ctx.home, ".local", "state", "dotagents", "style");
}

/** 旧 agy-style の選択状態。新しい状態ファイルが無いときの移行元。 */
function legacyActivePath(ctx: Context): string {
	return join(ctx.home, ".gemini", "agy-output-style.active");
}

/** 旧配置の ~/.gemini/GEMINI.md。移行時に自動生成物だけ掃除する。 */
function legacyGeminiMdPath(ctx: Context): string {
	return join(ctx.home, ".gemini", "GEMINI.md");
}

/** agy の口調ルールの配置先一覧（~/.gemini/config と T3 の各プロファイル）。 */
function agyStyleRulePaths(ctx: Context): string[] {
	return agyConfigDirs(ctx).map((dir) =>
		join(dir, "rules", STYLE_RULE_FILENAME),
	);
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
		const value = yamlScalar(match[1]);
		if (value) return value;
	}
	return id;
}

/**
 * frontmatter の 1 行の値を文字列として読む。
 * 前後の引用符（' か "）は外す。引用符で囲まれていない値は ` #` 以降を YAML のコメントとして除く。
 */
function yamlScalar(raw: string): string {
	const value = raw.trim();
	const quoted = /^(["'])(.*)\1$/.exec(value);
	if (quoted) return quoted[2] ?? "";
	return value.replace(/\s#.*$/, "").trim();
}

/** id に対応する Claude の outputStyle。 */
function claudeOutputStyle(ctx: Context, id: string): string {
	return id === NONE ? CLAUDE_DEFAULT_STYLE : styleName(ctx, id);
}

// ---- agy 向け口調ルールの生成 ----

/** rules/output-style.md の中身。agy のルール仕様に合わせて trigger: always_on を付ける。 */
function agyStyleRuleText(styleText: string): string {
	const body = splitFrontmatter(styleText).body;
	const lines = [
		"---",
		"trigger: always_on",
		"---",
		"",
		STYLE_HEADING,
		"",
		STYLE_NOTE,
		"",
		...body,
	];
	return lines.map((line) => `${line}\n`).join("");
}

/** 選択中の口調で agy の口調ルールを作り直す。agy の対象外・none なら消す。旧 GEMINI.md も掃除する。 */
function renderAgyStyle(
	ctx: Context,
	config: StylesConfig,
	id: string,
	report: Reporter,
): void {
	cleanupLegacyGeminiMd(ctx, report);
	const targets = agyStyleRulePaths(ctx);
	const source = styleFilePath(ctx, id);
	const forAgy = id !== NONE && config.agy.includes(id);
	if (forAgy && !existsSync(source)) {
		report.warn(`${source} が無いため agy に口調を付けない`);
	}
	if (!forAgy || !existsSync(source)) {
		for (const path of targets) removeStyleFile(path, report);
		return;
	}
	const text = agyStyleRuleText(readFileSync(source, "utf8"));
	for (const path of targets) writeStyleFile(path, text, report);
}

/**
 * 旧配置の ~/.gemini/GEMINI.md が dotagents の生成物であれば消す。
 * 別用途の手書きファイルを誤って消さないよう、見出しで判定する。
 */
function cleanupLegacyGeminiMd(ctx: Context, report: Reporter): void {
	const legacy = legacyGeminiMdPath(ctx);
	const stats = lstatOrNull(legacy);
	if (!stats?.isFile()) return;
	const head = readTextOrNull(legacy)?.split(/\r?\n/, 1)[0]?.trim();
	if (head !== STYLE_HEADING) return;
	removeStyleFile(legacy, report);
}

/**
 * 口調ルールを、同じディレクトリの一時ファイルに書いてから rename で置き換える。
 * 既存がリンクの場合はリンク自体を置き換え、リンク先は上書きしない。
 */
function writeStyleFile(path: string, text: string, report: Reporter): void {
	const current = lstatOrNull(path);
	if (current?.isFile() && readFileSync(path, "utf8") === text) return;
	mkdirSync(dirname(path), { recursive: true });
	const temp = `${path}.${process.pid}.tmp`;
	try {
		writeFileSync(temp, text);
		renameSync(temp, path);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
	report.change(`STYLE: ${path} を更新`);
}

/** 口調ルールを消す。リンクならリンク自体を消す（切れたリンクも対象）。 */
function removeStyleFile(path: string, report: Reporter): void {
	if (lstatOrNull(path) === null) return;
	unlinkSync(path);
	report.change(`STYLE: ${path} を削除`);
}

function lstatOrNull(path: string): Stats | null {
	try {
		return lstatSync(path);
	} catch {
		return null;
	}
}

const CODEX_HEADER = "<!-- Generated by dotagents sync -->\n";

function codexInstructions(ctx: Context, id: string): string | null {
	const base = readTextOrNull(join(ctx.root, "AGENTS.md"));
	if (base === null) return null;
	const common = `${CODEX_HEADER}${base.trimEnd()}\n`;
	if (id === NONE || !knownStyle(ctx, id)) return common;
	return `${common}\n${styleSection(ctx, id)}`;
}

/** 見出しと注意書きを付けた口調の本文。 */
function styleSection(ctx: Context, id: string): string {
	const style = readFileSync(styleFilePath(ctx, id), "utf8");
	const body = splitFrontmatter(style).body.join("\n").trim();
	return [STYLE_HEADING, "", STYLE_NOTE, "", body, ""].join("\n");
}

/** 既存の dotcodex リンクと dotagents の生成物だけを置換する。 */
function renderCodexStyle(ctx: Context, id: string, report: Reporter): void {
	const path = join(ctx.home, ".codex", "AGENTS.md");
	const text = codexInstructions(ctx, id);
	if (text === null) {
		report.warn(`共通指示が無いため ${path} の生成を飛ばす`);
		return;
	}
	const current = lstatSync(path, { throwIfNoEntry: false });
	if (current) {
		const managed = current.isSymbolicLink()
			? resolve(dirname(path), readlinkSync(path)) ===
				join(dirname(path), "repo", "AGENTS.md")
			: current.isFile() && readFileSync(path, "utf8").startsWith(CODEX_HEADER);
		if (!managed) {
			report.warn(`管理外の ${path} は上書きしない`);
			return;
		}
	}
	writeStyleFile(path, text, report);
}

/**
 * 選択中の口調で Grok の口調ルールを作り直す。none なら消す。Grok を導入していないホストでは何もしない。
 * 共通指示・rules・スキルは Grok が ~/.claude と ~/.agents から直接読むため、二重に読ませないようここでは配らない。
 */
function renderGrokStyle(ctx: Context, id: string, report: Reporter): void {
	const grokHome = join(ctx.home, ".grok");
	if (!existsSync(grokHome)) return;
	const path = join(grokHome, "rules", STYLE_RULE_FILENAME);
	if (id === NONE || !knownStyle(ctx, id)) {
		removeStyleFile(path, report);
		return;
	}
	writeStyleFile(path, styleSection(ctx, id), report);
}

/** sync の手順 5。styles.json が無ければ警告して飛ばす。 */
export function syncStyle(ctx: Context, report: Reporter): void {
	const config = loadStylesConfig(ctx);
	if (config === null) {
		report.warn(
			`${join(ctx.root, "styles.json")} が無いため口調の生成を飛ばす`,
		);
		renderCodexStyle(ctx, NONE, report);
		renderGrokStyle(ctx, NONE, report);
		return;
	}
	const id = currentStyleId(ctx, config);
	renderAgyStyle(ctx, config, id, report);
	renderCodexStyle(ctx, id, report);
	renderGrokStyle(ctx, id, report);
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

/** 選択中の id を出し、Claude・Codex の設定との不一致を警告する。 */
function styleCurrent(ctx: Context): number {
	const id = currentStyleId(ctx, requireStylesConfig(ctx));
	console.log(id);
	const path = join(ctx.home, ".codex", "AGENTS.md");
	if (
		!lstatSync(path, { throwIfNoEntry: false })?.isFile() ||
		readTextOrNull(path) !== codexInstructions(ctx, id)
	) {
		console.error(`WARN: ${path} が共通指示と選択中の口調に一致しない`);
	}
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
	const report = new Reporter();
	renderAgyStyle(ctx, config, id, report);
	renderCodexStyle(ctx, id, report);
	renderGrokStyle(ctx, id, report);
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
