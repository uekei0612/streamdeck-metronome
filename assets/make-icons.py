#!/usr/bin/env python3
"""
アイコンを生成する。

    python3 assets/make-icons.py

Stream Deck に渡すのは PNG で、しかも @1x / @2x の 2 枚ずつ要る。図形を手で
描いて書き出すと、直したくなったときに全サイズを描き直すことになる。
**形を座標で持って全サイズを一気に焼く。**

外部ライブラリは使わない (Pillow も ImageMagick もこの環境に無い)。
0〜100 の正方形の座標で図形を並べ、サブサンプリングして PNG を書くだけ。

アイコンの割り当ては `com.uenokei.metronome.sdPlugin/manifest.json` を参照。
"""

import math
import os
import struct
import zlib

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
IMGS = os.path.join(ROOT, "com.uenokei.metronome.sdPlugin", "imgs")

WHITE = (255, 255, 255, 255)
AMBER = (242, 200, 121, 255)  # config.json の amber。錘だけ挿し色にする
KEY_BG = (20, 20, 20, 255)  # config.json の背景 black
# 塗った上から抜く。**背景がある図では背景に戻す** (穴を開けるのではない)。
ERASE = None

# ------------------------------------------------------------------ 図形

def poly(*points):
    return ("poly", points)


def circle(cx, cy, r):
    return ("circle", (cx, cy, r))


def bar(x1, y1, x2, y2, width):
    """両端が丸い太線。"""
    return ("bar", (x1, y1, x2, y2, width))


def _inside(shape, x, y):
    kind, data = shape
    if kind == "poly":
        inside = False
        n = len(data)
        j = n - 1
        for i in range(n):
            xi, yi = data[i]
            xj, yj = data[j]
            if (yi > y) != (yj > y):
                if x < (xj - xi) * (y - yi) / (yj - yi) + xi:
                    inside = not inside
            j = i
        return inside
    if kind == "circle":
        cx, cy, r = data
        return (x - cx) ** 2 + (y - cy) ** 2 <= r * r
    x1, y1, x2, y2, width = data
    dx, dy = x2 - x1, y2 - y1
    length2 = dx * dx + dy * dy
    t = 0.0 if length2 == 0 else max(0.0, min(1.0, ((x - x1) * dx + (y - y1) * dy) / length2))
    nx, ny = x1 + t * dx, y1 + t * dy
    return (x - nx) ** 2 + (y - ny) ** 2 <= (width / 2) ** 2


# ------------------------------------------------------------------ 描画

def render(size, ops, background=None):
    """
    `ops` は (図形, 色) の並び。**後に置いたものが勝つ**ので、抜きたい場所には
    色に `ERASE` を渡す。輪郭は 1 画素をさらに分割して数え、平均で滑らかにする。
    """
    samples = 6 if size <= 48 else (4 if size <= 160 else 3)
    step = 100.0 / size
    rows = []
    for py in range(size):
        row = bytearray()
        for px in range(size):
            sum_r = sum_g = sum_b = sum_a = 0.0
            for sy in range(samples):
                y = (py + (sy + 0.5) / samples) * step
                for sx in range(samples):
                    x = (px + (sx + 0.5) / samples) * step
                    base = background(x, y) if background else (0, 0, 0, 0)
                    color = base
                    for shape, paint in ops:
                        if _inside(shape, x, y):
                            color = paint if paint else base
                    r, g, b, a = color
                    weight = a / 255.0
                    sum_r += r * weight
                    sum_g += g * weight
                    sum_b += b * weight
                    sum_a += weight
            total = samples * samples
            if sum_a > 0:
                row += bytes(
                    (
                        min(255, round(sum_r / sum_a)),
                        min(255, round(sum_g / sum_a)),
                        min(255, round(sum_b / sum_a)),
                        round(255 * sum_a / total),
                    )
                )
            else:
                row += b"\x00\x00\x00\x00"
        rows.append(row)
    return rows


def write_png(path, size, rows):
    raw = b"".join(b"\x00" + bytes(row) for row in rows)

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(
            ">I", zlib.crc32(tag + data) & 0xFFFFFFFF
        )

    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as out:
        out.write(
            b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9))
            + chunk(b"IEND", b"")
        )


def emit(name, size, ops, background=None):
    path = os.path.join(IMGS, name + ".png")
    write_png(path, size, render(size, ops, background))
    print(f"  {os.path.relpath(path, ROOT)}  {size}x{size}")


def emit_pair(name, size, ops, background=None):
    """@1x と @2x。Stream Deck は Retina では @2x を出す。"""
    emit(name, size, ops, background)
    emit(name + "@2x", size * 2, ops, background)


# ------------------------------------------------------------------ 図案

def metronome(scale=1.0, weight_color=WHITE):
    """
    振り子式メトロノームの側面。台形の本体に斜めのロッド、その上に錘。
    ロッドは**本体を抜いて**表現する。線で描き足すより、小さいサイズで潰れにくい。
    """
    ops = [
        # 本体 (上が細い台形 + 足)。20px でも痩せて見えないよう横幅は目一杯取る
        (poly((41, 4), (59, 4), (92, 84), (92, 94), (8, 94), (8, 84)), WHITE),
        # ロッドの溝
        (bar(50, 78, 58, 22, 10), ERASE),
        # 支点
        (circle(50, 79, 5), WHITE),
        # 錘 (ロッドに直交する板)
        (poly((64.99, 43.66), (63.59, 53.56), (43.79, 50.74), (45.21, 40.84)), weight_color),
    ]
    return _scaled(ops, scale)


def chevrons(scale=1.0):
    """
    上下の山形。テンポの増減。
    **上下の間は広く空ける。** 詰めると 1 個のひし形に見えて増減に読めない。
    """
    ops = [
        (bar(22, 40, 50, 12, 12), WHITE),
        (bar(50, 12, 78, 40, 12), WHITE),
        (bar(22, 60, 50, 88, 12), WHITE),
        (bar(50, 88, 78, 60, 12), WHITE),
    ]
    return _scaled(ops, scale)


def fader(scale=1.0):
    """
    縦のフェーダー。溝につまみが 1 つ。

    **つまみは溝より十分太くする。** 同じ白なので、細いと溝と溶けて
    ただの十字に見える。溝の中心を抜いてあるのは、20px でつまみの位置が
    分かるようにするため (抜かないと上下が繋がって一本の棒になる)。
    """
    ops = [
        # 溝。**細くする** — つまみと同じ太さだと十字にしか見えない
        (bar(50, 8, 50, 92, 11), WHITE),
        # つまみ (溝より上寄り = 音量が上がっている絵)。太さで溝と区別する
        (bar(23, 38, 77, 38, 32), WHITE),
    ]
    return _scaled(ops, scale)


def accent(scale=1.0):
    """
    1 小節ぶんの目盛り。**1 本目だけ高い** = 小節の頭に別のトーン。

    キーの絵 (`render.ts` の `barImage`) と同じ形にしてある。**一覧の 20px では
    文字が描けない**ので、高さの差だけで「頭にアクセント」を言う。差を付けすぎると
    細い 3 本が潰れるので、低い方も十分な高さを残す。
    """
    ops = [
        (bar(20, 88, 20, 24, 16), WHITE),
        (bar(46, 88, 46, 58, 16), WHITE),
        (bar(72, 88, 72, 58, 16), WHITE),
        (bar(98, 88, 98, 58, 16), WHITE),
    ]
    return _scaled(ops, scale)


def bookmark(scale=1.0):
    """しおり。記憶したテンポの呼び出し。"""
    ops = [
        (poly((24, 8), (76, 8), (76, 92), (50, 70), (24, 92)), WHITE),
        # 中央に拍の点。ただの四角形に見えないように
        (circle(50, 36, 9), ERASE),
    ]
    return _scaled(ops, scale)


def _scaled(ops, scale):
    """中心 (50,50) を保ったまま拡大縮小する。"""
    if scale == 1.0:
        return ops
    def s(v):
        return 50 + (v - 50) * scale
    out = []
    for shape, paint in ops:
        kind, data = shape
        if kind == "poly":
            out.append(((kind, tuple((s(x), s(y)) for x, y in data)), paint))
        elif kind == "circle":
            cx, cy, r = data
            out.append(((kind, (s(cx), s(cy), r * scale)), paint))
        else:
            x1, y1, x2, y2, w = data
            out.append(((kind, (s(x1), s(y1), s(x2), s(y2), w * scale)), paint))
    return out


def dark_key(x, y):
    return KEY_BG


def marketplace_bg(x, y):
    """上から下へわずかに暗くする。真っ平らだと安っぽく見える。"""
    t = max(0.0, min(1.0, (x + y * 3) / 400.0))
    top = (0x28, 0x2D, 0x36)
    bottom = (0x14, 0x16, 0x1A)
    return tuple(round(top[i] + (bottom[i] - top[i]) * t) for i in range(3)) + (255,)


# ------------------------------------------------------------------ 出力

def preview(path):
    """
    確認用の一覧。**アイコンは白抜きなので、そのまま開いても白地では見えない。**
    Stream Deck アプリと同じ暗い地に置き、実寸と拡大を並べて焼く。
    """
    sheet_bg = (45, 45, 45, 255)
    glyphs = [metronome(), chevrons(), bookmark(), fader(), accent()]
    # (実際に焼くサイズ, 何倍に引き伸ばして見せるか)。20 と 40 は**ドット等倍で
    # 引き伸ばす**。滑らかに拡大すると潰れているかどうかが分からない。
    views = [(20, 4), (40, 2), (96, 1)]
    sizes = [size * zoom for size, zoom in views]
    pad = 12
    width = pad + sum(s + pad for s in sizes)
    height = pad + len(glyphs) * (max(sizes) + pad)
    canvas = [bytearray(sheet_bg * width) for _ in range(height)]

    y = pad
    for ops in glyphs:
        x = pad
        for source, zoom in views:
            size = source * zoom
            tile = _zoom(render(source, ops), source, zoom)
            top = y + (max(sizes) - size) // 2
            for row_index, row in enumerate(tile):
                target = canvas[top + row_index]
                for col in range(size):
                    r, g, b, a = row[col * 4 : col * 4 + 4]
                    if a == 0:
                        continue
                    offset = (x + col) * 4
                    for channel, value in enumerate((r, g, b)):
                        under = target[offset + channel]
                        target[offset + channel] = round(
                            (value * a + under * (255 - a)) / 255
                        )
            x += size + pad
        y += max(sizes) + pad

    write_png_rect(path, width, height, canvas)
    print(f"  {path}  {width}x{height}")


def _zoom(rows, size, factor):
    """ドット等倍で引き伸ばす (確認用)。"""
    if factor == 1:
        return rows
    out = []
    for row in rows:
        wide = bytearray()
        for col in range(size):
            wide += row[col * 4 : col * 4 + 4] * factor
        out.extend([wide] * factor)
    return out


def write_png_rect(path, width, height, rows):
    raw = b"".join(b"\x00" + bytes(row) for row in rows)

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(
            ">I", zlib.crc32(tag + data) & 0xFFFFFFFF
        )

    with open(path, "wb") as out:
        out.write(
            b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9))
            + chunk(b"IEND", b"")
        )


def main():
    print("actions")
    emit_pair("actions/tap/icon", 20, metronome())
    emit_pair("actions/nudge/icon", 20, chevrons())
    emit_pair("actions/preset/icon", 20, bookmark())
    emit_pair("actions/volume/icon", 20, fader())
    emit_pair("actions/bar/icon", 20, accent())

    print("keys (プラグインが描き直すまでの初期表示)")
    emit_pair("actions/tap/key", 72, metronome(0.62), dark_key)
    emit_pair("actions/nudge/key", 72, chevrons(0.62), dark_key)
    emit_pair("actions/preset/key", 72, bookmark(0.62), dark_key)
    emit_pair("actions/volume/key", 72, fader(0.62), dark_key)
    emit_pair("actions/bar/key", 72, accent(0.62), dark_key)

    print("plugin")
    emit_pair("plugin/category-icon", 28, metronome())
    emit_pair("plugin/marketplace", 288, metronome(0.60, AMBER), marketplace_bg)


if __name__ == "__main__":
    import sys

    if len(sys.argv) > 2 and sys.argv[1] == "--preview":
        preview(sys.argv[2])
    else:
        main()
