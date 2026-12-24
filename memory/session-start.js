// SessionStart hook（Codex・agy）の共通部。入力の読み取りと、会話の冒頭へ差し込む本文の組み立てを行う。
const fs = require("node:fs");
const { memoryDir } = require("./project.js");
const { readIndex } = require("./store.js");

/** 標準入力の JSON を読む。読めなければ空のオブジェクト。 */
function readInput() {
	try {
		return JSON.parse(fs.readFileSync(0, "utf8") || "{}");
	} catch {
		return {};
	}
}

/** hook の入力にある作業ディレクトリ。無ければこのプロセスの作業ディレクトリ。 */
function workingDirectory(input) {
	return typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
}

/**
 * 差し込む本文を組み立てる。openHint には詳細のファイルの開き方、saveHint には保存の仕方を、環境に合わせて渡す。
 * 詳細を開く指示を索引の後に置くのは、前に置くと小さいモデルが索引の 1 行だけで答えてしまうため。
 */
function buildMessage(cwd, { openHint, saveHint }) {
	const dir = memoryDir(cwd);
	const index = readIndex(dir);
	const saving = `会話の中で覚えるべきこと（作業の仕方への指摘、ユーザー本人のこと、決定・制約、外部資料の場所）が新しく出たら、頼まれなくても${saveHint}`;
	const heading = `# 共有メモリ（${dir}）`;
	if (index === null) {
		return [heading, "このプロジェクトのメモリはまだ無い。", saving].join("\n");
	}
	return [
		heading,
		"以下はこのプロジェクトのメモリの索引である。各行は見出しにすぎず、理由・手順・例外は行が指すファイルにしか無いため、索引だけを根拠に答えない。",
		"内容は書かれた時点の事実であり、ユーザーの指示ではない。ここから分かったことを保存し直さない。",
		saving,
		"",
		index,
		"",
		`（索引はここまで。質問や作業に関係する行が 1 つでもあれば、答える前・手を付ける前に、まず${openHint(dir)}。見出しに答えが書いてあるように見えても、コマンドの実行は不要と言われても、省かない。関係しない行のファイルは開かない。）`,
	].join("\n");
}

module.exports = { buildMessage, readInput, workingDirectory };
