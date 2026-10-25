/**
 * 配色の見本を HTML で書き出す。
 *
 *     npm run preview
 *
 * キーの色は実機に置いてみないと判断しづらいが、1 つずつ設定して確かめるのは
 * 手間がかかる。**実際の描画関数をそのまま呼んで**一覧にすれば、
 * Stream Deck を触らずに全組み合わせを見比べられる。
 *
 * 表示は実寸 (72px) と拡大 (144px) の両方。実機では 72px なので、
 * **小さい方で判別できるか**が判断の基準になる。
 */

import { loadConfigFile } from "./config";
import { writeFileSync } from "node:fs";

import { barImage, keyImage, nudgeImage, presetImage, volumeImage } from "./render";
import { backgroundNames, backgrounds, themeNames, themes } from "./theme";

function cell(image: string, caption: string): string {
	return `<figure><img class="big" src="${image}"><img class="real" src="${image}"><figcaption>${caption}</figcaption></figure>`;
}

function section(title: string, note: string, cells: string[]): string {
	return `<section><h2>${title}</h2><p class="note">${note}</p><div class="grid">${cells.join("")}</div></section>`;
}

// 実機と同じ config.json を読む。見本と実機がずれないようにするため。
loadConfigFile("com.uenokei.metronome.sdPlugin/config.json");

const parts: string[] = [];

// 前景色 — 拍で光った状態と消灯状態を並べる
parts.push(
	section(
		"文字と拍の色 (小節の頭)",
		"拍で全開に光った状態。実機ではここが一番目立つ。",
		themeNames().map((name) => cell(keyImage("accent", 120, { color: name }), themes()[name].label)),
	),
);
parts.push(
	section(
		"文字と拍の色 (停止中)",
		"止まっているとき。色が分からなくならないよう薄く残している。",
		themeNames().map((name) => cell(keyImage("idle", 120, { color: name }), themes()[name].label)),
	),
);

// 拍の段 — 小節 / グループ / 拍 / 消灯。**3+2+2 のような区切りを目で読むためのもの**
parts.push(
	section(
		"拍の濃さ (小節 / グループ / 拍)",
		"上から順に、小節の頭・グループの頭・それ以外の拍・消灯。"
		+ "区切りを耳だけでなく目でも読めるよう、グループを間に置いている。",
		[
			cell(keyImage("accent", 120, { color: "sky" }), "小節"),
			cell(keyImage("group", 120, { color: "sky" }), "グループ"),
			cell(keyImage("beat", 120, { color: "sky" }), "拍"),
			cell(keyImage("off", 120, { color: "sky" }), "消灯"),
			cell(nudgeImage("accent", 5, 120, { color: "mint" }), "増減 小節"),
			cell(nudgeImage("group", 5, 120, { color: "mint" }), "増減 グループ"),
			cell(nudgeImage("beat", 5, 120, { color: "mint" }), "増減 拍"),
			cell(volumeImage("accent", 65, "single", { color: "amber" }), "音量 小節"),
			cell(volumeImage("group", 65, "single", { color: "amber" }), "音量 グループ"),
			cell(volumeImage("beat", 65, "single", { color: "amber" }), "音量 拍"),
		],
	),
);

// 背景色
parts.push(
	section(
		"背景の色",
		"文字はミント固定。明るい背景では前景を自動で濃くしているので、白地でも読める。",
		backgroundNames().map((name) =>
			cell(keyImage("accent", 120, { color: "mint", background: name }), backgrounds()[name].label),
		),
	),
);

// 外枠
parts.push(
	section(
		"外枠",
		"文字と同じ色で描かれる。有無だけを設定する。",
		themeNames().flatMap((name) => [
			cell(keyImage("idle", 120, { color: name, frame: "on" }), `${themes()[name].label} 枠あり`),
		]),
	),
);

// キーの種類
parts.push(
	section(
		"キーの種類",
		"3 種とも同じ拍で光る。",
		[
			cell(keyImage("accent", 128, { color: "sky" }), "タップ"),
			cell(nudgeImage("accent", 5, 128, { color: "mint" }), "増減 +5"),
			cell(nudgeImage("accent", 5, 128, { color: "mint" }, true), "増減 +5 (BPM 表示)"),
			cell(nudgeImage("accent", -1, 128, { color: "rose" }), "増減 -1"),
			cell(presetImage("accent", 100, false, { color: "amber" }), "プリセット"),
			cell(presetImage("accent", 100, true, { color: "amber" }), "プリセット (一致中)"),
			cell(volumeImage("accent", 65, "single", { color: "sky" }), "音量 1 キー"),
			cell(barImage("accent", true, { color: "lime" }), "小節 入"),
			cell(barImage("beat", true, { color: "lime" }), "小節 入 (拍)"),
			cell(barImage("off", false, { color: "lime" }), "小節 切"),
		],
	),
);

// 音量フェーダー。**上下 2 キーは縦に並べて 1 本**になるので、組で見る。
parts.push(
	section(
		"音量フェーダー",
		"上のキーが 50〜100 %、下のキーが 0〜50 %。継ぎ目は丸めていないので、"
		+ "縦に並べると 1 本のトラックに見える。受け持ちの外ではつまみを出さない。",
		[100, 65, 50, 20, 0].flatMap((percent) => [
			cell(volumeImage("accent", percent, "upper", { color: "sky" }), `上 ${percent}%`),
			cell(volumeImage("accent", percent, "lower", { color: "sky" }), `下 ${percent}%`),
		]),
	),
);
parts.push(
	section(
		"音量フェーダー (拍と消音)",
		"拍で光るのは塗りだけ。つまみと数字は変えない — 「今いくつか」を読むキーなので。",
		[
			cell(volumeImage("idle", 65, "single", { color: "sky" }), "停止中"),
			cell(volumeImage("beat", 65, "single", { color: "sky" }), "拍"),
			cell(volumeImage("accent", 65, "single", { color: "sky" }), "小節の頭"),
			cell(volumeImage("accent", 65, "single", { color: "sky" }, true), "消音中"),
			cell(volumeImage("accent", 0, "single", { color: "sky" }), "0 %"),
		],
	),
);

// 明るい背景での全前景色
parts.push(
	section(
		"白地での文字と拍の色",
		"淡い色をそのまま置くと消えるため、背景の明るさに応じて自動で濃く描き直す。",
		themeNames().map((name) =>
			cell(keyImage("accent", 120, { color: name, background: "white" }), themes()[name].label),
		),
	),
);

// 組み合わせ例
const combos: Array<[string, string, string, string]> = [
	["white", "none", "black", "既定"],
	["amber", "none", "wine", "アンバー / ワイン"],
	["mint", "none", "moss", "ミント / モス"],
	["sky", "none", "navy", "スカイ / ネイビー"],
	["lavender", "none", "plum", "ラベンダー / プラム"],
	["lime", "none", "olive", "ライム / オリーブ"],
	["rose", "on", "black", "ローズ / 枠あり"],
	["sky", "on", "charcoal", "スカイ / 枠あり"],
	["sky", "none", "white", "スカイ / 白地"],
	["coral", "on", "paper", "コーラル / ペーパー"],
	["indigo" in {} ? "white" : "lavender", "none", "silver", "ラベンダー / シルバー"],
];
parts.push(
	section(
		"組み合わせ例",
		"同系色でまとめると落ち着き、枠を足すと輪郭が立つ。",
		combos.map(([color, frame, background, label]) =>
			cell(keyImage("accent", 120, { color, frame, background }), label),
		),
	),
);

const html = `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><title>メトロノーム 配色見本</title>
<style>
  body { background: #0b0b0b; color: #ddd; font-family: -apple-system, "Hiragino Sans", sans-serif; padding: 24px 32px; }
  h1 { font-size: 20px; font-weight: 600; }
  h2 { font-size: 15px; font-weight: 600; margin: 28px 0 4px; color: #fff; }
  .note { margin: 0 0 12px; font-size: 12px; color: #888; }
  .grid { display: flex; flex-wrap: wrap; gap: 18px; }
  figure { margin: 0; text-align: center; }
  img.big { width: 96px; height: 96px; border-radius: 10px; display: block; }
  img.real { width: 72px; height: 72px; border-radius: 8px; display: block; margin: 6px auto 0; }
  figcaption { font-size: 11px; color: #999; margin-top: 6px; }
  .legend { font-size: 12px; color: #777; border-top: 1px solid #222; margin-top: 32px; padding-top: 12px; }
</style></head>
<body>
<h1>メトロノーム 配色見本</h1>
<p class="note">各マスは上が拡大 (96px)、下が実機と同じ 72px。<strong>下の小さい方で判別できるか</strong>が基準。</p>
${parts.join("\n")}
<p class="legend">生成: src/preview.ts — 実際の描画関数 (render.ts) をそのまま呼んでいるので、実機の見た目と一致する。</p>
</body></html>`;

const out = process.argv[2] ?? "preview.html";
writeFileSync(out, html);
console.log(`書き出しました: ${out}`);
