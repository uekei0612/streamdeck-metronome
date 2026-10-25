/**
 * キーに出す画像を SVG で組み立てる。
 *
 * Stream Deck のキーは 72x72 (@2x で 144)。SVG なので実寸は問わないが、
 * 144 基準で描いて縮小されることを前提に線を太めにしてある。
 *
 * キーの種類ごとに見た目は違うが、**拍の点灯は全種類で共通**にして、
 * 並べたときに同じ拍で光るようにする。
 *
 * 色は 1 キーにつき前景 1 色。**小節の頭は全開、それ以外の拍は薄く**出す。
 * 別の色で撃ち分けるより、キーごとの色が保たれて盤面が読みやすい。
 * 外枠と背景は前景とは別に指定できる (→ `theme.ts`)。
 */

import { config } from "./config";
import { readable } from "./contrast";
import type { BeatKind } from "./metronome";
import { jointRadius, SIZE, vRect, type Half } from "./shared/art";
import { backgroundColor, showFrame, themeColor, type KeyStyle } from "./theme";

export type { Half };




function lit(kind: BeatKind): boolean {
	return kind === "beat" || kind === "group" || kind === "accent";
}

/**
 * 拍の濃さ。**小節の頭 = 全開 / グループの頭 = 中間 / 拍 = 薄く**の 3 段。
 *
 * 7/8 を 3+2+2 で鳴らしているとき、**耳だけでなく目でも区切りが読める**ように
 * グループを間に置いた。**鳴らす単位を切っても濃さは変えない** — 光は
 * 「今どこか」を読むためのもので、鳴っているかどうかとは別 (→ `units.ts`)。
 */
function fillOpacity(kind: BeatKind): number {
	const { idleOpacity, beatOpacity, groupOpacity } = config();
	if (!lit(kind)) {
		return idleOpacity;
	}
	if (kind === "accent") {
		return 1;
	}
	return kind === "group" ? groupOpacity : beatOpacity;
}

/** 外枠。文字と同じ色で描く。`force` はプリセットの一致表示用。 */
function frame(style: KeyStyle, force = false): string {
	if (!force && !showFrame(style.frame)) {
		return "";
	}
	const hex = foreground(style);
	const width = config().frameWidth;
	const inset = width / 2;
	return `<rect x="${inset}" y="${inset}" width="${SIZE - width}" height="${SIZE - width}" rx="14" fill="none" stroke="${hex}" stroke-width="${width}"/>`;
}

/**
 * 背景に対して読める前景色。**明るい背景を選ぶと自動で濃くなる。**
 * これが無いと白地で淡い色が消える。
 */
function foreground(style: KeyStyle): string {
	return readable(themeColor(style.color), backgroundColor(style.background));
}

function svg(style: KeyStyle, body: string, forceFrame = false): string {
	const doc = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">
<rect width="${SIZE}" height="${SIZE}" fill="${backgroundColor(style.background)}"/>
${body}
${frame(style, forceFrame)}
</svg>`;
	return `data:image/svg+xml;charset=utf8,${encodeURIComponent(doc)}`;
}

function text(value: string, y: number, size: number, color: string, opacity = 1): string {
	return `<text x="72" y="${y}" fill="${color}" fill-opacity="${opacity}" font-family="Helvetica, Arial, sans-serif" font-size="${size}" font-weight="600" text-anchor="middle">${value}</text>`;
}

/**
 * タップキー。大きな円が拍で光り、下に BPM を出す。
 *
 * @param kind 拍の状態。`idle` はまだ BPM が決まっていない / 停止中。
 * @param bpm 表示する BPM。未確定なら null。
 */
export function keyImage(kind: BeatKind, bpm: number | null, style: KeyStyle = {}): string {
	const hex = foreground(style);
	const on = lit(kind);
	// 点灯時だけ少し大きくして、縮小表示でも拍が分かるようにする。
	const radius = on ? 32 : 28;
	const circle = on
		? `<circle id="beat" cx="72" cy="56" r="${radius}" fill="${hex}" fill-opacity="${fillOpacity(kind)}" stroke="${hex}" stroke-width="6"/>`
		: `<circle id="beat" cx="72" cy="56" r="${radius}" fill="none" stroke="${hex}" stroke-opacity="${config().idleOpacity}" stroke-width="6"/>`;

	const label = bpm === null ? "TAP" : String(bpm);
	return svg(
		style,
		circle + text(label, 122, bpm === null ? 24 : 30, hex, bpm === null ? config().subTextOpacity : 1),
	);
}

/**
 * 増減キー。`+5` のような幅を大きく出す。
 * 拍では上端の細い帯が光る (円にすると押す対象として紛らわしいため)。
 *
 * **現在 BPM は既定で出さない。** 増減キーは何個も並べるものなので、その全部に
 * 同じ数字が出ると盤面がうるさい。BPM はタップキーやプリセットキーで足りる。
 *
 * 非表示でも**増減量の位置と大きさは変えない**。大きくすると 1 キーだけ字面が
 * 太って見え、並べたときに揃わない。
 */
export function nudgeImage(
	kind: BeatKind,
	delta: number,
	bpm: number | null,
	style: KeyStyle = {},
	showBpm = false,
): string {
	const hex = foreground(style);
	const sign = delta > 0 ? "+" : "−"; // U+2212 MINUS SIGN。ハイフンより見やすい
	const label = `${sign}${Math.abs(delta)}`;
	const bar = `<rect id="beat" x="30" y="22" width="84" height="8" rx="4" fill="${hex}" fill-opacity="${fillOpacity(kind)}"/>`;

	const main = text(label, 86, 44, hex);
	if (!showBpm) {
		return svg(style, bar + main);
	}
	return svg(
		style,
		bar + main + text(bpm === null ? "–" : String(bpm), 122, 22, hex, config().subTextOpacity),
	);
}

// ------------------------------------------------------------ 音量フェーダー

/**
 * 文字の帯。**上下 2 キーでは上下で同じだけ削る** — 削り方が違うと 2 枚で
 * 目盛りがずれて 1 本に見えない (totalmix 以前と同じ決めごと)。
 */
const BAND = 44;
/** 単独キーの上の余白。 */
const EDGE = 14;
const TRACK_WIDTH = 22;
const KNOB_WIDTH = 56;
const KNOB_HEIGHT = 18;
/**
 * つまみの周りに空ける背景の縁。
 *
 * **塗りとつまみが同じ色**なので (このプラグインは 1 キー 1 色)、隙間が無いと
 * 溶けて釘のような形に見える。実寸で焼いて分かった。
 */
const KNOB_GAP = 3;

/** この 1 枚が受け持つ音量の範囲 (%)。上下 2 キーは 50 % で分ける。 */
function volumeRange(half: Half): { from: number; to: number } {
	if (half === "upper") return { from: 50, to: 100 };
	if (half === "lower") return { from: 0, to: 50 };
	return { from: 0, to: 100 };
}

/** トラックの上端と下端。継ぎ目に面する側はキーの縁まで伸ばす。 */
function volumeSpan(half: Half): { top: number; bottom: number } {
	return {
		top: half === "upper" ? BAND : half === "lower" ? 0 : EDGE,
		bottom: half === "lower" ? SIZE - BAND : half === "upper" ? SIZE : SIZE - BAND,
	};
}

/**
 * 音量フェーダーキー。縦のトラックにつまみと塗り、帯に数字。
 *
 * **上下 2 キーで 1 本にできる** (`upper` / `lower`)。totalmix のフェーダーと
 * 同じ形で、上キーが 50〜100 %、下キーが 0〜50 % を受け持ち、塗りは下から
 * 積み上がる。**継ぎ目に面する端は丸めない** — 丸めると 1 本ではなく
 * 錠剤が 2 つ縦に並んで見える (→ `shared/art.ts` の `vRect`)。
 *
 * **拍で光るのは塗り**だけにする。この 3 種のキーと違ってフェーダーは
 * 「今いくつか」を読むためのものなので、**つまみと数字は拍で変えない**。
 *
 * @param percent 今の音量 (0〜100 %)
 * @param muted クリック音を切っているか。切っている間は数字の代わりに `MUTE`
 */
export function volumeImage(
	kind: BeatKind,
	percent: number,
	half: Half = "single",
	style: KeyStyle = {},
	muted = false,
): string {
	const hex = foreground(style);
	const { from, to } = volumeRange(half);
	const { top, bottom } = volumeSpan(half);
	const height = bottom - top;
	const x = (SIZE - TRACK_WIDTH) / 2;
	const r = TRACK_WIDTH / 2;
	const joint = jointRadius(half, r);

	const ratio = Math.min(Math.max((percent - from) / (to - from), 0), 1);
	// **整数に丸める。** viewBox 144 = 実寸 72px なので 1 単位が @2x の 1px。
	// 丸めておけば同じ見た目のフレームで SVG が 1 文字も変わらず、`paint()` が
	// 送信を省く (→ `paint.ts`)。
	const y = Math.round(bottom - ratio * height);

	const parts = [
		vRect(x, top, TRACK_WIDTH, height, joint.top, joint.bottom,
			`id="track" fill="${hex}" fill-opacity="0.18"`),
	];

	// 下から積み上がる塗り。**上端はつまみの下に隠れる自由端なので丸めてよい**が、
	// 満ちきって継ぎ目に届いたときだけ角を落とす。
	if (ratio > 0) {
		parts.push(vRect(x, y, TRACK_WIDTH, bottom - y,
			ratio >= 1 ? joint.top : r, joint.bottom,
			`id="fill" fill="${hex}" fill-opacity="${fillOpacity(kind)}"`));
	}

	// つまみ。**自分の受け持ちに値があるときだけ。** 上下 2 キーのちょうど 50 % は
	// 両方の端に出るので、2 枚が 1 本に繋がって見える。
	if (percent >= from && percent <= to) {
		const kx = (SIZE - KNOB_WIDTH) / 2;
		const ky = y - KNOB_HEIGHT / 2;
		const bg = backgroundColor(style.background);
		parts.push(
			`<g id="knob">`
			// 塗りから切り離す縁。**背景色で塗る** (透明にすると塗りが透ける)。
			+ `<rect x="${kx - KNOB_GAP}" y="${ky - KNOB_GAP}" width="${KNOB_WIDTH + KNOB_GAP * 2}"`
			+ ` height="${KNOB_HEIGHT + KNOB_GAP * 2}" rx="${KNOB_HEIGHT / 2 + KNOB_GAP}" fill="${bg}"/>`
			+ `<rect id="cap" x="${kx}" y="${ky}" width="${KNOB_WIDTH}" height="${KNOB_HEIGHT}"`
			+ ` rx="${KNOB_HEIGHT / 2}" fill="${hex}"/>`
			// つまみの筋。**トラックの幅より広く**取って、キャップだと分かるようにする。
			+ `<rect x="${kx + 8}" y="${y - 2}" width="${KNOB_WIDTH - 16}" height="4" rx="2" fill="${bg}"/>`
			+ `</g>`,
		);
	}

	// 帯の文字。**上キーは上端、下キーと単独キーは下端** — キーの外側の縁に置くと、
	// 2 枚並べたときに文字が真ん中に寄らず、トラックが繋がって見える。
	// 消音中は数字の代わりに `MUTE`。**下キーの `VOL` も置き換える** — 2 枚組の
	// どちらを見ても消音が分かるようにする。
	const label = muted ? "MUTE" : half === "lower" ? "VOL" : `${percent}%`;
	const dim = muted || half === "lower";
	parts.push(
		`<g id="value">`
		+ text(label, half === "upper" ? 30 : 136, muted ? 22 : 24, hex,
			dim ? config().subTextOpacity : 1)
		+ `</g>`,
	);

	return svg(style, parts.join(""));
}

/**
 * プリセットキー。登録した BPM を大きく出す。
 *
 * 現在のテンポと一致しているときは**外枠を前景色で描いて**「今これ」を示す。
 * 利用者が枠色を設定していても、一致表示が優先される。
 */
/**
 * 「小節」の入切キー。
 *
 * **設定が音に何をするかをそのまま形にする。** 目盛りを 1 小節ぶん 4 本並べ、
 * 入っていれば 1 本目だけ高く、切っていれば 4 本とも同じ高さ — 切ると 1 拍目が
 * **無音ではなく拍の音**になる、という振る舞いがそのまま絵になる。
 *
 * **拍で光るのは 1 本目だけ。** 光は「今どこか」を読むためのもので、
 * 鳴っているかどうかとは別 (→ `fillOpacity`)。入切は高さと文字の濃さで言う。
 */
export function barImage(kind: BeatKind, on: boolean, style: KeyStyle = {}): string {
	const hex = foreground(style);
	const width = 14;
	const gap = 10;
	const bottom = 86;
	const short = 26;
	const tall = 52;
	const span = width * 4 + gap * 3;
	const left = (SIZE - span) / 2;

	const ticks = [0, 1, 2, 3].map((i) => {
		const head = i === 0;
		const height = head && on ? tall : short;
		const x = left + i * (width + gap);
		// **1 本目だけが拍の目印。** 他は小節の形を出すためだけの飾り。
		const paint = head
			? `id="beat" fill="${hex}" fill-opacity="${fillOpacity(kind)}"`
			: `fill="${hex}" fill-opacity="${config().idleOpacity}"`;
		return `<rect ${paint} x="${x}" y="${bottom - height}"`
			+ ` width="${width}" height="${height}" rx="${width / 2}"/>`;
	}).join("");

	// **読み取り器の目印** (→ `harness.ts` の `shownUnit`)。絵の状態を
	// 文字の濃さから当てさせない。
	return svg(
		style,
		`<g id="${on ? "unit-on" : "unit-off"}">${ticks}</g>`
			+ text("BAR", 122, 26, hex, on ? 1 : config().subTextOpacity),
	);
}

export function presetImage(
	kind: BeatKind,
	presetBpm: number | null,
	active: boolean,
	style: KeyStyle = {},
): string {
	const hex = foreground(style);
	const bar = `<rect id="beat" x="30" y="26" width="84" height="8" rx="4" fill="${hex}" fill-opacity="${fillOpacity(kind)}"/>`;

	const label = presetBpm === null ? "SET" : String(presetBpm);
	return svg(
		style,
		bar +
			text(label, 88, 40, hex, presetBpm === null ? config().subTextOpacity : 1) +
			text("BPM", 118, 18, hex, config().subTextOpacity),
		active,
	);
}
