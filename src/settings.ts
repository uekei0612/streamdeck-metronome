/**
 * Property Inspector から届く設定値の正規化。
 *
 * **sdpi-components の値は文字列で来る。** `<option value="1">` はそのまま `"1"` として
 * 設定に入るため、数値として扱う前に必ず通すこと。
 *
 * これを怠ると `base + delta` が `120 + "1" = "1201"` のように**文字列連結**になり、
 * テンポが跳ね上がる。実際にこれで 400 BPM に張り付いた。
 */

import type { Half } from "./shared/art";

export function num(value: unknown, fallback: number): number {
	if (typeof value === "number" && Number.isFinite(value)) {
		return value;
	}
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		if (Number.isFinite(parsed)) {
			return parsed;
		}
	}
	return fallback;
}

/** 上下 2 キーで 1 本にするときの分担。知らない値は単独キーに倒す (色と同じ扱い)。 */
export function halfOf(value: unknown): Half {
	return value === "upper" || value === "lower" ? value : "single";
}

/**
 * 音量フェーダー 1 回ぶんの増減 (%)。
 *
 * **上下 2 キーでは符号を設定に持たせない。** 「下げる」を選んだうえに `-5` を
 * 入れると上がってしまう。向きはキーの役割が決めるので、値の符号は捨てる。
 * 単独キーのときだけ符号を活かす (増減キーの `delta` と同じ扱い)。
 */
export function volumeStepOf(settings: { step?: unknown; half?: unknown }): number {
	const raw = num(settings.step, 5);
	const half = halfOf(settings.half);
	if (half === "upper") return Math.abs(raw);
	if (half === "lower") return -Math.abs(raw);
	return raw;
}

/** チェックボックスも `"true"` / `"false"` の文字列で来ることがある。 */
export function bool(value: unknown, fallback: boolean): boolean {
	if (typeof value === "boolean") {
		return value;
	}
	if (typeof value === "string") {
		if (value === "true") return true;
		if (value === "false") return false;
	}
	return fallback;
}
