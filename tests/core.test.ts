import { describe, expect, it } from 'vitest';
import { CollisionWorld, COLLISION_TAG, type StaticBox } from '@/world/Collision';
import { angleDiff, damp, dampAngle, hashInt, moveTowards, wrapAngle, yawFromDir } from '@/core/math';
import { Rng } from '@/core/Rng';

describe('math', () => {
  it('wrapAngle 归一化到 ±π 以内', () => {
    expect(wrapAngle(0)).toBe(0);
    // 奇数倍 π 落在边界上，符号取决于浮点舍入，只断言绝对值
    expect(Math.abs(wrapAngle(Math.PI * 3))).toBeCloseTo(Math.PI);
    expect(wrapAngle(-Math.PI * 2.5)).toBeCloseTo(-Math.PI / 2);
    for (let k = -20; k <= 20; k++) expect(Math.abs(wrapAngle(k * 0.7))).toBeLessThanOrEqual(Math.PI);
  });

  it('angleDiff 给出最短旋转方向', () => {
    expect(angleDiff(0.1, 0.3)).toBeCloseTo(0.2);
    expect(angleDiff(3.0, -3.0)).toBeCloseTo(2 * Math.PI - 6);
    expect(angleDiff(-3.0, 3.0)).toBeCloseTo(-(2 * Math.PI - 6));
  });

  it('朝向约定：yaw = 0 朝北（−Z），右侧在其顺时针一侧（东）', () => {
    const north = yawFromDir(0, -1);
    expect(north).toBeCloseTo(0);
    // 前方向量 (−sin yaw, −cos yaw)、右方向量 (cos yaw, −sin yaw)
    expect(Math.cos(north)).toBeCloseTo(1);
    expect(-Math.sin(north)).toBeCloseTo(0);
    // 任意方向都能还原出同一个朝向角，且右方向量与前方向量垂直
    for (let k = 0; k < 16; k++) {
      const yaw = (k / 16) * 2 * Math.PI;
      const dx = -Math.sin(yaw);
      const dz = -Math.cos(yaw);
      expect(angleDiff(yawFromDir(dx, dz), yaw)).toBeCloseTo(0, 10);
      expect(dx * Math.cos(yaw) + dz * -Math.sin(yaw)).toBeCloseTo(0, 10);
    }
  });

  it('指数平滑与帧率无关：分两步与一步结果一致', () => {
    const one = damp(0, 10, 4, 0.1);
    const two = damp(damp(0, 10, 4, 0.05), 10, 4, 0.05);
    expect(one).toBeCloseTo(two, 10);
    // 从 3.0 转到 −3.0 的最短路径是正向转过 2π − 6
    expect(dampAngle(3.0, -3.0, 1, 1)).toBeCloseTo(3.0 + (2 * Math.PI - 6) * (1 - Math.exp(-1)), 10);
    expect(dampAngle(0.2, 0.1, 1000, 1)).toBeCloseTo(0.1, 6);
  });

  it('moveTowards 不会越过目标', () => {
    expect(moveTowards(0, 1, 5)).toBe(1);
    expect(moveTowards(0, 1, 0.2)).toBeCloseTo(0.2);
    expect(moveTowards(2, 1, 5)).toBe(1);
  });
});

describe('Rng', () => {
  it('同种子产生相同序列', () => {
    const a = new Rng(42);
    const b = new Rng(42);
    for (let k = 0; k < 100; k++) expect(a.next()).toBe(b.next());
  });

  it('取值落在声明范围内', () => {
    const rng = new Rng(7);
    for (let k = 0; k < 1000; k++) {
      const v = rng.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
      const i = rng.int(2, 5);
      expect(i).toBeGreaterThanOrEqual(2);
      expect(i).toBeLessThan(5);
      const r = rng.range(-3, 3);
      expect(r).toBeGreaterThanOrEqual(-3);
      expect(r).toBeLessThan(3);
    }
  });

  it('fork 只由当前状态与 key 决定，且派生不推进父级状态', () => {
    const a = new Rng(99).fork(5);
    const b = new Rng(99).fork(5);
    const x = a.fork(11).next();
    expect(b.fork(11).next()).toBe(x);
    expect(new Rng(99).fork(5).fork(11).next()).toBe(x);
    expect(a.fork(12).next()).not.toBe(x);
    expect(a.next()).toBe(b.next());
  });

  it('hashInt 对顺序敏感', () => {
    expect(hashInt(1, 2)).not.toBe(hashInt(2, 1));
    expect(hashInt(1, 2)).toBe(hashInt(1, 2));
  });
});

describe('CollisionWorld', () => {
  const world = new CollisionWorld();
  const out: StaticBox[] = [];
  world.add(10, 0, 10, 20, 10, 20);
  world.add(-5, 0, -30, 30, 3, -28, COLLISION_TAG.railing);
  world.build(-50, -50, 50, 50);

  it('矩形查询返回相交的盒子且可按 tag 过滤', () => {
    expect(world.query(0, 0, 15, 15, out)).toHaveLength(1);
    expect(world.query(0, -35, 40, 0, out)).toHaveLength(1);
    expect(world.query(0, -35, 40, 0, out, COLLISION_TAG.building)).toHaveLength(0);
  });

  it('overlaps 考虑 y 范围', () => {
    expect(world.overlaps(12, 0, 12, 18, 5, 18)).toBe(true);
    expect(world.overlaps(12, 11, 12, 18, 15, 18)).toBe(false);
  });

  it('圆从盒子表面推出，停在半径处', () => {
    const push = { x: 0, z: 0, nx: 0, nz: 0 };
    expect(world.resolveCircle(9, 15, 2, 0, 2, push)).toBe(true);
    expect(push.x).toBeCloseTo(8);
    expect(push.z).toBeCloseTo(15);
    expect(push.nx).toBeCloseTo(-1);
    // 圆心在盒子内部：沿最薄方向推出
    expect(world.resolveCircle(19.5, 15, 0.5, 0, 2, push)).toBe(true);
    expect(push.x).toBeCloseTo(20.5);
    // y 范围不相交的盒子不参与
    expect(world.resolveCircle(9, 15, 2, 12, 14, push)).toBe(false);
    // 不相交时不改动
    expect(world.resolveCircle(0, 0, 1, 0, 2, push)).toBe(false);
    expect(push.x).toBe(0);
  });

  it('射线返回最近的命中与法线；最大距离由方向向量的长度决定', () => {
    const hit = world.raycast(0, 5, 15, 100, 0, 0)!;
    expect(hit).not.toBeNull();
    expect(hit.t).toBeCloseTo(10);
    expect(hit.nx).toBeCloseTo(-1);
    // 太短的射线够不到
    expect(world.raycast(0, 5, 15, 5, 0, 0)).toBeNull();
    // 被更近的栏杆挡住
    const blocked = world.raycast(0, 2, 0, 0, 0, -100)!;
    expect(blocked.t).toBeCloseTo(28);
    expect(blocked.nz).toBeCloseTo(1);
    expect(world.raycast(0, 20, 15, 100, 0, 0)).toBeNull();
    // 按 tag 过滤后穿过栏杆
    const through = world.raycast(0, 2, 0, 0, 0, -100, COLLISION_TAG.building)!;
    expect(through).toBeNull();
    // 斜射：先撞到盒子的顶面
    const top = world.raycast(15, 20, 15, 0, -100, 0)!;
    expect(top.t).toBeCloseTo(10);
    expect(top.ny).toBeCloseTo(1);
  });
});
