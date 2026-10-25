/**
 * 調整用パラメータの外出し。
 *
 * 配色や各種しきい値は好みで変えたくなるが、そのたびに TypeScript を書き換えて
 * ビルドし直すのは重い。**`<uuid>.sdPlugin/config.json` を起動時に読む**ことで、
 * ファイルを編集してプラグインを再起動するだけで反映できるようにする。
 *
 * ファイルが無い・壊れている場合は**既定値でそのまま動く**。設定ミスで
 * メトロノームが起動しなくなる方が困るため、読めない項目は黙って既定に倒す。
 *
 * 環境ごとのパス解決はここでは行わない。実機は ESM、検証スクリプトは CJS で
 * 動くため `import.meta` を使うと片方が壊れる。**呼び出し側がパスを渡す。**
 */

import { readFileSync } from "node:fs";

export type Swatch = { label: string; hex: string };

/**
 * クリック音の音色。エンジンはこの値をそのまま波形に落とす (→ `native/click-engine.c`)。
 * 配色と同じく**名前付きの一覧**にしてあり、設定画面から選ぶ。
 *
 * **声は 4 つ**で、単位と 1 対 1 に対応する (小節 / グループ / 拍 / ディビジョン)。
 * グループは**小節と拍の間**に置く — 高さも音量も中間にしないと、区切りが
 * 小節の頭に聞こえる。
 */
export type Click = {
	label: string;
	/** sine / square / triangle / noise。noise は音程を持たない。 */
	wave: string;
	/** 4 つの単位それぞれの高さ (Hz)。 */
	barFreq: number;
	groupFreq: number;
	beatFreq: number;
	divisionFreq: number;
	/** 減衰の時定数 (ms)。小さいほど短く鋭い。 */
	decayMs: number;
	/** 音の長さ (ms)。減衰より十分長く取らないと途中で切れる。 */
	lengthMs: number;
	/** 4 種の音量比。全体の音量は設定画面側。 */
	barGain: number;
	groupGain: number;
	beatGain: number;
	divisionGain: number;
};

export type Config = {
	/** 文字・拍・枠に使う色。 */
	themes: Record<string, Swatch>;
	/** 背景色。文字が読めなくならない範囲で。 */
	backgrounds: Record<string, Swatch>;
	/** クリック音の音色。 */
	clicks: Record<string, Click>;

	/** 既定で選ばれる色・音色。 */
	defaultTheme: string;
	defaultBackground: string;
	defaultClick: string;

	/** 小節の頭以外の拍の濃さ。 */
	beatOpacity: number;
	/** グループの頭の濃さ。**小節の頭 (1.0) と拍の間**に置く。 */
	groupOpacity: number;
	/** 停止中の濃さ。0 にすると止まっている間どの色か分からなくなる。 */
	idleOpacity: number;
	/** 補助的な文字の濃さ。 */
	subTextOpacity: number;
	/** 外枠の太さ (144 基準)。 */
	frameWidth: number;

	/** 拍の点灯時間の上限 (ms) と、拍間隔に対する割合。短い方を採る。 */
	flashMaxMs: number;
	flashRatio: number;

	/** 長押しと判定する時間 (ms)。 */
	longPressMs: number;

	/** 扱うテンポの範囲。 */
	bpmMin: number;
	bpmMax: number;
	/** 増減キーやプリセットを停止中に押したときの開始テンポ。 */
	defaultBpm: number;

	/** これより短い間隔のタップは二重イベントとみなして捨てる (ms)。 */
	minTapIntervalMs: number;
	/** 直近の間隔がそれまでの平均からこの倍率以上ずれたら叩き直しとみなす。 */
	outlierRatio: number;

	/** 増減キーの連続動作。押しっぱなしで効く。 */
	repeatDelayMs: number;
	repeatStartMs: number;
	repeatFastMs: number;
	accelerateAfterMs: number;
};

export const DEFAULTS: Config = {
	themes: {
		white: { label: "ホワイト", hex: "#e9edf0" },
		amber: { label: "アンバー", hex: "#f2c879" },
		mint: { label: "ミント", hex: "#84dcb8" },
		sky: { label: "スカイ", hex: "#8ecdf0" },
		lavender: { label: "ラベンダー", hex: "#bda9ee" },
		rose: { label: "ローズ", hex: "#f0a5bb" },
		coral: { label: "コーラル", hex: "#f5ad8e" },
		lime: { label: "ライム", hex: "#c6dd86" },
	},
	backgrounds: {
		black: { label: "ブラック", hex: "#141414" },
		charcoal: { label: "チャコール", hex: "#2c3238" },
		slate: { label: "スレート", hex: "#25303d" },
		navy: { label: "ネイビー", hex: "#1b2c4a" },
		moss: { label: "モス", hex: "#1e3527" },
		plum: { label: "プラム", hex: "#33203f" },
		wine: { label: "ワイン", hex: "#3d1f2a" },
		olive: { label: "オリーブ", hex: "#333517" },
		teal: { label: "ティール", hex: "#14302f" },
		indigo: { label: "インディゴ", hex: "#1e2040" },
		brown: { label: "ブラウン", hex: "#2e2118" },
		// 明るい背景。前景は自動で濃く描き直される (→ contrast.ts)
		silver: { label: "シルバー", hex: "#cbd1d6" },
		sage: { label: "セージ", hex: "#ccd7cc" },
		paper: { label: "ペーパー", hex: "#eae3d6" },
		white: { label: "ホワイト", hex: "#f3f5f7" },
	},
	clicks: {
		// classic は常駐エンジン移行時からの音。既定を変えると音が変わってしまう
		// (グループは 以前で足した。拍の 1.5 倍 = 完全 5 度上)
		classic: {
			label: "クラシック",
			wave: "sine",
			barFreq: 1760,
			groupFreq: 1320,
			beatFreq: 880,
			divisionFreq: 880,
			decayMs: 8,
			lengthMs: 30,
			barGain: 0.9,
			groupGain: 0.7,
			beatGain: 0.55,
			divisionGain: 0.25,
		},
		wood: {
			label: "ウッド",
			wave: "sine",
			barFreq: 2400,
			groupFreq: 1900,
			beatFreq: 1500,
			divisionFreq: 1500,
			decayMs: 3,
			lengthMs: 16,
			barGain: 0.95,
			groupGain: 0.75,
			beatGain: 0.6,
			divisionGain: 0.28,
		},
		tick: {
			label: "ティック",
			wave: "noise",
			barFreq: 1,
			groupFreq: 1,
			beatFreq: 1,
			divisionFreq: 1,
			decayMs: 1.5,
			lengthMs: 10,
			barGain: 0.8,
			groupGain: 0.6,
			beatGain: 0.45,
			divisionGain: 0.2,
		},
		beep: {
			label: "ビープ",
			wave: "square",
			barFreq: 1200,
			groupFreq: 1000,
			beatFreq: 800,
			divisionFreq: 800,
			decayMs: 20,
			lengthMs: 45,
			barGain: 0.5,
			groupGain: 0.4,
			beatGain: 0.32,
			divisionGain: 0.15,
		},
		soft: {
			label: "ソフト",
			wave: "triangle",
			barFreq: 1046,
			groupFreq: 880,
			beatFreq: 698,
			divisionFreq: 698,
			decayMs: 18,
			lengthMs: 50,
			barGain: 0.85,
			groupGain: 0.65,
			beatGain: 0.5,
			divisionGain: 0.22,
		},
	},

	defaultTheme: "white",
	defaultBackground: "black",
	defaultClick: "classic",

	beatOpacity: 0.45,
	groupOpacity: 0.72,
	idleOpacity: 0.5,
	subTextOpacity: 0.6,
	frameWidth: 8,

	flashMaxMs: 120,
	flashRatio: 0.35,

	longPressMs: 700,

	bpmMin: 20,
	bpmMax: 400,
	defaultBpm: 120,

	minTapIntervalMs: 50,
	outlierRatio: 1.6,

	repeatDelayMs: 400,
	repeatStartMs: 120,
	repeatFastMs: 50,
	accelerateAfterMs: 1_500,
};

/**
 * 音色 1 つを 4 声に揃える。**欠けた声は隣から埋める。**
 *
 * 声は 3 つ (`accent` / `beat` / `off`) だった。編集した控えが手元に残っている
 * ことがあるので、**古い名前で書いてあるものはそのまま読める**ようにする。
 * 埋められない値だけ既定の音色から借りる — ここで NaN を通すと、エンジンに
 * `c sine NaN …` が飛んで**音が出なくなる**。
 */
function normalizeClick(click: Click): Click {
	const old = click as unknown as Record<string, unknown>;
	const pick = (...names: Array<keyof Click | string>): number | undefined => {
		for (const name of names) {
			const value = old[name as string];
			if (typeof value === "number" && Number.isFinite(value)) {
				return value;
			}
		}
		return undefined;
	};
	const fallback = DEFAULTS.clicks.classic;
	const beatFreq = pick("beatFreq") ?? fallback.beatFreq;
	const beatGain = pick("beatGain") ?? fallback.beatGain;
	return {
		...click,
		wave: typeof click.wave === "string" ? click.wave : fallback.wave,
		barFreq: pick("barFreq", "accentFreq") ?? beatFreq * 2,
		// グループは小節と拍の間。古い控えには無いので**完全 5 度上**で作る。
		groupFreq: pick("groupFreq") ?? beatFreq * 1.5,
		beatFreq,
		divisionFreq: pick("divisionFreq", "offFreq") ?? beatFreq,
		decayMs: pick("decayMs") ?? fallback.decayMs,
		lengthMs: pick("lengthMs") ?? fallback.lengthMs,
		barGain: pick("barGain", "accentGain") ?? beatGain,
		groupGain: pick("groupGain") ?? (beatGain + (pick("barGain", "accentGain") ?? beatGain)) / 2,
		beatGain,
		divisionGain: pick("divisionGain", "offGain") ?? beatGain / 2,
	};
}

let current: Config = DEFAULTS;

export function config(): Config {
	return current;
}

/**
 * 読み込んだ内容を既定値に重ねる。**未知のキーは無視し、欠けた項目は既定のまま**。
 * 配色は丸ごと差し替える (一部だけ足すより、一覧を書き切る方が分かりやすい)。
 */
export function applyConfig(loaded: Partial<Config>): Config {
	const merged: Config = { ...DEFAULTS };
	for (const key of Object.keys(DEFAULTS) as Array<keyof Config>) {
		const value = loaded[key];
		if (value === undefined || value === null) {
			continue;
		}
		if (typeof DEFAULTS[key] === "number" && typeof value !== "number") {
			continue; // 数値のはずが文字列などで来たら無視
		}
		(merged as Record<string, unknown>)[key] = value;
	}
	// 配色が空だと何も描けなくなるので、その場合だけ既定へ戻す。
	if (Object.keys(merged.themes).length === 0) {
		merged.themes = DEFAULTS.themes;
	}
	if (Object.keys(merged.backgrounds).length === 0) {
		merged.backgrounds = DEFAULTS.backgrounds;
	}
	if (Object.keys(merged.clicks).length === 0) {
		merged.clicks = DEFAULTS.clicks;
	} else {
		merged.clicks = Object.fromEntries(
			Object.entries(merged.clicks).map(([name, click]) => [name, normalizeClick(click)]),
		);
	}
	current = merged;
	return current;
}

/**
 * ファイルから読む。読めなければ既定のまま。
 * @returns 読み込めたかどうか。呼び出し側でログに出す用。
 */
export function loadConfigFile(path: string): { ok: boolean; reason?: string } {
	try {
		applyConfig(JSON.parse(readFileSync(path, "utf8")) as Partial<Config>);
		return { ok: true };
	} catch (err) {
		return { ok: false, reason: err instanceof Error ? err.message : String(err) };
	}
}
