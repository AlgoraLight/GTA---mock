import { Rng } from '@/core/Rng';
import { type Area, type AreaOutput } from './buildings';
import { buildBlock } from './blocks';
import { Build } from './Build';
import { COLS, HALF_CORRIDOR, PARK, PITCH, PORT_YARD, ROWS, gridX, gridZ } from './constants';
import { BAY_WATER, blockKindOf, MAP_BOUNDS, specialOfBlock, superblockOf } from './layout';
import {
  buildBeach,
  buildBridges,
  buildLighthouse,
  buildMarinas,
  buildPark,
  buildPier,
  buildPortYard,
  buildQuay,
  buildWaterfrontRails,
  rampShape,
} from './landmarks';
import { PedGraph } from './PedGraph';
import { RoadNetwork } from './RoadNetwork';
import { furnishStreets } from './streets';
import type { Block, BlockGround, BlockKind, CityData, Ramp } from './types';

/**
 * 城市生成器：由 seed 确定性地生成整座城市的数据。
 * 主随机源只用来派生、自己从不取数，分支的 key 取自稳定的标识（街区坐标、设施编号），
 * 因此每块内容只由 (seed, key) 决定：增删一种街区类型不会打乱其它街区的随机序列。
 */

/** 默认世界种子 */
export const DEFAULT_SEED = 20260417;

function groundOf(kind: BlockKind): BlockGround {
  if (kind === 'maple' || kind === 'park' || kind === 'palms') return 'grass';
  if (kind === 'downtown' || kind === 'strip' || kind === 'midtown') return 'paving';
  return 'lot';
}

function areaOfRect(c0: number, r0: number, c1: number, r1: number, kind: BlockKind, special: Area['special']): Area {
  const x0 = gridX(c0) + HALF_CORRIDOR;
  const z0 = gridZ(r0) + HALF_CORRIDOR;
  const x1 = gridX(c1 + 1) - HALF_CORRIDOR;
  const z1 = gridZ(r1 + 1) - HALF_CORRIDOR;
  return { c0, r0, c1, r1, x0, z0, x1, z1, w: x1 - x0, h: z1 - z0, cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, kind, special };
}

/** 街区 (c, r) 的中心点 */
export function blockCenter(c: number, r: number): [number, number] {
  return [gridX(c) + PITCH / 2, gridZ(r) + PITCH / 2];
}

/**
 * 是否是可以建设的街区：大陆的 0–9 列，以及屏障岛上海滨大道以西的 12–13 列。
 * 珊瑚湾里的 10–11 列是水面，14–15 列是沙滩，它们只参与区域命名，不建造任何东西。
 */
export function isBuildableBlock(c: number): boolean {
  return c <= 9 || c === 12 || c === 13;
}

export function generateCity(seed: number = DEFAULT_SEED): CityData {
  const rng = new Rng(seed);
  const b = new Build();
  const roadNetwork = new RoadNetwork();
  const pedGraph = new PedGraph(roadNetwork);
  const out: AreaOutput = { parking: [], spawns: [], places: [] };

  // 街区表
  const blocks: Block[] = [];
  for (let c = 0; c < COLS; c++) {
    for (let r = 0; r < ROWS; r++) {
      const kind = blockKindOf(c, r);
      blocks.push({
        i: c,
        j: r,
        x0: gridX(c) + HALF_CORRIDOR,
        z0: gridZ(r) + HALF_CORRIDOR,
        x1: gridX(c + 1) - HALF_CORRIDOR,
        z1: gridZ(r + 1) - HALF_CORRIDOR,
        kind,
        ground: groundOf(kind),
        special: specialOfBlock(c, r),
        area: superblockOf(c, r),
      });
    }
  }

  // 超级街区：公园与港区堆场各按一个整体建造
  const parkArea = areaOfRect(PARK.c0, PARK.r0, PARK.c1, PARK.r1, 'park', null);
  const portArea = areaOfRect(PORT_YARD.c0, PORT_YARD.r0, PORT_YARD.c1, PORT_YARD.r1, 'docks', null);
  const { lake, ramp: parkRamp } = buildPark(b, rng.fork(1), parkArea, pedGraph);
  const portRamp = buildPortYard(b, rng.fork(2), portArea);

  // 普通街区（屏障岛第 13 列的街区正面朝海滨大道）
  for (const block of blocks) {
    if (block.area || !isBuildableBlock(block.i)) continue;
    buildBlock(b, areaOfRect(block.i, block.j, block.i, block.j, block.kind, block.special), rng.fork(1000 + block.i * ROWS + block.j), out, block.i === 13);
  }

  // 街道设施与信号灯
  const signals = furnishStreets(b, roadNetwork, rng.fork(7));

  // 地标
  const bridges = buildBridges(b);
  const { zones: pierZones, ferris } = buildPier(b, rng.fork(8), pedGraph);

  // 特技坡道
  const beachRamp: Ramp = {
    id: 3,
    x: gridX(14) + HALF_CORRIDOR + 62,
    z: gridZ(10) + 22,
    yaw: 0,
    length: 16,
    width: 8,
    height: 4.5,
  };
  const [plazaX, plazaZ] = blockCenter(4, 1);
  const plazaRamp: Ramp = { id: 4, x: plazaX, z: plazaZ + 16, yaw: 0, length: 14, width: 6, height: 3 };
  const shoreRamp: Ramp = { id: 5, x: gridX(6), z: gridZ(0) - HALF_CORRIDOR - 11, yaw: Math.PI / 2, length: 18, width: 8, height: 4.5 };
  const ramps: Ramp[] = [parkRamp, portRamp, beachRamp, plazaRamp, shoreRamp];
  for (const ramp of ramps) rampShape(b, ramp);

  buildBeach(
    b,
    rng.fork(9),
    pedGraph,
    pierZones[0].z,
    { x0: beachRamp.x - 8, x1: beachRamp.x + 8, z0: beachRamp.z - 78, z1: beachRamp.z + 24 },
  );
  const decks = buildMarinas(b, rng.fork(10));
  buildQuay(b, rng.fork(11));
  const lighthouse = buildLighthouse(b);
  buildWaterfrontRails(b);

  // 帮派地盘：科斯塔区的三片
  const [gz1x, gz1z] = blockCenter(1, 8);
  const [gz2x, gz2z] = blockCenter(0, 10);
  const [gz3x, gz3z] = blockCenter(3, 10);
  const gangZones = [
    { x: gz1x, z: gz1z + 8, radius: 60 },
    { x: gz2x, z: gz2z, radius: 55 },
    { x: gz3x, z: gz3z, radius: 55 },
  ];
  const gangRng = rng.fork(20);
  for (let k = 0; k < 4; k++) {
    out.spawns.push({ x: gz2x + gangRng.range(-10, 10), z: gz2z + gangRng.range(-10, 10), yaw: gangRng.range(0, Math.PI * 2), role: 'gang', group: 'vipers' });
  }
  // 游艇码头与栈桥上常年有行人
  const [mx] = blockCenter(9, 5);
  out.spawns.push({ x: mx + 18, z: gridZ(5) + 40, yaw: Math.PI / 2, role: 'ped', group: 'marina' });

  b.collision.build(MAP_BOUNDS.minX, MAP_BOUNDS.minZ, MAP_BOUNDS.maxX, MAP_BOUNDS.maxZ);

  return {
    seed,
    roadNetwork,
    pedGraph,
    collision: b.collision,
    blocks,
    buildings: b.buildings,
    shapes: b.shapes,
    props: b.props,
    signs: b.signs,
    signals,
    places: out.places,
    parkingSpots: out.parking,
    npcSpawns: out.spawns,
    packages: packages(parkArea, portArea, pierZones[0], lighthouse),
    pickups: pickups(),
    gangZones,
    elevated: [...bridges, ...pierZones],
    ramps,
    ponds: [lake],
    decks,
    ferris,
    lighthouse,
  };
}

/** 隐藏包裹：分散在需要探索才能到达的角落 */
function packages(
  parkArea: Area,
  portArea: Area,
  pier: { x1: number; z: number },
  lighthouse: { x: number; z: number },
): { x: number; z: number }[] {
  const [towerX, towerZ] = blockCenter(5, 2);
  const [casinoX, casinoZ] = blockCenter(8, 1);
  const [costaX, costaZ] = blockCenter(2, 9);
  const [gardenX, gardenZ] = blockCenter(1, 1);
  const [hospitalX, hospitalZ] = blockCenter(7, 4);
  const [quayX] = blockCenter(9, 11);
  const [plazaX, plazaZ] = blockCenter(4, 1);
  return [
    { x: pier.x1 - 30, z: pier.z + 11 },
    { x: towerX + 27, z: towerZ + 27 },
    { x: quayX, z: gridZ(ROWS) + 30 },
    { x: lighthouse.x + 7, z: lighthouse.z + 5 },
    { x: parkArea.x0 + 150, z: parkArea.z1 - 30 },
    { x: gridX(14) + HALF_CORRIDOR + 125, z: gridZ(3) + 20 },
    { x: BAY_WATER.x0 + 20, z: gridZ(4) + 118 },
    { x: gridX(10) + 14, z: gridZ(2) - 14 },
    { x: casinoX, z: casinoZ - 25 },
    { x: costaX + 5, z: costaZ - 5 },
    { x: gardenX, z: gardenZ },
    { x: hospitalX - 22.5, z: hospitalZ + 10 },
    { x: gridX(14) + HALF_CORRIDOR + 40, z: gridZ(0) - 30 },
    { x: portArea.x1 - 4, z: portArea.z1 - 4 },
    { x: plazaX + 21, z: plazaZ + 9.5 },
  ];
}

/** 定时刷新的武器、生命与护甲拾取点：都放在人行道上，保证可达 */
function pickups(): { kind: string; x: number; z: number }[] {
  const sidewalk = (c: number, r: number, side: 'north' | 'south' | 'west' | 'east', t: number) => {
    if (side === 'north') return { x: gridX(c) + PITCH / 2 + t, z: gridZ(r) + 8.75 };
    if (side === 'south') return { x: gridX(c) + PITCH / 2 + t, z: gridZ(r + 1) - 8.75 };
    if (side === 'west') return { x: gridX(c) + 8.75, z: gridZ(r) + PITCH / 2 + t };
    return { x: gridX(c + 1) - 8.75, z: gridZ(r) + PITCH / 2 + t };
  };
  return [
    { kind: 'pistol', ...sidewalk(6, 4, 'north', -18) },
    { kind: 'pistol', ...sidewalk(3, 7, 'west', 12) },
    { kind: 'smg', ...sidewalk(6, 9, 'west', -14) },
    { kind: 'smg', ...sidewalk(13, 6, 'north', 16) },
    { kind: 'shotgun', ...sidewalk(2, 9, 'south', 8) },
    { kind: 'shotgun', ...sidewalk(5, 11, 'east', -10) },
    { kind: 'rifle', ...sidewalk(8, 9, 'north', 20) },
    { kind: 'health', ...sidewalk(7, 4, 'west', 16) },
    { kind: 'health', ...sidewalk(13, 2, 'west', -6) },
    { kind: 'armor', ...sidewalk(9, 0, 'south', 14) },
    { kind: 'armor', ...sidewalk(12, 10, 'east', -12) },
  ];
}
