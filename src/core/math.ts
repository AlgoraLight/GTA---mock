/**
 * 与 three.js 无关的通用数学工具。角度一律用弧度。
 *
 * 朝向约定：yaw = 0 面向 −Z（北），正向旋转是从上方看的逆时针。
 * 前方向量 (−sin yaw, −cos yaw)，右方向量 (cos yaw, −sin yaw)，与 `Object3D.rotation.y = yaw`
 * 作用于「正面朝自身局部 −Z」的模型时的结果一致。
 */

export const TAU = Math.PI * 2;
export const HALF_PI = Math.PI / 2;
export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function inverseLerp(a: number, b: number, v: number): number {
  return a === b ? 0 : clamp01((v - a) / (b - a));
}

/** 把 v 从区间 [a0, a1] 映射到 [b0, b1]，两端截断 */
export function remap(v: number, a0: number, a1: number, b0: number, b1: number): number {
  return lerp(b0, b1, inverseLerp(a0, a1, v));
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = inverseLerp(edge0, edge1, x);
  return t * t * (3 - 2 * t);
}

/** 归一化到 (−π, π] */
export function wrapAngle(a: number): number {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
}

/** 从 from 转到 to 的最短带符号角度，范围 (−π, π] */
export function angleDiff(from: number, to: number): number {
  return wrapAngle(to - from);
}

/** 指数平滑系数：写成 1 − e^(−rate·dt) 后与帧率无关，rate 可理解为「每秒收敛的比例」 */
export function dampFactor(rate: number, dt: number): number {
  return 1 - Math.exp(-rate * dt);
}

export function damp(current: number, target: number, rate: number, dt: number): number {
  return current + (target - current) * dampFactor(rate, dt);
}

export function dampAngle(current: number, target: number, rate: number, dt: number): number {
  return current + angleDiff(current, target) * dampFactor(rate, dt);
}

/** 以恒定速度逼近目标 */
export function moveTowards(current: number, target: number, maxDelta: number): number {
  const d = target - current;
  if (Math.abs(d) <= maxDelta) return target;
  return current + Math.sign(d) * maxDelta;
}

/** 前方向量的 x 分量 */
export function fwdX(yaw: number): number {
  return -Math.sin(yaw);
}

/** 前方向量的 z 分量 */
export function fwdZ(yaw: number): number {
  return -Math.cos(yaw);
}

/** 右方向量的 x 分量 */
export function rightX(yaw: number): number {
  return Math.cos(yaw);
}

/** 右方向量的 z 分量 */
export function rightZ(yaw: number): number {
  return -Math.sin(yaw);
}

export function yawFromDir(x: number, z: number): number {
  return Math.atan2(-x, -z);
}

export function dist2D(ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  return Math.sqrt(dx * dx + dz * dz);
}

export function distSq2D(ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  return dx * dx + dz * dz;
}

/** 32 位整数混合，用于把若干整数（种子、格子坐标等）合成一个种子 */
export function hashInt(...parts: number[]): number {
  let h = 0x811c9dc5;
  for (const part of parts) {
    let k = Math.floor(part) | 0;
    k = Math.imul(k ^ (k >>> 16), 0x45d9f3b);
    k = Math.imul(k ^ (k >>> 16), 0x45d9f3b);
    k ^= k >>> 16;
    h = Math.imul(h ^ k, 0x01000193);
  }
  return h >>> 0;
}

/** 二维整数坐标 → [0, 1) 的确定性哈希，着色器外的程序化细节（如窗灯分布）可用 */
export function hash01(x: number, y: number, salt = 0): number {
  return hashInt(x, y, salt) / 4294967296;
}
