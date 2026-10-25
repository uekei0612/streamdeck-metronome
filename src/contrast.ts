/**
 * 前景色を背景に対して読める明るさへ寄せる。
 *
 * 背景に白を選べるようにすると、淡い前景色 (ミントやライム) はそのままでは
 * 白地に溶けて消える。かといって色ごとに「明るい版・暗い版」を用意すると
 * 一覧が倍になり選ぶのが面倒になる。
 *
 * **選んだ色は 1 つのまま、背景との対比が足りなければ自動で濃く (または淡く) する。**
 * 色味は保たれるので、ミントを選べば白地では深いミントになる。
 *
 * 判定は WCAG の相対輝度とコントラスト比を使う。72x72 の小さな表示なので、
 * 本文向けの 4.5 ではなく大きめの文字向けの 3.5 を下限とし、
 * それを満たすまで段階的に寄せる。
 */

const TARGET_RATIO = 3.5;
/** 1 段あたりの寄せ幅。細かすぎると回数が増え、粗いと色が飛ぶ。 */
const STEP = 0.08;
const MAX_STEPS = 12;

type Rgb = { r: number; g: number; b: number };

function parse(hex: string): Rgb {
	const value = hex.replace("#", "");
	return {
		r: parseInt(value.slice(0, 2), 16),
		g: parseInt(value.slice(2, 4), 16),
		b: parseInt(value.slice(4, 6), 16),
	};
}

function toHex({ r, g, b }: Rgb): string {
	const part = (n: number): string =>
		Math.max(0, Math.min(255, Math.round(n)))
			.toString(16)
			.padStart(2, "0");
	return `#${part(r)}${part(g)}${part(b)}`;
}

/** WCAG の相対輝度。 */
export function luminance(hex: string): number {
	const { r, g, b } = parse(hex);
	const channel = (v: number): number => {
		const c = v / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** コントラスト比 (1〜21)。 */
export function contrastRatio(a: string, b: string): number {
	const la = luminance(a);
	const lb = luminance(b);
	const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
	return (hi + 0.05) / (lo + 0.05);
}

/** 黒 (`amount` が正) または白 (負) へ寄せる。色相はおおむね保たれる。 */
function shift(rgb: Rgb, amount: number): Rgb {
	const target = amount > 0 ? 0 : 255;
	const t = Math.abs(amount);
	return {
		r: rgb.r + (target - rgb.r) * t,
		g: rgb.g + (target - rgb.g) * t,
		b: rgb.b + (target - rgb.b) * t,
	};
}

/**
 * 背景に対して読める前景色を返す。足りていればそのまま返す。
 *
 * 背景が明るければ暗く、暗ければ明るく寄せる。
 */
export function readable(foreground: string, background: string): string {
	if (contrastRatio(foreground, background) >= TARGET_RATIO) {
		return foreground;
	}
	// 背景が明るいなら前景を暗く。暗いなら明るく。
	const direction = luminance(background) > 0.18 ? 1 : -1;

	let rgb = parse(foreground);
	for (let i = 0; i < MAX_STEPS; i += 1) {
		rgb = shift(rgb, direction * STEP);
		const candidate = toHex(rgb);
		if (contrastRatio(candidate, background) >= TARGET_RATIO) {
			return candidate;
		}
	}
	return toHex(rgb);
}
