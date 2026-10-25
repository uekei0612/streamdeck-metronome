/**
 * 常駐クリックエンジン (`bin/click-engine`) の制御。
 *
 * プロセスは**起動しっぱなし**にして、標準入力にコマンドを流すだけ。
 * オーディオデバイスを開き直さないので、テンポを変えても音が途切れない。
 *
 * 以前の方式 (テンポごとに WAV を作って `afplay` に渡す) は、変更のたびに
 * プロセス起動が必要で、そのたびに一瞬無音になっていた。
 *
 * macOS 専用。起動できない環境では音が出ないだけで、表示は動く。
 */

import streamDeck from "@elgato/streamdeck";

import type { Click } from "./config";
import type { Units } from "./units";
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** バンドルは `<uuid>.sdPlugin/bin/plugin.js` に置かれる。エンジンはその隣。 */
function enginePath(): string {
	return join(dirname(fileURLToPath(import.meta.url)), "click-engine");
}

export type AudioDevice = {
	/** CoreAudio の UID。**設定に保存するのはこれ。** */
	uid: string;
	name: string;
	/** システムの既定出力かどうか。 */
	isDefault: boolean;
};

export type MidiDestination = {
	/** CoreMIDI の uniqueID。**設定に保存するのはこれ。** */
	uniqueID: number;
	name: string;
	/** 口はあるが今つながっていない (Bluetooth や無効な IAC など)。 */
	offline: boolean;
};

/**
 * 一覧の問い合わせ。**常駐しているエンジンには聞かない。**
 * `--list` / `--list-midi` で別プロセスを一瞬起動する。鳴っている最中に
 * 問い合わせても音に触らないし、常駐側に応答用の経路を作らずに済む。
 */
function listFromEngine<T>(flag: string, parse: (fields: string[]) => T): Promise<T[]> {
	return new Promise((resolve) => {
		const bin = enginePath();
		if (!existsSync(bin)) {
			resolve([]);
			return;
		}
		execFile(bin, [flag], { timeout: 5_000 }, (err, stdout) => {
			if (err) {
				streamDeck.logger.error(`${flag} failed: ${err.message}`);
				resolve([]);
				return;
			}
			resolve(
				stdout
					.split("\n")
					.filter((line) => line.includes("\t"))
					.map((line) => parse(line.split("\t"))),
			);
		});
	});
}

/** 出力デバイスの一覧。設定画面の選択肢を組み立てるのに使う。 */
export async function listAudioDevices(): Promise<AudioDevice[]> {
	const devices = await listFromEngine("--list", ([uid, name, isDefault]) => ({
		uid,
		name,
		isDefault: isDefault === "1",
	}));
	streamDeck.logger.info(`audio devices: ${devices.length}`);
	return devices;
}

/** MIDI クロックの送信先の一覧。 */
export async function listMidiDestinations(): Promise<MidiDestination[]> {
	const destinations = await listFromEngine("--list-midi", ([uniqueID, name, offline]) => ({
		uniqueID: Number(uniqueID),
		name,
		offline: offline === "1",
	}));
	streamDeck.logger.info(`midi destinations: ${destinations.length}`);
	return destinations;
}

/**
 * `c` コマンドの組み立て。**波形の名前は空白を含まない前提** (エンジン側が
 * `%15s` で読む)。config.json に妙な値が入っても sine に倒す。
 */
const WAVES = new Set(["sine", "square", "triangle", "noise"]);

function clickCommand(click: Click): string {
	const wave = WAVES.has(click.wave) ? click.wave : "sine";
	return [
		"c",
		wave,
		click.barFreq,
		click.groupFreq,
		click.beatFreq,
		click.divisionFreq,
		click.decayMs,
		click.lengthMs,
		click.barGain,
		click.groupGain,
		click.beatGain,
		click.divisionGain,
	].join(" ") + "\n";
}

function unitsCommand(units: Units): string {
	return `e ${units.bar ? 1 : 0} ${units.beat ? 1 : 0}\n`;
}

export class ClickEngine {
	#proc: ChildProcess | null = null;
	#failed = false;
	/**
	 * 使いたい出力先の UID。空ならシステムの既定出力。
	 * プロセスが落ちて起動し直したときに指定が消えないよう、ここで覚えておく。
	 */
	#device = "";
	/** 音量 (0〜1)。出力先と同じく、起動し直したときに入れ直す。 */
	#gain = 1;
	/** 音色。未設定ならエンジン内蔵の既定 (classic 相当) で鳴る。 */
	#click: Click | null = null;
	/** ディビジョンの分割数。1 で鳴らさない。 */
	#division = 1;
	/** グループが始まる拍のビット。0 で鳴らさない。 */
	#groups = 0;
	/** 小節と拍の入切。 */
	#units: Units = { bar: true, beat: true };
	/** MIDI クロックの送り先 (CoreMIDI の uniqueID)。0 なら送らない。 */
	#midi = 0;
	/** 消音。**止めるのとは別。** MIDI クロックだけ欲しいときに使う。 */
	#muted = false;

	/** 起動していなければ起動する。失敗したら以後あきらめる (毎回試すと煩い)。 */
	#ensure(): ChildProcess | null {
		if (this.#proc) {
			return this.#proc;
		}
		if (this.#failed) {
			return null;
		}

		const bin = enginePath();
		if (!existsSync(bin)) {
			streamDeck.logger.error(`click-engine not found: ${bin} (npm run build を実行)`);
			this.#failed = true;
			return null;
		}

		const proc = spawn(bin, { stdio: ["pipe", "ignore", "pipe"] });
		proc.stderr?.on("data", (chunk: Buffer) => {
			streamDeck.logger.info(`click-engine: ${chunk.toString().trim()}`);
		});
		proc.on("error", (err) => {
			streamDeck.logger.error(`click-engine failed to start: ${err.message}`);
			this.#failed = true;
			this.#proc = null;
		});
		proc.on("exit", (code) => {
			streamDeck.logger.info(`click-engine exited: ${code}`);
			if (this.#proc === proc) {
				this.#proc = null;
			}
		});

		this.#proc = proc;
		if (this.#device) {
			proc.stdin?.write(`d ${this.#device}\n`);
		}
		if (this.#gain !== 1) {
			proc.stdin?.write(`v ${this.#gain}\n`);
		}
		if (this.#click) {
			proc.stdin?.write(clickCommand(this.#click));
		}
		if (this.#division !== 1) {
			proc.stdin?.write(`n ${this.#division}\n`);
		}
		if (this.#groups !== 0) {
			proc.stdin?.write(`g ${this.#groups}\n`);
		}
		if (!this.#units.bar || !this.#units.beat) {
			proc.stdin?.write(unitsCommand(this.#units));
		}
		if (this.#muted) {
			proc.stdin?.write("u 1\n");
		}
		if (this.#midi !== 0) {
			proc.stdin?.write(`k ${this.#midi}\n`);
		}
		return proc;
	}

	#send(command: string): void {
		const proc = this.#ensure();
		proc?.stdin?.write(`${command}\n`);
	}

	/**
	 * 出力先を変える。UID が空、または見つからなければ既定の出力に戻る
	 * (どちらの判断もエンジン側で行う)。
	 *
	 * **切り替えの間はレンダーが止まるので拍の位相がずれる。** 呼び出し側は
	 * 鳴っている最中に変えたなら {@link sync} で合わせ直すこと。
	 */
	setDevice(uid: string): void {
		this.#device = uid;
		// **まだ起動していないなら起動しない。** 設定を読んだだけで音声プロセスが
		// 立ち上がるとデバイスを掴みっぱなしになる。起動時に #ensure が送る。
		if (this.#proc) {
			this.#proc.stdin?.write(`d ${uid}\n`);
		}
	}

	/**
	 * テンポを変える。**次に来る拍の位置は動かさない**ので音は途切れない。
	 * タップに拍を合わせたいときは続けて {@link sync} を呼ぶ。
	 */
	setTempo(bpm: number, beatsPerBar: number): void {
		this.#send(`t ${bpm} ${beatsPerBar}`);
	}

	/** 今この瞬間を 1 拍目にする。 */
	sync(): void {
		this.#send("s");
	}

	/**
	 * 音量 (0〜1)。出力にかける倍率なので、**鳴っている最中に変えても途切れない**。
	 * 停止中に呼ばれてもプロセスは起こさない (起動時に入れ直す)。
	 */
	setVolume(gain: number): void {
		this.#gain = gain;
		this.#proc?.stdin?.write(`v ${gain}\n`);
	}

	/**
	 * 音色を作り直す。エンジンは**使っていない側の波形に書いてから入れ替える**ので、
	 * 鳴っている最中に変えても割れない。
	 */
	setClick(click: Click): void {
		this.#click = click;
		this.#proc?.stdin?.write(clickCommand(click));
	}

	/**
	 * ディビジョンの分割数 (1 で鳴らさない)。
	 *
	 * エンジンは格子の細かさが変わったら**その場で番号を引き直す**ので、
	 * 拍は必ず同じところに残る (拍は格子の整数倍に乗る)。
	 */
	setDivision(count: number): void {
		this.#division = count;
		this.#proc?.stdin?.write(`n ${count}\n`);
	}

	/** グループが始まる拍のビット (0 起点)。0 で鳴らさない。 */
	setGroups(mask: number): void {
		this.#groups = mask;
		this.#proc?.stdin?.write(`g ${mask}\n`);
	}

	/**
	 * 小節と拍の入切。**切った単位は下へ譲る** (小節を切ると 1 拍目は拍の音)。
	 * グループとディビジョンは中身の有無で決まるのでここには無い。
	 */
	setUnits(units: Units): void {
		this.#units = units;
		this.#proc?.stdin?.write(unitsCommand(units));
	}

	/**
	 * MIDI クロックの送り先 (CoreMIDI の uniqueID)。0 で送出を止める。
	 *
	 * 見つからない ID は**エンジン側が「送らない」に倒す**。機材の電源が入って
	 * いなければ口ごと消えるので、設定を保ったまま何も起きないのが正しい。
	 */
	setMidiClock(uniqueID: number): void {
		this.#midi = uniqueID;
		this.#proc?.stdin?.write(`k ${uniqueID}\n`);
	}

	/**
	 * 消音。**{@link stop} とは別物。** 拍は数え続けるので、音を出さずに
	 * MIDI クロックだけ送れる。
	 */
	setMuted(muted: boolean): void {
		this.#muted = muted;
		this.#proc?.stdin?.write(`u ${muted ? 1 : 0}\n`);
	}

	play(): void {
		this.#send("p");
	}

	/** 鳴り止めるだけ。プロセスは残すので次の再生は即座に始まる。 */
	stop(): void {
		if (this.#proc) {
			this.#send("x");
		}
	}

	dispose(): void {
		if (this.#proc) {
			this.#send("q");
			this.#proc = null;
		}
	}
}
