// Claude Code の UserPromptExpansion hook。/handoff を AI に届く前に横取りし、引き継ぎをコードだけで行う。
// 成功すると元の画面ごと閉じるため、返事が表示されるのは確認が要るときと失敗したときに限られる。
const { spawnSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const MAIN = join(__dirname, "..", "handoff", "src", "main.ts");
const NEEDS_CONFIRM = 3;

/** 「codex --force 続きをやって」を、引き継ぎコマンドの引数に分ける。 */
function toArgs(text, sessionId) {
	const [, target, force, request] = text
		.trim()
		.match(/^(\S*)(\s+--force(?=\s|$))?\s*([\s\S]*)$/);
	return [
		"--hook",
		sessionId,
		...(force ? ["--force"] : []),
		"--",
		target,
		...(request ? [request] : []),
	];
}

function main() {
	const input = JSON.parse(readFileSync(0, "utf8"));
	const args = (input.command_args ?? "").trim();
	const r = spawnSync("bun", [MAIN, ...toArgs(args, input.session_id)], {
		encoding: "utf8",
	});
	const output = r.error
		? `エラー: bun を起動できない: ${r.error.message}`
		: `${r.stdout}${r.stderr}`.trim();
	const [target, ...rest] = args.split(/\s+/);
	const retry = ["/handoff", target, "--force", ...rest].join(" ");
	const reason =
		r.status === NEEDS_CONFIRM ? `${output}\n続けるなら: ${retry}` : output;
	process.stdout.write(`${JSON.stringify({ decision: "block", reason })}\n`);
}

module.exports = { main, toArgs };
