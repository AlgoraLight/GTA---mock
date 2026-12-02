import { describe, expect, it } from 'vitest';
import { blockCenter, generateCity } from '@/world/CityGenerator';
import { BAY_COL, CURB_HEIGHT, DECK_HEIGHT, HALF_ROAD, LANE_OUTER, WALK_CENTER, gridX, gridZ } from '@/world/constants';
import { groundHeight, isWater, surfaceAt } from '@/world/ground';
import { BAY_WATER, districtAt } from '@/world/layout';
import type { CityData } from '@/world/types';

/** generateCity 相对昂贵，整个文件共用一份 */
const city: CityData = generateCity();

const WALKABLE = new Set(['lot', 'grass', 'paving', 'sand']);

/** 矩形边界上的采样点都必须是可建设的地面（不是马路、人行道或水面） */
function expectOnBuildableGround(x0: number, z0: number, x1: number, z1: number, what: string): void {
  const step = 1;
  for (let x = x0; x <= x1; x += step) {
    for (const z of [z0, z1]) {
      expect(WALKABLE.has(surfaceAt(city, x, z)), `${what} 压到了 ${surfaceAt(city, x, z)} @ (${x.toFixed(1)}, ${z.toFixed(1)})`).toBe(true);
    }
  }
  for (let z = z0; z <= z1; z += step) {
    for (const x of [x0, x1]) {
      expect(WALKABLE.has(surfaceAt(city, x, z)), `${what} 压到了 ${surfaceAt(city, x, z)} @ (${x.toFixed(1)}, ${z.toFixed(1)})`).toBe(true);
    }
  }
}

describe('CityGenerator', () => {
  it('同一个 seed 生成完全相同的城市', () => {
    const again = generateCity(city.seed);
    expect(JSON.stringify(again.buildings)).toBe(JSON.stringify(city.buildings));
    expect(JSON.stringify(again.shapes)).toBe(JSON.stringify(city.shapes));
    expect(JSON.stringify(again.props)).toBe(JSON.stringify(city.props));
    expect(JSON.stringify(again.signs)).toBe(JSON.stringify(city.signs));
    expect(JSON.stringify(again.signals)).toBe(JSON.stringify(city.signals));
    expect(JSON.stringify(again.parkingSpots)).toBe(JSON.stringify(city.parkingSpots));
  });

  it('不同的 seed 生成不同的城市', () => {
    const other = generateCity(city.seed + 1);
    expect(JSON.stringify(other.buildings)).not.toBe(JSON.stringify(city.buildings));
  });

  it('城市有足够的内容量', () => {
    expect(city.blocks).toHaveLength(16 * 12);
    expect(city.buildings.length).toBeGreaterThan(500);
    expect(city.shapes.length).toBeGreaterThan(2000);
    expect(city.props.length).toBeGreaterThan(1500);
    expect(city.signs.length).toBeGreaterThan(80);
    expect(city.parkingSpots.length).toBeGreaterThan(40);
    expect(city.packages).toHaveLength(15);
    expect(city.ramps).toHaveLength(5);
    expect(city.elevated.map((e) => e.id)).toEqual(['bridge-2', 'bridge-6', 'bridge-9', 'pier', 'pier-platform']);
    expect(city.ferris).not.toBeNull();
    expect(city.lighthouse).not.toBeNull();
  });

  it('建筑不压马路与人行道', () => {
    for (const building of city.buildings) {
      expectOnBuildableGround(building.x0, building.z0, building.x1, building.z1, `建筑 #${building.id}`);
    }
  });

  it('区域名称覆盖全城', () => {
    expect(districtAt(...blockCenter(1, 1))).toBe('maple');
    expect(districtAt(...blockCenter(5, 2))).toBe('downtown');
    expect(districtAt(...blockCenter(8, 2))).toBe('strip');
    expect(districtAt(...blockCenter(7, 5))).toBe('midtown');
    expect(districtAt(...blockCenter(3, 5))).toBe('park');
    expect(districtAt(...blockCenter(2, 9))).toBe('costa');
    expect(districtAt(...blockCenter(8, 10))).toBe('docks');
    expect(districtAt(...blockCenter(13, 2))).toBe('ocean');
    expect(districtAt(...blockCenter(13, 6))).toBe('pier');
    expect(districtAt(...blockCenter(12, 9))).toBe('palms');
    expect(districtAt(gridX(BAY_COL), gridZ(5))).toBe('coralBay');
    expect(districtAt(5000, 5000)).toBeNull();
  });

  it('地点、包裹、拾取点与停放位都可达：不在墙里、不在水里', () => {
    const check = (x: number, z: number, what: string): void => {
      expect(Number.isNaN(groundHeight(city, x, z)), `${what} 在水里 @ (${x.toFixed(1)}, ${z.toFixed(1)})`).toBe(false);
      expect(city.collision.pointInside(x, 1.2, z), `${what} 在碰撞体里 @ (${x.toFixed(1)}, ${z.toFixed(1)})`).toBe(false);
    };
    for (const place of city.places) check(place.x, place.z, `地点 ${place.id}`);
    for (const spot of city.parkingSpots) check(spot.x, spot.z, '停放位');
    for (const spawn of city.npcSpawns) check(spawn.x, spawn.z, 'NPC 出生点');
    for (const item of city.packages) check(item.x, item.z, '隐藏包裹');
    for (const item of city.pickups) check(item.x, item.z, `拾取点 ${item.kind}`);
  });

  it('有固定用途的地点都登记了', () => {
    const ids = city.places.map((p) => p.id);
    for (const id of ['hospital', 'police', 'safehouse', 'garage', 'garage-door', 'bank', 'lockup', 'clubSol', 'clubCuervo', 'gangHangout', 'gunshop-midtown', 'gunshop-ocean', 'spray-midtown', 'spray-palms']) {
      expect(ids).toContain(id);
    }
  });
});

describe('ground', () => {
  it('车行道为 0，人行道与街区高出路缘', () => {
    expect(groundHeight(city, gridX(3) + 2, gridZ(4) + 30)).toBe(0);
    expect(surfaceAt(city, gridX(3) + 2, gridZ(4) + 30)).toBe('road');
    expect(groundHeight(city, gridX(3) + HALF_ROAD + 1.75, gridZ(4) + 30)).toBeCloseTo(CURB_HEIGHT, 10);
    expect(surfaceAt(city, gridX(3) + HALF_ROAD + 1.75, gridZ(4) + 30)).toBe('walk');
    expect(groundHeight(city, gridX(3) + 15, gridZ(4) + 30)).toBeCloseTo(CURB_HEIGHT, 10);
  });

  it('被移除的道路成为超级街区的一部分', () => {
    // 公园内部原本的道路位置现在是草地
    expect(surfaceAt(city, gridX(3), gridZ(5) + 40)).toBe('grass');
    expect(surfaceAt(city, gridX(3) + 30, gridZ(6))).toBe('grass');
    // 港区堆场内部是硬地
    expect(['lot', 'paving']).toContain(surfaceAt(city, gridX(8), gridZ(9) + 40));
  });

  it('珊瑚湾是水，桥面除外', () => {
    expect(isWater(city, BAY_WATER.x0 + 20, gridZ(5))).toBe(true);
    // 水岸线本身仍算陆地（滨湾步道），再往外一步就是水
    expect(isWater(city, BAY_WATER.x0, gridZ(5))).toBe(false);
    expect(isWater(city, BAY_WATER.x0 + 0.5, gridZ(5))).toBe(true);
    expect(isWater(city, BAY_WATER.x1, gridZ(5))).toBe(false);
    for (const row of [2, 6, 9]) {
      expect(isWater(city, gridX(11), gridZ(row))).toBe(false);
      expect(groundHeight(city, gridX(11), gridZ(row))).toBeCloseTo(DECK_HEIGHT, 10);
      expect(groundHeight(city, gridX(11), gridZ(row) + WALK_CENTER)).toBeCloseTo(DECK_HEIGHT + CURB_HEIGHT, 10);
      // 引桥坡道从岸边的 0 平滑升到桥面高度
      const rampStart = gridX(10) + 10.5;
      expect(groundHeight(city, rampStart, gridZ(row))).toBeCloseTo(0, 10);
      const mid = groundHeight(city, rampStart + 25, gridZ(row));
      expect(mid).toBeGreaterThan(1);
      expect(mid).toBeLessThan(3);
    }
    // 桥面之外紧邻处仍是水
    expect(isWater(city, gridX(11), gridZ(6) + 12)).toBe(true);
  });

  it('公园的湖是水，栈桥是高架路面', () => {
    const lake = city.ponds[0];
    expect(isWater(city, lake.x, lake.z)).toBe(true);
    expect(isWater(city, lake.x + lake.rx + 3, lake.z)).toBe(false);
    const pier = city.elevated.find((e) => e.id === 'pier')!;
    expect(groundHeight(city, pier.x1 - 30, pier.z)).toBeCloseTo(pier.height, 10);
    expect(isWater(city, pier.x1 - 30, pier.z + 30)).toBe(true);
  });

  it('特技坡道沿线高度线性抬升，外侧不变', () => {
    for (const ramp of city.ramps) {
      const fx = -Math.sin(ramp.yaw);
      const fz = -Math.cos(ramp.yaw);
      const low = groundHeight(city, ramp.x - fx * (ramp.length / 2 - 0.2), ramp.z - fz * (ramp.length / 2 - 0.2));
      const high = groundHeight(city, ramp.x + fx * (ramp.length / 2 - 0.2), ramp.z + fz * (ramp.length / 2 - 0.2));
      expect(low - CURB_HEIGHT).toBeLessThan(0.3);
      expect(high - CURB_HEIGHT).toBeGreaterThan(ramp.height - 0.3);
      expect(high - CURB_HEIGHT).toBeLessThanOrEqual(ramp.height);
    }
  });

  it('车道中心线与滨湾步道都在路面上', () => {
    expect(surfaceAt(city, gridX(4) + LANE_OUTER, gridZ(4) + 30)).toBe('road');
    expect(surfaceAt(city, gridX(10) + 10.5 + 4, gridZ(5) + 30)).toBe('walk');
    expect(surfaceAt(city, gridX(12) - 10.5 - 4, gridZ(5) + 30)).toBe('walk');
    // 海滨大道以东是沙滩
    expect(surfaceAt(city, gridX(14) + 10.5 + 5, gridZ(5) + 30)).toBe('sand');
  });
});
