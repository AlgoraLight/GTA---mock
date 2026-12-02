import { hashInt } from './math';

/**
 * 带种子的确定性随机数（mulberry32）。
 * 城市生成与所有程序化内容都必须经由它：同一 seed 生成同一座城市，这是存档与测试能够成立的前提。
 */
export class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** 返回 [0, 1) */
  next(): number {
    let t = (this.state = (this.state + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  /** [min, max) 内的整数；max === min 时返回 min */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min));
  }

  chance(probability: number): boolean {
    return this.next() < probability;
  }

  sign(): 1 | -1 {
    return this.next() < 0.5 ? -1 : 1;
  }

  pick<T>(items: readonly T[]): T {
    return items[Math.min(items.length - 1, Math.floor(this.next() * items.length))];
  }

  /** 按 [值, 权重] 列表加权抽取 */
  weighted<T>(items: readonly (readonly [T, number])[]): T {
    let total = 0;
    for (const [, w] of items) total += w;
    let r = this.next() * total;
    for (const [value, w] of items) {
      r -= w;
      if (r <= 0) return value;
    }
    return items[items.length - 1][0];
  }

  /** 原地洗牌（Fisher–Yates），返回同一个数组 */
  shuffle<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      const tmp = items[i];
      items[i] = items[j];
      items[j] = tmp;
    }
    return items;
  }

  /** 近似标准正态分布（Box–Muller 的单变量形式，截断在 ±3） */
  gauss(): number {
    const u = Math.max(1e-9, this.next());
    const v = this.next();
    const r = Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
    return r > 3 ? 3 : r < -3 ? -3 : r;
  }

  /**
   * 派生子随机源。相同的当前状态与相同的 keys 得到相同的子序列，
   * 因此可以按「街区坐标」「载具编号」等稳定标识取随机数而不受遍历顺序影响。
   */
  fork(...keys: number[]): Rng {
    return new Rng(hashInt(this.state, ...keys));
  }
}

const TAU = Math.PI * 2;
