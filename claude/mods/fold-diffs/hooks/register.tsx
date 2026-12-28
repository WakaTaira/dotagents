import type { Register } from "claude-code";

type Hunk = { lines: string[] };
type EditOutput = {
	type?: string;
	content?: string;
	structuredPatch?: Hunk[];
	staged?: boolean;
};

const EDIT_TOOLS = new Set(["Edit", "Write"]);

/** 差分の増減行数を数える。新規作成は差分が空なので、内容の行数を増分とする。 */
function countChanges(output: EditOutput): { added: number; removed: number } {
	const lines = (output.structuredPatch ?? []).flatMap((hunk) => hunk.lines);
	if (lines.length === 0 && output.type === "create") {
		const content = (output.content ?? "").replace(/\n$/, "");
		return {
			added: content === "" ? 0 : content.split("\n").length,
			removed: 0,
		};
	}
	return {
		added: lines.filter((line) => line.startsWith("+")).length,
		removed: lines.filter((line) => line.startsWith("-")).length,
	};
}

export const register: Register = (on) => {
	on("ui.render", { component: "ToolResult" }, async ($, e, next) => {
		const { tool, isErrored, isExpanded, output } = e.props;
		if (!EDIT_TOOLS.has(tool) || isErrored || isExpanded || !output)
			return next(e);
		const edit = output as EditOutput;
		// 保留された編集は、書き込まれていないことを伝える標準の表示を残す
		if (edit.staged) return next(e);
		const { Text } = $.ui.resolve(e);
		const { added, removed } = countChanges(edit);
		return <Text dimColor>{`  ⎿  +${added} -${removed}`}</Text>;
	});

	// シェルでの書き換えに付く差分だけを外し、コマンドの出力は残す
	on("ui.render", { component: "ToolResult" }, async ($, e, next) => {
		const { tool, isExpanded, output } = e.props;
		if (tool !== "Bash" || isExpanded || !output) return next(e);
		const { bashEditDiff, ...rest } = output as Record<string, unknown>;
		return bashEditDiff
			? next({ ...e, props: { ...e.props, output: rest } })
			: next(e);
	});
};
