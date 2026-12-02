import {
  BAY_COL,
  BAY_WEST_ROAD,
  BEACH_ROAD_COL,
  BEACH_WIDTH,
  BRIDGE_ROWS,
  COLS,
  HALF_CORRIDOR,
  ISLAND_WEST_ROAD,
  LAND_MARGIN,
  ORIGIN_X,
  ORIGIN_Z,
  PARK,
  PITCH,
  PORT_YARD,
  PROMENADE_WIDTH,
  ROWS,
  gridX,
  gridZ,
} from './constants';
import type { BlockKind, DistrictId, SpecialId } from './types';

/**
 * 路网布局规则：只由网格坐标决定哪里有路口、哪里有路段。
 * 路段存在的条件是两端路口都存在，所以移除若干路口就等于移除了与之相连的所有路段。
 */

function nodeKey(i: number, j: number): number {
  return (i + 1) * 64 + (j + 1);
}

/** 科斯塔区最东的一列；以东是码头区 */
const COSTA_LAST_COL = 4;

/** 超级街区内部的路口（不含外围边界道路上的路口） */
const REMOVED_NODES: ReadonlySet<number> = (() => {
  const set = new Set<number>();
  for (const area of [PARK, PORT_YARD]) {
    for (let c = area.c0 + 1; c <= area.c1; c++) {
      for (let r = area.r0 + 1; r <= area.r1; r++) set.add(nodeKey(c, r));
    }
  }
  return set;
})();

/** 路口 (i, j) 是否存在 */
export function hasNode(i: number, j: number): boolean {
  if (i < 0 || j < 0 || i > COLS || j > ROWS) return false;
  if (i === BAY_COL && !BRIDGE_ROWS.includes(j)) return false;
  if (i > BEACH_ROAD_COL) return false;
  return !REMOVED_NODES.has(nodeKey(i, j));
}

/** 水平路段 (i, j)–(i+1, j) 是否存在 */
export function hasEdgeH(i: number, j: number): boolean {
  return hasNode(i, j) && hasNode(i + 1, j);
}

/** 垂直路段 (i, j)–(i, j+1) 是否存在 */
export function hasEdgeV(i: number, j: number): boolean {
  return hasNode(i, j) && hasNode(i, j + 1);
}

/** 水平路段是否是跨湾大桥的一部分 */
export function isBridgeEdgeH(i: number, j: number): boolean {
  return BRIDGE_ROWS.includes(j) && i >= BAY_WEST_ROAD && i < ISLAND_WEST_ROAD;
}

/** 珊瑚湾的水域范围（x 方向；z 方向贯通南北） */
export const BAY_WATER = {
  x0: gridX(BAY_WEST_ROAD) + HALF_CORRIDOR + PROMENADE_WIDTH,
  x1: gridX(ISLAND_WEST_ROAD) - HALF_CORRIDOR - PROMENADE_WIDTH,
};

export interface LandRect {
  id: 'mainland' | 'island';
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/** 两块陆地：大陆与屏障岛。陆地之外都是海，玩家不能游泳，落水即溺水。 */
export const LAND_RECTS: readonly LandRect[] = [
  {
    id: 'mainland',
    x0: gridX(0) - HALF_CORRIDOR - LAND_MARGIN,
    z0: gridZ(0) - HALF_CORRIDOR - LAND_MARGIN,
    x1: BAY_WATER.x0,
    z1: gridZ(ROWS) + HALF_CORRIDOR + LAND_MARGIN,
  },
  {
    id: 'island',
    x0: BAY_WATER.x1,
    z0: gridZ(0) - HALF_CORRIDOR - LAND_MARGIN,
    x1: gridX(BEACH_ROAD_COL) + HALF_CORRIDOR + BEACH_WIDTH,
    z1: gridZ(ROWS) + HALF_CORRIDOR + LAND_MARGIN,
  },
];

/** 地图范围（含周边海域），雷达与全图用它做投影 */
export const MAP_BOUNDS = {
  minX: LAND_RECTS[0].x0 - 60,
  minZ: LAND_RECTS[0].z0 - 60,
  maxX: LAND_RECTS[1].x1 + 60,
  maxZ: LAND_RECTS[1].z1 + 60,
};

export function blockCoordX(x: number): number {
  return (x - ORIGIN_X) / PITCH;
}

export function blockCoordZ(z: number): number {
  return (z - ORIGIN_Z) / PITCH;
}

/** 世界坐标 → 街区坐标（整数，可能越界） */
export function blockAt(x: number, z: number, out: { c: number; r: number }): void {
  out.c = Math.floor(blockCoordX(x));
  out.r = Math.floor(blockCoordZ(z));
}

/** 街区 (c, r) 所属区域的 id */
export function districtOfBlock(c: number, r: number): DistrictId {
  if (c >= BAY_COL && c < ISLAND_WEST_ROAD) return 'coralBay';
  if (c >= BEACH_ROAD_COL) return r < 6 ? 'ocean' : r < 8 ? 'pier' : 'palms';
  if (c >= ISLAND_WEST_ROAD) return r < 6 ? 'ocean' : r < 8 ? 'pier' : 'palms';
  if (r <= 3) return c <= 2 ? 'maple' : c <= 6 ? 'downtown' : 'strip';
  if (r === 4) return c <= 1 ? 'maple' : 'midtown';
  if (r <= 6) return c <= 1 ? 'maple' : c <= PARK.c1 ? 'park' : 'midtown';
  if (r === 7) return c <= COSTA_LAST_COL ? 'costa' : 'midtown';
  return c <= COSTA_LAST_COL ? 'costa' : 'docks';
}

/**
 * 世界坐标所在的区域；在开阔海面上返回 null。
 * 陆地边缘与沙滩归入相邻的街区，因此对坐标先截断到网格范围。
 */
export function districtAt(x: number, z: number): DistrictId | null {
  const c = blockCoordX(x);
  const r = blockCoordZ(z);
  if (c >= BAY_COL && c < ISLAND_WEST_ROAD) return 'coralBay';
  if (c < -0.6 || c >= COLS + 0.6 || r < -0.6 || r >= ROWS + 0.6) return null;
  return districtOfBlock(Math.min(COLS - 1, Math.max(0, Math.floor(c))), Math.min(ROWS - 1, Math.max(0, Math.floor(r))));
}

const KIND_OF_DISTRICT: Record<DistrictId, BlockKind | null> = {
  maple: 'maple',
  downtown: 'downtown',
  strip: 'strip',
  midtown: 'midtown',
  park: 'park',
  costa: 'costa',
  docks: 'docks',
  ocean: 'ocean',
  pier: 'pier',
  palms: 'palms',
  coralBay: null,
};

export function blockKindOf(c: number, r: number): BlockKind {
  return KIND_OF_DISTRICT[districtOfBlock(c, r)] ?? 'midtown';
}

/** 具有特殊用途的街区（地标、商店、任务地点）：[列, 行, 用途] */
const SPECIAL_BLOCKS: readonly (readonly [number, number, SpecialId])[] = [
  [4, 1, 'plaza'],
  [5, 1, 'cityhall'],
  [4, 2, 'bank'],
  [5, 2, 'tower'],
  [8, 1, 'casino'],
  [9, 1, 'clubCuervo'],
  [8, 2, 'clubSol'],
  [7, 4, 'hospital'],
  [6, 4, 'police'],
  [4, 4, 'safehouse'],
  [5, 4, 'garage'],
  [7, 5, 'gunshop'],
  [6, 7, 'spray'],
  [5, 8, 'lockup'],
  [1, 8, 'gangHangout'],
  [13, 1, 'taxiStand'],
  [13, 3, 'gunshop'],
  [13, 6, 'arcade'],
  [12, 9, 'spray'],
];

export function specialOfBlock(c: number, r: number): SpecialId | null {
  for (const [sc, sr, id] of SPECIAL_BLOCKS) if (sc === c && sr === r) return id;
  return null;
}

/** 街区所属的超级街区；普通街区返回 null */
export function superblockOf(c: number, r: number): 'park' | 'portYard' | null {
  if (c >= PARK.c0 && c <= PARK.c1 && r >= PARK.r0 && r <= PARK.r1) return 'park';
  if (c >= PORT_YARD.c0 && c <= PORT_YARD.c1 && r >= PORT_YARD.r0 && r <= PORT_YARD.r1) return 'portYard';
  return null;
}
