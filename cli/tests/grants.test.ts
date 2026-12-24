// agy に出す許可を足す処理の単体テスト。
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { withGrants } from "../src/grants";
import {
	createFixture,
	type Fixture,
	parseSummary,
	removeFixture,
	runCli,
} from "./acceptance/helpers";

const NIX_GRANTS = ["read_file(/nix/store)", "read_file(/run/current-system)"];
const onNixos = existsSync("/nix/store") && existsSync("/run/current-system");
const GRANTS = ["mcp(shared_memory/*)", ...(onNixos ? NIX_GRANTS : [])];

describe("withGrants", () => {
	test("他の設定と既存の許可を残し、足りない許可だけを加える", () => {
		const [known, ...missing] = NIX_GRANTS;
		const config = {
			plugins: { swarm: { enabled: true } },
			userSettings: {
				theme: "x",
				globalPermissionGrants: {
					allow: ["command(ls)", known],
					deny: ["command(rm)"],
				},
			},
		};
		expect(withGrants(config, NIX_GRANTS)).toEqual({
			plugins: { swarm: { enabled: true } },
			userSettings: {
				theme: "x",
				globalPermissionGrants: {
					allow: ["command(ls)", known, ...missing],
					deny: ["command(rm)"],
				},
			},
		});
	});
	test("揃っていれば元の設定をそのまま返す", () => {
		const config = withGrants({}, NIX_GRANTS);
		expect(withGrants(config, NIX_GRANTS)).toBe(config);
	});
});

describe("sync での許可の配布", () => {
	const fixtures: Fixture[] = [];
	afterEach(() => {
		for (const fx of fixtures.splice(0)) removeFixture(fx);
	});

	test("標準と T3 の config.json に足し、無いファイルは作らず、2 回目は変更しない", () => {
		const t3 = ".t3/userdata/providers/antigravity";
		const fx = createFixture({
			home: {
				".gemini/config/config.json": { plugins: {} },
				[`${t3}/a/config/config.json`]: {},
				[`${t3}/b/config/.keep`]: "",
			},
		});
		fixtures.push(fx);
		expect(runCli(fx, ["sync"]).exitCode).toBe(0);
		for (const dir of [".gemini/config", `${t3}/a/config`]) {
			const json = JSON.parse(
				readFileSync(join(fx.home, dir, "config.json"), "utf8"),
			);
			expect(json.userSettings.globalPermissionGrants.allow).toEqual(GRANTS);
		}
		expect(existsSync(join(fx.home, t3, "b/config/config.json"))).toBe(false);
		expect(parseSummary(runCli(fx, ["sync"]).output)?.changes).toBe(0);
	}, 60_000);
});
