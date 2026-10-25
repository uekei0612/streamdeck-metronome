/**
 * 設定から見た目の指定を取り出す。
 *
 * 3 種のアクションで同じ 3 項目 (前景・外枠・背景) を扱うので一箇所にまとめた。
 */

import type { KeyStyle } from "./theme";

export function styleOf(settings: { color?: string; frame?: string; background?: string }): KeyStyle {
	return { color: settings.color, frame: settings.frame, background: settings.background };
}

/**
 * プリセットキー用。**外枠の指定を落とす。**
 *
 * プリセットの枠は「今このテンポが鳴っている」の合図に使うため、利用者が枠を
 * 出せると見分けが付かなくなる。過去に保存された値が残っていても効かないよう、
 * ここで確実に捨てる。
 */
export function presetStyleOf(settings: { color?: string; background?: string }): KeyStyle {
	return { color: settings.color, background: settings.background, frame: undefined };
}
