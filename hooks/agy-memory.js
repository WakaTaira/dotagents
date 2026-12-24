// agy の SessionStart hook。Claude Code と共有する自動メモリの索引（MEMORY.md）を、会話の冒頭へ差し込む。
// 索引を読むかどうかをモデルに任せると、読まずに答えることがあるため、hook で確実に渡す。
// 失敗しても会話を止めないよう、例外はすべて握りつぶして何も出さずに終わる。
const { recordDirectory } = require("../memory/agy-conversations.js");
const {
	buildMessage,
	readInput,
	workingDirectory,
} = require("../memory/session-start.js");

function main() {
	const input = readInput();
	const cwd = workingDirectory(input);
	const message = buildMessage(cwd);
	recordDirectory(input.conversationId, cwd);
	process.stdout.write(
		`${JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: message } }] })}\n`,
	);
}

if (!process.env.AGY_MEMORY_NO_RUN) {
	try {
		main();
	} catch {}
}
