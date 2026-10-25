/*
 * click-engine — 常駐型のクリック音エンジン。
 *
 * オーディオデバイスを開きっぱなしにして、レンダーコールバックの中でクリックを
 * 合成する。テンポを変えても**デバイスを開き直さないので音が途切れない**。
 * WAV を作って afplay に渡す方式では、テンポ変更のたびにプロセスを起動し直す必要が
 * あり、そのたびに切れ目ができていた。
 *
 * 標準入力から 1 行 1 コマンドで制御する:
 *
 *   t <bpm> <beatsPerBar>   テンポを変える (拍の位置は保つ)
 *   s                       今この瞬間を 1 拍目にする (タップに合わせる)
 *   p                       鳴らす
 *   x                       止める (プロセスは残る)
 *   v <gain>                音量 (0.0〜1.0)
 *   c <波形> <小節 Hz> <グループ Hz> <拍 Hz> <ディビジョン Hz> <減衰 ms> <長さ ms>
 *     <小節音量> <グループ音量> <拍音量> <ディビジョン音量>
 *                           音色を作り直す。波形は sine / square / triangle / noise
 *   n <div>                 ディビジョンの分割数 (1 で鳴らさない)
 *   g <mask>                グループが始まる拍のビット (0 起点。0 で鳴らさない)
 *   e <小節> <拍>           小節と拍の入切 (0/1)
 *   d <uid>                 出力先を変える (空なら既定の出力に戻す)
 *   u <0|1>                 消音。1 で音を止める (拍は数え続ける)
 *   k <uniqueID>            MIDI クロックの送り先 (0 で送らない)
 *   q                       終了
 *
 * `--list` を付けて起動すると出力デバイスの一覧を、`--list-midi` なら MIDI の
 * 送信先一覧を標準出力に出して終了する。設定画面の選択肢はこれで組み立てる。
 *
 * ビルド: clang -O2 -framework AudioToolbox -framework CoreAudio
 *                 -framework CoreMIDI -framework CoreFoundation
 */

#include <AudioToolbox/AudioToolbox.h>
#include <CoreAudio/CoreAudio.h>
#include <CoreMIDI/CoreMIDI.h>
#include <mach/mach_time.h>
#include <math.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define SAMPLE_RATE 44100.0
/* 音色の指定はここまで。これを超える長さは切り詰める。 */
#define MAX_CLICK_MS 200.0

/*
 * 拍の単位。**この順が優先順位**で、切ってある単位は 1 つ下へ譲る
 * (小節を切ると 1 拍目は無音ではなく拍の音になる)。名前は Logic の画面から。
 */
#define BAR 0
#define GROUP 1
#define BEAT 2
#define DIVISION 3
#define KINDS 4

/* 入切のビット (`e` コマンド)。グループとディビジョンは中身の有無で決まる。 */
#define UNIT_BAR (1u << BAR)
#define UNIT_BEAT (1u << BEAT)

#define MAX_DIVISION 8
#define MAX_BEATS_PER_BAR 16

/*
 * クリックの波形。**2 組持って入れ替える。**
 * 鳴っている最中に音色を変えられるようにするため、書き込む側と読む側を分ける。
 * 長さは最大ぶん確保してあるので、入れ替えの境目で古い組を読んでも範囲外にならない。
 */
static float *gWave[2][KINDS];
static int gMaxLen;
static _Atomic int gSlot = 0;
static _Atomic int gClickLen = 0;

/*
 * レンダースレッドとメインスレッドで共有する状態。
 * レンダーコールバックはリアルタイムスレッドで走るので、ロックは取らずアトミックで扱う。
 */
static _Atomic double gSamplesPerBeat = SAMPLE_RATE / 2.0; /* 120 BPM */
static _Atomic int gBeatsPerBar = 4;
static _Atomic int gRunning = 0;
/* 位相を今に合わせ直す要求。レンダー側が拾って 0 に戻す。 */
static _Atomic int gSyncRequest = 0;
/*
 * 音量。波形そのものではなく**出力にかける倍率**として持つ。
 * 波形を作り直すと鳴っている最中に変えられない。
 */
static _Atomic double gGain = 1.0;
/*
 * ディビジョンの分割数。**1 拍を何個に割るか**で、1 なら拍だけ。
 * 格子の細かさそのものなので、変わったらレンダー側が刻み番号を引き直す。
 */
static _Atomic int gDivision = 1;
/* グループが始まる拍のビット (0 起点)。0 ならグループは鳴らない。 */
static _Atomic unsigned gGroupMask = 0;
/* 小節と拍の入切 (UNIT_BAR / UNIT_BEAT)。 */
static _Atomic unsigned gUnits = UNIT_BAR | UNIT_BEAT;
/*
 * テンポ変更の予約。**メインスレッドから直接 spb を書き換えない。**
 * 拍の位置は `gAnchor + 刻み数 * 間隔` で決まるので、間隔だけ差し替えると
 * 過去の拍位置まで動いて拍が飛ぶ。レンダー側でアンカーを据え直してから変える。
 */
static _Atomic double gPendingSpb = 0.0;
/*
 * 消音。**止める (`x`) のとは別物。** MIDI クロックだけ送りたいときのために、
 * 拍は数え続けたまま音だけ落とす。
 */
static _Atomic int gMuted = 0;

/* 今つながっている出力デバイス。切り替えはメインスレッドだけが行う。 */
static AudioDeviceID gDevice = kAudioObjectUnknown;

/*
 * レンダースレッドが公開する拍のグリッド。MIDI スレッドがこれを読んで送出時刻を出す。
 *
 * ロックは使えない (レンダー側がリアルタイムスレッド) ので seqlock にする。
 * 書き手は前後で番号を進め、読み手は**前後で同じ偶数を読めたときだけ**採用する。
 * 途中で書き換わったら読み直すので、中途半端に混ざった値を掴まない。
 */
typedef struct {
	double anchor;  /* 刻み 0 のサンプル位置 */
	double spb;     /* 1 拍のサンプル数 */
	double cursor;  /* 下の host に対応するサンプル位置 */
	UInt64 host;    /* mach_absolute_time と同じ単位の時刻 */
	int running;
} Grid;

static Grid gGrid;
static _Atomic unsigned gGridSeq = 0;

static void publishGrid(double anchor, double spb, double cursor, UInt64 host, int running) {
	atomic_fetch_add(&gGridSeq, 1u);
	atomic_thread_fence(memory_order_release);
	gGrid.anchor = anchor;
	gGrid.spb = spb;
	gGrid.cursor = cursor;
	gGrid.host = host;
	gGrid.running = running;
	atomic_thread_fence(memory_order_release);
	atomic_fetch_add(&gGridSeq, 1u);
}

static int readGrid(Grid *out) {
	for (int attempt = 0; attempt < 16; attempt++) {
		const unsigned before = atomic_load(&gGridSeq);
		if (before & 1u) {
			continue; /* 書き込み中。書き手はすぐ抜けるので回すだけでよい */
		}
		atomic_thread_fence(memory_order_acquire);
		*out = gGrid;
		atomic_thread_fence(memory_order_acquire);
		if (atomic_load(&gGridSeq) == before) {
			return 1;
		}
	}
	return 0;
}

/* 以下はレンダースレッドだけが触る。 */
static double gCursor = 0.0;    /* 再生開始からの通算サンプル数 */
static double gAnchor = 0.0;    /* 刻み 0 の位置 */
/*
 * **今のディビジョンの細かさで数える。** 刻み n の位置は
 * `gAnchor + n * (spb / div)` で、拍は必ず div の倍数の刻みに乗る。
 *
 * **分割数が変わったら、その場で番号を引き直す** (gRenderDiv との差で気づく)。
 * 番号を持ち越すと格子の幅だけが変わって、**拍の位置まで動いてしまう**。
 * 引き直せば拍は同じところに残り、間の刻みだけが入れ替わる。
 */
static long gTickIndex = 0;
static int gRenderDiv = 1;
static int gBeatInBar = 0;
static int gClickPos = -1;      /* 再生中のクリックの位置。-1 で無音 */
static int gClickKind = BEAT;   /* 再生中のクリックの種類 */
static int gWasRunning = 0;     /* 前回のコールバックで鳴っていたか */

/* 位相 (0〜1 で 1 周期) から 1 サンプル。 */
static double oscillator(const char *wave, double phase) {
	if (strcmp(wave, "square") == 0) {
		return phase < 0.5 ? 1.0 : -1.0;
	}
	if (strcmp(wave, "triangle") == 0) {
		return 4.0 * fabs(phase - 0.5) - 1.0;
	}
	if (strcmp(wave, "noise") == 0) {
		/* 高さを持たない当たり音。周波数は効かない。 */
		return (double)rand() / RAND_MAX * 2.0 - 1.0;
	}
	return sin(2.0 * M_PI * phase);
}

static void allocateWaves(void) {
	gMaxLen = (int)(MAX_CLICK_MS / 1000.0 * SAMPLE_RATE);
	for (int slot = 0; slot < 2; slot++) {
		for (int kind = 0; kind < KINDS; kind++) {
			gWave[slot][kind] = calloc(gMaxLen, sizeof(float));
		}
	}
}

/*
 * 音色を作り直す。**使っていない側の組に書いてから入れ替える。**
 * 鳴っている最中に書き換えると、再生中のクリックの途中で波形が変わってしまう。
 */
static void buildClicks(const char *wave, double barFreq, double groupFreq,
                        double beatFreq, double divisionFreq, double decayMs,
                        double lengthMs, double barGain, double groupGain,
                        double beatGain, double divisionGain) {
	if (lengthMs < 1.0) lengthMs = 1.0;
	if (lengthMs > MAX_CLICK_MS) lengthMs = MAX_CLICK_MS;
	if (decayMs < 0.1) decayMs = 0.1;

	const int length = (int)(lengthMs / 1000.0 * SAMPLE_RATE);
	const int next = atomic_load(&gSlot) ^ 1;
	const double tau = decayMs / 1000.0;
	const double freq[KINDS] = {barFreq, groupFreq, beatFreq, divisionFreq};
	const double gain[KINDS] = {barGain, groupGain, beatGain, divisionGain};

	for (int kind = 0; kind < KINDS; kind++) {
		for (int i = 0; i < length; i++) {
			double t = i / SAMPLE_RATE;
			double env = exp(-t / tau);
			gWave[next][kind][i] =
				(float)(oscillator(wave, fmod(freq[kind] * t, 1.0)) * env * gain[kind]);
		}
		for (int i = length; i < gMaxLen; i++) {
			gWave[next][kind][i] = 0.0f;
		}
	}

	/* 長さを先に出す。入れ替えの一瞬だけ古い組を新しい長さで読むが、
	   余りは 0 で埋めてあるので雑音にはならない。 */
	atomic_store(&gClickLen, length);
	atomic_store(&gSlot, next);
}

static OSStatus renderCB(void *refCon, AudioUnitRenderActionFlags *flags,
                         const AudioTimeStamp *ts, UInt32 bus, UInt32 frames,
                         AudioBufferList *io) {
	(void)refCon; (void)flags; (void)bus;
	float *out = (float *)io->mBuffers[0].mData; /* interleaved stereo */

	/*
	 * 分割の細かさが変わった。**拍の位置は動かさない** — 今いる場所から
	 * 新しい格子の番号を引き直すだけ。拍は格子の整数倍に乗っているので、
	 * 次に来る拍は同じ時刻のまま、間の刻みだけが入れ替わる。
	 */
	{
		int div = atomic_load(&gDivision);
		if (div < 1) div = 1;
		if (div > MAX_DIVISION) div = MAX_DIVISION;
		if (div != gRenderDiv) {
			const double per = atomic_load(&gSamplesPerBeat) / div;
			double index = per > 0.0 ? ceil((gCursor - gAnchor) / per) : 0.0;
			if (index < 0.0) index = 0.0;
			gTickIndex = (long)index;
			gRenderDiv = div;
		}
	}

	/*
	 * テンポ変更の反映。**次に来る刻みの位置を新しいアンカーに据えてから**間隔を変える。
	 * 先に間隔だけ変えると `gAnchor + 刻み数 * 間隔` が過去へ動き、拍が 1 つ飛ぶ。
	 */
	const double pending = atomic_exchange(&gPendingSpb, 0.0);
	if (pending > 0.0) {
		/*
		 * 据え直す先は**次に来る拍**。刻みはディビジョンの細かさなので、
		 * 途中の刻みに据えると拍の頭がそのぶんずれる (次の倍数まで進める)。
		 */
		const long rem = gTickIndex % gRenderDiv;
		const long ticks = gTickIndex + (rem ? gRenderDiv - rem : 0);
		gAnchor += (double)ticks * (atomic_load(&gSamplesPerBeat) / gRenderDiv);
		gTickIndex = 0;
		atomic_store(&gSamplesPerBeat, pending);
	}

	const double spb = atomic_load(&gSamplesPerBeat);
	const int bpb = atomic_load(&gBeatsPerBar);
	const int running = atomic_load(&gRunning);
	const int div = gRenderDiv;
	const unsigned groupMask = atomic_load(&gGroupMask);
	const unsigned units = atomic_load(&gUnits);
	const float gain = atomic_load(&gMuted) ? 0.0f : (float)atomic_load(&gGain);
	/* 波形の組と長さはコールバックの頭で 1 回だけ読む。途中で変わると音が割れる。 */
	float *const *wave = gWave[atomic_load(&gSlot)];
	const int clickLen = atomic_load(&gClickLen);

	/*
	 * 止めている間も gCursor は進み続ける。**再開のときに据え直さないと**
	 * `gAnchor + 刻み数 * 間隔` が遥か過去を指したままで、追いつくまで
	 * 1 サンプルに 1 刻みを吐き続ける (音は潰れ、MIDI クロックなら洪水になる)。
	 */
	if (running && !gWasRunning) {
		gAnchor = gCursor;
		gTickIndex = 0;
		gBeatInBar = 0;
	}
	gWasRunning = running;

	if (atomic_exchange(&gSyncRequest, 0)) {
		/* タップに合わせる。次の拍を「今」にして小節の頭から数え直す。 */
		gAnchor = gCursor;
		gTickIndex = 0;
		gBeatInBar = 0;
	}

	/*
	 * MIDI スレッド用にグリッドを公開する。**ホスト時刻はここでしか手に入らない。**
	 * `ts->mHostTime` はこのバッファ先頭が鳴る時刻で、そのときのサンプル位置が
	 * gCursor。この 1 点をコールバックごとに更新することで、MIDI 側は
	 * オーディオデバイスのクロックに乗り続けられる。
	 */
	{
		const UInt64 host = (ts && (ts->mFlags & kAudioTimeStampHostTimeValid))
			? ts->mHostTime
			: mach_absolute_time();
		publishGrid(gAnchor, spb, gCursor, host, running);
	}

	for (UInt32 i = 0; i < frames; i++) {
		if (running) {
			/*
			 * 刻みの位置は毎回アンカーから計算する。
			 * 1 刻みぶんを足し込んでいくと端数が積もって後半でずれる。
			 */
			double nextTick = gAnchor + (double)gTickIndex * (spb / div);
			if (gCursor >= nextTick) {
				const int onBeat = (gTickIndex % div) == 0;
				int kind = -1;
				if (onBeat) {
					/*
					 * **上から順に譲る。** 小節を切ってあれば 1 拍目はグループ、
					 * それも無ければ拍の音で鳴る (無音にはしない)。1 拍目は
					 * グループの頭でもあるので、mask のビット 0 は Node 側が立てる。
					 */
					const int isBar = (bpb > 1 && gBeatInBar == 0);
					const int isGroup = (groupMask & (1u << gBeatInBar)) != 0;
					if (isBar && (units & UNIT_BAR)) {
						kind = BAR;
					} else if (isGroup) {
						kind = GROUP;
					} else if (units & UNIT_BEAT) {
						kind = BEAT;
					}
					/* 鳴らさない拍でも小節の数えは進める。 */
					gBeatInBar = (bpb > 1) ? (gBeatInBar + 1) % bpb : 0;
				} else {
					kind = DIVISION;
				}
				if (kind >= 0) {
					gClickKind = kind;
					gClickPos = 0;
				}
				gTickIndex++;
			}
		}

		float v = 0.0f;
		if (gClickPos >= 0 && gClickPos < clickLen) {
			v = wave[gClickKind][gClickPos++] * gain;
		} else {
			gClickPos = -1;
		}

		out[i * 2] = v;
		out[i * 2 + 1] = v;
		gCursor += 1.0;
	}
	return noErr;
}

/* ------------------------------------------------------------------ デバイス
 *
 * 出力先は **UID (文字列) で覚える**。AudioDeviceID は再起動や機器の抜き差しで
 * 変わる一時的な番号なので、設定に保存する識別子には使えない。
 */

#define DEV_STR_MAX 256

/*
 * element は 0 を直に書く。`kAudioObjectPropertyElementMain` は macOS 12 以降の
 * 名前で、それ以前は `...ElementMaster`。どちらも値は 0 なので、SDK の新旧に
 * 左右されないよう定数名を使わない。
 */
static AudioObjectPropertyAddress addrOf(AudioObjectPropertySelector selector,
                                         AudioObjectPropertyScope scope) {
	AudioObjectPropertyAddress addr = {selector, scope, 0};
	return addr;
}

/* デバイスの文字列プロパティ (UID・名前) を UTF-8 で取り出す。 */
static int deviceString(AudioDeviceID dev, AudioObjectPropertySelector selector,
                        char *buf, size_t cap) {
	AudioObjectPropertyAddress addr = addrOf(selector, kAudioObjectPropertyScopeGlobal);
	CFStringRef value = NULL;
	UInt32 size = sizeof(value);
	if (AudioObjectGetPropertyData(dev, &addr, 0, NULL, &size, &value) != noErr || !value) {
		return 0;
	}
	int ok = CFStringGetCString(value, buf, (CFIndex)cap, kCFStringEncodingUTF8);
	CFRelease(value);
	return ok;
}

/* 出力チャンネル数。0 なら入力専用デバイスなので一覧から外す。 */
static int outputChannels(AudioDeviceID dev) {
	AudioObjectPropertyAddress addr =
		addrOf(kAudioDevicePropertyStreamConfiguration, kAudioDevicePropertyScopeOutput);
	UInt32 size = 0;
	if (AudioObjectGetPropertyDataSize(dev, &addr, 0, NULL, &size) != noErr || size == 0) {
		return 0;
	}
	AudioBufferList *list = malloc(size);
	if (!list) {
		return 0;
	}
	int channels = 0;
	if (AudioObjectGetPropertyData(dev, &addr, 0, NULL, &size, list) == noErr) {
		for (UInt32 i = 0; i < list->mNumberBuffers; i++) {
			channels += (int)list->mBuffers[i].mNumberChannels;
		}
	}
	free(list);
	return channels;
}

/*
 * HAL の通知をメインスレッドの run loop から切り離す。
 *
 * **これを入れないと出力先の切り替えで固まる。** このプロセスのメインスレッドは
 * `fgets` で標準入力を待っているだけで run loop を回さない。HAL は既定で
 * メインスレッドの run loop に通知を積むため、`AudioUnitUninitialize` の
 * ように通知の往復を待つ処理が永久に返ってこなくなる。
 * NULL を設定すると HAL が自前のスレッドを立てる。
 */
static void detachHalFromMainRunLoop(void) {
	AudioObjectPropertyAddress addr =
		addrOf(kAudioHardwarePropertyRunLoop, kAudioObjectPropertyScopeGlobal);
	CFRunLoopRef none = NULL;
	AudioObjectSetPropertyData(kAudioObjectSystemObject, &addr, 0, NULL, sizeof(none), &none);
}

static AudioDeviceID defaultOutputDevice(void) {
	AudioObjectPropertyAddress addr =
		addrOf(kAudioHardwarePropertyDefaultOutputDevice, kAudioObjectPropertyScopeGlobal);
	AudioDeviceID dev = kAudioObjectUnknown;
	UInt32 size = sizeof(dev);
	AudioObjectGetPropertyData(kAudioObjectSystemObject, &addr, 0, NULL, &size, &dev);
	return dev;
}

/* 全デバイスを取る。戻り値は個数、`*out` は呼び出し側が free する。 */
static UInt32 allDevices(AudioDeviceID **out) {
	AudioObjectPropertyAddress addr =
		addrOf(kAudioHardwarePropertyDevices, kAudioObjectPropertyScopeGlobal);
	UInt32 size = 0;
	if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &addr, 0, NULL, &size) != noErr) {
		return 0;
	}
	AudioDeviceID *ids = malloc(size);
	if (!ids) {
		return 0;
	}
	if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &addr, 0, NULL, &size, ids) != noErr) {
		free(ids);
		return 0;
	}
	*out = ids;
	return size / (UInt32)sizeof(AudioDeviceID);
}

/*
 * 一覧を `UID <TAB> 名前 <TAB> 既定かどうか` で出す。
 * TSV にしているのは、名前に空白や記号が入っても崩れないようにするため。
 */
static void listDevices(void) {
	AudioDeviceID *ids = NULL;
	UInt32 count = allDevices(&ids);
	AudioDeviceID def = defaultOutputDevice();
	for (UInt32 i = 0; i < count; i++) {
		if (outputChannels(ids[i]) <= 0) {
			continue;
		}
		char uid[DEV_STR_MAX] = {0};
		char name[DEV_STR_MAX] = {0};
		if (!deviceString(ids[i], kAudioDevicePropertyDeviceUID, uid, sizeof(uid))) {
			continue;
		}
		if (!deviceString(ids[i], kAudioObjectPropertyName, name, sizeof(name))) {
			snprintf(name, sizeof(name), "%s", uid);
		}
		printf("%s\t%s\t%d\n", uid, name, ids[i] == def ? 1 : 0);
	}
	free(ids);
	fflush(stdout);
}

/* UID から引く。見つからなければ `kAudioObjectUnknown`。 */
static AudioDeviceID findDevice(const char *uid) {
	if (!uid || !*uid) {
		return kAudioObjectUnknown;
	}
	AudioDeviceID *ids = NULL;
	UInt32 count = allDevices(&ids);
	AudioDeviceID found = kAudioObjectUnknown;
	for (UInt32 i = 0; i < count && found == kAudioObjectUnknown; i++) {
		char have[DEV_STR_MAX] = {0};
		if (deviceString(ids[i], kAudioDevicePropertyDeviceUID, have, sizeof(have)) &&
		    strcmp(have, uid) == 0 && outputChannels(ids[i]) > 0) {
			found = ids[i];
		}
	}
	free(ids);
	return found;
}

/* ------------------------------------------------------------------ MIDI クロック
 *
 * 24 PPQN の MIDI クロック (0xF8) を外部機器へ送る。ディレイのタイムなどを
 * メトロノームに追従させるため。Start (0xFA) / Stop (0xFC) も出す。
 *
 * **送出は専用スレッドから、未来の時刻を指定して行う。** レンダーコールバックから
 * 直接送るとリアルタイムスレッドでロックを取ることになる。かといって「今」を
 * 指定して送ると、スレッドの起床揺らぎがそのままジッタになる。CoreMIDI は
 * 未来のタイムスタンプを受け取って自前で正確に配送するので、**少し先の刻みを
 * まとめて予約する**。起床が多少ずれても配送時刻は動かない。
 *
 * **刻みの位置はオーディオのグリッドから引く。** mach 時刻で独自に数えると
 * オーディオデバイスのクロックとの誤差 (数十 ppm) が積もり、数分でクリック音と
 * MIDI クロックがずれる。レンダー側が公開する「サンプル位置 ↔ ホスト時刻」を
 * 毎回読み直すことで、誤差を溜めずにオーディオと同じ拍に乗せる。
 */

#define MIDI_PPQ 24
#define MIDI_CLOCK 0xF8
#define MIDI_START 0xFA
#define MIDI_STOP 0xFC
/* 何秒先まで予約するか。長いほど起床の余裕が増えるが、位相を据え直したときに
   取り消せない予約が増える。 */
#define MIDI_LOOKAHEAD_SEC 0.05
#define MIDI_POLL_US 15000

static MIDIClientRef gMidiClient = 0;
static MIDIPortRef gMidiPort = 0;
/* 送り先の MIDIEndpointRef。0 なら送らない。MIDIObjectRef は UInt32。 */
static _Atomic unsigned gMidiDest = 0;
static _Atomic int gMidiQuit = 0;
static pthread_t gMidiThread;
static int gMidiThreadStarted = 0;
/* 1 サンプルぶんのホスト時刻。mach の時間単位は機種で違うので実行時に測る。 */
static double gHostPerSample = 0.0;

static void initHostClock(void) {
	mach_timebase_info_data_t tb;
	mach_timebase_info(&tb);
	const double hostPerSecond = 1.0e9 * (double)tb.denom / (double)tb.numer;
	gHostPerSample = hostPerSecond / SAMPLE_RATE;
}

static int midiString(MIDIObjectRef obj, CFStringRef prop, char *buf, size_t cap) {
	CFStringRef value = NULL;
	if (MIDIObjectGetStringProperty(obj, prop, &value) != noErr || !value) {
		return 0;
	}
	int ok = CFStringGetCString(value, buf, (CFIndex)cap, kCFStringEncodingUTF8);
	CFRelease(value);
	return ok;
}

/*
 * 送信先を `uniqueID <TAB> 表示名 <TAB> 今つながっていないか` で出す。
 *
 * **USB 機器は電源を切ると一覧から消える** (CoreMIDI がエンドポイントごと外す)。
 * offline の印が付くのは Bluetooth や IAC のように、口は残っているが通っていない
 * ものだけ。消えた送り先を指したまま送っても捨てられるだけで害はない。
 */
static void listMidiDestinations(void) {
	const ItemCount count = MIDIGetNumberOfDestinations();
	for (ItemCount i = 0; i < count; i++) {
		MIDIEndpointRef ep = MIDIGetDestination(i);
		SInt32 uid = 0;
		if (!ep || MIDIObjectGetIntegerProperty(ep, kMIDIPropertyUniqueID, &uid) != noErr || uid == 0) {
			continue;
		}
		char name[DEV_STR_MAX] = {0};
		if (!midiString(ep, kMIDIPropertyDisplayName, name, sizeof(name)) &&
		    !midiString(ep, kMIDIPropertyName, name, sizeof(name))) {
			snprintf(name, sizeof(name), "MIDI %d", (int)uid);
		}
		SInt32 offline = 0;
		MIDIObjectGetIntegerProperty(ep, kMIDIPropertyOffline, &offline);
		printf("%d\t%s\t%d\n", (int)uid, name, offline ? 1 : 0);
	}
	fflush(stdout);
}

/*
 * システムリアルタイム 1 バイトを指定時刻に送る。
 * `when` が 0 なら即時。UMP の「System Real Time」は mt=1 の 1 ワード。
 */
static void sendRealtime(MIDIEndpointRef dest, Byte status, MIDITimeStamp when) {
	if (!dest || !gMidiPort) {
		return;
	}
	/* MIDITimeStamp (UInt64) を含むので 8 バイト境界に置く。Byte 配列だと揃わない。 */
	UInt64 buf[8];
	MIDIEventList *list = (MIDIEventList *)buf;
	MIDIEventPacket *packet = MIDIEventListInit(list, kMIDIProtocol_1_0);
	UInt32 word = 0x10000000u | ((UInt32)status << 16);
	packet = MIDIEventListAdd(list, sizeof(buf), packet, when, 1, &word);
	if (packet) {
		MIDISendEventList(gMidiPort, dest, list);
	}
}

/*
 * Stop は**予約済みの刻みより後ろに置く。** 即時 (0) で送ると、先まで予約してある
 * クロックが Stop の後から届く。遅れは先読みぶん (最大 50ms) で、止まりが
 * 遅れて聞こえることはない。
 */
static void sendStop(MIDIEndpointRef dest, UInt64 lastHost) {
	const UInt64 now = mach_absolute_time();
	sendRealtime(dest, MIDI_STOP, lastHost > now ? lastHost + 1 : 0);
}

/*
 * grid の刻みを `[from, limit)` (サンプル位置) の範囲で予約する。
 * `lastHost` と `started` は呼び出しをまたいで持ち回る。
 */
static void emitTicks(MIDIEndpointRef dest, const Grid *grid, double from, double limit,
                      UInt64 *lastHost, int *started) {
	const double step = grid->spb / MIDI_PPQ;
	/* 位相を据え直した直後は前の予約と重なりうる。詰まりすぎた刻みは捨てる。 */
	const UInt64 minGap = (UInt64)(step * gHostPerSample * 0.25);

	/*
	 * **刻み番号は毎回いまの時刻から引き直す。** 番号を持ち越すと、テンポ変更で
	 * アンカーが動いたときに数えが合わなくなる。二重送出は `lastHost` で防ぐ。
	 */
	long tick = (long)ceil((from - grid->anchor) / step);
	if (tick < 0) {
		tick = 0;
	}
	for (;; tick++) {
		const double at = grid->anchor + (double)tick * step;
		if (at >= limit) {
			break;
		}
		const SInt64 delta = (SInt64)llround((at - grid->cursor) * gHostPerSample);
		const UInt64 when = (UInt64)((SInt64)grid->host + delta);
		if (*started && when <= *lastHost + minGap) {
			continue;
		}
		if (!*started) {
			/* 最初の刻みと同時に Start。受け側はここを 1 拍目として数え始める。 */
			sendRealtime(dest, MIDI_START, when);
			*started = 1;
		}
		sendRealtime(dest, MIDI_CLOCK, when);
		*lastHost = when;
	}
}

static void *midiClockThread(void *arg) {
	(void)arg;
	MIDIEndpointRef sentTo = 0;
	UInt64 lastHost = 0;
	int started = 0;
	Grid prev = {0};
	int havePrev = 0;

	while (!atomic_load(&gMidiQuit)) {
		const MIDIEndpointRef dest = (MIDIEndpointRef)atomic_load(&gMidiDest);
		Grid grid;
		const int haveGrid = readGrid(&grid);

		/* 送り先が変わったら、前の相手に Stop を出して数え直す。 */
		if (dest != sentTo) {
			if (started) {
				sendStop(sentTo, lastHost);
				started = 0;
			}
			sentTo = dest;
			lastHost = 0;
			havePrev = 0;
		}

		if (!dest || !haveGrid || !grid.running || grid.spb <= 0.0) {
			if (started) {
				sendStop(dest, lastHost);
				started = 0;
				lastHost = 0;
			}
			havePrev = 0;
			usleep(MIDI_POLL_US);
			continue;
		}

		const UInt64 now = mach_absolute_time();
		const double nowSample =
			grid.cursor + ((double)now - (double)grid.host) / gHostPerSample;

		/*
		 * テンポを変えるとレンダー側はアンカーを**次の拍まで進める**。その手前は
		 * まだ前の間隔のグリッドなので、先に埋めてから新しいグリッドへ移る。
		 * 埋めずに飛ばすと最大 1 拍ぶんクロックが抜け、受け側のテンポが落ち込む。
		 */
		if (havePrev && grid.anchor > prev.anchor + 0.5 && grid.anchor > nowSample) {
			emitTicks(dest, &prev, nowSample, grid.anchor, &lastHost, &started);
		}
		emitTicks(dest, &grid, nowSample, nowSample + MIDI_LOOKAHEAD_SEC * SAMPLE_RATE,
		          &lastHost, &started);

		prev = grid;
		havePrev = 1;
		usleep(MIDI_POLL_US);
	}

	if (started) {
		sendStop(sentTo, lastHost);
	}
	return NULL;
}

/* クライアントとポートは初めて送り先を指定されたときに作る。 */
static int ensureMidi(void) {
	if (gMidiPort) {
		return 1;
	}
	if (MIDIClientCreate(CFSTR("click-engine"), NULL, NULL, &gMidiClient) != noErr) {
		fprintf(stderr, "MIDIClientCreate failed\n");
		return 0;
	}
	if (MIDIOutputPortCreate(gMidiClient, CFSTR("clock"), &gMidiPort) != noErr) {
		fprintf(stderr, "MIDIOutputPortCreate failed\n");
		return 0;
	}
	if (!gMidiThreadStarted) {
		gMidiThreadStarted = pthread_create(&gMidiThread, NULL, midiClockThread, NULL) == 0;
		if (!gMidiThreadStarted) {
			fprintf(stderr, "MIDI clock thread failed to start\n");
			return 0;
		}
	}
	return 1;
}

/* 送り先を変える。0 で送出を止める。見つからない ID も「送らない」に倒す。 */
static void useMidiDestination(SInt32 uniqueID) {
	if (uniqueID == 0) {
		atomic_store(&gMidiDest, 0u);
		fprintf(stderr, "midi clock: off\n");
		fflush(stderr);
		return;
	}
	if (!ensureMidi()) {
		return;
	}

	MIDIObjectRef obj = 0;
	MIDIObjectType type = kMIDIObjectType_Other;
	if (MIDIObjectFindByUniqueID(uniqueID, &obj, &type) != noErr ||
	    (type != kMIDIObjectType_Destination && type != kMIDIObjectType_ExternalDestination)) {
		fprintf(stderr, "midi destination not found: %d\n", (int)uniqueID);
		fflush(stderr);
		atomic_store(&gMidiDest, 0u);
		return;
	}

	atomic_store(&gMidiDest, (unsigned)obj);
	char name[DEV_STR_MAX] = {0};
	if (!midiString(obj, kMIDIPropertyDisplayName, name, sizeof(name))) {
		snprintf(name, sizeof(name), "%d", (int)uniqueID);
	}
	fprintf(stderr, "midi clock: %s\n", name);
	fflush(stderr);
}

/*
 * テンポ変更。**次に来る刻みの位置は動かさず**、そこから先の間隔だけ変える。
 * 実際の据え直しはレンダー側で行う (`gAnchor` と `gTickIndex` はレンダー
 * スレッドのもので、ここから触ると競合する)。
 */
static void setTempo(double bpm, int beatsPerBar) {
	if (bpm < 20.0) bpm = 20.0;
	if (bpm > 400.0) bpm = 400.0;
	if (beatsPerBar < 1) beatsPerBar = 1;
	if (beatsPerBar > MAX_BEATS_PER_BAR) beatsPerBar = MAX_BEATS_PER_BAR;
	atomic_store(&gPendingSpb, SAMPLE_RATE * 60.0 / bpm);
	atomic_store(&gBeatsPerBar, beatsPerBar);
}

/*
 * クライアント側の形式とレンダーコールバックを入れる。
 * **出力先を変えると形式がデバイス側のものに戻されるので、そのたびに呼び直す。**
 */
static int configureUnit(AudioUnit unit) {
	AudioStreamBasicDescription asbd = {0};
	asbd.mSampleRate = SAMPLE_RATE;
	asbd.mFormatID = kAudioFormatLinearPCM;
	asbd.mFormatFlags = kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked;
	asbd.mFramesPerPacket = 1;
	asbd.mChannelsPerFrame = 2;
	asbd.mBitsPerChannel = 32;
	asbd.mBytesPerFrame = 8;
	asbd.mBytesPerPacket = 8;
	if (AudioUnitSetProperty(unit, kAudioUnitProperty_StreamFormat,
	                         kAudioUnitScope_Input, 0, &asbd, sizeof(asbd)) != noErr) {
		fprintf(stderr, "set stream format failed\n");
		return 0;
	}

	AURenderCallbackStruct cb = {renderCB, NULL};
	if (AudioUnitSetProperty(unit, kAudioUnitProperty_SetRenderCallback,
	                         kAudioUnitScope_Input, 0, &cb, sizeof(cb)) != noErr) {
		fprintf(stderr, "set render callback failed\n");
		return 0;
	}
	return 1;
}

/*
 * 出力先を切り替える。UID が空か見つからなければ既定の出力に戻す。
 *
 * 走らせたまま差し替えることはできないので、**止める → デバイスを指す →
 * 形式を入れ直す → 初期化して再開**の順で行う。切り替えの間レンダーが止まり、
 * `gCursor` は進まないので拍の位相が表示とずれる。呼び出し側 (Node) が
 * 続けて `s` を送って合わせ直す前提。
 */
static void useDevice(AudioUnit unit, const char *uid) {
	AudioDeviceID want = findDevice(uid);
	if (want == kAudioObjectUnknown) {
		if (uid && *uid) {
			fprintf(stderr, "device not found, falling back to default: %s\n", uid);
		}
		want = defaultOutputDevice();
	}
	if (want == kAudioObjectUnknown || want == gDevice) {
		return;
	}

	AudioOutputUnitStop(unit);
	AudioUnitUninitialize(unit);

	if (AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice,
	                         kAudioUnitScope_Global, 0, &want, sizeof(want)) != noErr) {
		fprintf(stderr, "set output device failed\n");
	} else {
		gDevice = want;
	}

	if (!configureUnit(unit) || AudioUnitInitialize(unit) != noErr ||
	    AudioOutputUnitStart(unit) != noErr) {
		fprintf(stderr, "restart after device change failed\n");
		return;
	}

	char name[DEV_STR_MAX] = {0};
	if (deviceString(gDevice, kAudioObjectPropertyName, name, sizeof(name))) {
		fprintf(stderr, "output device: %s\n", name);
	}
	fflush(stderr);
}

int main(int argc, char **argv) {
	if (argc > 1 && strcmp(argv[1], "--list") == 0) {
		listDevices();
		return 0;
	}
	if (argc > 1 && strcmp(argv[1], "--list-midi") == 0) {
		listMidiDestinations();
		return 0;
	}

	initHostClock();
	allocateWaves();
	/* 既定の音色 (config.json の classic と同じ)。Node から `c` が来るまではこれ。 */
	buildClicks("sine", 1760.0, 1320.0, 880.0, 880.0, 8.0, 30.0, 0.9, 0.7, 0.55, 0.25);
	detachHalFromMainRunLoop();

	/*
	 * DefaultOutput ではなく HALOutput を使う。
	 * 既定出力に固定されず、`kAudioOutputUnitProperty_CurrentDevice` で
	 * 出力先を名指しできる。何も指定しなければ既定の出力に繋ぐ。
	 */
	AudioComponentDescription desc = {0};
	desc.componentType = kAudioUnitType_Output;
	desc.componentSubType = kAudioUnitSubType_HALOutput;
	desc.componentManufacturer = kAudioUnitManufacturer_Apple;

	AudioComponent comp = AudioComponentFindNext(NULL, &desc);
	if (!comp) {
		fprintf(stderr, "HAL output unit not found\n");
		return 1;
	}

	AudioUnit unit;
	if (AudioComponentInstanceNew(comp, &unit) != noErr) {
		fprintf(stderr, "AudioComponentInstanceNew failed\n");
		return 1;
	}

	gDevice = defaultOutputDevice();
	if (gDevice != kAudioObjectUnknown &&
	    AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice,
	                         kAudioUnitScope_Global, 0, &gDevice, sizeof(gDevice)) != noErr) {
		fprintf(stderr, "set default output device failed\n");
	}

	if (!configureUnit(unit)) {
		return 1;
	}

	if (AudioUnitInitialize(unit) != noErr || AudioOutputUnitStart(unit) != noErr) {
		fprintf(stderr, "audio unit start failed\n");
		return 1;
	}

	fprintf(stderr, "click-engine ready\n");
	fflush(stderr);

	char line[512];
	while (fgets(line, sizeof(line), stdin)) {
		double bpm;
		int bpb;
		switch (line[0]) {
		case 't':
			if (sscanf(line + 1, "%lf %d", &bpm, &bpb) == 2) {
				setTempo(bpm, bpb);
			}
			break;
		case 's':
			atomic_store(&gSyncRequest, 1);
			break;
		case 'p':
			atomic_store(&gRunning, 1);
			break;
		case 'x':
			atomic_store(&gRunning, 0);
			break;
		case 'v': {
			double gain;
			if (sscanf(line + 1, "%lf", &gain) == 1) {
				if (gain < 0.0) gain = 0.0;
				if (gain > 1.0) gain = 1.0;
				atomic_store(&gGain, gain);
			}
			break;
		}
		case 'c': {
			char wave[16];
			double barF, groupF, beatF, divF, decayMs, lengthMs;
			double barG, groupG, beatG, divG;
			if (sscanf(line + 1, "%15s %lf %lf %lf %lf %lf %lf %lf %lf %lf %lf", wave,
			           &barF, &groupF, &beatF, &divF, &decayMs, &lengthMs,
			           &barG, &groupG, &beatG, &divG) == 11) {
				buildClicks(wave, barF, groupF, beatF, divF, decayMs, lengthMs,
				            barG, groupG, beatG, divG);
			}
			break;
		}
		case 'n': {
			int div;
			if (sscanf(line + 1, "%d", &div) == 1 && div >= 1 && div <= MAX_DIVISION) {
				atomic_store(&gDivision, div);
			}
			break;
		}
		case 'g': {
			unsigned mask;
			if (sscanf(line + 1, "%u", &mask) == 1) {
				atomic_store(&gGroupMask, mask & ((1u << MAX_BEATS_PER_BAR) - 1u));
			}
			break;
		}
		case 'e': {
			int bar, beat;
			if (sscanf(line + 1, "%d %d", &bar, &beat) == 2) {
				atomic_store(&gUnits, (bar ? UNIT_BAR : 0u) | (beat ? UNIT_BEAT : 0u));
			}
			break;
		}
		case 'u': {
			int muted;
			if (sscanf(line + 1, "%d", &muted) == 1) {
				atomic_store(&gMuted, muted ? 1 : 0);
			}
			break;
		}
		case 'k': {
			int uniqueID;
			if (sscanf(line + 1, "%d", &uniqueID) == 1) {
				useMidiDestination((SInt32)uniqueID);
			}
			break;
		}
		case 'd': {
			/* UID は空白を含みうるので、行の残りをそのまま使う。 */
			char *uid = line + 1;
			while (*uid == ' ') {
				uid++;
			}
			uid[strcspn(uid, "\r\n")] = '\0';
			useDevice(unit, uid);
			break;
		}
		case 'q':
			goto done;
		default:
			break;
		}
	}

done:
	/* MIDI を先に畳む。**Stop を出し切ってから**オーディオを止める。 */
	if (gMidiThreadStarted) {
		atomic_store(&gMidiQuit, 1);
		pthread_join(gMidiThread, NULL);
	}
	AudioOutputUnitStop(unit);
	AudioUnitUninitialize(unit);
	AudioComponentInstanceDispose(unit);
	return 0;
}
