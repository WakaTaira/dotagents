// 試験用の偽の rex。LLM を使わず、手紙を受け取ると決めた時間のあとに返事のファイルを書く。
// `bun fake-rex.ts <状態の置き場所> <rex の引数...>` で動き、events のプロセスがエージェント役を兼ねる。
import {
	appendFileSync,
	existsSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";

/** 振る舞いの設定（behavior.json）。blocked に挙げたモデル ID は許可画面で止まる。 */
export interface Behavior {
	delayMs: number;
	blocked: string[];
}

const [root, command, ...args] = process.argv.slice(2);
const inbox = join(root, "inbox.jsonl");
const sessionFile = join(root, "session");
const behavior = JSON.parse(
	readFileSync(join(root, "behavior.json"), "utf8"),
) as Behavior;

function optionValue(name: string): string {
	return args[args.indexOf(name) + 1];
}

/** ブロック ID にモデル名を埋め込み、あとから振る舞いを引けるようにする。 */
function newBlock(): string {
	return `${optionValue("--model")}#${crypto.randomUUID()}`;
}

function emit(block: string, record: Record<string, string>): void {
	const inner = {
		block_id: block,
		name: "program_status_changed",
		payload: { id: "", record },
	};
	console.log(
		JSON.stringify({
			payload: { event: { type: "block_event", payload: inner } },
		}),
	);
}

async function act(block: string, text: string): Promise<void> {
	emit(block, { state: "working" });
	if (behavior.blocked.includes(block.split("#")[0])) {
		emit(block, {
			state: "blocked",
			kind: "permission",
			msg: "Approve ReadFile",
		});
		return;
	}
	await Bun.sleep(behavior.delayMs);
	const out = text.match(/Write your result to (\S+)\. Then/)?.[1];
	if (out)
		writeFileSync(
			out,
			out.includes("review-")
				? '```json\n{"verdicts":[],"findings":[]}\n```\n'
				: "implemented\n",
		);
	emit(block, { state: "done" });
}

async function serveEvents(): Promise<void> {
	let seen = 0;
	for (;;) {
		const lines = existsSync(inbox)
			? readFileSync(inbox, "utf8").split("\n").filter(Boolean)
			: [];
		for (const line of lines.slice(seen)) {
			const { block, text, session } = JSON.parse(line);
			if (session === optionValue("-s")) void act(block, text);
		}
		seen = lines.length;
		await Bun.sleep(20);
	}
}

switch (command) {
	case "ls": {
		const sessions = existsSync(sessionFile)
			? [JSON.parse(readFileSync(sessionFile, "utf8"))]
			: [];
		console.log(JSON.stringify({ sessions }));
		break;
	}
	case "new": {
		const session = { session_id: crypto.randomUUID(), label: args[0] };
		writeFileSync(sessionFile, JSON.stringify(session));
		console.log(
			JSON.stringify({
				...session,
				initial_windows: [{ window_id: "w", block_ids: [newBlock()] }],
			}),
		);
		break;
	}
	case "run":
		console.log(JSON.stringify({ window_id: "w", block_ids: [newBlock()] }));
		break;
	case "send": {
		const session = JSON.parse(readFileSync(sessionFile, "utf8")).session_id;
		const line = { session, block: optionValue("-b"), text: args.at(-1) };
		appendFileSync(inbox, `${JSON.stringify(line)}\n`);
		break;
	}
	case "capture":
		console.log("? for shortcuts\nAllow access to this file?");
		break;
	case "kill":
		rmSync(sessionFile, { force: true });
		break;
	case "events":
		await serveEvents();
		break;
}
