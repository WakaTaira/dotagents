import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Item } from "../src/item";
import { connect, promptFor } from "../src/store";

const say = (id: string, text: string): Item => ({
	id,
	kind: "user_message",
	text,
});

test("引き継ぎを重ねても、前の会話と渡した依頼がつながる", async () => {
	const dir = join(mkdtempSync(join(tmpdir(), "handoff-")), "handoff");
	await mkdir(dir);
	const first = connect("/a.jsonl", [say("L1", "最初")]);
	writeFileSync(
		join(dir, "1.json"),
		JSON.stringify({ ...first, request: "続きの依頼" }),
	);
	const second = connect("/b.jsonl", [
		say("L3", promptFor(join(dir, "1.md"))),
		say("L9", "その後"),
	]);
	expect(second.sources).toEqual(["/a.jsonl", "/b.jsonl"]);
	expect(second.items.map((i) => [i.id, i.text])).toEqual([
		["1:L1", "最初"],
		["2:L3", "続きの依頼"],
		["2:L9", "その後"],
	]);
});

test("保存が無ければ、会話をそのまま使う", () => {
	const items = [say("L1", promptFor("/none/handoff/1.md"))];
	expect(connect("/a.jsonl", items).items).toHaveLength(1);
});
