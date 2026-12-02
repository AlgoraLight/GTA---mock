import { TAU } from '@/core/math';
import { Rng } from '@/core/Rng';
import { SIGN_RANDOM_POOL, SIGN_VERTICAL_POOL } from '@/data/signs';
import { Build } from './Build';
import { COLLISION_TAG } from './Collision';
import { CURB_HEIGHT } from './constants';
import { PALETTE, COLORS, shade } from './palettes';
import { FACADE, MAT, type BlockKind, type NpcSpawn, type ParkingSpot, type Place, type SpecialId } from './types';

/** 通用建筑构件：与具体街区类型无关，街区建造函数把它们按各自的规则组合起来。 */

export interface Area {
  c0: number;
  r0: number;
  c1: number;
  r1: number;
  /** 可建设区域的世界坐标范围 */
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  w: number;
  h: number;
  cx: number;
  cz: number;
  kind: BlockKind;
  special: SpecialId | null;
}

/** 街区建造过程中顺带产出的运行时数据 */
export interface AreaOutput {
  parking: ParkingSpot[];
  spawns: NpcSpawn[];
  places: Place[];
}

/** 长椅：坐面的局部 X 轴沿椅身，靠背在局部 +Z 一侧 */
export function bench(b: Build, x: number, z: number, yaw: number): void {
  // 局部 X 轴与局部 Z 轴在世界 XZ 平面上的方向
  const xx = Math.cos(yaw);
  const xz = -Math.sin(yaw);
  const zx = Math.sin(yaw);
  const zz = Math.cos(yaw);
  b.boxC(x, CURB_HEIGHT + 0.42, z, 1.8, 0.08, 0.5, COLORS.bench, MAT.matte, yaw);
  b.boxC(x + zx * 0.21, CURB_HEIGHT + 0.5, z + zz * 0.21, 1.8, 0.45, 0.08, COLORS.bench, MAT.matte, yaw);
  for (const t of [-0.7, 0.7]) {
    b.boxC(x + xx * t, CURB_HEIGHT, z + xz * t, 0.1, 0.42, 0.42, COLORS.metalDark, MAT.matte, yaw);
  }
}

/** 建筑立面的朝向（法线方向） */
export type Facing = 'north' | 'south' | 'west' | 'east';

export interface Side {
  facing: Facing;
  yaw: number;
  nx: number;
  nz: number;
}

export const SIDE_DEF: Record<Facing, Side> = {
  north: { facing: 'north', yaw: 0, nx: 0, nz: -1 },
  south: { facing: 'south', yaw: Math.PI, nx: 0, nz: 1 },
  west: { facing: 'west', yaw: Math.PI / 2, nx: -1, nz: 0 },
  east: { facing: 'east', yaw: -Math.PI / 2, nx: 1, nz: 0 },
};

const FACING_LIST: readonly Facing[] = ['north', 'south', 'west', 'east'];

/** 某一面墙的几何信息 */
export interface Wall {
  side: Side;
  /** 墙面所在坐标（north/south 为 z，west/east 为 x） */
  at: number;
  /** 沿墙方向的范围 */
  lo: number;
  hi: number;
  length: number;
}

export function wallOf(facing: Facing, x0: number, z0: number, x1: number, z1: number): Wall {
  const side = SIDE_DEF[facing];
  const horizontal = side.nx === 0;
  return {
    side,
    at: facing === 'north' ? z0 : facing === 'south' ? z1 : facing === 'west' ? x0 : x1,
    lo: horizontal ? x0 : z0,
    hi: horizontal ? x1 : z1,
    length: horizontal ? x1 - x0 : z1 - z0,
  };
}

/** 墙上一点：along 为沿墙坐标（与墙的 lo..hi 同一坐标轴），offset 为向外的距离 */
export function onWall(wall: Wall, along: number, offset: number, out: { x: number; z: number }): void {
  if (wall.side.nx === 0) {
    out.x = along;
    out.z = wall.at + wall.side.nz * offset;
  } else {
    out.x = wall.at + wall.side.nx * offset;
    out.z = along;
  }
}

/** 喷泉：外池、中柱与上盆 */
export function fountain(b: Build, x: number, z: number, scale = 1): void {
  b.cylinder(x, CURB_HEIGHT, z, 14 * scale, 0.7, COLORS.concrete);
  b.disc(x, z, 13 * scale, 13 * scale, CURB_HEIGHT + 0.6, MAT.water, COLORS.pool);
  b.cylinder(x, CURB_HEIGHT + 0.6, z, 2.6 * scale, 2.4 * scale, COLORS.concreteDark);
  b.cylinder(x, CURB_HEIGHT + 0.6 + 2.4 * scale, z, 6.4 * scale, 0.5, COLORS.concrete);
  b.disc(x, z, 5.8 * scale, 5.8 * scale, CURB_HEIGHT + 1.15 + 2.4 * scale, MAT.water, COLORS.pool);
  b.solid(x - 7 * scale, z - 7 * scale, x + 7 * scale, z + 7 * scale, 0, CURB_HEIGHT + 0.7);
}

/** 屋顶水塔 */
export function waterTower(b: Build, x: number, z: number, y: number): void {
  for (const [ox, oz] of [[-1.1, -1.1], [1.1, -1.1], [-1.1, 1.1], [1.1, 1.1]]) {
    b.boxC(x + ox, y, z + oz, 0.22, 3.4, 0.22, COLORS.metalDark);
  }
  b.cylinder(x, y + 3.4, z, 3.4, 3.2, COLORS.woodDark);
  b.cone(x, y + 6.6, z, 3.8, 1.2, COLORS.metalDark);
}

/** 屋顶空调机组 */
export function acUnits(b: Build, rng: Rng, cx: number, cz: number, top: number, w: number, d: number): void {
  const n = rng.int(1, 4);
  for (let k = 0; k < n; k++) {
    b.boxC(
      cx + rng.range(-w / 3, w / 3),
      top,
      cz + rng.range(-d / 3, d / 3),
      rng.range(2, 4.5),
      rng.range(1.2, 2.6),
      rng.range(2, 3.5),
      rng.chance(0.5) ? COLORS.metal : COLORS.metalDark,
    );
  }
}

/** 女儿墙：屋顶四周的一圈矮边 */
export function parapet(b: Build, x0: number, z0: number, x1: number, z1: number, top: number, color: number): void {
  const t = 0.35;
  const h = 0.7;
  b.box(x0 - 0.05, z0 - 0.05, x1 + 0.05, z0 + t, top, top + h, color);
  b.box(x0 - 0.05, z1 - t, x1 + 0.05, z1 + 0.05, top, top + h, color);
  b.box(x0 - 0.05, z0, x0 + t, z1, top, top + h, color);
  b.box(x1 - t, z0, x1 + 0.05, z1, top, top + h, color);
}

export interface FrontageOptions {
  awning: boolean;
  sign: 'band' | 'blade' | 'roof' | 'none';
  /** 屋顶高度（roof 字牌用） */
  top: number;
}

const scratch = { x: 0, z: 0 };

/**
 * 装饰一段临街立面：雨棚、横排招牌、竖排挑出式招牌或屋顶大牌。
 * SignDef.y 是字牌中心的高度。
 */
export function frontage(b: Build, rng: Rng, x0: number, z0: number, x1: number, z1: number, facing: Facing, opts: FrontageOptions): void {
  const wall = wallOf(facing, x0, z0, x1, z1);
  const length = wall.length;
  if (length < 6) return;
  const { yaw } = wall.side;

  if (opts.awning) {
    const count = Math.max(1, Math.floor((length - 3) / 6.5));
    const segW = Math.min(5.2, (length - 3) / count - 0.8);
    const awningColor = rng.pick(PALETTE.awning);
    const start = wall.lo + (length - count * (segW + 0.8)) / 2 + segW / 2 + 0.4;
    for (let k = 0; k < count; k++) {
      onWall(wall, start + k * (segW + 0.8), 0.8, scratch);
      b.boxC(scratch.x, CURB_HEIGHT + 3.05, scratch.z, segW, 0.12, 1.6, awningColor, MAT.matte, yaw, -0.28);
    }
  }

  if (opts.sign === 'none') return;
  const neon = rng.pick(PALETTE.neon);

  if (opts.sign === 'band') {
    const w = Math.min(length - 3, rng.range(7, 14));
    onWall(wall, wall.lo + length / 2, 0.14, scratch);
    b.sign(scratch.x, CURB_HEIGHT + 4.35, scratch.z, yaw, w, 1.5, rng.pick(SIGN_RANDOM_POOL), neon);
  } else if (opts.sign === 'blade') {
    const along = rng.chance(0.5) ? wall.lo + 2.2 : wall.hi - 2.2;
    const h = Math.min(7, Math.max(4, opts.top - CURB_HEIGHT - 6));
    onWall(wall, along, 1.5, scratch);
    b.sign(scratch.x, CURB_HEIGHT + 3.8 + h / 2, scratch.z, yaw + Math.PI / 2, 1.5, h, rng.pick(SIGN_VERTICAL_POOL), neon, true);
    onWall(wall, along, 0.8, scratch);
    b.boxC(scratch.x, CURB_HEIGHT + 3.8, scratch.z, 0.12, 0.12, 1.6, COLORS.metalDark, MAT.matte, yaw);
    b.boxC(scratch.x, CURB_HEIGHT + 3.8 + h, scratch.z, 0.12, 0.12, 1.6, COLORS.metalDark, MAT.matte, yaw);
  } else {
    const w = Math.min(length - 3, rng.range(12, 22));
    const h = 3.2;
    onWall(wall, wall.lo + length / 2, -0.8, scratch);
    b.sign(scratch.x, opts.top + 1.4 + h / 2, scratch.z, yaw, w, h, rng.pick(SIGN_RANDOM_POOL), neon);
    for (const t of [-w / 2 + 1, 0, w / 2 - 1]) {
      onWall(wall, wall.lo + length / 2 + t, -0.8, scratch);
      b.boxC(scratch.x, opts.top, scratch.z, 0.25, 1.4 + h, 0.25, COLORS.metalDark);
    }
  }
}

export type SignStyle = FrontageOptions['sign'];

/** 随机挑一种招牌风格；noneWeight 越大越可能没有招牌 */
export function randomSignStyle(rng: Rng, noneWeight = 0): SignStyle {
  return rng.weighted<SignStyle>([
    ['band', 4],
    ['blade', 2],
    ['roof', 2],
    ['none', noneWeight],
  ]);
}

export interface MidriseOptions {
  awnings?: boolean;
  sign?: SignStyle;
  name?: number;
  neon?: number;
}

/** 中低层建筑：底层商铺 + 上层住宅/办公，带女儿墙与屋顶设备。返回屋顶高度。 */
export function midrise(
  b: Build,
  rng: Rng,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  floors: number,
  color: number,
  facade: number,
  facings: readonly Facing[],
  opts: MidriseOptions = {},
): number {
  const groundFloor = 4.4;
  const top = CURB_HEIGHT + groundFloor + floors * 3.1;
  b.facade(x0, z0, x1, z1, CURB_HEIGHT, top, color, facade, true);
  parapet(b, x0, z0, x1, z1, top, shade(color, 0.72));

  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  if (floors <= 6 && rng.chance(0.35)) {
    waterTower(b, cx + rng.range(-4, 4), cz + rng.range(-4, 4), top + 0.7);
  } else {
    acUnits(b, rng, cx, cz, top + 0.7, x1 - x0, z1 - z0);
  }

  for (const facing of facings) {
    const sign: SignStyle = opts.sign !== undefined && facings[0] === facing ? opts.sign : randomSignStyle(rng, 2);
    frontage(b, rng, x0, z0, x1, z1, facing, { awning: opts.awnings ?? rng.chance(0.6), sign, top: top + 0.7 });
  }
  return top + 0.7;
}

/** 屋顶设备与天线 */
export function towerRoof(b: Build, rng: Rng, cx: number, cz: number, top: number, w: number, d: number): number {
  acUnits(b, rng, cx, cz, top, w * 0.7, d * 0.7);
  if (rng.chance(0.6)) {
    const ah = rng.range(8, 24);
    b.boxC(cx + rng.range(-3, 3), top, cz + rng.range(-3, 3), 0.5, ah, 0.5, COLORS.metal);
    // 航空障碍灯
    b.boxC(cx, top + ah, cz, 0.9, 0.9, 0.9, 0xff2020, MAT.glow);
    return top + ah + 0.9;
  }
  return top;
}

/** 市中心高塔：裙楼 + 若干退台。返回最高点。 */
export function tower(b: Build, rng: Rng, cx: number, cz: number, maxW: number, maxD: number, minH: number, maxH: number): number {
  const w = Math.min(maxW, rng.range(20, 30));
  const d = Math.min(maxD, rng.range(20, 30));
  const glass = rng.chance(0.55);
  const color = rng.pick(glass ? PALETTE.glass : PALETTE.concrete);
  const facade = glass ? FACADE.glass : FACADE.office;
  const h = Math.round(rng.range(minH, maxH));
  const podiumH = rng.range(6, 10);
  b.facadeC(cx, cz, Math.min(maxW, w + 8), Math.min(maxD, d + 8), CURB_HEIGHT, podiumH, rng.pick(PALETTE.podium), FACADE.shop, true);

  let top = h;
  const style = rng.int(0, 4);
  if (style === 0) {
    const h1 = h * rng.range(0.35, 0.5);
    const h2 = h * rng.range(0.7, 0.82);
    b.facadeC(cx, cz, w, d, podiumH, h1, color, facade);
    b.facadeC(cx, cz, w * 0.8, d * 0.8, h1, h2, color, facade);
    b.facadeC(cx, cz, w * 0.58, d * 0.58, h2, h, color, facade);
  } else if (style === 1) {
    const h1 = h * 0.72;
    b.facadeC(cx, cz, w, d, podiumH, h1, color, facade);
    b.facadeC(cx, cz + d * 0.22, w, d * 0.5, h1, h, color, facade);
  } else if (style === 2) {
    b.facadeC(cx, cz, w, d, podiumH, h, color, facade);
    b.boxC(cx, h, cz, w * 0.35, 4, d * 0.35, shade(color, 0.8));
    top = h + 4;
  } else {
    const h1 = h * 0.55;
    b.facadeC(cx - w * 0.12, cz, w * 0.72, d, podiumH, h1, color, facade);
    b.facadeC(cx + w * 0.2, cz, w * 0.42, d * 0.8, podiumH, h * 0.8, color, facade);
    b.facadeC(cx - w * 0.12, cz, w * 0.5, d * 0.7, h1, h, shade(color, 0.94), facade);
  }
  return towerRoof(b, rng, cx, cz, top, w, d);
}

/** 独栋住宅：坡屋顶、门廊。front 是门面朝向，w 是沿正立面的宽度。 */
export function house(b: Build, rng: Rng, cx: number, cz: number, front: Facing, w: number): void {
  const wallColor = rng.pick(PALETTE.houseWall);
  const across = front === 'north' || front === 'south';
  const d = rng.range(7.5, 9);
  const bw = across ? w : d;
  const bd = across ? d : w;
  const h = rng.chance(0.4) ? 5.5 : 3.3;
  const x0 = cx - bw / 2;
  const z0 = cz - bd / 2;
  const x1 = cx + bw / 2;
  const z1 = cz + bd / 2;
  b.facade(x0, z0, x1, z1, CURB_HEIGHT, CURB_HEIGHT + h, wallColor, FACADE.house, true);

  // 人字屋顶：屋脊沿较长的边
  const ridgeAlongX = bw >= bd;
  b.prism(
    cx,
    CURB_HEIGHT + h,
    cz,
    ridgeAlongX ? bd + 1.2 : bw + 1.2,
    rng.range(2, 3),
    ridgeAlongX ? bw + 1.2 : bd + 1.2,
    rng.pick(PALETTE.roof),
    ridgeAlongX ? Math.PI / 2 : 0,
  );

  const wall = wallOf(front, x0, z0, x1, z1);
  const { yaw } = wall.side;
  const door = (wall.lo + wall.hi) / 2 - 0.8;
  onWall(wall, door, 0.08, scratch);
  b.boxC(scratch.x, CURB_HEIGHT, scratch.z, 1.1, 2.2, 0.16, COLORS.woodDark, MAT.matte, yaw);
  // 门廊：地台、两根柱子、小平顶
  const porchAt = door + 2.6;
  onWall(wall, porchAt, 0.95, scratch);
  b.boxC(scratch.x, CURB_HEIGHT, scratch.z, 3.2, 0.25, 1.9, COLORS.concrete, MAT.matte, yaw);
  for (const t of [-1.4, 1.4]) {
    onWall(wall, porchAt + t, 1.7, scratch);
    b.boxC(scratch.x, CURB_HEIGHT + 0.25, scratch.z, 0.18, 2.5, 0.18, COLORS.white);
  }
  onWall(wall, porchAt, 0.95, scratch);
  b.boxC(scratch.x, CURB_HEIGHT + 2.75, scratch.z, 3.4, 0.2, 2.1, shade(rng.pick(PALETTE.roof), 1.1), MAT.matte, yaw);
}

/** 装饰艺术风格酒店：阶梯式收分 + 正面挑出的竖排霓虹招牌。返回最高点。 */
export function decoHotel(
  b: Build,
  rng: Rng,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  front: Facing,
  name: number,
): number {
  const color = rng.pick(PALETTE.deco);
  const floors = rng.int(5, 12);
  const h = CURB_HEIGHT + 4 + floors * 3;
  const baseH = h * 0.55;
  b.facade(x0, z0, x1, z1, CURB_HEIGHT, baseH, color, FACADE.deco, true);

  const horizontal = front === 'north' || front === 'south';
  const w = x1 - x0;
  const d = z1 - z0;
  const frontageLen = horizontal ? w : d;
  const depth = horizontal ? d : w;
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;

  // 中央塔体、两级阶梯冠顶：沿进深居中、沿正立面逐级收窄
  const tiers: [number, number, number][] = [
    [0.6, baseH, h],
    [0.38, h, h + 3],
    [0.2, h + 3, h + 5.5],
  ];
  for (const [ratio, y0, y1] of tiers) {
    const fw = frontageLen * ratio;
    if (horizontal) b.facadeC(cx, cz, fw, depth * 0.8, y0, y1, color, FACADE.deco);
    else b.facadeC(cx, cz, depth * 0.8, fw, y0, y1, color, FACADE.deco);
  }
  // 通高饰条：强调装饰艺术的竖向线条
  const wall = wallOf(front, x0, z0, x1, z1);
  const strip = shade(color, 0.86);
  onWall(wall, wall.lo + frontageLen / 2, 0.1, scratch);
  b.boxC(scratch.x, CURB_HEIGHT, scratch.z, 1.2, h - CURB_HEIGHT, 0.5, strip, MAT.matte, wall.side.yaw);

  const neon = rng.pick(PALETTE.neon);
  const along = wall.lo + 2.6;
  const signH = Math.min(13, Math.max(7, h * 0.45));
  onWall(wall, along, 1.5, scratch);
  b.sign(scratch.x, CURB_HEIGHT + 4.5 + signH / 2, scratch.z, wall.side.yaw + Math.PI / 2, 1.7, signH, name, neon, true);
  for (const y of [CURB_HEIGHT + 4.5, CURB_HEIGHT + 4.5 + signH]) {
    onWall(wall, along, 0.8, scratch);
    b.boxC(scratch.x, y - 0.06, scratch.z, 0.12, 0.12, 1.6, COLORS.metalDark, MAT.matte, wall.side.yaw);
  }
  // 入口雨棚与横排店名
  onWall(wall, wall.lo + frontageLen / 2, 0.9, scratch);
  b.boxC(scratch.x, CURB_HEIGHT + 3.3, scratch.z, 7, 0.2, 1.8, shade(color, 0.8), MAT.matte, wall.side.yaw);
  frontage(b, rng, x0, z0, x1, z1, front, { awning: false, sign: 'band', top: baseH });

  const roofY = h + 5.5;
  acUnits(b, rng, cx, cz, baseH, w * 0.3, d * 0.3);
  return roofY;
}

/** 仓库：大跨度低层 + 卸货平台与卷帘门 */
export function warehouse(b: Build, rng: Rng, x0: number, z0: number, x1: number, z1: number, dockSide: Facing): number {
  const h = rng.range(9, 12);
  const color = rng.pick(PALETTE.dock);
  b.facade(x0, z0, x1, z1, CURB_HEIGHT, h, color, FACADE.warehouse, true);
  // 低坡度的两坡屋面
  const w = x1 - x0;
  const d = z1 - z0;
  b.prism((x0 + x1) / 2, h, (z0 + z1) / 2, d, 1.6, w, shade(color, 0.6), Math.PI / 2);

  const wall = wallOf(dockSide, x0, z0, x1, z1);
  const { yaw } = wall.side;
  // 卸货平台沿整面墙
  onWall(wall, (wall.lo + wall.hi) / 2, 1.6, scratch);
  b.boxC(scratch.x, CURB_HEIGHT, scratch.z, wall.length, 1.1, 3.2, COLORS.concreteDark, MAT.matte, yaw);
  const doors = Math.max(1, Math.floor(wall.length / 10));
  for (let k = 0; k < doors; k++) {
    const along = wall.lo + (wall.length / doors) * (k + 0.5);
    onWall(wall, along, 0.12, scratch);
    b.boxC(scratch.x, CURB_HEIGHT + 1.1, scratch.z, 4.2, 4.2, 0.2, shade(color, 0.45), MAT.matte, yaw);
  }
  return h + 1.6;
}

/** 停车场：沥青地面、车位线与停放位。rows 为 1 时只有北侧一排（适合进深不够的地块）。 */
export function parkingLot(b: Build, rng: Rng, x0: number, z0: number, x1: number, z1: number, out: AreaOutput, density = 0.55, rows: 1 | 2 = 2): void {
  b.quad(x0, z0, x1, z1, CURB_HEIGHT + 0.012, MAT.texAsphalt);
  const stall = 3;
  const n = Math.floor((x1 - x0 - 2) / stall);
  if (n < 1) return;
  const depth = rows === 2 ? Math.min(10, (z1 - z0 - 2) / 2) : Math.min(10, z1 - z0 - 2);
  const startX = (x0 + x1) / 2 - (n * stall) / 2;
  for (let k = 0; k <= n; k++) {
    const x = startX + k * stall;
    b.box(x - 0.06, z0 + 1, x + 0.06, z0 + 1 + depth, CURB_HEIGHT + 0.02, CURB_HEIGHT + 0.035, 0xe8e8e0);
    if (rows === 2) b.box(x - 0.06, z1 - 1 - depth, x + 0.06, z1 - 1, CURB_HEIGHT + 0.02, CURB_HEIGHT + 0.035, 0xe8e8e0);
  }
  for (let k = 0; k < n; k++) {
    const x = startX + stall * (k + 0.5);
    if (rng.chance(density)) out.parking.push({ x, z: z0 + 1 + depth / 2, yaw: 0, vehicle: null });
    if (rows === 2 && rng.chance(density)) out.parking.push({ x, z: z1 - 1 - depth / 2, yaw: Math.PI, vehicle: null });
  }
}

/** 单个集装箱；withSolid 为 true 时登记碰撞盒 */
export function container(b: Build, rng: Rng, x: number, z: number, alongX: boolean, y = CURB_HEIGHT, withSolid = true): void {
  const long = rng.chance(0.7);
  const len = long ? 12.2 : 6.1;
  const color = rng.pick(PALETTE.container);
  const hx = alongX ? len / 2 : 1.22;
  const hz = alongX ? 1.22 : len / 2;
  b.box(x - hx, z - hz, x + hx, z + hz, y, y + 2.6, color);
  if (withSolid) b.solid(x - hx, z - hz, x + hx, z + hz, 0, y + 2.6, COLLISION_TAG.wall);
}

/** 一摞集装箱 */
export function containerStack(b: Build, rng: Rng, x: number, z: number, alongX: boolean): void {
  const n = rng.weighted<number>([
    [1, 2],
    [2, 4],
    [3, 3],
    [4, 1],
  ]);
  for (let k = 0; k < n; k++) container(b, rng, x, z, alongX, CURB_HEIGHT + k * 2.6, k === 0);
}

/** 低矮的围墙/树篱段（无碰撞） */
export function hedge(b: Build, x0: number, z0: number, x1: number, z1: number, color = COLORS.hedge, height = 0.9): void {
  b.box(x0, z0, x1, z1, CURB_HEIGHT, CURB_HEIGHT + height, color);
}

/** 在矩形范围内随机撒若干棵树 */
export function scatterTrees(b: Build, rng: Rng, x0: number, z0: number, x1: number, z1: number, count: number, avoid?: (x: number, z: number) => boolean, palm = false): void {
  for (let k = 0; k < count; k++) {
    const x = rng.range(x0, x1);
    const z = rng.range(z0, z1);
    if (avoid && avoid(x, z)) continue;
    b.prop(palm ? 'palm' : 'tree', x, CURB_HEIGHT, z, rng.range(0, TAU), rng.range(0.8, 1.25), rng.int(0, 5));
  }
}

export { FACING_LIST };
