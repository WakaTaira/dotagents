// スマホ通知（ntfy）の設定とスイッチ。relay の完了通知は Stop hook（hooks/relay-notify.js）が送り、
// ここではトピックの作成と、送る前に hook が読む「<トピック>-switch」の値の切り替えを行う。
// トピック名は秘密としてファイルに置き、画面には出さない。置き場所とサーバーは hook と同じ環境変数で変えられる。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const SERVER = (process.env.RELAY_NTFY_SERVER || "https://ntfy.sh").replace(
	/\/+$/,
	"",
);
const TOPIC_FILE =
	process.env.RELAY_NTFY_TOPIC_FILE ||
	join(homedir(), ".config", "secrets", "relay-ntfy-topic");
const TIMEOUT_MS = 8000;

export const NOTIFY_USAGE = [
	"  relay notify setup      スマホ通知のトピックを作ってファイルに保存する（トピック名は表示しない）",
	"  relay notify on|off     スマホ通知を全ホストでまとめて止める・戻す（off は最長 12 時間で自然に戻る）",
	"  relay notify status     スマホ通知の現在の状態を表示する",
	"  relay notify test       スマホへ試験の通知を送る（スイッチを無視する）",
].join("\n");

function readTopic(): string {
	let topic: string;
	try {
		topic = readFileSync(TOPIC_FILE, "utf8").trim();
	} catch {
		throw new Error(`トピックのファイルが無い: ${TOPIC_FILE}`);
	}
	if (!/^[A-Za-z0-9_-]{1,64}$/.test(topic))
		throw new Error(`トピックの形式が不正: ${TOPIC_FILE}`);
	return topic;
}

/** スイッチ用トピックの最新メッセージを返す。何も無ければ null（= on）。 */
async function readSwitch(topic: string): Promise<string | null> {
	const res = await fetch(`${SERVER}/${topic}-switch/json?poll=1&since=all`, {
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	if (!res.ok) throw new Error(`ntfy の読み出しに失敗: HTTP ${res.status}`);
	const lines = (await res.text()).trim().split("\n").filter(Boolean);
	if (lines.length === 0) return null;
	const last = JSON.parse(lines[lines.length - 1]) as { message?: string };
	return String(last.message ?? "")
		.trim()
		.toLowerCase();
}

async function publish(body: Record<string, unknown>): Promise<void> {
	const res = await fetch(SERVER, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	if (!res.ok) throw new Error(`ntfy への送信に失敗: HTTP ${res.status}`);
}

/** 推測されにくいトピック名を作る（英小文字と数字 24 文字）。 */
function newTopic(): string {
	const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
	const bytes = crypto.getRandomValues(new Uint8Array(24));
	return `relay-${Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("")}`;
}

/** トピックのファイルを作る。既にあれば上書きしない。 */
function setup(): number {
	if (existsSync(TOPIC_FILE)) {
		console.log(`トピックは作成済み: ${TOPIC_FILE}`);
	} else {
		mkdirSync(dirname(TOPIC_FILE), { recursive: true, mode: 0o700 });
		writeFileSync(TOPIC_FILE, `${newTopic()}\n`, { mode: 0o600 });
		console.log(`トピックを作成した: ${TOPIC_FILE}`);
	}
	console.log(
		[
			"次の手順でスマホに届くようにする:",
			`  1. 自分の端末でトピック名を表示する: cat ${TOPIC_FILE}`,
			`  2. ntfy アプリでそのトピックを購読する（サーバー: ${SERVER}）`,
			"  3. relay-post notify test で届くことを確かめる",
			"  他のホストからも送るなら、同じファイルをそのホストにも置く",
		].join("\n"),
	);
	return 0;
}

/** `relay notify <action>` を実行し、終了コードを返す。 */
export async function runNotify(action: string | undefined): Promise<number> {
	if (action === "setup") return setup();
	const topic = readTopic();
	if (action === "on" || action === "off") {
		await publish({ topic: `${topic}-switch`, message: action });
		console.log(`スマホ通知: ${action}`);
		return 0;
	}
	if (action === "status") {
		const value = await readSwitch(topic);
		console.log(`スマホ通知: ${value === "off" ? "off" : "on"}`);
		return 0;
	}
	if (action === "test") {
		await publish({
			topic,
			title: "Claude Code — relay",
			message: "relay 通知の試験です",
			tags: ["robot"],
		});
		console.log("試験の通知を送った");
		return 0;
	}
	console.error(NOTIFY_USAGE);
	return 1;
}
