// 作業ディレクトリから、Claude Code が自動メモリを置くフォルダを求める。
// 規則は Claude Code 2.1.358 を実際に動かして確かめたものに合わせている。
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/** Claude Code がフォルダ名を切り詰める長さ。 */
const MAX_SLUG_LENGTH = 200;

/** シンボリックリンクを実体のパスに解決する。解決できなければ絶対パスにするだけに留める。 */
function realPath(target) {
	try {
		return fs.realpathSync(target);
	} catch {
		return path.resolve(target);
	}
}

/** 先頭と末尾の空白を除いた中身。読めなければ null。 */
function readTrimmed(file) {
	try {
		return fs.readFileSync(file, "utf8").trim();
	} catch {
		return null;
	}
}

/**
 * git リポジトリの直下か。`.git` があるだけでは決めない。Codex はサンドボックスでコマンドを動かす間、
 * 書き込み可のフォルダ（/tmp など）に空の `.git` を一時的に置くため。
 */
function isRepository(dir) {
	const marker = path.join(dir, ".git");
	return (
		fs.existsSync(path.join(marker, "HEAD")) ||
		readTrimmed(marker)?.startsWith("gitdir:") === true
	);
}

/** start から上へたどり、最初に見つかった git リポジトリの直下を返す。無ければ null。 */
function findRepository(start) {
	for (let dir = start; ; dir = path.dirname(dir)) {
		if (isRepository(dir)) return dir;
		if (path.dirname(dir) === dir) return null;
	}
}

/**
 * linked worktree が共有する git ディレクトリを返す。worktree でなければ null（submodule もここに入る）。
 * `.git` ファイルの中身はリポジトリの作者が自由に書けるため、git が作る相互の参照になっていることを確かめ、
 * 無関係なプロジェクトのメモリへ誘導されないようにする。
 */
function sharedGitDir(repository) {
	const pointer = readTrimmed(path.join(repository, ".git"));
	if (!pointer?.startsWith("gitdir:")) return null;
	const gitDir = path.resolve(
		repository,
		pointer.slice("gitdir:".length).trim(),
	);
	const common = readTrimmed(path.join(gitDir, "commondir"));
	const backlink = readTrimmed(path.join(gitDir, "gitdir"));
	if (common === null || backlink === null) return null;
	const shared = path.resolve(gitDir, common);
	const mutual =
		path.dirname(gitDir) === path.join(shared, "worktrees") &&
		realPath(path.resolve(gitDir, backlink)) === path.join(repository, ".git");
	return mutual ? shared : null;
}

/**
 * メモリを分ける単位になる場所を返す。
 * git リポジトリの中では、サブフォルダでも linked worktree でも本体の直下になる。
 */
function projectRoot(cwd) {
	const start = realPath(cwd);
	const repository = findRepository(start);
	if (repository === null) return start;
	const shared = sharedGitDir(repository);
	if (shared === null) return repository;
	return path.basename(shared) === ".git" ? path.dirname(shared) : shared;
}

/** Claude Code が長いパスの末尾に付けるハッシュ。 */
function pathHash(target) {
	let hash = 0;
	for (let i = 0; i < target.length; i++) {
		hash = ((hash << 5) - hash + target.charCodeAt(i)) | 0;
	}
	return Math.abs(hash).toString(36);
}

/** パスを Claude Code のプロジェクトのフォルダ名に変える。英数字以外はすべて `-` になる。 */
function slugOf(target) {
	const slug = target.replace(/[^a-zA-Z0-9]/g, "-");
	if (slug.length <= MAX_SLUG_LENGTH) return slug;
	return `${slug.slice(0, MAX_SLUG_LENGTH)}-${pathHash(target)}`;
}

/** 作業ディレクトリに対応する自動メモリのフォルダ。存在するとは限らない。 */
function memoryDir(cwd) {
	const slug = slugOf(projectRoot(cwd));
	return path.join(os.homedir(), ".claude", "projects", slug, "memory");
}

module.exports = { memoryDir, projectRoot, slugOf };
