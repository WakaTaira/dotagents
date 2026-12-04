// 受け入れテスト用の共通ヘルパー。
// 偽の private / pub / HOME を一時ディレクトリに組み立て、CLI を子プロセスとして外側から起動する。
import {
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

/** 同期 CLI の入口。実装前は存在しないため、起動は失敗する。 */
export const MAIN_TS = resolve(import.meta.dir, "../../src/main.ts");

/** ファイルの中身。文字列はそのまま、それ以外は JSON として書く。 */
export type FileContent = string | Record<string, unknown> | unknown[];

/** 相対パス → 中身 の対応表。 */
export type FileTree = Record<string, FileContent>;

export interface Fixture {
	/** 一時ディレクトリの根。後片付けの対象。 */
	base: string;
	/** 偽の private（DOTAGENTS_ROOT）。`<P>`。 */
	privateRoot: string;
	/** 偽の pub。実 repo と同じく `<P>/pub`。`<U>`。 */
	pubRoot: string;
	/** 偽のホーム（HOME / USERPROFILE）。 */
	home: string;
}

export interface FixtureSpec {
	private?: FileTree;
	pub?: FileTree;
	home?: FileTree;
}

/** 指定したディレクトリ配下に、対応表どおりのファイルを書く。 */
export function writeTree(root: string, tree: FileTree): void {
	for (const [rel, content] of Object.entries(tree)) {
		const path = join(root, rel);
		mkdirSync(dirname(path), { recursive: true });
		const text =
			typeof content === "string"
				? content
				: `${JSON.stringify(content, null, 2)}\n`;
		writeFileSync(path, text);
	}
}

/** 一時ディレクトリに偽の private / pub / HOME を作る。 */
export function createFixture(spec: FixtureSpec = {}): Fixture {
	// 一時ディレクトリの名前に `.claude/repo` や `.config/dotagents` が入らないことを前提とする
	// （切れたリンクの削除条件の判定を汚さないため）。
	const base = realpathSync(
		mkdtempSync(join(tmpdir(), "dotagents-acceptance-")),
	);
	const privateRoot = join(base, "private");
	const pubRoot = join(privateRoot, "pub");
	const home = join(base, "home");
	for (const dir of [privateRoot, pubRoot, home]) {
		mkdirSync(dir, { recursive: true });
	}
	writeTree(privateRoot, spec.private ?? {});
	writeTree(pubRoot, spec.pub ?? {});
	writeTree(home, spec.home ?? {});
	return { base, privateRoot, pubRoot, home };
}

/** 一時ディレクトリを消す。 */
export function removeFixture(fx: Fixture): void {
	rmSync(fx.base, { recursive: true, force: true });
}

export interface RunOptions {
	os?: "linux" | "windows";
	host?: string;
	/** 追加の環境変数（偽名・偽の値のみ）。 */
	env?: Record<string, string>;
}

export interface RunResult {
	exitCode: number;
	stdout: string;
	stderr: string;
	/** stdout と stderr を連結したもの。行の出し先は仕様で決まっていないため、判定はこちらで行う。 */
	output: string;
}

/**
 * CLI を `bun <pub>/cli/src/main.ts <args>` として起動する。
 * 親プロセスの環境変数は PATH 以外を引き継がない（実機の秘密や設定を混入させないため）。
 */
export function runCli(
	fx: Fixture,
	args: string[],
	opts: RunOptions = {},
): RunResult {
	const env: Record<string, string> = {
		PATH: process.env.PATH ?? "",
		HOME: fx.home,
		USERPROFILE: fx.home,
		DOTAGENTS_ROOT: fx.privateRoot,
		DOTAGENTS_OS: opts.os ?? "linux",
		DOTAGENTS_HOST: opts.host ?? "testhost",
		...(opts.env ?? {}),
	};
	const proc = Bun.spawnSync({
		cmd: [process.execPath, MAIN_TS, ...args],
		cwd: fx.base,
		env,
		stdout: "pipe",
		stderr: "pipe",
	});
	const stdout = proc.stdout.toString();
	const stderr = proc.stderr.toString();
	return {
		exitCode: proc.exitCode ?? -1,
		stdout,
		stderr,
		output: `${stdout}\n${stderr}`,
	};
}

export interface SyncSummary {
	changes: number;
	warnings: number;
}

const SUMMARY_RE = /dotagents sync: 変更 (\d+) 件 \/ 警告 (\d+) 件/;

/** 出力から `dotagents sync: 変更 N 件 / 警告 M 件` を読む。無ければ null。 */
export function parseSummary(output: string): SyncSummary | null {
	const m = SUMMARY_RE.exec(output);
	if (!m) return null;
	return { changes: Number(m[1]), warnings: Number(m[2]) };
}

/** 集計行以外の出力行。 */
export function nonSummaryLines(output: string): string[] {
	return output
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0 && !SUMMARY_RE.test(line));
}

/** パスがシンボリックリンク（またはジャンクション）として存在するか。 */
export function isLink(path: string): boolean {
	try {
		return lstatSync(path).isSymbolicLink();
	} catch {
		return false;
	}
}

/** パスがリンクを含めて何も存在しないか。 */
export function isAbsent(path: string): boolean {
	try {
		lstatSync(path);
		return false;
	} catch {
		return true;
	}
}

/** リンクの最終的な実体パス。解決できなければ null。 */
export function resolvedTarget(path: string): string | null {
	try {
		return realpathSync(path);
	} catch {
		return null;
	}
}

/** JSON ファイルを読む。 */
export function readJson(path: string): Record<string, unknown> {
	return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

/** 最小の SKILL.md。 */
export function skill(name: string): string {
	return `---\nname: ${name}\ndescription: テスト用のスキル ${name}\n---\n\n${name} の本文\n`;
}

/** 最小の output style。 */
export function outputStyle(name: string, body: string): string {
	return `---\nname: ${name}\ndescription: テスト用の口調\nkeep-coding-instructions: true\n---\n\n${body}\n`;
}

const EMPTY_MCP = { mcpServers: {} };

/**
 * sync が一通り動くための最小の private。テストごとの差分は上書きで足す。
 * 口調の render が走るため、既定の口調ファイルと styles.json を置く。
 */
export function basePrivate(overrides: FileTree = {}): FileTree {
	return {
		"AGENTS.md": "# AGENTS（テスト用）\n",
		"styles.json": { default: "kuro-nee", agy: ["kuro-nee"] },
		"output-styles/kuro-nee.md": outputStyle("クロねえ", "クロねえの本文"),
		"mcp/common.json": EMPTY_MCP,
		"mcp/claude.json": EMPTY_MCP,
		"mcp/agy.json": EMPTY_MCP,
		"settings/claude/common.json": {},
		...overrides,
	};
}

/** sync が一通り動くための最小の pub。テストごとの差分は上書きで足す。 */
export function basePub(overrides: FileTree = {}): FileTree {
	return {
		"claude/keybindings.json": { bindings: [] },
		"rules/test-rule.md": "# テスト用ルール\n",
		...overrides,
	};
}

/** 偽 private を git repo にして全体をコミットする（リモートは持たない）。 */
export function gitInitAndCommit(dir: string): void {
	const env = {
		PATH: process.env.PATH ?? "",
		HOME: dir,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_AUTHOR_NAME: "test",
		GIT_AUTHOR_EMAIL: "test@example.invalid",
		GIT_COMMITTER_NAME: "test",
		GIT_COMMITTER_EMAIL: "test@example.invalid",
	};
	const git = (...args: string[]) => {
		const proc = Bun.spawnSync({
			cmd: ["git", "-c", "commit.gpgsign=false", ...args],
			cwd: dir,
			env,
		});
		if (proc.exitCode !== 0) {
			throw new Error(
				`git ${args.join(" ")} が失敗した: ${proc.stderr.toString()}`,
			);
		}
	};
	git("init", "-q", "-b", "main");
	git("add", "-A");
	git("commit", "-q", "-m", "fixture");
}
