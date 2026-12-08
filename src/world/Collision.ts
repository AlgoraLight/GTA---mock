/**
 * 静态碰撞世界：轴对齐包围盒（AABB）列表 + 均匀网格 broad-phase。
 * 城市布局全部轴对齐，AABB 足够；载具等有朝向的物体用 2D 的 OBB 对这些盒子做分离轴测试。
 */
export const COLLISION_TAG = {
  building: 1,
  wall: 2,
  railing: 4,
  prop: 8,
} as const;

export interface StaticBox {
  id: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  tag: number;
}

export interface RayHit {
  t: number;
  nx: number;
  ny: number;
  nz: number;
  box: StaticBox;
}

/** 圆形推出的结果：推出后的位置与法线 */
export interface PushOut {
  x: number;
  z: number;
  nx: number;
  nz: number;
}

const CELL = 20;

export class CollisionWorld {
  readonly boxes: StaticBox[] = [];
  private cells: StaticBox[][] = [];
  private stamps: Int32Array = new Int32Array(0);
  private stamp = 0;
  private originX = 0;
  private originZ = 0;
  private cols = 0;
  private rows = 0;
  private built = false;

  /** 登记一个盒子。y 范围用 [minY, maxY]。 */
  add(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number, tag: number = COLLISION_TAG.building): StaticBox {
    const box: StaticBox = {
      id: this.boxes.length,
      minX: Math.min(minX, maxX),
      minY,
      minZ: Math.min(minZ, maxZ),
      maxX: Math.max(minX, maxX),
      maxY,
      maxZ: Math.max(minZ, maxZ),
      tag,
    };
    this.boxes.push(box);
    this.built = false;
    return box;
  }

  /** 全部盒子登记完后建立网格 */
  build(minX: number, minZ: number, maxX: number, maxZ: number): void {
    this.originX = minX;
    this.originZ = minZ;
    this.cols = Math.max(1, Math.ceil((maxX - minX) / CELL));
    this.rows = Math.max(1, Math.ceil((maxZ - minZ) / CELL));
    this.cells = Array.from({ length: this.cols * this.rows }, () => []);
    this.stamps = new Int32Array(this.boxes.length);
    for (const box of this.boxes) {
      const [c0, r0, c1, r1] = this.boxRange(box);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) this.cells[r * this.cols + c].push(box);
      }
    }
    this.built = true;
  }

  private boxRange(box: StaticBox): [number, number, number, number] {
    const c0 = this.cellCoord(box.minX - this.originX);
    const c1 = this.cellCoord(box.maxX - this.originX);
    const r0 = this.cellCoord(box.minZ - this.originZ);
    const r1 = this.cellCoord(box.maxZ - this.originZ);
    return [c0, r0, c1, r1];
  }

  private cellCoord(v: number): number {
    return Math.max(0, Math.min(this.cols - 1, Math.floor(v / CELL)));
  }

  /** 查询与 XZ 矩形相交的盒子（按 id 去重），追加到 out 并返回 out */
  query(minX: number, minZ: number, maxX: number, maxZ: number, out: StaticBox[], tagMask = -1): StaticBox[] {
    out.length = 0;
    if (!this.built) return out;
    const stamp = ++this.stamp;
    const c0 = this.cellCoord(minX - this.originX);
    const c1 = this.cellCoord(maxX - this.originX);
    const r0 = this.cellCoord(minZ - this.originZ);
    const r1 = this.cellCoord(maxZ - this.originZ);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const cell = this.cells[r * this.cols + c];
        for (let k = 0; k < cell.length; k++) {
          const box = cell[k];
          if (this.stamps[box.id] === stamp) continue;
          this.stamps[box.id] = stamp;
          if ((box.tag & tagMask) === 0) continue;
          out.push(box);
        }
      }
    }
    return out;
  }

  /** XZ 矩形（带 y 范围）是否与任何盒子重叠 */
  overlaps(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number, tagMask = -1): boolean {
    if (!this.built) return false;
    const stamp = ++this.stamp;
    const c0 = this.cellCoord(minX - this.originX);
    const c1 = this.cellCoord(maxX - this.originX);
    const r0 = this.cellCoord(minZ - this.originZ);
    const r1 = this.cellCoord(maxZ - this.originZ);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const cell = this.cells[r * this.cols + c];
        for (let k = 0; k < cell.length; k++) {
          const box = cell[k];
          if (this.stamps[box.id] === stamp) continue;
          this.stamps[box.id] = stamp;
          if ((box.tag & tagMask) === 0) continue;
          if (
            box.minX < maxX &&
            box.maxX > minX &&
            box.minZ < maxZ &&
            box.maxZ > minZ &&
            box.minY < maxY &&
            box.maxY > minY
          ) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /** 点（带 y）是否在任何盒子内 */
  pointInside(x: number, y: number, z: number, tagMask = -1): boolean {
    return this.overlaps(x, y, z, x, y, z, tagMask);
  }

  /**
   * 把一个圆（XZ）从与它相交的盒子上推出去。只考虑 y 范围与 [yMin, yMax] 重叠的盒子。
   * 返回是否发生了推出，结果写入 out。
   */
  resolveCircle(x: number, z: number, radius: number, yMin: number, yMax: number, out: PushOut): boolean {
    out.x = x;
    out.z = z;
    out.nx = 0;
    out.nz = 0;
    if (!this.built) return false;
    // 两轮迭代足以处理角落处同时顶到两个盒子的情况
    for (let pass = 0; pass < 2; pass++) {
      const boxes = this.query(out.x - radius, out.z - radius, out.x + radius, out.z + radius, this.scratch);
      let moved = false;
      for (let k = 0; k < boxes.length; k++) {
        const box = boxes[k];
        if (box.minY >= yMax || box.maxY <= yMin) continue;
        const cx = Math.max(box.minX, Math.min(out.x, box.maxX));
        const cz = Math.max(box.minZ, Math.min(out.z, box.maxZ));
        let dx = out.x - cx;
        let dz = out.z - cz;
        const distSq = dx * dx + dz * dz;
        if (distSq >= radius * radius) continue;
        if (distSq > 1e-8) {
          const dist = Math.sqrt(distSq);
          dx /= dist;
          dz /= dist;
          const push = radius - dist;
          out.x += dx * push;
          out.z += dz * push;
          out.nx = dx;
          out.nz = dz;
        } else {
          // 圆心在盒子内部：沿最薄的方向推出
          const left = out.x - box.minX + radius;
          const right = box.maxX - out.x + radius;
          const up = out.z - box.minZ + radius;
          const down = box.maxZ - out.z + radius;
          const min = Math.min(left, right, up, down);
          if (min === left) {
            out.x = box.minX - radius;
            out.nx = -1;
            out.nz = 0;
          } else if (min === right) {
            out.x = box.maxX + radius;
            out.nx = 1;
            out.nz = 0;
          } else if (min === up) {
            out.z = box.minZ - radius;
            out.nx = 0;
            out.nz = -1;
          } else {
            out.z = box.maxZ + radius;
            out.nx = 0;
            out.nz = 1;
          }
        }
        moved = true;
      }
      if (!moved) break;
    }
    return out.nx !== 0 || out.nz !== 0;
  }

  /**
   * 线段求交（射线步进网格）。方向向量的长度决定最大距离。
   * 返回最近的命中，没有则返回 null。
   */
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tagMask = -1): RayHit | null {
    if (!this.built) return null;
    const length = Math.hypot(dx, dy, dz);
    if (length < 1e-6) return null;
    const invLen = 1 / length;
    const ndx = dx * invLen;
    const ndy = dy * invLen;
    const ndz = dz * invLen;

    const stamp = ++this.stamp;
    let best: RayHit | null = null;
    let bestT = length;

    // 2D 网格步进（XZ 平面）。起点落在网格之外（或者坐标无效）时直接算没有命中：取格子之前要检查，否则读到的是不存在的格子
    let cx = this.cellCoord(ox - this.originX);
    let cz = this.cellCoord(oz - this.originZ);
    if (!(cx >= 0 && cx < this.cols && cz >= 0 && cz < this.rows)) return null;
    const stepX = ndx > 0 ? 1 : ndx < 0 ? -1 : 0;
    const stepZ = ndz > 0 ? 1 : ndz < 0 ? -1 : 0;
    const invDx = ndx !== 0 ? 1 / Math.abs(ndx) : Infinity;
    const invDz = ndz !== 0 ? 1 / Math.abs(ndz) : Infinity;
    const xBoundary = (cx + (stepX > 0 ? 1 : 0)) * CELL + this.originX;
    const zBoundary = (cz + (stepZ > 0 ? 1 : 0)) * CELL + this.originZ;
    let tMaxX = ndx !== 0 ? Math.abs(xBoundary - ox) * invDx : Infinity;
    let tMaxZ = ndz !== 0 ? Math.abs(zBoundary - oz) * invDz : Infinity;
    const tDeltaX = ndx !== 0 ? CELL * invDx : Infinity;
    const tDeltaZ = ndz !== 0 ? CELL * invDz : Infinity;

    for (let guard = 0; guard < 512; guard++) {
      const cell = this.cells[cz * this.cols + cx];
      for (let k = 0; k < cell.length; k++) {
        const box = cell[k];
        if (this.stamps[box.id] === stamp) continue;
        this.stamps[box.id] = stamp;
        if ((box.tag & tagMask) === 0) continue;
        const hit = this.slabTest(box, ox, oy, oz, ndx, ndy, ndz);
        if (hit && hit.t < bestT) {
          bestT = hit.t;
          best = hit;
        }
      }
      if (tMaxX > bestT && tMaxZ > bestT) break;
      if (tMaxX < tMaxZ) {
        cx += stepX;
        if (cx < 0 || cx >= this.cols) break;
        tMaxX += tDeltaX;
      } else {
        cz += stepZ;
        if (cz < 0 || cz >= this.rows) break;
        tMaxZ += tDeltaZ;
      }
    }
    return best;
  }

  /** 射线与单个盒子的 slab 测试 */
  private slabTest(box: StaticBox, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): RayHit | null {
    let tmin = 0;
    let tmax = Infinity;
    let nx = 0;
    let ny = 0;
    let nz = 0;

    // x 轴
    if (Math.abs(dx) < 1e-9) {
      if (ox < box.minX || ox > box.maxX) return null;
    } else {
      const inv = 1 / dx;
      let t1 = (box.minX - ox) * inv;
      let t2 = (box.maxX - ox) * inv;
      let sign = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        sign = 1;
      }
      if (t1 > tmin) {
        tmin = t1;
        nx = sign;
        ny = 0;
        nz = 0;
      }
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return null;
    }
    // y 轴
    if (Math.abs(dy) < 1e-9) {
      if (oy < box.minY || oy > box.maxY) return null;
    } else {
      const inv = 1 / dy;
      let t1 = (box.minY - oy) * inv;
      let t2 = (box.maxY - oy) * inv;
      let sign = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        sign = 1;
      }
      if (t1 > tmin) {
        tmin = t1;
        nx = 0;
        ny = sign;
        nz = 0;
      }
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return null;
    }
    // z 轴
    if (Math.abs(dz) < 1e-9) {
      if (oz < box.minZ || oz > box.maxZ) return null;
    } else {
      const inv = 1 / dz;
      let t1 = (box.minZ - oz) * inv;
      let t2 = (box.maxZ - oz) * inv;
      let sign = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        sign = 1;
      }
      if (t1 > tmin) {
        tmin = t1;
        nx = 0;
        ny = 0;
        nz = sign;
      }
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return null;
    }
    // 起点在盒子内部时 tmin === 0，视为命中（法线朝上）
    if (tmin === 0 && nx === 0 && ny === 0 && nz === 0) ny = 1;
    return { t: tmin, nx, ny, nz, box };
  }

  private readonly scratch: StaticBox[] = [];
}
