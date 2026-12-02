import { describe, expect, it } from 'vitest';
import { BAY_COL, BRIDGE_ROWS, COLS, ROWS, gridX, gridZ } from '@/world/constants';
import { hasNode } from '@/world/layout';
import { canWalk, PedGraph } from '@/world/PedGraph';
import { DIR_X, DIR_Z, RIGHT_X, RIGHT_Z, RoadNetwork, SIGNAL_CYCLE, signalColor } from '@/world/RoadNetwork';

const net = new RoadNetwork();
const ped = new PedGraph(net);

function reachable(count: number, neighbors: (id: number) => number[], start: number): number {
  const seen = new Uint8Array(count);
  const stack = [start];
  seen[start] = 1;
  let n = 1;
  while (stack.length > 0) {
    const id = stack.pop()!;
    for (const next of neighbors(id)) {
      if (seen[next]) continue;
      seen[next] = 1;
      n++;
      stack.push(next);
    }
  }
  return n;
}

describe('RoadNetwork', () => {
  it('路口只在布局规则允许的位置存在', () => {
    expect(net.nodes).toHaveLength(net.nodeIndex.filter((v) => v >= 0).length);
    for (const node of net.nodes) expect(hasNode(node.i, node.j)).toBe(true);
    // 珊瑚湾中间一列只在桥所在行有路口
    for (const node of net.nodes.filter((n) => n.i === BAY_COL)) {
      expect(BRIDGE_ROWS).toContain(node.j);
      expect(node.bridge).toBe(true);
    }
    // 沙滩上没有路
    expect(net.nodes.some((n) => n.i > 14)).toBe(false);
    // 公园内部与港区堆场内部的路口被移除
    expect(net.nodeAt(3, 6)).toBeUndefined();
    expect(net.nodeAt(4, 6)).toBeUndefined();
    expect(net.nodeAt(8, 10)).toBeUndefined();
    expect(net.nodeAt(9, 11)).toBeUndefined();
    expect(net.nodeAt(3, 5)).toBeDefined();
  });

  it('路网连通：任意路口可达', () => {
    expect(reachable(net.nodes.length, (id) => net.nodes[id].edges.map((e) => net.otherEnd(net.edges[e], id)), 0)).toBe(net.nodes.length);
  });

  it('靠右行驶时，方向 d 的右侧与朝向约定一致', () => {
    // 朝北（d=3）右侧是东，朝东（d=0）右侧是南
    expect([RIGHT_X[3], RIGHT_Z[3]]).toEqual([1, 0]);
    expect([RIGHT_X[0], RIGHT_Z[0]]).toEqual([0, 1]);
    // 右向量 = 前向量绕 y 轴顺时针转 90°：(−dz, dx)
    for (let d = 0; d < 4; d++) {
      expect(RIGHT_X[d] + DIR_Z[d]).toBe(0);
      expect(RIGHT_Z[d] - DIR_X[d]).toBe(0);
    }
  });

  it('A* 给出的路径逐段相连且首尾正确', () => {
    const from = net.nodeAt(0, 0)!.id;
    const to = net.nodeAt(14, 11)!.id;
    const path = net.findPath(from, to)!;
    expect(path[0]).toBe(from);
    expect(path[path.length - 1]).toBe(to);
    for (let k = 0; k + 1 < path.length; k++) {
      expect(net.edgeBetween(path[k], path[k + 1])).toBeDefined();
    }
    // 到对岸必须经过桥
    expect(path.some((id) => net.nodes[id].bridge)).toBe(true);
    expect(net.findPath(from, from)).toEqual([from]);
  });

  it('信号灯两个相位互斥且周期固定', () => {
    for (let t = 0; t < SIGNAL_CYCLE; t += 0.25) {
      const ns = signalColor('ns', t);
      const ew = signalColor('ew', t);
      expect(ns === 'green' && ew === 'green').toBe(false);
      expect(signalColor('ns', t + SIGNAL_CYCLE * 7)).toBe(ns);
    }
    expect(signalColor('ns', 0)).toBe('green');
    expect(signalColor('ew', 0)).toBe('red');
    expect(signalColor('ns', 11)).toBe('yellow');
    expect(signalColor('ns', 14)).toBe('red');
    expect(signalColor('ew', 15)).toBe('green');
  });

  it('snapToRoad 吸附到最近的道路中心线', () => {
    const out = { x: 0, z: 0, yaw: 0, axis: 'ns' as const, dist: 0 };
    // 珊瑚湾里没有路：最近的道路在 60 米开外的岸上，调用方按 dist 判断是否可用
    expect(net.snapToRoad(gridX(BAY_COL), gridZ(5), out)).toBe(true);
    expect(out.dist).toBeGreaterThan(60);
    expect(net.snapToRoad(gridX(3) + 4, gridZ(4) + 20, out)).toBe(true);
    expect(out.dist).toBeCloseTo(4);
    expect(out.axis).toBe('ns');
    expect(out.x).toBeCloseTo(gridX(3));
  });
});

describe('PedGraph', () => {
  it('人行道网络连通：附加路径没有形成孤岛', () => {
    expect(ped.nodes.length).toBeGreaterThan(600);
    expect(ped.nodes.length).toBeLessThan(COLS * ROWS * 4 + 200);
    expect(reachable(ped.nodes.length, (id) => ped.nodes[id].edges.map((e) => ped.other(ped.edges[e], id)), 0)).toBe(ped.nodes.length);
  });

  it('每条边的两个端点互为邻居且长度为正', () => {
    for (const edge of ped.edges) {
      expect(ped.nodes[edge.a].edges).toContain(edge.id);
      expect(ped.nodes[edge.b].edges).toContain(edge.id);
      expect(edge.length).toBeGreaterThan(0.5);
    }
  });

  it('斑马线只在被穿过道路的车流停下时放行', () => {
    const cross = ped.edges.filter((e) => e.kind === 'cross' && e.signalized);
    expect(cross.length).toBeGreaterThan(200);
    const ew = cross.find((e) => e.roadAxis === 'ew')!;
    const ns = cross.find((e) => e.roadAxis === 'ns')!;
    // 南北绿灯时可以横穿东西向道路，反之亦然
    expect(canWalk(ew, 0)).toBe(true);
    expect(canWalk(ns, 0)).toBe(false);
    expect(canWalk(ew, 15)).toBe(false);
    expect(canWalk(ns, 15)).toBe(true);
    // 人行道与附加路径随时可走
    expect(canWalk(ped.edges.find((e) => e.kind === 'side')!, 0)).toBe(true);
  });
});
