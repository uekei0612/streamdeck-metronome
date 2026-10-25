/**
 * 長押し判定。
 *
 * Stream Deck の SDK は長押しイベントを持たないので、**押下でタイマーを仕掛けて
 * 閾値に届いた時点で撃つ**。タップキーとプリセットキーで同じ判定が
 * 要るため共通化した。
 *
 * 以前は `onKeyDown` の時刻を控えて `onKeyUp` で経過時間を見ていた。書くのは
 * 簡単だが**指を離すまで何も起きない**ので、押している側からは「効いたのか、
 * 閾値に届いていないのか」が分からず、確かめる方法が**離すことしかない**。
 * totalmix の `hold.ts` (`beginConfirm`) が先に同じ形にしてある。
 */

import { config } from "./config";

export const longPressMs = (): number => config().longPressMs;

type Press = {
	timer: ReturnType<typeof setTimeout>;
	/** 閾値に届いて撃ったか。**離したときの処理を打ち切るために要る。** */
	fired: boolean;
};

const pressing = new Map<string, Press>();

/**
 * 押した。**閾値に届いた時点で `onLong` を撃つ。離すのを待たない。**
 *
 * 撃つのは 1 回だけ。押しっぱなしにしても繰り返さない (繰り返しが要るキー —
 * 増減・音量 — は自前のタイマーを持っている)。
 */
export function beginPress(
	id: string,
	onLong: () => void,
	thresholdMs = longPressMs(),
): void {
	// 前の押下が残っていたら捨てる。`onKeyUp` を取りこぼしても引きずらない。
	forget(id);
	const press: Press = {
		fired: false,
		timer: setTimeout(() => {
			press.fired = true;
			onLong();
		}, thresholdMs),
	};
	pressing.set(id, press);
}

/**
 * 離した。**長押しとして撃ち終わっていれば true。**
 *
 * 短押しの処理を `onKeyUp` に持つキー (プリセットの切り替え) は、true のときに
 * 何もしないこと。でないと**長押しと短押しが両方効く**。
 */
export function endPress(id: string): boolean {
	const press = pressing.get(id);
	pressing.delete(id);
	if (press === undefined) {
		return false;
	}
	clearTimeout(press.timer);
	return press.fired;
}

/**
 * キーが消えた。**撃たずに忘れる。**
 *
 * 控えを持つだけだった頃は呼ばなくても実害が無かったが、**タイマーになると
 * 話が変わる** — 押したままページを移ると、消えたキーのために停止が飛ぶ。
 */
export function forget(id: string): void {
	const press = pressing.get(id);
	if (press === undefined) {
		return;
	}
	clearTimeout(press.timer);
	pressing.delete(id);
}

/** テスト用。仕掛かりのタイマーを次のテストへ持ち越さない。 */
export function forgetAllPresses(): void {
	for (const id of [...pressing.keys()]) {
		forget(id);
	}
}
