/**
 * テスト (`npm run emulate`) 用のビルド。
 *
 * **本体と同じ rollup を通す。** 以前は `tsc → CommonJS` だったので、
 * `@elgato/streamdeck` (ESM only) を読むもの — つまり `src/actions/*` — を
 * テストから触れなかった。長押しのように**アクションの配線そのものが仕様**の
 * ところが確かめられないので、totalmix と同じ形に揃えた。
 *
 * 出力は `.emulate/` で、そのまま node で走らせる。
 */

import commonjs from "@rollup/plugin-commonjs";
import nodeResolve from "@rollup/plugin-node-resolve";
import typescript from "@rollup/plugin-typescript";

/** @type {import('rollup').RollupOptions} */
export default {
	// **`src/shared` は `plugins/shared` へのシンボリックリンク。**
	// 実体へ解決されるとプラグインの外になり、TypeScript の filter から
	// 外れて生の .ts が rollup に渡る。
	preserveSymlinks: true,
	input: "src/emulate.ts",
	output: {
		file: ".emulate/emulate.js",
		format: "es",
		sourcemap: true,
	},
	plugins: [
		typescript(),
		nodeResolve({
			browser: false,
			exportConditions: ["node"],
			preferBuiltins: true,
		}),
		commonjs(),
		{
			name: "emit-module-package-file",
			generateBundle() {
				this.emitFile({
					fileName: "package.json",
					source: `{ "type": "module" }`,
					type: "asset",
				});
			},
		},
	],
};
