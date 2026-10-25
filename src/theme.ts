/**
 * キーの配色。実体は `config.json` にあり、ここは引き当てるだけ (→ `config.ts`)。
 *
 * Stream Deck のキーは**黒に近い筐体に 72x72 で表示される**ため、彩度を上げるより
 * 明度を確保した方が読みやすい。原色は小さい面積だと潰れて見えるので、
 * 文字と拍の色はどれも白を混ぜて淡くしてある。
 *
 * **文字と背景でパレットを分けている。** 背景に同じ明るさの色を使うと
 * コントラストが失われて何も読めなくなるため、背景は明度を落とした別の一覧から選ぶ。
 */

import { type Click, config, type Swatch } from "./config";

export function themes(): Record<string, Swatch> {
	return config().themes;
}

export function backgrounds(): Record<string, Swatch> {
	return config().backgrounds;
}

export function themeNames(): string[] {
	return Object.keys(config().themes);
}

export function backgroundNames(): string[] {
	return Object.keys(config().backgrounds);
}

export function clickNames(): string[] {
	return Object.keys(config().clicks);
}

/** 設定値から音色を引く。未知の値でも落とさず既定に倒す (色と同じ扱い)。 */
export function clickOf(name: unknown): Click {
	const { clicks, defaultClick } = config();
	if (typeof name === "string" && clicks[name]) {
		return clicks[name];
	}
	return clicks[defaultClick] ?? Object.values(clicks)[0];
}

/** 設定値から文字・拍の色を引く。未知の値でも落とさず既定に倒す。 */
export function themeColor(name: unknown): string {
	const { themes: palette, defaultTheme } = config();
	if (typeof name === "string" && palette[name]) {
		return palette[name].hex;
	}
	return palette[defaultTheme]?.hex ?? Object.values(palette)[0].hex;
}

export function backgroundColor(name: unknown): string {
	const { backgrounds: palette, defaultBackground } = config();
	if (typeof name === "string" && palette[name]) {
		return palette[name].hex;
	}
	return palette[defaultBackground]?.hex ?? Object.values(palette)[0].hex;
}

/**
 * 外枠は**文字と同じ色**で描く。枠だけ別の色を選べるようにすると、
 * 1 キーに 3 色が乗って小さい画面では散らかる。ここは有無だけを設定する。
 */
export function showFrame(value: unknown): boolean {
	return value === true || value === "on" || value === "true";
}

/** キー 1 つぶんの見た目の指定。設定から素直に受け取る。 */
export type KeyStyle = {
	/** 文字・拍・枠に使う色。 */
	color?: unknown;
	/** 外枠を出すか。 */
	frame?: unknown;
	background?: unknown;
};
