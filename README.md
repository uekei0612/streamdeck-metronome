# Tap Metronome for Stream Deck

A practice metronome for the Elgato Stream Deck. Tap the tempo on a key, and the keys flash on the beat.
The click comes from a resident audio engine, so changing the tempo never drops a beat.

[日本語は下にあります](#日本語)

## Features

| Action | What it does |
|---|---|
| **Tap Metronome** | Tap along to set the tempo; the key flashes on the beat. Long-press to stop. |
| **Tempo +/-** | Nudge the tempo. Hold to keep changing. |
| **Click Volume** | Raise or lower the click volume. Stack two keys to make one fader. |
| **Bar Accent** | Toggle a different tone on the downbeat. |
| **Tempo Preset** | Recall a saved tempo. Long-press to store the current one. |

Also in the settings:

- Beats per bar, and which units light up (bar / group / beat / division)
- Choice of audio output device, and latency compensation so the flash lines up with the sound
- **MIDI clock out** (24 PPQN, with Start / Stop) to sync delays and other gear. It keeps running even with the click muted
- Key colors

## Requirements

- **macOS 12 or later** (the audio engine uses CoreAudio; Windows is not supported)
- Stream Deck 7.1 or later
- Apple Silicon or Intel

## Install

Download `com.uenokei.metronome.streamDeckPlugin` from [Releases](../../releases) and double-click it.

## Build from source

```bash
npm install
npm run build                                   # native engine (clang) + plugin.js
npx streamdeck link com.uenokei.metronome.sdPlugin
npm run emulate                                 # tests, no Stream Deck needed
```

Requires the Xcode Command Line Tools for `clang`.

The UI and code comments are in Japanese.

## License

[MIT](LICENSE)

---

## 日本語

Elgato Stream Deck 用の練習用メトロノームです。キーを叩いてテンポを決めると、キーが拍に合わせて点滅します。
クリック音は常駐のオーディオエンジンが鳴らすので、テンポを変えても音が途切れません。

### できること

| アクション | 内容 |
|---|---|
| **Tap Metronome** | 拍に合わせて叩くとテンポが決まり、キーが拍で点滅します。長押しで停止。 |
| **Tempo +/-** | テンポを増減します。押しっぱなしで連続して変わります。 |
| **Click Volume** | クリック音の音量を上げ下げします。上下 2 キーで 1 本のフェーダーにもできます。 |
| **Bar Accent** | 小節の頭を別のトーンにするかを切り替えます。 |
| **Tempo Preset** | 登録したテンポに切り替えます。長押しで現在のテンポを記憶します。 |

設定画面では、1 小節の拍数と光らせる単位（小節 / グループ / 拍 / ディビジョン）、音の出力先、
音とのずれ補正、**MIDI クロックの送出**（24 PPQN、Start / Stop 付き）、キーの色を選べます。

### 動作環境

- **macOS 12 以降**（音は CoreAudio で鳴らすので、Windows では動きません）
- Stream Deck 7.1 以降
- Apple Silicon / Intel のどちらでも

### 入れ方

[Releases](../../releases) から `com.uenokei.metronome.streamDeckPlugin` を落として、ダブルクリックします。

### ソースからビルドする

上の「Build from source」と同じです。`clang` のために Xcode Command Line Tools が要ります。

### ライセンス

[MIT](LICENSE)
