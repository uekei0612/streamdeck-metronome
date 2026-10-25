/**
 * メトロノームのテスト。Stream Deck を起動せずに走る。
 *
 *     npm run emulate                  結果だけ
 *     EMULATE_VERBOSE=1 npm run emulate  コアのログ付き
 *
 * **実機で踏んだ不具合はすべてここに回帰テストとして残す。** 実機での確認は
 * 「押してもらう → ログを読む」の往復が要り、しかも落ちてからでないと気づけない。
 */

import { applyConfig, config, DEFAULTS, loadConfigFile } from "./config";
import { bpmMax, bpmMin, metronome, type BeatKind } from "./metronome";
import { longPressMs } from "./press";
import { bool, num, volumeStepOf } from "./settings";
import {
	FakeKey, placeKey, removeKey, runAll, saved, shownBeat, shownUnit, shownVolume, sleep, tapAt,
	test, watchBeats,
} from "./harness";
import { BarUnit } from "./actions/bar-unit";
import { TapMetronome } from "./actions/tap-metronome";
import { PresetTempo } from "./actions/preset-tempo";
import {
	beatKindAt, divisionOf, groupMask, MAX_DIVISION, parseGrouping,
} from "./units";
import { paint } from "./paint";
import { contrastRatio, luminance, readable } from "./contrast";
import { presetStyleOf } from "./style";
import { keyImage, nudgeImage, presetImage, volumeImage } from "./render";
import { backgroundNames, backgrounds, clickNames, themeNames, themes } from "./theme";

// 実機と同じ config.json を読む。既定値ではなく実際の設定を検証する。
loadConfigFile("com.uenokei.metronome.sdPlugin/config.json");

// ================================================================ テンポ算出

test("タップからテンポを出す", async (t, engine) => {
	await tapAt(120, 5);
	t.near("BPM が叩いた間隔と一致", metronome.bpm, 120, 8);
	t.ok("再生状態になる", metronome.running);
	t.ok("エンジンに play が届く", engine.playing);
	t.equal("エンジンのテンポも一致", engine.tempo?.bpm, metronome.bpm);
	t.ok("タップでは sync を送る (拍を叩いた瞬間に合わせる)", engine.commands.includes("sync"));
});

test("遅いテンポでも出る", async (t) => {
	await tapAt(60, 4);
	t.near("60 BPM", metronome.bpm, 60, 5);
});

test("2 回だけのタップでも出る", async (t) => {
	await tapAt(150, 2);
	t.near("150 BPM", metronome.bpm, 150, 10);
});

/*
 * 間隔が取れるまで無音だと、押しても何も起きないように見えて叩き直してしまう。
 * 1 回目から鳴らし、2 回目以降は叩いた間隔に譲る。
 */
test("1 回のタップで既定のテンポから始まる", (t, engine) => {
	metronome.tap(8, 3);
	t.equal("既定のテンポになる", metronome.bpm, config().defaultBpm);
	t.ok("鳴り始める", metronome.running && engine.playing);
	t.ok("拍を叩いた瞬間に合わせる", engine.commands.includes("sync"));
});

/*
 * **押した順で見る。** 数えの流れに乗せて叩き始める場面そのもの — 走らせておいて、
 * 途中で 1 回叩き、**小節の数えが飛ばない**ことをキーの絵で確かめる。
 * 単発の呼び出しでは「アクセントが 1 つ増える」形の乱れが出ない。
 */
test("鳴っている最中に 1 回叩いても小節の数えが続く", async (t) => {
	const key = placeKey("k-tap-keep", "tap");
	metronome.setConfig({ beatsPerBar: 4 });
	const probe = watchBeats();
	metronome.setBpm(400); // 150ms 間隔
	await sleep(500); // 3 拍ほど進める。**拍と拍の間**で叩くのが肝
	metronome.tap(8, 3); // ← ここで流れが切れないこと
	await sleep(1_000);
	probe.stop();

	/*
	 * **時刻で見る。** アクセントの並びだけでは足りない — 拍の頭を叩いた瞬間に
	 * 合わせると、**数えの順番は揃ったまま拍だけが前へ飛ぶ** (実測 50ms)。
	 */
	const gaps = probe.times.slice(1).map((v, i) => v - probe.times[i]);
	const worst = gaps.length ? Math.max(...gaps.map((g) => Math.abs(g - 150))) : Infinity;
	t.ok("拍の間隔が乱れない", worst < 45, `最大ずれ ${Math.round(worst)}ms / ${gaps.map(Math.round).join(",")}`);

	const shown = key.images
		.map((image) => shownBeat({ id: key.id, lastImage: image }).unit)
		.filter((unit) => unit !== null);
	const accents = shown.flatMap((unit, i) => (unit === "accent" ? [i] : []));
	const spacing = accents.slice(1).map((v, i) => v - accents[i]);
	t.ok("アクセントは 4 拍ごとのまま", spacing.length >= 1 && spacing.every((g) => g === 4), shown.join(" "));

	metronome.setConfig({});
	removeKey(key);
});

test("2 回目からは叩いた間隔が勝つ", async (t) => {
	metronome.tap(8, 3);
	t.equal("1 回目は既定", metronome.bpm, config().defaultBpm);
	await sleep(60_000 / 75);
	metronome.tap(8, 3);
	t.near("2 回目で叩いた間隔になる", metronome.bpm, 75, 6);
});

/*
 * プリセットの後や、間が空いてタップ列を捨てた後の 1 回目。
 * ここで既定へ引き戻すと、選んだテンポが勝手に 120 に戻る。
 *
 * **拍にも触らない。** 1 回目は時刻を控えるだけで間隔が無く、テンポを決められない。
 * ここで拍の頭を合わせると、**数えの流れに乗せて叩き始めた 1 発目でその流れが消える**。
 */
test("鳴っている最中の 1 回目は何も動かさない", async (t, engine) => {
	metronome.setBpm(96);
	engine.clear();

	metronome.tap(8, 3);
	t.equal("テンポは変わらない", metronome.bpm, 96);
	t.ok("拍を合わせ直さない", !engine.commands.includes("sync"), engine.commands.join(","));
	t.ok("エンジンに何も送らない", engine.commands.length === 0, engine.commands.join(","));
	t.ok("鳴り続ける", metronome.running);

	// **2 回目からは合わせる。** 間隔が出るので、テンポも拍の頭も叩いた方に従う。
	await sleep(60_000 / 150);
	metronome.tap(8, 3);
	t.near("叩いた間隔になる", metronome.bpm, 150, 8);
	t.ok("ここで拍を合わせる", engine.commands.includes("sync"));
});

// ================================================================ 回帰: 実機で踏んだ不具合

test("回帰: 同一ミリ秒の二重イベントで 400 BPM に張り付かない", (t) => {
	metronome.tap(8, 3);
	metronome.tap(8, 3); // 0ms 間隔。60000/0 = Infinity になっていた
	metronome.tap(8, 3);
	// 二重イベントは捨てられて間隔が出ない → 1 回目の既定テンポのまま動く
	t.equal("既定のテンポのまま", metronome.bpm, config().defaultBpm);
	t.ok("上限に張り付かない", metronome.bpm !== bpmMax(), `bpm=${metronome.bpm}`);
});

test("回帰: 増減の設定値が文字列でも数値として扱われる", (t) => {
	metronome.setBpm(120);
	metronome.nudge("5"); // sdpi-select は文字列で来る。"120" + "5" = "1205" になっていた
	t.equal("文字列 \"5\" が +5", metronome.bpm, 125);
	metronome.nudge("-10");
	t.equal("文字列 \"-10\" が -10", metronome.bpm, 115);
	metronome.nudge(undefined);
	t.equal("未設定なら +1", metronome.bpm, 116);
	metronome.nudge("こわれた値");
	t.equal("不正な値でも既定にフォールバック", metronome.bpm, 117);
});

test("回帰: ゆっくり叩いた直後に速く叩くと追従する", async (t) => {
	await tapAt(70, 4);
	t.near("まず 70 BPM", metronome.bpm, 70, 6);
	// 古い窓が残っていると平均に引きずられて低い値になっていた
	await tapAt(160, 3);
	t.near("速く叩き直すと 160 BPM 付近まで来る", metronome.bpm, 160, 25);
});

test("回帰: 同じ見た目なら画像を再送しない", (t) => {
	const key = placeKey("k-dedup", "tap");
	metronome.setBpm(120);
	const after = key.images.length;
	metronome.setBpm(120); // 同じ値
	metronome.setBpm(120);
	t.equal("同一内容は送られない", key.images.length, after);
	metronome.setBpm(121); // 表示が変わる
	t.ok("変化したら送る", key.images.length > after);
	removeKey(key);
});

// ================================================================ 増減

test("増減は上下限で頭打ちになる", (t) => {
	metronome.setBpm(bpmMax() - 2);
	metronome.nudge(10);
	t.equal("上限で止まる", metronome.bpm, bpmMax());
	metronome.setBpm(bpmMin() + 2);
	metronome.nudge(-10);
	t.equal("下限で止まる", metronome.bpm, bpmMin());
});

test("停止中に増減を押すと既定値から始まる", (t, engine) => {
	metronome.stop();
	t.ok("停止で BPM が消える", metronome.bpm === null);
	engine.clear();
	metronome.nudge(1);
	t.equal("120 + 1 から開始", metronome.bpm, 121);
	t.ok("鳴り始める", engine.playing);
	t.ok("停止からの再開では sync する", engine.commands.includes("sync"));
});

/*
 * エンジンは `sync` を受けた瞬間に小節の頭を鳴らす。**キーも同じ瞬間に光らせる** —
 * 次の拍まで待つと、音は鳴っているのにキーだけ暗いままになる。
 */
test("止まっているところから押すとその場で光る", (t) => {
	const key = placeKey("k-start-flash", "tap");
	const before = key.images.length;
	metronome.setBpm(120);
	t.ok("押した瞬間に描き直す", key.images.length > before, `${key.images.length - before} 枚`);
	t.equal("小節の頭として光る", shownBeat(key).unit, "accent");
	removeKey(key);
});

test("走行中の増減では位相を合わせ直さない", (t, engine) => {
	metronome.setBpm(120);
	engine.clear();
	metronome.nudge(5);
	t.ok("sync は送らない", !engine.commands.includes("sync"), engine.commands.join(","));
	t.ok("テンポだけ送る", engine.commands.some((c) => c.startsWith("setTempo")));
});

// ================================================================ プリセット

test("プリセットはテンポを絶対値で設定する", (t) => {
	metronome.setBpm("100");
	t.equal("文字列でも効く", metronome.bpm, 100);
	metronome.setBpm(9_999);
	t.equal("範囲外は丸められる", metronome.bpm, bpmMax());
	metronome.setBpm("なにか");
	t.equal("不正値は既定へ", metronome.bpm, 120);
});

test("プリセットキーは現在テンポと一致すると強調表示になる", (t) => {
	const key = placeKey("k-preset", "preset", 100);
	metronome.setBpm(100);
	t.ok("一致すると枠が付く", decodeURIComponent(key.lastImage).includes('stroke-width="8"'));
	metronome.setBpm(101);
	t.ok("外れると枠が消える", !decodeURIComponent(key.lastImage).includes('stroke-width="8"'));
	removeKey(key);
});

// ================================================================ 長押し

/**
 * 長押しは**離すのを待たずに閾値で撃つ**。
 *
 * ここは**アクションごと動かす**。`press.ts` だけを見ても、実際に効くかは
 * `onKeyDown` / `onKeyUp` / `onWillDisappear` の配線で決まるため。
 */

/** アクションに渡すイベントの形。 */
const pressOn = (key: FakeKey, settings: Record<string, unknown> = {}): any =>
	({ action: key, payload: { settings } });

/** 閾値を跨ぐまで待つ。**ぎりぎりを狙わない** — 撃つのはタイマー。 */
const pastThreshold = (): Promise<void> => sleep(longPressMs() + 120);

test("タップの長押しは、離す前に止まる", async (t) => {
	const tap = new TapMetronome();
	const key = placeKey("k-hold-tap", "tap");
	metronome.setBpm(120);

	tap.onKeyDown(pressOn(key));
	await pastThreshold();
	// **まだ離していない。** 以前はここで何も起きず、指を離すまで鳴り続けていた。
	t.equal("押している間に止まる", metronome.bpm, null);

	tap.onKeyUp(pressOn(key));
	t.equal("離しても二度は撃たない", metronome.bpm, null);
	removeKey(key);
});

test("タップを短く押しても止まらない", async (t) => {
	// **離したらタイマーを止める**ことの裏取り。止め忘れると、短押しの
	// 0.7 秒後に鳴っているメトロノームが勝手に止まる。
	const tap = new TapMetronome();
	const key = placeKey("k-tap-short", "tap");
	metronome.setBpm(120);

	tap.onKeyDown(pressOn(key));
	await sleep(80);
	tap.onKeyUp(pressOn(key));
	await pastThreshold();

	t.equal("鳴ったまま", metronome.bpm, 120);
	removeKey(key);
});

test("押したままキーが消えたら撃たない", async (t) => {
	const tap = new TapMetronome();
	const key = placeKey("k-tap-gone", "tap");
	metronome.setBpm(120);

	tap.onKeyDown(pressOn(key));
	tap.onWillDisappear(pressOn(key));      // 押したままページを移った
	await pastThreshold();

	t.equal("消えたキーのために止めない", metronome.bpm, 120);
	removeKey(key);
});

test("プリセットの長押しは、離す前に覚える", async (t) => {
	const preset = new PresetTempo();
	const key = new FakeKey("k-hold-preset");
	preset.onWillAppear(pressOn(key, { bpm: 90 }));
	metronome.setBpm(133);

	preset.onKeyDown(pressOn(key, { bpm: 90 }));
	await pastThreshold();
	t.equal("押している間に覚える", key.settings.bpm, 133);

	// **離したときに短押しが続けて効かないこと。** 効くと、覚えた直後に
	// 古い登録値 (90) へ切り替わって、何を覚えたのか分からなくなる。
	await preset.onKeyUp(pressOn(key, { bpm: 90 }));
	t.equal("離しても登録値へ飛ばない", metronome.bpm, 133);

	preset.onWillDisappear(pressOn(key, { bpm: 133 }));
});

test("プリセットを短く押すと登録値へ切り替わる", async (t) => {
	const preset = new PresetTempo();
	const key = new FakeKey("k-preset-short");
	preset.onWillAppear(pressOn(key, { bpm: 90 }));
	metronome.setBpm(133);

	preset.onKeyDown(pressOn(key, { bpm: 90 }));
	await sleep(80);
	await preset.onKeyUp(pressOn(key, { bpm: 90 }));
	t.equal("短押しは今までどおり切り替え", metronome.bpm, 90);

	await pastThreshold();
	t.equal("あとから記憶が飛んでこない", key.settings.bpm, undefined);

	preset.onWillDisappear(pressOn(key, { bpm: 90 }));
});

// ======================================================== 小節の入切

/**
 * 「小節」は**設定画面のチェックボックスと同じ 1 つの値**。キーはそれを
 * 押して変えるだけなので、見るのは **(1) 値が変わるか (2) エンジンへ伝わるか
 * (3) 保存されるか (4) 盤面の全部の絵が揃うか**。
 */
test("押すたびに小節の入切が変わる", (t, engine) => {
	const key = placeKey("k-bar", "bar");
	const bar = new BarUnit();
	metronome.setBpm(120);
	engine.clear();

	t.ok("初めは入っている", metronome.units.bar);
	t.ok("絵も入", shownUnit(key).on);
	t.equal("文字は BAR", shownUnit(key).label, "BAR");

	bar.onKeyDown(pressOn(key));
	t.ok("切れる", !metronome.units.bar);
	t.ok("絵も切", !shownUnit(key).on);
	t.ok("エンジンに伝わる", engine.commands.includes("setUnits 0 1"), engine.commands.join(","));
	// **拍の位置は動かさない。** 変わるのは 1 拍目にどの声を鳴らすかだけ。
	t.ok("拍は合わせ直さない", !engine.commands.includes("sync"), engine.commands.join(","));

	bar.onKeyDown(pressOn(key));
	t.ok("もう一度押すと戻る", metronome.units.bar);
	t.ok("絵も戻る", shownUnit(key).on);
	removeKey(key);
});

test("キーから切った小節は保存される", (t) => {
	// 設定画面からの変更と違って Stream Deck は書き戻してくれない (→ 以前の Persist)。
	const key = placeKey("k-bar-save", "bar");
	new BarUnit().onKeyDown(pressOn(key));

	t.equal("1 回ぶん保存する", saved.length, 1);
	t.equal("小節が切で入る", saved[0]?.bar, false);
	removeKey(key);
});

test("盤面に 2 枚あっても同じ状態を出す", (t) => {
	// 全キー共通の 1 つの値なので、片方を押せばもう片方も変わる。
	const left = placeKey("k-bar-l", "bar");
	const right = placeKey("k-bar-r", "bar");

	new BarUnit().onKeyDown(pressOn(left));
	t.ok("押した方が切", !shownUnit(left).on);
	t.ok("押していない方も切", !shownUnit(right).on);
	removeKey(left);
	removeKey(right);
});

test("設定画面から変えてもキーに出る", (t) => {
	// 購読の通知は拍でしか来ないので、止まっている間は古いままになりやすい
	// (以前で音量について塞いだ穴と同じ形)。
	const key = placeKey("k-bar-pi", "bar");
	t.ok("初めは入", shownUnit(key).on);

	metronome.setConfig({ bar: false });
	t.ok("止まっていても絵が追う", !shownUnit(key).on);
	removeKey(key);
});

test("切ったことはエンジンの units だけで伝える", (t, engine) => {
	// **切る = 1 拍目を無音にすることではない。** 小節の声を止めて拍の声へ譲るのは
	// エンジン (`native/click-engine.c`) の仕事で、こちらが送るのは入切だけ。
	// 余計なものを送ると、拍が跳んだり音が途切れたりする。
	const key = placeKey("k-bar-eng", "bar");
	metronome.setBpm(120);
	engine.clear();

	new BarUnit().onKeyDown(pressOn(key));
	t.equal("送るのは units 1 通だけ", engine.commands.join(","), "setUnits 0 1");
	removeKey(key);
});

test("小節を切っても光り方は変えない", (t) => {
	// 以前の決めごと。**光は「今どこか」を読むためのもの**で、鳴らす単位とは別。
	// ここを連動させると、切った瞬間に小節の頭が読めなくなる。
	metronome.setConfig({ bar: false, beatsPerBar: 4 });
	t.equal("頭は accent のまま", beatKindAt(0, 0, 4), "accent");
	metronome.setConfig({});
});

// ================================================================ 拍の進行

test("拍が指定テンポの間隔で来る", async (t) => {
	metronome.setBpm(120);
	const probe = watchBeats();
	await sleep(2_600);
	probe.stop();
	const gaps = probe.times.slice(1).map((v, i) => v - probe.times[i]);
	const worst = gaps.length ? Math.max(...gaps.map((g) => Math.abs(g - 500))) : Infinity;
	t.ok("500ms 間隔", gaps.length >= 3 && worst < 60, `拍=${gaps.length + 1} 最大ずれ=${worst}ms`);
});

test("テンポ変更後も拍が飛ばず、新しい間隔に移る", async (t) => {
	metronome.setBpm(120);
	const probe = watchBeats();
	await sleep(1_300);
	metronome.setBpm(180); // 走行中に変更
	await sleep(1_400);
	probe.stop();

	const gaps = probe.times.slice(1).map((v, i) => v - probe.times[i]);
	t.ok("拍が続いている", gaps.length >= 4, `拍間隔 ${gaps.length} 個`);
	t.ok("極端に詰まった拍が無い", gaps.every((g) => g > 150), `最小 ${Math.min(...gaps)}ms`);
	const tail = gaps.slice(-2);
	t.ok(
		"末尾が 180 BPM (333ms) に寄る",
		tail.every((g) => Math.abs(g - 333) < 70),
		`末尾 ${tail.join("/")}ms`,
	);
});

/*
 * **エンジンは次に来る拍を動かさない** (`native/click-engine.c` の `setTempo`)。
 * こちらもその拍をそのまま残さないと、**音は鳴っているのにキーだけ光らない**拍が
 * 1 つできる。押しっぱなしの増減では 90ms ごとにこれが起きるので、
 * **押している間ずっと光らなくなる**。
 */
test("走行中にテンポを変えても拍を落とさない", async (t) => {
	metronome.setBpm(120); // 500ms
	const probe = watchBeats();
	await sleep(1_200);
	metronome.setBpm(180); // 333ms
	await sleep(1_400);
	probe.stop();
	const gaps = probe.times.slice(1).map((v, i) => v - probe.times[i]);
	const worst = gaps.length ? Math.max(...gaps) : Infinity;
	t.ok("飛んだ拍が無い", worst < 560, `最大 ${Math.round(worst)}ms / 拍 ${gaps.length + 1} 個`);
});

test("小節の頭にアクセントが付く", async (t) => {
	metronome.setBpm(240); // 250ms 間隔
	const probe = watchBeats();
	await sleep(2_200);
	probe.stop();
	const accents = probe.kinds.filter((k) => k === "accent").length;
	t.ok("4 拍に 1 回", accents >= 1 && accents <= 3, `拍=${probe.kinds.length} アクセント=${accents}`);
});

// ================================================================ 設定の正規化

test("設定値の正規化", (t) => {
	t.equal("数値はそのまま", num(5, 1), 5);
	t.equal("数字の文字列", num("5", 1), 5);
	t.equal("負の文字列", num("-10", 1), -10);
	t.equal("未定義は既定値", num(undefined, 7), 7);
	t.equal("空文字は既定値", num("", 7), 7);
	t.equal("不正文字列は既定値", num("abc", 7), 7);
	t.equal("真偽値はそのまま", bool(false, true), false);
	t.equal("\"false\" は false", bool("false", true), false);
	t.equal("未定義は既定値", bool(undefined, true), true);
});

// ================================================================ 描画への反映

test("増減量がアイコンに出る", (t) => {
	metronome.setBpm(120);
	const { kind, bpm } = metronome.state;
	const plus1 = nudgeImage(kind, 1, bpm);
	const plus5 = nudgeImage(kind, 5, bpm);
	const minus5 = nudgeImage(kind, -5, bpm);

	t.ok("+1 と +5 で絵が変わる", plus1 !== plus5);
	t.ok("+5 と -5 で絵が変わる", plus5 !== minus5);
	t.ok("+ 記号が入る", decodeURIComponent(plus5).includes("+5"));
	t.ok("− 記号が入る", decodeURIComponent(minus5).includes("−5"));
	t.ok("BPM 表示を有効にすれば出る",
		decodeURIComponent(nudgeImage(kind, 5, bpm, {}, true)).includes("120"));
});

test("増減キーは既定で BPM を出さない", (t) => {
	const hidden = decodeURIComponent(nudgeImage("accent", 5, 120, {}));
	t.ok("増減量は出る", hidden.includes("+5"));
	t.ok("BPM は出ない", !hidden.includes(">120<"));

	const shown = decodeURIComponent(nudgeImage("accent", 5, 120, {}, true));
	t.ok("指定すれば出る", shown.includes(">120<"));

	t.ok("表示有無でレイアウトが変わらない",
		hidden.includes('font-size="44"') && shown.includes('font-size="44"'));
	t.equal("差は BPM の行だけ",
		shown.replace(/<text[^>]*font-size="22"[^>]*>[^<]*<\/text>/, "").replace(/\s+/g, ""),
		hidden.replace(/\s+/g, ""));
});

test("設定変更が拍を待たずに反映される", (t) => {
	// 実機の onDidReceiveSettings と同じ経路: state を読んでその場で描き直す
	const key = placeKey("k-live", "nudge", 1);
	metronome.setBpm(120);
	const before = key.images.length;

	const { kind, bpm } = metronome.state;
	paint(key.id, key, nudgeImage(kind, 10, bpm, {})); // 設定変更で +10 になった想定
	t.ok("その場で送られる", key.images.length === before + 1);
	t.ok("新しい値が入っている", decodeURIComponent(key.lastImage).includes("+10"));
	removeKey(key);
});

test("色を選ぶと絵に反映される", (t) => {
	const { kind } = metronome.state;
	const white = decodeURIComponent(keyImage(kind, 120, { color: "white" }));
	const mint = decodeURIComponent(keyImage(kind, 120, { color: "mint" }));

	t.ok("色ごとに絵が変わる", white !== mint);
	t.ok("選んだ色が入っている", mint.includes(themes().mint.hex));
	t.ok("未知の値は既定色に倒れる", decodeURIComponent(keyImage(kind, 120, { color: "存在しない色" })).includes(themes().white.hex));
	t.ok("未指定でも既定色", decodeURIComponent(keyImage(kind, 120)).includes(themes().white.hex));

	for (const name of themeNames()) {
		const image = decodeURIComponent(nudgeImage("accent", 5, 120, { color: name }));
		t.ok(`${themes()[name].label} が描ける`, image.includes(themes()[name].hex));
	}
});

test("小節の頭とそれ以外を濃さで撃ち分ける", (t) => {
	const accent = decodeURIComponent(keyImage("accent", 120, { color: "sky" }));
	const beat = decodeURIComponent(keyImage("beat", 120, { color: "sky" }));
	t.ok("同じ色を使う", accent.includes(themes().sky.hex) && beat.includes(themes().sky.hex));
	t.ok("頭は全開", accent.includes('fill-opacity="1"'));
	t.ok("それ以外は薄い", beat.includes('fill-opacity="0.45"'));
});

test("外枠と背景を別々に設定できる", (t) => {
	const plain = decodeURIComponent(keyImage("idle", 120, {}));
	t.ok("既定では枠を描かない", !plain.includes("stroke-width=\"8\""));
	t.ok("既定の背景はブラック", plain.includes(backgrounds().black.hex));

	const framed = decodeURIComponent(keyImage("idle", 120, { color: "amber", frame: "on" }));
	t.ok("枠は文字と同じ色", framed.includes(themes().amber.hex) && framed.includes('stroke-width="8"'));

	const navy = decodeURIComponent(keyImage("idle", 120, { background: "navy" }));
	t.ok("背景色が変わる", navy.includes(backgrounds().navy.hex) && !navy.includes(backgrounds().black.hex));

	const all = decodeURIComponent(
		keyImage("accent", 120, { color: "mint", frame: "on", background: "plum" }),
	);
	t.ok("色と背景と枠を同時に指定できる",
		all.includes(themes().mint.hex) && all.includes(backgrounds().plum.hex) && all.includes('stroke-width="8"'));

	t.ok("未知の背景は既定に倒れる",
		decodeURIComponent(keyImage("idle", 120, { background: "???" })).includes(backgrounds().black.hex));
	t.ok("未知の枠指定は枠なし扱い",
		!decodeURIComponent(keyImage("idle", 120, { frame: "???" })).includes('stroke-width="8"'));

	for (const name of backgroundNames()) {
		t.ok(`${backgrounds()[name].label} が描ける`,
			decodeURIComponent(keyImage("idle", 120, { background: name })).includes(backgrounds()[name].hex));
	}
});

test("プリセットの外枠は一致表示専用", (t) => {
	const active = decodeURIComponent(presetImage("idle", 100, true, { color: "sky" }));
	t.ok("一致時は枠が出る", active.includes('stroke-width="8"'));

	const inactive = decodeURIComponent(presetImage("idle", 100, false, { color: "sky" }));
	t.ok("非一致では枠が出ない", !inactive.includes('stroke-width="8"'));

	// 過去に保存された frame 設定が残っていても、プリセットでは効かせない。
	const style = presetStyleOf({ color: "sky", frame: "on" } as { color?: string; background?: string });
	t.equal("frame 設定は捨てられる", style.frame, undefined);
	t.ok("非一致なら枠は出ないまま",
		!decodeURIComponent(presetImage("idle", 100, false, style)).includes('stroke-width="8"'));
});

test("キー全体が 1 色でまとまる", (t) => {
	const image = decodeURIComponent(nudgeImage("accent", 5, 120, { color: "mint" }, true));
	t.ok("文字も拍も同じ色", (image.match(new RegExp(themes().mint.hex, "g")) ?? []).length >= 3);
	t.ok("灰色の文字を混ぜない", !image.includes("#8d949b") && !image.includes("#6a6a6a"));
});

test("プリセット未設定でも描ける", (t) => {
	const image = decodeURIComponent(presetImage("idle", null, false));
	t.ok("SET と表示される", image.includes("SET"));
});

// ================================================================ コントラスト

test("全ての色の組み合わせで読める明るさが保たれる", (t) => {
	let worst = { ratio: 99, fg: "", bg: "" };
	let adjusted = 0;

	for (const fg of themeNames()) {
		for (const bg of backgroundNames()) {
			const bgHex = backgrounds()[bg].hex;
			const raw = themes()[fg].hex;
			const used = readable(raw, bgHex);
			if (used !== raw) adjusted += 1;
			const ratio = contrastRatio(used, bgHex);
			if (ratio < worst.ratio) worst = { ratio, fg, bg };
		}
	}

	const combos = themeNames().length * backgroundNames().length;
	t.ok("下限を割る組み合わせが無い", worst.ratio >= 3.4,
		`最小 ${worst.ratio.toFixed(2)} (${worst.fg} / ${worst.bg})`);
	t.ok("必要なものだけ調整している", adjusted > 0 && adjusted < combos,
		`${adjusted}/${combos} 件を調整`);
});

test("明るい背景では前景が濃くなる", (t) => {
	const mint = themes().mint.hex;
	const onWhite = readable(mint, backgrounds().white.hex);
	const onBlack = readable(mint, backgrounds().black.hex);

	t.ok("白地では暗く寄せる", luminance(onWhite) < luminance(mint));
	t.equal("黒地では元のまま", onBlack, mint);
	t.ok("白地でも描ける", decodeURIComponent(
		keyImage("accent", 120, { color: "mint", background: "white" })).includes(onWhite));
});

// ================================================================ 設定ファイル

test("config.json が読み込まれている", (t) => {
	const result = loadConfigFile("com.uenokei.metronome.sdPlugin/config.json");
	t.ok("読める", result.ok, result.reason ?? "");
	t.ok("色が入っている", themeNames().length > 0 && backgroundNames().length > 0);
});

test("設定値が実際に反映される", (t) => {
	// 一時的に差し替えて、描画としきい値が追従するか見る
	applyConfig({
		themes: { neon: { label: "ネオン", hex: "#00ff88" } },
		defaultTheme: "neon",
		frameWidth: 12,
		bpmMax: 200,
	});
	t.ok("差し替えた色が使われる", decodeURIComponent(keyImage("accent", 120, {})).includes("#00ff88"));
	t.ok("枠の太さが変わる", decodeURIComponent(keyImage("idle", 120, { frame: "on" })).includes('stroke-width="12"'));
	metronome.setBpm(999);
	t.equal("上限が config に従う", metronome.bpm, 200);

	// 元に戻す。以降のテストが既定値を前提にしているため。
	loadConfigFile("com.uenokei.metronome.sdPlugin/config.json");
	t.ok("読み直しで戻る", themeNames().includes("white"));
});

test("壊れた設定でも既定値で動く", (t) => {
	const result = loadConfigFile("存在しないファイル.json");
	t.ok("読めなかったと分かる", !result.ok);
	t.ok("色は残っている", themeNames().length > 0);

	applyConfig({ themes: {}, frameWidth: "太い" as never });
	t.ok("空の配色は既定へ戻る", themeNames().length > 0);
	t.equal("型違いは無視される", config().frameWidth, DEFAULTS.frameWidth);
	loadConfigFile("com.uenokei.metronome.sdPlugin/config.json");
});

// ================================================================ 出力先

test("出力先の指定がエンジンに届く", (t, engine) => {
	metronome.setConfig({ outputDevice: "BlackHole2ch_UID" });
	t.equal("エンジンが指定を受け取る", engine.device, "BlackHole2ch_UID");
	t.equal("設定として読み出せる", metronome.outputDevice, "BlackHole2ch_UID");

	engine.clear();
	metronome.setConfig({ outputDevice: "BlackHole2ch_UID" });
	t.ok("同じ値では切り替え直さない", !engine.commands.some((c) => c.startsWith("setDevice")));

	metronome.setConfig({});
	t.equal("未指定は既定の出力に戻る", engine.device, "");
});

// ================================================================ 音量

test("音量がエンジンに届く", (t, engine) => {
	metronome.setConfig({ volume: 100 });
	t.equal("100% はそのまま", engine.gain, 1);

	metronome.setConfig({ volume: 50 });
	t.equal("50% は 2 乗して 0.25", engine.gain, 0.25);

	metronome.setConfig({ volume: 0 });
	t.equal("0% は無音", engine.gain, 0);

	metronome.setConfig({});
	t.equal("未設定は 100%", engine.gain, 1);
});

test("音量は範囲外でも壊れない", (t, engine) => {
	metronome.setConfig({ volume: 500 });
	t.equal("上限で頭打ち", engine.gain, 1);
	metronome.setConfig({ volume: -20 });
	t.equal("下限で頭打ち", engine.gain, 0);
	metronome.setConfig({});
});

/* sdpi-range の値は文字列で来る。"50" のまま計算すると NaN や連結になる。 */
test("回帰: 音量が文字列でも数値として扱われる", (t, engine) => {
	metronome.setConfig({ volume: "50" as never });
	t.equal("文字列 \"50\" が 0.25", engine.gain, 0.25);
	metronome.setConfig({});
});

test("鳴っている最中に音量を変えても途切れない", (t, engine) => {
	metronome.setBpm(120);
	engine.clear();
	metronome.setConfig({ volume: 25 });
	t.ok("音量だけ送る", engine.commands.includes("setVolume 0.0625")); // 25% の 2 乗
	t.ok("拍を合わせ直さない", !engine.commands.includes("sync"));
	t.ok("鳴り続ける", metronome.running && engine.playing);
	metronome.setConfig({});
});

// ======================================================== 音量フェーダー

/**
 * 盤面を模して 4 枚まとめて置く。**1 手ごとに全部の表示を見る。**
 *
 * 音量は**盤面のどのキーからでも同じ 1 つの値**なので、単発で押しても壊れない。
 * 壊れるのは「上キーで上げたのに下キーの絵が古い」のような取り残しなので、
 * 上下 2 キー・単独キー・タップキーを一緒に置く (→ CLAUDE.md「押した順で書く」)。
 */
function volumeBoard() {
	return {
		upper: placeKey("v-up", "volume-upper"),
		lower: placeKey("v-lo", "volume-lower"),
		single: placeKey("v-1", "volume"),
		tap: placeKey("v-tap", "tap"),
	};
}

function removeBoard(board: ReturnType<typeof volumeBoard>): void {
	for (const key of Object.values(board)) removeKey(key);
}

test("フェーダーで音量を上げ下げする", (t, engine) => {
	const b = volumeBoard();
	t.equal("既定は 100%", shownVolume(b.single).label, "100%");

	metronome.nudgeVolume(-5);
	t.equal("押した値になる", metronome.volumePercent, 95);
	t.equal("単独キーに出る", shownVolume(b.single).label, "95%");
	t.equal("上キーにも同じ値が出る", shownVolume(b.upper).label, "95%");
	t.equal("エンジンにも届く", engine.gain, 0.95 ** 2);

	metronome.nudgeVolume(-45);
	t.equal("続けて下がる", shownVolume(b.single).label, "50%");
	removeBoard(b);
});

test("端で止まる。押し続けても壊れない", (t) => {
	const b = volumeBoard();
	for (let i = 0; i < 30; i += 1) metronome.nudgeVolume(-10);
	t.equal("下端で止まる", metronome.volumePercent, 0);
	t.equal("0% と出る", shownVolume(b.single).label, "0%");
	t.equal("塗りは消える", shownVolume(b.single).fill, 0);

	const sent = b.single.images.length;
	metronome.nudgeVolume(-10);
	t.equal("端では絵を送り直さない", b.single.images.length, sent);

	for (let i = 0; i < 30; i += 1) metronome.nudgeVolume(10);
	t.equal("上端でも止まる", metronome.volumePercent, 100);
	removeBoard(b);
});

/*
 * 上下 2 キーは 50% で分け合う。**受け持ちの外ではつまみを出さない** —
 * 出すと 2 枚が別々の位置を指しているように見える。
 */
test("上下 2 キーが 1 本のフェーダーになる", (t) => {
	const b = volumeBoard();

	metronome.setVolume(100);
	t.ok("上キーにつまみ", shownVolume(b.upper).knob);
	t.ok("下キーにはつまみを出さない", !shownVolume(b.lower).knob);
	t.ok("下キーは満ちている",
		shownVolume(b.lower).fill === shownVolume(b.lower).track.bottom - shownVolume(b.lower).track.top);

	metronome.setVolume(20);
	t.ok("下キーにつまみが移る", shownVolume(b.lower).knob);
	t.ok("上キーからは消える", !shownVolume(b.upper).knob);
	t.equal("上キーの塗りも消える", shownVolume(b.upper).fill, 0);

	metronome.setVolume(50);
	t.ok("継ぎ目では両方に出る", shownVolume(b.upper).knob && shownVolume(b.lower).knob);
	t.equal("上キーのつまみは下端", shownVolume(b.upper).knobY, shownVolume(b.upper).track.bottom);
	t.equal("下キーのつまみは上端", shownVolume(b.lower).knobY, shownVolume(b.lower).track.top);
	removeBoard(b);
});

/*
 * **2 枚で同じだけ削る。** 削り方が違うと目盛りがずれて 1 本に見えない。
 * 継ぎ目に面する端はキーの縁 (0 / 144) まで伸ばす — ここで丸めると
 * 錠剤が 2 つ縦に並んで見える (totalmix 以前と同じ誤り)。
 */
test("上下 2 キーの継ぎ目が繋がる", (t) => {
	const upperKey = placeKey("j-up", "volume-upper");
	const lowerKey = placeKey("j-lo", "volume-lower");
	const upper = shownVolume(upperKey);
	const lower = shownVolume(lowerKey);
	t.equal("受け持つ高さが同じ",
		upper.track.bottom - upper.track.top, lower.track.bottom - lower.track.top);
	t.equal("上キーの下端はキーの縁", upper.track.bottom, 144);
	t.equal("下キーの上端はキーの縁", lower.track.top, 0);

	const image = decodeURIComponent(volumeImage("idle", 100, "upper"));
	t.ok("継ぎ目側は角を丸めない (path で出る)", image.includes('<path d="M') && image.includes('id="track"'));
	t.ok("単独キーは普通の角丸のまま",
		decodeURIComponent(volumeImage("idle", 100, "single")).includes('<rect x="61"'));
	removeKey(upperKey);
	removeKey(lowerKey);
});

test("キーから変えた音量は保存される", (t) => {
	const b = volumeBoard();
	metronome.setConfig({ volume: 80, click: "wood", beatsPerBar: 3 });
	t.equal("設定画面ぶんは保存し直さない", saved.length, 0);

	metronome.nudgeVolume(-10);
	t.equal("1 回ぶん保存する", saved.length, 1);
	t.equal("新しい音量が入る", saved.at(-1)?.volume, 70);
	t.equal("他の設定を落とさない", saved.at(-1)?.click, "wood");
	t.equal("拍数も残る", saved.at(-1)?.beatsPerBar, 3);
	removeBoard(b);
});

/* sdpi-select の値は文字列で来る。`"5"` のまま足すと `"1005"` になる。 */
test("回帰: 増減が文字列でも数値として扱われる", (t) => {
	metronome.setVolume(50);
	metronome.nudgeVolume("-10");
	t.equal("文字列 \"-10\" が -10", metronome.volumePercent, 40);
	metronome.nudgeVolume("5");
	t.equal("文字列 \"5\" が +5", metronome.volumePercent, 45);
	metronome.nudgeVolume("こわれた値");
	t.equal("不正な値でも既定の 5", metronome.volumePercent, 50);
});

/*
 * **「下げる」キーに `-5` を入れても下がる。** 向きはキーの役割が決めるので、
 * 設定の符号は捨てる。単独キーのときだけ符号を活かす。
 */
test("上下 2 キーは設定の符号に引きずられない", (t) => {
	t.equal("上げるキーは常に正", volumeStepOf({ step: "-5", half: "upper" }), 5);
	t.equal("下げるキーは常に負", volumeStepOf({ step: "5", half: "lower" }), -5);
	t.equal("単独キーは符号どおり", volumeStepOf({ step: "-10", half: "single" }), -10);
	t.equal("未設定は +5", volumeStepOf({}), 5);
	t.equal("知らない Layout は単独キー扱い", volumeStepOf({ step: "-3", half: "斜め" }), -3);
});

/*
 * 購読の通知は**拍でしか来ない**。設定画面で音量を動かしたときに配らないと、
 * 止まっている間は盤面が永久に古いまま残る。
 */
test("回帰: 止まっていても設定画面の音量が盤面に出る", (t) => {
	const b = volumeBoard();
	metronome.setVolume(100);
	metronome.setConfig({ volume: 40 });
	t.ok("止まったまま", !metronome.running);
	t.equal("単独キーが追従する", shownVolume(b.single).label, "40%");
	t.equal("下キーも追従する", shownVolume(b.lower).knob, true);
	removeBoard(b);
});

test("音を切っている間は MUTE と出る", (t) => {
	const b = volumeBoard();
	metronome.setConfig({ volume: 60, sound: false });
	t.equal("単独キー", shownVolume(b.single).label, "MUTE");
	t.equal("上キー", shownVolume(b.upper).label, "MUTE");
	t.equal("下キーの VOL も置き換える", shownVolume(b.lower).label, "MUTE");
	t.ok("つまみは残る (位置は読める)", shownVolume(b.single).knob);

	metronome.setConfig({ volume: 60, sound: true });
	t.equal("戻すと数字に戻る", shownVolume(b.single).label, "60%");
	t.equal("下キーは名前", shownVolume(b.lower).label, "VOL");
	removeBoard(b);
});

/*
 * フェーダーは「今いくつか」を読むキーなので、**拍で変わるのは塗りだけ**。
 * つまみと数字まで明滅すると値が読みづらい。
 */
test("拍で光るのは塗りだけ", (t) => {
	const beat = shownVolume(paintOnce("f-beat", "beat", 70));
	const accent = shownVolume(paintOnce("f-accent", "accent", 70));
	const idle = shownVolume(paintOnce("f-idle", "idle", 70));
	t.equal("小節の頭は全開", accent.fillOpacity, 1);
	t.equal("それ以外の拍は薄い", beat.fillOpacity, config().beatOpacity);
	t.equal("停止中はさらに薄い", idle.fillOpacity, config().idleOpacity);
	t.ok("つまみは拍で変わらない", accent.knobY === idle.knobY && accent.knob && idle.knob);
	t.equal("数字も変わらない", accent.label, idle.label);
});

/*
 * **読み取り器は知らない絵を投げること** (CLAUDE.md)。黙って既定値を返すと、
 * `render.ts` の目印を替えた瞬間に上のテストが全部空振りしたまま通る。
 */
test("フェーダー以外の絵を渡したら読み取り器が落ちる", (t) => {
	const tap = placeKey("v-not-fader", "tap");
	metronome.setBpm(120);
	let threw = "";
	try {
		shownVolume(tap);
	} catch (err) {
		threw = err instanceof Error ? err.message : String(err);
	}
	t.ok("投げる", threw !== "", threw.slice(0, 60));
	t.ok("直す場所を言う", threw.includes("shownVolume"));
	removeKey(tap);
});

/** 拍の状態を決め打って 1 枚だけ描く。読み取り器は絵の出どころを問わない。 */
function paintOnce(id: string, kind: BeatKind, percent: number): { id: string; lastImage: string } {
	return { id, lastImage: volumeImage(kind, percent, "single") };
}

// ================================================================ 音色

test("音色がエンジンに届く", (t, engine) => {
	metronome.setConfig({ click: "wood" });
	t.equal("選んだ音色になる", engine.click?.label, config().clicks.wood.label);

	engine.clear();
	metronome.setConfig({ click: "wood" });
	t.ok("同じ値では作り直さない", !engine.commands.some((c) => c.startsWith("setClick")));

	metronome.setConfig({});
	t.equal("未設定は既定の音色", engine.click?.label, config().clicks[config().defaultClick].label);
});

test("知らない音色でも落ちない", (t) => {
	metronome.setConfig({ click: "存在しない音色" });
	t.equal("既定に倒れる", metronome.click.label, config().clicks[config().defaultClick].label);
	metronome.setConfig({});
});

test("鳴っている最中に音色を変えても途切れない", (t, engine) => {
	metronome.setBpm(120);
	engine.clear();
	metronome.setConfig({ click: "tick" });
	t.ok("音色だけ送る", engine.commands.some((c) => c.startsWith("setClick")));
	t.ok("拍を合わせ直さない", !engine.commands.includes("sync"));
	t.ok("鳴り続ける", metronome.running && engine.playing);
	metronome.setConfig({});
});

/*
 * config.json は設定画面 (palette.js) も直接読む。ここが欠けると音色の一覧が
 * 空のまま出るが、プラグイン側は既定に倒れるので実行時には気づけない。
 */
test("音色の一覧が config.json に入っている", (t) => {
	t.ok("clicks がある", clickNames().length > 0, `${clickNames().length} 種`);
	t.ok("既定の音色が一覧にある", clickNames().includes(config().defaultClick));
	for (const name of clickNames()) {
		const click = config().clicks[name];
		// **4 声とも埋まっていること。** 欠けると `c sine NaN …` が飛んで音が出ない。
		const voices = [
			click.barFreq, click.groupFreq, click.beatFreq, click.divisionFreq,
			click.barGain, click.groupGain, click.beatGain, click.divisionGain,
		];
		t.ok(
			`${name} の値が揃っている`,
			typeof click.label === "string" &&
				["sine", "square", "triangle", "noise"].includes(click.wave) &&
				click.lengthMs > 0 &&
				click.decayMs > 0 &&
				voices.every((v) => Number.isFinite(v) && v > 0),
			`${click.wave} ${click.lengthMs}ms ${voices.join("/")}`,
		);
		// グループは小節と拍の間。ここが外れると区切りが小節の頭に聞こえる。
		t.ok(
			`${name} のグループが小節と拍の間にある`,
			click.barGain >= click.groupGain && click.groupGain >= click.beatGain,
			`${click.barGain} / ${click.groupGain} / ${click.beatGain}`,
		);
	}
});

// ============================================ 小節 / グループ / 拍 / ディビジョン

test("区切りかたの解釈", (t) => {
	t.equal("足し算で書く", parseGrouping("3+2+2").join(","), "3,2,2");
	t.equal("空白でもよい", parseGrouping("3 2 2").join(","), "3,2,2");
	t.equal("読点でもよい", parseGrouping("3、2、2").join(","), "3,2,2");
	t.equal("数字ひとつ", parseGrouping("3").join(","), "3");
	t.equal("数値で来ても読む", parseGrouping(3).join(","), "3");
	t.equal("空は空", parseGrouping("").length, 0);
	t.equal("未設定は空", parseGrouping(undefined).length, 0);
	t.equal("0 以下は落とす", parseGrouping("3+0+2").join(","), "3,2");
	t.equal("文字だけなら空", parseGrouping("さんびょうし").length, 0);
});

test("グループの頭は 1 拍目から数える", (t) => {
	const bits = (mask: number, bpb: number): string =>
		Array.from({ length: bpb }, (_, i) => ((mask >> i) & 1 ? "G" : ".")).join("");

	t.equal("3+2+2 の 7 拍", bits(groupMask([3, 2, 2], 7), 7), "G..G.G.");
	t.equal("数字ひとつは等分", bits(groupMask([3], 6), 6), "G..G..");
	// **足りなければ繰り返す。** 3+2+2 を 14 拍に書いたら 2 巡ぶん立つ。
	t.equal("足りなければ繰り返す", bits(groupMask([3, 2, 2], 14), 14), "G..G.G.G..G.G.");
	// **余りは切り上げない。** 最後のグループが短くなるだけ。
	t.equal("割り切れなくてもよい", bits(groupMask([3], 8), 8), "G..G..G.");
	t.equal("区切りが無ければ 0", groupMask([], 4), 0);
	t.equal("1 拍の小節では鳴らさない", groupMask([3], 1), 0);
});

test("拍の単位", (t) => {
	const mask = groupMask([3, 2, 2], 7);
	t.equal("1 拍目は小節", beatKindAt(0, mask, 7), "accent");
	t.equal("4 拍目はグループ", beatKindAt(3, mask, 7), "group");
	t.equal("6 拍目はグループ", beatKindAt(5, mask, 7), "group");
	t.equal("2 拍目は拍", beatKindAt(1, mask, 7), "beat");
	t.equal("区切りが無ければ拍", beatKindAt(2, 0, 4), "beat");
	t.equal("1 拍の小節にアクセントは無い", beatKindAt(0, 0, 1), "beat");
});

test("ディビジョンの分割数", (t) => {
	t.equal("未設定は 1 (鳴らさない)", divisionOf(undefined), 1);
	t.equal("文字列でも読む", divisionOf("3"), 3);
	t.equal("上限で頭打ち", divisionOf(99), MAX_DIVISION);
	t.equal("0 以下は 1", divisionOf(0), 1);
	t.equal("不正値は 1", divisionOf("さんれんぷ"), 1);
});

test("単位の指定がエンジンに届く", (t, engine) => {
	metronome.setConfig({ beatsPerBar: 7, group: "3+2+2", division: 3, bar: false });
	t.equal("分割数", engine.division, 3);
	t.equal("グループの頭", engine.groups, groupMask([3, 2, 2], 7));
	t.equal("小節を切った", engine.units.bar, false);
	t.equal("拍は入ったまま", engine.units.beat, true);

	engine.clear();
	metronome.setConfig({ beatsPerBar: 7, group: "3+2+2", division: 3, bar: false });
	t.ok("同じ値では送り直さない", engine.commands.length === 0, engine.commands.join(","));

	metronome.setConfig({});
	t.equal("未設定はディビジョン無し", engine.division, 1);
	t.equal("未設定はグループ無し", engine.groups, 0);
	t.equal("未設定は小節も拍も鳴る", `${engine.units.bar}/${engine.units.beat}`, "true/true");
});

/*
 * **1 小節の拍数を変えるとグループの並びも変わる。** 区切りの文字は同じでも、
 * 小節が長くなれば繰り返すぶんビットが増える。組み立てを 1 か所 (units.ts) に
 * 寄せてあるので、送る側と描く側で食い違わない。
 */
test("拍数を変えるとグループを送り直す", (t, engine) => {
	metronome.setConfig({ beatsPerBar: 7, group: "3+2+2" });
	engine.clear();
	metronome.setConfig({ beatsPerBar: 14, group: "3+2+2" });
	t.equal("14 拍ぶんの並びになる", engine.groups, groupMask([3, 2, 2], 14));
	t.ok("送り直している", engine.commands.some((c) => c.startsWith("setGroups")));
	metronome.setConfig({});
});

/*
 * エンジンは格子の細かさが変わったら番号を引き直す (`native/click-engine.c`)。
 * 拍は格子の整数倍に乗っているので、**同じところに残る**。
 */
test("ディビジョンを切り替えても拍が動かない", (t, engine) => {
	metronome.setBpm(120);
	engine.clear();
	metronome.setConfig({ division: 4 });
	t.ok("分割数だけ送る", engine.commands.includes("setDivision 4"));
	t.ok("拍を合わせ直さない", !engine.commands.includes("sync"));
	t.equal("テンポは変わらない", metronome.bpm, 120);
	metronome.setConfig({});
});

/*
 * **押した順で見る。** 7 拍を 3+2+2 で刻み、盤面の 3 種を並べて 1 拍ごとに
 * 全部の絵を読む。単発では「2 巡目でグループがずれる」が出ない。
 */
test("3+2+2 が小節・グループ・拍の順に光る", async (t) => {
	const keys = [
		placeKey("k-units-tap", "tap"),
		placeKey("k-units-nudge", "nudge", 5),
		placeKey("k-units-preset", "preset", 100),
	];
	metronome.setConfig({ beatsPerBar: 7, group: "3+2+2" });

	const beats = watchBeats();
	// 150ms 間隔。14 拍 = 2.1 秒なので、遅れても 2 巡ぶん取れるだけ待つ。
	metronome.setBpm(400);
	await sleep(2_400);
	beats.stop();

	const expected = "accent beat beat group beat group beat";
	t.equal("コアが返す並び", beats.kinds.slice(0, 14).join(" "), `${expected} ${expected}`);

	// **絵でも確かめる。** 送った画像を 1 枚ずつ濃さに開いて、消灯を除くと
	// 拍の並びがそのまま出る。ここが合わないと、盤面だけ古い段で光っている。
	for (const key of keys) {
		const shown = key.images
			.map((image) => shownBeat({ id: key.id, lastImage: image }).unit)
			.filter((unit) => unit !== null);
		t.equal(`${key.id} の絵`, shown.slice(0, 14).join(" "), `${expected} ${expected}`);
	}

	metronome.setConfig({});
	for (const key of keys) removeKey(key);
});

/*
 * **絵は音の入切に従わない。** 小節を切っても 1 拍目は全開で光る。
 * 光は「今どこか」を読むためのもので、鳴っているかどうかとは別。
 */
test("単位を切っても光り方は変わらない", async (t, engine) => {
	metronome.setConfig({ beatsPerBar: 4, bar: false, beat: false, division: 2 });
	t.equal("小節も拍も切ってある", `${engine.units.bar}/${engine.units.beat}`, "false/false");

	const beats = watchBeats();
	metronome.setBpm(400); // 150ms 間隔
	await sleep(700);
	beats.stop();
	t.ok("拍の数だけ光る", beats.kinds.length >= 3, `${beats.kinds.length} 回`);
	t.ok("薄い拍として光る", beats.kinds.every((k) => k === "beat" || k === "accent"), beats.kinds.join(","));
	metronome.setConfig({});
});

/*
 * 保存済みの `裏拍` は読み替える。**新しい欄が 1 つでも書かれていれば見ない** —
 * 混ぜて読むと「ディビジョンを なし に戻したのに裏拍が鳴る」が起きる。
 */
test("古い裏拍の設定を読み替える", (t, engine) => {
	metronome.setConfig({ offbeat: "both" });
	t.equal("表拍と裏拍 → 2 分割", engine.division, 2);
	t.equal("小節は鳴る", engine.units.bar, true);

	metronome.setConfig({ offbeat: "only" });
	t.equal("裏拍だけ → 2 分割", engine.division, 2);
	t.equal("小節を切る", engine.units.bar, false);
	t.equal("拍も切る", engine.units.beat, false);

	metronome.setConfig({ offbeat: "only", division: 1 });
	t.equal("新しい欄があれば古い値は見ない", engine.division, 1);
	t.equal("入切も既定へ戻る", `${engine.units.bar}/${engine.units.beat}`, "true/true");

	metronome.setConfig({ offbeat: "ura" });
	t.equal("知らない値は鳴らさない扱い", engine.division, 1);
	metronome.setConfig({});
});

test("停止中に出力先を変えても鳴り出さない", (t, engine) => {
	metronome.setConfig({ outputDevice: "dev-a" });
	t.ok("再生は始まらない", !engine.playing);
	t.ok("play は送られない", !engine.commands.includes("play"));
	metronome.setConfig({});
});

/*
 * 出力先を切り替える間はエンジンの再生が止まるので、音だけが表示から遅れる。
 * テンポ変更と違って位相を保っても意味がなく、拍を合わせ直す必要がある。
 */
test("走行中に出力先を変えると拍を合わせ直す", (t, engine) => {
	metronome.setBpm(120);
	engine.clear();

	metronome.setConfig({ outputDevice: "dev-b" });
	t.ok("切り替えを送る", engine.commands.includes("setDevice dev-b"));
	t.ok("拍を合わせ直す", engine.commands.includes("sync"));
	t.ok("鳴り続ける", engine.commands.includes("play"));
	t.ok("テンポは変わらない", metronome.bpm === 120);

	engine.clear();
	metronome.setConfig({ outputDevice: "dev-b", beatsPerBar: 3 });
	t.ok("出力先が同じなら合わせ直さない", !engine.commands.includes("sync"));

	metronome.setConfig({});
});

test("音を切っているときは出力先を変えても鳴らない", (t, engine) => {
	metronome.setBpm(120);
	engine.clear();
	metronome.setConfig({ sound: false, outputDevice: "dev-c" });
	t.ok("切り替えは送る", engine.commands.includes("setDevice dev-c"));
	t.ok("鳴らさない", !engine.commands.includes("play"));
	metronome.setConfig({});
});

// ================================================================ MIDI クロック

test("MIDI クロックの送り先がエンジンに届く", (t, engine) => {
	metronome.setConfig({ midiClock: "1234567" });
	t.equal("送り先が入る", engine.midi, 1234567);
	metronome.setConfig({ midiClock: "" });
	t.equal("空なら送らない", engine.midi, 0);
	metronome.setConfig({});
});

/* 設定値は文字列で来る。数値化を忘れると uniqueID がそのまま壊れる。 */
test("回帰: 送り先が負の uniqueID でも壊れない", (t, engine) => {
	metronome.setConfig({ midiClock: "-1237268775" });
	t.equal("負の値がそのまま届く", engine.midi, -1237268775);
	t.ok("文字列にならない", typeof engine.midi === "number");
	metronome.setConfig({});
});

test("読めない送り先は送らない扱い", (t) => {
	metronome.setConfig({ midiClock: "なにか" });
	t.equal("0 に倒す", metronome.midiClock, 0);
	metronome.setConfig({ midiClock: "なにか", sound: false });
	t.ok("音も無ければエンジンは要らない", !metronome.engineNeeded);
	metronome.setConfig({});
});

/*
 * **音を切っても拍は数え続ける。** ここが「止める」と「消音」を分けた理由で、
 * 音を出さずにラックだけメトロノームに追従させたいときに効く。
 */
test("クリック音を切っても MIDI クロックは出続ける", (t, engine) => {
	metronome.setBpm(120);
	engine.clear();

	metronome.setConfig({ sound: false, midiClock: "555" });
	t.ok("消音を送る", engine.commands.includes("setMuted true"));
	t.ok("送り先を送る", engine.commands.includes("setMidiClock 555"));
	t.ok("止めない", !engine.commands.includes("stop"));
	t.ok("鳴らし続ける", engine.commands.includes("play"));
	t.ok("エンジンが要る", metronome.engineNeeded);

	metronome.setConfig({});
});

test("音も MIDI も無ければエンジンを止める", (t, engine) => {
	metronome.setBpm(120);
	engine.clear();
	metronome.setConfig({ sound: false });
	t.ok("エンジンが要らない", !metronome.engineNeeded);
	t.ok("止める", engine.commands.includes("stop"));
	metronome.setConfig({});
});

test("音を切っていてもタップでエンジンが動く", (t, engine) => {
	metronome.setConfig({ sound: false, midiClock: "777" });
	engine.clear();

	metronome.tap(8, 3);
	t.ok(
		"テンポを送る",
		engine.commands.some((c) => c.startsWith("setTempo")),
	);
	t.ok("拍を合わせる", engine.commands.includes("sync"));
	t.ok("動かす", engine.commands.includes("play"));

	metronome.setConfig({});
});

/* 送り先の切り替えはエンジン側で完結する。拍に触る必要はない。 */
test("送り先を変えても拍を合わせ直さない", (t, engine) => {
	metronome.setConfig({ midiClock: "111" });
	metronome.setBpm(120);
	engine.clear();

	metronome.setConfig({ midiClock: "222" });
	t.ok("送り先だけ送る", engine.commands.includes("setMidiClock 222"));
	t.ok("合わせ直さない", !engine.commands.includes("sync"));
	t.equal("テンポは変わらない", metronome.bpm, 120);

	metronome.setConfig({});
});

test("消音を解くとまた鳴る", (t, engine) => {
	metronome.setConfig({ sound: false, midiClock: "888" });
	metronome.setBpm(120);
	engine.clear();

	metronome.setConfig({ sound: true, midiClock: "888" });
	t.ok("消音を解く", engine.commands.includes("setMuted false"));
	t.ok("送り先は送り直さない", !engine.commands.includes("setMidiClock 888"));

	metronome.setConfig({});
});

// ================================================================ 停止

test("停止するとエンジンも止まる", (t, engine) => {
	metronome.setBpm(120);
	metronome.stop();
	t.ok("エンジンが停止", !engine.playing);
	t.ok("BPM が消える", metronome.bpm === null);
	t.ok("再生状態が解ける", !metronome.running);
});

test("複数キーが同じ拍を受け取る", async (t) => {
	const tap = placeKey("k-multi-tap", "tap");
	const plus = placeKey("k-multi-plus", "nudge", 5);
	metronome.setBpm(180);
	await sleep(1_100);
	t.ok("タップキーが更新される", tap.images.length >= 3, `${tap.images.length} 回`);
	t.ok("増減キーも更新される", plus.images.length >= 3, `${plus.images.length} 回`);
	removeKey(tap);
	removeKey(plus);
});

void runAll();
