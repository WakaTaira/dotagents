// モデルの対応表と、実装役からレビュアーを機械的に選ぶ規則。
// 規則: レビュアーは「実装役と別のベンダーの最上位モデル」。使えないときは同じ別ベンダーの次へ落とす。

export type Vendor = "claude" | "gemini";

/** ベンダーごとのモデル一覧。先頭がそのベンダーの最上位で、レビュアーに使う。 */
export const VENDORS: Record<Vendor, readonly string[]> = {
	claude: ["fable", "opus", "sonnet", "haiku"],
	gemini: ["carbon", "neon", "hydrogen"],
};

/** 論理名から、各 CLI の `--model` に渡す実際の ID への対応。 */
const MODEL_IDS: Record<string, string> = {
	fable: "claude-fable-5-2",
	opus: "claude-opus-5-5",
	sonnet: "claude-sonnet-5-5",
	haiku: "claude-haiku-5-5",
	carbon: "gemini-4-carbon-high",
	neon: "gemini-4-neon-high",
	hydrogen: "gemini-4-hydrogen-high",
};

/** モデルの所属ベンダーを返す。一覧に無いモデルは推測せずエラーにする。 */
export function vendorOf(model: string): Vendor {
	for (const [vendor, models] of Object.entries(VENDORS)) {
		if (models.includes(model)) return vendor as Vendor;
	}
	throw new Error(
		`一覧に無いモデル: ${model}（使えるのは ${allModels().join(", ")}）`,
	);
}

/** 一覧にあるすべてのモデル名。 */
export function allModels(): string[] {
	return Object.values(VENDORS).flat();
}

/** CLI に渡すモデル ID。 */
export function modelId(model: string): string {
	vendorOf(model);
	const id = MODEL_IDS[model];
	if (!id) throw new Error(`モデル ID が未定義: ${model}`);
	return id;
}

/** レビュアー候補を優先順に返す。実装役と同じベンダーは含めない。 */
export function reviewerCandidates(implementer: string): string[] {
	const own = vendorOf(implementer);
	const others = (Object.keys(VENDORS) as Vendor[]).filter((v) => v !== own);
	if (others.length === 0) throw new Error(`別ベンダーが無い: ${implementer}`);
	return others.flatMap((v) => [...VENDORS[v]]);
}

/** 使えないモデルを除いた中で、最優先のレビュアーを選ぶ。 */
export function pickReviewer(
	implementer: string,
	unavailable: ReadonlySet<string> = new Set(),
): string {
	const pick = reviewerCandidates(implementer).find((m) => !unavailable.has(m));
	if (!pick)
		throw new Error(`使えるレビュアーが残っていない（実装役: ${implementer}）`);
	return pick;
}
