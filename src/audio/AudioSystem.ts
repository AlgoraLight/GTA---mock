import type { FxEvent } from '@/World';
import { Radio } from './Radio';

/**
 * 音频：全部用 Web Audio 实时合成，不带任何音频文件。
 * 一次性音效（枪声、撞击、爆炸、喇叭）由特效事件触发，按距离衰减并按方位做左右声像；
 * 引擎、轮胎打滑、警笛、直升机旋翼是持续发声体，由游戏每帧更新参数。
 * 车内电台（见 Radio.ts）走单独的音乐总线，音量是 setVolumes 的第三个参数。
 * 浏览器要求音频上下文在用户的第一次交互之后才能启动：页面加载后先调用 prepare() 把上下文和发声链路建好，
 * 进入游戏时再调用 unlock() 启动。
 */

interface Continuous {
  gain: GainNode;
  panner: StereoPannerNode;
}

export class AudioSystem {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private musicBus: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private engine: ({ osc: OscillatorNode; sub: OscillatorNode; filter: BiquadFilterNode } & Continuous) | null = null;
  private skid: ({ filter: BiquadFilterNode } & Continuous) | null = null;
  private siren: ({ osc: OscillatorNode } & Continuous) | null = null;
  private rotor: Continuous | null = null;
  /** 第一次打开电台时才建 */
  private radio: Radio | null = null;
  /** 电台正开着：引擎声让一让 */
  private radioOn = false;
  private volumes = { master: 0.8, sfx: 1, music: 0.5 };

  /**
   * 电台开着时引擎声压到这个比例。默认音量下电台和全油门的引擎声差不多响（实测均方根 0.03–0.05 对 0.04），
   * 不压的话车一跑起来音乐就被盖住；电台关着时引擎声不受影响
   */
  private static readonly ENGINE_UNDER_RADIO = 0.45;

  /**
   * 创建音频上下文与常驻的发声链路。页面加载后就调用：创建上下文要上百毫秒，
   * 留到开局时做会让「开始新游戏」卡一下。没有用户交互时上下文处于挂起状态，不出声。
   */
  prepare(): void {
    if (this.ctx) return;
    try {
      const context = new AudioContext();
      this.ctx = context;
      this.master = context.createGain();
      this.master.connect(context.destination);
      this.sfxBus = context.createGain();
      this.sfxBus.connect(this.master);
      // 电台的音乐总线：页面加载时只建这一条，音符要等真正开播才建
      this.musicBus = context.createGain();
      this.musicBus.connect(this.master);
      // 2 秒的白噪声，循环使用
      const buffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
      const data = buffer.getChannelData(0);
      for (let k = 0; k < data.length; k++) data[k] = Math.random() * 2 - 1;
      this.noise = buffer;
      this.applyVolumes();

      const loop = (): { src: AudioBufferSourceNode; gain: GainNode; panner: StereoPannerNode } => {
        const src = context.createBufferSource();
        src.buffer = buffer;
        src.loop = true;
        const gain = context.createGain();
        gain.gain.value = 0;
        const panner = context.createStereoPanner();
        src.connect(gain).connect(panner).connect(this.sfxBus!);
        src.start();
        return { src, gain, panner };
      };
      const engineLoop = loop();
      const filter = context.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 800;
      const osc = context.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = 60;
      const sub = context.createOscillator();
      sub.type = 'square';
      sub.frequency.value = 30;
      const subGain = context.createGain();
      subGain.gain.value = 0.5;
      osc.connect(filter);
      sub.connect(subGain).connect(filter);
      filter.connect(engineLoop.gain);
      osc.start();
      sub.start();
      engineLoop.src.stop();
      this.engine = { osc, sub, filter, gain: engineLoop.gain, panner: engineLoop.panner };

      const skidLoop = loop();
      const skidFilter = context.createBiquadFilter();
      skidFilter.type = 'bandpass';
      skidFilter.frequency.value = 2100;
      skidFilter.Q.value = 1.4;
      skidLoop.src.connect(skidFilter).connect(skidLoop.gain);
      this.skid = { filter: skidFilter, gain: skidLoop.gain, panner: skidLoop.panner };

      const sirenLoop = loop();
      const sirenOsc = context.createOscillator();
      sirenOsc.type = 'sine';
      sirenOsc.frequency.value = 820;
      const lfo = context.createOscillator();
      lfo.frequency.value = 0.16;
      const lfoGain = context.createGain();
      lfoGain.gain.value = 230;
      lfo.connect(lfoGain).connect(sirenOsc.frequency);
      sirenOsc.connect(sirenLoop.gain);
      sirenOsc.start();
      lfo.start();
      sirenLoop.src.stop();
      this.siren = { osc: sirenOsc, gain: sirenLoop.gain, panner: sirenLoop.panner };

      // 旋翼：滤掉高频的噪声，再被每秒十几次的正弦波调制成一阵一阵的「噗噗」声
      const rotorLoop = loop();
      const rotorFilter = context.createBiquadFilter();
      rotorFilter.type = 'lowpass';
      rotorFilter.frequency.value = 420;
      const chop = context.createGain();
      chop.gain.value = 0.5;
      const blade = context.createOscillator();
      blade.frequency.value = 12.5;
      const bladeDepth = context.createGain();
      bladeDepth.gain.value = 0.5;
      blade.connect(bladeDepth).connect(chop.gain);
      rotorLoop.src.connect(rotorFilter).connect(chop).connect(rotorLoop.gain);
      blade.start();
      rotorLoop.src.stop();
      this.rotor = { gain: rotorLoop.gain, panner: rotorLoop.panner };
    } catch {
      this.ctx = null;
    }
  }

  /** 在用户的第一次交互之后调用；重复调用无害 */
  unlock(): void {
    this.prepare();
    if (this.ctx && this.ctx.state === 'suspended') void this.ctx.resume();
  }

  setVolumes(master: number, sfx: number, music: number): void {
    this.volumes = { master, sfx, music };
    this.applyVolumes();
  }

  private applyVolumes(): void {
    if (!this.ctx || !this.master || !this.sfxBus) return;
    this.master.gain.value = this.volumes.master;
    this.sfxBus.gain.value = this.volumes.sfx;
    if (this.musicBus) this.musicBus.gain.value = this.volumes.music;
  }

  /**
   * 车内电台：调到第几台（RADIO_STATIONS 的下标），传 null 关掉。
   * 只有车里才响由调用方负责：下车、暂停、回到标题时传 null。上下文还挂着的时候调用是安全的，恢复之后从当时的位置接着播。
   */
  setRadio(station: number | null): void {
    this.radioOn = station !== null;
    if (!this.ctx || !this.musicBus) return;
    this.radio ??= new Radio(this.ctx, this.musicBus);
    this.radio.tune(station);
  }

  /** 由声源相对听者的位置算出音量系数与左右声像 */
  private spatial(x: number, z: number, lx: number, lz: number, lyaw: number, maxDistance: number): { gain: number; pan: number } {
    const dx = x - lx;
    const dz = z - lz;
    const dist = Math.hypot(dx, dz);
    const gain = Math.max(0, 1 - dist / maxDistance);
    // 听者的右方向量是 (cos yaw, −sin yaw)
    return { gain: gain * gain, pan: Math.max(-1, Math.min(1, ((dx * Math.cos(lyaw) - dz * Math.sin(lyaw)) / (dist || 1)) * 0.8)) };
  }

  private burst(duration: number, frequency: number, gain: number, pan: number, type: BiquadFilterType = 'bandpass', q = 0.9): void {
    const ctx = this.ctx;
    if (!ctx || !this.noise || !this.sfxBus) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(frequency, now);
    filter.Q.value = q;
    const env = ctx.createGain();
    env.gain.setValueAtTime(Math.max(0.0002, gain), now);
    env.gain.exponentialRampToValueAtTime(0.0002, now + duration);
    const panner = ctx.createStereoPanner();
    panner.pan.value = pan;
    src.connect(filter).connect(env).connect(panner).connect(this.sfxBus);
    src.start(now, Math.random() * 1.5);
    src.stop(now + duration + 0.05);
  }

  private thump(from: number, to: number, duration: number, gain: number, pan: number, type: OscillatorType = 'sine'): void {
    const ctx = this.ctx;
    if (!ctx || !this.sfxBus) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(from, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), now + duration);
    const env = ctx.createGain();
    env.gain.setValueAtTime(Math.max(0.0002, gain), now);
    env.gain.exponentialRampToValueAtTime(0.0002, now + duration);
    const panner = ctx.createStereoPanner();
    panner.pan.value = pan;
    osc.connect(env).connect(panner).connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + duration + 0.05);
  }

  /** 播放本帧的全部一次性音效 */
  process(fx: readonly FxEvent[], lx: number, lz: number, lyaw: number): void {
    if (!this.ctx) return;
    for (const event of fx) {
      const far = event.kind === 'explosion' || event.kind === 'horn';
      const { gain, pan } = this.spatial(event.x, event.z, lx, lz, lyaw, far ? 160 : 70);
      if (gain < 0.015) continue;
      switch (event.kind) {
        case 'shot':
          // id 是武器序号：2 手枪、3 冲锋枪、4 霰弹枪、5 步枪
          if (event.id === 4) {
            this.burst(0.32, 700, 0.9 * gain, pan, 'lowpass');
            this.thump(130, 40, 0.22, 0.7 * gain, pan);
          } else if (event.id === 5) {
            this.burst(0.13, 3000, 0.7 * gain, pan);
            this.burst(0.2, 500, 0.5 * gain, pan, 'lowpass');
            this.thump(150, 50, 0.13, 0.5 * gain, pan);
          } else if (event.id === 3) {
            this.burst(0.07, 2300, 0.55 * gain, pan);
            this.thump(170, 70, 0.05, 0.35 * gain, pan);
          } else {
            this.burst(0.1, 1800, 0.7 * gain, pan);
            this.thump(170, 65, 0.08, 0.45 * gain, pan);
          }
          break;
        case 'crash':
          this.burst(0.22, 900, 0.55 * event.power * gain, pan, 'lowpass');
          this.thump(95, 40, 0.16, 0.5 * event.power * gain, pan);
          this.burst(0.12, 2600, 0.12 * event.power * gain, pan);
          break;
        case 'explosion':
          this.burst(1.3, 260, 1.0 * gain, pan, 'lowpass');
          this.thump(75, 28, 0.9, 0.9 * gain, pan);
          break;
        case 'punch':
          this.burst(0.07, 600, 0.5 * event.power * gain, pan, 'lowpass');
          this.thump(210, 90, 0.07, 0.35 * event.power * gain, pan);
          break;
        case 'hit':
          this.thump(190, 80, 0.06, 0.25 * event.power * gain, pan);
          break;
        case 'horn':
          this.horn(0.45, 0.1 * event.power * gain, pan);
          break;
        default:
          break;
      }
    }
  }

  private horn(duration: number, gain: number, pan: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.sfxBus) return;
    const now = ctx.currentTime;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0002, now);
    env.gain.linearRampToValueAtTime(gain, now + 0.02);
    env.gain.setValueAtTime(gain, now + duration - 0.05);
    env.gain.linearRampToValueAtTime(0.0002, now + duration);
    const panner = ctx.createStereoPanner();
    panner.pan.value = pan;
    env.connect(panner).connect(this.sfxBus);
    for (const frequency of [400, 505]) {
      const osc = ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.value = frequency;
      osc.connect(env);
      osc.start(now);
      osc.stop(now + duration + 0.05);
    }
  }

  /** 简短的提示音：拾取、界面 */
  tone(frequency: number, duration = 0.12, gain = 0.12, type: OscillatorType = 'triangle'): void {
    this.thump(frequency, frequency, duration, gain, 0, type);
  }

  /** 玩家载具的引擎声：rpm 是转速（0–1），load 是油门开度（0–1） */
  setEngine(active: boolean, rpm: number, load: number): void {
    if (!this.ctx || !this.engine) return;
    const now = this.ctx.currentTime;
    const e = this.engine;
    const r = Math.max(0, Math.min(1, rpm));
    e.osc.frequency.setTargetAtTime(52 + r * 175, now, 0.05);
    e.sub.frequency.setTargetAtTime(26 + r * 88, now, 0.05);
    e.filter.frequency.setTargetAtTime(700 + r * 2200, now, 0.05);
    e.gain.gain.setTargetAtTime(active ? (0.045 + load * 0.06) * (this.radioOn ? AudioSystem.ENGINE_UNDER_RADIO : 1) : 0, now, 0.08);
  }

  /** 轮胎打滑声，amount 为 0–1 */
  setSkid(amount: number): void {
    if (!this.ctx || !this.skid) return;
    this.skid.gain.gain.setTargetAtTime(Math.max(0, Math.min(1, amount)) * 0.16, this.ctx.currentTime, 0.05);
  }

  /** 警笛：最近一辆追捕中的警车的位置，null 表示没有 */
  setSiren(x: number | null, z: number, lx: number, lz: number, lyaw: number): void {
    if (!this.ctx || !this.siren) return;
    if (x === null) {
      this.siren.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.2);
      return;
    }
    const { gain, pan } = this.spatial(x, z, lx, lz, lyaw, 170);
    this.siren.gain.gain.setTargetAtTime(gain * 0.13, this.ctx.currentTime, 0.1);
    this.siren.panner.pan.setTargetAtTime(pan, this.ctx.currentTime, 0.1);
  }

  /** 直升机旋翼：直升机的位置，null 表示现在没有直升机 */
  setRotor(x: number | null, z: number, lx: number, lz: number, lyaw: number): void {
    if (!this.ctx || !this.rotor) return;
    const now = this.ctx.currentTime;
    if (x === null) {
      this.rotor.gain.gain.setTargetAtTime(0, now, 0.25);
      return;
    }
    const { gain, pan } = this.spatial(x, z, lx, lz, lyaw, 280);
    this.rotor.gain.gain.setTargetAtTime(gain * 0.22, now, 0.15);
    this.rotor.panner.pan.setTargetAtTime(pan, now, 0.15);
  }

  suspend(): void {
    if (this.ctx && this.ctx.state === 'running') void this.ctx.suspend();
  }

  /**
   * 不看当前状态，直接请求恢复：紧接着 suspend 之后调用时，状态要等挂起完成才会变成 suspended，
   * 这时按状态判断会跳过恢复，声音就一直停着。恢复请求排在挂起后面，最终一定是恢复的。
   */
  resume(): void {
    if (this.ctx && this.ctx.state !== 'closed') void this.ctx.resume();
  }
}
