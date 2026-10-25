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
import { volumeImage, type Half } from "../render";
import { halfOf, volumeStepOf } from "../settings";

export type VolumeSettings = {
	/** 1 回の押下で動かす量 (%)。単独キーでは負で下がる。 */
	step?: number | string;
	/** 上下 2 キーで 1 本にするときの分担。 */
	half?: Half;
	/** 前景色 (theme.ts の名前)。 */
	color?: string;
	/** 外枠の色。未設定なら枠なし。 */
	frame?: string;
	/** 背景色。 */
	background?: string;
};

/**
 * クリック音の音量フェーダー。
 *
 * 音量はもともと設定画面のつまみだけで、**鳴らしている最中に変えるには
 * 設定画面を開くしかなかった**。合奏の途中や録音の合間に下げたいものなので、
 * 盤面から動かせるようにする。
 *
 * **上下 2 キーで 1 本のフェーダーにできる** (`half`)。totalmix のフェーダーと
 * 同じ形で、上キーが上げる・下キーが下げる。単独キーのときは増減キーと同じく
 * **符号で向きが決まる** (`step: -5` なら押すたびに下がる)。
 *
 * 押しっぱなしで連続して動くのも増減キーと同じ (`config.json` の `repeat*`)。
 * **音量はどのキーからでも同じ 1 つの値**なので、上下 2 キーでも増減キーを
 * 並べたときのように値が食い違うことはない。
 */
@action({ UUID: "com.uenokei.metronome.volume" })
export class VolumeFader extends SingletonAction<VolumeSettings> {
	readonly #repeat = new Map<string, ReturnType<typeof setTimeout>>();
	/**
	 * キーごとの設定。購読のクロージャに閉じ込めると設定変更が反映されないため、
	 * ここで持って都度読む (増減キーと同じ形)。
	 */
	readonly #step = new Map<string, number>();
	readonly #half = new Map<string, Half>();
	readonly #style = new Map<string, KeyStyle>();

	override onWillAppear(ev: WillAppearEvent<VolumeSettings>): void {
		const id = ev.action.id;
		this.#remember(id, ev.payload.settings);
		metronome.subscribe(id, ({ kind, volume, muted }) => {
			paint(
				id,
				ev.action,
				volumeImage(kind, volume, this.#half.get(id) ?? "single", this.#style.get(id), muted),
			);
		});
	}

	override onWillDisappear(ev: WillDisappearEvent<VolumeSettings>): void {
		this.#cancel(ev.action.id);
		forget(ev.action.id);
		forgetPaint(ev.action.id);
		this.#step.delete(ev.action.id);
		this.#half.delete(ev.action.id);
		this.#style.delete(ev.action.id);
		metronome.unsubscribe(ev.action.id);
	}

	/** 設定を変えたらすぐ絵に出す。拍が来るまで待たせない。 */
	override onDidReceiveSettings(ev: DidReceiveSettingsEvent<VolumeSettings>): void {
		const id = ev.action.id;
		this.#remember(id, ev.payload.settings);
		const { kind, volume, muted } = metronome.state;
		paint(id, ev.action, volumeImage(kind, volume, this.#half.get(id) ?? "single", this.#style.get(id), muted));
	}

	override onKeyDown(ev: KeyDownEvent<VolumeSettings>): void {
		const id = ev.action.id;
		const step = this.#step.get(id) ?? volumeStepOf(ev.payload.settings);
		metronome.nudgeVolume(step);
		this.#scheduleRepeat(id, step, Date.now(), config().repeatDelayMs);
	}

	override onKeyUp(ev: KeyUpEvent<VolumeSettings>): void {
		this.#cancel(ev.action.id);
	}

	#remember(id: string, settings: VolumeSettings): void {
		this.#step.set(id, volumeStepOf(settings));
		this.#half.set(id, halfOf(settings.half));
		this.#style.set(id, styleOf(settings));
	}

	/** 押しっぱなしの間だけ動かし続ける。離されたら {@link #cancel} で必ず止める。 */
	#scheduleRepeat(id: string, step: number, startedAt: number, delay: number): void {
		this.#cancel(id);
		const timer = setTimeout(() => {
			metronome.nudgeVolume(step);
			const elapsed = Date.now() - startedAt;
			const next = elapsed > config().accelerateAfterMs ? config().repeatFastMs : config().repeatStartMs;
			this.#scheduleRepeat(id, step, startedAt, next);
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
