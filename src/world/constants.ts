/**
 * 城市网格与尺寸常量（单位：米）。
 * 路口位于网格线交点 gridX(i)、gridZ(j)；街区 (i, j) 的可建设区域是四条道路走廊围出的正方形。
 */
export const COLS = 16;
export const ROWS = 12;
export const BLOCK = 60;
export const ROAD = 14;
export const WALK = 3.5;
export const CORRIDOR = ROAD + WALK * 2;
export const PITCH = BLOCK + CORRIDOR;
export const CITY_W = COLS * PITCH;
export const CITY_H = ROWS * PITCH;
export const ORIGIN_X = -CITY_W / 2;
export const ORIGIN_Z = -CITY_H / 2;

export const HALF_ROAD = ROAD / 2;
export const HALF_CORRIDOR = CORRIDOR / 2;
/** 人行道中线到道路中心线的距离 */
export const WALK_CENTER = HALF_ROAD + WALK / 2;

/** 地面高度：车行道 0，人行道与街区路缘高，沙滩略低 */
export const CURB_HEIGHT = 0.15;
export const SAND_HEIGHT = 0.1;
export const WATER_LEVEL = -0.9;

/** 车道中心线到道路中心线的距离：内车道与外（靠右）车道 */
export const LANE_INNER = 1.75;
export const LANE_OUTER = 5.25;

/** 珊瑚湾：大陆东岸的滨湾大道在网格线 10，屏障岛西岸的码头大道在网格线 12，中间的网格线 11 只在桥所在行有路口 */
export const BAY_WEST_ROAD = 10;
export const BAY_COL = 11;
export const ISLAND_WEST_ROAD = 12;
/** 屏障岛东侧海滨大道所在网格线，以东是沙滩 */
export const BEACH_ROAD_COL = 14;
/** 跨湾大桥所在的行（路口的 j 值） */
export const BRIDGE_ROWS: readonly number[] = [2, 6, 9];
export const DECK_HEIGHT = 4;
export const BRIDGE_RAMP_LEN = 50;
export const PROMENADE_WIDTH = 8;
export const BEACH_WIDTH = 150;
/** 岛四周超出外侧道路走廊的陆地边缘宽度 */
export const LAND_MARGIN = 34;

/** 湾景公园与港区堆场是超级街区：内部路口被移除 */
export const PARK = { c0: 2, r0: 5, c1: 4, r1: 6 } as const;
export const PORT_YARD = { c0: 7, r0: 9, c1: 9, r1: 11 } as const;

export function gridX(i: number): number {
  return ORIGIN_X + i * PITCH;
}

export function gridZ(j: number): number {
  return ORIGIN_Z + j * PITCH;
}
