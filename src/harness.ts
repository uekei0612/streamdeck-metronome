/**
 * Stream Deck を触らずに検証するための足場。
 *
 * 偽物にするのは**音の出口と画面の出口だけ**。テンポ計算・拍の位相・画像の重複抑制は
 * すべて本物 (`metronome.ts` / `paint.ts` / `render.ts`) を通る。
 */

import { type Click, config } from "./config";
import {
	metronome, setLog, setPersist, type BeatKind, type Engine, type GlobalConfig,
} from "./metronome";
import type { Units } from "./units";
import { forgetPaint, paint } from "./paint";
import { forgetAllPresses } from "./press";
import { barImage, keyImage, nudgeImage, presetImage, volumeImage, type Half } from "./render";
import type { KeyStyle } from "./theme";

// ---------------------------------------------------------------- 偽の出口

export class FakeEngine implements Engine {
	readonly commands: string[] = [];
	tempo: { bpm: number; beatsPerBar: number } | null = null;
	playing = false;
	/** 今指している出力先の UID。空はシステムの既定出力。 */
	device = "";
	/** 今の音量 (0〜1)。 */
	gain = 1;
	/** 今の音色。 */
	click: Click | null = null;
	/** ディビジョンの分割数 (1 で鳴らさない)。 */
	division = 1;
	/** グループが始まる拍のビット。 */
	groups = 0;
	/** 小節と拍の入切。 */
	units: Units = { bar: true, beat: true };
	/** MIDI クロックの送り先 (uniqueID)。0 なら送らない。 */
	midi = 0;
	/** 消音されているか。 */
	muted = false;

	setTempo(bpm: number, beatsPerBar: number): void {
		this.tempo = { bpm, beatsPerBar };
		this.commands.push(`setTempo ${bpm} ${beatsPerBar}`);
	}
	sync(): void {
		this.commands.push("sync");
	}
	play(): void {
		this.playing = true;
		this.commands.push("play");
	}
	stop(): void {
		this.playing = false;
		this.commands.push("stop");
	}
	setDevice(uid: string): void {
		this.device = uid;
		this.commands.push(`setDevice ${uid}`);
	}
	setVolume(gain: number): void {
		this.gain = gain;
		this.commands.push(`setVolume ${gain}`);
	}
	setClick(click: Click): void {
		this.click = click;
		this.commands.push(`setClick ${click.wave} ${click.barFreq}`);
	}
	setDivision(count: number): void {
		this.division = count;
		this.commands.push(`setDivision ${count}`);
	}
	setGroups(mask: number): void {
		this.groups = mask;
		this.commands.push(`setGroups ${mask}`);
	}
	setUnits(units: Units): void {
		this.units = units;
		this.commands.push(`setUnits ${units.bar ? 1 : 0} ${units.beat ? 1 : 0}`);
	}
	setMidiClock(uniqueID: number): void {
		this.midi = uniqueID;
		this.commands.push(`setMidiClock ${uniqueID}`);
	}
	setMuted(muted: boolean): void {
		this.muted = muted;
		this.commands.push(`setMuted ${muted}`);
	}
	dispose(): void {
		this.commands.push("dispose");
	}
	clear(): void {
		this.commands.length = 0;
	}
}

/**
 * 書き戻された設定。実機では Stream Deck のグローバル設定に入る。
 *
 * **キーから変えた値が保存されるか**を見るために控える (→ `metronome.ts` の
 * `Persist`)。設定画面からの変更は Stream Deck が保存済みなので、ここには来ない。
 */
export const saved: GlobalConfig[] = [];

export function clearSaved(): void {
	saved.length = 0;
}

/** キー 1 つ。`setImage` の呼ばれ方まで本物と同じ経路を通す。 */
export class FakeKey {
	readonly images: string[] = [];
	constructor(readonly id: string) {}
	setImage(image?: string): Promise<void> {
		this.images.push(image ?? "");
		return Promise.resolve();
	}
	/** アクションが書き戻した設定。プリセットの記憶を確かめる。 */
	settings: Record<string, unknown> = {};
	setSettings(next: Record<string, unknown>): Promise<void> {
		this.settings = { ...next };
		return Promise.resolve();
	}
	get lastImage(): string {
		return this.images.at(-1) ?? "";
	}
}

export type KeyKind =
	| "tap" | "nudge" | "preset" | "bar" | "volume" | "volume-upper" | "volume-lower";

/** キーを 1 つ盤面に置く。実機の `onWillAppear` と同じく購読を張る。 */
export function placeKey(id: string, kind: KeyKind, option = 0, style: KeyStyle = {}): FakeKey {
	const key = new FakeKey(id);
	metronome.subscribe(id, ({ kind: beat, bpm, volume, muted, bar }) => {
		const image =
			kind === "tap"
				? keyImage(beat, bpm, style)
				: kind === "nudge"
					? nudgeImage(beat, option, bpm, style)
					: kind === "preset"
						? presetImage(beat, option, bpm === option, style)
						: kind === "bar"
							? barImage(beat, bar, style)
							: volumeImage(beat, volume, halfOf(kind), style, muted);
		paint(id, key, image);
	});
	return key;
}

function halfOf(kind: KeyKind): Half {
	if (kind === "volume-upper") return "upper";
	if (kind === "volume-lower") return "lower";
	return "single";
}

// ------------------------------------------------------------ 絵の読み取り

/**
 * フェーダーキーの絵を構造に開く。
 *
 * **部分文字列で判定しない。** `image.includes("50%")` のような書き方は
 * `150%` にも当たるし、`render.ts` の目印を替えたときに**黙って空振りしたまま
 * 通る**。ここで読めない絵は投げる (→ CLAUDE.md「読み取り器は知らない絵を
 * 投げること」)。
 */
export type ShownVolume = {
	/** 帯に出ている文字 (`65%` / `MUTE` / `VOL`)。 */
	label: string;
	/** つまみが出ているか。自分の受け持ちに値が無ければ出ない。 */
	knob: boolean;
	/** つまみの中心 (viewBox 座標。上ほど小さい)。つまみが無ければ null。 */
	knobY: number | null;
	/** 塗りの高さ。0 なら塗りが無い。 */
	fill: number;
	/** 塗りの濃さ。拍で変わる。 */
	fillOpacity: number;
	/** トラックの上端と下端。継ぎ目に面する側はキーの縁まで伸びる。 */
	track: { top: number; bottom: number };
};

export function shownVolume(key: { id: string; lastImage: string }): ShownVolume {
	const svg = decodeURIComponent(key.lastImage);
	const track = shapeOf(svg, "track");
	if (!track) {
		throw new Error(
			`${key.id} はフェーダーの絵ではありません。`
			+ ` render.ts の id を変えたなら harness.ts の shownVolume() も揃えること: `
			+ svg.slice(0, 200),
		);
	}
	const fill = shapeOf(svg, "fill");
	// つまみは 3 枚重ね (縁 / キャップ / 筋)。**位置はキャップで測る。**
	const cap = shapeOf(svg, "cap");
	const label = />([^<]*)<\/text>/.exec(/<g id="value">(.*?)<\/g>/.exec(svg)?.[1] ?? "");
	return {
		label: label?.[1] ?? "",
		knob: cap !== null,
		knobY: cap ? (cap.top + cap.bottom) / 2 : null,
		fill: fill ? fill.bottom - fill.top : 0,
		fillOpacity: fill?.opacity ?? 0,
		track: { top: track.top, bottom: track.bottom },
	};
}

/**
 * 目印の付いた図形の外形。**`rect` と `path` のどちらでも同じ値を返す。**
 *
 * 継ぎ目では上下の丸みが違うので `vRect` が `path` を出す。`path` は角丸の
 * 始点から書き出すので、**半径を足し戻して外形に直す** (totalmix の
 * `shapeBox` と同じ読み方)。
 */
function shapeOf(svg: string, id: string): { top: number; bottom: number; opacity: number } | null {
	const tag = new RegExp(`<(rect|path)[^>]*id="${id}"[^>]*/>`).exec(svg)?.[0];
	if (!tag) return null;
	// **符号を落とさない。** 継ぎ目にまたがるつまみは y が負になる (半分が隣のキーへ
	// はみ出す)。`[\d.]+` だけで書くと当たらず、既定値のまま静かに嘘の位置を返す。
	const opacity = Number(/fill-opacity="(-?[\d.]+)"/.exec(tag)?.[1] ?? 1);
	if (tag.startsWith("<rect")) {
		const y = Number(/ y="(-?[\d.]+)"/.exec(tag)?.[1] ?? NaN);
		const h = Number(/ height="(-?[\d.]+)"/.exec(tag)?.[1] ?? NaN);
		return { top: y, bottom: y + h, opacity };
	}
	const d = / d="([^"]+)"/.exec(tag)?.[1] ?? "";
	const head = /^M-?[\d.]+ (-?[\d.]+)(?:a(-?[\d.]+))?/.exec(d);
	const tail = /V(-?[\d.]+)(?:a(-?[\d.]+))?/.exec(d);
	return {
		top: Number(head?.[1] ?? NaN) - Number(head?.[2] ?? 0),
		bottom: Number(tail?.[1] ?? NaN) + Number(tail?.[2] ?? 0),
		opacity,
	};
}

/**
 * 拍で光る部分を絵から読む。**タップ・増減・プリセットのどれでも同じ答えを返す。**
 *
 * 濃さを `config.json` の値と突き合わせて単位に直す。**知らない濃さは投げる** —
 * 黙って「消灯」に倒すと、段を足したときに全部の判定が空振りしたまま通る
 * (→ CLAUDE.md「読み取り器は知らない絵を投げること」)。
 */
export type ShownBeat = {
	/** 濃さから読んだ単位。消灯・停止中は null。 */
	unit: "accent" | "group" | "beat" | null;
	/** 塗り (消灯時は線) の濃さ。落ちたときに何が出ていたかを見る用。 */
	opacity: number;
};

export function shownBeat(key: { id: string; lastImage: string }): ShownBeat {
	const svg = decodeURIComponent(key.lastImage);
	const tag = /<(circle|rect)[^>]*id="beat"[^>]*\/>/.exec(svg)?.[0];
	if (!tag) {
		throw new Error(
			`${key.id} は拍で光るキーの絵ではありません。`
			+ ` render.ts の id を変えたなら harness.ts の shownBeat() も揃えること: `
			+ svg.slice(0, 200),
		);
	}
	// 停止中のタップキーは塗らずに線だけを薄くする。
	const opacity = Number(
		(/fill-opacity="([\d.]+)"/.exec(tag) ?? /stroke-opacity="([\d.]+)"/.exec(tag))?.[1] ?? NaN,
	);
	const { beatOpacity, groupOpacity, idleOpacity } = config();
	const unit =
		opacity === 1 ? "accent"
			: opacity === groupOpacity ? "group"
				: opacity === beatOpacity ? "beat"
					: opacity === idleOpacity ? null
						: undefined;
	if (unit === undefined) {
		throw new Error(
			`${key.id} の濃さ ${opacity} が config.json のどの段にも当たりません`
			+ ` (小節 1 / グループ ${groupOpacity} / 拍 ${beatOpacity} / 消灯 ${idleOpacity})`,
		);
	}
	return { unit, opacity };
}

/**
 * 「小節」キーの絵を構造に開く。
 *
 * **入切は目印で読む。** 文字の濃さや目盛りの高さから当てさせると、絵を
 * 直した瞬間に判定が空振りしたまま通る。
 */
export type ShownUnit = { label: string; on: boolean };

export function shownUnit(key: { id: string; lastImage: string }): ShownUnit {
	const svg = decodeURIComponent(key.lastImage);
	const on = svg.includes('id="unit-on"');
	const off = svg.includes('id="unit-off"');
	if (on === off) {
		throw new Error(
			`${key.id} は単位の入切キーの絵ではありません。`
			+ ` render.ts の id を変えたなら harness.ts の shownUnit() も揃えること: `
			+ svg.slice(0, 200),
		);
	}
	return { label: />([^<]*)<\/text>/.exec(svg)?.[1] ?? "", on };
}

export function removeKey(key: FakeKey): void {
	metronome.unsubscribe(key.id);
	forgetPaint(key.id);
}

/** 拍の発生時刻を拾う。位相や間隔の検証に使う。 */
export function watchBeats(id = "__probe"): { times: number[]; kinds: BeatKind[]; stop(): void } {
	const times: number[] = [];
	const kinds: BeatKind[] = [];
	metronome.subscribe(id, ({ kind }) => {
		if (kind === "beat" || kind === "group" || kind === "accent") {
			times.push(Date.now());
			kinds.push(kind);
		}
	});
	return { times, kinds, stop: () => metronome.unsubscribe(id) };
}

// ---------------------------------------------------------------- 操作の再現

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 指定 BPM で n 回叩く。 */
export async function tapAt(bpm: number, times: number, tapWindow: unknown = 8): Promise<void> {
	const interval = 60_000 / bpm;
	for (let i = 0; i < times; i += 1) {
		metronome.tap(tapWindow, 3);
		if (i < times - 1) {
			await sleep(interval);
		}
	}
}

// ---------------------------------------------------------------- テストの枠組み

type TestCase = { name: string; run: (t: Assert, engine: FakeEngine) => Promise<void> | void };

export type Assert = {
	ok(label: string, condition: boolean, detail?: string): void;
	equal(label: string, actual: unknown, expected: unknown): void;
	near(label: string, actual: number | null, expected: number, tolerance: number): void;
};

const cases: TestCase[] = [];

export function test(name: string, run: TestCase["run"]): void {
	cases.push({ name, run });
}

export async function runAll(): Promise<void> {
	const engine = new FakeEngine();
	metronome.attach(engine);
	// コアのログは既定では捨てる。追いたいときだけ EMULATE_VERBOSE=1 を付ける。
	setLog(process.env.EMULATE_VERBOSE ? (m) => console.log(`        [core] ${m}`) : () => {});
	setPersist((config) => saved.push(config));

	let passed = 0;
	let failed = 0;

	for (const testCase of cases) {
		// テスト間で状態を持ち越さない。**設定も戻す** — 音量は設定に残るので、
		// 前のテストで下げたままだと次のテストが「既定は 100%」で落ちる。
		metronome.stop();
		metronome.setConfig({});
		engine.clear();
		clearSaved();
		// **仕掛かりの長押しを持ち越さない**。残すと次のテストの
		// 最中に前のキーの停止が飛ぶ。
		forgetAllPresses();

		const lines: string[] = [];
		let caseFailed = 0;
		const t: Assert = {
			ok(label, condition, detail) {
				if (condition) {
					lines.push(`    ok   ${label}${detail ? `  (${detail})` : ""}`);
					passed += 1;
				} else {
					lines.push(`    FAIL ${label}${detail ? `  (${detail})` : ""}`);
					failed += 1;
					caseFailed += 1;
				}
			},
			equal(label, actual, expected) {
				this.ok(label, Object.is(actual, expected), `期待 ${String(expected)} / 実際 ${String(actual)}`);
			},
			near(label, actual, expected, tolerance) {
				this.ok(
					label,
					actual !== null && Math.abs(actual - expected) <= tolerance,
					`期待 ${expected}±${tolerance} / 実際 ${String(actual)}`,
				);
			},
		};

		try {
			await testCase.run(t, engine);
		} catch (err) {
			lines.push(`    FAIL 例外: ${err instanceof Error ? err.message : String(err)}`);
			failed += 1;
			caseFailed += 1;
		}

		console.log(`${caseFailed ? "✗" : "✓"} ${testCase.name}`);
		for (const line of lines) console.log(line);
	}

	metronome.stop();
	metronome.dispose();

	console.log(`\n${passed} 成功 / ${failed} 失敗 (計 ${passed + failed})`);
	if (failed > 0) {
		process.exitCode = 1;
	}
}
