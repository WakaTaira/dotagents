// settings の重ね合わせで、ローカルに登録された hook が残ることを確かめる。
import { expect, test } from "bun:test";
import { overlay } from "../src/settings";

test("共有側に無いイベントの hook は残し、同じイベントは共有側で置き換える", () => {
	const local = {
		hooks: { SessionStart: ["rex"], Stop: ["古い共有 hook"] },
	};
	const shared = { hooks: { Stop: ["新しい共有 hook"] } };

	expect(overlay(local, shared)).toEqual({
		hooks: { SessionStart: ["rex"], Stop: ["新しい共有 hook"] },
	});
});
