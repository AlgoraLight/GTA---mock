import { WALK_CENTER } from './constants';
import { hasEdgeH, hasEdgeV } from './layout';
import { RoadNetwork, signalColor, type RoadAxis } from './RoadNetwork';

/**
 * 人行道网络：节点是路口四个角上的人行道中线交点，边是沿街区一侧的人行道与跨路的斑马线。
 * 行人沿它游走；公园小径、海滨木道、栈桥等额外路径由城市生成器追加。
 */

export type PedEdgeKind = 'side' | 'cross' | 'path';

export interface PedNode {
  id: number;
  x: number;
  z: number;
  edges: number[];
}

export interface PedEdge {
  id: number;
  a: number;
  b: number;
  kind: PedEdgeKind;
  /** 斑马线穿过的道路走向；决定放行相位 */
  roadAxis: RoadAxis | null;
  /** 所在路口是否有信号灯；没有则行人自行观察来车 */
  signalized: boolean;
  length: number;
}

export class PedGraph {
  readonly nodes: PedNode[] = [];
  readonly edges: PedEdge[] = [];
  private readonly cornerIds = new Map<number, number>();
  /** 附加路径（公园、海滨、栈桥）的节点 id 集合 */
  readonly pathNodes = new Set<number>();
  /** 被附加路径拆分过的人行道边数量，测试用来确认路径确实接入了主图 */
  splitCount = 0;

  constructor(net: RoadNetwork) {
    for (const node of net.nodes) {
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) this.getCorner(node, sx, sz);
      }
    }

    for (const edge of net.edges) {
      const a = net.nodes[edge.a];
      const b = net.nodes[edge.b];
      if (edge.horizontal) {
        // 沿街两侧的人行道
        this.link(this.cornerId(a, 1, -1), this.cornerId(b, -1, -1), 'side', null, false);
        this.link(this.cornerId(a, 1, 1), this.cornerId(b, -1, 1), 'side', null, false);
        // 两端跨越本条东西向道路的斑马线
        const signalA = net.isJunction(a.id);
        const signalB = net.isJunction(b.id);
        this.link(this.cornerId(a, 1, -1), this.cornerId(a, 1, 1), 'cross', 'ew', signalA);
        this.link(this.cornerId(b, -1, -1), this.cornerId(b, -1, 1), 'cross', 'ew', signalB);
      } else {
        this.link(this.cornerId(a, -1, 1), this.cornerId(b, -1, -1), 'side', null, false);
        this.link(this.cornerId(a, 1, 1), this.cornerId(b, 1, -1), 'side', null, false);
        const signalA = net.isJunction(a.id);
        const signalB = net.isJunction(b.id);
        this.link(this.cornerId(a, -1, 1), this.cornerId(a, 1, 1), 'cross', 'ns', signalA);
        this.link(this.cornerId(b, -1, -1), this.cornerId(b, 1, -1), 'cross', 'ns', signalB);
      }
    }
  }

  /** 归一化角的键：sx、sz 各取 −1、0、1 */
  private cornerKey(i: number, j: number, sx: number, sz: number): number {
    return ((i + 1) * 16 + (j + 1)) * 16 + (sx + 1) * 4 + (sz + 1);
  }

  /**
   * 把路口的几何角 (sx, sz) 换算成实际节点使用的归一化角。
   * 某一侧没有道路时，另一条路的人行道从路口直通过去，两侧共用落在路口中线上的同一个节点
   * （坐标分量取 0）；两侧都没有道路则这个角不存在，返回 null。
   * 直路上没有支路的路口、T 字路口、桥中间的过路路口都靠它保持人行道连续。
   */
  private normalize(node: { i: number; j: number }, sx: number, sz: number): [number, number] | null {
    const hasH = hasEdgeH(node.i + (sx > 0 ? 0 : -1), node.j);
    const hasV = hasEdgeV(node.i, node.j + (sz > 0 ? 0 : -1));
    if (!hasH && !hasV) return null;
    return [hasV ? sx : 0, hasH ? sz : 0];
  }

  /** 路口 node 的 (sx, sz) 角上的人行道节点 id；不存在返回 −1 */
  private getCorner(node: { i: number; j: number; x: number; z: number }, sx: number, sz: number): number {
    const corner = this.normalize(node, sx, sz);
    if (!corner) return -1;
    const key = this.cornerKey(node.i, node.j, corner[0], corner[1]);
    let id = this.cornerIds.get(key);
    if (id === undefined) {
      id = this.nodes.length;
      this.nodes.push({ id, x: node.x + corner[0] * WALK_CENTER, z: node.z + corner[1] * WALK_CENTER, edges: [] });
      this.cornerIds.set(key, id);
    }
    return id;
  }

  private cornerId(node: { i: number; j: number }, sx: number, sz: number): number {
    const corner = this.normalize(node, sx, sz);
    if (!corner) return -1;
    return this.cornerIds.get(this.cornerKey(node.i, node.j, corner[0], corner[1])) ?? -1;
  }

  private link(a: number, b: number, kind: PedEdgeKind, roadAxis: RoadAxis | null, signalized: boolean): void {
    if (a < 0 || b < 0 || a === b) return;
    const linked = this.nodes[a].edges.some((id) => {
      const edge = this.edges[id];
      return (edge.a === a ? edge.b : edge.a) === b;
    });
    if (linked) return;
    const na = this.nodes[a];
    const nb = this.nodes[b];
    const id = this.edges.length;
    this.edges.push({ id, a, b, kind, roadAxis, signalized, length: Math.hypot(nb.x - na.x, nb.z - na.z) });
    na.edges.push(id);
    nb.edges.push(id);
  }

  /**
   * 追加一条附加路径（公园小径、海滨木道、栈桥等）。
   * 路径点若离既有人行道节点足够近则直接接入；若落在某条人行道边的中间则把那条边拆成两段，
   * 以此保证整张图连通——否则行人永远走不进公园。
   */
  addPath(points: readonly (readonly [number, number])[], closed = false, snapDistance = 6): void {
    if (points.length < 2) return;
    const ids: number[] = points.map(([x, z]) => this.addNode(x, z, snapDistance));
    for (let k = 0; k < ids.length - 1; k++) this.link(ids[k], ids[k + 1], 'path', null, false);
    if (closed) this.link(ids[ids.length - 1], ids[0], 'path', null, false);
  }

  private addNode(x: number, z: number, snapDistance: number): number {
    const near = this.nearest(x, z, snapDistance);
    if (near) return near.id;

    const splitDistance = 2.5;
    for (const edge of this.edges) {
      if (edge.kind === 'path') continue;
      const a = this.nodes[edge.a];
      const b = this.nodes[edge.b];
      const ex = b.x - a.x;
      const ez = b.z - a.z;
      const lenSq = ex * ex + ez * ez;
      const t = lenSq > 0 ? ((x - a.x) * ex + (z - a.z) * ez) / lenSq : 0;
      if (t <= 0.02 || t >= 0.98) continue;
      const px = a.x + ex * t - x;
      const pz = a.z + ez * t - z;
      if (px * px + pz * pz > splitDistance * splitDistance) continue;

      // 原边改成 a–新节点，再新建一条 新节点–b 继承原边的属性
      const id = this.nodes.length;
      this.nodes.push({ id, x, z, edges: [] });
      this.pathNodes.add(id);
      const restId = this.edges.length;
      this.edges.push({ ...edge, id: restId, a: id, b: edge.b, length: Math.hypot(b.x - x, b.z - z) });
      b.edges = b.edges.map((e) => (e === edge.id ? restId : e));
      edge.b = id;
      edge.length = Math.hypot(x - a.x, z - a.z);
      this.nodes[id].edges.push(edge.id, restId);
      this.splitCount++;
      return id;
    }

    const id = this.nodes.length;
    this.nodes.push({ id, x, z, edges: [] });
    this.pathNodes.add(id);
    return id;
  }

  nearest(x: number, z: number, maxDist: number = Infinity): PedNode | null {
    let best: PedNode | null = null;
    let bestDist = maxDist * maxDist;
    for (const node of this.nodes) {
      const dx = node.x - x;
      const dz = node.z - z;
      const d = dx * dx + dz * dz;
      if (d < bestDist) {
        bestDist = d;
        best = node;
      }
    }
    return best;
  }

  /** 边的另一端 */
  other(edge: PedEdge, nodeId: number): number {
    return edge.a === nodeId ? edge.b : edge.a;
  }
}

/** 行人此刻能否开始走过这条边 */
export function canWalk(edge: PedEdge, time: number): boolean {
  if (edge.kind !== 'cross') return true;
  if (!edge.signalized) return true;
  // 穿过某走向的道路，要等该走向的车流停下（红灯）
  return signalColor(edge.roadAxis ?? 'ns', time) === 'red';
}
