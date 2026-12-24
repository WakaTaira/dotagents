// 自動メモリの読み書き。書式と索引の更新をここに閉じ込め、どのエージェントから保存しても
// Claude Code が書いたものと同じ形（1 事実 1 ファイルと、索引 MEMORY.md の 1 行）にする。
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const INDEX_FILE = "MEMORY.md";
const NOTE_TYPES = ["user", "feedback", "project", "reference"];

/** 索引の 1 行。題と、それが指すファイルを取り出す。 */
const INDEX_LINK = /^[-*] \[(.+)\]\(([^()]+\.md)\)/;

/** Claude Code が会話の冒頭で読む索引の上限。超えた分は Claude に届かない。 */
const INDEX_MAX_LINES = 200;
const INDEX_MAX_BYTES = 25_000;

/** 呼び出したエージェントがそのまま読んで対処できる、断った理由。 */
class RequestError extends Error {}

function readOrNull(file) {
	try {
		return fs.readFileSync(file, "utf8");
	} catch (error) {
		if (error.code === "ENOENT") return null;
		throw error;
	}
}

/** 途中まで書いたファイルを残さないよう、同じフォルダの一時ファイルへ書いてから置き換える。 */
function writeAtomic(file, text) {
	const temporary = `${file}.${process.pid}.tmp`;
	try {
		fs.writeFileSync(temporary, text);
		fs.renameSync(temporary, file);
	} catch (error) {
		fs.rmSync(temporary, { force: true });
		throw error;
	}
}

/** 内容の版。同じ内容を渡し済みかを見分けるために使う。 */
function versionOf(text) {
	return crypto.createHash("sha256").update(text).digest("hex").slice(0, 12);
}

// ---- 入力の検査 ----

function requiredText(input, key) {
	const value = input[key];
	if (typeof value !== "string" || value.trim() === "") {
		throw new RequestError(`${key} が空である`);
	}
	return value.trim();
}

/** 改行を含めない 1 行の文字列にする。 */
function requiredLine(input, key) {
	return requiredText(input, key).replace(/\s+/g, " ");
}

function optionalLine(input, key) {
	return typeof input[key] === "string" && input[key].trim()
		? requiredLine(input, key)
		: undefined;
}

/** 保存の依頼を検査し、書き込みに使う形へ揃える。 */
function parseRequest(input) {
	const type = requiredText(input, "type");
	if (!NOTE_TYPES.includes(type)) {
		throw new RequestError(`type は ${NOTE_TYPES.join(" / ")} のどれかである`);
	}
	const name = requiredText(input, "name").replace(/\.md$/, "");
	if (!/^[a-z0-9][a-z0-9_-]*$/.test(name) || name === "memory") {
		throw new RequestError(
			"name は英小文字・数字・ハイフンだけの短い名前にする（memory は索引と重なるため使えない）",
		);
	}
	return {
		type,
		name,
		// 角括弧は索引のリンクの書式を壊すため除く
		title: requiredLine(input, "title").replace(/[[\]]/g, ""),
		description: requiredLine(input, "description"),
		body: requiredText(input, "body"),
		section: optionalLine(input, "section"),
	};
}

// ---- メモのファイル ----

/** 種類の接頭辞を除き、frontmatter の name に使う kebab-case へ揃える。 */
function noteName({ name, type }) {
	const kebab = name.replaceAll("_", "-");
	return kebab.startsWith(`${type}-`) ? kebab.slice(type.length + 1) : kebab;
}

function listMarkdown(dir) {
	try {
		return fs.readdirSync(dir).filter((file) => file.endsWith(".md"));
	} catch (error) {
		if (error.code === "ENOENT") return [];
		throw error;
	}
}

function frontmatterName(file) {
	return /^---\r?\nname:[ \t]*(.+?)[ \t]*\r?\n/.exec(
		readOrNull(file) ?? "",
	)?.[1];
}

/** 先頭の 1 語（種類などの接頭辞）を除いたファイル名。 */
function unprefixedName(file) {
	const kebab = file.replace(/\.md$/, "").replaceAll("_", "-");
	return kebab.slice(kebab.indexOf("-") + 1);
}

/** 索引で、その題の行が指すファイル。 */
function titledFile(index, title) {
	const links = index.split("\n").map((line) => INDEX_LINK.exec(line));
	return links.find((link) => link?.[1] === title)?.[2];
}

/**
 * 同じ主題とみなす既存のメモ。索引を見たエージェントは題や名前を写した別名で保存しがちなため、
 * frontmatter の name だけでなく、接頭辞だけが違う名前と同じ題でも探す。
 */
function sameSubject(dir, notes, request, index) {
	const name = noteName(request);
	const titled = titledFile(index, request.title);
	return (
		notes.find((file) => frontmatterName(path.join(dir, file)) === name) ??
		notes.find((file) => unprefixedName(file) === name) ??
		notes.find((file) => file === titled)
	);
}

/** 保存先のファイル名。ファイル名で指された既存のメモか、新しいメモ。同じ主題のメモが別にあれば断る。 */
function targetFile(dir, request, index) {
	const notes = listMarkdown(dir).filter((file) => file !== INDEX_FILE);
	if (notes.includes(`${request.name}.md`)) return `${request.name}.md`;
	const known = sameSubject(dir, notes, request, index);
	if (known) throw alreadyKnown(known, readOrNull(path.join(dir, known)));
	return `${request.type}_${noteName(request).replaceAll("-", "_")}.md`;
}

function alreadyKnown(file, current) {
	return new RequestError(
		[
			`まだ保存していない。同じ主題のメモが既にある: ${file}`,
			`下の内容に加えることが無ければ、保存しなくてよい。あれば、加える分だけを body にし、name に ${file} を付けて呼び直すこと（末尾に追記される）。別の事実なら name と title を変えること。`,
			"",
			current,
		].join("\n"),
	);
}

/** YAML の 1 行の値。別の意味に読まれうる文字列だけを引用符で囲む。 */
function yamlText(text) {
	const plain =
		/^\p{L}/u.test(text) &&
		!/: |:$| #/.test(text) &&
		!/^(true|false|yes|no|on|off|null)$/i.test(text);
	return plain ? text : JSON.stringify(text);
}

function newNote(request) {
	return [
		"---",
		`name: ${noteName(request)}`,
		`description: ${yamlText(request.description)}`,
		"metadata:",
		`  type: ${request.type}`,
		"---",
		"",
		request.body,
		"",
	].join("\n");
}

/** frontmatter の 1 項目を差し替える。値が次の行へ続いていれば、続きも取り除く。無い項目なら何もしない。 */
function replaceField(lines, key, value) {
	const pattern = new RegExp(`^( *)${key}:`);
	const at = lines.findIndex((line) => pattern.test(line));
	if (at === -1) return lines;
	const indent = pattern.exec(lines[at])[1];
	let end = at + 1;
	while (end < lines.length && lines[end].startsWith(`${indent} `)) end++;
	return [
		...lines.slice(0, at),
		`${indent}${key}: ${value}`,
		...lines.slice(end),
	];
}

/** 要約と更新日時だけを新しくした frontmatter。ほかの項目（作成元のセッション等）は残す。 */
function refreshedHead(head, description) {
	const lines = replaceField(
		head.split(/\r?\n/),
		"description",
		yamlText(description),
	);
	return replaceField(lines, "modified", new Date().toISOString()).join("\n");
}

/**
 * 既存のメモの末尾に、日付の見出しを付けて追記する。元の本文は変えない。
 * 全文を書き直させると、小さいモデルが元の詳しい内容を落とすため、書き換えは受け付けない。
 */
function appendedNote(current, { description, body }) {
	const [, head, rest] =
		/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(current) ?? [];
	const kept =
		head === undefined
			? current
			: `---\n${refreshedHead(head, description)}\n---\n${rest}`;
	const today = new Date().toLocaleDateString("sv-SE");
	return `${kept.trimEnd()}\n\n## 更新 ${today}\n\n${body}\n`;
}

// ---- 索引 ----

const HEADING = /^#{1,6}\s+(.+?)\s*$/;

/** 新しい行を入れる節の見出しの位置。指定の節、種類の名前で始まる節の順に探し、無ければ -1。 */
function sectionStart(lines, { section, type }) {
	const titles = lines.map((line) => HEADING.exec(line)?.[1]);
	const wanted = section?.replace(/^#+\s*/, "");
	const exact = titles.findIndex((title) => title && title === wanted);
	if (exact !== -1) return exact;
	return titles.findIndex((title) => title?.toLowerCase().startsWith(type));
}

/** 節の最後の項目の次の位置。節が無い索引では末尾。 */
function insertionPoint(lines, request) {
	const start = sectionStart(lines, request);
	if (start === -1) return lines.length;
	const next = lines.findIndex((line, i) => i > start && HEADING.test(line));
	let end = next === -1 ? lines.length : next;
	while (end > start + 1 && lines[end - 1].trim() === "") end--;
	return end;
}

/** 索引に 1 行を足す。同じファイルの行が既にあれば、位置を変えずに置き換える。 */
function updatedIndex(index, file, request) {
	const entry = `- [${request.title}](${file}) — ${request.description}`;
	const text = index.trimEnd();
	const lines = text === "" ? [] : text.split("\n");
	const at = lines.findIndex((line) => line.includes(`](${file})`));
	if (at === -1) lines.splice(insertionPoint(lines, request), 0, entry);
	else lines[at] = entry;
	return `${lines.join("\n")}\n`;
}

function exceedsIndexLimit(index) {
	return (
		index.trimEnd().split("\n").length > INDEX_MAX_LINES ||
		Buffer.byteLength(index) > INDEX_MAX_BYTES
	);
}

/** 索引のうち Claude Code に届くのと同じ範囲。切った場合はその旨を添える。索引が無いか空なら null。 */
function readIndex(dir) {
	const file = path.join(dir, INDEX_FILE);
	const index = readOrNull(file)?.trim();
	if (!index) return null;
	const all = index.split("\n");
	const lines = all.slice(0, INDEX_MAX_LINES);
	while (Buffer.byteLength(lines.join("\n")) > INDEX_MAX_BYTES) lines.pop();
	if (lines.length < all.length) {
		lines.push(`（以降は省略。全文は ${INDEX_FILE} にある）`);
	}
	return lines.join("\n");
}

// ---- 読み取り ----

/** 名前が指すファイル。索引にあるファイル名のほか、メモどうしを繋ぐ [[name]] の名前でも探す。 */
function namedFile(dir, name) {
	const files = listMarkdown(dir);
	return (
		files.find((file) => file === name || file === `${name}.md`) ??
		files.find((file) => frontmatterName(path.join(dir, file)) === name)
	);
}

/** メモの全文を返す。 */
function readNote(dir, input) {
	const name = requiredLine(input, "name");
	const file = namedFile(dir, name);
	if (!file) {
		const advice =
			listMarkdown(dir).length === 0
				? "このプロジェクトのメモリはまだ無い"
				: "索引にあるファイル名を渡すこと";
		throw new RequestError(`メモが無い: ${name}（${advice}）`);
	}
	return fs.readFileSync(path.join(dir, file), "utf8");
}

// ---- 保存 ----

/** 事実を 1 件、新しいメモか既存のメモへの追記として保存し、索引を揃える。保存しない場合は RequestError を投げる。 */
function saveNote(dir, input) {
	const request = parseRequest(input);
	const indexPath = path.join(dir, INDEX_FILE);
	const oldIndex = readOrNull(indexPath) ?? "";
	const file = targetFile(dir, request, oldIndex);
	const notePath = path.join(dir, file);
	const current = readOrNull(notePath);
	const index = updatedIndex(oldIndex, file, request);
	fs.mkdirSync(dir, { recursive: true });
	writeAtomic(
		notePath,
		current === null ? newNote(request) : appendedNote(current, request),
	);
	writeAtomic(indexPath, index);
	return {
		path: notePath,
		created: current === null,
		indexTooLong: exceedsIndexLimit(index),
	};
}

module.exports = {
	NOTE_TYPES,
	RequestError,
	readIndex,
	readNote,
	saveNote,
	versionOf,
};
