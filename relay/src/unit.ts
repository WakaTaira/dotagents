// systemd のユーザーユニットの薄い包み。郵便係の本体を、呼び出し側の生死と切り離して動かす。

/** 前面実行を強制する環境変数。試験や、ユニットを使いたくないときに 1 を入れる。 */
export const FOREGROUND_ENV = "RELAY_FOREGROUND";

/**
 * 本体に引き継ぐ環境変数。ユニットの設定は systemctl で見えるため、秘密を含みうる環境全体は渡さない。
 * 残りの環境はユーザーマネージャーのものになる。
 */
const INHERITED_ENV = [
	"PATH",
	"LANG",
	"LC_ALL",
	"TZ",
	"XDG_CONFIG_HOME",
	"XDG_STATE_HOME",
];

/** 動いているユニットの Description の接頭辞。続けて実行 ID を書き、合流する側が読み取る。 */
const DESCRIPTION_PREFIX = "relay run ";

function capture(argv: string[]) {
	const r = Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe" });
	return {
		ok: r.exitCode === 0,
		out: r.stdout.toString(),
		err: r.stderr.toString().trim(),
	};
}

/** ユーザーユニットを使えるか。使えなければ前面で実行する。 */
export function canUseUnits(): boolean {
	if (process.env[FOREGROUND_ENV] === "1") return false;
	if (!Bun.which("systemd-run") || !Bun.which("systemctl")) return false;
	return capture(["systemctl", "--user", "show-environment"]).ok;
}

/** 動いているユニットの実行 ID。動いていなければ null。systemd に問い合わせられなければエラー。 */
export function activeRunId(unit: string): string | null {
	const r = capture([
		"systemctl",
		"--user",
		"show",
		unit,
		"--property=ActiveState,Description",
	]);
	if (!r.ok) throw new Error(`systemctl show が失敗: ${r.err}`);
	return parseActiveRunId(r.out);
}

/** `systemctl show` の出力から、動いている実行の ID を取り出す。 */
export function parseActiveRunId(output: string): string | null {
	const props = new Map(
		output.split("\n").map((line) => {
			const eq = line.indexOf("=");
			return [line.slice(0, eq), line.slice(eq + 1)] as const;
		}),
	);
	const state = props.get("ActiveState");
	if (!state || state === "inactive" || state === "failed") return null;
	const description = props.get("Description") ?? "";
	return description.startsWith(DESCRIPTION_PREFIX)
		? description.slice(DESCRIPTION_PREFIX.length)
		: null;
}

/** ユニットを起動する。同名のユニットが既にあるなどで起動できなければ、理由を返す（成功なら null）。 */
export function startUnit(
	unit: string,
	runId: string,
	logPath: string,
	argv: string[],
): string | null {
	const env = INHERITED_ENV.flatMap((name) => {
		const value = process.env[name];
		return value === undefined ? [] : [`--setenv=${name}=${value}`];
	});
	const r = capture([
		"systemd-run",
		"--user",
		"--quiet",
		"--collect",
		`--unit=${unit}`,
		`--description=${DESCRIPTION_PREFIX}${runId}`,
		"--service-type=exec",
		`--property=StandardOutput=append:${logPath}`,
		`--property=StandardError=append:${logPath}`,
		...env,
		"--",
		...argv,
	]);
	return r.ok ? null : r.err || "systemd-run が失敗";
}

/** ユニットを止め、止まり切るまで待つ。先に終わって消えていた場合も成功とする。 */
export function stopUnit(unit: string): void {
	const r = capture(["systemctl", "--user", "stop", unit]);
	if (!r.ok && activeRunId(unit) !== null)
		throw new Error(`systemctl stop が失敗: ${r.err}`);
}
