// モデルの対応表と、実装役からレビュアーを機械的に選ぶ規則。
// 規則: レビュアーは「実装役と別のベンダー」から選ぶ。Gemini 側は週間枠の消費を抑えるため Neon を既定とし、
// 統括者が重い項目（task.json の heavy）と判断したときだけ Carbon を先頭にする。
// 使えないときは同じ別ベンダーの次へ落とし、別ベンダーが尽きたときに限って同じベンダーへ落とす（台帳と結果に必ず記録する）。

export type Vendor = "claude" | "gemini";

/** ベンダーごとのモデル一覧。先頭がそのベンダーの最上位。 */
export const VENDORS: Record<Vendor, readonly string[]> = {
	claude: ["fable", "opus", "sonnet", "haiku"],
	gemini: ["carbon", "neon", "helium"],
};

/**
 * 論理名から、各 CLI の `--model` に渡す値への対応。
 * - Claude: 版を固定しないエイリアスを渡し、最新版への追従を CLI に任せる
 * - agy: 版なしのエイリアスを受け付けないため、`agy models` に出る ID を書く（改版時は手で更新する）
 */
const MODEL_IDS: Record<string, string> = {
	fable: "fable",
	opus: "opus",
	sonnet: "sonnet",
	haiku: "haiku",
	carbon: "gemini-4-carbon-high",
	neon: "gemini-4-neon-high",
	helium: "gemini-helium-high",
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

/** 郵便係が自動で選ぶ役。heavyReview は統括者が重い項目と判断したタスクのレビュー。 */
export type Role = "review" | "heavyReview" | "acceptance";

/**
 * 役ごとに使うモデルの順。ベンダーごとに 2 つまでで、それより下には落とさない。
 * - review: 既定のレビュー。Claude 側は最上位から（Fable → Opus）、Gemini 側は週間枠を守るため Neon → Carbon
 * - heavyReview: 設計書だけでは不安な項目・設計が重い項目のレビュー。両ベンダーとも最上位から（Fable / Carbon → Opus / Neon）
 * - acceptance: 1 回書くだけなので中上位から、最上位は予備（Opus / Neon → Fable / Carbon）
 */
const CHAINS: Record<Role, Record<Vendor, readonly string[]>> = {
	review: { claude: ["fable", "opus"], gemini: ["neon", "carbon"] },
	heavyReview: { claude: ["fable", "opus"], gemini: ["carbon", "neon"] },
	acceptance: { claude: ["opus", "fable"], gemini: ["neon", "carbon"] },
};

/** タスクの重さから、レビューに使う役を返す。 */
export function reviewRole(heavy: boolean): Role {
	return heavy ? "heavyReview" : "review";
}

/**
 * 役の候補を優先順に返す。
 * 1. 別ベンダーの 2 つ（例: Fable がクォータ切れなら Opus）
 * 2. 別ベンダーが尽きたときだけ、同じベンダーの 2 つから実装役自身を除いたもの（例: Neon の実装を Carbon が見る）
 */
export function candidatesFor(role: Role, implementer: string): string[] {
	const own = vendorOf(implementer);
	const others = (Object.keys(VENDORS) as Vendor[]).filter((v) => v !== own);
	if (others.length === 0) throw new Error(`別ベンダーが無い: ${implementer}`);
	const chain = CHAINS[role];
	const cross = others.flatMap((v) => [...chain[v]]);
	const same = chain[own].filter((m) => m !== implementer);
	return [...cross, ...same];
}

/** 使えないモデルを除いた中で、役の最優先を選ぶ。 */
export function pickFor(
	role: Role,
	implementer: string,
	unavailable: ReadonlySet<string> = new Set(),
): string {
	const pick = candidatesFor(role, implementer).find(
		(m) => !unavailable.has(m),
	);
	if (!pick)
		throw new Error(
			`使える ${role} 役が残っていない（実装役: ${implementer}）`,
		);
	return pick;
}

export function reviewerCandidates(
	implementer: string,
	heavy = false,
): string[] {
	return candidatesFor(reviewRole(heavy), implementer);
}

/** 2 つのモデルが同じベンダーか。 */
export function sameVendor(a: string, b: string): boolean {
	return vendorOf(a) === vendorOf(b);
}

/** 使えないモデルを除いた中で、最優先のレビュアーを選ぶ。 */
export function pickReviewer(
	implementer: string,
	unavailable: ReadonlySet<string> = new Set(),
	heavy = false,
): string {
	return pickFor(reviewRole(heavy), implementer, unavailable);
}
