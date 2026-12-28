// Claude・agy・Codex へのリンクを張り、管理下の不要なリンクを掃除する。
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

/** 配置先の名前と、その先。 */
interface LinkSource {
	name: string;
	target: string;
}

/** 配置先名の比較キー → 採用するリンク元。 */
type SourceMap = Map<string, LinkSource>;

/** 子要素ごとにリンクを張るディレクトリと、その中身の集め方。 */
interface ChildLinkDir {
	dir: string;
	collect: () => SourceMap;
}

type Harness = "claude" | "agy" | "codex";

const IS_WINDOWS = process.platform === "win32";

const EXCLUDED_MARKDOWN = "PROVENANCE.md";

/** リンクの同期を行う。 */
export function syncLinks(ctx: Context, report: Reporter): void {
	syncCodexLinks(ctx, report);
	const plan = planLinks(ctx);
	for (const spec of plan) ensureLink(spec, report);
	pruneUnlistedLinks(ctx, plan, report);
}

/** syncCodexLinks が自分で掃除まで行うディレクトリ。 */
function codexLinkDirs(ctx: Context) {
	return {
		skills: join(ctx.home, ".agents", "skills"),
		agents: join(ctx.home, ".codex", "agents"),
	};
}

/** 旧 dotcodex の配布元が残っていても、同名の管理リンクだけを移行する。 */
function syncCodexLinks(ctx: Context, report: Reporter): void {
	const legacy = join(ctx.home, ".codex", "repo");
	const dirs = codexLinkDirs(ctx);
	const roots = [
		join(legacy, ".agents", "skills"),
		join(legacy, "pub", ".agents", "skills"),
		...[ctx.root, ctx.pub].flatMap((repo) =>
			["common", "codex"].map((kind) => join(repo, "skills", kind)),
		),
	];
	syncManagedLinks(dirs.skills, roots, collectSkills(ctx, "codex"), report);
	const agents: SourceMap = new Map();
	const dir = join(ctx.root, "codex", "agents");
	for (const name of listChildren(dir, (s) => s.isFile())) {
		if (name.endsWith(".toml")) addSource(agents, name, join(dir, name));
	}
	syncManagedLinks(
		dirs.agents,
		[
			dir,
			join(legacy, ".codex", "agents"),
			join(legacy, "pub", ".codex", "agents"),
		],
		agents,
		report,
	);
}

function syncManagedLinks(
	dir: string,
	roots: string[],
	sources: SourceMap,
	report: Reporter,
): void {
	for (const name of existsSync(dir) ? readdirSync(dir) : []) {
		const dest = join(dir, name);
		if (!lstatOrNull(dest)?.isSymbolicLink()) continue;
		const key = IS_WINDOWS ? name.toLowerCase() : name;
		const target = comparablePath(linkTarget(dest));
		if (!roots.some((root) => comparablePath(join(root, name)) === target)) {
			if (sources.delete(key))
				report.warn(`${dest} は管理外のリンクのため触らない`);
			continue;
		}
		if (!sources.has(key)) {
			removeLink(dest);
			report.change(`PRUNE: ${dest}`);
		}
	}
	for (const { name, target } of sources.values()) {
		ensureLink({ dest: join(dir, name), target }, report);
	}
}

/** 張るべきリンクの一覧を作る。 */
function planLinks(ctx: Context): LinkSpec[] {
	const children = childLinkDirs(ctx).flatMap(({ dir, collect }) =>
		[...collect().values()].map(({ name, target }) => ({
			dest: join(dir, name),
			target,
		})),
	);
	return [...fixedLinks(ctx), ...children];
}

/** 1 本ずつ決まっているリンク。 */
function fixedLinks(ctx: Context): LinkSpec[] {
	const claude = join(ctx.home, ".claude");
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
		{
			dest: join(ctx.home, ".gemini", "AGENTS.md"),
			target: join(p, "AGENTS.md"),
		},
		{
			dest: join(ctx.home, ".codex", "hooks.json"),
			target: join(p, "settings", "codex", "hooks.json"),
		},
		...agyHooksLinks(ctx),
	];
}

/**
 * agy の設定フォルダの一覧。~/.gemini/config に加え、T3 Code が agy ごとに作る専用の設定フォルダ
 * （~/.t3/userdata/providers/antigravity/<ハッシュ>/config）も含める。T3 は skills だけをつなぎ、
 * hooks と rules は隔離するため、ここにも張らないと T3 の中の agy で hook とルールが効かない。
 */
export function agyConfigDirs(ctx: Context): string[] {
	const configs = [join(ctx.home, ".gemini", "config")];
	const t3Profiles = join(
		ctx.home,
		".t3",
		"userdata",
		"providers",
		"antigravity",
	);
	for (const name of listChildren(t3Profiles, (s) => s.isDirectory())) {
		configs.push(join(t3Profiles, name, "config"));
	}
	return configs;
}

/** agy の hooks.json のリンク。設定フォルダごとに張る。 */
function agyHooksLinks(ctx: Context): LinkSpec[] {
	const target = join(ctx.root, "settings", "agy", "hooks.json");
	return agyConfigDirs(ctx).map((dir) => ({
		dest: join(dir, "hooks.json"),
		target,
	}));
}

/**
 * 子要素ごとにリンクを張るディレクトリの一覧。
 */
function childLinkDirs(ctx: Context): ChildLinkDir[] {
	const claude = join(ctx.home, ".claude");
	const geminiConfig = join(ctx.home, ".gemini", "config");
	return [
		{
			dir: join(claude, "skills"),
			collect: () => collectSkills(ctx, "claude"),
		},
		{
			dir: join(claude, "agents"),
			collect: () =>
				collectMarkdown([join(ctx.pub, "agents"), join(ctx.root, "agents")]),
		},
		...agyConfigDirs(ctx).map((config) => ({
			dir: join(config, "rules"),
			collect: () => collectMarkdown([join(ctx.pub, "rules")]),
		})),
		{
			dir: join(geminiConfig, "skills"),
			collect: () => collectSkills(ctx, "agy"),
		},
	];
}

/** スキルを集める。pub → private の順に読み、同名は private が勝つ。 */
function collectSkills(ctx: Context, harness: Harness): SourceMap {
	const found: SourceMap = new Map();
	for (const repo of [ctx.pub, ctx.root]) {
		for (const kind of ["common", harness]) {
			const dir = join(repo, "skills", kind);
			for (const name of listChildren(dir, (s) => s.isDirectory())) {
				if (!existsSync(join(dir, name, "SKILL.md"))) continue;
				addSource(found, name, join(dir, name));
			}
		}
	}
	return found;
}

/** .md を集める（PROVENANCE.md を除く）。後のディレクトリが同名で勝つ。 */
function collectMarkdown(dirs: string[]): SourceMap {
	const found: SourceMap = new Map();
	for (const dir of dirs) {
		for (const name of listChildren(dir, (s) => s.isFile())) {
			if (!name.endsWith(".md") || name === EXCLUDED_MARKDOWN) continue;
			addSource(found, name, join(dir, name));
		}
	}
	return found;
}

/**
 * リンク元を登録する。後から来たものが同名の先を置き換える。
 * Windows のファイルシステムは大文字小文字を区別しないため、大文字小文字だけ違う名前も同名とする。
 */
function addSource(found: SourceMap, name: string, target: string): void {
	const key = IS_WINDOWS ? name.toLowerCase() : name;
	found.delete(key);
	found.set(key, { name, target });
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

/**
 * 配布元を向いているのに、張るべき一覧に無いリンクを消す。配布元を正とするため、配った記録は持たない。
 * 配布元の外を向くリンクと実体には触れない。
 */
function pruneUnlistedLinks(
	ctx: Context,
	plan: LinkSpec[],
	report: Reporter,
): void {
	const listed = new Set(plan.map(({ dest }) => comparablePath(dest)));
	const roots = managedLinkRoots(ctx);
	const skipped = new Set(
		[
			...roots,
			...Object.values(codexLinkDirs(ctx)),
			// 口調の同期（style.ts）が扱う
			join(ctx.home, ".codex", "AGENTS.md"),
		].map(comparablePath),
	);
	const visit = (dir: string, depth: number): void => {
		for (const path of childPaths(dir)) {
			if (skipped.has(comparablePath(path))) continue;
			const stats = lstatOrNull(path);
			if (stats?.isSymbolicLink()) {
				if (listed.has(comparablePath(path))) continue;
				if (!roots.some((root) => isUnder(linkTarget(path), root))) continue;
				removeLink(path);
				report.change(`PRUNE: ${path}`);
			} else if (depth > 1 && stats?.isDirectory()) {
				visit(path, depth - 1);
			}
		}
	};
	for (const { dir, depth } of linkSearchDirs(ctx)) visit(dir, depth);
}

/** リンクを探す場所と深さ。固定のリンクを新しい場所に足すときは、その場所がここに含まれることを確かめる。 */
function linkSearchDirs(ctx: Context): { dir: string; depth: number }[] {
	return [
		{ dir: join(ctx.home, ".claude"), depth: 2 },
		{ dir: join(ctx.home, ".codex"), depth: 2 },
		{ dir: join(ctx.home, ".agents"), depth: 2 },
		{ dir: join(ctx.home, ".gemini"), depth: 1 },
		...agyConfigDirs(ctx).map((dir) => ({ dir, depth: 2 })),
		{ dir: join(ctx.home, ".config"), depth: 2 },
		{ dir: join(ctx.home, ".local", "bin"), depth: 1 },
		...(ctx.os === "windows"
			? [{ dir: join(ctx.home, "AppData", "Roaming"), depth: 2 }]
			: []),
	];
}

/** 直下のパスのうち、ふつうのファイル以外を並べる。読めないディレクトリは空とする。 */
function childPaths(dir: string): string[] {
	try {
		return readdirSync(dir, { withFileTypes: true })
			.filter((entry) => !entry.isFile())
			.map((entry) => join(dir, entry.name));
	} catch {
		return [];
	}
}

/** 配布元とみなす根。現在の private と、旧配置の ~/.claude/repo。 */
function managedLinkRoots(ctx: Context): string[] {
	return [ctx.root, join(ctx.home, ".claude", "repo")];
}

/** path が root そのものか、root 配下か（パス要素単位で判定する）。 */
function isUnder(path: string, root: string): boolean {
	const p = comparablePath(path);
	const r = comparablePath(resolve(root));
	if (p === r) return true;
	return p.startsWith(r.endsWith("/") ? r : `${r}/`);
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

/** パスの比較用の表記。Windows に限り、区切りを `/` に揃え、大文字小文字を区別しない。 */
function comparablePath(path: string): string {
	return IS_WINDOWS ? path.replaceAll("\\", "/").toLowerCase() : path;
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
	return typeof code === "string" ? code : "UNKNOWN";
}
