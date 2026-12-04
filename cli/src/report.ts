// 変更・警告の出力と件数の集計を担う。

/** 処理を続けられない異常。終了コード 1 で止める。 */
export class FatalError extends Error {}

/** 変更と警告を 1 行ずつ出し、件数を数える。 */
export class Reporter {
	changes = 0;
	warnings = 0;

	/** 変更を標準出力に 1 行出す。 */
	change(message: string): void {
		this.changes++;
		console.log(message);
	}

	/** 警告を標準エラーに 1 行出す。秘密の値を含めてはならない。 */
	warn(message: string): void {
		this.warnings++;
		console.error(`WARN: ${message}`);
	}

	/** 集計行。 */
	summary(): string {
		return `dotagents sync: 変更 ${this.changes} 件 / 警告 ${this.warnings} 件`;
	}
}
