// Codex の SessionStart hook。Claude Code と共有する自動メモリの索引（MEMORY.md）を、会話の冒頭へ差し込む。
// 登録は settings/codex/hooks.json。
const fs = require("node:fs");
const {
	buildMessage,
	readInput,
	workingDirectory,
} = require("../memory/session-start.js");
const { versionOf } = require("../memory/store.js");

/** 同じ内容を差し込み済みか。会話を再開するたびに同じ索引を重ねないために確かめる。 */
function alreadyInjected(input, version) {
	if (input.source !== "resume") return false;
	try {
		return fs.readFileSync(input.transcript_path, "utf8").includes(version);
	} catch {
		return false;
	}
}

function main() {
	const input = readInput();
	const message = buildMessage(workingDirectory(input));
	const version = versionOf(message);
	if (alreadyInjected(input, version)) return;
	const hookSpecificOutput = {
		hookEventName: "SessionStart",
		additionalContext: `${message}\n\n（索引の版: ${version}）`,
	};
	process.stdout.write(`${JSON.stringify({ hookSpecificOutput })}\n`);
}

module.exports = { main };
