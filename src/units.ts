/**
 * 拍の単位 — **小節 / グループ / 拍 / ディビジョン**。
 *
 * 名前は Logic の画面から取った (`ja.lproj/QuickHelp.plist` の `SET_Metronome_07`〜`17`)。
 * グループは Logic では拍子 (複合拍子・混合拍子) から決まるが、こちらに拍子の編集は
 * 無いので**区切りかたを書いてもらう** (`3+2+2`)。
 *
 * ここは**純関数だけ**。同じ引き当てを 3 か所で書くと、絵に出ている拍と鳴っている
 * 拍が食い違う (totalmix 以前で踏んだ型)。**エンジンに送るビットも、キーを光らせる
 * 種類も、ここから出す。**
 */

import type { BeatKind } from "./metronome";

/** エンジン側の上限と揃える (`native/click-engine.c`)。 */
export const MAX_BEATS_PER_BAR = 16;
export const MAX_DIVISION = 8;

/** 音を鳴らすかどうかを別に持つ単位。グループとディビジョンは中身の有無で決まる。 */
export type Units = {
	/** 小節の頭を鳴らすか。切ると 1 拍目は**無音ではなく拍の音**になる。 */
	bar: boolean;
	/** 拍を鳴らすか。切ると小節とグループの頭だけが鳴る。 */
	beat: boolean;
};

/**
 * 区切りかたの解釈。`"3+2+2"` → `[3, 2, 2]`。
 *
 * 空・0 以下・数字でないものは落とす。**全部落ちたら空**を返す
 * (グループが無い、と読む)。区切りは `+` のほか空白・読点・カンマも受ける —
 * 手で書く欄なので、書き方の違いで黙って鳴らないのが一番困る。
 */
export function parseGrouping(value: unknown): number[] {
	if (typeof value !== "string") {
		// 数字ひとつを渡されることもある (設定画面は文字列で来るが、既定値は数値)。
		return typeof value === "number" && Number.isFinite(value) && value >= 1
			? [Math.min(Math.trunc(value), MAX_BEATS_PER_BAR)]
			: [];
	}
	return value
		.split(/[^0-9]+/)
		.map((part) => Number(part))
		.filter((n) => Number.isFinite(n) && n >= 1)
		.map((n) => Math.min(Math.trunc(n), MAX_BEATS_PER_BAR))
		.slice(0, MAX_BEATS_PER_BAR);
}

/**
 * グループが始まる拍のビット (0 起点)。**1 拍目は常にグループの頭**。
 *
 * **足りなければ繰り返す。** `3` だけ書いたら 3 拍ごと。`3+2+2` を 14 拍の小節に
 * 書いたら 0,3,5,7,10,12。**余りは切り上げない** — 最後のグループが短くなるだけ。
 *
 * 区切りが無ければ 0 (= グループを鳴らさない)。
 */
export function groupMask(grouping: number[], beatsPerBar: number): number {
	if (grouping.length === 0 || beatsPerBar < 2) {
		return 0;
	}
	let mask = 0;
	let beat = 0;
	for (let i = 0; beat < beatsPerBar && i < MAX_BEATS_PER_BAR * 2; i += 1) {
		mask |= 1 << beat;
		beat += grouping[i % grouping.length];
	}
	return mask;
}

/** ディビジョンの分割数。`1` は「なし」。 */
export function divisionOf(value: unknown): number {
	const n = typeof value === "string" ? Number(value) : value;
	if (typeof n !== "number" || !Number.isFinite(n)) {
		return 1;
	}
	return Math.min(Math.max(Math.trunc(n), 1), MAX_DIVISION);
}

/**
 * その拍がどの単位か。**エンジンの音とは別で、こちらは絵の話。**
 *
 * 鳴らす単位を切っていても光りかたは変えない — 光は「今どこか」を読むためのもの
 * なので、`裏拍だけ` でも表拍で光らせていたのと同じ判断
 * (`native/click-engine.c` 側は切った単位を下へ譲る)。
 *
 * @param beatInBar 小節の中の位置 (0 起点)
 */
export function beatKindAt(beatInBar: number, mask: number, beatsPerBar: number): BeatKind {
	if (beatsPerBar > 1 && beatInBar === 0) {
		return "accent";
	}
	return (mask & (1 << beatInBar)) !== 0 ? "group" : "beat";
}
