import { TAU, fwdX, fwdZ, rightX, rightZ, yawFromDir } from '@/core/math';
import { Rng } from '@/core/Rng';
import { bench, containerStack, fountain, scatterTrees, warehouse, type Area } from './buildings';
import { Build } from './Build';
import { COLLISION_TAG } from './Collision';
import {
  BEACH_ROAD_COL,
  BAY_WEST_ROAD,
  BRIDGE_RAMP_LEN,
  BRIDGE_ROWS,
  CURB_HEIGHT,
  DECK_HEIGHT,
  HALF_CORRIDOR,
  ISLAND_WEST_ROAD,
  LAND_MARGIN,
  PARK,
  PITCH,
  PORT_YARD,
  ROWS,
  SAND_HEIGHT,
  WALK_CENTER,
  gridX,
  gridZ,
} from './constants';
import { BAY_WATER } from './layout';
import { zoneProfile, DECK_WALK_HEIGHT } from './ground';
import { COLORS, PALETTE } from './palettes';
import type { PedGraph } from './PedGraph';
import { FACADE, MAT, type ElevatedZone, type Pond, type Ramp, type Rect } from './types';

/**
 * 地标与大型场景：公园、港区堆场、跨湾大桥、日落栈桥、沙滩、游艇码头、灯塔、货轮与龙门吊、滨水护栏。
 */

const RAMP_WALL_COLOR = 0xb5aea2;
/** 坡道高端端墙的高度（不含路缘）：拦得住地面上的车与人，拦不住已经开上坡的车 */
const RAMP_END_WALL = 0.6;
/** 水下桩基的底面高度 */
const WATER_FLOOR = -2.5;
/** 桥面两侧栏杆的高度（含人行道） */
const BRIDGE_RAIL_TOP = DECK_HEIGHT + CURB_HEIGHT;

/** 登记坡道的碰撞体：两侧矮墙与尾端端墙，防止从侧面直接「走上」坡道。坡道一律轴对齐。 */
function rampColliders(b: Build, ramp: Ramp): void {
  const fx = fwdX(ramp.yaw);
  const fz = fwdZ(ramp.yaw);
  const rx = rightX(ramp.yaw);
  const rz = rightZ(ramp.yaw);
  const segs = 4;
  for (const side of [-1, 1]) {
    const ox = ramp.x + rx * side * (ramp.width / 2 + 0.15);
    const oz = ramp.z + rz * side * (ramp.width / 2 + 0.15);
    for (let k = 0; k < segs; k++) {
      const t0 = -ramp.length / 2 + (k / segs) * ramp.length;
      const t1 = -ramp.length / 2 + ((k + 1) / segs) * ramp.length;
      const h = ((k + 1) / segs) * ramp.height;
      const ax = ox + fx * t0;
      const az = oz + fz * t0;
      const bx = ox + fx * t1;
      const bz = oz + fz * t1;
      b.box(
        Math.min(ax, bx) - 0.15,
        Math.min(az, bz) - 0.15,
        Math.max(ax, bx) + 0.15,
        Math.max(az, bz) + 0.15,
        CURB_HEIGHT,
        CURB_HEIGHT + h,
        RAMP_WALL_COLOR,
      );
    }
  }
  // 高端的端墙（楔形的立面）：只拦底部。要做到坡道顶的话，车冲到顶端就撞墙了，飞不出去。
  // 载具的碰撞高度是从车轮上方 0.25 米到 1.5 米，而车开在坡道上时车轮离顶端还有半个车身，
  // 车身已经比顶端低了一截，所以矮墙拦得住地面上的车，拦不住正在往上开的车
  const ex = ramp.x + fx * (ramp.length / 2);
  const ez = ramp.z + fz * (ramp.length / 2);
  const wx = rx * (ramp.width / 2);
  const wz = rz * (ramp.width / 2);
  b.solid(Math.min(ex - wx, ex + wx) - 0.3, Math.min(ez - wz, ez + wz) - 0.3, Math.max(ex - wx, ex + wx) + 0.3, Math.max(ez - wz, ez + wz) + 0.3, 0, CURB_HEIGHT + RAMP_END_WALL, COLLISION_TAG.wall);
}

/** 特技坡道的可见部分：楔形主体与顶端的黄色警示条 */
export function rampShape(b: Build, ramp: Ramp): void {
  b.wedge(ramp.x, CURB_HEIGHT, ramp.z, ramp.width, ramp.height, ramp.length, 0x8f8a82, ramp.yaw);
  const tx = ramp.x + fwdX(ramp.yaw) * (ramp.length / 2 - 0.25);
  const tz = ramp.z + fwdZ(ramp.yaw) * (ramp.length / 2 - 0.25);
  b.boxC(tx, CURB_HEIGHT + ramp.height - 0.02, tz, ramp.width, 0.1, 0.5, 0xffd23f, MAT.matte, ramp.yaw);
  rampColliders(b, ramp);
}

/** 轴对齐的围栏（网状：半透明深色薄板 + 立柱） */
function fence(b: Build, x0: number, z0: number, x1: number, z1: number): void {
  const horizontal = Math.abs(x1 - x0) > Math.abs(z1 - z0);
  const length = horizontal ? x1 - x0 : z1 - z0;
  const n = Math.max(1, Math.round(length / 4));
  for (let k = 0; k <= n; k++) {
    const t = (k / n) * length;
    b.boxC(horizontal ? x0 + t : x0, CURB_HEIGHT, horizontal ? z0 : z0 + t, 0.18, 2.5, 0.18, COLORS.metalDark);
  }
  b.box(
    Math.min(x0, x1) - 0.05,
    Math.min(z0, z1) - 0.05,
    Math.max(x0, x1) + 0.05,
    Math.max(z0, z1) + 0.05,
    CURB_HEIGHT,
    CURB_HEIGHT + 2.3,
    0x565c62,
    MAT.glass,
  );
  b.solid(Math.min(x0, x1) - 0.1, Math.min(z0, z1) - 0.1, Math.max(x0, x1) + 0.1, Math.max(z0, z1) + 0.1, 0, CURB_HEIGHT + 2.3, COLLISION_TAG.wall);
}

// ---------------------------------------------------------------- 湾景公园

export function buildPark(b: Build, rng: Rng, a: Area, ped: PedGraph): { lake: Pond; ramp: Ramp } {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texGrass);
  const lake: Pond = { x: a.x0 + 74, z: a.z0 + 52, rx: 26, rz: 13 };
  b.disc(lake.x, lake.z, lake.rx * 2 + 6, lake.rz * 2 + 6, CURB_HEIGHT + 0.02, MAT.texPaving);
  b.disc(lake.x, lake.z, lake.rx * 2, lake.rz * 2, CURB_HEIGHT + 0.05, MAT.water, COLORS.lake);

  // 东半部：十字主路、喷泉与露天舞台
  const fx = a.x0 + 150;
  const fz = a.cz;
  const stageZ = a.z1 - 26;
  b.quad(a.x0, fz - 2, a.x1, fz + 2, CURB_HEIGHT + 0.02, MAT.texPaving);
  b.quad(fx - 2, a.z0, fx + 2, a.z1, CURB_HEIGHT + 0.02, MAT.texPaving);
  b.quad(lake.x + 14, lake.z + lake.rz + 1, lake.x + 17, fz - 2, CURB_HEIGHT + 0.02, MAT.texPaving);
  fountain(b, fx, fz, 1);
  b.quad(fx - 14, stageZ - 10, fx + 14, stageZ + 12, CURB_HEIGHT + 0.03, MAT.texWood);
  b.box(fx - 12, stageZ + 2, fx + 12, stageZ + 12, CURB_HEIGHT, CURB_HEIGHT + 3, 0xe6dcc8);
  b.dome(fx, CURB_HEIGHT + 3, stageZ + 6, 24, 9, 0xf2ead8);
  b.solid(fx - 12, stageZ + 2, fx + 12, stageZ + 12, 0, 12, COLLISION_TAG.wall);

  // 环湖长椅（面向湖心）
  for (let k = 0; k < 8; k++) {
    const angle = (k / 8) * TAU + 0.2;
    const bx = lake.x + Math.cos(angle) * (lake.rx + 4);
    const bz = lake.z + Math.sin(angle) * (lake.rz + 4);
    bench(b, bx, bz, yawFromDir(lake.x - bx, lake.z - bz));
  }

  // 特技坡道：从湖南岸向北飞越湖面
  const ramp: Ramp = { id: 1, x: lake.x, z: lake.z + lake.rz + 15, yaw: 0, length: 20, width: 7, height: 7 };
  rampShape(b, ramp);

  scatterTrees(b, rng, a.x0 + 4, a.z0 + 4, a.x1 - 4, a.z1 - 4, 170, (x, z) => {
    const dx = (x - lake.x) / (lake.rx + 5);
    const dz = (z - lake.z) / (lake.rz + 5);
    if (dx * dx + dz * dz < 1) return true;
    if (Math.abs(z - fz) < 4.5 || Math.abs(x - fx) < 4.5) return true;
    if (Math.hypot(x - fx, z - fz) < 12) return true;
    if (Math.abs(x - fx) < 17 && z > stageZ - 13) return true;
    // 坡道与落地区
    return Math.abs(x - ramp.x) < 8 && z > a.z0 + 20 && z < ramp.z + 12;
  });

  // 主路上的路灯：悬臂朝向路面
  for (let x = a.x0 + 14; x < a.x1 - 6; x += 26) {
    if (Math.abs(x - fx) > 6 && Math.abs(x - lake.x) > 10) b.prop('lamp', x, CURB_HEIGHT, fz + 2.8, 0, 1, 0);
  }
  for (let z = a.z0 + 12; z < a.z1 - 8; z += 26) {
    if (Math.abs(z - fz) > 6) b.prop('lamp', fx + 2.8, CURB_HEIGHT, z, Math.PI / 2, 1, 0);
  }

  // 人行道网络接入：两条主路的端点都落在公园四周的人行道中线上
  const westX = gridX(PARK.c0) + WALK_CENTER;
  const eastX = gridX(PARK.c1 + 1) - WALK_CENTER;
  const northZ = gridZ(PARK.r0) + WALK_CENTER;
  const southZ = gridZ(PARK.r1 + 1) - WALK_CENTER;
  ped.addPath([
    [westX, fz],
    [eastX, fz],
  ]);
  ped.addPath([
    [fx, northZ],
    [fx, southZ],
  ]);
  ped.addPath([
    [lake.x + 15.5, northZ],
    [lake.x + 15.5, lake.z + lake.rz + 2],
  ]);
  ped.addPath([
    [westX + 10, lake.z],
    [lake.x - lake.rx - 4, lake.z],
  ]);
  return { lake, ramp };
}

// ---------------------------------------------------------------- 港区堆场

export function buildPortYard(b: Build, rng: Rng, a: Area): Ramp {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texAsphalt);
  warehouse(b, rng, a.x0 + 6, a.z0 + 8, a.x0 + 64, a.z0 + 34, 'south');
  b.facade(a.x1 - 32, a.z0 + 8, a.x1 - 8, a.z0 + 34, CURB_HEIGHT, CURB_HEIGHT + 16, 0xc9c2b4, FACADE.office, true);

  // 特技坡道：从西门外向东飞越堆场
  const ramp: Ramp = { id: 2, x: a.x0 + 24, z: a.cz + 22, yaw: -Math.PI / 2, length: 18, width: 8, height: 7 };
  rampShape(b, ramp);
  const landingX0 = a.x0 + 36;
  const landingX1 = a.x0 + 112;

  // 集装箱行列：沿南北方向摆放，行间留出卡车通道
  for (let row = 0; row < 6; row++) {
    const z = a.z0 + 14 + row * 30;
    for (let x = a.x0 + 76; x < a.x1 - 10; x += 3.1) {
      if (rng.chance(0.22)) continue;
      if (x > landingX0 - 8 && x < landingX1 && Math.abs(z - ramp.z) < 10) continue;
      containerStack(b, rng, x, z, false);
    }
  }

  // 围栏：西侧两道大门（一道正对坡道），东侧一道
  fence(b, a.x0 + 0.5, a.z0 + 0.5, a.x0 + 0.5, ramp.z - 14);
  fence(b, a.x0 + 0.5, ramp.z + 14, a.x0 + 0.5, a.z1 - 0.5);
  fence(b, a.x0 + 0.5, a.z0 + 0.5, a.x1 - 0.5, a.z0 + 0.5);
  fence(b, a.x1 - 0.5, a.z0 + 0.5, a.x1 - 0.5, a.cz - 12);
  fence(b, a.x1 - 0.5, a.cz + 12, a.x1 - 0.5, a.z1 - 0.5);
  return ramp;
}

// ---------------------------------------------------------------- 南岸：龙门吊与货轮

export function buildQuay(b: Build, rng: Rng): void {
  const shoreZ = gridZ(ROWS) + HALF_CORRIDOR + LAND_MARGIN;
  const quayZ = gridZ(ROWS) + 26;
  const westX = gridX(PORT_YARD.c0) + HALF_CORRIDOR;
  for (const offset of [36, 106, 176]) {
    const cx = westX + offset;
    const color = rng.pick([0xe67e22, 0x2980b9, 0xc0392b, 0x7f8c8d]);
    // 门架：四条腿与顶部的框梁，跨在南岸的场地上
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        b.boxC(cx + sx * 9, CURB_HEIGHT, quayZ + sz * 6, 2, 30, 2, color);
        b.solid(cx + sx * 9 - 1, quayZ + sz * 6 - 1, cx + sx * 9 + 1, quayZ + sz * 6 + 1, 0, CURB_HEIGHT + 30, COLLISION_TAG.wall);
      }
    }
    b.box(cx - 10, quayZ - 7, cx + 10, quayZ - 5, CURB_HEIGHT + 28, CURB_HEIGHT + 32, color);
    b.box(cx - 10, quayZ + 5, cx + 10, quayZ + 7, CURB_HEIGHT + 28, CURB_HEIGHT + 32, color);
    b.box(cx - 10, quayZ - 7, cx - 8, quayZ + 7, CURB_HEIGHT + 28, CURB_HEIGHT + 32, color);
    b.box(cx + 8, quayZ - 7, cx + 10, quayZ + 7, CURB_HEIGHT + 28, CURB_HEIGHT + 32, color);
    b.boxC(cx, CURB_HEIGHT + 32, quayZ + 1, 13, 5, 10, 0xf0f0f0);
    b.boxC(cx, CURB_HEIGHT + 37, quayZ - 3, 1.6, 15, 1.6, color);
    // 伸向海面的悬臂吊梁
    b.boxC(cx, CURB_HEIGHT + 35, quayZ + 28, 2.4, 2.4, 60, color);
    b.strut(cx, CURB_HEIGHT + 52, quayZ - 3, cx, CURB_HEIGHT + 37.4, quayZ + 20, 0.25, 0xdfe4ea);
    b.strut(cx, CURB_HEIGHT + 52, quayZ - 3, cx, CURB_HEIGHT + 37.4, quayZ + 48, 0.25, 0xdfe4ea);
    b.strut(cx, CURB_HEIGHT + 52, quayZ - 3, cx, CURB_HEIGHT + 37.4, quayZ - 22, 0.25, 0xdfe4ea);
    // 吊具与吊索
    b.strut(cx, CURB_HEIGHT + 34, quayZ + 36, cx, CURB_HEIGHT + 22, quayZ + 36, 0.12, 0x1b1d21);
    b.boxC(cx, CURB_HEIGHT + 21, quayZ + 36, 3, 1, 3, 0xf1c40f);
  }

  // 靠泊的集装箱货轮
  const sx = westX + 112;
  const sz = shoreZ + 29;
  const deckY = 6.5;
  b.boxC(sx, -3.5, sz, 170, deckY + 3.5, 26, 0x2c3e50);
  b.boxC(sx, 3.4, sz, 171, 1.2, 26.4, 0xc0392b);
  b.boxC(sx - 89, -3.5, sz, 10, deckY + 3.5, 16, 0x2c3e50);
  b.boxC(sx + 89, -3.5, sz, 10, deckY + 3.5, 20, 0x2c3e50);
  for (let bay = 0; bay < 10; bay++) {
    const tiers = rng.int(1, 4);
    for (let tier = 0; tier < tiers; tier++) {
      for (let row = 0; row < 7; row++) {
        b.boxC(sx - 72 + bay * 12.6, deckY + tier * 2.6, sz + (row - 3) * 3.3, 12.2, 2.6, 2.5, rng.pick(PALETTE.container));
      }
    }
  }
  b.boxC(sx + 72, deckY, sz, 16, 18, 20, 0xecf0f1);
  b.boxC(sx + 72, deckY + 18, sz, 20, 3, 22, 0xecf0f1);
  b.boxC(sx + 78, deckY + 15, sz, 4, 11, 5, 0xc0392b);
}
// ---------------------------------------------------------------- 跨湾大桥

/** 沿 x 方向、随高度线性倾斜的栏杆段 */
function rail(b: Build, xa: number, xb: number, z: number, ya: number, yb: number): void {
  const tilt = -Math.atan2(yb - ya, xb - xa);
  b.boxC((xa + xb) / 2, (ya + yb) / 2 - 0.1, z, 0.3, 1.15, xb - xa + 0.1, COLORS.concrete, MAT.matte, Math.PI / 2, tilt);
}

export function buildBridges(b: Build): ElevatedZone[] {
  const zones: ElevatedZone[] = [];
  const x0 = gridX(BAY_WEST_ROAD) + HALF_CORRIDOR;
  const x1 = gridX(ISLAND_WEST_ROAD) - HALF_CORRIDOR;
  BRIDGE_ROWS.forEach((row, index) => {
    const z = gridZ(row);
    zones.push({ id: `bridge-${row}`, x0, x1, z, halfWidth: HALF_CORRIDOR, height: DECK_HEIGHT, rampLength: BRIDGE_RAMP_LEN, endRampLength: BRIDGE_RAMP_LEN });

    // 两侧栏杆（跟随引桥坡度）与碰撞体
    for (const side of [-1, 1]) {
      const rz = z + side * (HALF_CORRIDOR - 0.25);
      for (let x = x0; x < x1 - 0.5; x += 6) {
        const xe = Math.min(x + 6, x1);
        const ya = BRIDGE_RAIL_TOP * zoneProfile(x, x0, x1, BRIDGE_RAMP_LEN, BRIDGE_RAMP_LEN);
        const yb = BRIDGE_RAIL_TOP * zoneProfile(xe, x0, x1, BRIDGE_RAMP_LEN, BRIDGE_RAMP_LEN);
        rail(b, x, xe, rz, ya, yb);
      }
      b.solid(x0, rz - 0.2, x1, rz + 0.2, 0, DECK_HEIGHT + 4, COLLISION_TAG.railing);
    }
    // 桥墩
    for (let x = x0 + 26; x < x1 - 22; x += 20) {
      const h = DECK_HEIGHT * zoneProfile(x, x0, x1, BRIDGE_RAMP_LEN, BRIDGE_RAMP_LEN) - 0.5;
      if (h > 1) b.box(x - 1.6, z - 7, x + 1.6, z + 7, -3, h, COLORS.concreteDark);
    }
    // 桥面灯杆：立在人行道上，悬臂朝向车行道
    for (let k = 0; k < 5; k++) {
      const x = x0 + 18 + k * 26.5;
      const side = k % 2 === 0 ? -1 : 1;
      b.prop('lamp', x, BRIDGE_RAIL_TOP * zoneProfile(x, x0, x1, BRIDGE_RAMP_LEN, BRIDGE_RAMP_LEN), z + side * (HALF_CORRIDOR - 0.9), side < 0 ? Math.PI : 0, 1, 0);
    }

    if (index !== 1) return;
    // 中央桥是斜拉桥：两座 H 形塔 + 放射状拉索。塔柱落在桥面之外的湾水里，不占人行道
    const mid = (x0 + x1) / 2;
    const towerColor = 0xe8e4dc;
    for (const tx of [mid - 24, mid + 24]) {
      for (const side of [-1, 1]) {
        const tz = z + side * 12.4;
        b.boxC(tx, -3, tz, 3.2, DECK_HEIGHT + 42, 3.2, towerColor);
        for (const dir of [-1, 1]) {
          for (const k of [7, 14, 21, 28]) {
            const ax = tx + dir * k;
            if (ax < x0 + 10 || ax > x1 - 10) continue;
            b.strut(tx, DECK_HEIGHT + 39, tz, ax, DECK_HEIGHT + 1.2, z + side * 10.1, 0.22, 0xdfe4ea);
          }
        }
      }
      b.box(tx - 1.6, z - 12.4, tx + 1.6, z + 12.4, DECK_HEIGHT + 34, DECK_HEIGHT + 38, towerColor);
      b.box(tx - 1.6, z - 12.4, tx + 1.6, z + 12.4, DECK_HEIGHT + 15, DECK_HEIGHT + 18, towerColor);
    }
  });
  return zones;
}

// ---------------------------------------------------------------- 日落栈桥

export function buildPier(
  b: Build,
  rng: Rng,
  ped: PedGraph,
): { zones: ElevatedZone[]; ferris: { x: number; y: number; z: number; radius: number } } {
  const z = gridZ(7) + PITCH / 2;
  const x0 = gridX(BEACH_ROAD_COL) + HALF_CORRIDOR + 11;
  const x1 = x0 + 208;
  const height = 3.4;
  const rampLength = 64;
  const half = 7.5;
  const deckY = height;

  // 引桥：沿坡度倾斜的木面板
  for (let x = x0; x < x0 + rampLength; x += 6.4) {
    const xe = Math.min(x + 6.4, x0 + rampLength);
    const ya = height * zoneProfile(x, x0, x1, rampLength, 0);
    const yb = height * zoneProfile(xe, x0, x1, rampLength, 0);
    const tilt = Math.atan2(yb - ya, xe - x);
    b.boxC((x + xe) / 2, (ya + yb) / 2 - 0.15, z, half * 2, 0.3, xe - x + 0.05, 0xa37a52, MAT.texWood, Math.PI / 2, tilt);
  }
  // 主平台与摩天轮平台
  b.quad(x0 + rampLength, z - half, x1 - 36, z + half, deckY, MAT.texWood);
  b.quad(x1 - 38, z - 15, x1, z + 15, deckY, MAT.texWood);
  b.quad(x1 - 38, z - 15, x1 - 36, z + 15, deckY + 0.01, MAT.texWood);

  // 木桩
  for (let x = x0 + 4; x < x1 - 2; x += 8) {
    const top = height * zoneProfile(x, x0, x1, rampLength, 0);
    const wide = x > x1 - 38;
    for (const side of [-1, 1]) {
      b.cylinder(x, WATER_FLOOR, z + side * (wide ? 14 : half - 0.6), 0.55, top - WATER_FLOOR, COLORS.woodDark);
      if (!wide) b.cylinder(x, WATER_FLOOR, z, 0.55, top - WATER_FLOOR, COLORS.woodDark);
    }
  }
  // 栏杆与碰撞
  for (const side of [-1, 1]) {
    const rz = z + side * (half - 0.2);
    for (let x = x0; x < x1 - 0.5; x += 6.4) {
      const xe = Math.min(x + 6.4, x1 - 38);
      const ya = height * zoneProfile(x, x0, x1, rampLength, 0);
      const yb = height * zoneProfile(xe, x0, x1, rampLength, 0);
      rail(b, x, xe, rz, ya, yb);
    }
    b.solid(x0, rz - 0.2, x1 - 38, rz + 0.2, 0, height + 4, COLLISION_TAG.railing);
  }
  for (const side of [-1, 1]) {
    const rz = z + side * 14.8;
    rail(b, x1 - 38, x1, rz, height, height);
    b.solid(x1 - 38, rz - 0.2, x1, rz + 0.2, 0, height + 4, COLLISION_TAG.railing);
  }
  // 栈桥尽端的横向护栏
  b.box(x1 - 0.35, z - 15, x1 - 0.05, z + 15, height, height + 1.05, COLORS.concrete);
  b.solid(x1 - 0.35, z - 15, x1, z + 15, 0, height + 4, COLLISION_TAG.railing);

  // 小摊、长椅与灯
  for (let k = 0; k < 6; k++) {
    const x = x0 + rampLength + 16 + k * 14;
    const side = k % 2 === 0 ? -1 : 1;
    const color = rng.pick(PALETTE.stall);
    b.boxC(x, deckY, z + side * 4.6, 4, 2.9, 3, color);
    b.prism(x, deckY + 2.9, z + side * 4.6, 4.6, 0.8, 3.6, COLORS.white);
    b.prop('lamp', x + 7, deckY, z + side * 1.6, side < 0 ? Math.PI : 0, 0.9, 0);
  }
  // 入口拱招牌
  b.boxC(x0 + rampLength + 2, deckY, z - half + 0.6, 0.5, 8, 0.5, COLORS.metalDark);
  b.boxC(x0 + rampLength + 2, deckY, z + half - 0.6, 0.5, 8, 0.5, COLORS.metalDark);

  // 摩天轮：A 形支架与轮毂，轮体由渲染器逐帧转动
  const ferris = { x: x1 - 19, y: deckY + 15.5, z, radius: 12 };
  for (const side of [-1, 1]) {
    for (const dir of [-1, 1]) {
      b.strut(ferris.x + dir * 9, deckY, z + side * 5.5, ferris.x, ferris.y, z + side * 2.4, 0.6, 0xd9d9d9);
    }
  }
  b.boxC(ferris.x, ferris.y - 0.45, z, 0.9, 0.9, 6, COLORS.steel);
  b.solid(ferris.x - 9.5, z - 6, ferris.x + 9.5, z + 6, 0, deckY + 16, COLLISION_TAG.railing);

  ped.addPath([
    [x0 - 6, z],
    [x1 - 10, z],
  ]);
  // 主栈桥只有西端有引桥；末端的摩天轮平台比栈桥宽，单独作为一个没有引桥的高架区
  return {
    zones: [
      { id: 'pier', x0, x1, z, halfWidth: half, height, rampLength, endRampLength: 0 },
      { id: 'pier-platform', x0: x1 - 38, x1, z, halfWidth: 15, height, rampLength: 1, endRampLength: 0 },
    ],
    ferris,
  };
}

// ---------------------------------------------------------------- 沙滩

function lifeguardTower(b: Build, x: number, z: number, cabinColor: number): void {
  const base = SAND_HEIGHT;
  const legH = 2.6;
  for (const sx of [-1.4, 1.4]) {
    for (const sz of [-1.4, 1.4]) b.boxC(x + sx, base, z + sz, 0.28, legH, 0.28, COLORS.white);
  }
  b.box(x - 1.9, z - 1.9, x + 1.9, z + 1.9, base + legH, base + legH + 2.4, cabinColor);
  b.prism(x, base + legH + 2.4, z, 4.8, 1.2, 4.8, COLORS.white);
  b.strut(x + 6.6, base, z, x + 1.9, base + legH, z, 0.3, COLORS.white);
  b.solid(x - 1.9, z - 1.9, x + 1.9, z + 1.9, 0, base + legH + 2.4, COLLISION_TAG.wall);
}

export function buildBeach(b: Build, rng: Rng, ped: PedGraph, pierZ: number, keepClear: Rect): void {
  const roadX = gridX(BEACH_ROAD_COL);
  const bwX = roadX + HALF_CORRIDOR + 8;
  const z0 = gridZ(0) - HALF_CORRIDOR;
  const z1 = gridZ(ROWS) + HALF_CORRIDOR;
  b.quad(bwX - 2, z0, bwX + 2, z1, CURB_HEIGHT, MAT.texWood);
  // 特技坡道的起跑区与落地区内不放任何东西
  const blocked = (x: number, z: number): boolean => x > keepClear.x0 && x < keepClear.x1 && z > keepClear.z0 && z < keepClear.z1;

  // 人行道网络接入木板道：每一段街区都从路口角引一条经木板道再回到下一个路口角的路径
  for (let j = 0; j < ROWS; j++) {
    const zn = gridZ(j) + WALK_CENTER;
    const zs = gridZ(j + 1) - WALK_CENTER;
    ped.addPath([
      [roadX + WALK_CENTER, zn],
      [bwX, zn],
      [bwX, zs],
      [roadX + WALK_CENTER, zs],
    ]);
  }

  // 两排交错的棕榈树
  for (let z = z0 + 12; z < z1 - 6; z += 16) {
    const px = bwX + 5 + rng.range(0, 3);
    const pz = z + rng.range(-3, 3);
    if (!blocked(px, pz)) b.prop('palm', px, SAND_HEIGHT, pz, rng.range(0, TAU), rng.range(0.9, 1.35), 0);
    if (rng.chance(0.75)) {
      const qx = bwX + 28 + rng.range(-8, 14);
      const qz = z + 8 + rng.range(-3, 3);
      if (!blocked(qx, qz)) b.prop('palm', qx, SAND_HEIGHT, qz, rng.range(0, TAU), rng.range(0.9, 1.35), 0);
    }
  }

  // 遮阳伞与浴巾
  for (let k = 0; k < 30; k++) {
    const cx = bwX + rng.range(10, 96);
    const cz = rng.range(z0 + 24, z1 - 24);
    if (Math.abs(cz - pierZ) < 18 || blocked(cx, cz)) continue;
    const n = rng.int(2, 6);
    for (let i = 0; i < n; i++) {
      const ux = cx + rng.range(-7, 7);
      const uz = cz + rng.range(-7, 7);
      if (blocked(ux, uz)) continue;
      b.prop('umbrella', ux, SAND_HEIGHT, uz, rng.range(0, TAU), rng.range(0.9, 1.1), rng.int(0, 5));
      b.quadC(ux + rng.range(-2.6, 2.6), uz + rng.range(-2.6, 2.6), 0.9, 1.9, SAND_HEIGHT + 0.015, MAT.texConcrete, rng.range(0, TAU), rng.pick([0xe74c3c, 0x3498db, 0xf1c40f, 0x9b59b6, 0x2ecc71, 0xffffff]));
    }
  }

  // 救生员塔
  for (let z = z0 + 64; z < z1 - 46; z += 168) {
    if (Math.abs(z - pierZ) < 22 || blocked(bwX + 20, z)) continue;
    lifeguardTower(b, bwX + 20, z, rng.pick([0xf39c7b, 0x74c0e3, 0xf7e6a2, 0xef9ab0]));
  }
}

// ---------------------------------------------------------------- 灯塔

export function buildLighthouse(b: Build): { x: number; y: number; z: number } {
  const x = gridX(BEACH_ROAD_COL) + HALF_CORRIDOR + 46;
  const z = gridZ(ROWS) + 30;
  const base = SAND_HEIGHT;
  const white = 0xf7f4ec;
  const red = 0xd6453a;
  b.cylinder(x, base, z, 9, 5, white);
  b.cylinder(x, base + 5, z, 7.8, 6, red);
  b.cylinder(x, base + 11, z, 7, 6, white);
  b.cylinder(x, base + 17, z, 6.3, 6, red);
  b.cylinder(x, base + 23, z, 7.6, 0.7, 0x3d4046);
  b.cylinder(x, base + 23.7, z, 4.6, 3.2, 0xfff3b0, MAT.glow);
  b.cone(x, base + 26.9, z, 5.4, 2.8, red);
  b.solid(x - 4.5, z - 4.5, x + 4.5, z + 4.5, 0, base + 30, COLLISION_TAG.wall);
  return { x, y: base + 25.3, z };
}

// ---------------------------------------------------------------- 游艇码头

function yacht(b: Build, rng: Rng, x: number, z: number, yaw: number): void {
  const hull = rng.pick([0xf4f4f2, 0xf4f4f2, 0x2a9d8f, 0x1f3a5f]);
  b.boxC(x, -0.5, z, 2.9, 1.4, 9, hull, MAT.matte, yaw);
  b.boxC(x, 0.55, z, 2.4, 0.4, 6.4, hull, MAT.matte, yaw);
  b.boxC(x, 0.9, z + Math.cos(yaw) * 0.8, 2.3, 1.3, 3.4, 0xf4f4f2, MAT.matte, yaw);
  b.boxC(x, 1.75, z + Math.cos(yaw) * -0.75, 2.34, 0.5, 0.9, 0x0b1220, MAT.glass, yaw);
  b.boxC(x, 0.12, z, 2.94, 0.14, 9.02, rng.pick([0x2471a3, 0x922b21, 0xb7950b]), MAT.matte, yaw);
}

/** 从岸线 x 向 dir 方向伸出的一排浮桥与游艇。返回可供行走的甲板矩形。 */
function marina(b: Build, rng: Rng, x: number, dir: 1 | -1, z0: number, z1: number): Rect[] {
  const decks: Rect[] = [];
  for (let z = z0; z <= z1; z += 16) {
    const inner = x + dir * 1.5;
    const outer = x + dir * 24;
    b.quad(Math.min(inner, outer), z - 1.1, Math.max(inner, outer), z + 1.1, DECK_WALK_HEIGHT - 0.03, MAT.texWood);
    decks.push({ x0: Math.min(inner, outer), x1: Math.max(inner, outer), z0: z - 1.1, z1: z + 1.1 });
    for (let k = 1; k <= 3; k++) {
      b.cylinder(x + dir * k * 7.5, -2.2, z, 0.32, DECK_WALK_HEIGHT + 2.2, COLORS.woodDark);
    }
    if (rng.chance(0.85)) yacht(b, rng, x + dir * 13, z + 6.2, dir > 0 ? Math.PI : 0);
  }
  return decks;
}

/** 大陆侧滨湾步道外与屏障岛西侧的游艇码头 */
export function buildMarinas(b: Build, rng: Rng): Rect[] {
  const mainland = marina(b, rng, BAY_WATER.x0, 1, gridZ(4) + 22, gridZ(6) - 18);
  const island = marina(b, rng, BAY_WATER.x1, -1, gridZ(8) + 22, gridZ(10) - 22);
  return [...mainland, ...island];
}

/** 滨水护栏的范围（留空的 z 区间），桥与码头的入口处不设 */
export function waterfrontGaps(): { main: [number, number][]; island: [number, number][] } {
  const main: [number, number][] = BRIDGE_ROWS.map((row) => [gridZ(row) - 12, gridZ(row) + 12]);
  main.push([gridZ(4) + 14, gridZ(6) - 10]);
  const island: [number, number][] = BRIDGE_ROWS.map((row) => [gridZ(row) - 12, gridZ(row) + 12]);
  island.push([gridZ(8) + 14, gridZ(10) - 14]);
  return { main, island };
}

function railLine(b: Build, x: number, z0: number, z1: number, gaps: readonly (readonly [number, number])[]): void {
  const step = 4;
  let runStart = -1;
  const flush = (end: number): void => {
    if (runStart < 0) return;
    b.solid(x - 0.25, runStart, x + 0.25, end, 0, CURB_HEIGHT + 1, COLLISION_TAG.railing);
    runStart = -1;
  };
  for (let z = z0; z < z1 - 0.5; z += step) {
    const end = Math.min(z + step, z1);
    const mid = (z + end) / 2;
    const open = gaps.some(([a, c]) => mid > a && mid < c);
    if (open) {
      flush(z);
      continue;
    }
    b.box(x - 0.15, z, x + 0.15, end, CURB_HEIGHT, CURB_HEIGHT + 1, COLORS.metalDark);
    b.box(x - 0.25, z, x + 0.25, z + 0.3, CURB_HEIGHT, CURB_HEIGHT + 1.1, COLORS.metalDark);
    if (runStart < 0) runStart = z;
    if (end >= z1 - 0.5) flush(end);
  }
}

/** 滨水护栏：防止车辆冲进珊瑚湾，桥与码头入口处留空 */
export function buildWaterfrontRails(b: Build): void {
  const gaps = waterfrontGaps();
  const z0 = gridZ(0) - HALF_CORRIDOR;
  const z1 = gridZ(ROWS) + HALF_CORRIDOR;
  railLine(b, BAY_WATER.x0 - 0.35, z0, z1, gaps.main);
  railLine(b, BAY_WATER.x1 + 0.35, z0, z1, gaps.island);
}
