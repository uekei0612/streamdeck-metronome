/**
 * キー画像の送出。**前回と同じ画像なら送らない。**
 *
 * Stream Deck との通信は WebSocket 1 本で、`setImage` はそこに SVG を流し込む。
 * 拍ごとに全キーぶん送ると本数が積み上がり、実際に接続が異常切断されて
 * `RangeError: Invalid WebSocket frame: invalid status code 1006` でプラグインが
 * 落ちた (400 BPM × キー数のとき)。
 *
 * 画像は状態が変わったときしか変化しないので、直前の内容と比べて差分だけ送れば
 * 本数を大幅に減らせる。
 */

const lastSent = new Map<string, string>();

export function paint(id: string, act: { setImage(image?: string): Promise<void> }, image: string): void {
	if (lastSent.get(id) === image) {
		return;
	}
	lastSent.set(id, image);
	void act.setImage(image);
}

export function forgetPaint(id: string): void {
	lastSent.delete(id);
}
