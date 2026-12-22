// 進捗の出力。標準エラーに加え、指定があればファイルにも残す。
import { appendFileSync } from "node:fs";

let logFile: string | null = null;

/** 進捗の写しを残すファイルを決める。null なら標準エラーだけに出す。 */
export function setLogFile(path: string | null): void {
	logFile = path;
}

export function log(message: string): void {
	const line = `[relay ${new Date().toLocaleTimeString("ja-JP")}] ${message}`;
	console.error(line);
	if (logFile) appendFileSync(logFile, `${line}\n`);
}
