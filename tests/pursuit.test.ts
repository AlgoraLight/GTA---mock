import { describe, expect, it } from 'vitest';
import { generateCity } from '@/world/CityGenerator';
import { gridX } from '@/world/constants';
import { OUTFITS } from '@/data/gameplay';
import { World } from '@/World';
import { Actor } from '@/entities/Actor';
import type { Vehicle } from '@/entities/Vehicle';
import { PoliceSystem } from '@/systems/PoliceSystem';

const city = generateCity();
/** 一条南北向道路的路面上 */
const ROAD_X = gridX(7);
const ROAD_Z = -100;

/** 可复现的随机数（mulberry32）：警车与步警的生成位置、外观都吃 Math.random */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 一场追捕：世界里只有玩家（步行，或坐在一辆停着的跑车里）和警察系统，没有车流与行人。
 * 玩家一直不动：坐在车里时生命和车都续着，也不会被捕（这里测的是警车怎么开，不是玩家能撑多久）
 */
class Pursuit {
  readonly world = new World(city);
  readonly police: PoliceSystem;
  readonly player: Actor;
  readonly car: Vehicle | null;
  /** 记在玩家头上的热度 */
  readonly crimes: number[] = [];
  private readonly random = Math.random;

  constructor(seed: number, inCar: boolean) {
    this.police = new PoliceSystem(this.world);
    this.world.onCrime = (amount) => {
      this.crimes.push(amount);
      this.police.addHeat(amount);
    };
    this.world.onBusted = () => {};
    this.player = this.world.addActor(new Actor('player', OUTFITS.player));
    this.world.player = this.player;
    this.player.pos.set(ROAD_X, 0, ROAD_Z);
    if (inCar) {
      this.car = this.world.spawnVehicle('sports', ROAD_X, ROAD_Z, 0);
      this.car.controller = 'player';
      this.car.handbrake = false;
      this.world.enterVehicle(this.player, this.car, 0);
    } else this.car = null;
    Math.random = seeded(seed);
  }

  /** 推进 seconds 秒：警察系统出命令，车辆照着开 */
  step(seconds: number): void {
    for (let i = 0; i < Math.round(seconds * 60); i++) {
      this.police.update(1 / 60, 0, 1);
      this.world.updateVehicles(1 / 60);
      this.world.sweep();
    }
  }

  /** 卸完人的警车（熄火停放、没有司机） */
  parked(): Vehicle[] {
    return this.world.vehicles.filter((v) => v.spec.police && v.controller === 'none' && !v.driver);
  }

  /** 下了车的特警 */
  swatOnFoot(): Actor[] {
    return this.world.actors.filter((actor) => actor.role === 'cop' && actor.alive && !actor.vehicle && actor.maxHealth >= 220);
  }

  distance(vehicle: Vehicle): number {
    return Math.hypot(vehicle.pos.x - this.player.pos.x, vehicle.pos.z - this.player.pos.z);
  }

  /** 玩家不还手也不逃：生命与车都续着 */
  keepAlive(): void {
    this.player.health = this.player.maxHealth;
    if (this.car) this.car.health = this.car.spec.health;
  }

  restore(): void {
    Math.random = this.random;
  }
}

function pursuit(seed: number, inCar: boolean, stars: number, seconds: number, check: (p: Pursuit) => void): void {
  const p = new Pursuit(seed, inCar);
  try {
    p.police.setStars(stars);
    for (let t = 0; t < seconds; t += 0.5) {
      p.step(0.5);
      p.keepAlive();
    }
    check(p);
  } finally {
    p.restore();
  }
}

const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];

describe('警车追一个不动的玩家', () => {
  it.each(SEEDS)('步行的玩家（种子 %i）：警车开到跟前停下，警察下车，不撞人', (seed) => {
    pursuit(seed, false, 3, 25, (p) => {
      expect(p.police.stars).toBe(3);
      expect(p.parked().length).toBeGreaterThanOrEqual(1);
      // 开着的警车没有贴到人身上
      for (const v of p.world.vehicles) if (v.controller === 'police') expect(p.distance(v)).toBeGreaterThan(8);
    });
  });

  it.each(SEEDS)('坐在停着的车里（种子 %i）：警车贴上来停下下车，不把车顶走，也不涨热度', (seed) => {
    pursuit(seed, true, 3, 25, (p) => {
      const moved = Math.hypot(p.car!.pos.x - ROAD_X, p.car!.pos.z - ROAD_Z);
      expect(p.crimes).toEqual([]);
      expect(p.police.heat).toBe(140);
      expect(moved, '玩家的车挪了 ' + moved.toFixed(2) + ' 米').toBeLessThan(3);
      expect(p.parked().length).toBeGreaterThanOrEqual(1);
      expect(Math.min(...p.parked().map((v) => p.distance(v)))).toBeLessThan(15);
    });
  });
});

describe('五星时的特警防暴车', () => {
  it.each(SEEDS)('（种子 %i）头一辆开到跟前卸下四个人，隔一会儿才有下一辆', (seed) => {
    const p = new Pursuit(seed, true);
    try {
      p.police.setStars(5);
      let firstVan: Vehicle | null = null;
      let replaced = false;
      let deployedAt = -1;
      let nextAt = -1;
      for (let t = 0.5; t <= 70 && nextAt < 0; t += 0.5) {
        p.step(0.5);
        p.keepAlive();
        p.police.setStars(5);
        const van = p.police.swatVan;
        if (van) {
          if (!firstVan) firstVan = van;
          else if (van !== firstVan) {
            if (deployedAt < 0) replaced = true;
            else if (nextAt < 0) nextAt = t;
          }
        } else if (firstVan && deployedAt < 0) deployedAt = t;
      }
      expect(replaced, '头一辆还没卸人就没了').toBe(false);
      expect(firstVan, '70 秒内没有出动').not.toBeNull();
      expect(deployedAt, '卸人的时刻').toBeGreaterThan(5);
      expect(deployedAt, '卸人的时刻').toBeLessThan(40);
      expect(p.swatOnFoot().length).toBeGreaterThanOrEqual(4);
      // 卸完人之后至少隔这么久才有下一辆；之后一定会来
      expect(nextAt - deployedAt, '下一辆出动的时刻').toBeGreaterThanOrEqual(13.5);
      expect(nextAt - deployedAt, '下一辆出动的时刻').toBeLessThan(20);
    } finally {
      p.restore();
    }
  });
});
