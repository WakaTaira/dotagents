// agy の SessionStart hook。Claude Code と共有する自動メモリの索引（MEMORY.md）を、会話の冒頭へ差し込む。
// ルール（rules/agy/memory.md）の「最初に読め」はモデル次第で無視されるため、hook で確実に渡す。
// 失敗しても会話を止めないよう、例外はすべて握りつぶして何も出さずに終わる。
const {
	buildMessage,
	readInput,
	workingDirectory,
} = require("../memory/session-start.js");

const HINTS = {
	openHint: () => "上のフォルダにあるそのファイルを開いて読む",
	saveHint:
		"このフォルダに書き、索引に 1 行足す。いつ・どう書くかは memory ルールに従う。",
};

function main() {
	const message = buildMessage(workingDirectory(readInput()), HINTS);
	process.stdout.write(
		`${JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: message } }] })}\n`,
	);
}

if (!process.env.AGY_MEMORY_NO_RUN) {
	try {
		main();
	} catch {}
}
