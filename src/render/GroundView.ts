import * as THREE from 'three';
import {
  BAY_WEST_ROAD,
  BEACH_ROAD_COL,
  CURB_HEIGHT,
  HALF_CORRIDOR,
  HALF_ROAD,
  ISLAND_WEST_ROAD,
  PITCH,
  ROWS,
  SAND_HEIGHT,
  gridX,
  gridZ,
} from '@/world/constants';
import { zoneProfile } from '@/world/ground';
import { BAY_WATER, LAND_RECTS, hasEdgeH, hasEdgeV } from '@/world/layout';
import { MAT, type CityData, type ElevatedZone } from '@/world/types';
import { GeoBatch, PRIM, type Vec2, type Vec3 } from './GeoBatch';
import type { StaticMaterials } from './materials';

/**
 * 地面层：道路、路口、人行道、路缘、桥面、沙滩、滨湾步道与护岸。
 * 全部合并成不到十个大网格。贴图坐标取自世界坐标，相邻面片的贴图自然连续。
 * 约定 y 的分层：路面 0.02、人行道与街区路缘高 0.17、沙滩 0.10。
 */

const WHITE = 0xffffff;
const ROAD_Y = 0.02;
const WALK_Y = CURB_HEIGHT + ROAD_Y;
const CURB_COLOR = 0xb4ada0;
const UP: Vec3 = [0, 1, 0];
const SAND_TILE = 4;
const WALK_TILE = 3.5;

type Mouth = 'east' | 'west' | 'south' | 'north';

/** 路口进口带上一点 (px, pz) 的斑马线贴图坐标；路口中心在 (cx, cz) */
function mouthUv(mouth: Mouth, px: number, pz: number, cx: number, cz: number): Vec2 {
  const dx = px - cx;
  const dz = pz - cz;
  switch (mouth) {
    case 'east':
      return [(dx - 7) / 3.5, (dz + 7) / 14];
    case 'west':
      return [(-dx - 7) / 3.5, (-dz + 7) / 14];
    case 'south':
      return [(dz - 7) / 3.5, (7 - dx) / 14];
    default:
      return [(-dz - 7) / 3.5, (dx + 7) / 14];
  }
}

/** 贴地四边形的四个角（逆时针不重要，GeoBatch 会按期望法线自动校正） */
function groundQuad(batch: GeoBatch, x0: number, z0: number, x1: number, z1: number, y: number, color = WHITE, tile = 0): void {
  if (tile > 0) {
    batch.addGroundQuad(x0, z0, x1, z1, y, color, tile);
    return;
  }
  batch.addQuad([x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1], [0, 0], [1, 0], [1, 1], [0, 1], color, UP);
}

function addMesh(group: THREE.Group, batch: GeoBatch, material: THREE.Material, name: string, cast = false, receive = true): void {
  const geometry = batch.build();
  if (!geometry) return;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  group.add(mesh);
}

export function buildGround(city: CityData, materials: StaticMaterials): THREE.Group {
  const group = new THREE.Group();
  group.name = 'ground';
  const net = city.roadNetwork;
  const road = new GeoBatch();
  const asphalt = new GeoBatch();
  const crosswalk = new GeoBatch();
  const walk = new GeoBatch();
  const solid = new GeoBatch();
  const sand = new GeoBatch();
  const paving = new GeoBatch();

  const bridgeZone = (z: number): ElevatedZone | undefined => city.elevated.find((e) => e.id.startsWith('bridge') && e.z === z);
  const profileOf = (zone: ElevatedZone | undefined, x: number): number => (zone ? zoneProfile(x, zone.x0, zone.x1, zone.rampLength, zone.endRampLength) : 1);

  // ---------------------------------------------------------------- 路段（不含两端的路口方块）
  for (const edge of net.edges) {
    const a = net.nodes[edge.a];
    const c = net.nodes[edge.b];
    const zone = edge.kind === 'bridge' ? bridgeZone(a.z) : undefined;
    const step = zone ? 2.5 : PITCH;
    if (edge.horizontal) {
      const x0 = Math.min(a.x, c.x) + HALF_CORRIDOR;
      const x1 = Math.max(a.x, c.x) - HALF_CORRIDOR;
      const z = a.z;
      for (let xa = x0; xa < x1 - 0.01; xa += step) {
        const xb = Math.min(xa + step, x1);
        const sa = profileOf(zone, xa);
        const sb = profileOf(zone, xb);
        const ra = (zone?.height ?? 0) * sa + ROAD_Y;
        const rb = (zone?.height ?? 0) * sb + ROAD_Y;
        const va = (xa - x0) / 14;
        const vb = (xb - x0) / 14;
        road.addQuad(
          [xa, ra, z - HALF_ROAD],
          [xa, ra, z + HALF_ROAD],
          [xb, rb, z + HALF_ROAD],
          [xb, rb, z - HALF_ROAD],
          [0, va],
          [1, va],
          [1, vb],
          [0, vb],
          WHITE,
          UP,
        );
        for (const side of [-1, 1]) {
          const inner = z + side * HALF_ROAD;
          const outer = z + side * HALF_CORRIDOR;
          const wa = ra + CURB_HEIGHT * sa;
          const wb = rb + CURB_HEIGHT * sb;
          walk.addQuad(
            [xa, wa, outer],
            [xa, wa, inner],
            [xb, wb, inner],
            [xb, wb, outer],
            [xa / WALK_TILE, -outer / WALK_TILE],
            [xa / WALK_TILE, -inner / WALK_TILE],
            [xb / WALK_TILE, -inner / WALK_TILE],
            [xb / WALK_TILE, -outer / WALK_TILE],
            WHITE,
            UP,
          );
          // 路缘立面朝向车行道
          solid.addQuad([xa, ra, inner], [xb, rb, inner], [xb, wb, inner], [xa, wa, inner], [0, 0], [1, 0], [1, 1], [0, 1], CURB_COLOR, [0, 0, -side]);
        }
      }
    } else {
      const z0 = Math.min(a.z, c.z) + HALF_CORRIDOR;
      const z1 = Math.max(a.z, c.z) - HALF_CORRIDOR;
      const x = a.x;
      for (let za = z0; za < z1 - 0.01; za += step) {
        const zb = Math.min(za + step, z1);
        const sa = profileOf(zone, za);
        const sb = profileOf(zone, zb);
        const ra = (zone?.height ?? 0) * sa + ROAD_Y;
        const rb = (zone?.height ?? 0) * sb + ROAD_Y;
        const va = (za - z0) / 14;
        const vb = (zb - z0) / 14;
        road.addQuad(
          [x - HALF_ROAD, ra, za],
          [x + HALF_ROAD, ra, za],
          [x + HALF_ROAD, rb, zb],
          [x - HALF_ROAD, rb, zb],
          [0, va],
          [1, va],
          [1, vb],
          [0, vb],
          WHITE,
          UP,
        );
        for (const side of [-1, 1]) {
          const inner = x + side * HALF_ROAD;
          const outer = x + side * HALF_CORRIDOR;
          const wa = ra + CURB_HEIGHT * sa;
          const wb = rb + CURB_HEIGHT * sb;
          walk.addQuad(
            [outer, wa, za],
            [inner, wa, za],
            [inner, wb, zb],
            [outer, wb, zb],
            [outer / WALK_TILE, -za / WALK_TILE],
            [inner / WALK_TILE, -za / WALK_TILE],
            [inner / WALK_TILE, -zb / WALK_TILE],
            [outer / WALK_TILE, -zb / WALK_TILE],
            WHITE,
            UP,
          );
          solid.addQuad([inner, ra, za], [inner, rb, zb], [inner, wb, zb], [inner, wa, za], [0, 0], [1, 0], [1, 1], [0, 1], CURB_COLOR, [-side, 0, 0]);
        }
      }
    }
  }

  // ---------------------------------------------------------------- 路口方块：中央路面 + 四条进口带 + 四个转角
  for (const node of net.nodes) {
    const zone = node.bridge ? bridgeZone(node.z) : undefined;
    const roadY = (zone?.height ?? 0) + ROAD_Y;
    const topY = (zone?.height ?? 0) + WALK_Y;
    const { x, z, i, j } = node;
    asphalt.addGroundQuad(x - HALF_ROAD, z - HALF_ROAD, x + HALF_ROAD, z + HALF_ROAD, roadY, WHITE, 14);

    const strip = (mouth: Mouth, x0: number, z0: number, x1: number, z1: number): void => {
      crosswalk.addQuad(
        [x0, roadY, z0],
        [x1, roadY, z0],
        [x1, roadY, z1],
        [x0, roadY, z1],
        mouthUv(mouth, x0, z0, x, z),
        mouthUv(mouth, x1, z0, x, z),
        mouthUv(mouth, x1, z1, x, z),
        mouthUv(mouth, x0, z1, x, z),
        WHITE,
        UP,
      );
    };
    const hasEast = hasEdgeH(i, j);
    const hasWest = hasEdgeH(i - 1, j);
    const hasSouth = hasEdgeV(i, j);
    const hasNorth = hasEdgeV(i, j - 1);
    const h = HALF_CORRIDOR;
    const r = HALF_ROAD;
    if (hasEast) strip('east', x + r, z - r, x + h, z + r);
    else groundQuad(walk, x + r, z - r, x + h, z + r, topY, WHITE, WALK_TILE);
    if (hasWest) strip('west', x - h, z - r, x - r, z + r);
    else groundQuad(walk, x - h, z - r, x - r, z + r, topY, WHITE, WALK_TILE);
    if (hasSouth) strip('south', x - r, z + r, x + r, z + h);
    else groundQuad(walk, x - r, z + r, x + r, z + h, topY, WHITE, WALK_TILE);
    if (hasNorth) strip('north', x - r, z - h, x + r, z - r);
    else groundQuad(walk, x - r, z - h, x + r, z - r, topY, WHITE, WALK_TILE);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        groundQuad(walk, x + (sx < 0 ? -h : r), z + (sz < 0 ? -h : r), x + (sx < 0 ? -r : h), z + (sz < 0 ? -r : h), topY, WHITE, WALK_TILE);
      }
    }

    // 路缘：相邻两格一高一低的地方立一面
    const isRoad = (cx: -1 | 0 | 1, cz: -1 | 0 | 1): boolean => {
      if (cx === 0 && cz === 0) return true;
      if (cz === 0) return hasEdgeH(i + (cx > 0 ? 0 : -1), j);
      if (cx === 0) return hasEdgeV(i, j + (cz > 0 ? 0 : -1));
      return false;
    };
    const span = (c: -1 | 0 | 1): [number, number] => (c < 0 ? [-h, -r] : c > 0 ? [r, h] : [-r, r]);
    const curb = (x0: number, z0: number, x1: number, z1: number, want: Vec3): void => {
      solid.addQuad([x0, roadY - ROAD_Y, z0], [x1, roadY - ROAD_Y, z1], [x1, topY - ROAD_Y, z1], [x0, topY - ROAD_Y, z0], [0, 0], [1, 0], [1, 1], [0, 1], CURB_COLOR, want);
    };
    const cells: (-1 | 0 | 1)[] = [-1, 0, 1];
    for (const cx of cells) {
      for (const [near, far, line] of [
        [-1, 0, -r],
        [0, 1, r],
      ] as const) {
        const a = isRoad(cx, near);
        const b = isRoad(cx, far);
        if (a === b) continue;
        const [xa, xb] = span(cx);
        curb(x + xa, z + line, x + xb, z + line, a ? [0, 0, -1] : [0, 0, 1]);
      }
    }
    for (const cz of cells) {
      for (const [near, far, line] of [
        [-1, 0, -r],
        [0, 1, r],
      ] as const) {
        const a = isRoad(near, cz);
        const b = isRoad(far, cz);
        if (a === b) continue;
        const [za, zb] = span(cz);
        curb(x + line, z + za, x + line, z + zb, a ? [-1, 0, 0] : [1, 0, 0]);
      }
    }
  }

  // ---------------------------------------------------------------- 桥面板与桥墩上方的板体
  for (const zone of city.elevated) {
    if (!zone.id.startsWith('bridge')) continue;
    for (let xa = zone.x0; xa < zone.x1 - 0.01; xa += 4) {
      const xb = Math.min(xa + 4, zone.x1);
      const ya = zone.height * zoneProfile(xa, zone.x0, zone.x1, zone.rampLength, zone.endRampLength);
      const yb = zone.height * zoneProfile(xb, zone.x0, zone.x1, zone.rampLength, zone.endRampLength);
      // 桥面板：顶面比路面略低，从侧面和下面看是一块有厚度的板
      solid.add(PRIM.box, (xa + xb) / 2, (ya + yb) / 2 - 0.96, zone.z, xb - xa + 0.02, 0.9, HALF_CORRIDOR * 2, 0xb9b2a4);
    }
  }

  // ---------------------------------------------------------------- 陆地：沙滩、滨湾步道、护岸、岸坡
  const [mainland, island] = LAND_RECTS;
  const north = gridZ(0) - HALF_CORRIDOR;
  const south = gridZ(ROWS) + HALF_CORRIDOR;
  // 大陆：北侧、西侧、南侧的沙地，以及东侧的滨湾步道
  sand.addGroundQuad(mainland.x0, mainland.z0, BAY_WATER.x0, north, SAND_HEIGHT, WHITE, SAND_TILE);
  sand.addGroundQuad(mainland.x0, south, BAY_WATER.x0, mainland.z1, SAND_HEIGHT, WHITE, SAND_TILE);
  sand.addGroundQuad(mainland.x0, north, gridX(0) - HALF_CORRIDOR, south, SAND_HEIGHT, WHITE, SAND_TILE);
  paving.addGroundQuad(gridX(BAY_WEST_ROAD) + HALF_CORRIDOR, north, BAY_WATER.x0, south, WALK_Y, WHITE, 4);
  // 屏障岛：北侧、南侧的沙地，西侧的滨湾步道，东侧的沙滩
  sand.addGroundQuad(BAY_WATER.x1, island.z0, island.x1, north, SAND_HEIGHT, WHITE, SAND_TILE);
  sand.addGroundQuad(BAY_WATER.x1, south, island.x1, island.z1, SAND_HEIGHT, WHITE, SAND_TILE);
  paving.addGroundQuad(BAY_WATER.x1, north, gridX(ISLAND_WEST_ROAD) - HALF_CORRIDOR, south, WALK_Y, WHITE, 4);
  sand.addGroundQuad(gridX(BEACH_ROAD_COL) + HALF_CORRIDOR, north, island.x1, south, SAND_HEIGHT, WHITE, SAND_TILE);

  // 每块陆地下面垫一层土色，遮住任何缝隙
  for (const rect of LAND_RECTS) solid.addGroundQuad(rect.x0, rect.z0, rect.x1, rect.z1, -0.06, 0x8f7f63);

  // 岸坡：从沙地边缘 (ax, az)–(bx, bz) 向外偏移 (ox, oz) 后倾斜着没入水下
  const slope = 9;
  const under = -2.2;
  const shore = (ax: number, az: number, bx: number, bz: number, ox: number, oz: number): void => {
    sand.addQuad([ax, SAND_HEIGHT - 0.01, az], [bx, SAND_HEIGHT - 0.01, bz], [bx + ox, under, bz + oz], [ax + ox, under, az + oz], [0, 1], [1, 1], [1, 0], [0, 0], 0xcdbb90, UP);
  };
  shore(mainland.x0, mainland.z0, BAY_WATER.x0, mainland.z0, 0, -slope);
  shore(mainland.x0, mainland.z1, BAY_WATER.x0, mainland.z1, 0, slope);
  shore(mainland.x0, mainland.z0 - slope, mainland.x0, mainland.z1 + slope, -slope, 0);
  shore(island.x0, island.z0, island.x1, island.z0, 0, -slope);
  shore(island.x0, island.z1, island.x1, island.z1, 0, slope);
  shore(island.x1, island.z0 - slope, island.x1, island.z1 + slope, slope, 0);
  // 珊瑚湾两侧的护岸墙
  const wall = 0xa8a294;
  solid.addQuad([BAY_WATER.x0, under, mainland.z0], [BAY_WATER.x0, under, mainland.z1], [BAY_WATER.x0, SAND_HEIGHT, mainland.z1], [BAY_WATER.x0, SAND_HEIGHT, mainland.z0], [0, 0], [1, 0], [1, 1], [0, 1], wall, [1, 0, 0]);
  solid.addQuad([BAY_WATER.x0, SAND_HEIGHT, north], [BAY_WATER.x0, SAND_HEIGHT, south], [BAY_WATER.x0, WALK_Y, south], [BAY_WATER.x0, WALK_Y, north], [0, 0], [1, 0], [1, 1], [0, 1], wall, [1, 0, 0]);
  solid.addQuad([BAY_WATER.x1, under, island.z0], [BAY_WATER.x1, under, island.z1], [BAY_WATER.x1, SAND_HEIGHT, island.z1], [BAY_WATER.x1, SAND_HEIGHT, island.z0], [0, 0], [1, 0], [1, 1], [0, 1], wall, [-1, 0, 0]);
  solid.addQuad([BAY_WATER.x1, SAND_HEIGHT, north], [BAY_WATER.x1, SAND_HEIGHT, south], [BAY_WATER.x1, WALK_Y, south], [BAY_WATER.x1, WALK_Y, north], [0, 0], [1, 0], [1, 1], [0, 1], wall, [-1, 0, 0]);

  addMesh(group, road, materials.road, 'road');
  addMesh(group, asphalt, materials.asphalt, 'intersection-asphalt');
  addMesh(group, crosswalk, materials.crosswalk, 'crosswalks');
  addMesh(group, walk, materials.sidewalk, 'sidewalks');
  addMesh(group, solid, materials.matte, 'curbs-and-walls');
  addMesh(group, sand, materials.grounds.get(MAT.texSand)!, 'sand');
  addMesh(group, paving, materials.grounds.get(MAT.texConcrete)!, 'promenades');
  return group;
}
