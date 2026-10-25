/**
 * キー画像の**共通部品**。totalmix と mcu が同じ絵を描くための土台。
 *
 * 本人の指示 (2026-08-06) —「TotalMix 側と体験を大きく変えたくないので、
 * 両方を同様に向上させたい」。**片方だけ直すと必ずずれる**ので、
 * 形の決まりごとはここに 1 つだけ置く。
 *
 * ## 何を置くか
 *
 * **どのプラグインでも同じ意味を持つものだけ。** 色や配色は各プラグインの
 * `theme.ts` に残す (rack は確度で色を決め、totalmix は本体の BMP から実測した
 * 色を使う。揃えるとどちらかが嘘になる)。
 */

/** 盤面のキーは 72px。**viewBox は 2 倍で描く** (@2x に合わせる)。 */
export const SIZE = 144;

/**
 * 読めなくなる下限 (viewBox 基準)。**これを下回る文字を書かない。**
 *
 * **`font-size` は書いた値の半分の px で出る** (viewBox 144 / 実寸 72)。
 * 以前はここを外して、確度の帯もラベルも 4.5〜5.5px で焼いていた。
 *
 * `digit` だけ低いのは、**肩に上げる 1 文字の数字**にしか使わないから。
 * 単独の数字は形が単純なので語より小さくても読めるが、それでも 12 (6px) が限界。
 */
export const MIN = { digit: 12, latin: 14, kanji: 18 } as const;

/** SVG に埋める文字を安全にする。 */
export const esc = (s: string): string =>
	s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** 上下 2 キーで 1 本にするときの分担。 */
export type Half = "single" | "upper" | "lower";

/**
 * 縦長の角丸。**上下で丸みを別々に指定できる。**
 *
 * `rect` の `rx` は 4 隅すべてを丸めるので、**上下 2 キーに分けたフェーダーの
 * 継ぎ目まで丸くなり、1 本ではなく 2 つの錠剤に見える** (以前で本人指摘)。
 * キーの間には物理的な隙間があるので、そこで丸めると断絶が二重になる。
 *
 * 継ぎ目に面する端 — **上キーの下端 / 下キーの上端** — は角を落とす。
 *
 * **同じ誤りが 以前で 3 か所見つかった** (上下 2 キーのトラック / その塗り /
 * 柱の緑・黄・赤の帯)。どれも指摘されるまで気づいていない。
 * **部品を並べて 1 本に見せる絵は、必ず継ぎ目でくびれる。**
 */
export function vRect(
	x: number, y: number, w: number, h: number,
	rTop: number, rBottom: number, attrs: string,
): string {
	if (h <= 0) return "";
	const t = Math.min(rTop, w / 2, h / 2);
	const b = Math.min(rBottom, w / 2, h / 2);
	// 上下で同じなら普通の角丸。**継ぎ目に面する端があるときだけ** path にする。
	if (t === b) {
		return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${t}" ${attrs}/>`;
	}
	const d = [
		`M${x} ${y + t}`,
		t > 0 ? `a${t} ${t} 0 0 1 ${t} ${-t}` : "",
		`h${w - 2 * t}`,
		t > 0 ? `a${t} ${t} 0 0 1 ${t} ${t}` : "",
		`V${y + h - b}`,
		b > 0 ? `a${b} ${b} 0 0 1 ${-b} ${b}` : "",
		`h${-(w - 2 * b)}`,
		b > 0 ? `a${b} ${b} 0 0 1 ${-b} ${-b}` : "",
		"Z",
	].filter(Boolean).join("");
	return `<path d="${d}" ${attrs}/>`;
}

/** その端が継ぎ目に面しているか。面していれば丸めない。 */
export function jointRadius(half: Half, r: number): { top: number; bottom: number } {
	return {
		top: half === "lower" ? 0 : r,
		bottom: half === "upper" ? 0 : r,
	};
}

// ---------------------------------------------------------------- 柱の寸法

/**
 * 柱の上下。**文字の帯の外**まで使う。
 *
 * 以前は柱をトラックの脇に収めていて、単独キーで 36px しかなかった。
 * 帯の外へ出すと 64px、上下 2 枚なら 128px になる。**幅は増やせないが
 * 高さは只で増やせる** — 72px のキーで文字と場所を取り合うのは横方向だから。
 */
export const METER_TOP = 8;
export const METER_BOTTOM = SIZE - 8;
export const METER_WIDTH = 12;
/** 柱と目盛りが占める幅。文字とトラックはこのぶん逃げる。 */
export const METER_GUTTER = 30;

/**
 * 柱の中の高さ → y 座標。**上端に丸める** (= @2x の 1px)。
 *
 * 丸めないと浮動小数が毎フレーム変わり、`paint()` が「別の絵」と見なして
 * 25 fps ぶん送り続けることになる (以前の轍)。
 */
export function meterY(ratio: number, top: number, bottom: number): number {
	const clamped = Math.min(Math.max(ratio, 0), 1);
	return Math.round(bottom - (bottom - top) * clamped);
}

/**
 * この 1 枚が受け持つ範囲か。
 *
 * **端に丸める座標変換は、範囲外を全部端へ積む。** 以前では目盛りとピーク
 * ホールドの線が上キーの下端に 3 つ重なって団子になった。**`meterY` に渡す前に
 * ここで弾く。**
 */
export function inRange(ratio: number, from: number, span: number): boolean {
	return ratio >= from - 1e-6 && ratio <= from + span + 1e-6;
}

/** 上下 2 キーでの受け持ち範囲。単独キーは全域。 */
export function halfRange(half: Half): { from: number; span: number } {
	if (half === "upper") return { from: 0.5, span: 0.5 };
	if (half === "lower") return { from: 0, span: 0.5 };
	return { from: 0, span: 1 };
}
