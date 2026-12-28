// 引き継ぎの保存と、引き継ぎを重ねたときの会話のつなぎ直し。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Item } from "./item";
import { renderHandoff } from "./select";

/** 引き継ぎの連なり全体。項目の ID は「記録の番号:行番号」（例: 2:L120）になる。 */
export interface Conversation {
	/** 会話記録のパス。古い順。 */
	sources: string[];
	items: Item[];
}

interface Saved extends Conversation {
	request: string;
}

export const promptFor = (path: string) =>
	`${path} を最後まで読み、末尾の「新しい依頼」に従うこと`;

const PROMPT = /^(\S.*\/handoff\/\d+)\.md を最後まで読み、/;

/** 会話の始まりが引き継ぎなら、その前の会話を前につなぐ。 */
export function connect(source: string, items: Item[]): Conversation {
	const start = items.findIndex((i) => i.kind === "user_message");
	const base = items[start]?.text.trim().match(PROMPT)?.[1];
	const saved = base ? load(`${base}.json`) : null;
	const sources = [...(saved?.sources ?? []), source];
	const own = items.map((i) => ({ ...i, id: `${sources.length}:${i.id}` }));
	if (!saved) return { sources, items: own };
	// 起動時の定型文は、そのとき渡した依頼に置き換える。
	const request = saved.request ? [{ ...own[start], text: saved.request }] : [];
	return {
		sources,
		items: [...saved.items, ...request, ...own.slice(start + 1)],
	};
}

function load(path: string): Saved | null {
	return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
}

/** 相手に読ませる文書と、次の引き継ぎに使う全項目を、本人だけが読める場所へ書く。 */
export function save(conversation: Conversation, request: string): string {
	const dir = join(homedir(), ".local", "state", "handoff");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const stamp = new Date().toISOString().replace(/\D/g, "");
	const base = join(dir, stamp).replaceAll("\\", "/");
	const saved: Saved = { ...conversation, request };
	writeFileSync(`${base}.json`, JSON.stringify(saved), { mode: 0o600 });
	writeFileSync(`${base}.md`, renderHandoff(conversation, request), {
		mode: 0o600,
	});
	return `${base}.md`;
}
