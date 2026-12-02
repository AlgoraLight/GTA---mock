import { rightX, rightZ, fwdX, fwdZ } from '@/core/math';
import {
  BAY_WEST_ROAD,
  BEACH_ROAD_COL,
  COLS,
  CURB_HEIGHT,
  HALF_CORRIDOR,
  HALF_ROAD,
  ISLAND_WEST_ROAD,
  ORIGIN_X,
  ORIGIN_Z,
  PITCH,
  ROWS,
  SAND_HEIGHT,
  gridX,
  gridZ,
} from './constants';
import { BAY_WATER, LAND_RECTS, hasEdgeH, hasEdgeV, hasNode } from './layout';
import type { GroundData, Pond } from './types';

/**
 * 地面查询：由布局解析计算，不做任何查找表。
 * 车行道高 0；人行道、街区与滨湾步道高 CURB_HEIGHT；沙滩高 SAND_HEIGHT；
 * 桥面与栈桥沿引桥坡道升到 height；特技坡道线性抬升；水面返回 NaN。
 */

export type Surface = 'water' | 'road' | 'walk' | 'sand' | 'lot' | 'grass' | 'paving';

export interface GroundSample {
  /** 水面为 NaN */
  height: number;
  surface: Surface;
}

const scratch: GroundSample = { height: 0, surface: 'road' };

/** 码头浮桥甲板的行走面高度 */
export const DECK_WALK_HEIGHT = 0.3;

/** 高架区引桥坡道的高度系数：两端为 0，中间平段为 1，坡道用 smoothstep 过渡。endRamp 为 0 表示东端没有引桥（伸入海面的栈桥）。渲染桥面时也用它。 */
export function zoneProfile(x: number, x0: number, x1: number, startRamp: number, endRamp: number): number {
  const tStart = (x - x0) / startRamp;
  const tEnd = endRamp > 0 ? (x1 - x) / endRamp : 1;
  const t = Math.min(tStart, tEnd);
  return t >= 1 ? 1 : t <= 0 ? 0 : t * t * (3 - 2 * t);
}

/** 湖面等椭圆水面内返回 true */
export function inPond(ponds: readonly Pond[], x: number, z: number): boolean {
  for (let k = 0; k < ponds.length; k++) {
    const p = ponds[k];
    const dx = (x - p.x) / p.rx;
    const dz = (z - p.z) / p.rz;
    if (dx * dx + dz * dz <= 1) return true;
  }
  return false;
}

export function sampleGround(data: GroundData, x: number, z: number, out: GroundSample): GroundSample {
  // 高架区横跨水面，优先级最高
  for (let k = 0; k < data.elevated.length; k++) {
    const e = data.elevated[k];
    if (x < e.x0 || x > e.x1 || Math.abs(z - e.z) > e.halfWidth) continue;
    const s = zoneProfile(x, e.x0, e.x1, e.rampLength, e.endRampLength);
    const onWalk = Math.abs(z - e.z) > HALF_ROAD;
    out.height = e.height * s + (onWalk ? CURB_HEIGHT * s : 0);
    out.surface = onWalk ? 'walk' : 'road';
    return out;
  }

  // 架在水面的甲板（码头浮桥）可以行走
  for (let k = 0; k < data.decks.length; k++) {
    const deck = data.decks[k];
    if (x >= deck.x0 && x <= deck.x1 && z >= deck.z0 && z <= deck.z1) {
      out.height = DECK_WALK_HEIGHT;
      out.surface = 'walk';
      return out;
    }
  }

  let onLand = false;
  for (const rect of LAND_RECTS) {
    if (x >= rect.x0 && x <= rect.x1 && z >= rect.z0 && z <= rect.z1) {
      onLand = true;
      break;
    }
  }
  if (!onLand || inPond(data.ponds, x, z)) {
    out.height = NaN;
    out.surface = 'water';
    return out;
  }

  for (const ramp of data.ramps) {
    const dx = x - ramp.x;
    const dz = z - ramp.z;
    const lx = dx * rightX(ramp.yaw) + dz * rightZ(ramp.yaw);
    const lz = dx * fwdX(ramp.yaw) + dz * fwdZ(ramp.yaw);
    if (Math.abs(lx) > ramp.width / 2 || lz < -ramp.length / 2 || lz > ramp.length / 2) continue;
    out.height = CURB_HEIGHT + ((lz + ramp.length / 2) / ramp.length) * ramp.height;
    out.surface = 'paving';
    return out;
  }

  // 没有道路的陆地：沙滩与滨湾步道
  if (
    x < gridX(0) - HALF_CORRIDOR ||
    z < gridZ(0) - HALF_CORRIDOR ||
    z > gridZ(ROWS) + HALF_CORRIDOR ||
    x > gridX(BEACH_ROAD_COL) + HALF_CORRIDOR
  ) {
    out.height = SAND_HEIGHT;
    out.surface = 'sand';
    return out;
  }
  // 滨湾步道：大陆一侧从滨湾大道的人行道外缘到水岸线，屏障岛一侧从水岸线到码头大道的人行道外缘
  if ((x > gridX(BAY_WEST_ROAD) + HALF_CORRIDOR && x < BAY_WATER.x0) || (x > BAY_WATER.x1 && x < gridX(ISLAND_WEST_ROAD) - HALF_CORRIDOR)) {
    out.height = CURB_HEIGHT;
    out.surface = 'walk';
    return out;
  }

  const lx = x - ORIGIN_X;
  const lz = z - ORIGIN_Z;
  const i = Math.round(lx / PITCH);
  const j = Math.round(lz / PITCH);
  const dx = lx - i * PITCH;
  const dz = lz - j * PITCH;
  const ax = Math.abs(dx);
  const az = Math.abs(dz);

  if (ax <= HALF_CORRIDOR && az <= HALF_CORRIDOR) {
    // 路口方块
    if (!hasNode(i, j)) return blockGround(data, i - 1, j - 1, out);
    if (ax < HALF_ROAD && az < HALF_ROAD) return setRoad(out);
    if (ax >= HALF_ROAD && az < HALF_ROAD) {
      return hasEdgeH(i + (dx > 0 ? 0 : -1), j) ? setRoad(out) : setWalk(out);
    }
    if (az >= HALF_ROAD && ax < HALF_ROAD) {
      return hasEdgeV(i, j + (dz > 0 ? 0 : -1)) ? setRoad(out) : setWalk(out);
    }
    return setWalk(out);
  }
  if (ax <= HALF_CORRIDOR) {
    // 竖直走廊
    const r = j + (dz > 0 ? 0 : -1);
    if (!hasEdgeV(i, r)) return blockGround(data, i - 1 >= 0 ? i - 1 : i, r, out);
    return ax < HALF_ROAD ? setRoad(out) : setWalk(out);
  }
  if (az <= HALF_CORRIDOR) {
    // 水平走廊
    const c = i + (dx > 0 ? 0 : -1);
    if (!hasEdgeH(c, j)) return blockGround(data, c, j - 1 >= 0 ? j - 1 : j, out);
    return az < HALF_ROAD ? setRoad(out) : setWalk(out);
  }
  return blockGround(data, i + (dx > 0 ? 0 : -1), j + (dz > 0 ? 0 : -1), out);
}

function setRoad(out: GroundSample): GroundSample {
  out.height = 0;
  out.surface = 'road';
  return out;
}

function setWalk(out: GroundSample): GroundSample {
  out.height = CURB_HEIGHT;
  out.surface = 'walk';
  return out;
}

function blockGround(data: GroundData, c: number, r: number, out: GroundSample): GroundSample {
  if (c < 0 || r < 0 || c >= COLS || r >= ROWS) {
    out.height = SAND_HEIGHT;
    out.surface = 'sand';
    return out;
  }
  out.height = CURB_HEIGHT;
  out.surface = data.blocks[c * ROWS + r].ground;
  return out;
}

/** 可站立的地面高度；水面返回 NaN */
export function groundHeight(data: GroundData, x: number, z: number): number {
  return sampleGround(data, x, z, scratch).height;
}

export function surfaceAt(data: GroundData, x: number, z: number): Surface {
  return sampleGround(data, x, z, scratch).surface;
}

export function isWater(data: GroundData, x: number, z: number): boolean {
  return sampleGround(data, x, z, scratch).surface === 'water';
}
