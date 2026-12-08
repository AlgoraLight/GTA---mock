import { describe, expect, it } from 'vitest';
import { generateCity } from '@/world/CityGenerator';
import { HALF_ROAD, PITCH, gridX, gridZ } from '@/world/constants';
import { findRoadblockPoint } from '@/systems/PoliceSystem';
import type { CityData } from '@/world/types';

const city: CityData = generateCity();
const net = city.roadNetwork;
const point = { x: 0, z: 0, d: -1 };

/** 朝 yaw 方向从 (x, z) 出发找路障落点；min/max 是前方距离的范围，clear 用来排除不能设卡的候选点 */
function find(x: number, z: number, yaw: number, minAhead = 90, maxAhead = 120, clear?: (x: number, z: number) => boolean): boolean {
  return findRoadblockPoint(net, city.elevated, x, z, yaw, minAhead, maxAhead, point, clear);
}

/** 找一条沿 axis 方向连续经过 count 个路口的直路，返回起点路口的网格下标；bridgeRows 里的不要 */
function straightRoad(axis: 'ns' | 'ew', count: number): { i: number; j: number } | null {
  for (const node of net.nodes) {
    let ok = true;
    for (let k = 1; k < count && ok; k++) {
      const next = axis === 'ew' ? net.nodeAt(node.i + k, node.j) : net.nodeAt(node.i, node.j + k);
      const previous = axis === 'ew' ? net.nodeAt(node.i + k - 1, node.j) : net.nodeAt(node.i, node.j + k - 1);
      ok = !!next && !!previous && !!net.edgeBetween(previous.id, next.id) && !city.elevated.some((zone) => Math.abs((axis === 'ew' ? node.z : next.z) - zone.z) < zone.halfWidth + 20);
    }
    if (ok) return { i: node.i, j: node.j };
  }
  return null;
}

describe('findRoadblockPoint', () => {
  it('在直路上：落点在同一条路的前方，方向是行驶方向', () => {
    const road = straightRoad('ew', 4);
    expect(road).not.toBeNull();
    if (!road) return;
    // 从路口往东 20 米处朝东行驶：前方 120 米离下一个路口还有 20 多米，不会被路口排除
    const x = gridX(road.i) + 20;
    const z = gridZ(road.j);
    // 朝东是 yaw = −π/2（前方向量 (−sin yaw, −cos yaw)）
    expect(find(x, z, -Math.PI / 2)).toBe(true);
    expect(point.d).toBe(0);
    expect(point.x).toBeCloseTo(x + 120, 5);
    expect(point.z).toBeCloseTo(z, 5);
    // 由远及近地找，路口里不要：离路口 20 米内的几个候选点都被跳过，落到路口前 17 米处
    expect(find(x, z, -Math.PI / 2, 90, 143)).toBe(true);
    expect(point.x).toBeCloseTo(x + 125, 5);
  });

  it('南北向的路按南北方向找，方向下标也对', () => {
    const road = straightRoad('ns', 4);
    expect(road).not.toBeNull();
    if (!road) return;
    const x = gridX(road.i);
    const z = gridZ(road.j) + 20;
    // 朝南（+z）是 yaw = π
    expect(find(x, z, Math.PI)).toBe(true);
    expect(point.d).toBe(2);
    expect(point.x).toBeCloseTo(x, 5);
    expect(point.z).toBeCloseTo(z + 120, 5);
  });

  it('落点附近有车就往近处换一个候选点，整段都有车就不设卡', () => {
    const road = straightRoad('ew', 4);
    expect(road).not.toBeNull();
    if (!road) return;
    const x = gridX(road.i) + 20;
    const z = gridZ(road.j);
    // 120 米处停着一辆车：它前后 10 米内都不设卡，114 米处只离它 6 米，由远及近退到 108 米
    expect(find(x, z, -Math.PI / 2, 90, 120, (cx, cz) => Math.hypot(cx - (x + 120), cz - z) > 10)).toBe(true);
    expect(point.x).toBeCloseTo(x + 108, 5);
    expect(point.z).toBeCloseTo(z, 5);
    expect(find(x, z, -Math.PI / 2, 90, 120, () => false)).toBe(false);
  });

  it('横穿马路的方向、不在路上的时候都不设卡', () => {
    const road = straightRoad('ew', 4);
    expect(road).not.toBeNull();
    if (!road) return;
    const x = gridX(road.i) + 20;
    const z = gridZ(road.j);
    expect(find(x, z, 0)).toBe(false);
    // 公园超级街区内部：离最近的马路还有 40 米
    const park = { x: 0, z: 0, yaw: 0, axis: 'ew' as const, dist: 0 };
    net.snapToRoad(-364.5, 0, park);
    expect(park.dist).toBeGreaterThan(20);
    expect(find(-364.5, 0, -Math.PI / 2)).toBe(false);
  });

  it('前方已经出了城（路到头了）就不设卡', () => {
    // 最东边一条东西向路的尽头路口：路只从西边来
    const end = net.nodes.find((node) => !net.nodeAt(node.i + 1, node.j) && !!net.nodeAt(node.i - 1, node.j) && !!net.edgeBetween(node.id, net.nodeAt(node.i - 1, node.j)!.id));
    expect(end).toBeDefined();
    if (!end) return;
    const snapped = { x: 0, z: 0, yaw: 0, axis: 'ew' as const, dist: 0 };
    expect(net.snapToRoad(end.x - 5, end.z, snapped)).toBe(true);
    expect(snapped.dist).toBeLessThanOrEqual(HALF_ROAD + 1.5);
    expect(find(end.x - 5, end.z, -Math.PI / 2)).toBe(false);
    // 掉头往西，路还长
    expect(find(end.x - 5, end.z, Math.PI / 2)).toBe(true);
    expect(point.d).toBe(1);
  });

  it('再往前要上桥的时候不设卡，反方向可以', () => {
    const zone = city.elevated.find((item) => item.id.startsWith('bridge'));
    expect(zone).toBeDefined();
    if (!zone) return;
    // 引桥从 zone.x0 往西 50 米；从这里朝东，90–120 米之后都在桥面上
    const x = zone.x0 - 30;
    const snapped = { x: 0, z: 0, yaw: 0, axis: 'ew' as const, dist: 0 };
    expect(net.snapToRoad(x, zone.z, snapped)).toBe(true);
    expect(snapped.dist).toBeLessThanOrEqual(HALF_ROAD + 1.5);
    expect(find(x, zone.z, -Math.PI / 2)).toBe(false);
    if (find(x, zone.z, Math.PI / 2)) {
      expect(point.d).toBe(1);
      expect(point.x).toBeLessThan(x - 90 + PITCH);
      expect(point.x).toBeLessThan(zone.x0 - 8);
    }
  });
});
