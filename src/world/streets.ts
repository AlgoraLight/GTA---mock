import { TAU } from '@/core/math';
import { Rng } from '@/core/Rng';
import { Build } from './Build';
import { COLS, CURB_HEIGHT, HALF_CORRIDOR, ROWS } from './constants';
import { blockKindOf } from './layout';
import { COLORS } from './palettes';
import { DIR_X, DIR_YAW, DIR_Z, RIGHT_X, RIGHT_Z, RoadNetwork, axisOfDir } from './RoadNetwork';
import type { SignalHead } from './types';

/** 这些街区类型旁边的街道种行道树 */
const GREEN_KINDS: ReadonlySet<string> = new Set(['maple', 'costa', 'park', 'ocean', 'palms', 'pier']);

const LAMP_OFFSET = 7.75;
const TREE_OFFSET = 9.2;
const TRASH_OFFSET = 9.7;

function isGreen(c: number, r: number): boolean {
  if (c < 0 || r < 0 || c >= COLS || r >= ROWS) return false;
  return GREEN_KINDS.has(blockKindOf(c, r));
}

/**
 * 沿道路布置路灯、行道树、消防栓等街道设施，并在有信号灯的路口生成灯头。
 * 桥面上的灯杆由大桥的建造函数负责。
 */
export function furnishStreets(b: Build, net: RoadNetwork, rng: Rng): SignalHead[] {
  for (const edge of net.edges) {
    if (edge.kind === 'bridge') continue;
    const a = net.nodes[edge.a];
    const c = net.nodes[edge.b];
    const along = edge.horizontal
      ? { x0: Math.min(a.x, c.x) + HALF_CORRIDOR, x1: Math.max(a.x, c.x) - HALF_CORRIDOR, at: a.z, green: isGreen(a.i, a.j - 1) || isGreen(a.i, a.j) }
      : { x0: Math.min(a.z, c.z) + HALF_CORRIDOR, x1: Math.max(a.z, c.z) - HALF_CORRIDOR, at: a.x, green: isGreen(a.i - 1, a.j) || isGreen(a.i, a.j) };
    // 路灯：每段三盏，两侧交错；悬臂朝向车行道（模型的悬臂在局部 −Z 方向）
    const lamps: [number, number][] = [
      [8, -1],
      [30, 1],
      [52, -1],
    ];
    for (const [t, side] of lamps) {
      const yaw = edge.horizontal ? (side < 0 ? Math.PI : 0) : side < 0 ? -Math.PI / 2 : Math.PI / 2;
      place(edge.horizontal, along.x0 + t, along.at, side * LAMP_OFFSET, (x, z) => b.prop('lamp', x, CURB_HEIGHT, z, yaw, 1, 0));
    }
    if (along.green) {
      for (const t of [18, 41]) {
        for (const side of [-1, 1]) {
          place(edge.horizontal, along.x0 + t + rng.range(-2, 2), along.at, side * TREE_OFFSET, (x, z) =>
            b.prop('tree', x, CURB_HEIGHT, z, rng.range(0, TAU), rng.range(0.8, 1.15), rng.int(0, 5)),
          );
        }
      }
    }
    // 小件街道设施
    const side = rng.sign();
    if (rng.chance(0.55)) {
      place(edge.horizontal, along.x0 + rng.range(4, 56), along.at, side * 8.1, (x, z) => b.prop('hydrant', x, CURB_HEIGHT, z, 0, 1, 0));
    }
    if (rng.chance(0.6)) {
      place(edge.horizontal, along.x0 + rng.range(4, 56), along.at, -side * TRASH_OFFSET, (x, z) => b.prop('trash', x, CURB_HEIGHT, z, rng.range(0, TAU), 1, 0));
    }
    if (rng.chance(0.35)) {
      place(edge.horizontal, along.x0 + rng.range(4, 56), along.at, side * 9.9, (x, z) => b.prop('mailbox', x, CURB_HEIGHT, z, 0, 1, 0));
    }
  }

  // 信号灯：每个有信号灯的路口，对每条进入该路口的车道放一个灯头，位于来车方向的右前方街角
  const signals: SignalHead[] = [];
  for (const node of net.nodes) {
    if (node.bridge || !net.isJunction(node.id)) continue;
    for (const edgeId of node.edges) {
      const d = net.directionOf(net.edges[edgeId], node.id);
      const nx = DIR_X[d];
      const nz = DIR_Z[d];
      const px = node.x + nx * 9.2 - RIGHT_X[d] * 9.2;
      const pz = node.z + nz * 9.2 - RIGHT_Z[d] * 9.2;
      const yaw = DIR_YAW[d];
      b.boxC(px, CURB_HEIGHT, pz, 0.3, 5.4, 0.3, COLORS.metalDark);
      b.boxC(px + nx * 0.32, CURB_HEIGHT + 3.45, pz + nz * 0.32, 0.62, 1.8, 0.42, COLORS.black, 0, yaw);
      signals.push({ x: px + nx * 0.56, y: CURB_HEIGHT + 4.35, z: pz + nz * 0.56, yaw, axis: axisOfDir(d) === 'ns' ? 0 : 1 });
    }
  }
  return signals;
}

/** 把沿路位置 t、横向偏移 offset 换算成世界坐标：水平路段 t 沿 x、offset 沿 z；竖直路段反之 */
function place(horizontal: boolean, t: number, at: number, offset: number, emit: (x: number, z: number) => void): void {
  if (horizontal) emit(t, at + offset);
  else emit(at + offset, t);
}
