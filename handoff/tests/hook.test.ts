import { expect, test } from "bun:test";
import { toArgs } from "../../hooks/handoff.js";

test("/handoff の引数を分ける", () => {
	expect(toArgs("codex")).toEqual(["--hook", "--", "codex"]);
	expect(toArgs("codex --force 続き を\nやって")).toEqual([
		"--hook",
		"--force",
		"--",
		"codex",
		"続き を\nやって",
	]);
	expect(toArgs("agy --verbose を直して")).toEqual([
		"--hook",
		"--",
		"agy",
		"--verbose を直して",
	]);
});
