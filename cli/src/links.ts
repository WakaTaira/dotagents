// ~/.claude と ~/.gemini へのリンクを張り、管理下の切れたリンクを掃除する。
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readlinkSync,
	rmdirSync,
	type Stats,
	statSync,
	symlinkSync,
	unlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Context } from "./context";
import type { Reporter } from "./report";

interface LinkSpec {
	/** リンクを置く場所。 */
	dest: string;
	/** リンクの先（絶対パス）。 */
	target: string;
}

type Harness = "claude" | "agy";

const IS_WINDOWS = process.platform === "win32";

/** 切れたリンクを消してよい先の目印。旧配置（.claude/repo）も含める。 */
const MANAGED_MARKERS = [".config/dotagents", ".claude/repo"];

const EXCLUDED_MARKDOWN = "PROVENANCE.md";

/** リンクの同期を行う。 */
export function syncLinks(ctx: Context, report: Reporter): void {
	for (const spec of planLinks(ctx)) ensureLink(spec, report);
	for (const dir of pruneTargets(ctx)) pruneDanglingLinks(dir, report);
}

/** 張るべきリンクの一覧を作る。 */
function planLinks(ctx: Context): LinkSpec[] {
	const claude = join(ctx.home, ".claude");
	const gemini = join(ctx.home, ".gemini");
	const p = ctx.root;
	const u = ctx.pub;
	return [
		{ dest: join(claude, "CLAUDE.md"), target: join(p, "AGENTS.md") },
		{
			dest: join(claude, "keybindings.json"),
			target: join(u, "claude", "keybindings.json"),
		},
		{ dest: join(claude, "output-styles"), target: join(p, "output-styles") },
		{ dest: join(claude, "rules"), target: join(u, "rules") },
		{
			dest: join(claude, "statusline"),
			target: join(u, "claude", "statusline"),
		},
		...entriesUnder(join(claude, "skills"), collectSkills(ctx, "claude")),
		...entriesUnder(
			join(claude, "agents"),
			collectMarkdown([join(u, "agents"), join(p, "agents")]),
		),
		{ dest: join(gemini, "AGENTS.md"), target: join(p, "AGENTS.md") },
		...entriesUnder(
			join(gemini, "config", "rules"),
			collectMarkdown([join(u, "rules")]),
		),
		...entriesUnder(
			join(gemini, "config", "skills"),
			collectSkills(ctx, "agy"),
		),
	];
}

/** 名前 → 先 の対応表を、指定ディレクトリ直下のリンク一覧に変える。 */
function entriesUnder(dir: string, sources: Map<string, string>): LinkSpec[] {
	return [...sources].map(([name, target]) => ({
		dest: join(dir, name),
		target,
	}));
}

/** スキルを集める。pub → private の順に読み、同名は private が勝つ。 */
function collectSkills(ctx: Context, harness: Harness): Map<string, string> {
	const found = new Map<string, string>();
	for (const repo of [ctx.pub, ctx.root]) {
		for (const kind of ["common", harness]) {
			const dir = join(repo, "skills", kind);
			for (const name of listChildren(dir, (s) => s.isDirectory())) {
				found.set(name, join(dir, name));
			}
		}
	}
	return found;
}

/** .md を集める（PROVENANCE.md を除く）。後のディレクトリが同名で勝つ。 */
function collectMarkdown(dirs: string[]): Map<string, string> {
	const found = new Map<string, string>();
	for (const dir of dirs) {
		const files = listChildren(dir, (s) => s.isFile());
		for (const name of files) {
			if (!name.endsWith(".md") || name === EXCLUDED_MARKDOWN) continue;
			found.set(name, join(dir, name));
		}
	}
	return found;
}

/** ディレクトリ直下で条件に合う名前を並べる。ディレクトリが無ければ空。 */
function listChildren(dir: string, accept: (s: Stats) => boolean): string[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.sort()
		.filter((name) => {
			const stats = statOrNull(join(dir, name));
			return stats !== null && accept(stats);
		});
}

/** 1 本のリンクを正しい先に揃える。 */
function ensureLink({ dest, target }: LinkSpec, report: Reporter): void {
	const targetStats = statOrNull(target);
	if (targetStats === null) {
		report.warn(`${target} が無いため ${dest} のリンクを張らない`);
		return;
	}
	const current = lstatOrNull(dest);
	if (current?.isSymbolicLink()) {
		if (pointsTo(dest, target)) return;
		removeLink(dest);
	} else if (current !== null) {
		report.warn(`${dest} はリンクでない実体のため触らない`);
		return;
	}
	createLink(dest, target, targetStats.isDirectory(), report);
}

/**
 * 絶対パスのリンクを作る。
 * Windows でシンボリックリンクを作れない場合は、ディレクトリに限りジャンクションへ切り替える。
 */
function createLink(
	dest: string,
	target: string,
	isDirectory: boolean,
	report: Reporter,
): void {
	mkdirSync(dirname(dest), { recursive: true });
	try {
		symlinkSync(target, dest, isDirectory ? "dir" : "file");
		report.change(`LINK: ${dest} -> ${target}`);
		return;
	} catch (error) {
		if (!(IS_WINDOWS && isDirectory)) {
			report.warn(`${dest} のリンクを張れない: ${errorCode(error)}`);
			return;
		}
	}
	try {
		symlinkSync(target, dest, "junction");
		report.change(`JUNCTION: ${dest} -> ${target}`);
	} catch (error) {
		report.warn(`${dest} のジャンクションも張れない: ${errorCode(error)}`);
	}
}

/** 管理下の先を指す切れたリンクを消す。それ以外のリンクと実体には触れない。 */
function pruneDanglingLinks(dir: string, report: Reporter): void {
	if (!existsSync(dir)) return;
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (!lstatOrNull(path)?.isSymbolicLink()) continue;
		if (existsSync(path)) continue;
		if (!isManagedTarget(linkTarget(path))) continue;
		removeLink(path);
		report.change(`PRUNE: ${path}`);
	}
}

/** 切れたリンクの掃除対象のディレクトリ。 */
function pruneTargets(ctx: Context): string[] {
	const claude = join(ctx.home, ".claude");
	const geminiConfig = join(ctx.home, ".gemini", "config");
	return [
		join(claude, "skills"),
		join(claude, "agents"),
		join(geminiConfig, "skills"),
		join(geminiConfig, "rules"),
	];
}

/** 先のパスに管理下の目印を含むか。 */
function isManagedTarget(target: string): boolean {
	const normalized = comparablePath(target.replaceAll("\\", "/"));
	return MANAGED_MARKERS.some((marker) => normalized.includes(marker));
}

/** リンクが指定の先を指しているか。 */
function pointsTo(dest: string, target: string): boolean {
	return comparablePath(linkTarget(dest)) === comparablePath(resolve(target));
}

/**
 * リンクの先を絶対パスで返す。
 * 旧 sync-links.sh の相対リンクも、リンクの置き場所を基準に解決する。
 * Windows のジャンクションが返す `\\?\` 接頭辞は除く。
 */
function linkTarget(path: string): string {
	const raw = readlinkSync(path).replace(/^\\\\\?\\/, "");
	return resolve(dirname(path), raw);
}

/** パスの比較用の表記。Windows は大文字小文字を区別しない。 */
function comparablePath(path: string): string {
	return IS_WINDOWS ? path.toLowerCase() : path;
}

/**
 * リンクだけを消す（先の実体には触れない）。
 * Windows のディレクトリリンク・ジャンクションは unlink で消せない場合があるため rmdir に切り替える。
 */
function removeLink(path: string): void {
	try {
		unlinkSync(path);
	} catch (error) {
		if (!IS_WINDOWS) throw error;
		rmdirSync(path);
	}
}

function statOrNull(path: string): Stats | null {
	try {
		return statSync(path);
	} catch {
		return null;
	}
}

function lstatOrNull(path: string): Stats | null {
	try {
		return lstatSync(path);
	} catch {
		return null;
	}
}

function errorCode(error: unknown): string {
	const code = (error as { code?: unknown })?.code;
	return typeof code === "string" ? code : String(error);
}
