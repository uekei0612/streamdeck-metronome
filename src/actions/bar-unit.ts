import {
	action,
	DidReceiveSettingsEvent,
	KeyDownEvent,
	SingletonAction,
	WillAppearEvent,
	WillDisappearEvent,
} from "@elgato/streamdeck";

import { metronome } from "../metronome";
import { styleOf } from "../style";
import type { KeyStyle } from "../theme";
import { forgetPaint, paint } from "../paint";
import { barImage } from "../render";

export type BarSettings = {
	/** 前景色 (theme.ts の名前)。 */
	color?: string;
	/** 外枠の色。未設定なら枠なし。 */
	frame?: string;
	/** 背景色。 */
	background?: string;
};

/**
 * 「小節」の入切キー。
 *
 * 押すたびに**小節の頭を別のトーンにするか**が入切する。切ると 1 拍目は
 * 無音ではなく**拍の音**になり、アクセントの無い均一な刻みになる
 * (→ `units.ts`)。
 *
 * **設定画面のチェックボックスと同じ 1 つの値**を触る。全キー共通なので、
 * 盤面に 2 枚置いても、設定画面から変えても、どれも同じ状態を出す。
 *
 * **単位を選ぶ欄は置かない。** 拍やディビジョンまで 1 つのキーに畳むと、
 * 設定を開くまで何のキーか分からなくなる。盤面のキーは押す前に分かるのが値打ち。
 */
@action({ UUID: "com.uenokei.metronome.bar" })
export class BarUnit extends SingletonAction<BarSettings> {
	/**
	 * キーごとの色。購読のクロージャに閉じ込めると設定変更が反映されないので、
	 * ここで持って都度読む (他のキーと同じ形)。
	 */
	readonly #style = new Map<string, KeyStyle>();

	override onWillAppear(ev: WillAppearEvent<BarSettings>): void {
		const id = ev.action.id;
		this.#style.set(id, styleOf(ev.payload.settings));
		metronome.subscribe(id, ({ kind, bar }) => {
			paint(id, ev.action, barImage(kind, bar, this.#style.get(id)));
		});
	}

	override onWillDisappear(ev: WillDisappearEvent<BarSettings>): void {
		metronome.unsubscribe(ev.action.id);
		forgetPaint(ev.action.id);
		this.#style.delete(ev.action.id);
	}

	/** 色の変更を拍を待たずに反映する。 */
	override onDidReceiveSettings(ev: DidReceiveSettingsEvent<BarSettings>): void {
		const id = ev.action.id;
		this.#style.set(id, styleOf(ev.payload.settings));
		const { kind, bar } = metronome.state;
		paint(id, ev.action, barImage(kind, bar, this.#style.get(id)));
	}

	/**
	 * 押した瞬間に入切する。**描き直しは購読から来る** — コアが `#emit()` するので、
	 * ここで描くと同じ絵を 2 度作ることになる (`paint` が握り潰すが無駄)。
	 */
	override onKeyDown(_ev: KeyDownEvent<BarSettings>): void {
		metronome.toggleBar();
	}
}
