/**
 * メトロノーム本体。**プラグイン全体で 1 つだけ**存在する。
 *
 * タップキー・増減キー・プリセットキーはどれも「同じメトロノームを操作する」ものなので、
 * テンポも再生状態も音声エンジンもここに集約する。キーごとに持つと、増減キーが
 * どのメトロノームを動かすのか決められない。
 *
 * 各キー (アクションインスタンス) は {@link Metronome.subscribe} で登録し、
 * 拍と状態変化の通知を受けて**自分の見た目は自分で描く**。キーの種類ごとに
 * 表示が違うため、描画はここでは行わない。
 */

import { type Click, config } from "./config";
import { bool, num } from "./settings";
import { clickOf } from "./theme";
import { beatKindAt, divisionOf, groupMask, parseGrouping, type Units } from "./units";

/**
 * 音を出す側の口。実体は `ClickEngine` (常駐プロセス) だが、**コアはそれを知らない**。
 * SDK にもプロセスにも依存しないので、`emulate.ts` から偽の実装を挿して
 * Stream Deck 無しで検証できる。
 */
export type Engine = {
	setTempo(bpm: number, beatsPerBar: number): void;
	sync(): void;
	play(): void;
	stop(): void;
	/** 出力先の切り替え。UID が空ならシステムの既定出力。 */
	setDevice(uid: string): void;
	/** 音量 (0〜1)。 */
	setVolume(gain: number): void;
	/** クリック音の音色。 */
	setClick(click: Click): void;
	/** ディビジョンの分割数 (1 で鳴らさない)。 */
	setDivision(count: number): void;
	/** グループが始まる拍のビット (0 起点)。0 で鳴らさない。 */
	setGroups(mask: number): void;
	/** 小節と拍の入切。**グループとディビジョンは中身の有無で決まる**ので持たない。 */
	setUnits(units: Units): void;
	/** MIDI クロックの送り先 (CoreMIDI の uniqueID)。0 で送らない。 */
	setMidiClock(uniqueID: number): void;
	/** 消音。停止とは別で、拍は数え続ける。 */
	setMuted(muted: boolean): void;
	dispose(): void;
};

/** ログの出口も注入する。実機では SDK のロガー、検証時は標準出力。 */
export type Log = (message: string) => void;

let log: Log = () => {};

export function setLog(fn: Log): void {
	log = fn;
}

/**
 * 設定を書き戻す口。**キーから設定を変えたときだけ使う。**
 *
 * 設定画面からの変更は Stream Deck が保存済みのものを渡してくるので書き戻す
 * 必要がないが、フェーダーキーで動かした音量は**こちらから保存しないと
 * 次の起動で消える**。コアは SDK を知らないので、実体は `plugin.ts` が挿す
 * (検証では控えを覚えるだけの偽物を挿す)。
 */
export type Persist = (config: GlobalConfig) => void;

let persist: Persist = () => {};

export function setPersist(fn: Persist): void {
	persist = fn;
}

export const bpmMin = (): number => config().bpmMin;
export const bpmMax = (): number => config().bpmMax;





/** メトロノーム全体の設定。キー個別ではなくグローバル設定に置く。 */
export type GlobalConfig = {
	/** 1 小節の拍数。1 ならアクセント無し。 */
	beatsPerBar?: number;
	/**
	 * 小節の頭を鳴らすか。**切っても 1 拍目は無音にならない** — 下の単位
	 * (グループ → 拍) へ譲るので、アクセントの無い均一な刻みになる。
	 */
	bar?: boolean;
	/**
	 * グループの区切りかた (`3+2+2`)。**空ならグループを鳴らさない。**
	 * 数字ひとつなら等分、小節に足りなければ繰り返す (→ `units.ts`)。
	 */
	group?: string;
	/** 拍を鳴らすか。切ると小節とグループの頭だけになる。 */
	beat?: boolean;
	/** ディビジョンの分割数。1 (または未設定) で鳴らさない。 */
	division?: number;
	/**
	 * 古い `裏拍` の設定 (`none` / `both` / `only`)。**新しい欄がまだ無いときだけ読む。**
	 * 設定画面で一度触れば新しい欄が書かれるので、読み替えは入口のここだけ。
	 */
	offbeat?: string;
	/** クリック音を鳴らすか。 */
	sound?: boolean;
	/** 音と表示のずれを詰めるための補正 (ms)。 */
	soundOffset?: number;
	/** クリック音の音量 (0〜100 %)。 */
	volume?: number;
	/** クリック音の音色 (config.json の `clicks` の名前)。 */
	click?: string;
	/**
	 * クリック音を出す先の CoreAudio UID。空ならシステムの既定出力。
	 *
	 * **デバイス名ではなく UID を持つ。** 名前は変わるし重複もするが、UID は
	 * 機器を抜き差ししても再起動しても同じものを指す。
	 */
	outputDevice?: string;
	/**
	 * MIDI クロックの送り先 (CoreMIDI の uniqueID)。空なら送らない。
	 *
	 * 音の出力先と同じく**名前ではなく ID で持つ**。表示名は機器の増減で変わる。
	 */
	midiClock?: string;
};

/**
 * 購読者に渡す表示状態。
 *
 * `accent` は小節の頭、`group` はグループの頭。**`off` は「消灯」で、裏拍ではない。**
 */
export type BeatKind = "beat" | "group" | "accent" | "off" | "idle";

export type Snapshot = {
	bpm: number | null;
	running: boolean;
	kind: BeatKind;
	/**
	 * クリック音の音量 (0〜100 %)。フェーダーキーが描く。
	 *
	 * **拍と一緒に配る。** 購読は拍でしか来ないので、別の口にすると
	 * 「設定画面で動かしたのに盤面が古いまま」になる。
	 */
	volume: number;
	/** クリック音を切っているか。切っている間はフェーダーを薄く描く。 */
	muted: boolean;
	/**
	 * 小節の頭を別のトーンにするか (→ `units.ts` の `Units.bar`)。
	 *
	 * **入切のキーが描く**。音量と同じで、**設定画面から変えても
	 * 盤面に出したい**ので拍と一緒に配る。
	 */
	bar: boolean;
};

type Listener = (snapshot: Snapshot) => void;

export function clamp(n: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, n));
}

class Metronome {
	#bpm: number | null = null;
	#running = false;
	#config: GlobalConfig = {};

	/** 拍 0 の時刻。予約はここからの絶対時刻で組み、ずれを溜めない。 */
	#anchor = 0;
	#beatIndex = 0;
	/**
	 * 次に来る拍の**小節の中での位置** (0 起点)。
	 *
	 * **`#beatIndex` とは別に持つ。** あちらは予約のための通し番号で、テンポを
	 * 変えるたびに 0 へ戻る (位相を保つため `#anchor` を据え直す都合)。小節の
	 * 数えまで一緒に戻すと、**走行中にテンポを変えた瞬間から絵のアクセントが
	 * 音とずれる** — エンジン側 (`gBeatInBar`) はテンポ変更で数えを戻さない。
	 */
	#beatInBar = 0;
	#timer?: ReturnType<typeof setTimeout>;
	#flashTimer?: ReturnType<typeof setTimeout>;
	#kind: BeatKind = "idle";

	/** タップの時刻列。テンポ算出用。 */
	#taps: number[] = [];

	#engine: Engine | null = null;
	readonly #listeners = new Map<string, Listener>();

	/** 実機では plugin.ts が `ClickEngine` を挿す。挿さなければ無音で動く。 */
	attach(engine: Engine): void {
		this.#engine = engine;
	}

	get bpm(): number | null {
		return this.#bpm;
	}

	get running(): boolean {
		return this.#running;
	}

	get beatsPerBar(): number {
		return clamp(Math.round(num(this.#config.beatsPerBar, 4)), 1, 16);
	}

	get soundEnabled(): boolean {
		return bool(this.#config.sound, true);
	}

	get soundOffset(): number {
		return num(this.#config.soundOffset, 0);
	}

	get outputDevice(): string {
		return typeof this.#config.outputDevice === "string" ? this.#config.outputDevice : "";
	}

	/**
	 * 利用者に見せる音量 (0〜100 %)。**設定にもキーにもこの値が出る。**
	 *
	 * 整数に丸める。設定画面の刻みも 5 % なので端数は出ないが、
	 * キーから動かす側が丸めないと `33.333…%` のような値がそのまま保存される。
	 */
	get volumePercent(): number {
		return clamp(Math.round(num(this.#config.volume, 100)), 0, 100);
	}

	/**
	 * エンジンに渡す倍率 (0〜1)。設定は 0〜100 % で持つ。
	 *
	 * **つまみの目盛りをそのまま倍率にしない。** 音の大きさの感じ方は振幅に対して
	 * 直線ではないので、50 % が「半分の音量」に聞こえない。2 乗して寄せる。
	 *
	 * **名前で単位を分ける。** `volume*` は利用者に見せる % 、`gain` は
	 * エンジンに渡す倍率 (`Engine.setVolume` / `FakeEngine.gain` と同じ意味)。
	 */
	get gain(): number {
		return (this.volumePercent / 100) ** 2;
	}

	get click(): Click {
		return clickOf(this.#config.click);
	}

	/**
	 * 古い `裏拍` の設定。**新しい欄が 1 つでも書かれていれば見ない。**
	 *
	 * 混ぜて読むと「ディビジョンを `なし` に戻したのに裏拍が鳴る」が起きる。
	 */
	get #legacyOffbeat(): "both" | "only" | null {
		const { bar, group, beat, division, offbeat } = this.#config;
		if (bar !== undefined || group !== undefined || beat !== undefined || division !== undefined) {
			return null;
		}
		return offbeat === "both" || offbeat === "only" ? offbeat : null;
	}

	/** ディビジョンの分割数。1 で鳴らさない。 */
	get division(): number {
		return divisionOf(this.#config.division ?? (this.#legacyOffbeat ? 2 : 1));
	}

	/** グループの区切り。書いていなければ空。 */
	get grouping(): number[] {
		return parseGrouping(this.#config.group);
	}

	/** グループが始まる拍のビット。**1 小節の拍数で変わる**ので都度組む。 */
	get groupMask(): number {
		return groupMask(this.grouping, this.beatsPerBar);
	}

	/** 小節と拍の入切。古い `裏拍だけ` は「小節も拍も切る」に読み替える。 */
	get units(): Units {
		const legacy = this.#legacyOffbeat;
		const on = legacy !== "only";
		return { bar: bool(this.#config.bar, on), beat: bool(this.#config.beat, on) };
	}

	/** MIDI クロックの送り先。0 なら送らない。 */
	get midiClock(): number {
		return Math.trunc(num(this.#config.midiClock, 0));
	}

	/**
	 * エンジンを走らせる必要があるか。
	 *
	 * **音の有無だけで決めない。** クリック音を切っていても MIDI クロックを
	 * 送るなら拍を数え続ける必要がある。音の方は消音で落とす。
	 */
	get engineNeeded(): boolean {
		return this.soundEnabled || this.midiClock !== 0;
	}

	#snapshot(): Snapshot {
		return {
			bpm: this.#bpm,
			running: this.#running,
			kind: this.#kind,
			volume: this.volumePercent,
			muted: !this.soundEnabled,
			bar: this.units.bar,
		};
	}

	/**
	 * 今の表示状態。設定変更などで**購読の通知を待たずに描き直したい**ときに使う。
	 * これが無いと拍が来るまで見た目が古いままになる。
	 */
	get state(): Snapshot {
		return this.#snapshot();
	}

	// ------------------------------------------------------------------ 購読

	subscribe(id: string, listener: Listener): void {
		this.#listeners.set(id, listener);
		listener(this.#snapshot());
	}

	unsubscribe(id: string): void {
		this.#listeners.delete(id);
	}

	#emit(): void {
		const snapshot = this.#snapshot();
		for (const listener of this.#listeners.values()) {
			listener(snapshot);
		}
	}

	// ------------------------------------------------------------------ 設定

	setConfig(config: GlobalConfig): void {
		const previousDevice = this.outputDevice;
		const previousGain = this.gain;
		const previousClick = this.click;
		const previousDivision = this.division;
		const previousGroups = this.groupMask;
		const previousUnits = this.units;
		const previousMidi = this.midiClock;
		const previousMuted = !this.soundEnabled;
		this.#config = config;
		const deviceChanged = this.outputDevice !== previousDevice;

		// 音量も音色も鳴っている最中に差し替えられるので、入れておくだけでよい。
		if (this.gain !== previousGain) {
			log(`volume: ${this.volumePercent}% (gain ${this.gain.toFixed(3)})`);
			this.#engine?.setVolume(this.gain);
		}
		if (this.click !== previousClick) {
			log(`click: ${this.click.label} (${this.click.wave})`);
			this.#engine?.setClick(this.click);
		}
		/*
		 * **拍の位置は動かさない。** 分割の細かさも区切りも、鳴らす場所が変わるだけで
		 * 拍そのものは同じところに来る (エンジンは格子の番号を引き直す)。
		 * ここで `sync()` を送ると、設定を触るたびに拍が跳ぶ。
		 */
		if (this.division !== previousDivision) {
			log(`division: ${this.division === 1 ? "off" : this.division}`);
			this.#engine?.setDivision(this.division);
		}
		if (this.groupMask !== previousGroups) {
			log(`groups: ${this.grouping.join("+") || "off"} (mask 0x${this.groupMask.toString(16)})`);
			this.#engine?.setGroups(this.groupMask);
		}
		const units = this.units;
		if (units.bar !== previousUnits.bar || units.beat !== previousUnits.beat) {
			log(`units: bar=${units.bar ? "on" : "off"} beat=${units.beat ? "on" : "off"}`);
			this.#engine?.setUnits(units);
		}

		if (!this.soundEnabled !== previousMuted) {
			log(`sound: ${this.soundEnabled ? "on" : "off (muted)"}`);
			this.#engine?.setMuted(!this.soundEnabled);
		}
		if (this.midiClock !== previousMidi) {
			log(`midi clock: ${this.midiClock || "off"}`);
			this.#engine?.setMidiClock(this.midiClock);
		}

		if (deviceChanged) {
			log(`output device: ${this.outputDevice || "(system default)"}`);
			this.#engine?.setDevice(this.outputDevice);
		}

		/*
		 * **音量と消音はキーの絵に出る。** 購読の通知は拍でしか来ないので、
		 * ここで配らないと「設定画面で動かしたのに盤面が古いまま」になる。
		 * 止まっている間は拍が来ないので、その場合は永久に古いままになる。
		 */
		// **小節の入切もキーの絵に出る**。以前が音量について塞いだ
		// 穴と同じで、ここに足さないと**設定画面で切っても盤面が古いまま**になる。
		if (this.gain !== previousGain
			|| !this.soundEnabled !== previousMuted
			|| this.units.bar !== previousUnits.bar) {
			this.#emit();
		}

		if (!this.#running || this.#bpm === null) {
			return;
		}
		// 音も MIDI も要らないならエンジンは止めてよい。
		if (!this.engineNeeded) {
			this.#engine?.stop();
			return;
		}

		this.#engine?.setTempo(this.#bpm, this.beatsPerBar);
		if (deviceChanged) {
			/*
			 * 出力先を切り替える間はエンジンの再生が止まるので、**音だけが表示から
			 * 遅れる**。テンポ変更 (`#applyTempo`) と違って位相を保っても意味がないため、
			 * 拍の頭を今に置き直して表示とエンジンの両方を揃える。
			 */
			this.#anchor = Date.now();
			this.#beatIndex = 0;
			// エンジンは `sync` の瞬間に小節の頭を鳴らす (→ `#applyTempo` と同じ)。
			this.#beatInBar = this.beatsPerBar > 1 ? 1 : 0;
			this.#schedule();
			this.#engine?.sync();
		}
		this.#engine?.play();
	}

	// ------------------------------------------------------------------ 操作

	/**
	 * タップ 1 回。テンポを引き直し、**拍の頭を叩いた瞬間に合わせる**。
	 *
	 * **1 回目で既定のテンポで鳴り始める。** 間隔が取れるまで無音だと、押しても
	 * 何も起きないように見えて叩き直してしまう。2 回目以降は叩いた間隔が勝つ。
	 *
	 * **ただし鳴っている最中の 1 回目は何も動かさない。** 間隔が無い以上テンポは
	 * 決められず、拍だけ合わせると**今の数えが 1 発目で消える**。合わせるのは
	 * 間隔が出る 2 回目から。
	 *
	 * @param tapWindow 平均に使うタップ数
	 * @param resetAfterSec この秒数だけ間が空いたらタップ列を捨てる。0 で無効
	 */
	tap(tapWindowRaw: unknown, resetAfterRaw: unknown): void {
		const now = Date.now();
		const last = this.#taps.at(-1);
		const resetAfterMs = num(resetAfterRaw, 3) * 1000;

		// 同一ミリ秒に 2 回来るような入力は二重イベント。混ぜると間隔 0 で割ることになる。
		if (last !== undefined && now - last < config().minTapIntervalMs) {
			log(`tap ignored: ${now - last}ms since previous (duplicate event?)`);
			return;
		}

		// 間が空きすぎたタップ列は平均に混ぜない。
		if (resetAfterMs > 0 && last !== undefined && now - last > resetAfterMs) {
			this.#taps = [];
		}

		// テンポを変えて叩き直したなら、古いタップを引きずらない。
		if (last !== undefined && this.#taps.length >= 3) {
			const latest = now - last;
			const priorAvg = (last - this.#taps[0]) / (this.#taps.length - 1);
			if (latest > priorAvg * config().outlierRatio || latest < priorAvg / config().outlierRatio) {
				this.#taps = [last];
				log(
					`tempo change detected: ${Math.round(latest)}ms vs ${Math.round(priorAvg)}ms — window reset`,
				);
			}
		}

		this.#taps.push(now);

		const window = clamp(Math.round(num(tapWindowRaw, 8)), 2, 32);
		if (this.#taps.length > window) {
			this.#taps = this.#taps.slice(-window);
		}

		if (this.#taps.length < 2) {
			/*
			 * まだ間隔が無い。**止まっていれば既定のテンポで始める。**
			 *
			 * **鳴っている最中は何も動かさない。** 1 回目のタップは時刻を控えるだけで、
			 * テンポも拍の位置も決められない。ここで拍の頭を今に合わせると、
			 * **叩いた瞬間に小節の数えが飛ぶ** — 数えの流れに乗せて叩き始めたいのに、
			 * 1 発目でその流れが消える。2 回目から間隔が出るので、合わせるのはそこから。
			 */
			if (this.#running && this.#bpm !== null) {
				log(`tap 1: keep ${this.#bpm} BPM, counting untouched`);
				return;
			}
			this.#bpm = config().defaultBpm;
			this.#running = true;
			log(`tap 1: start at default ${this.#bpm} BPM`);
			this.#beginFrom(now);
			return;
		}

		let total = 0;
		for (let i = 1; i < this.#taps.length; i += 1) {
			total += this.#taps[i] - this.#taps[i - 1];
		}
		const avg = total / (this.#taps.length - 1);
		this.#bpm = clamp(Math.round(60_000 / avg), bpmMin(), bpmMax());
		this.#running = true;
		log(
			`tap ${this.#taps.length}: interval=${Math.round(now - (last ?? now))}ms avg=${Math.round(avg)}ms -> ${this.#bpm} BPM`,
		);

		this.#beginFrom(now);
	}

	/** 叩いた瞬間を拍の頭にする。表示と音の両方を今に合わせる。 */
	#beginFrom(now: number): void {
		this.#anchor = now;
		this.#beatIndex = 0;
		this.#beatInBar = 0;
		this.#schedule();

		if (this.engineNeeded && this.#bpm !== null) {
			this.#engine?.setTempo(this.#bpm, this.beatsPerBar);
			this.#engine?.sync();
			this.#engine?.play();
		}
		// 叩いた拍そのもの。エンジンの `sync` も同じ瞬間を小節の頭として鳴らす。
		this.#flash(this.#advance());
	}

	/** 絶対値でテンポを設定する。プリセット用。**位相は保つ**ので音は途切れない。 */
	setBpm(bpmRaw: unknown): void {
		this.#applyTempo(clamp(Math.round(num(bpmRaw, config().defaultBpm)), bpmMin(), bpmMax()));
	}

	/** 相対でテンポを動かす。増減キー用。未確定なら既定値から始める。 */
	nudge(deltaRaw: unknown): void {
		// **必ず数値化する。** 文字列のままだと `120 + "1"` が "1201" になる。
		const delta = num(deltaRaw, 1);
		const base = this.#bpm ?? config().defaultBpm;
		const next = clamp(Math.round(base + delta), bpmMin(), bpmMax());
		log(`nudge ${delta > 0 ? "+" : ""}${delta}: ${base} -> ${next} BPM`);
		this.#applyTempo(next);
	}

	/**
	 * 音量を絶対値で置く (0〜100 %)。フェーダーキーと設定画面の両方から呼ばれる。
	 *
	 * **端で止まったら何もしない。** 押しっぱなしで下端に着いたあとも書き続けると、
	 * 同じ値の保存が毎回走る。戻り値は丸めた後の値。
	 */
	setVolume(percentRaw: unknown): number {
		const next = clamp(Math.round(num(percentRaw, 100)), 0, 100);
		if (next === this.volumePercent) {
			return next;
		}
		// **元の設定オブジェクトを書き換えない。** SDK から渡されたものをそのまま
		// 持っているので、書き換えると呼び元の控えまで動く。
		this.#config = { ...this.#config, volume: next };
		log(`volume: ${next}% (gain ${this.gain.toFixed(3)})`);
		this.#engine?.setVolume(this.gain);
		// **キーから動かしたぶんは自分で保存する。** 設定画面と違って
		// Stream Deck は書き戻してくれない。
		persist({ ...this.#config });
		this.#emit();
		return next;
	}

	/**
	 * 小節の頭を別のトーンにするかを切り替える。
	 *
	 * **拍の位置は動かさない。** 変わるのは 1 拍目に**どの声を鳴らすか**だけで、
	 * 切れば拍の音に譲る (→ `units.ts`)。エンジンも格子には触らない。
	 *
	 * 音量と同じく**キーから変えたぶんは自分で保存する** — 設定画面からの変更と
	 * 違って Stream Deck は書き戻してくれない。
	 */
	setBar(on: boolean): boolean {
		if (on === this.units.bar) {
			return on;
		}
		// **元の設定オブジェクトを書き換えない** (→ `setVolume`)。
		this.#config = { ...this.#config, bar: on };
		log(`units: bar=${on ? "on" : "off"} (key)`);
		this.#engine?.setUnits(this.units);
		persist({ ...this.#config });
		this.#emit();
		return on;
	}

	/** 今の逆にする。キーが押されたときの入口。 */
	toggleBar(): boolean {
		return this.setBar(!this.units.bar);
	}

	/** 音量を相対で動かす。フェーダーキー用。テンポの `nudge` と同じ形。 */
	nudgeVolume(deltaRaw: unknown): number {
		return this.setVolume(this.volumePercent + num(deltaRaw, 5));
	}

	/**
	 * テンポだけ差し替える。
	 *
	 * **拍の位相は動かさない。** 次に来る拍の時刻を新しい `#anchor` に据え直してから
	 * 間隔を変える。これをしないと `#anchor + beatIndex * interval` の計算上、
	 * 過去の拍位置まで動いてしまい、テンポを変えるたびに拍が飛ぶ。
	 * C 側の `setTempo` も同じ考え方で書いてある (`native/click-engine.c`)。
	 */
	#applyTempo(bpm: number): void {
		const wasRunning = this.#running;
		if (wasRunning && this.#bpm !== null) {
			const interval = 60_000 / this.#bpm;
			this.#anchor = this.#anchor + this.#beatIndex * interval;
			/*
			 * **予約済みの拍はそのまま残す。** `-1` にしておくと次の `#schedule()` で
			 * 0 になり、据え直したアンカー = その拍の時刻をもう一度予約する。
			 *
			 * 0 にすると 1 拍先へずれて、**その拍だけ光らない** — エンジンは
			 * 次に来る拍を動かさない (`setTempo`) ので、音は鳴っているのに
			 * キーが暗いままになる。押しっぱなしの増減では 90ms ごとに予約を
			 * 取り消し続けることになり、**押している間ずっと光らない**。
			 */
			this.#beatIndex = -1;
		} else {
			this.#anchor = Date.now();
			this.#beatIndex = 0;
			this.#beatInBar = 0;
		}

		this.#bpm = bpm;
		this.#running = true;
		// タップ列は無効になったので捨てる。次のタップは新しい列として始まる。
		this.#taps = [];

		this.#schedule();

		if (this.engineNeeded) {
			this.#engine?.setTempo(bpm, this.beatsPerBar);
			if (!wasRunning) {
				// 止まっていたところから始めるときだけ位相を今に合わせる。
				this.#engine?.sync();
			}
			this.#engine?.play();
		}

		if (!wasRunning) {
			/*
			 * **押した瞬間から光らせる。** エンジンは `sync` を受けてその場で
			 * 小節の頭を鳴らすので、ここで光らせないと**音は鳴っているのに
			 * キーは次の拍まで暗いまま**になる (タップキーは既にこうしている)。
			 */
			this.#flash(this.#advance());
			return;
		}
		this.#emit();
	}

	stop(): void {
		clearTimeout(this.#timer);
		clearTimeout(this.#flashTimer);
		this.#timer = undefined;
		this.#flashTimer = undefined;
		this.#running = false;
		this.#beatIndex = 0;
		this.#beatInBar = 0;
		this.#taps = [];
		this.#bpm = null;
		this.#kind = "idle";
		this.#engine?.stop();
		log("metronome stopped");
		this.#emit();
	}

	dispose(): void {
		this.stop();
		this.#engine?.dispose();
	}

	// ------------------------------------------------------------------ 拍

	/** 次の拍を絶対時刻で予約する。発火のたびに再帰的に積み直す。 */
	#schedule(): void {
		clearTimeout(this.#timer);
		if (!this.#running || this.#bpm === null) {
			return;
		}
		const interval = 60_000 / this.#bpm;
		this.#beatIndex += 1;
		const target = this.#anchor + this.soundOffset + this.#beatIndex * interval;
		this.#timer = setTimeout(
			() => {
				this.#flash(this.#advance());
				this.#schedule();
			},
			Math.max(0, target - Date.now()),
		);
	}

	/**
	 * 今この拍の単位を出して、小節の数えを 1 つ進める。
	 *
	 * **エンジン (`native/click-engine.c` の gBeatInBar) と同じ数えかたにする。**
	 * 片方だけ剰余の取りかたを変えると、`1 小節の拍数` を減らした瞬間に絵と音が
	 * 別の拍を頭だと言い出す。
	 */
	#advance(): BeatKind {
		const bpb = this.beatsPerBar;
		const at = this.#beatInBar;
		this.#beatInBar = bpb > 1 ? (at + 1) % bpb : 0;
		return beatKindAt(at, this.groupMask, bpb);
	}

	/** 拍で点灯し、一定時間後に消灯する。 */
	#flash(kind: BeatKind): void {
		clearTimeout(this.#flashTimer);
		this.#kind = kind;
		this.#emit();

		if (kind === "idle" || this.#bpm === null) {
			return;
		}
		const interval = 60_000 / this.#bpm;
		const on = Math.min(config().flashMaxMs, interval * config().flashRatio);
		this.#flashTimer = setTimeout(() => {
			this.#kind = "off";
			this.#emit();
		}, on);
	}
}

/** プラグイン全体で共有する唯一のインスタンス。 */
export const metronome = new Metronome();
