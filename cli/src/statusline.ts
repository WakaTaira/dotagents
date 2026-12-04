// statusline（Rust）を、ソースが変わったときかバイナリが無いときだけ再ビルドする。
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Context, TargetOs } from "./context";
import { readTextOrNull } from "./fsutil";
import type { Reporter } from "./report";

const HASH_STAMP = ".dotagents-sync-hash";

/** ビルドの要否の判定に使う、src 以外のファイル。 */
const MANIFEST_FILES = ["Cargo.toml", "Cargo.lock"];

/** statusline の差分ビルドを行う。crate が無ければ何もしない。 */
export function buildStatusline(ctx: Context, report: Reporter): void {
	const dir = join(ctx.pub, "claude", "statusline");
	if (!isDirectory(dir)) return;
	const hash = sourceHash(dir);
	const stamp = join(dir, "target", HASH_STAMP);
	const binary = join(dir, "target", "release", binaryName(ctx.os));
	if (existsSync(binary) && readTextOrNull(stamp)?.trim() === hash) return;
	if (runCargoBuild(dir, report)) {
		mkdirSync(join(dir, "target"), { recursive: true });
		writeFileSync(stamp, `${hash}\n`);
		report.change(`BUILD: ${dir} を再ビルド`);
	}
}

/** 対象 OS で cargo が出すバイナリ名。 */
function binaryName(os: TargetOs): string {
	return os === "windows" ? "statusline.exe" : "statusline";
}

/**
 * src 配下と Cargo.toml・Cargo.lock の SHA-256 をまとめたハッシュ。
 * 各ファイルを `sha256sum` と同じ `<hex>  <相対パス>` の行にし、パス順に連結したものをさらにハッシュする。
 */
function sourceHash(dir: string): string {
	const files = [
		...listFiles(dir, "src"),
		...MANIFEST_FILES.filter((name) => existsSync(join(dir, name))),
	].sort();
	const lines = files
		.map((rel) => `${sha256(readFileSync(join(dir, rel)))}  ${rel}\n`)
		.join("");
	return sha256(lines);
}

/** root からの相対パス（区切りは `/`）で、rel 配下のファイルを再帰的に並べる。 */
function listFiles(root: string, rel: string): string[] {
	const abs = join(root, rel);
	if (!isDirectory(abs)) return [];
	return readdirSync(abs).flatMap((name) => {
		const childRel = `${rel}/${name}`;
		const child = join(root, childRel);
		return isDirectory(child) ? listFiles(root, childRel) : [childRel];
	});
}

/**
 * cargo build --release を実行する。cargo が無い・失敗したら警告して false。
 * cargo の出力は端末に流さず捨て、警告には操作名と終了コードだけを載せる。
 */
function runCargoBuild(dir: string, report: Reporter): boolean {
	const cargo = Bun.which("cargo");
	if (cargo === null) {
		report.warn("cargo が無いため statusline をビルドしない");
		return false;
	}
	const proc = Bun.spawnSync({
		cmd: [cargo, "build", "--release"],
		cwd: dir,
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	if (proc.exitCode !== 0) {
		report.warn(`cargo build --release が失敗した (exit ${proc.exitCode})`);
		return false;
	}
	return true;
}

function sha256(data: string | Buffer): string {
	return createHash("sha256").update(data).digest("hex");
}

function isDirectory(path: string): boolean {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}
