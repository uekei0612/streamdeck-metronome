import streamDeck from "@elgato/streamdeck";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { loadConfigFile } from "./config";

import { BarUnit } from "./actions/bar-unit";
import { NudgeTempo } from "./actions/nudge-tempo";
import { PresetTempo } from "./actions/preset-tempo";
import { TapMetronome } from "./actions/tap-metronome";
import { VolumeFader } from "./actions/volume-fader";
import { ClickEngine, listAudioDevices, listMidiDestinations } from "./engine";
import { type GlobalConfig, metronome, setLog, setPersist } from "./metronome";

streamDeck.logger.setLevel("info");

/*
 * 調整用パラメータは `<uuid>.sdPlugin/config.json` にある。バンドルは bin/ に置かれるので
 * ひとつ上を見る。読めなくても既定値でそのまま動く (→ config.ts)。
 */
const configPath = join(dirname(dirname(fileURLToPath(import.meta.url))), "config.json");
const loaded = loadConfigFile(configPath);
streamDeck.logger.info(
	loaded.ok ? `config loaded: ${configPath}` : `config not loaded (using defaults): ${loaded.reason}`,
);

// コアは SDK もプロセスも知らない。実体をここで挿す (→ `emulate.ts` は別の実体を挿す)。
metronome.attach(new ClickEngine());
setLog((message) => streamDeck.logger.info(message));

/*
 * キーから変えた設定 (音量フェーダー) を書き戻す。
 *
 * **書き込みは間引く。** 押しっぱなしにすると 90ms ごとに音量が動くので、
 * そのたびに保存すると Stream Deck 側の書き込みが積み上がる。最後の値だけを
 * 少し遅れて書けばよい — 途中の値は残す意味がない。
 */
const SAVE_DELAY_MS = 400;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
setPersist((settings) => {
	clearTimeout(saveTimer);
	saveTimer = setTimeout(() => {
		void streamDeck.settings.setGlobalSettings(settings);
	}, SAVE_DELAY_MS);
});

streamDeck.actions.registerAction(new TapMetronome());
streamDeck.actions.registerAction(new NudgeTempo());
streamDeck.actions.registerAction(new PresetTempo());
streamDeck.actions.registerAction(new VolumeFader());
streamDeck.actions.registerAction(new BarUnit());

/*
 * 拍数・音の有無・ずれ補正はメトロノーム全体の設定なので、キー個別ではなく
 * グローバル設定に置く。どのキーの設定画面から変えても同じ場所を指す。
 */
streamDeck.settings.onDidReceiveGlobalSettings<GlobalConfig>((ev) => {
	metronome.setConfig(ev.settings);
});

/*
 * 出力デバイスの一覧を設定画面に渡す。
 *
 * 一覧は起動するたびに変わる (機器の抜き差し・仮想デバイスの増減) ので、
 * config.json のような静的なファイルには置けない。sdpi-components の
 * `datasource` は `{ event: <名前> }` を送ってきて、`{ event, items }` の
 * 返事を待つ。**`event` を一致させないと選択肢が空のままになる。**
 */
const DEVICE_SOURCE = "audioDevices";
const MIDI_SOURCE = "midiDestinations";

streamDeck.ui.onSendToPlugin<{ event?: string }>(async (ev) => {
	if (ev.payload?.event === DEVICE_SOURCE) {
		const devices = await listAudioDevices();
		await streamDeck.ui.sendToPropertyInspector({
			event: DEVICE_SOURCE,
			items: [
				{ label: "システムの既定の出力", value: "" },
				...devices.map((d) => ({
					label: d.isDefault ? `${d.name}（既定）` : d.name,
					value: d.uid,
				})),
			],
		});
		return;
	}
	if (ev.payload?.event === MIDI_SOURCE) {
		const destinations = await listMidiDestinations();
		await streamDeck.ui.sendToPropertyInspector({
			event: MIDI_SOURCE,
			items: [
				{ label: "送らない", value: "" },
				...destinations.map((d) => ({
					label: d.offline ? `${d.name}（未接続）` : d.name,
					value: String(d.uniqueID),
				})),
			],
		});
	}
});

// 起動したことをログに残す。プラグインはキーに配置されて初めて起動するので、
// ログファイルの有無が「実際に動いたか」の手掛かりになる。
streamDeck.logger.info("tap metronome ready");

streamDeck.connect().then(() => {
	// 保存済みのグローバル設定を読み込む。上のハンドラ経由で反映される。
	void streamDeck.settings.getGlobalSettings<GlobalConfig>();
});
