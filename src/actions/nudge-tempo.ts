import {
	action,
	DidReceiveSettingsEvent,
	KeyDownEvent,
	KeyUpEvent,
	SingletonAction,
	WillAppearEvent,
	WillDisappearEvent,
} from "@elgato/streamdeck";

import { config } from "../config";
import { metronome } from "../metronome";
import { styleOf } from "../style";
import type { KeyStyle } from "../theme";
import { forgetPaint, paint } from "../paint";
import { forget } from "../press";
import { nudgeImage } from "../render";
import { bool, num } from "../settings";


export type NudgeSettings = {
	/** 1 回の押下で動かす量。負なら減る。 */
	delta?: number;
	/** 前景色 (theme.ts の名前)。 */
	color?: string;
	/** 外枠の色。未設定なら枠なし。 */
	frame?: string;
	/** 背景色。 */
	background?: string;
	/**
	 * 現在 BPM を出すか。**既定は出さない。**
	 * 増減キーは何個も並べるので、その全部に同じ数字が出ると盤面がうるさい。
	 */
	showBpm?: boolean;
};

/**
 * テンポ増減キー。`+1` / `-1` / `+5` などを別々のキーに置いて使う。
 *
 * テンポを変えても**拍の位相は保たれる**ので音は途切れない (→ `metronome.ts` の
 * `#applyTempo`)。停止中に押した場合は 120 BPM から始まる。
 */
@action({ UUID: "com.uenokei.metronome.nudge" })
export class NudgeTempo extends SingletonAction<NudgeSettings> {
	readonly #repeat = new Map<string, ReturnType<typeof setTimeout>>();
	/**
	 * キーごとの増減量。
	 *
	 * 購読のクロージャに閉じ込めると設定変更が反映されないため、ここで持って
	 * 都度読む。`onDidReceiveSettings` で更新し、その場で描き直す。
	 */
	readonly #delta = new Map<string, number>();
	readonly #style = new Map<string, KeyStyle>();
	readonly #showBpm = new Map<string, boolean>();

	override onWillAppear(ev: WillAppearEvent<NudgeSettings>): void {
		const id = ev.action.id;
		this.#delta.set(id, num(ev.payload.settings.delta, 1));
		this.#style.set(id, styleOf(ev.payload.settings));
		this.#showBpm.set(id, bool(ev.payload.settings.showBpm, false));
		metronome.subscribe(id, ({ kind, bpm }) => {
			paint(
				id,
				ev.action,
				nudgeImage(kind, this.#delta.get(id) ?? 1, bpm, this.#style.get(id), this.#showBpm.get(id)),
			);
		});
	}

	override onWillDisappear(ev: WillDisappearEvent<NudgeSettings>): void {
		this.#cancel(ev.action.id);
		forget(ev.action.id);
		forgetPaint(ev.action.id);
		this.#delta.delete(ev.action.id);
		this.#style.delete(ev.action.id);
		this.#showBpm.delete(ev.action.id);
		metronome.unsubscribe(ev.action.id);
	}

	/** 一覧で選んだ値をすぐアイコンに出す。拍が来るまで待たせない。 */
	override onDidReceiveSettings(ev: DidReceiveSettingsEvent<NudgeSettings>): void {
		const id = ev.action.id;
		const delta = num(ev.payload.settings.delta, 1);
		const style = styleOf(ev.payload.settings);
		const showBpm = bool(ev.payload.settings.showBpm, false);
		this.#delta.set(id, delta);
		this.#style.set(id, style);
		this.#showBpm.set(id, showBpm);
		const { kind, bpm } = metronome.state;
		paint(id, ev.action, nudgeImage(kind, delta, bpm, style, showBpm));
	}

	override onKeyDown(ev: KeyDownEvent<NudgeSettings>): void {
		const delta = this.#delta.get(ev.action.id) ?? num(ev.payload.settings.delta, 1);
		metronome.nudge(delta);
		this.#scheduleRepeat(ev.action.id, delta, Date.now(), config().repeatDelayMs);
	}

	override onKeyUp(ev: KeyUpEvent<NudgeSettings>): void {
		this.#cancel(ev.action.id);
	}

	/** 押しっぱなしの間だけ動かし続ける。離されたら {@link #cancel} で必ず止める。 */
	#scheduleRepeat(id: string, delta: number, startedAt: number, delay: number): void {
		this.#cancel(id);
		const timer = setTimeout(() => {
			metronome.nudge(delta);
			const elapsed = Date.now() - startedAt;
			const next = elapsed > config().accelerateAfterMs ? config().repeatFastMs : config().repeatStartMs;
			this.#scheduleRepeat(id, delta, startedAt, next);
		}, delay);
		this.#repeat.set(id, timer);
	}

	#cancel(id: string): void {
		const timer = this.#repeat.get(id);
		if (timer) {
			clearTimeout(timer);
			this.#repeat.delete(id);
		}
	}
}
