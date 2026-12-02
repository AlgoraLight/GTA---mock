import { TAU } from '@/core/math';
import { Rng } from '@/core/Rng';
import { SIGN_VERTICAL_POOL } from '@/data/signs';
import { Build } from './Build';
import {
  SIDE_DEF,
  acUnits,
  bench,
  containerStack,
  decoHotel,
  frontage,
  hedge,
  house,
  midrise,
  parkingLot,
  parapet,
  scatterTrees,
  tower,
  warehouse,
  type Area,
  type AreaOutput,
  type Facing,
} from './buildings';
import { CURB_HEIGHT } from './constants';
import { PALETTE, COLORS, shade } from './palettes';
import { buildSpecial } from './specials';
import { FACADE, MAT } from './types';

/** 各类街区的建造函数。每个函数负责把一个可建设区域填满建筑与场景细节。 */

function streetFacings(gx: number, gz: number, cols: number, rows: number): Facing[] {
  const facings: Facing[] = [];
  if (gx === 0) facings.push('west');
  else if (gx === cols - 1) facings.push('east');
  if (gz === 0) facings.push('north');
  else if (gz === rows - 1) facings.push('south');
  return facings;
}

// ---------------------------------------------------------------- 市中心

function downtown(b: Build, rng: Rng, a: Area): void {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texPaving);
  const pattern = rng.int(0, 3);
  if (pattern === 0) {
    tower(b, rng, a.cx, a.cz, 38, 38, 80, 175);
  } else if (pattern === 1) {
    const first = rng.sign();
    tower(b, rng, a.cx - 14 * first, a.cz, 22, 44, 60, 140);
    tower(b, rng, a.cx + 14 * first, a.cz, 22, 44, 60, 140);
  } else {
    tower(b, rng, a.cx, a.cz - 6, 44, 32, 70, 160);
    midrise(b, rng, a.x0 + 4, a.z1 - 14, a.x1 - 4, a.z1 - 4, 1, rng.pick(PALETTE.podium), FACADE.shop, ['south', 'east', 'west'], {
      awnings: true,
      sign: 'band',
    });
  }
}

// ---------------------------------------------------------------- 霓虹大道

function strip(b: Build, rng: Rng, a: Area): void {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texPaving);
  const s = a.w / 2;
  for (let gx = 0; gx < 2; gx++) {
    for (let gz = 0; gz < 2; gz++) {
      const x0 = a.x0 + gx * s + 3;
      const z0 = a.z0 + gz * s + 3;
      midrise(b, rng, x0, z0, x0 + s - 6, z0 + s - 6, rng.int(2, 6), rng.pick(PALETTE.strip), FACADE.shop, streetFacings(gx, gz, 2, 2), {
        awnings: rng.chance(0.7),
      });
    }
  }
}

// ---------------------------------------------------------------- 枫林区

function maple(b: Build, rng: Rng, a: Area, out: AreaOutput): void {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texGrass);
  const s = a.w / 3;
  const seg = a.w / 5;
  // 地块之间断续的树篱
  for (let k = 1; k < 3; k++) {
    for (let n = 0; n < 5; n++) {
      if (rng.chance(0.7)) hedge(b, a.x0 + k * s - 0.3, a.z0 + n * seg, a.x0 + k * s + 0.3, a.z0 + (n + 1) * seg - 1.2);
      if (rng.chance(0.7)) hedge(b, a.x0 + n * seg, a.z0 + k * s - 0.3, a.x0 + (n + 1) * seg - 1.2, a.z0 + k * s + 0.3);
    }
  }

  for (let gx = 0; gx < 3; gx++) {
    for (let gz = 0; gz < 3; gz++) {
      const cx = a.x0 + (gx + 0.5) * s;
      const cz = a.z0 + (gz + 0.5) * s;
      const outward = streetFacings(gx, gz, 3, 3);
      if (outward.length === 0) {
        // 中心地块是共用的花园
        scatterTrees(b, rng, cx - 6, cz - 6, cx + 6, cz + 6, 4);
        bench(b, cx, cz, rng.range(0, TAU));
        continue;
      }
      const front = rng.pick(outward);
      const def = SIDE_DEF[front];
      const horizontal = def.nx === 0;
      const ax = horizontal ? 1 : 0;
      const az = horizontal ? 0 : 1;

      // 房子沿街方向略偏离地块中心，给旁边的车库让位
      const inset = 5.5 + 4.25;
      const hx = cx - def.nx * (s / 2 - inset) - ax * 1.7;
      const hz = cz - def.nz * (s / 2 - inset) - az * 1.7;
      house(b, rng, hx, hz, front, rng.range(8.6, 9.4));

      const gxPos = hx + ax * 8.1;
      const gzPos = hz + az * 8.1;
      const ghx = horizontal ? 2.8 : 3;
      const ghz = horizontal ? 3 : 2.8;
      const garageColor = 0xe6e0d4;
      b.box(gxPos - ghx, gzPos - ghz, gxPos + ghx, gzPos + ghz, CURB_HEIGHT, CURB_HEIGHT + 2.9, garageColor);
      b.solid(gxPos - ghx, gzPos - ghz, gxPos + ghx, gzPos + ghz, 0, CURB_HEIGHT + 2.9);
      // 车库门贴在临街一侧的车库面上
      const doorX = gxPos + def.nx * (horizontal ? ghz : ghx) + def.nx * 0.06;
      const doorZ = gzPos + def.nz * (horizontal ? ghz : ghx) + def.nz * 0.06;
      b.boxC(doorX, CURB_HEIGHT, doorZ, 4.6, 2.2, 0.12, COLORS.white, MAT.matte, def.yaw);

      // 车道：从车库门前铺到地块的临街边缘
      const y = CURB_HEIGHT + 0.02;
      if (front === 'north') b.quad(gxPos - 2.7, cz - s / 2, gxPos + 2.7, gzPos - 3, y, MAT.texConcrete);
      else if (front === 'south') b.quad(gxPos - 2.7, gzPos + 3, gxPos + 2.7, cz + s / 2, y, MAT.texConcrete);
      else if (front === 'west') b.quad(cx - s / 2, gzPos - 2.7, gxPos - 3, gzPos + 2.7, y, MAT.texConcrete);
      else b.quad(gxPos + 3, gzPos - 2.7, cx + s / 2, gzPos + 2.7, y, MAT.texConcrete);

      if (rng.chance(0.55)) out.parking.push({ x: gxPos + def.nx * 5.2, z: gzPos + def.nz * 5.2, yaw: def.yaw, vehicle: null });

      // 后院与屋旁的树，避开房子和车库
      const houseHx = horizontal ? 5.2 : 4.7;
      const houseHz = horizontal ? 4.7 : 5.2;
      scatterTrees(b, rng, cx - 8.5, cz - 8.5, cx + 8.5, cz + 8.5, 2, (x, z) => {
        const inHouse = Math.abs(x - hx) < houseHx + 1.5 && Math.abs(z - hz) < houseHz + 1.5;
        const inGarage = Math.abs(x - gxPos) < 5 && Math.abs(z - gzPos) < 5;
        const inDrive = horizontal ? Math.abs(x - gxPos) < 4 : Math.abs(z - gzPos) < 4;
        return inHouse || inGarage || inDrive;
      });
    }
  }
}

// ---------------------------------------------------------------- 中城

function midtown(b: Build, rng: Rng, a: Area, out: AreaOutput): void {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texPaving);
  const s = a.w / 2;
  for (let gx = 0; gx < 2; gx++) {
    for (let gz = 0; gz < 2; gz++) {
      const x0 = a.x0 + gx * s + 3;
      const z0 = a.z0 + gz * s + 3;
      const x1 = x0 + s - 6;
      const z1 = z0 + s - 6;
      const facings = streetFacings(gx, gz, 2, 2);
      const roll = rng.next();
      if (roll < 0.55) {
        midrise(b, rng, x0, z0, x1, z1, rng.int(3, 8), rng.pick(PALETTE.brick), FACADE.shop, facings, { awnings: true });
      } else if (roll < 0.8) {
        parkingLot(b, rng, x0, z0, x1, z1, out, 0.5);
      } else {
        // 单层大店：屋顶大牌
        const color = rng.pick(PALETTE.podium);
        const top = CURB_HEIGHT + 5.6;
        b.facade(x0, z0, x1, z1, CURB_HEIGHT, top, color, FACADE.shop, true);
        parapet(b, x0, z0, x1, z1, top, shade(color, 0.72));
        acUnits(b, rng, (x0 + x1) / 2, (z0 + z1) / 2, top + 0.7, 8, 8);
        for (const facing of facings) frontage(b, rng, x0, z0, x1, z1, facing, { awning: false, sign: facing === facings[0] ? 'roof' : 'none', top: top + 0.7 });
      }
    }
  }
}

// ---------------------------------------------------------------- 科斯塔

function costa(b: Build, rng: Rng, a: Area, out: AreaOutput): void {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texConcrete);
  const s = a.w / 3;
  for (let gx = 0; gx < 3; gx++) {
    for (let gz = 0; gz < 3; gz++) {
      const cx = a.x0 + (gx + 0.5) * s;
      const cz = a.z0 + (gz + 0.5) * s;
      const outward = streetFacings(gx, gz, 3, 3);
      if (outward.length === 0) {
        // 中心地块是带棕榈树的小院
        b.quad(cx - 8, cz - 8, cx + 8, cz + 8, CURB_HEIGHT + 0.02, MAT.texPaving);
        scatterTrees(b, rng, cx - 7, cz - 7, cx + 7, cz + 7, 3, undefined, true);
        bench(b, cx - 3, cz, Math.PI / 2);
        bench(b, cx + 3, cz, -Math.PI / 2);
        continue;
      }
      const roll = rng.next();
      if (roll < 0.6) {
        midrise(b, rng, cx - 7.5, cz - 7.5, cx + 7.5, cz + 7.5, rng.int(1, 3), rng.pick(PALETTE.costa), FACADE.shop, outward, {
          awnings: rng.chance(0.5),
        });
      } else if (roll < 0.76) {
        // 街角小店
        const x0 = cx - 8.5;
        const z0 = cz - 6.5;
        const x1 = cx + 8.5;
        const z1 = cz + 6.5;
        const top = CURB_HEIGHT + 5.2;
        const color = rng.pick(PALETTE.costa);
        b.facade(x0, z0, x1, z1, CURB_HEIGHT, top, color, FACADE.shop, true);
        parapet(b, x0, z0, x1, z1, top, shade(color, 0.72));
        for (const facing of outward) frontage(b, rng, x0, z0, x1, z1, facing, { awning: true, sign: facing === outward[0] ? 'roof' : 'none', top: top + 0.7 });
      } else if (roll < 0.88) {
        // 空地
        b.quad(cx - 8, cz - 8, cx + 8, cz + 8, CURB_HEIGHT + 0.02, MAT.texAsphalt);
        b.box(cx - 6, cz + 4, cx - 1, cz + 6.5, CURB_HEIGHT, CURB_HEIGHT + 1.4, 0x3f6f52);
        b.solid(cx - 6, cz + 4, cx - 1, cz + 6.5, 0, CURB_HEIGHT + 1.4);
        scatterTrees(b, rng, cx - 7, cz - 7, cx + 7, cz + 7, 2, undefined, true);
        b.prop('trash', cx + 4, CURB_HEIGHT, cz + 5, rng.range(0, TAU), 1, 0);
        b.prop('trash', cx + 5.4, CURB_HEIGHT, cz + 5.2, rng.range(0, TAU), 1, 0);
      } else {
        house(b, rng, cx, cz, rng.pick(outward), 9);
        scatterTrees(b, rng, cx - 8, cz - 8, cx + 8, cz + 8, 2, undefined, true);
      }
    }
  }
}

// ---------------------------------------------------------------- 码头区

function silos(b: Build, rng: Rng, x: number, z: number): void {
  const n = rng.int(2, 5);
  const color = rng.pick([0xc9c2b4, 0xb7bdc3, 0xd9d2c2]);
  for (let k = 0; k < n; k++) {
    const sx = x + (k % 2) * 8.5;
    const sz = z + Math.floor(k / 2) * 8.5;
    const h = rng.range(15, 23);
    b.cylinder(sx, CURB_HEIGHT, sz, 7.4, h, color);
    b.cone(sx, CURB_HEIGHT + h, sz, 7.6, 2.4, shade(color, 0.7));
    b.solid(sx - 3.7, sz - 3.7, sx + 3.7, sz + 3.7, 0, CURB_HEIGHT + h);
  }
}

function docks(b: Build, rng: Rng, a: Area, out: AreaOutput): void {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texAsphalt);
  let yardX0: number;
  let yardX1: number;
  let yardZ0: number;
  let yardZ1: number;
  if (rng.chance(0.5)) {
    // 北侧横着一座仓库，卸货口朝南；南侧是堆场
    warehouse(b, rng, a.x0 + 3, a.z0 + 3, a.x1 - 3, a.z0 + 27, 'south');
    yardX0 = a.x0 + 8;
    yardX1 = a.x1 - 8;
    yardZ0 = a.z0 + 35;
    yardZ1 = a.z1 - 5;
  } else {
    // 东侧仓库，西侧堆场与料仓
    warehouse(b, rng, a.x1 - 33, a.z0 + 3, a.x1 - 3, a.z1 - 3, 'west');
    yardX0 = a.x0 + 8;
    yardX1 = a.x1 - 43;
    yardZ0 = a.z0 + 22;
    yardZ1 = a.z1 - 6;
    silos(b, rng, a.x0 + 9, a.z0 + 9);
  }
  const stacks = rng.int(2, 5);
  for (let k = 0; k < stacks && yardX1 > yardX0 && yardZ1 > yardZ0; k++) {
    containerStack(b, rng, rng.range(yardX0, yardX1), rng.range(yardZ0, yardZ1), rng.chance(0.5));
  }
  // 厂区门口的停车位
  const spots = rng.int(2, 4);
  for (let k = 0; k < spots; k++) {
    out.parking.push({ x: a.x0 + 5 + k * 3.2, z: a.z1 - 5.5, yaw: Math.PI, vehicle: rng.chance(0.5) ? 'pickup' : 'van' });
  }
}

// ---------------------------------------------------------------- 海滨（屏障岛）

function ocean(b: Build, rng: Rng, a: Area, out: AreaOutput, beachFront: boolean): void {
  if (beachFront) {
    // 第 13 列：两栋酒店，正立面朝东对着海滨大道，屋后是泳池庭院
    b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texPaving);
    const half = a.h / 2;
    for (let k = 0; k < 2; k++) {
      const z0 = a.z0 + k * half + 3;
      const z1 = z0 + half - 6;
      decoHotel(b, rng, a.x0 + 14, z0, a.x0 + 42, z1, 'east', rng.pick(SIGN_VERTICAL_POOL));
      const pz = (z0 + z1) / 2;
      b.quad(a.x0 + 2.5, z0, a.x0 + 12, z1, CURB_HEIGHT + 0.025, MAT.texPaving);
      b.quad(a.x0 + 4, pz - 4, a.x0 + 10, pz + 4, CURB_HEIGHT + 0.06, MAT.water, COLORS.pool);
      b.prop('palm', a.x0 + 6, CURB_HEIGHT, z0 + 2, rng.range(0, TAU), rng.range(0.9, 1.2), 0);
      b.prop('palm', a.x0 + 6, CURB_HEIGHT, z1 - 2, rng.range(0, TAU), rng.range(0.9, 1.2), 0);
    }
    return;
  }
  // 第 12 列：湾一侧的商铺、公寓与停车场，2×3 个地块
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texPaving);
  const sx = a.w / 2;
  const sz = a.h / 3;
  for (let gx = 0; gx < 2; gx++) {
    for (let gz = 0; gz < 3; gz++) {
      const x0 = a.x0 + gx * sx + 2.5;
      const z0 = a.z0 + gz * sz + 2.5;
      const x1 = x0 + sx - 5;
      const z1 = z0 + sz - 5;
      const facings = streetFacings(gx, gz, 2, 3);
      const roll = rng.next();
      if (roll < 0.45) {
        midrise(b, rng, x0, z0, x1, z1, rng.int(1, 4), rng.pick(rng.chance(0.5) ? PALETTE.deco : PALETTE.strip), FACADE.shop, facings, { awnings: true });
      } else if (roll < 0.75) {
        const color = rng.pick(PALETTE.deco);
        const top = CURB_HEIGHT + 5;
        b.facade(x0, z0, x1, z1, CURB_HEIGHT, top, color, FACADE.shop, true);
        parapet(b, x0, z0, x1, z1, top, shade(color, 0.78));
        for (const facing of facings) frontage(b, rng, x0, z0, x1, z1, facing, { awning: true, sign: facing === facings[0] ? 'roof' : 'none', top: top + 0.7 });
      } else {
        parkingLot(b, rng, x0, z0, x1, z1, out, 0.5);
      }
    }
  }
}

// ---------------------------------------------------------------- 日落码头街区

function pier(b: Build, rng: Rng, a: Area): void {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texPaving);
  const stalls = rng.int(6, 10);
  for (let k = 0; k < stalls; k++) {
    const x = a.x0 + 6 + rng.range(0, a.w - 12);
    const z = a.z0 + 6 + rng.range(0, a.h - 12);
    const yaw = rng.chance(0.5) ? 0 : Math.PI / 2;
    const color = rng.pick(PALETTE.stall);
    b.boxC(x, CURB_HEIGHT, z, 4.2, 3, 3.4, color, MAT.matte, yaw);
    // 碰撞盒按朝向取外接矩形
    const ex = yaw === 0 ? 2.1 : 1.7;
    const ez = yaw === 0 ? 1.7 : 2.1;
    b.solid(x - ex, z - ez, x + ex, z + ez, 0, CURB_HEIGHT + 3);
    // 条纹雨棚
    b.prism(x, CURB_HEIGHT + 3, z, 4.8, 0.9, 4, COLORS.white, yaw);
    b.boxC(x, CURB_HEIGHT + 0.9, z, 0.3, 1.4, 0.3, COLORS.woodDark, MAT.matte, yaw);
    bench(b, x + rng.range(-5, 5), z + rng.range(-5, 5), rng.range(0, TAU));
  }
  scatterTrees(b, rng, a.x0 + 3, a.z0 + 3, a.x1 - 3, a.z1 - 3, 5, undefined, true);
}

// ---------------------------------------------------------------- 棕榈岸

function palms(b: Build, rng: Rng, a: Area, out: AreaOutput): void {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texGrass);
  const sx = a.w / 2;
  const sz = a.h / 2;
  for (let gx = 0; gx < 2; gx++) {
    for (let gz = 0; gz < 2; gz++) {
      const cx = a.x0 + (gx + 0.5) * sx;
      const cz = a.z0 + (gz + 0.5) * sz;
      const outward = streetFacings(gx, gz, 2, 2);
      const front = rng.pick(outward);
      const def = SIDE_DEF[front];
      const horizontal = def.nx === 0;
      const w = horizontal ? 13 : 10.5;
      const d = horizontal ? 10.5 : 13;
      const h = rng.range(4.6, 7.4);
      const color = rng.pick(PALETTE.villa);
      b.facade(cx - w / 2, cz - d / 2, cx + w / 2, cz + d / 2, CURB_HEIGHT, CURB_HEIGHT + h, color, FACADE.house, true);
      parapet(b, cx - w / 2, cz - d / 2, cx + w / 2, cz + d / 2, CURB_HEIGHT + h, shade(color, 0.8));
      // 屋后（背街一侧）的泳池与露台
      const px = cx - def.nx * 10;
      const pz = cz - def.nz * 10;
      b.quad(px - 6, pz - 5, px + 6, pz + 5, CURB_HEIGHT + 0.025, MAT.texPaving);
      b.quad(px - 3.5, pz - 2, px + 3.5, pz + 2, CURB_HEIGHT + 0.06, MAT.water, COLORS.pool);
      const lx = horizontal ? 9 : 3;
      const lz = horizontal ? 3 : 9;
      for (const sgn of [-1, 1]) {
        b.prop('palm', cx + sgn * lx, CURB_HEIGHT, cz + sgn * lz, rng.range(0, TAU), rng.range(0.9, 1.25), 0);
      }
      // 房子一侧的车道停放位
      const side = rng.sign();
      out.parking.push({
        x: cx + (horizontal ? side * 9.5 : def.nx * 10.5),
        z: cz + (horizontal ? def.nz * 10.5 : side * 9.5),
        yaw: def.yaw,
        vehicle: rng.chance(0.5) ? 'sports' : null,
      });
    }
  }
}

// ---------------------------------------------------------------- 总入口

export function buildBlock(b: Build, area: Area, rng: Rng, out: AreaOutput, beachFront = false): void {
  // 特殊街区可能只追加部分内容，此时继续按普通街区类型建造
  if (area.special && buildSpecial(b, area, rng, out)) return;
  switch (area.kind) {
    case 'downtown':
      downtown(b, rng, area);
      break;
    case 'strip':
      strip(b, rng, area);
      break;
    case 'maple':
      maple(b, rng, area, out);
      break;
    case 'midtown':
      midtown(b, rng, area, out);
      break;
    case 'costa':
      costa(b, rng, area, out);
      break;
    case 'docks':
      docks(b, rng, area, out);
      break;
    case 'ocean':
      ocean(b, rng, area, out, beachFront);
      break;
    case 'pier':
      pier(b, rng, area);
      break;
    case 'palms':
      palms(b, rng, area, out);
      break;
    default:
      // park 由地标建造函数按整个超级街区处理
      break;
  }
}
