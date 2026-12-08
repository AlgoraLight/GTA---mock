import { describe, expect, it } from 'vitest';
import { RADIO_STATIONS, STEPS_PER_BAR, chordAt, sequenceStep, stepSeconds, stepTime } from '@/audio/Radio';
import type { NoteEvent } from '@/audio/Radio';

const BAR = STEPS_PER_BAR;
const STATIONS = RADIO_STATIONS.map((_, index) => index);
/** 鼓的声部：没有音高 */
const DRUMS = new Set(['kick', 'snare', 'clap', 'hat', 'openhat', 'shaker', 'vinyl']);

type Sounded = { step: number; event: NoteEvent };

/** 从第 from 小节起 bars 小节里的全部音符，按开始的先后排 */
function roll(station: number, bars: number, from = 0): Sounded[] {
  const out: Sounded[] = [];
  for (let step = from * BAR; step < (from + bars) * BAR; step++) for (const event of sequenceStep(station, step)) out.push({ step, event });
  return out;
}

/** 第 bar 小节里各个声部出声的格数（小节内，从 0 数起） */
function barHits(station: number, bar: number): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const { step, event } of roll(station, 1, bar)) out.set(event.voice, [...(out.get(event.voice) ?? []), step - bar * BAR]);
  return out;
}

const pitchClass = (midi: number): number => ((midi % 12) + 12) % 12;

/** 第 bar 小节的和弦音（音级，不分八度） */
function chordTones(station: number, bar: number): number[] {
  const chord = chordAt(station, bar);
  return chord.map((interval, k) => pitchClass(chord[0] + (k ? interval : 0)));
}

describe('RADIO_STATIONS', () => {
  it('三台：台名与曲风只用拉丁字母，速度各不相同', () => {
    expect(RADIO_STATIONS.map((station) => station.genre)).toEqual(['Synthwave', 'Hip-hop', 'House']);
    for (const station of RADIO_STATIONS) {
      expect(station.name).toMatch(/^[A-Z0-9 .]+$/);
      expect(stepSeconds(RADIO_STATIONS.indexOf(station))).toBeCloseTo(60 / station.bpm / 4, 10);
    }
    expect(new Set(RADIO_STATIONS.map((station) => station.bpm)).size).toBe(3);
  });

  it('只有嘻哈摇摆：奇数格往后挪，其余两台严格等分', () => {
    for (const station of STATIONS) {
      const seconds = stepSeconds(station);
      const ontoOdd = stepTime(station, 17) - stepTime(station, 16);
      const offOdd = stepTime(station, 18) - stepTime(station, 17);
      expect(ontoOdd + offOdd).toBeCloseTo(2 * seconds, 10);
      if (RADIO_STATIONS[station].swing === 0) expect(ontoOdd).toBeCloseTo(offOdd, 10);
      else expect(ontoOdd).toBeGreaterThan(offOdd);
    }
  });
});

describe('sequenceStep', () => {
  it('每个音符都有声部、整格的时值与 0–1 的力度', () => {
    for (const station of STATIONS) {
      for (const { event } of roll(station, 64)) {
        expect(event.voice).not.toBe('');
        expect(Number.isInteger(event.midi)).toBe(true);
        expect(Number.isInteger(event.steps)).toBe(true);
        expect(event.steps).toBeGreaterThanOrEqual(1);
        expect(event.steps).toBeLessThanOrEqual(BAR);
        expect(event.velocity).toBeGreaterThan(0);
        expect(event.velocity).toBeLessThanOrEqual(1);
      }
    }
  });

  it('同一声部里同一个音，前一个结束后一个才开始（和弦里几个音同时响是正常的）', () => {
    for (const station of STATIONS) {
      const free = new Map<string, number>();
      for (const { step, event } of roll(station, 48)) {
        const key = `${event.voice} ${event.midi}`;
        expect(step, `第 ${station + 1} 台的 ${event.voice}（${event.midi}）在第 ${step} 格`).toBeGreaterThanOrEqual(free.get(key) ?? 0);
        free.set(key, step + event.steps);
      }
    }
  });

  it('确定性：同一格每次算出来都一样', () => {
    for (const station of STATIONS) expect(roll(station, 16)).toEqual(roll(station, 16));
  });

  it('合成器浪潮与浩室四十八小节一轮，之后完全重复；嘻哈的鼓点按小节号取随机，一直不重复', () => {
    const cycle = 48 * BAR;
    for (const station of [0, 2]) {
      for (let step = cycle; step < cycle * 2; step++) expect(sequenceStep(station, step), `第 ${station + 1} 台第 ${step} 格`).toEqual(sequenceStep(station, step - cycle));
    }
    const first = JSON.stringify(roll(1, 8, 0));
    expect(JSON.stringify(roll(1, 8, 8))).not.toBe(first);
    expect(JSON.stringify(roll(1, 8, 8))).toBe(JSON.stringify(roll(1, 8, 8)));
  });

  it('和弦进行在调上：八小节里至少换三个和弦，根音都是音阶里的音', () => {
    for (const station of STATIONS) {
      const { key, scale } = RADIO_STATIONS[station];
      const roots = new Set<number>();
      for (let bar = 0; bar < 8; bar++) {
        const chord = chordAt(station, bar);
        expect(scale).toContain(pitchClass(chord[0] - key));
        roots.add(pitchClass(chord[0]));
      }
      expect(roots.size).toBeGreaterThanOrEqual(3);
    }
  });

  it('乐器音都在调上：不是音阶里的音，就是当时和弦的和弦音', () => {
    for (const station of STATIONS) {
      const { key, scale } = RADIO_STATIONS[station];
      const degrees = scale.map((degree) => pitchClass(key + degree));
      for (const { step, event } of roll(station, 48)) {
        if (DRUMS.has(event.voice)) continue;
        expect([...degrees, ...chordTones(station, Math.floor(step / BAR))], `第 ${station + 1} 台的 ${event.voice} 在第 ${step} 格`).toContain(pitchClass(event.midi));
      }
    }
  });

  it('每小节头一个低音是和弦的根音（浩室的反拍从第二格起）', () => {
    for (const station of STATIONS) {
      const first = station === 2 ? 2 : 0;
      for (let bar = 0; bar < 16; bar++) {
        const bass = (barHits(station, bar).get('bass') ?? []).filter((at) => at === first);
        expect(bass).toHaveLength(1);
        const note = roll(station, 1, bar).find(({ step, event }) => event.voice === 'bass' && step === bar * BAR + first)!;
        expect(pitchClass(note.event.midi)).toBe(pitchClass(chordAt(station, bar)[0]));
      }
    }
  });

  it('旋律的强拍落在和弦音上，相邻两音跳动不超过一个八度', () => {
    for (const [station, voice] of [
      [0, 'lead'],
      [1, 'keys'],
      [2, 'lead'],
    ] as const) {
      const notes = roll(station, 48).filter(({ event }) => event.voice === voice);
      expect(notes.length).toBeGreaterThan(20);
      for (const { step, event } of notes) {
        if (step % 4 === 0) expect(chordTones(station, Math.floor(step / BAR)), `第 ${station + 1} 台的旋律在第 ${step} 格`).toContain(pitchClass(event.midi));
      }
      for (let k = 1; k < notes.length; k++) {
        // 只比同一句之内的相邻两音：每一句从头起音
        if (Math.floor(notes[k].step / (BAR * 4)) === Math.floor(notes[k - 1].step / (BAR * 4))) {
          expect(Math.abs(notes[k].event.midi - notes[k - 1].event.midi)).toBeLessThanOrEqual(12);
        }
      }
    }
  });

  it('鼓落在该落的地方：四踩、二四拍的小鼓或拍手，每一小节都是', () => {
    for (let bar = 0; bar < 16; bar++) {
      const synth = barHits(0, bar);
      const hip = barHits(1, bar);
      const house = barHits(2, bar);
      const breakdown = bar % 16 === 12 || bar % 16 === 13;
      const fill = bar % 8 === 7;
      expect(synth.get('kick')).toEqual([0, 4, 8, 12]);
      expect(synth.get('snare')).toEqual(fill ? [4, 12, 13, 14, 15] : [4, 12]);
      // 浩室过渡的两小节抽掉底鼓与拍手
      expect(house.get('kick')).toEqual(breakdown ? undefined : [0, 4, 8, 12]);
      expect(house.get('clap')).toEqual(breakdown ? undefined : [4, 12]);
      // 嘻哈：底鼓每小节换个型，填充的小节只留第一下；小鼓在二、四拍（前面可以撒幽灵音符），填充的小节后半小节连着敲
      const kick = hip.get('kick')!;
      expect(kick[0]).toBe(0);
      if (fill) expect(kick).toEqual([0]);
      else expect(kick.length).toBeGreaterThanOrEqual(2);
      const snare = hip.get('snare')!;
      expect(snare).toContain(4);
      if (fill) expect(snare.filter((at) => at >= 12)).toEqual([12, 13, 14, 15]);
      else expect(snare).toContain(12);
    }
  });

  it('三台的和声走向、配器、速度都不一样', () => {
    const contour = (station: number) => {
      const roots = [0, 1, 2, 3].map((bar) => chordAt(station, bar)[0]);
      return roots.slice(1).map((root, k) => root - roots[k]).join(',');
    };
    expect(new Set(STATIONS.map(contour)).size).toBe(3);
    const voices = (station: number) => new Set(roll(station, 16).map(({ event }) => event.voice));
    expect(voices(0)).toEqual(new Set(['pad', 'bass', 'arp', 'lead', 'kick', 'snare', 'hat', 'openhat']));
    expect(voices(1)).toEqual(new Set(['vinyl', 'bass', 'keys', 'kick', 'snare', 'hat', 'openhat']));
    expect(voices(2)).toEqual(new Set(['pad', 'bass', 'stab', 'lead', 'kick', 'clap', 'snare', 'hat', 'openhat', 'shaker']));
    expect(new Set(RADIO_STATIONS.map((station) => station.swing)).size).toBe(2);
  });

  it('有段落变化：主旋律只在部分小节出现，过渡的小节抽掉声部', () => {
    const plays = (station: number, bar: number, voice: string) => barHits(station, bar).has(voice);
    for (let bar = 0; bar < 16; bar++) {
      expect(plays(0, bar, 'lead')).toBe(bar % 16 >= 8);
      expect(plays(1, bar, 'keys')).toBe(bar % 8 !== 4);
      expect(plays(2, bar, 'lead')).toBe(bar % 16 >= 8 && bar % 16 < 12 || bar % 16 >= 14);
      expect(plays(2, bar, 'pad')).toBe(bar % 16 === 12 || bar % 16 === 13);
    }
    expect(plays(2, 3, 'shaker')).toBe(false);
    expect(plays(2, 9, 'shaker')).toBe(true);
  });

  it('有随机变化：同一位置的小节并不都一样', () => {
    const pattern = (station: number, bar: number, voice: string) => JSON.stringify(barHits(station, bar).get(voice));
    // 嘻哈的底鼓型每小节重新挑
    const kicks = new Set([0, 1, 2, 3, 4, 5, 6].map((bar) => pattern(1, bar, 'kick')));
    expect(kicks.size).toBeGreaterThanOrEqual(2);
    // 合成器浪潮副歌的三句旋律（三个变体各取一小节）互不相同
    const leads = new Set([8, 12, 28].map((bar) => JSON.stringify(roll(0, 1, bar).filter(({ event }) => event.voice === 'lead'))));
    expect(leads.size).toBe(3);
    // 浩室相邻两小节的和弦戳不在同一批格子上
    expect(pattern(2, 0, 'stab')).not.toBe(pattern(2, 1, 'stab'));
  });

  it('铺底与黑胶底噪是从小节头开始的整整一小节', () => {
    for (const [station, voice] of [
      [0, 'pad'],
      [1, 'vinyl'],
      [2, 'pad'],
    ] as const) {
      const held = roll(station, 48).filter(({ event }) => event.voice === voice);
      expect(held.length).toBeGreaterThan(0);
      for (const { step, event } of held) {
        expect(step % BAR).toBe(0);
        expect(event.steps).toBe(BAR);
      }
    }
  });
});
