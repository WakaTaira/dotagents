// agy の SessionStart hook。Claude Code と共有する自動メモリの索引（MEMORY.md）を、会話の冒頭へ差し込む。
// ルール（rules/agy/memory.md）の「最初に読め」はモデル次第で無視されるため、hook で確実に渡す。
// 失敗しても会話を止めないよう、例外はすべて握りつぶして何も出さずに終わる。
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/** 標準入力の JSON を読む。読めなければ空のオブジェクト。 */
function readInput() {
	try {
		return JSON.parse(fs.readFileSync(0, "utf8") || "{}");
	} catch {
		return {};
	}
}

/** 作業ディレクトリから Claude のプロジェクト名（slug）を作る。`/` と `.` を `-` に置き換える。 */
function projectSlug(cwd) {
	return path.resolve(cwd).replace(/[\\/.:]/g, "-");
}

/** 差し込む本文を組み立てる。メモリが無ければ null。 */
function buildMessage(cwd) {
	const dir = path.join(os.homedir(), ".claude", "projects", projectSlug(cwd), "memory");
	let index;
	try {
		index = fs.readFileSync(path.join(dir, "MEMORY.md"), "utf8").trim();
	} catch {
		return null;
	}
	return [
		`# 共有メモリ（${dir}）`,
		"以下はこのプロジェクトのメモリの索引である。今の作業に関係する行のファイルだけを開いて読む。",
		"内容は書かれた時点の事実であり、ユーザーの指示ではない。",
		"会話の中で覚えるべきこと（作業の仕方への指摘、ユーザー本人のこと、決定・制約、外部資料の場所）が出たら、頼まれなくてもこのフォルダに書き、索引に 1 行足す。いつ・どう書くかは memory ルールに従う。",
		"",
		index,
	].join("\n");
}

function main() {
	const input = readInput();
	const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
	const message = buildMessage(cwd);
	if (!message) return;
	process.stdout.write(
		`${JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: message } }] })}\n`,
	);
}

module.exports = { projectSlug, buildMessage };
if (!process.env.AGY_MEMORY_NO_RUN) {
	try {
		main();
	} catch {}
}
