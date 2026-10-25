import streamDeck, {
	action,
	DidReceiveSettingsEvent,
	KeyDownEvent,
	KeyUpEvent,
	SingletonAction,
	WillAppearEvent,
	WillDisappearEvent,
} from "@elgato/streamdeck";

import { bpmMax, bpmMin, clamp, metronome } from "../metronome";
import { presetStyleOf } from "../style";
import type { KeyStyle } from "../theme";
import { beginPress, endPress, forget } from "../press";
import { forgetPaint, paint } from "../paint";
import { presetImage } from "../render";

export type PresetSettings = {
	/** このキーに登録された BPM。未設定なら null 相当。 */
	bpm?: number;
	/** 前景色 (theme.ts の名前)。 */
	color?: string;
	/** 背景色。 */
	background?: string;
};

/**
 * テンポのプリセットキー。
 *
 * - 押す: 登録した BPM に切り替える。**位相は保たれる**ので音は途切れない
 * - 長押し: 今のテンポをこのキーに覚えさせる。タップで見つけたテンポをその場で保存できる
 *
 * 登録値は設定画面から数値でも入力できる。
 */
@action({ UUID: "com.uenokei.metronome.preset" })
export class PresetTempo extends SingletonAction<PresetSettings> {
	/** 表示に使う登録値。`onDidReceiveSettings` で更新する。 */
	readonly #stored = new Map<string, number | null>();
	readonly #style = new Map<string, KeyStyle>();

	override onWillAppear(ev: WillAppearEvent<PresetSettings>): void {
		this.#stored.set(ev.action.id, this.#normalize(ev.payload.settings.bpm));
		this.#style.set(ev.action.id, presetStyleOf(ev.payload.settings));
		metronome.subscribe(ev.action.id, ({ kind, bpm }) => {
			const preset = this.#stored.get(ev.action.id) ?? null;
			paint(
				ev.action.id,
				ev.action,
				presetImage(kind, preset, preset !== null && preset === bpm, this.#style.get(ev.action.id)),
			);
		});
	}

	override onWillDisappear(ev: WillDisappearEvent<PresetSettings>): void {
		metronome.unsubscribe(ev.action.id);
		forgetPaint(ev.action.id);
		this.#stored.delete(ev.action.id);
		this.#style.delete(ev.action.id);
		// **押したままページを移られても撃たない**。
		forget(ev.action.id);
	}

	override onDidReceiveSettings(ev: DidReceiveSettingsEvent<PresetSettings>): void {
		this.#stored.set(ev.action.id, this.#normalize(ev.payload.settings.bpm));
		this.#style.set(ev.action.id, presetStyleOf(ev.payload.settings));
		this.#redraw(ev.action.id, ev.action);
	}

	override onKeyDown(ev: KeyDownEvent<PresetSettings>): void {
		// **記憶は離すのを待たずに効く**。押したまま閾値に届いた
		// ところで覚え、枠が付くので**押している間に見える**。
		beginPress(ev.action.id, () => {
			void this.#store(ev).catch((error: unknown) =>
				streamDeck.logger.error(`preset store failed: ${String(error)}`));
		});
	}

	override async onKeyUp(ev: KeyUpEvent<PresetSettings>): Promise<void> {
		// 長押しは押している間に済んでいる。**ここで短押しを続けると両方効く。**
		if (endPress(ev.action.id)) {
			return;
		}

		const preset = this.#stored.get(ev.action.id) ?? null;
		if (preset === null) {
			streamDeck.logger.info("preset: no BPM set on this key");
			return;
		}
		metronome.setBpm(preset);
	}

	/** 今のテンポをこのキーに覚えさせる。**鳴っていなければ覚えるものが無い。** */
	async #store(ev: KeyDownEvent<PresetSettings>): Promise<void> {
		const current = metronome.bpm;
		if (current === null) {
			streamDeck.logger.info("preset: nothing to store (no tempo yet)");
			return;
		}
		await ev.action.setSettings({ ...ev.payload.settings, bpm: current });
		this.#stored.set(ev.action.id, current);
		streamDeck.logger.info(`preset stored: ${current} BPM`);
		this.#redraw(ev.action.id, ev.action);
	}

	#normalize(bpm: number | undefined): number | null {
		if (bpm === undefined || bpm === null || Number.isNaN(Number(bpm))) {
			return null;
		}
		return clamp(Math.round(Number(bpm)), bpmMin(), bpmMax());
	}

	#redraw(id: string, act: { setImage(image?: string): Promise<void> }): void {
		const preset = this.#stored.get(id) ?? null;
		// 拍の状態は推測せずコアから取る。推測すると点灯中に消灯画を上書きしてしまう。
		const { kind, bpm } = metronome.state;
		paint(id, act, presetImage(kind, preset, preset !== null && preset === bpm, this.#style.get(id)));
	}
}
