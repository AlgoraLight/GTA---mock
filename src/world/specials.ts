import { TAU } from '@/core/math';
import { Rng } from '@/core/Rng';
import { SIGN_ID } from '@/data/signs';
import { Build } from './Build';
import { acUnits, bench, containerStack, decoHotel, fountain, parkingLot, parapet, scatterTrees, warehouse, type Area, type AreaOutput } from './buildings';
import { HALF_CORRIDOR, CURB_HEIGHT, LANE_OUTER, WALK_CENTER } from './constants';
import { COLORS, PALETTE, shade } from './palettes';
import { FACADE, MAT } from './types';

/**
 * 有固定用途的街区：地标、市政建筑、商店与任务地点。
 * 返回 true 表示该街区已完全由这里建成；返回 false 表示只追加了少量内容，其余交给普通街区建造函数。
 */
export function buildSpecial(b: Build, a: Area, rng: Rng, out: AreaOutput): boolean {
  switch (a.special) {
    case 'plaza':
      plaza(b, rng, a);
      return true;
    case 'cityhall':
      cityhall(b, rng, a);
      return true;
    case 'bank':
      bank(b, rng, a, out);
      return true;
    case 'tower':
      meridianTower(b, a);
      return true;
    case 'casino':
      casino(b, rng, a);
      return true;
    case 'clubSol':
      club(b, rng, a, out, true);
      return true;
    case 'clubCuervo':
      club(b, rng, a, out, false);
      return true;
    case 'hospital':
      hospital(b, rng, a, out);
      return true;
    case 'police':
      police(b, rng, a, out);
      return true;
    case 'safehouse':
      safehouse(b, rng, a, out);
      return true;
    case 'garage':
      garage(b, rng, a, out);
      return true;
    case 'gunshop':
      gunshop(b, rng, a, out);
      return true;
    case 'spray':
      spray(b, rng, a, out);
      return true;
    case 'lockup':
      lockup(b, rng, a, out);
      return true;
    case 'gangHangout':
      gangHangout(b, rng, a, out);
      return true;
    case 'taxiStand':
      taxiStand(b, rng, a, out);
      return true;
    case 'arcade':
      arcade(b, rng, a, out);
      return false;
    default:
      return false;
  }
}

/** 支撑屋顶大牌的支架 */
function signFrame(b: Build, x: number, z: number, y: number, yaw: number, width: number, height: number): void {
  for (const t of [-width / 2 + 1, 0, width / 2 - 1]) {
    b.boxC(x + Math.cos(yaw) * t, y, z - Math.sin(yaw) * t, 0.25, 1.4 + height, 0.25, COLORS.metalDark, MAT.matte, yaw);
  }
}

/** 市民广场：喷泉、树阵、旗杆 */
function plaza(b: Build, rng: Rng, a: Area): void {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texPaving);
  fountain(b, a.cx, a.cz);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) {
          b.prop('tree', a.cx + sx * (14 + i * 6), CURB_HEIGHT, a.cz + sz * (14 + j * 6), rng.range(0, TAU), rng.range(0.9, 1.2), rng.int(0, 5));
        }
      }
      bench(b, a.cx + sx * 10.5, a.cz + sz * 4, sx > 0 ? Math.PI : 0);
    }
  }
  for (let k = -1; k <= 1; k++) {
    b.boxC(a.x1 - 5, CURB_HEIGHT, a.cz + k * 4.5, 0.18, 13, 0.18, COLORS.steel);
  }
}

/** 市政厅：西侧柱廊、山花与铜绿穹顶，正立面朝向一路之隔的市民广场 */
function cityhall(b: Build, rng: Rng, a: Area): void {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texPaving);
  const x0 = a.x0 + 7;
  const z0 = a.z0 + 15;
  const x1 = a.x1 - 3;
  const z1 = a.z1 - 15;
  const cz = (z0 + z1) / 2;
  const stone = 0xd9cfbd;
  const light = 0xe8e0cf;
  b.facade(x0, z0, x1, z1, CURB_HEIGHT, 15, stone, FACADE.office, true);
  parapet(b, x0, z0, x1, z1, 15, shade(stone, 0.85));

  const columns = 7;
  for (let k = 0; k < columns; k++) {
    const z = z0 + 3 + (k * (z1 - z0 - 6)) / (columns - 1);
    b.boxC(x0 - 2.4, CURB_HEIGHT + 0.4, z, 1, 11.8, 1, light);
  }
  b.box(x0 - 4.5, z0 - 1.5, x0, z1 + 1.5, CURB_HEIGHT, CURB_HEIGHT + 0.4, 0xcfc6b4);
  b.box(x0 - 4.5, z0 - 1.5, x0 + 0.5, z1 + 1.5, CURB_HEIGHT + 12.2, CURB_HEIGHT + 14.5, light);
  b.prism(x0 - 2, CURB_HEIGHT + 14.5, cz, 5.5, 2.6, z1 - z0 + 3, light, Math.PI / 2);

  const cx = (x0 + x1) / 2 + 4;
  b.cylinder(cx, CURB_HEIGHT + 14.5, cz, 11, 4.5, 0xcfc6b4);
  b.dome(cx, CURB_HEIGHT + 19, cz, 11, 6, 0x7fa89a);
  b.boxC(cx, CURB_HEIGHT + 25, cz, 0.5, 3.5, 0.5, COLORS.steel);
  b.sign(x0 - 4.6, CURB_HEIGHT + 13.3, cz, Math.PI / 2, 14, 1.8, SIGN_ID.cityhall, 0xffffff);
  acUnits(b, rng, cx, cz, CURB_HEIGHT + 14.5, 14, 8);
}

/** 银行：花岗岩主体 + 南侧柱廊。任务「银行大劫案」的接应点在南侧车道上。 */
function bank(b: Build, rng: Rng, a: Area, out: AreaOutput): void {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texPaving);
  const x0 = a.x0 + 10;
  const z0 = a.z0 + 12;
  const x1 = a.x1 - 10;
  const z1 = a.z1 - 14;
  const cx = (x0 + x1) / 2;
  const granite = 0xb9ab98;
  const trim = 0xcabfae;
  b.facade(x0, z0, x1, z1, CURB_HEIGHT, 26, granite, FACADE.office, true);
  parapet(b, x0, z0, x1, z1, 26, shade(granite, 0.85));
  for (let k = 0; k < 6; k++) {
    const x = x0 + 4 + (k * (x1 - x0 - 8)) / 5;
    b.boxC(x, CURB_HEIGHT + 0.5, z1 + 2.6, 1.1, 12, 1.1, trim);
  }
  b.box(x0 - 1, z1, x1 + 1, z1 + 5, CURB_HEIGHT, CURB_HEIGHT + 0.5, trim);
  b.box(x0 - 1.5, z1, x1 + 1.5, z1 + 5.5, CURB_HEIGHT + 12.5, CURB_HEIGHT + 15, trim);
  b.sign(cx, CURB_HEIGHT + 17.5, z1 + 0.2, Math.PI, 16, 2.4, SIGN_ID.bank, 0xffd23f);
  acUnits(b, rng, cx, (z0 + z1) / 2, CURB_HEIGHT + 26, 16, 16);
  out.places.push({ id: 'bank', kind: 'bank', x: cx, z: a.z1 + HALF_CORRIDOR + LANE_OUTER, yaw: Math.PI, radius: 5 });
}

/** 子午线高塔：全城最高建筑，四级收分的玻璃塔身 + 冠顶灯箱与尖塔 */
function meridianTower(b: Build, a: Area): void {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texPaving);
  const { cx, cz } = a;
  b.facadeC(cx, cz, 50, 50, CURB_HEIGHT, 10, 0xb9b2a6, FACADE.shop, true);
  b.facadeC(cx, cz, 34, 34, 10, 90, 0x9fb4c8, FACADE.glass);
  b.facadeC(cx, cz, 27, 27, 90, 165, 0xa8c0cf, FACADE.glass);
  b.facadeC(cx, cz, 19, 19, 165, 215, 0xb5c4d2, FACADE.glass);
  b.boxC(cx, 215, cz, 12, 16, 12, 0x9fe8ff, MAT.glow);
  b.boxC(cx, 231, cz, 1.4, 21, 1.4, COLORS.steel);
  b.boxC(cx, 251, cz, 2, 2, 2, 0xff2020, MAT.glow);
  b.sign(cx, 176, cz + 17.2, Math.PI, 20, 4, SIGN_ID.meridian, 0x22e0ff);
  b.sign(cx - 17.2, 176, cz, Math.PI / 2, 20, 4, SIGN_ID.meridian, 0x22e0ff);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      b.prop('tree', cx + sx * 26, CURB_HEIGHT, cz + sz * 26, 0, 1.1, 2);
    }
  }
}

function casino(b: Build, rng: Rng, a: Area): void {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texPaving);
  const x0 = a.x0 + 8;
  const z0 = a.z0 + 10;
  const x1 = a.x1 - 8;
  const z1 = a.z1 - 10;
  const cx = (x0 + x1) / 2;
  const gold = 0xe3c98a;
  b.facade(x0, z0, x1, z1, CURB_HEIGHT, 24, gold, FACADE.shop, true);
  parapet(b, x0, z0, x1, z1, CURB_HEIGHT + 24, 0x9c8455);
  b.boxC(cx, CURB_HEIGHT + 22, z1 + 0.15, x1 - x0 - 2, 0.5, 0.25, 0xffd23f, MAT.glow);
  // 拐角处的招牌塔，朝南、朝东各一块
  b.boxC(a.x1 - 5, CURB_HEIGHT, a.z1 - 5, 3, 31, 3, 0x3f3a5c);
  b.solid(a.x1 - 6.5, a.z1 - 6.5, a.x1 - 3.5, a.z1 - 3.5, 0, CURB_HEIGHT + 31);
  b.boxC(a.x1 - 5, CURB_HEIGHT + 31, a.z1 - 5, 1, 3, 1, 0xffd23f, MAT.glow);
  b.sign(a.x1 - 5, CURB_HEIGHT + 25, a.z1 - 3.3, Math.PI, 16, 3.6, SIGN_ID.casinoOro, 0xffd23f);
  signFrame(b, a.x1 - 5, a.z1 - 3.3, CURB_HEIGHT + 23.2, Math.PI, 16, 3.6);
  b.sign(a.x1 - 3.3, CURB_HEIGHT + 25, a.z1 - 5, -Math.PI / 2, 16, 3.6, SIGN_ID.casinoOro, 0xffd23f);
  signFrame(b, a.x1 - 3.3, a.z1 - 5, CURB_HEIGHT + 23.2, -Math.PI / 2, 16, 3.6);
  acUnits(b, rng, cx, (z0 + z1) / 2, CURB_HEIGHT + 24, 20, 16);
}

/** 夜店：入口雨棚、檐口灯带与屋顶大牌。sol 为 Club Sol（任务给予者），否则为 Club Cuervo */
function club(b: Build, rng: Rng, a: Area, out: AreaOutput, sol: boolean): void {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texPaving);
  const x0 = a.x0 + 6;
  const z0 = a.z0 + 10;
  const x1 = a.x1 - 6;
  const z1 = a.z1 - 14;
  const cx = (x0 + x1) / 2;
  const color = sol ? 0xf0e0c0 : 0x3f3a5c;
  const neon = sol ? 0xff4fa3 : 0xb96bff;
  const top = CURB_HEIGHT + (sol ? 14 : 17);
  b.facade(x0, z0, x1, z1, CURB_HEIGHT, top, color, FACADE.shop, true);
  parapet(b, x0, z0, x1, z1, top, shade(color, 0.72));
  for (const y of [3.9, top - 1.2]) {
    b.boxC(cx, CURB_HEIGHT + y, z1 + 0.15, x1 - x0 - 3, 0.25, 0.2, neon, MAT.glow);
  }
  b.boxC(cx, CURB_HEIGHT + 4.3, z1 + 3, 16, 0.3, 6, shade(color, 0.7));
  for (const t of [-7, 7]) b.boxC(cx + t, CURB_HEIGHT, z1 + 5.5, 0.3, 4.3, 0.3, COLORS.metalDark);
  const width = Math.min(28, x1 - x0 - 6);
  b.sign(cx, top + 5, z1 - 0.6, Math.PI, width, 5, sol ? SIGN_ID.clubSol : SIGN_ID.clubCuervo, neon);
  signFrame(b, cx, z1 - 0.6, top + 0.7, Math.PI, width, 5);
  const id = sol ? 'clubSol' : 'clubCuervo';
  out.places.push({ id, kind: 'club', x: cx, z: a.z1 + WALK_CENTER, yaw: 0, radius: 1.6 });
}

/** 医院：白色主楼、入口雨棚与红十字。被浪费后在这里重生。 */
function hospital(b: Build, rng: Rng, a: Area, out: AreaOutput): void {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texPaving);
  const x0 = a.x0 + 5;
  const z0 = a.z0 + 4;
  const x1 = a.x1 - 5;
  const z1 = a.z0 + 36;
  const cx = (x0 + x1) / 2;
  b.facade(x0, z0, x1, z1, CURB_HEIGHT, 26, COLORS.white, FACADE.office, true);
  parapet(b, x0, z0, x1, z1, CURB_HEIGHT + 26, 0xd8d8d4);
  acUnits(b, rng, cx, (z0 + z1) / 2, CURB_HEIGHT + 26, 24, 12);
  b.boxC(cx, CURB_HEIGHT + 4.5, z1 + 3, 18, 0.35, 6, 0xd9e4ec);
  for (const t of [-8, 8]) b.boxC(cx + t, CURB_HEIGHT, z1 + 5.6, 0.35, 4.5, 0.35, COLORS.white);
  b.boxC(cx - 13, CURB_HEIGHT + 18, z1 + 0.15, 1.6, 5, 0.3, 0xff2a2a, MAT.glow);
  b.boxC(cx - 13, CURB_HEIGHT + 19.7, z1 + 0.15, 5, 1.6, 0.3, 0xff2a2a, MAT.glow);
  b.sign(cx + 6, CURB_HEIGHT + 19.8, z1 + 0.2, Math.PI, 16, 2.6, SIGN_ID.hospital, 0xffffff);
  // 东南角的停车场与急救车位
  parkingLot(b, rng, x0 + 16, z1 + 5, a.x1 - 4, a.z1 - 3, out, 0.5, 1);
  for (let k = 0; k < 2; k++) {
    out.parking.push({ x: x0 + 4 + k * 4, z: z1 + 8.5, yaw: Math.PI, vehicle: 'van' });
  }
  out.places.push({ id: 'hospital', kind: 'hospital', x: cx, z: a.z1 + WALK_CENTER, yaw: 0, radius: 2 });
}

/** 警察总局：被捕后在这里重生，旁边车场停着可以偷的警车 */
function police(b: Build, rng: Rng, a: Area, out: AreaOutput): void {
  const x0 = a.x0 + 4;
  const z0 = a.z0 + 4;
  const x1 = a.x1 - 24;
  const z1 = a.z1 - 4;
  const cx = (x0 + x1) / 2;
  const color = 0x8f9db3;
  b.quad(x0 - 4, z0 - 4, x1 + 2, z1 + 4, CURB_HEIGHT + 0.01, MAT.texPaving);
  b.facade(x0, z0, x1, z1, CURB_HEIGHT, 17, color, FACADE.office, true);
  parapet(b, x0, z0, x1, z1, CURB_HEIGHT + 17, shade(color, 0.8));
  acUnits(b, rng, cx, (z0 + z1) / 2, CURB_HEIGHT + 17, 12, 20);
  b.boxC(cx, CURB_HEIGHT + 4.2, z1 + 2.6, 12, 0.3, 5, 0x5a6b8a);
  b.sign(cx, CURB_HEIGHT + 14, z1 + 0.2, Math.PI, 13, 2.2, SIGN_ID.police, 0x4d7bff);
  b.sign(x1 + 0.2, CURB_HEIGHT + 13, a.cz, -Math.PI / 2, 13, 2.2, SIGN_ID.police, 0x4d7bff);
  // 东侧警车停车场
  const lotX0 = x1 + 4;
  b.quad(lotX0, a.z0 + 5, a.x1 - 3, a.z1 - 5, CURB_HEIGHT + 0.012, MAT.texAsphalt);
  for (let k = 0; k < 3; k++) {
    const z = a.cz - 9 + k * 7;
    b.box(lotX0 + 1, z - 3.2, lotX0 + 1.1, z + 3.2, CURB_HEIGHT + 0.02, CURB_HEIGHT + 0.035, 0xe8e8e0);
    out.parking.push({ x: lotX0 + 6.5, z, yaw: 0, vehicle: 'police' });
  }
  out.places.push({ id: 'police', kind: 'police', x: cx, z: a.z1 + WALK_CENTER, yaw: 0, radius: 2 });
}

/** 安全屋：存档、回血、推进时间的地点 */
function safehouse(b: Build, rng: Rng, a: Area, out: AreaOutput): void {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texGrass);
  const cx = a.cx - 2;
  const cz = a.cz - 6;
  b.facade(cx - 9, cz - 6, cx + 9, cz + 6, CURB_HEIGHT, CURB_HEIGHT + 6.6, 0xf2e9d8, FACADE.house, true);
  b.prism(cx, CURB_HEIGHT + 6.6, cz, 13.6, 2.8, 20, 0x5c5f66, Math.PI / 2);
  b.box(cx + 11, cz - 3.5, cx + 17, cz + 3.5, CURB_HEIGHT, CURB_HEIGHT + 3, 0xe6e0d4);
  b.solid(cx + 11, cz - 3.5, cx + 17, cz + 3.5, 0, CURB_HEIGHT + 3);
  b.boxC(cx + 14, CURB_HEIGHT, cz + 3.56, 5, 2.3, 0.12, COLORS.white);
  b.quad(cx + 11.2, cz + 3.5, cx + 16.8, a.z1, CURB_HEIGHT + 0.02, MAT.texConcrete);
  b.quad(cx - 1.5, cz + 6, cx + 1.5, a.z1, CURB_HEIGHT + 0.02, MAT.texPaving);
  // 院子里不种树的位置：房子本身，以及门口正前方的走道——玩家就从门口出生，镜头不能被树冠挡住
  scatterTrees(b, rng, a.x0 + 3, a.z0 + 3, a.x1 - 3, a.z1 - 3, 3, (x, z) => (Math.abs(x - cx) < 20 && Math.abs(z - cz) < 9) || (Math.abs(x - cx) < 7 && z > cz + 6 && z < cz + 26));
  out.places.push({ id: 'safehouse', kind: 'safehouse', x: cx, z: cz + 9, yaw: 0, radius: 1.6 });
}

/** 德克斯的修车厂：任务给予者，也是送车任务的交付点 */
function garage(b: Build, rng: Rng, a: Area, out: AreaOutput): void {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texAsphalt);
  const x0 = a.x0 + 6;
  const z0 = a.z0 + 8;
  const x1 = a.x1 - 6;
  const z1 = a.z0 + 28;
  const cx = (x0 + x1) / 2;
  const top = CURB_HEIGHT + 8;
  b.facade(x0, z0, x1, z1, CURB_HEIGHT, top, 0xb7bdc3, FACADE.warehouse, true);
  for (let k = 0; k < 2; k++) {
    b.boxC(x0 + 13 + k * 22, CURB_HEIGHT, z1 + 0.12, 9, 5.6, 0.2, 0x565c62);
  }
  b.sign(cx, top + 3.4, z1 - 0.5, Math.PI, 18, 3.4, SIGN_ID.garage, 0xffd23f);
  signFrame(b, cx, z1 - 0.5, top + 0.3, Math.PI, 18, 3.4);
  // 前院的待修车位
  out.parking.push({ x: a.x0 + 7, z: a.z1 - 7, yaw: Math.PI / 2, vehicle: rng.chance(0.7) ? 'sedan' : null });
  out.parking.push({ x: a.x0 + 7, z: a.z1 - 12.5, yaw: Math.PI / 2, vehicle: rng.chance(0.7) ? 'compact' : null });
  out.parking.push({ x: a.x1 - 7, z: a.z1 - 7, yaw: -Math.PI / 2, vehicle: rng.chance(0.7) ? 'van' : null });
  out.places.push({ id: 'garage', kind: 'garage', x: cx, z: a.z1 + HALF_CORRIDOR + LANE_OUTER, yaw: Math.PI, radius: 5 });
  out.places.push({ id: 'garage-door', kind: 'garage', x: cx, z: z1 + 4, yaw: Math.PI, radius: 3 });
}

function gunshop(b: Build, rng: Rng, a: Area, out: AreaOutput): void {
  const x0 = a.cx - 9;
  const z0 = a.cz - 8;
  const x1 = a.cx + 9;
  const z1 = a.cz + 8;
  const top = CURB_HEIGHT + 6;
  const color = 0x6b5b4b;
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texAsphalt);
  b.facade(x0, z0, x1, z1, CURB_HEIGHT, top, color, FACADE.shop, true);
  parapet(b, x0, z0, x1, z1, top, shade(color, 0.75));
  b.sign(a.cx, top + 3.4, z1 - 0.4, Math.PI, 15, 3, SIGN_ID.gunshop, 0xff7a1a);
  signFrame(b, a.cx, z1 - 0.4, top + 0.7, Math.PI, 15, 3);
  b.boxC(a.cx, top + 1.2, z1 + 0.15, 12, 0.25, 0.2, 0xff7a1a, MAT.glow);
  const id = a.c0 >= 12 ? 'gunshop-ocean' : 'gunshop-midtown';
  out.places.push({ id, kind: 'gunshop', x: a.cx, z: z1 + 3.2, yaw: 0, radius: 1.6 });
  // 店侧的停车位
  const side = a.c0 >= 12 ? a.x0 + 3 : a.x1 - 3;
  for (let k = 0; k < 3; k++) {
    out.parking.push({ x: side, z: a.cz - 6 + k * 5.5, yaw: Math.PI / 2, vehicle: rng.chance(0.6) ? null : 'sedan' });
  }
}

/** 喷漆店：开车进入门前标记即可消星、修车、换漆 */
function spray(b: Build, rng: Rng, a: Area, out: AreaOutput): void {
  const cx = a.cx;
  const z0 = a.cz - 10;
  const z1 = a.cz + 4;
  const top = CURB_HEIGHT + 6.2;
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texAsphalt);
  b.facade(cx - 9, z0, cx + 9, z1, CURB_HEIGHT, top, 0xd9c7a7, FACADE.blank, true);
  parapet(b, cx - 9, z0, cx + 9, z1, top, 0xb8a789);
  b.boxC(cx, CURB_HEIGHT, z1 + 0.1, 9, 4.6, 0.3, COLORS.black);
  b.sign(cx, top + 2.6, z1 - 0.4, Math.PI, 16, 2.8, SIGN_ID.spray, 0x22e0ff);
  signFrame(b, cx, z1 - 0.4, top + 0.7, Math.PI, 16, 2.8);
  b.quad(cx - 6, z1, cx + 6, a.z1, CURB_HEIGHT + 0.02, MAT.texConcrete);
  const id = a.c0 >= 12 ? 'spray-palms' : 'spray-midtown';
  out.places.push({ id, kind: 'spray', x: cx, z: a.z1 + HALF_CORRIDOR + 4.5, yaw: 0, radius: 4.5 });
}

/** 仓库（任务「银行大劫案」的还车点） */
function lockup(b: Build, rng: Rng, a: Area, out: AreaOutput): void {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texAsphalt);
  warehouse(b, rng, a.x0 + 5, a.z0 + 5, a.x1 - 5, a.z1 - 24, 'south');
  containerStack(b, rng, a.x0 + 11, a.z1 - 9, true);
  containerStack(b, rng, a.x1 - 12, a.z1 - 9, true);
  out.places.push({ id: 'lockup', kind: 'lockup', x: a.cx, z: a.z1 - 11, yaw: Math.PI, radius: 5 });
}

/** 毒蛇帮的地盘：空地、破楼与涂鸦矮墙，站着帮派成员 */
function gangHangout(b: Build, rng: Rng, a: Area, out: AreaOutput): void {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.012, MAT.texAsphalt);
  const x0 = a.cx - 9;
  const z0 = a.z0 + 6;
  const x1 = a.cx + 9;
  const z1 = a.z0 + 24;
  b.facade(x0, z0, x1, z1, CURB_HEIGHT, CURB_HEIGHT + 6.4, 0xc9a27e, FACADE.house, true);
  parapet(b, x0, z0, x1, z1, CURB_HEIGHT + 6.4, 0x8f7a62);
  for (let k = 0; k < 5; k++) {
    const sx = a.x0 + 4 + k * 10.5;
    b.box(sx, a.z1 - 1, sx + 9, a.z1 - 0.75, CURB_HEIGHT, CURB_HEIGHT + 2.2, rng.pick(PALETTE.costa));
  }
  b.solid(a.x0 + 4, a.z1 - 1, a.x1 - 4, a.z1 - 0.75, 0, CURB_HEIGHT + 2.2);
  for (let k = 0; k < 5; k++) {
    out.spawns.push({
      x: a.cx + rng.range(-14, 14),
      z: a.cz + rng.range(4, 18),
      yaw: rng.range(0, TAU),
      role: 'gang',
      group: 'vipers',
    });
  }
  out.places.push({ id: 'gangHangout', kind: 'gangHangout', x: a.cx, z: a.cz + 12, yaw: 0, radius: 6 });
}

/** 出租车排队处：酒店西侧的四辆出租车与顶棚 */
function taxiStand(b: Build, rng: Rng, a: Area, out: AreaOutput): void {
  b.quad(a.x0, a.z0, a.x1, a.z1, CURB_HEIGHT + 0.01, MAT.texPaving);
  const half = a.h / 2;
  for (let k = 0; k < 2; k++) {
    const z0 = a.z0 + k * half + 3;
    const z1 = z0 + half - 6;
    decoHotel(b, rng, a.x0 + 19, z0, a.x0 + 45, z1, 'east', rng.pick([1, 2, 3, 4, 5, 6, 7, 8]));
  }
  b.quad(a.x0 + 2, a.z0 + 4, a.x0 + 9, a.z1 - 4, CURB_HEIGHT + 0.02, MAT.texConcrete);
  b.box(a.x0 + 2.5, a.cz - 15, a.x0 + 8.5, a.cz + 15, CURB_HEIGHT + 4.2, CURB_HEIGHT + 4.5, 0xf7e6a2);
  for (const z of [a.cz - 14, a.cz, a.cz + 14]) b.boxC(a.x0 + 7.5, CURB_HEIGHT, z, 0.25, 4.2, 0.25, COLORS.metalDark);
  b.sign(a.x0 + 5, CURB_HEIGHT + 5.6, a.cz, Math.PI / 2, 5, 1.8, SIGN_ID.taxi, 0xffd23f);
  for (let k = 0; k < 4; k++) {
    out.parking.push({ x: a.x0 + 5.2, z: a.cz - 10.5 + k * 6.5, yaw: 0, vehicle: 'taxi' });
  }
  out.places.push({ id: 'taxiStand', kind: 'taxiStand', x: a.x0 + 5.2, z: a.cz, yaw: 0, radius: 3 });
}

/** 栈桥区的大型游戏厅 */
function arcade(b: Build, rng: Rng, a: Area, out: AreaOutput): void {
  const x0 = a.x0 + 6;
  const z0 = a.z0 + 12;
  const x1 = a.x1 - 6;
  const z1 = a.z1 - 12;
  const cx = (x0 + x1) / 2;
  const top = CURB_HEIGHT + 11;
  const color = 0x118ab2;
  b.facade(x0, z0, x1, z1, CURB_HEIGHT, top, color, FACADE.shop, true);
  parapet(b, x0, z0, x1, z1, top, shade(color, 0.75));
  for (const y of [5, 7.6, top - 1]) {
    b.boxC(cx, CURB_HEIGHT + y, z1 + 0.15, x1 - x0 - 4, 0.3, 0.2, 0x22e0ff, MAT.glow);
  }
  b.sign(cx, top + 3.8, z1 - 0.5, Math.PI, 24, 4, SIGN_ID.arcade, 0x7dff5e);
  signFrame(b, cx, z1 - 0.5, top + 0.7, Math.PI, 24, 4);
  acUnits(b, rng, cx, (z0 + z1) / 2, top, 16, 10);
}
