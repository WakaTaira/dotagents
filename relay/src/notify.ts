// スマホ通知（ntfy）のスイッチ。relay の完了通知は Stop hook（dotagents の hooks/relay-notify.js）が送り、
// ここでは送る前に hook が読む「<トピック>-switch」の値を切り替える。
// トピック名は秘密として ~/.config/secrets/relay-ntfy-topic に置き、画面には出さない。
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const SERVER = "https://ntfy.sh";
const TOPIC_FILE = join(homedir(), ".config", "secrets", "relay-ntfy-topic");
const TIMEOUT_MS = 8000;

export const NOTIFY_USAGE = [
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

/** `relay notify <action>` を実行し、終了コードを返す。 */
export async function runNotify(action: string | undefined): Promise<number> {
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
