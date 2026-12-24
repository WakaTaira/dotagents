// agy の会話と、その作業ディレクトリの控え。
// agy は MCP サーバーに会話の番号だけを渡し、場所を渡さない。サーバーの作業ディレクトリは agy を起動した場所のため、
// 1 つの agy が複数の会話を扱うときや、会話を別のフォルダから再開したときに、会話の場所と食い違う。
// そこで、索引を渡した hook が会話の場所を控え、サーバーはそれを見て、索引と同じメモリを読み書きする。
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/** 1 行に 1 会話ずつ「番号 作業ディレクトリ」を足していくファイル。1 会話 100 バイトほどのため、掃除はしない。 */
function ledgerPath() {
	return path.join(
		os.homedir(),
		".local",
		"state",
		"dotagents",
		"agy-conversations",
	);
}

function recordDirectory(id, cwd) {
	if (!id) return;
	const file = ledgerPath();
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.appendFileSync(file, `${id} ${cwd}\n`);
}

/** 控えてある作業ディレクトリ。同じ会話が複数あれば最後のもの、控えが無ければ undefined。 */
function recordedDirectory(id) {
	const file = ledgerPath();
	if (!id || !fs.existsSync(file)) return undefined;
	const lines = fs.readFileSync(file, "utf8").split("\n");
	return lines
		.findLast((line) => line.startsWith(`${id} `))
		?.slice(id.length + 1);
}

module.exports = { recordDirectory, recordedDirectory };
