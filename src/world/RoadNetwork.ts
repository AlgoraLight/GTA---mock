import { BAY_COL, COLS, HALF_CORRIDOR, ORIGIN_X, ORIGIN_Z, PITCH, ROWS, gridX, gridZ } from './constants';
import { hasEdgeH, hasEdgeV, hasNode, isBridgeEdgeH } from './layout';
import { yawFromDir } from '@/core/math';

/**
 * 路网图：节点是路口，边是路段。供交通 AI、警察寻路、GPS 路线与生成点查询使用。
 *
 * 方向索引：0=东(+x) 1=西(−x) 2=南(+z) 3=北(−z)。
 * 靠右行驶：方向 d 的右侧是 (−dz, dx)。
 */
export const DIR_X = [1, -1, 0, 0] as const;
export const DIR_Z = [0, 0, 1, -1] as const;
export const DIR_YAW = [yawFromDir(1, 0), yawFromDir(-1, 0), yawFromDir(0, 1), yawFromDir(0, -1)] as const;
export const RIGHT_X = [0, 0, -1, 1] as const;
export const RIGHT_Z = [1, -1, 0, 0] as const;

export function dirIndex(dx: number, dz: number): number {
  return dx > 0 ? 0 : dx < 0 ? 1 : dz > 0 ? 2 : 3;
}

/** 相反方向 */
export function oppositeDir(d: number): number {
  return d ^ 1;
}

export type RoadAxis = 'ns' | 'ew';

/** 方向所在的道路走向：东西向或南北向 */
export function axisOfDir(d: number): RoadAxis {
  return d < 2 ? 'ew' : 'ns';
}

export type SignalColor = 'green' | 'yellow' | 'red';

/**
 * 信号灯：全城共用一个周期，先南北后东西，两个相位之间各有黄灯与全红。
 * 所有路口同步，行人过街的放行规则也由它推导。
 */
export const SIGNAL = { green: 10, yellow: 3, allRed: 1.5 } as const;
export const SIGNAL_CYCLE = (SIGNAL.green + SIGNAL.yellow + SIGNAL.allRed) * 2;
const SIGNAL_HALF = SIGNAL_CYCLE / 2;

export function signalColor(axis: RoadAxis, time: number): SignalColor {
  let t = time % SIGNAL_CYCLE;
  if (t < 0) t += SIGNAL_CYCLE;
  if (axis === 'ew') t = (t + SIGNAL_HALF) % SIGNAL_CYCLE;
  if (t < SIGNAL.green) return 'green';
  if (t < SIGNAL.green + SIGNAL.yellow) return 'yellow';
  return 'red';
}

export interface RoadNode {
  id: number;
  i: number;
  j: number;
  x: number;
  z: number;
  /** 相连路段的 id */
  edges: number[];
  /** 位于跨湾大桥上 */
  bridge: boolean;
}

export interface RoadEdge {
  id: number;
  a: number;
  b: number;
  kind: 'street' | 'bridge';
  /** 沿 x 方向（true）或 z 方向（false） */
  horizontal: boolean;
  length: number;
}

/** 道路中心线上离给定点最近的点 */
export interface RoadPoint {
  x: number;
  z: number;
  /** 沿道路走向的一个朝向（南北道路朝北，东西道路朝东） */
  yaw: number;
  axis: RoadAxis;
  dist: number;
}

export class RoadNetwork {
  readonly nodes: RoadNode[] = [];
  readonly edges: RoadEdge[] = [];
  /** (COLS+1)×(ROWS+1) 的路口索引，−1 表示不存在 */
  readonly nodeIndex: Int32Array;
  private readonly edgeLookup = new Map<number, number>();

  constructor() {
    this.nodeIndex = new Int32Array((COLS + 1) * (ROWS + 1)).fill(-1);
    for (let j = 0; j <= ROWS; j++) {
      for (let i = 0; i <= COLS; i++) {
        if (!hasNode(i, j)) continue;
        const id = this.nodes.length;
        this.nodeIndex[i * (ROWS + 1) + j] = id;
        this.nodes.push({ id, i, j, x: gridX(i), z: gridZ(j), edges: [], bridge: i === BAY_COL });
      }
    }
    // 只向东（0）、向南（2）连边，避免重复
    for (const node of this.nodes) {
      for (const d of [0, 2] as const) {
        const ni = node.i + DIR_X[d];
        const nj = node.j + DIR_Z[d];
        if (!hasNode(ni, nj)) continue;
        const other = this.nodeIndex[ni * (ROWS + 1) + nj];
        const bridge = d === 0 && isBridgeEdgeH(node.i, node.j);
        const id = this.edges.length;
        this.edges.push({
          id,
          a: node.id,
          b: other,
          kind: bridge ? 'bridge' : 'street',
          horizontal: d === 0,
          length: PITCH,
        });
        this.edgeLookup.set(edgeKey(node.id, other), id);
        node.edges.push(id);
        this.nodes[other].edges.push(id);
      }
    }
  }

  nodeAt(i: number, j: number): RoadNode | undefined {
    if (i < 0 || j < 0 || i > COLS || j > ROWS) return undefined;
    const id = this.nodeIndex[i * (ROWS + 1) + j];
    return id < 0 ? undefined : this.nodes[id];
  }

  edgeBetween(a: number, b: number): RoadEdge | undefined {
    const id = this.edgeLookup.get(edgeKey(a, b));
    return id === undefined ? undefined : this.edges[id];
  }

  /** 从节点 nodeId 沿方向 d 出发的路段 */
  edgeFrom(nodeId: number, d: number): RoadEdge | undefined {
    const node = this.nodes[nodeId];
    return this.edgeBetween(nodeId, this.nodeAt(node.i + DIR_X[d], node.j + DIR_Z[d])?.id ?? -1);
  }

  /** 路段的另一端 */
  otherEnd(edge: RoadEdge, nodeId: number): number {
    return edge.a === nodeId ? edge.b : edge.a;
  }

  /** 沿路段从 fromNode 前进时的方向索引 */
  directionOf(edge: RoadEdge, fromNode: number): number {
    const a = this.nodes[edge.a];
    const b = this.nodes[edge.b];
    const dx = b.i - a.i;
    const dz = b.j - a.j;
    return edge.a === fromNode ? dirIndex(dx, dz) : dirIndex(-dx, -dz);
  }

  degree(nodeId: number): number {
    return this.nodes[nodeId].edges.length;
  }

  /** 是否是有三个及以上出口的路口（设信号灯） */
  isJunction(nodeId: number): boolean {
    return this.nodes[nodeId].edges.length >= 3;
  }

  nearestNode(x: number, z: number, accept?: (node: RoadNode) => boolean): { node: RoadNode; dist: number } | null {
    let best: RoadNode | null = null;
    let bestDist = Infinity;
    for (const node of this.nodes) {
      if (accept && !accept(node)) continue;
      const dx = node.x - x;
      const dz = node.z - z;
      const d = dx * dx + dz * dz;
      if (d < bestDist) {
        bestDist = d;
        best = node;
      }
    }
    return best ? { node: best, dist: Math.sqrt(bestDist) } : null;
  }

  /** 找到离 (x, z) 最近的道路中心线上的点；周围没有道路时返回 false */
  snapToRoad(x: number, z: number, out: RoadPoint): boolean {
    const lx = x - ORIGIN_X;
    const lz = z - ORIGIN_Z;
    const ci = Math.round(lx / PITCH);
    const cj = Math.round(lz / PITCH);
    let best = Infinity;
    let found = false;

    for (let k = -1; k <= 1; k++) {
      const i = ci + k;
      if (i < 0 || i > COLS) continue;
      const dx = Math.abs(lx - i * PITCH);
      if (dx < best && this.lineCovers(true, i, lz)) {
        best = dx;
        out.x = gridX(i);
        out.z = z;
        out.yaw = DIR_YAW[3];
        out.axis = 'ns';
        found = true;
      }
      const j = cj + k;
      if (j < 0 || j > ROWS) continue;
      const dz = Math.abs(lz - j * PITCH);
      if (dz < best && this.lineCovers(false, j, lx)) {
        best = dz;
        out.x = x;
        out.z = gridZ(j);
        out.yaw = DIR_YAW[0];
        out.axis = 'ew';
        found = true;
      }
    }
    out.dist = best;
    return found;
  }

  /**
   * 网格线 index（竖直道路 i 或水平道路 j）在沿线的 offset 处是否被路口方块或路段覆盖。
   * vertical 为 true 时 index 是 i、offset 是 z 方向；否则 index 是 j、offset 是 x 方向。
   */
  private lineCovers(vertical: boolean, index: number, offset: number): boolean {
    const cell = Math.floor(offset / PITCH);
    const within = offset - cell * PITCH; // 0..PITCH
    if (within <= HALF_CORRIDOR) {
      return vertical ? hasNode(index, cell) : hasNode(cell, index);
    }
    if (PITCH - within <= HALF_CORRIDOR) {
      return vertical ? hasNode(index, cell + 1) : hasNode(cell + 1, index);
    }
    return vertical ? hasEdgeV(index, cell) : hasEdgeH(cell, index);
  }

  /** A* 最短路，返回节点 id 序列（含首尾）；不连通时返回 null */
  findPath(from: number, to: number): number[] | null {
    if (from === to) return [from];
    const n = this.nodes.length;
    const gScore = new Float64Array(n).fill(Infinity);
    const cameFrom = new Int32Array(n).fill(-1);
    const closed = new Uint8Array(n);
    const heap = new MinHeap();
    const goal = this.nodes[to];
    gScore[from] = 0;
    heap.push(from, 0);
    while (heap.size > 0) {
      const current = heap.pop();
      if (current === to) {
        const path = [to];
        let c = to;
        while (cameFrom[c] >= 0) {
          c = cameFrom[c];
          path.push(c);
        }
        path.reverse();
        return path;
      }
      if (closed[current]) continue;
      closed[current] = 1;
      const node = this.nodes[current];
      for (const edgeId of node.edges) {
        const next = this.otherEnd(this.edges[edgeId], current);
        if (closed[next]) continue;
        const tentative = gScore[current] + this.edges[edgeId].length;
        if (tentative >= gScore[next]) continue;
        gScore[next] = tentative;
        cameFrom[next] = current;
        const other = this.nodes[next];
        heap.push(next, tentative + Math.abs(other.x - goal.x) + Math.abs(other.z - goal.z));
      }
    }
    return null;
  }
}

function edgeKey(a: number, b: number): number {
  return a < b ? a * 4096 + b : b * 4096 + a;
}

/** 路网寻路用的最小二叉堆（节点数很少，不追求极致性能） */
class MinHeap {
  private ids: number[] = [];
  private costs: number[] = [];

  get size(): number {
    return this.ids.length;
  }

  push(id: number, cost: number): void {
    this.ids.push(id);
    this.costs.push(cost);
    let i = this.ids.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.costs[parent] <= this.costs[i]) break;
      this.swap(parent, i);
      i = parent;
    }
  }

  pop(): number {
    const top = this.ids[0];
    const lastId = this.ids.pop()!;
    const lastCost = this.costs.pop()!;
    if (this.ids.length > 0) {
      this.ids[0] = lastId;
      this.costs[0] = lastCost;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < this.ids.length && this.costs[l] < this.costs[m]) m = l;
        if (r < this.ids.length && this.costs[r] < this.costs[m]) m = r;
        if (m === i) break;
        this.swap(m, i);
        i = m;
      }
    }
    return top;
  }

  private swap(a: number, b: number): void {
    const id = this.ids[a];
    this.ids[a] = this.ids[b];
    this.ids[b] = id;
    const cost = this.costs[a];
    this.costs[a] = this.costs[b];
    this.costs[b] = cost;
  }
}
