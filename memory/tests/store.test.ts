import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { RequestError, readIndex, readNote, saveNote } from "../store.js";
import { cleanUp, tempDir } from "./helpers";

let dir: string;
beforeEach(() => {
	dir = join(tempDir(), "memory");
});
afterEach(cleanUp);

const NOTE = {
	name: "use-bun",
	type: "feedback",
	title: "テストは bun で動かす",
	description: "node --test は使わない",
	body: "テストは bun test で動かす。\n\n**Why:** 速いため。",
};

const read = (file: string) => readFileSync(join(dir, file), "utf8");

/** 既存のメモリを用意する。 */
function given(files: Record<string, string>): void {
	mkdirSync(dir, { recursive: true });
	for (const [file, text] of Object.entries(files)) {
		writeFileSync(join(dir, file), text);
	}
}

/** 断られたときの理由。断られなければテストを失敗させる。 */
function refusal(input: Record<string, unknown>, request = saveNote): string {
	try {
		request(dir, input);
	} catch (error) {
		if (error instanceof RequestError) return error.message;
		throw error;
	}
	throw new Error("断られなかった");
}

describe("新しいメモ", () => {
	test("Claude Code と同じ形のファイルと索引を作る", () => {
		const result = saveNote(dir, NOTE);
		expect(result).toEqual({
			path: join(dir, "feedback_use_bun.md"),
			created: true,
			indexTooLong: false,
		});
		expect(read("feedback_use_bun.md")).toBe(
			[
				"---",
				"name: use-bun",
				"description: node --test は使わない",
				"metadata:",
				"  type: feedback",
				"---",
				"",
				"テストは bun test で動かす。",
				"",
				"**Why:** 速いため。",
				"",
			].join("\n"),
		);
		expect(read("MEMORY.md")).toBe(
			"- [テストは bun で動かす](feedback_use_bun.md) — node --test は使わない\n",
		);
		expect(readdirSync(dir).sort()).toEqual([
			"MEMORY.md",
			"feedback_use_bun.md",
		]);
	});

	test("ファイル名の形で渡された名前も、同じ規則に揃える", () => {
		saveNote(dir, { ...NOTE, name: "feedback_use_bun.md" });
		expect(read("feedback_use_bun.md")).toContain("\nname: use-bun\n");
	});

	test("YAML で別の意味になる要約は引用符で囲む", () => {
		const cases = [
			["原因: 型の不一致", '"原因: 型の不一致"'],
			["#123 を参照", '"#123 を参照"'],
			['「"x"」と書く', '"「\\"x\\"」と書く"'],
			["改行は\n  空白にする", "改行は 空白にする"],
		];
		for (const [i, [description, expected]] of cases.entries()) {
			const name = `yaml-${i}`;
			saveNote(dir, { ...NOTE, name, title: name, description });
			const text = read(`feedback_yaml_${i}.md`);
			expect(text).toContain(`\ndescription: ${expected}\n`);
			const [, head] = text.split("---\n");
			expect((Bun.YAML.parse(head) as typeof NOTE).description).toBe(
				description.replace(/\s+/g, " "),
			);
		}
	});
});

describe("索引の位置", () => {
	const INDEX = [
		"# MEMORY",
		"",
		"## feedback（作業ルール）",
		"",
		"- [A](a.md) — a",
		"",
		"## project（infra）",
		"- [B](b.md) — b",
		"",
	].join("\n");
	const ENTRY =
		"- [テストは bun で動かす](feedback_use_bun.md) — node --test は使わない";

	test("種類の名前で始まる節の最後に足し、ほかの行を変えない", () => {
		given({ "MEMORY.md": INDEX });
		saveNote(dir, NOTE);
		expect(read("MEMORY.md")).toBe(INDEX.replace("— a\n", `— a\n${ENTRY}\n`));
	});

	test("節を指定すれば、その節に足す", () => {
		for (const section of ["project（infra）", "## project（infra）"]) {
			given({ "MEMORY.md": INDEX });
			const name = section.startsWith("#") ? "second" : "first";
			saveNote(dir, { ...NOTE, name, section });
			expect(read("MEMORY.md").split("\n").at(-2)).toContain(
				`(feedback_${name}.md)`,
			);
		}
	});

	test("合う節が無ければ末尾に足す", () => {
		given({ "MEMORY.md": INDEX });
		saveNote(dir, { ...NOTE, type: "user", section: "無い節" });
		expect(read("MEMORY.md")).toStartWith(INDEX);
		expect(read("MEMORY.md").split("\n").at(-2)).toContain("(user_use_bun.md)");
	});

	test("Claude Code が読む上限を超えたら知らせる", () => {
		const lines = Array.from(
			{ length: 200 },
			(_, i) => `- [${i}](${i}.md) — x`,
		);
		given({ "MEMORY.md": `${lines.slice(1).join("\n")}\n` });
		expect(saveNote(dir, NOTE).indexTooLong).toBe(false);
		const more = { ...NOTE, name: "more", title: "別の題" };
		expect(saveNote(dir, more).indexTooLong).toBe(true);
	});
});

describe("既存のメモ", () => {
	const EXISTING = [
		"---",
		"name: use-bun",
		"description: >-",
		"  古い要約が",
		"  2 行に渡る",
		"metadata: ",
		"  node_type: memory",
		"  type: project",
		"  originSessionId: 1234",
		"---",
		"",
		"古い本文",
		"",
	].join("\n");
	const FILE = "project_testing_policy.md";
	const INDEX = `- [先頭](x.md) — x\n- [古い題](${FILE}) — 古い要約\n- [末尾](y.md) — y\n`;

	beforeEach(() => given({ [FILE]: EXISTING, "MEMORY.md": INDEX }));

	/** 追記した日付を伏せた、メモの中身。 */
	const readUndated = () =>
		read(FILE).replace(/^(## 更新) \d{4}-\d{2}-\d{2}$/m, "$1 DATE");

	test("別名で同じ主題を保存しようとしたら、今の中身を返して断る", () => {
		const copies = [
			{ name: "use-bun" }, // frontmatter の name が同じ
			{ name: "testing-policy" }, // 接頭辞が無いだけ
			{ name: "reference_testing_policy.md", type: "reference" }, // 接頭辞だけが違う
			{ name: "unrelated", title: "古い題" }, // 索引の題が同じ
		];
		for (const copy of copies) {
			const reason = refusal({ ...NOTE, ...copy });
			expect(reason).toContain(`同じ主題のメモが既にある: ${FILE}`);
			expect(reason).toContain(EXISTING);
		}
		expect(readdirSync(dir).sort()).toEqual(["MEMORY.md", FILE]);
		expect(read("MEMORY.md")).toBe(INDEX);
	});

	test("名前の一部が重なるだけなら、別のメモとして保存する", () => {
		for (const name of ["policy", "testing", "testing-policy-x"]) {
			expect(saveNote(dir, { ...NOTE, name, title: name }).created).toBe(true);
		}
	});

	test("ファイル名で指せば末尾に追記し、元の本文・ほかの項目・索引の位置を保つ", () => {
		expect(saveNote(dir, { ...NOTE, name: FILE }).created).toBe(false);
		expect(readUndated()).toBe(
			[
				"---",
				"name: use-bun",
				"description: node --test は使わない",
				"metadata: ",
				"  node_type: memory",
				"  type: project",
				"  originSessionId: 1234",
				"---",
				"",
				"古い本文",
				"",
				"## 更新 DATE",
				"",
				NOTE.body,
				"",
			].join("\n"),
		);
		expect(read("MEMORY.md")).toBe(
			INDEX.replace("[古い題]", `[${NOTE.title}]`).replace(
				"古い要約",
				NOTE.description,
			),
		);
	});

	test("frontmatter が無いメモにも、元の内容を残して追記する", () => {
		given({ [FILE]: "手で書いた覚え書き\n" });
		saveNote(dir, { ...NOTE, name: FILE });
		expect(readUndated()).toBe(
			`手で書いた覚え書き\n\n## 更新 DATE\n\n${NOTE.body}\n`,
		);
	});
});

test("不正な依頼は何も書かずに断る", () => {
	const cases: Record<string, unknown>[] = [
		{ name: "../escape" },
		{ name: "a/b" },
		{ name: ".hidden" },
		{ name: "MEMORY" },
		{ name: "memory.md" },
		{ type: "other" },
		{ title: " " },
		{ body: "" },
		{ description: undefined },
	];
	for (const wrong of cases) refusal({ ...NOTE, ...wrong });
	expect(existsSync(dir)).toBe(false);
});

describe("readNote", () => {
	const text = "---\nname: env-foo\n---\n\n本文\n";

	test("索引のファイル名でも、メモどうしを繋ぐ名前でも、全文を返す", () => {
		given({ "MEMORY.md": "索引\n", "env_foo.md": text, "b.md": "別\n" });
		for (const name of ["env_foo.md", "env_foo", "env-foo"]) {
			expect(readNote(dir, { name })).toBe(text);
		}
		expect(readNote(dir, { name: "MEMORY.md" })).toBe("索引\n");
	});

	test("メモリがまだ無ければ、そのことを伝える", () => {
		expect(refusal({ name: "MEMORY.md" }, readNote)).toBe(
			"メモが無い: MEMORY.md（このプロジェクトのメモリはまだ無い）",
		);
	});

	test("無いメモと、フォルダの外を指す名前は断る", () => {
		given({ "env_foo.md": text, "../secret.md": "外\n" });
		for (const name of ["none.md", "../secret.md", join(dir, "env_foo.md")]) {
			expect(refusal({ name }, readNote)).toBe(
				`メモが無い: ${name}（索引にあるファイル名を渡すこと）`,
			);
		}
		expect(refusal({}, readNote)).toBe("name が空である");
	});
});

test("readIndex は Claude Code に届く範囲で切り、切ったことを示す", () => {
	expect(readIndex(dir)).toBeNull();
	given({ "MEMORY.md": "\n- [A](a.md) — a\n" });
	expect(readIndex(dir)).toBe("- [A](a.md) — a");
	const long = Array.from({ length: 150 }, () => "あ".repeat(100));
	given({ "MEMORY.md": long.join("\n") });
	const lines = readIndex(dir)?.split("\n") ?? [];
	expect(lines).toHaveLength(84);
	expect(lines.at(-1)).toBe("（以降は省略。全文は MEMORY.md にある）");
});
