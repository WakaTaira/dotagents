// 環境変数から実行時の場所と対象 OS・ホストを決める。
import { existsSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { FatalError } from "./report";

export type TargetOs = "linux" | "windows";

export interface Context {
	/** ホーム。 */
	home: string;
	/** private の場所（`<P>`）。 */
	root: string;
	/** pub の場所（`<U>`）。 */
	pub: string;
	/** settings の os 層の選択に使う OS。 */
	os: TargetOs;
	/** settings の host 層のファイル名。 */
	host: string;
}

/** ホームを HOME → USERPROFILE の順で決める。 */
function resolveHome(): string {
	return process.env.HOME || process.env.USERPROFILE || homedir();
}

/** DOTAGENTS_OS を読む。未指定なら実行中のプラットフォームから決める。 */
function resolveOs(): TargetOs {
	const value = process.env.DOTAGENTS_OS;
	if (!value) return process.platform === "win32" ? "windows" : "linux";
	if (value === "linux" || value === "windows") return value;
	throw new FatalError(
		`DOTAGENTS_OS は linux か windows のどちらかである: ${value}`,
	);
}

/** 実行時の文脈を組み立てる。private が無ければ続けられない。 */
export function loadContext(): Context {
	const home = resolveHome();
	const root = process.env.DOTAGENTS_ROOT || join(home, ".config", "dotagents");
	if (!existsSync(root)) {
		throw new FatalError(`${root} が無い（DOTAGENTS_ROOT を確認すること）`);
	}
	return {
		home,
		root,
		pub: join(root, "pub"),
		os: resolveOs(),
		host: process.env.DOTAGENTS_HOST || hostname().toLowerCase(),
	};
}
