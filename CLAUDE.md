# CLAUDE.md

Stream Deck 用の練習メトロノーム (`com.uenokei.metronome`)。**このリポジトリが正**で、
ここで直接開発する。ドキュメント・コメントは日本語。

## コマンド

```bash
npm install
npm run build      # native/click-engine.c (clang, universal) + rollup → *.sdPlugin/bin/
npm run emulate    # Stream Deck 無しのテスト (src/emulate.ts)。落ちると終了コード 1
npm run preview    # キー画像を実寸で並べる (preview.html)
npx streamdeck link com.uenokei.metronome.sdPlugin
npx streamdeck validate com.uenokei.metronome.sdPlugin
```

`clang` には Xcode Command Line Tools が要る。

**`streamdeck restart` は再起動しない** (「Restarted」と出るが pid が変わらない)。ビルドを
実機に反映するには **Stream Deck を終了して起動し直す**。`npm run watch` も同じものを
叩いているので、保存しても実行中のプラグインは古いままのことがある。

**動かしたまま `npm run build` しない。** `bin/click-engine` を上書きして、走っている
エンジンが落ちる。JS だけ直すなら `npx rollup -c` はネイティブに触らない。

## リリース

`manifest.json` の `Version` を上げてコミットし、**同じ版のタグ** (`v0.1.1.0`) を push する。
`.github/workflows/ci.yml` が macOS ランナーでテスト → universal ビルド → validate →
pack → Releases まで行う。タグと `Version` が食い違うと止まる。

**`streamdeck pack` を `.sdPlugin` に直接向けると `manifest.json` を書き直す**
(`--dry-run` でも。末尾の改行が落ちる)。手元で固めるなら写しに対して。

公開版の manifest は `Nodejs.Debug: "disabled"` のまま保つ。

## 作り

- **`metronome.ts` がプラグイン全体で 1 つ。** テンポ・再生状態・エンジンを集約し、
  キー (アクション) は `subscribe` で拍と状態を受けて**自分の絵は自分で描く**
- **コアは SDK もプロセスも知らない。** 音の口 (`ClickEngine`) と画面の口は `plugin.ts` が
  挿す。`emulate.ts` は偽物を挿すので、テンポ計算・拍の位相・画像の重複抑制は本物を通る
- **音は常駐プロセス** (`bin/click-engine`)。標準入力にコマンドを流すだけで、
  デバイスを開き直さないのでテンポを変えても途切れない。MIDI クロック (24 PPQN) もここ
- **拍の単位は `units.ts` の純関数だけで引く** (小節 / グループ / 拍 / ディビジョン)。
  エンジンに送るビットもキーを光らせる種類もここから出す。別々に書くと、絵の拍と
  鳴っている拍が食い違う
- 調整値 (配色・音色・しきい値) は `*.sdPlugin/config.json`。読めなければ既定値で動く

## 押さえるべきこと

- **`@action({ UUID })` は manifest の `Actions[].UUID` と完全一致させる。** ずれると
  イベントが飛んでこない
- **設定画面の値は文字列で来る。** `settings.ts` を通してから数値として使う
  (`120 + "1"` = `"1201"` で 400 BPM に張り付いた)
- **同じ画像は送らない** (`paint.ts`)。拍ごとに全キーぶん送ると WebSocket が切れて落ちる
- **長押しは離すのを待たずに閾値で撃つ** (`press.ts`)。押したままページを移られても撃たない
- **キーから変えた設定は Stream Deck が書き戻さない。** 自分で `setSettings` する (間引いて)
- **SVG の `font-size` は書いた値の半分の px で出る** (viewBox 144 / 実寸 72)。
  `npm run preview` で実寸を見る
- **上下 2 キーで 1 本に見せる絵は、継ぎ目の角を丸めない** (`shared/art.ts` の `vRect`)
- アクションを足したら**一覧のアイコンも足す** (`assets/make-icons.py`)。validate は
  @1x の欠落しか見ないので、忘れても通ってしまう

## テストの書き方

**キー 1 枚を置いて 1 回押す形で書かない。** 実機の不具合はほぼ全部**押した順**で壊れる。
盤面を模したキーをまとめて組み、1 手ごとに関係する全キーの表示を見る。表示は部分文字列
ではなく構造に開いて判定する (`harness.ts`)。

## 設定画面

- ラベルは全角 7 文字まで (sdpi の格子は実質 84px)。名前だけ置く
- 説明は「何が起きるか」だけ。「なぜそうしたか」は書かない
- 内部のファイル名を出さない

## コミット

件名は `要約`、本文に「なぜそうしたか」。
