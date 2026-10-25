import {
	action,
	DidReceiveSettingsEvent,
	KeyDownEvent,
	KeyUpEvent,
	SingletonAction,
	WillAppearEvent,
	WillDisappearEvent,
} from "@elgato/streamdeck";

import { metronome } from "../metronome";
import { styleOf } from "../style";
import type { KeyStyle } from "../theme";
import { forgetPaint, paint } from "../paint";
import { beginPress, endPress, forget } from "../press";
import { keyImage } from "../render";

export type TapSettings = {
	/** 平均を取るタップ数。 */
	tapWindow?: number;
	/** この秒数だけ間が空いたらタップ列を捨てる。0 で無効。 */
	resetAfter?: number;
	/** 前景色 (theme.ts の名前)。 */
	color?: string;
	/** 外枠の色。未設定なら枠なし。 */
	frame?: string;
	/** 背景色。 */
	background?: string;
};

/**
 * タップテンポ。押すたびにテンポを引き直し、長押しで停止する。
 *
 * テンポの計算も拍の進行も {@link metronome} が持つ。ここは入力を渡して
 * 通知された状態を描くだけで、増減キー・プリセットキーと**同じメトロノームを共有**する。
 */
@action({ UUID: "com.uenokei.metronome.tap" })
export class TapMetronome extends SingletonAction<TapSettings> {
	/**
	 * キーごとの色。購読のクロージャに閉じ込めると設定変更が反映されないので、
	 * ここで持って都度読む。
	 */
	readonly #style = new Map<string, KeyStyle>();

	override onWillAppear(ev: WillAppearEvent<TapSettings>): void {
		const id = ev.action.id;
		this.#style.set(id, styleOf(ev.payload.settings));
		metronome.subscribe(id, ({ kind, bpm }) => {
			paint(id, ev.action, keyImage(kind, bpm, this.#style.get(id)));
		});
	}

	override onWillDisappear(ev: WillDisappearEvent<TapSettings>): void {
		metronome.unsubscribe(ev.action.id);
		forgetPaint(ev.action.id);
		this.#style.delete(ev.action.id);
		// **押したままページを移られても撃たない**。控えを持つだけの
		// 頃は要らなかったが、タイマーになると消えたキーのために停止が飛ぶ。
		forget(ev.action.id);
	}

	/** 色の変更を拍を待たずに反映する。タップ固有の設定は次のタップから効く。 */
	override onDidReceiveSettings(ev: DidReceiveSettingsEvent<TapSettings>): void {
		const id = ev.action.id;
		this.#style.set(id, styleOf(ev.payload.settings));
		const { kind, bpm } = metronome.state;
		paint(id, ev.action, keyImage(kind, bpm, styleOf(ev.payload.settings)));
	}

	override onKeyDown(ev: KeyDownEvent<TapSettings>): void {
		// **長押しは離すのを待たずに効く**。押したまま閾値に届いた
		// ところで止まる。この 1 押しで入ったタップは、止まった時点で数えごと捨てられる。
		beginPress(ev.action.id, () => metronome.stop());
		const { tapWindow, resetAfter } = ev.payload.settings;
		metronome.tap(tapWindow ?? 8, resetAfter ?? 3);
	}

	override onKeyUp(ev: KeyUpEvent<TapSettings>): void {
		// 撃ち終わっていれば既に止まっている。ここですることは無い。
		endPress(ev.action.id);
	}
}
