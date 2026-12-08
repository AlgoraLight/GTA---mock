import * as THREE from 'three';
import { clamp01, lerp, smoothstep } from '@/core/math';
import type { NightUniforms } from '@/render/materials';
import type { Sky } from '@/render/Sky';
import type { Water } from '@/render/Water';

/**
 * 昼夜：推进游戏时间，并把一套按时刻关键帧插值出的调色板分发给天空、海面、灯光、雾与各材质。
 * 白天（6:00–20:00）每现实秒推进 1 游戏分钟，夜间推进速度加倍，一整天约 19 现实分钟。
 */

interface SkyKey {
  hour: number;
  zenith: number;
  horizon: number;
  fog: number;
  hemiSky: number;
  hemiGround: number;
  hemi: number;
  /** 画面曝光（色调映射前的整体倍率） */
  exposure: number;
  skyTint: number;
  groundTint: number;
  waterDeep: number;
  waterShallow: number;
}

const NIGHT: Omit<SkyKey, 'hour'> = {
  zenith: 0x070b1a,
  horizon: 0x1a2544,
  fog: 0x0f1728,
  hemiSky: 0x4d62a0,
  hemiGround: 0x1e2432,
  // 夜里的环境光与曝光都要比白天「更亮」才看得见东西：色调映射会把很暗的颜色直接压成纯黑，
  // 环境光压得太低的话立面和路面就只剩窗灯。再往上加，地面会被照得发白像积雪，楼体被冲淡，窗灯、霓虹和路灯光斑都显不出来了
  hemi: 1.2,
  exposure: 2.2,
  skyTint: 0x2c3d6b,
  groundTint: 0x0c0f16,
  waterDeep: 0x071b29,
  waterShallow: 0x0e3a47,
};

/** 时刻关键帧（小时）：黎明 → 上午 → 正午 → 午后 → 黄金时刻 → 日落 → 暮色 → 夜 */
const KEYS: SkyKey[] = [
  { hour: 0, ...NIGHT },
  { hour: 4.8, ...NIGHT },
  { hour: 6.2, zenith: 0x3a5396, horizon: 0xf7b98c, fog: 0xdcb6a8, hemiSky: 0x8a9cc8, hemiGround: 0x5c4c46, hemi: 1.15, exposure: 1.1, skyTint: 0xb59aa8, groundTint: 0x4a4038, waterDeep: 0x16405c, waterShallow: 0x3a7f8c },
  { hour: 7.8, zenith: 0x3a86dc, horizon: 0xd9e9f4, fog: 0xd1e1ec, hemiSky: 0xbddaf6, hemiGround: 0x7f7668, hemi: 1.4, exposure: 1.0, skyTint: 0xa9d2f2, groundTint: 0x62645f, waterDeep: 0x0f5576, waterShallow: 0x2fb0b4 },
  { hour: 12, zenith: 0x2a7ae2, horizon: 0xcde9f8, fog: 0xcfe4f0, hemiSky: 0xc6e3fc, hemiGround: 0x8c8373, hemi: 1.5, exposure: 1.0, skyTint: 0xa8d4f6, groundTint: 0x676962, waterDeep: 0x0d5a80, waterShallow: 0x33b6b6 },
  { hour: 16.5, zenith: 0x3279d2, horizon: 0xe6dcc4, fog: 0xe6dac5, hemiSky: 0xcadcec, hemiGround: 0x91816a, hemi: 1.35, exposure: 1.0, skyTint: 0xb0cbe6, groundTint: 0x6c665c, waterDeep: 0x0e5273, waterShallow: 0x2ea6ab },
  { hour: 18, zenith: 0x4866b4, horizon: 0xffb473, fog: 0xf3c09a, hemiSky: 0xcdb8d8, hemiGround: 0x7c604e, hemi: 1.2, exposure: 1.0, skyTint: 0xd8a8b0, groundTint: 0x5c4a40, waterDeep: 0x15466a, waterShallow: 0x3a8f9c },
  { hour: 18.8, zenith: 0x3c4290, horizon: 0xff7d5c, fog: 0xd98b86, hemiSky: 0xab88ba, hemiGround: 0x5c4444, hemi: 1.05, exposure: 1.0, skyTint: 0xc07a98, groundTint: 0x3a2c34, waterDeep: 0x123457, waterShallow: 0x3a7090 },
  { hour: 19.8, zenith: 0x1c2459, horizon: 0xd8658e, fog: 0x6f5b88, hemiSky: 0x5e5c98, hemiGround: 0x261d2e, hemi: 1.0, exposure: 1.45, skyTint: 0x5a4a86, groundTint: 0x1a1620, waterDeep: 0x0b2440, waterShallow: 0x225a70 },
  { hour: 21.2, ...NIGHT },
  { hour: 24, ...NIGHT },
];

const SUNRISE = 6.2;
const SUNSET = 19.0;
/** 正午太阳的最大高度角 */
const MAX_ELEVATION = THREE.MathUtils.degToRad(68);
const SUN_LOW = new THREE.Color(0xff8a3c);
const SUN_HIGH = new THREE.Color(0xfff3df);
const MOON_COLOR = new THREE.Color(0x9db4ff);

const cA = new THREE.Color();
const cB = new THREE.Color();
const lightDir = new THREE.Vector3();

export class DayNight {
  /** 游戏时间：一天内的小时数 0–24 */
  hour = 15;
  /** 太阳方向（指向太阳），y ≤ 0 表示在地平线以下 */
  readonly sunDir = new THREE.Vector3(0, 1, 0);
  /** 夜间程度 0–1：路灯、窗灯、霓虹、车灯都跟着它走 */
  night = 0;
  readonly moonDir = new THREE.Vector3(-0.45, 0.72, -0.35).normalize();
  /** 主光方向（指向光源）：白天是太阳、夜里是月亮，两者之间连续过渡 */
  readonly keyDir = new THREE.Vector3(0, 1, 0);
  /** 当前时刻插值出的调色板（十六进制颜色为 sRGB） */
  readonly key: SkyKey = { hour: 0, zenith: 0, horizon: 0, fog: 0, hemiSky: 0, hemiGround: 0, hemi: 1, skyTint: 0, groundTint: 0, exposure: 1, waterDeep: 0, waterShallow: 0 };

  /** 推进游戏时间 */
  update(dt: number): void {
    const nightTime = this.hour >= 20 || this.hour < 6;
    this.hour += dt * (nightTime ? 1 / 30 : 1 / 60);
    if (this.hour >= 24) this.hour -= 24;
  }

  /** 直接设置时间（调试与读档） */
  setHour(hour: number): void {
    this.hour = ((hour % 24) + 24) % 24;
  }

  /** 一天里太阳走过的时间比例：0 日出、1 日落；夜间落在 0–1 之外 */
  private sunPhase(): number {
    return (this.hour - SUNRISE) / (SUNSET - SUNRISE);
  }

  /** 计算当前时刻的太阳方向与调色板 */
  evaluate(): void {
    const t = this.hour;
    let index = 0;
    while (index < KEYS.length - 2 && KEYS[index + 1].hour <= t) index++;
    const a = KEYS[index];
    const b = KEYS[index + 1];
    const f = clamp01((t - a.hour) / (b.hour - a.hour));
    // 颜色在线性空间里插值，再写回十六进制
    const blendHex = (ha: number, hb: number): number => cA.setHex(ha).lerp(cB.setHex(hb), f).getHex();
    const key = this.key;
    key.hour = t;
    key.zenith = blendHex(a.zenith, b.zenith);
    key.horizon = blendHex(a.horizon, b.horizon);
    key.fog = blendHex(a.fog, b.fog);
    key.hemiSky = blendHex(a.hemiSky, b.hemiSky);
    key.hemiGround = blendHex(a.hemiGround, b.hemiGround);
    key.skyTint = blendHex(a.skyTint, b.skyTint);
    key.groundTint = blendHex(a.groundTint, b.groundTint);
    key.waterDeep = blendHex(a.waterDeep, b.waterDeep);
    key.waterShallow = blendHex(a.waterShallow, b.waterShallow);
    key.hemi = lerp(a.hemi, b.hemi, f);
    key.exposure = lerp(a.exposure, b.exposure, f);

    // 太阳从东边升起、向西边落下，轨迹偏南；日出前与日落后高度角为负
    const phase = this.sunPhase();
    const elevation = Math.sin(phase * Math.PI) * MAX_ELEVATION;
    const azimuth = phase * Math.PI;
    this.sunDir.set(Math.cos(azimuth) * Math.cos(elevation), Math.sin(elevation), 0.42 * Math.sin(azimuth) * Math.cos(elevation)).normalize();
    this.night = 1 - smoothstep(-0.1, 0.07, this.sunDir.y);
  }

  /**
   * 把调色板写入各个目标。主方向光白天是太阳、夜里是月亮（夜里也保留阴影），
   * 两者之间连续过渡，黄昏不会出现方向或颜色的跳变。
   */
  apply(targets: {
    sky: Sky;
    water: Water;
    keyLight: THREE.DirectionalLight;
    hemi: THREE.HemisphereLight;
    fog: THREE.FogExp2;
    night: NightUniforms;
    exposure: { value: number };
  }): void {
    const { sky, water, keyLight, hemi, fog, night, exposure } = targets;
    const key = this.key;
    const height = this.sunDir.y;
    // 太阳贡献的权重：太阳在地平线附近开始让位给月亮
    const sunWeight = smoothstep(-0.04, 0.16, height);
    const moonWeight = 1 - sunWeight;
    const sunVisible = smoothstep(-0.12, 0.0, height);

    lightDir.copy(this.sunDir).multiplyScalar(sunWeight).addScaledVector(this.moonDir, moonWeight).normalize();
    this.keyDir.copy(lightDir);
    keyLight.color.copy(SUN_LOW).lerp(SUN_HIGH, smoothstep(0.02, 0.5, height)).lerp(MOON_COLOR, moonWeight);
    // 月光只是给夜里定个偏蓝的色调：再亮的话整片路面像被探照灯扫过
    keyLight.intensity = sunWeight * 2.3 + moonWeight * 0.4;

    hemi.color.setHex(key.hemiSky);
    hemi.groundColor.setHex(key.hemiGround);
    hemi.intensity = key.hemi * 0.62;

    fog.color.setHex(key.fog);
    fog.density = lerp(0.00052, 0.00105, this.night);

    sky.uniforms.uZenith.value.setHex(key.zenith);
    sky.uniforms.uHorizon.value.setHex(key.horizon);
    sky.uniforms.uSunDir.value.copy(this.sunDir);
    sky.uniforms.uMoonDir.value.copy(this.moonDir);
    sky.uniforms.uNight.value = this.night;
    sky.uniforms.uSunColor.value.copy(SUN_LOW).lerp(SUN_HIGH, smoothstep(0.02, 0.5, height)).multiplyScalar(sunVisible);

    water.uniforms.uDeep.value.setHex(key.waterDeep);
    water.uniforms.uShallow.value.setHex(key.waterShallow);
    water.uniforms.uSky.value.setHex(key.horizon);
    water.uniforms.uSunColor.value.copy(keyLight.color);
    water.uniforms.uSunDir.value.copy(lightDir);
    water.uniforms.uSunPower.value = sunVisible + moonWeight * 0.45;

    night.uNight.value = this.night;
    night.uSkyTint.value.setHex(key.skyTint);
    night.uGroundTint.value.setHex(key.groundTint);
    exposure.value = key.exposure;
  }
}
