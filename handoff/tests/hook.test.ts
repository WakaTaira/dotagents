import { expect, test } from "bun:test";
import { toArgs } from "../../hooks/handoff.js";

test("/handoff の引数を分ける", () => {
	expect(toArgs("codex", "id")).toEqual(["--hook", "id", "--", "codex"]);
	expect(toArgs("codex --force 続き を\nやって", "id")).toEqual([
		"--hook",
		"id",
		"--force",
		"--",
		"codex",
		"続き を\nやって",
	]);
	expect(toArgs("agy --verbose を直して", "id")).toEqual([
		"--hook",
		"id",
		"--",
		"agy",
		"--verbose を直して",
	]);
});
