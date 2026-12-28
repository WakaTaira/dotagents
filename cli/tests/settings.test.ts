// settings の重ね合わせで、ローカルに登録された hook が残ることを確かめる。
import { expect, test } from "bun:test";
import { dropOrphans, overlay } from "../src/settings";

test("共有側に無いイベントの hook は残し、同じイベントは共有側で置き換える", () => {
	const local = {
		hooks: { SessionStart: ["rex"], Stop: ["古い共有 hook"] },
	};
	const shared = { hooks: { Stop: ["新しい共有 hook"] } };

	expect(overlay(local, shared)).toEqual({
		hooks: { SessionStart: ["rex"], Stop: ["新しい共有 hook"] },
	});
});

test("共有側から無くなった、配布元を向く hook と env だけを除く", () => {
	const ours = { type: "command", command: "node ~/.config/dotagents/x.js" };
	const rex = { type: "command", command: "rex hook" };
	const local = {
		model: "opus",
		env: {
			OLD: "~/.config/dotagents/a",
			KEPT: "~/.config/dotagents/b",
			MY: "1",
		},
		hooks: {
			Gone: [{ matcher: "x", hooks: [ours] }],
			Mixed: [{ hooks: [ours, rex] }],
			Stop: [{ hooks: [ours] }],
		},
	};
	const shared = {
		env: { KEPT: "~/.config/dotagents/b" },
		hooks: { Stop: [{ hooks: [ours] }] },
	};

	expect(dropOrphans(local, shared)).toEqual({
		model: "opus",
		env: { KEPT: "~/.config/dotagents/b", MY: "1" },
		hooks: { Mixed: [{ hooks: [rex] }], Stop: [{ hooks: [ours] }] },
	});
});
