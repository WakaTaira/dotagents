#!/usr/bin/env node
// relay の停止宣言（RELAY-STATUS: DONE / BLOCKED(...)）を検知してデスクトップ通知を出す Stop hook。
//
// ユーザーを呼び戻す通知はこの hook が担う。
// 全ホスト（Windows ネイティブ / WSL / Linux）で同一の登録を共有するため、ホストに必ず存在する node で書く。
// Claude Code（settings/claude の Stop hook）と Antigravity CLI（~/.gemini/config/hooks.json の Stop）の両方から呼ばれる。
// 入力の形が違う（agy は camelCase で、最後の応答を含まない）ため、agy は会話記録から最後の応答を読む。
// 通知経路: Windows は PowerShell の WinRT トースト、Linux は notify-send。失敗しても常に成功で終える。
// スマホへは ntfy に送る。トピック名は秘密としてファイルに置き（既定は ~/.config/secrets/relay-ntfy-topic。
// relay-post notify setup が作る）、ファイルが無いホストでは送らない。置き場所は RELAY_NTFY_TOPIC_FILE、
// サーバーは RELAY_NTFY_SERVER（既定は https://ntfy.sh）で変えられる。スマホ通知は「<トピック>-switch」の最新メッセージが off の間だけ止める
// （relay-post notify on/off や iPhone のショートカットで切り替える。ntfy.sh の保存期間により最長 12 時間で戻る）。
// ntfy.sh には本文がそのまま渡るため、通知文には定型の文言とプロジェクト名以上の情報を載せない。
// WSL は interop を無効化しているため powershell.exe を起動できない。代わりに Windows 側の受信箱
// （%LOCALAPPDATA%\relay-notify\inbox）へ通知ファイルを置き、Windows 側で常駐する
// relay-notify-watcher.ps1 がトーストへ変換する。受信箱が無いホストでは何もしない。

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

// 行頭の宣言のみを対象とする（本文中で宣言を引用・説明しただけの応答で誤発火させないため）。
const STATUS_RE = /^`?RELAY-STATUS:\s*(DONE|BLOCKED\(([A-Z-]+)\))/;
// Windows 側に登録済みの PowerShell の AppUserModelID。独自 ID は未登録だとトーストが表示されない。
const POWERSHELL_APP_ID =
	"{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

const NTFY_SERVER = (
	process.env.RELAY_NTFY_SERVER || "https://ntfy.sh"
).replace(/\/+$/, "");
const NTFY_TOPIC_FILE =
	process.env.RELAY_NTFY_TOPIC_FILE ||
	path.join(os.homedir(), ".config", "secrets", "relay-ntfy-topic");
const NTFY_TIMEOUT_MS = 4000;

const MESSAGES = {
	DONE: "relay 完了。受け入れ確認をお願いします",
	"MANUAL-TEST": "relay 停止: 実機確認が必要です",
	DESIGN: "relay 停止: 設計判断が必要です",
	PERMISSION: "relay 停止: 権限確認で止まっています",
	STUCK: "relay 停止: 差し戻しが 2 回続きました",
};

// agy の入力か。agy は camelCase の hookEventName と transcriptPath を渡す。
function isAgyInput(hookInput) {
	return typeof hookInput.hookEventName === "string";
}

// agy の会話記録から最後の応答を返す。content を持つ最後の PLANNER_RESPONSE が最終の応答である。
function readAgyLastText(transcript) {
	if (typeof transcript !== "string" || !fs.existsSync(transcript)) return "";
	const lines = fs.readFileSync(transcript, "utf8").split("\n").reverse();
	for (const line of lines) {
		let entry;
		try {
			entry = JSON.parse(line);
		} catch {
			continue;
		}
		if (
			entry.type === "PLANNER_RESPONSE" &&
			typeof entry.content === "string" &&
			entry.content
		) {
			return entry.content;
		}
	}
	return "";
}

// 最後のアシスタント応答の本文を返す。入力に無ければ transcript の末尾から拾う。
function readLastAssistantText(hookInput) {
	if (isAgyInput(hookInput)) return readAgyLastText(hookInput.transcriptPath);
	const text = hookInput.last_assistant_message;
	if (typeof text === "string" && text) return text;
	const transcript = hookInput.transcript_path;
	if (typeof transcript !== "string" || !fs.existsSync(transcript)) return "";
	const lines = fs
		.readFileSync(transcript, "utf8")
		.split("\n")
		.slice(-200)
		.reverse();
	for (const line of lines) {
		let entry;
		try {
			entry = JSON.parse(line);
		} catch {
			continue;
		}
		if (entry.type !== "assistant") continue;
		const content = entry.message?.content || [];
		const texts = content
			.filter((c) => c && c.type === "text")
			.map((c) => c.text || "");
		if (texts.length) return texts.join("\n");
	}
	return "";
}

// 末尾 3 行にある RELAY-STATUS 宣言から通知種別を返す。RUNNING や宣言なしは null。
function detectStatus(text) {
	const tail = text
		.trim()
		.split(/\r?\n/)
		.slice(-3)
		.map((l) => l.trim())
		.reverse();
	for (const line of tail) {
		const m = STATUS_RE.exec(line);
		if (m) return m[1] === "DONE" ? "DONE" : m[2];
	}
	return null;
}

function isWsl() {
	return process.platform === "linux" && Boolean(process.env.WSL_DISTRO_NAME);
}

// Windows 側の受信箱を探す。watcher が作成したディレクトリの存在を導入済みの印とみなす。
// Windows ユーザー名は interop 無しでは取得できないため、/mnt/c/Users 配下を走査して決める。
function findWslInbox() {
	const usersDir = "/mnt/c/Users";
	let names;
	try {
		names = fs.readdirSync(usersDir);
	} catch {
		return null;
	}
	for (const name of names) {
		const inbox = path.join(
			usersDir,
			name,
			"AppData",
			"Local",
			"relay-notify",
			"inbox",
		);
		if (fs.existsSync(inbox)) return inbox;
	}
	return null;
}

// 受信箱へ通知ファイルを書く。書きかけを watcher に拾わせないよう、一時名で書いてから改名する。
function dropToInbox(inbox, title, body) {
	const base = `${Date.now()}-${process.pid}`;
	const tmp = path.join(inbox, `${base}.tmp`);
	fs.writeFileSync(tmp, JSON.stringify({ title, body }), "utf8");
	fs.renameSync(tmp, path.join(inbox, `${base}.json`));
}

// Windows トーストを出す PowerShell スクリプトを組み立てる。文字列はシングルクォートで埋め込む。
function toastScript(title, body) {
	const q = (v) => `'${v.replace(/'/g, "''")}'`;
	return [
		"[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
		"[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null",
		`$t = [System.Security.SecurityElement]::Escape(${q(title)})`,
		`$b = [System.Security.SecurityElement]::Escape(${q(body)})`,
		"$doc = New-Object Windows.Data.Xml.Dom.XmlDocument",
		`$doc.LoadXml("<toast><visual><binding template='ToastGeneric'><text>$t</text><text>$b</text></binding></visual><audio src='ms-winsoundevent:Notification.Default'/></toast>")`,
		`[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier(${q(POWERSHELL_APP_ID)}).Show([Windows.UI.Notifications.ToastNotification]::new($doc))`,
	].join("\n");
}

// ホスト種別に応じた通知コマンドを返す。通知手段が無ければ null。
function notifyCommand(title, body) {
	// 引数経由の日本語はコードページで化けうるため、UTF-16LE の EncodedCommand で渡す。
	const encoded = () =>
		Buffer.from(toastScript(title, body), "utf16le").toString("base64");
	const psArgs = () => [
		"-NoProfile",
		"-NonInteractive",
		"-EncodedCommand",
		encoded(),
	];
	if (process.platform === "win32") return ["powershell.exe", psArgs()];
	if (
		spawnSync("sh", ["-c", "command -v notify-send"], { stdio: "ignore" })
			.status === 0
	) {
		return ["notify-send", ["--app-name=Claude Code", title, body]];
	}
	return null;
}

// ntfy のトピック名を読む。ファイルが無い・形式が不正なら null（スマホ通知を送らない）。
function readNtfyTopic() {
	try {
		const topic = fs.readFileSync(NTFY_TOPIC_FILE, "utf8").trim();
		return /^[A-Za-z0-9_-]{1,64}$/.test(topic) ? topic : null;
	} catch {
		return null;
	}
}

// スイッチ用トピックの最新メッセージが off なら false。読めないときは送る側に倒す。
async function phoneEnabled(topic) {
	try {
		const res = await fetch(
			`${NTFY_SERVER}/${topic}-switch/json?poll=1&since=all`,
			{ signal: AbortSignal.timeout(NTFY_TIMEOUT_MS) },
		);
		if (!res.ok) return true;
		const lines = (await res.text()).trim().split("\n").filter(Boolean);
		if (lines.length === 0) return true;
		const last = JSON.parse(lines[lines.length - 1]);
		return (
			String(last.message || "")
				.trim()
				.toLowerCase() !== "off"
		);
	} catch {
		return true;
	}
}

// T3 Code のスレッドで動いていれば、通知のタップで統括スレッドを開くリンクを返す。
function t3ThreadLink() {
	const thread = process.env.T3CODE_THREAD_ID;
	if (!thread) return null;
	try {
		const env = fs
			.readFileSync(
				path.join(os.homedir(), ".t3", "userdata", "environment-id"),
				"utf8",
			)
			.trim();
		if (!env) return null;
		return `https://app.t3.codes/threads/${encodeURIComponent(env)}/${encodeURIComponent(thread)}`;
	} catch {
		return null;
	}
}

// ntfy へ送る。日本語をヘッダに載せないよう JSON 形式で POST する。
async function notifyPhone(title, body) {
	const topic = readNtfyTopic();
	if (!topic || !(await phoneEnabled(topic))) return;
	const payload = { topic, title, message: body, tags: ["robot"] };
	const click = t3ThreadLink();
	if (click) payload.click = click;
	await fetch(NTFY_SERVER, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(payload),
		signal: AbortSignal.timeout(NTFY_TIMEOUT_MS),
	}).catch(() => {});
}

// デスクトップ通知を出す。WSL は Windows 側の受信箱へ渡す。
function notifyDesktop(title, body) {
	if (isWsl()) {
		const inbox = findWslInbox();
		if (inbox) dropToInbox(inbox, title, body);
		return;
	}
	const cmd = notifyCommand(title, body);
	if (!cmd) return;
	// Windows ネイティブでは切り離した PowerShell がトーストを出す前に終了するため、完了まで同期で待つ。
	if (process.platform === "win32") {
		spawnSync(cmd[0], cmd[1], {
			stdio: "ignore",
			windowsHide: true,
			timeout: 8000,
		});
		return;
	}
	// 応答を待たずに切り離す（hook の完了を通知の表示時間で遅らせないため）。
	const child = spawn(cmd[0], cmd[1], {
		detached: true,
		stdio: "ignore",
		windowsHide: true,
	});
	child.on("error", () => {});
	child.unref();
}

async function main() {
	let hookInput;
	try {
		hookInput = JSON.parse(fs.readFileSync(0, "utf8"));
	} catch {
		return;
	}
	if (hookInput.agent_id) return;
	// agy は Stop hook の出力に decision を求める。止める判断には関与しない。
	if (isAgyInput(hookInput)) process.stdout.write('{"decision":"stop"}\n');
	const kind = detectStatus(readLastAssistantText(hookInput));
	if (!kind) return;
	const project = path.basename(hookInput.cwd || process.cwd() || os.homedir());
	const title = `${isAgyInput(hookInput) ? "Antigravity" : "Claude Code"} — ${project}`;
	const body = MESSAGES[kind] || `relay 停止: ${kind}`;
	try {
		notifyDesktop(title, body);
	} catch {
		// デスクトップ側の失敗でスマホ通知を止めない。
	}
	await notifyPhone(title, body);
}

module.exports = { detectStatus };

// hook 登録は `node -e "require(...)"` で読み込むため、require.main では起動判定しない。テスト時のみ抑止する。
if (!process.env.RELAY_NOTIFY_NO_RUN) {
	// 通知の失敗でセッションを妨げない。
	main().catch(() => {});
}
