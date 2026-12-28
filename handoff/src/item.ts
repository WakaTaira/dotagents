// 会話の 1 項目と、読み取り結果の形。各 AI の会話記録はこの形にそろえてから選別へ渡す。

export type Agent = "claude" | "codex" | "agy";

export const AGENTS: readonly Agent[] = ["claude", "codex", "agy"];

export type ItemKind =
	| "user_message"
	| "assistant_message"
	| "command_execution"
	| "file_change"
	| "dynamic_tool";

export interface Item {
	/** 元の記録の行番号（例: L120）。省いた項目を後から読み直すときの目印になる。 */
	id: string;
	kind: ItemKind;
	text: string;
}

export interface Transcript {
	items: Item[];
	/** 最後のターンが終わっていないとき true。 */
	busy: boolean;
}

// biome-ignore lint/suspicious/noExplicitAny: 会話記録は各 CLI の非公開の形式で、型の定義が無い。
export type Row = Record<string, any>;

/** 1 行 1 件の JSON を読む。書きかけの行は飛ばす。 */
export function* parseLines(
	text: string,
): Generator<{ line: number; row: Row }> {
	let line = 0;
	for (const raw of text.split("\n")) {
		line++;
		if (!raw.trim()) continue;
		try {
			yield { line, row: JSON.parse(raw) };
		} catch {}
	}
}

const OUTPUT_CHARS = 2_000;

/** コマンドの項目を作る。結論は末尾に出るため、長い出力は末尾だけを残す。 */
export function commandText(
	input: string,
	exitCode: number | undefined,
	output: string,
): string {
	const tail =
		output.length <= OUTPUT_CHARS
			? output
			: `[truncated]\n${output.slice(-OUTPUT_CHARS).toWellFormed()}`;
	return `Command: ${input}\nExit code: ${exitCode ?? "unknown"}\n${tail}`;
}

export function toolText(name: string): string {
	return `Tool call: ${name} (arguments and result not included)`;
}

export function fileText(paths: string[]): string {
	return `File change: ${paths.join(", ")}`;
}
