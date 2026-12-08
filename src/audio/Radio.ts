import { clamp, hash01 } from '@/core/math';

/**
 * 车内电台：三套程序化生成的音乐（合成器浪潮、嘻哈、浩室），全部实时合成，不带音频文件。
 *
 * 分两层。音序是纯函数：只看「第几台、第几个十六分音符」，不碰 Web Audio，可以单测、可以离线渲染。
 * 播放器（Radio）按上下文时间向前排程，每个音符的节点播完就断开。
 * 每个台的台标时间就是上下文时间：同一时刻每个台都播在自己该播的位置，坐进车里听到的是正在播的半拍之后，
 * 不是每次都从小节头重击开始。
 */

export interface Station {
  /** 台名与曲风，都用拉丁字母：显示在切换电台的通知里 */
  name: string;
  genre: string;
  /** 速度（每分钟的拍数） */
  bpm: number;
  /** 摇摆：奇数格十六分音符往后挪的比例（0–0.5），0 是严格的十六分音符 */
  swing: number;
  /** 调性主音的 MIDI 音高，取低音声部所在的八度 */
  key: number;
  /** 音阶：各音级相对主音的音程 */
  scale: readonly number[];
}

const MINOR = [0, 2, 3, 5, 7, 8, 10];

export const RADIO_STATIONS: readonly Station[] = [
  { name: 'NEON 104.5', genre: 'Synthwave', bpm: 102, swing: 0, key: 45, scale: MINOR },
  { name: 'CORAL BAY 91.3', genre: 'Hip-hop', bpm: 88, swing: 0.28, key: 43, scale: MINOR },
  { name: 'SUNSET PIER 101.9', genre: 'House', bpm: 124, swing: 0, key: 38, scale: MINOR },
];

/** 一小节有十六个十六分音符 */
export const STEPS_PER_BAR = 16;

export interface NoteEvent {
  /** 声部：鼓（kick、snare……）或乐器（bass、pad……）；不是乐器的声部都按鼓来合成 */
  voice: string;
  /** 乐器是 MIDI 音高；鼓是 0 */
  midi: number;
  /** 时值（十六分音符数） */
  steps: number;
  /** 力度 0–1 */
  velocity: number;
}

/** 一格十六分音符的时长（秒） */
export function stepSeconds(station: number): number {
  return 60 / RADIO_STATIONS[station].bpm / 4;
}

/** 第 step 格开始的时刻（从上下文时间 0 数起）；带摇摆的台把奇数格往后挪 */
export function stepTime(station: number, step: number): number {
  const seconds = stepSeconds(station);
  return step * seconds + (step % 2 === 1 ? RADIO_STATIONS[station].swing * seconds : 0);
}

// ---------------------------------------------------------------- 音序（纯函数）

type Chord = readonly number[];
/** 和弦：第一个数是根音的 MIDI 音高，其余是各和弦音相对根音的音程 */
const chord = (root: number, ...intervals: number[]): Chord => [root, ...intervals];
const FOUR = [0, 1, 2, 3];
const mod = (value: number, n: number): number => ((value % n) + n) % n;

/** 小节内的事件：at 是小节内的格数 */
interface Hit extends NoteEvent {
  at: number;
}
const hit = (out: Hit[], at: number, voice: string, midi: number, steps: number, velocity: number): void => {
  out.push({ at, voice, midi, steps, velocity });
};

// A 小调：Am(add9)、Fmaj7、C、G7、Em7。前八小节主歌，后八小节副歌
const SYNTH_CHORDS = [chord(45, 3, 7, 14), chord(41, 4, 7, 11), chord(48, 4, 7), chord(43, 4, 7, 10), chord(40, 3, 7, 10)];
const SYNTH_FORM = [0, 1, 2, 3, 0, 1, 2, 3, 1, 3, 0, 4, 1, 3, 0, 4];
// G 自然小调：Gm7、Ebmaj7、Cm7、F7
const HIP_CHORDS = [chord(43, 3, 7, 10), chord(39, 4, 7, 11), chord(36, 3, 7, 10), chord(41, 4, 7, 10)];
const HIP_FORM = [0, 1, 2, 3, 0, 1, 2, 2];
// D 自然小调：Dm7、Gm7、Bbmaj7、C7，即 i–iv–VI–VII7，与合成器浪潮的 i–VI–III–VII7 走向不同
const HOUSE_CHORDS = [chord(38, 3, 7, 10), chord(43, 3, 7, 10), chord(34, 4, 7, 11), chord(36, 4, 7, 10)];
const HOUSE_FORM = [0, 1, 2, 3, 0, 1, 2, 3];
const FORMS: readonly (readonly number[])[] = [SYNTH_FORM, HIP_FORM, HOUSE_FORM];
const CHORD_SETS = [SYNTH_CHORDS, HIP_CHORDS, HOUSE_CHORDS];

/** 第 bar 小节上的和弦；bar 可以是负数 */
export function chordAt(station: number, bar: number): Chord {
  const form = FORMS[station];
  return CHORD_SETS[station][form[mod(bar, form.length)]];
}

/** 琶音在各和弦音之间上上下下的次序（下标是 notes 的位置） */
const ARP = [0, 1, 2, 3, 2, 1, 0, 1, 2, 3, 2, 1, 0, 2, 1, 3];
/** 八分音符贝斯的八度：0 是根音，12 是高八度 */
const OCTAVES = [0, 0, 12, 0, 0, 12, 0, 12];
/** 嘻哈的底鼓型：每小节按哈希挑一个 */
const KICKS = [[0, 7, 10], [0, 10], [0, 6, 10]];
/** 旋律的节奏型：1 表示这一格出声 */
const LEAD = [1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0];
const KEYS = [1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0];
const HOOK = [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0];

/**
 * 一句四小节的旋律。每拍的第一格是强拍：从离当前音最近的和弦音里挑；其余的格按哈希沿音阶级进，
 * 多数走一二级、偶尔跳三级。时值到下一个出声的音为止。同样的变体编号、和弦与节奏型算出来永远一样。
 */
function melody(variant: number, station: number, chords: readonly Chord[], rhythm: readonly number[], voice: string): Hit[] {
  const { key, scale } = RADIO_STATIONS[station];
  const notes: number[] = [];
  for (let midi = key + 24; midi < key + 44; midi++) if (scale.includes(mod(midi - key, 12))) notes.push(midi);
  /** 这个音离一组音高里最近的一个有多远（按音级算，不分八度） */
  const distance = (midi: number, pitches: readonly number[]): number => {
    let best = 12;
    for (const pitch of pitches) {
      const gap = mod(midi - pitch, 12);
      best = Math.min(best, gap, 12 - gap);
    }
    return best;
  };
  let index = 0;
  for (let k = 1; k < notes.length; k++) if (Math.abs(notes[k] - key - 24 - chords[0][1]) < Math.abs(notes[index] - key - 24 - chords[0][1])) index = k;
  const out: Hit[] = [];
  for (let bar = 0; bar < chords.length; bar++) {
    const tones = chords[bar].map((interval, k) => mod(chords[bar][0] + (k ? interval : 0), 12));
    for (let step = 0; step < STEPS_PER_BAR; step++) {
      if (!rhythm[step]) continue;
      if (step % 4 === 0) {
        // 强拍：在当前音上下各四个音级之内，挑一个离和弦音最近的
        let best = index;
        for (let k = Math.max(0, index - 4); k <= Math.min(notes.length - 1, index + 4); k++) {
          if (distance(notes[k], tones) < distance(notes[best], tones)) best = k;
        }
        index = best;
      } else {
        const roll = hash01(bar, step, variant);
        index = clamp(index + (roll < 0.2 ? 0 : roll < 0.42 ? -1 : roll < 0.64 ? 1 : roll < 0.8 ? -2 : roll < 0.94 ? 2 : roll < 0.97 ? 3 : -3), 0, notes.length - 1);
      }
      let next = STEPS_PER_BAR;
      for (let after = step + 1; after < STEPS_PER_BAR; after++) if (rhythm[after]) { next = after; break; }
      hit(out, bar * STEPS_PER_BAR + step, voice, notes[index], next - step, step % 4 === 0 ? 0.9 : 0.75);
    }
  }
  return out;
}

/** 第 bar 小节所在的那句四小节旋律：和弦取这一台在那四小节上的进行，variants 是几句轮换 */
function phrase(station: number, bar: number, rhythm: readonly number[], voice: string, variants: number): Hit[] {
  const block = Math.floor(bar / 4) * 4;
  return melody(mod(Math.floor(bar / 4), variants), station, FOUR.map((k) => chordAt(station, block + k)), rhythm, voice);
}

/** 一句旋律里落在第 offset 小节的部分，at 改成小节内的格数 */
function barOf(sentence: readonly Hit[], offset: number): Hit[] {
  return sentence
    .filter((event) => event.at >= offset * STEPS_PER_BAR && event.at < (offset + 1) * STEPS_PER_BAR)
    .map((event) => ({ ...event, at: event.at - offset * STEPS_PER_BAR }));
}

/** 合成器浪潮：铺底、八度贝斯、十六分音符的琶音与四踩；副歌进主旋律，每八小节末尾一段小鼓填充 */
function synthwave(bar: number): Hit[] {
  const out: Hit[] = [];
  const [root, ...tones] = chordAt(0, bar);
  const chorus = mod(bar, 16) >= 8;
  const fill = mod(bar, 8) === 7;
  for (const interval of tones) hit(out, 0, 'pad', root + 12 + interval, 16, 0.5);
  for (let k = 0; k < 8; k++) hit(out, k * 2, 'bass', root + OCTAVES[k], 2, k % 2 === 0 ? 0.95 : 0.7);
  const notes = [root + 12, root + 12 + tones[0], root + 12 + tones[1], root + 24];
  for (let step = 0; step < (fill ? 12 : 16); step++) hit(out, step, 'arp', notes[ARP[step]], 1, (chorus ? 0.8 : 0.55) * (step % 4 === 0 ? 1 : 0.8));
  for (const step of [0, 4, 8, 12]) hit(out, step, 'kick', 0, 1, 1);
  hit(out, 4, 'snare', 0, 1, 0.9);
  for (let k = 0; k < (fill ? 4 : 1); k++) hit(out, 12 + k, 'snare', 0, 1, fill ? 0.6 + k * 0.13 : 0.9);
  for (let step = 1; step < 16; step++) {
    if (step % 4 === 0) continue;
    if (step % 2 === 0) hit(out, step, 'hat', 0, 1, 0.55);
    else if (chorus) hit(out, step, 'hat', 0, 1, 0.3);
  }
  if (mod(bar, 2) === 1) hit(out, 14, 'openhat', 0, 1, 0.5);
  if (chorus) out.push(...barOf(phrase(0, bar, LEAD, 'lead', 3), mod(bar, 4)));
  return out;
}

/**
 * 嘻哈：带摇摆的 boom-bap 鼓、正拍的长音贝斯、黑胶底噪，以及像采样一样循环的电钢琴旋律（四小节一句、两句轮换）。
 * 每一轮的第五小节抽掉旋律，只剩鼓和贝斯；第八小节小鼓填充。
 */
function hiphop(bar: number): Hit[] {
  const out: Hit[] = [];
  const [root] = chordAt(1, bar);
  const loop = mod(bar, 8);
  const fill = loop === 7;
  hit(out, 0, 'vinyl', 0, 16, 1);
  hit(out, 0, 'bass', root, 7, 0.95);
  if (!fill) hit(out, 10, 'bass', hash01(bar, 10, 1) < 0.3 ? root + 7 : root, 6, 0.8);
  if (loop !== 4) out.push(...barOf(phrase(1, bar, KEYS, 'keys', 2), mod(bar, 4)));
  for (const step of fill ? [0] : KICKS[Math.floor(hash01(bar, 0, 1) * KICKS.length)]) hit(out, step, 'kick', 0, 1, step === 0 ? 1 : 0.85);
  hit(out, 4, 'snare', 0, 1, 0.95);
  if (fill) for (let k = 0; k < 4; k++) hit(out, 12 + k, 'snare', 0, 1, 0.6 + k * 0.13);
  else hit(out, 12, 'snare', 0, 1, 0.95);
  // 幽灵音符：很轻的小鼓，撒在正拍之间
  for (const step of [2, 7, 9, 15]) if (!(fill && step >= 12) && hash01(bar, step, 2) < 0.22) hit(out, step, 'snare', 0, 1, 0.25);
  for (let step = 0; step < 16; step++) {
    const roll = hash01(bar, step, 3);
    if (step % 2 === 0) {
      if (roll < 0.88) hit(out, step, 'hat', 0, 1, step % 4 === 0 ? 0.35 : 0.55);
    } else if (roll < 0.22) hit(out, step, 'hat', 0, 1, 0.3);
  }
  if (loop % 2 === 1 && hash01(bar, 14, 4) < 0.5) hit(out, 14, 'openhat', 0, 1, 0.4);
  return out;
}

/**
 * 浩室：四踩、反拍的开镲、拍手、切分的钢琴和弦戳与反拍贝斯。十六小节一轮：后半段进沙锤与合成器的主旋律，
 * 第十三、十四小节抽掉鼓与和弦戳换成铺底，末两小节军鼓滚奏带回主段。
 */
function house(bar: number): Hit[] {
  const out: Hit[] = [];
  const [root, ...tones] = chordAt(2, bar);
  const section = mod(bar, 16);
  const late = section >= 8;
  const breakdown = section === 12 || section === 13;
  if (breakdown) {
    for (const interval of tones) hit(out, 0, 'pad', root + 24 + interval, 16, 0.6);
  } else {
    for (const step of [0, 4, 8, 12]) hit(out, step, 'kick', 0, 1, 1);
    for (const step of [4, 12]) hit(out, step, 'clap', 0, 1, 0.85);
    for (const step of section % 2 === 0 ? [4, 7, 11, 14] : [2, 6, 10, 13]) {
      for (const interval of tones) hit(out, step, 'stab', root + 12 + interval, 2, step % 4 === 0 ? 0.9 : 0.7);
    }
  }
  for (let step = 2; step < 16; step += 4) hit(out, step, 'openhat', 0, 1, 0.5);
  for (let step = 1; step < 16; step += 2) hit(out, step, 'hat', 0, 1, 0.4);
  if (late && !breakdown) for (let step = 0; step < 16; step += 2) hit(out, step, 'shaker', 0, 1, 0.35);
  if (section === 14) for (let step = 8; step < 16; step += 2) hit(out, step, 'snare', 0, 1, 0.4 + (step - 8) * 0.04);
  if (section === 15) for (let step = 8; step < 16; step++) hit(out, step, 'snare', 0, 1, 0.45 + (step - 8) * 0.06);
  for (const step of [2, 6, 10, 14]) hit(out, step, 'bass', root, 2, 0.9);
  if (late && section % 2 === 1) hit(out, 13, 'bass', root + 12, 1, 0.6);
  if ((section >= 8 && section < 12) || section >= 14) out.push(...barOf(phrase(2, bar, HOOK, 'lead', 3), mod(bar, 4)));
  return out;
}

function barEvents(station: number, bar: number): Hit[] {
  return station === 0 ? synthwave(bar) : station === 1 ? hiphop(bar) : house(bar);
}

/** 第 step 格（从上下文时间 0 数起的第几个十六分音符）上开始响的全部音符 */
export function sequenceStep(station: number, step: number): NoteEvent[] {
  const at = mod(step, STEPS_PER_BAR);
  return barEvents(station, (step - at) / STEPS_PER_BAR)
    .filter((event) => event.at === at)
    .map(({ at: _at, ...event }) => event);
}

// ---------------------------------------------------------------- 合成

interface Patch {
  /** 同时发声的振荡器；不止一个时相邻两个相差 detune 音分 */
  waves: readonly OscillatorType[];
  detune: number;
  /** 低通滤波器的截止频率，以及起音时先冲到它的多少倍 */
  cutoff: number;
  sweep: number;
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  /** 满力度时这一个音的峰值 */
  gain: number;
}

/**
 * 各台的乐器。不在这里的声部都按鼓来合成。
 * 混音靠各声部自己的音量配平，软限幅只拦偶发的尖峰
 */
const PATCHES: ReadonlyArray<Readonly<Record<string, Patch>>> = [
  {
    bass: { waves: ['sawtooth', 'square'], detune: 6, cutoff: 520, sweep: 2.2, attack: 0.004, decay: 0.12, sustain: 0.6, release: 0.06, gain: 0.16 },
    pad: { waves: ['sawtooth', 'sawtooth', 'sawtooth'], detune: 9, cutoff: 1300, sweep: 1, attack: 0.35, decay: 0.5, sustain: 0.8, release: 0.5, gain: 0.08 },
    arp: { waves: ['square'], detune: 0, cutoff: 2600, sweep: 2.5, attack: 0.002, decay: 0.11, sustain: 0.15, release: 0.04, gain: 0.1 },
    lead: { waves: ['sawtooth', 'square'], detune: 10, cutoff: 3200, sweep: 1.2, attack: 0.02, decay: 0.2, sustain: 0.7, release: 0.12, gain: 0.11 },
  },
  {
    bass: { waves: ['sine', 'triangle'], detune: 0, cutoff: 300, sweep: 1, attack: 0.006, decay: 0.25, sustain: 0.7, release: 0.1, gain: 0.22 },
    keys: { waves: ['sine', 'triangle'], detune: 4, cutoff: 2400, sweep: 1.5, attack: 0.008, decay: 0.5, sustain: 0.35, release: 0.2, gain: 0.26 },
  },
  {
    bass: { waves: ['sawtooth'], detune: 0, cutoff: 700, sweep: 2, attack: 0.003, decay: 0.12, sustain: 0.4, release: 0.05, gain: 0.2 },
    stab: { waves: ['sawtooth', 'square'], detune: 7, cutoff: 2200, sweep: 3, attack: 0.003, decay: 0.18, sustain: 0.2, release: 0.08, gain: 0.09 },
    pad: { waves: ['sawtooth', 'sawtooth'], detune: 10, cutoff: 1100, sweep: 1, attack: 0.5, decay: 1, sustain: 0.9, release: 0.6, gain: 0.09 },
    lead: { waves: ['square'], detune: 0, cutoff: 2800, sweep: 2, attack: 0.004, decay: 0.14, sustain: 0.25, release: 0.06, gain: 0.1 },
  },
];

/** 横跨整小节的长音声部：中途调到这一台时要把它补上，不然铺底要等下一小节才进来 */
const HELD = new Set(['pad', 'vinyl']);

/** 一个乐器音：振荡器 → 低通 → 音量包络。seconds 之后进入释音，声音一停节点全部断开 */
function tone(ctx: BaseAudioContext, dest: AudioNode, patch: Patch, at: number, hz: number, seconds: number, velocity: number): void {
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.Q.value = 1;
  filter.frequency.setValueAtTime(patch.cutoff * patch.sweep, at);
  filter.frequency.exponentialRampToValueAtTime(patch.cutoff, at + Math.max(patch.decay, 0.02));
  const env = ctx.createGain();
  const peak = velocity * patch.gain;
  env.gain.setValueAtTime(0, at);
  env.gain.linearRampToValueAtTime(peak, at + patch.attack);
  env.gain.setTargetAtTime(peak * patch.sustain, at + patch.attack, patch.decay / 3);
  env.gain.setTargetAtTime(0, Math.max(at + seconds, at + patch.attack), patch.release / 5);
  filter.connect(env).connect(dest);
  const oscillators = patch.waves.map((wave, k) => {
    const osc = ctx.createOscillator();
    osc.type = wave;
    osc.frequency.value = hz;
    osc.detune.value = (k - (patch.waves.length - 1) / 2) * patch.detune * 2;
    osc.connect(filter);
    osc.start(at);
    osc.stop(at + Math.max(seconds, patch.attack) + patch.release + 0.02);
    return osc;
  });
  oscillators[0].onended = () => {
    for (const osc of oscillators) osc.disconnect();
    filter.disconnect();
    env.disconnect();
  };
}

interface Burst {
  type: BiquadFilterType;
  hz: number;
  q?: number;
  level: number;
  attack?: number;
  decay?: number;
  delay?: number;
  /** 一直响到音符结束，而不是敲一下就衰减 */
  hold?: boolean;
  /** 叠上随机的爆点（黑胶唱片的那种） */
  pops?: boolean;
}

/** 一个鼓：全部由噪声与掉频的正弦拼出来。seconds 只对 hold 的噪声有意义 */
function drum(ctx: BaseAudioContext, dest: AudioNode, noise: AudioBuffer, voice: string, at: number, velocity: number, seconds: number): void {
  const hiss = ({ type, hz, q = 0.7, level, attack = 0, decay = 0.05, delay = 0, hold = false, pops = false }: Burst): void => {
    const start = at + delay;
    const end = start + (hold ? seconds : attack + decay);
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = hz;
    filter.Q.value = q;
    const env = ctx.createGain();
    const peak = velocity * level;
    if (hold) {
      env.gain.setValueAtTime(peak, start);
      env.gain.setValueAtTime(peak, end);
      env.gain.linearRampToValueAtTime(0, end + 0.05);
    } else {
      env.gain.setValueAtTime(attack > 0 ? 0.0005 : peak, start);
      if (attack > 0) env.gain.linearRampToValueAtTime(peak, start + attack);
      env.gain.exponentialRampToValueAtTime(0.0005, start + attack + decay);
    }
    if (pops) {
      for (let time = start + Math.random() * 0.3; time < end; time += 0.08 + Math.random() * 0.5) {
        env.gain.setValueAtTime(peak * 2 + Math.random() * peak * 3, time);
        env.gain.exponentialRampToValueAtTime(0.0005, time + 0.008);
        // 爆点过后回到底噪的电平
        env.gain.setValueAtTime(peak, time + 0.008);
      }
    }
    src.connect(filter).connect(env).connect(dest);
    src.start(start, Math.random() * 1.5);
    src.stop(end + 0.07);
    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      env.disconnect();
    };
  };
  const ping = (wave: OscillatorType, from: number, to: number, decay: number, level: number): void => {
    const osc = ctx.createOscillator();
    osc.type = wave;
    osc.frequency.setValueAtTime(from, at);
    osc.frequency.exponentialRampToValueAtTime(to, at + decay * 0.3);
    const env = ctx.createGain();
    env.gain.setValueAtTime(velocity * level, at);
    env.gain.exponentialRampToValueAtTime(0.001, at + decay);
    osc.connect(env).connect(dest);
    osc.start(at);
    osc.stop(at + decay + 0.02);
    osc.onended = () => {
      osc.disconnect();
      env.disconnect();
    };
  };
  switch (voice) {
    case 'kick':
      ping('sine', 170, 44, 0.34, 0.55);
      hiss({ type: 'highpass', hz: 3500, level: 0.2, decay: 0.015 });
      break;
    case 'snare':
      hiss({ type: 'bandpass', hz: 1800, q: 0.6, level: 0.6, decay: 0.2 });
      ping('triangle', 200, 150, 0.08, 0.35);
      break;
    case 'clap':
      for (let k = 0; k < 3; k++) hiss({ type: 'bandpass', hz: 1250, q: 1.3, level: 0.6, decay: 0.018, delay: k * 0.011 });
      hiss({ type: 'bandpass', hz: 1250, q: 1.3, level: 0.45, decay: 0.15, delay: 0.033 });
      break;
    case 'hat':
      hiss({ type: 'highpass', hz: 7800, level: 0.45, decay: 0.045 });
      break;
    case 'openhat':
      hiss({ type: 'highpass', hz: 7000, level: 0.4, decay: 0.26 });
      break;
    case 'shaker':
      hiss({ type: 'bandpass', hz: 5800, q: 1.6, level: 0.38, attack: 0.02, decay: 0.06 });
      break;
    case 'vinyl':
      hiss({ type: 'lowpass', hz: 3600, level: 0.012, hold: true, pops: true });
      break;
    default:
      break;
  }
}

function makeNoise(ctx: BaseAudioContext): AudioBuffer {
  const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 2), ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let k = 0; k < data.length; k++) data[k] = Math.random() * 2 - 1;
  return buffer;
}

// ---------------------------------------------------------------- 播放器

/** 定时器多久排一次（毫秒） */
const TICK_MS = 100;
/** 平时提前这么多秒排程 */
const LOOKAHEAD = 0.35;
/** 定时器被浏览器拖慢（标签页在后台）时，最多提前这么多秒 */
const MAX_LOOKAHEAD = 3;
/** 已经过去这么久的音符不再补奏：补上去只会敲在半拍上 */
const LATE = 0.06;
/** 调台的淡入与淡出：淡入稍长一些，盖住接到半拍上的头一下 */
const FADE_IN = 0.4;
const FADE_OUT = 0.3;

interface Channel {
  /** 这一台所有声音的汇合点，音量已经按 TRIM 配好 */
  bus: GainNode;
  /** 调台时的淡入淡出 */
  fade: GainNode;
  /** 淡入淡出走到了哪里：从 from 到 to，at 起用 seconds 走完 */
  level: { from: number; to: number; at: number; seconds: number };
}

/** 每一台的整体音量：配平之后只有偶发的尖峰会碰到软限幅的拐点 */
const TRIM = [0.65, 0.66, 0.95];
/** 软限幅的拐点与上限：输入在 ±KNEE 以内原样通过，再往上圆滑地压向 ±CEILING */
const KNEE = 0.7;
const CEILING = 0.9;

/**
 * 软限幅曲线。浏览器把 −1 到 +1 的输入铺满整条曲线，超出两端的一律取端点的值。
 * 不用压缩器：它跟得慢，尖峰照样冲过满刻度，而且会自动补增益，输出反而比输入更响。这条曲线是确定的。
 */
function clipCurve(): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(4097);
  for (let k = 0; k < curve.length; k++) {
    const x = (k / (curve.length - 1)) * 2 - 1;
    const magnitude = Math.abs(x);
    curve[k] = Math.sign(x) * (magnitude <= KNEE ? magnitude : KNEE + (CEILING - KNEE) * Math.tanh((magnitude - KNEE) / (CEILING - KNEE)));
  }
  return curve;
}

export interface RadioOptions {
  /** 现在的上下文时间；离线渲染时换成虚拟时钟 */
  now?: () => number;
  /** 手动排程：不开定时器，由调用方一遍遍调用 schedule()（离线验证用） */
  manual?: boolean;
}

export class Radio {
  private readonly channels: (Channel | undefined)[] = [];
  private readonly clipper: WaveShaperNode;
  private readonly now: () => number;
  private readonly manual: boolean;
  private noise: AudioBuffer | null = null;
  /** 现在调在的第几台；−1 是关着 */
  private current = -1;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** 下一个还没排程的十六分音符 */
  private nextStep = 0;
  private lastTick = 0;

  constructor(
    private readonly ctx: BaseAudioContext,
    out: AudioNode,
    options: RadioOptions = {},
  ) {
    this.now = options.now ?? (() => ctx.currentTime);
    this.manual = options.manual === true;
    // 三台共用一级软限幅
    this.clipper = ctx.createWaveShaper();
    this.clipper.curve = clipCurve();
    this.clipper.connect(out);
  }

  /** 调到第几台，传 null 关掉。重复传同一个台没有效果，所以可以每帧调用。越界的台号按 null 处理 */
  tune(station: number | null): void {
    const target = station !== null && (station < 0 || station >= RADIO_STATIONS.length) ? null : station;
    if (target === this.current) return;
    const now = this.now();
    if (this.current >= 0) this.fade(this.channels[this.current]!, 0, FADE_OUT, now);
    this.stopTimer();
    this.current = -1;
    if (target === null) return;
    this.noise ??= makeNoise(this.ctx);
    const channel = (this.channels[target] ??= this.createChannel(target));
    this.current = target;
    this.fade(channel, 1, FADE_IN, now);
    // 接到正在播的位置上。step 是此刻所在的那一格：它刚开始的话自己的音符照常排，长音从现在响到这一小节结束
    const seconds = stepSeconds(target);
    let step = Math.floor(now / seconds);
    while (step > 0 && stepTime(target, step) > now) step--;
    const fresh = stepTime(target, step) >= now - LATE;
    this.join(target, step, now, fresh);
    this.nextStep = step + (fresh ? 0 : 1);
    this.lastTick = now;
    this.schedule(now + LOOKAHEAD);
    if (!this.manual) this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  /** 把到 until（上下文时间）为止该响的音符全部排进去。定时器与离线验证都走这里 */
  schedule(until: number): void {
    if (this.current < 0) return;
    const station = this.current;
    const seconds = stepSeconds(station);
    for (let guard = 0; guard < 10000; guard++) {
      const at = stepTime(station, this.nextStep);
      if (at >= until) return;
      const step = this.nextStep++;
      // 定时器来晚了：这一格已经过去，跳过，不补奏
      if (at < this.now() - LATE) continue;
      this.play(station, sequenceStep(station, step), Math.max(at, this.now()), seconds);
    }
  }

  dispose(): void {
    this.stopTimer();
    this.current = -1;
    for (const channel of this.channels) channel?.bus.disconnect();
    this.clipper.disconnect();
  }

  private stopTimer(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  private tick(): void {
    const now = this.now();
    // 定时器被拖慢的话，下一次多排一些，免得断档
    const lookahead = Math.min(MAX_LOOKAHEAD, Math.max(LOOKAHEAD, (now - this.lastTick) * 1.5 + 0.2));
    this.lastTick = now;
    this.schedule(now + lookahead);
  }

  private createChannel(station: number): Channel {
    const bus = this.ctx.createGain();
    bus.gain.value = TRIM[station];
    const fade = this.ctx.createGain();
    fade.gain.value = 0;
    bus.connect(fade).connect(this.clipper);
    return { bus, fade, level: { from: 0, to: 0, at: 0, seconds: 1 } };
  }

  /**
   * 从此刻的音量淡到 to。此刻的音量按上一次淡入淡出的进度算，不读 AudioParam.value：
   * 上一次的斜坡还没走完就再调台（或关掉）时，它不一定反映正在响的音量，读错了会咔哒一声。
   */
  private fade(channel: Channel, to: number, seconds: number, now: number): void {
    const { from, at, seconds: duration } = channel.level;
    const current = from + (channel.level.to - from) * clamp((now - at) / duration, 0, 1);
    channel.fade.gain.cancelScheduledValues(now);
    channel.fade.gain.setValueAtTime(current, now);
    channel.fade.gain.linearRampToValueAtTime(to, now + seconds);
    channel.level = { from: current, to, at: now, seconds };
  }

  /** 调到这一台时，把此刻已经在响的长音（从小节头开始的铺底、底噪）补上 */
  private join(station: number, step: number, now: number, fresh: boolean): void {
    const at = mod(step, STEPS_PER_BAR);
    const bar = (step - at) / STEPS_PER_BAR;
    for (const [offset, events] of [
      [-STEPS_PER_BAR, bar > 0 ? barEvents(station, bar - 1) : []],
      [0, barEvents(station, bar)],
    ] as const) {
      for (const event of events) {
        const start = offset + event.at;
        if (!HELD.has(event.voice) || start > at || (start === at && fresh) || at >= start + event.steps) continue;
        this.play(station, [{ ...event, steps: start + event.steps - at }], now, stepSeconds(station));
      }
    }
  }

  private play(station: number, events: readonly NoteEvent[], at: number, seconds: number): void {
    const channel = this.channels[station]!;
    const patches = PATCHES[station];
    for (const event of events) {
      const patch = patches[event.voice];
      if (patch) tone(this.ctx, channel.bus, patch, at, 440 * 2 ** ((event.midi - 69) / 12), event.steps * seconds, event.velocity);
      else drum(this.ctx, channel.bus, this.noise!, event.voice, at, event.velocity, event.steps * seconds);
    }
  }
}
