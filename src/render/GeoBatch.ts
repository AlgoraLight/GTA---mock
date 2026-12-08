import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * 几何合批：把大量小图元各自变换、着色后合并成一个大 BufferGeometry。
 * 静态城市全靠它把上万个图元压成十几个 draw call。
 *
 * 单位图元的约定：尺寸为 1、底面在 y = 0；统一转成非索引（于是每个面有独立的法线，呈低多边形的硬边效果），
 * 并都带 position / normal / uv / color 四个属性，才能互相合并。
 */

function finalize(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry;
  flat.computeVertexNormals();
  const count = flat.getAttribute('position').count;
  flat.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  if (!flat.getAttribute('uv')) flat.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  geometry.dispose();
  return flat;
}

/** 人字坡屋顶（三棱柱）：宽 1（x）、高 1（y）、长 1（z），屋脊沿 z，底面在 y = 0 */
function makePrism(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  const x = 0.5;
  const z = 0.5;
  // 顶点：底面四角 + 屋脊两端
  const v = [
    [-x, 0, -z],
    [x, 0, -z],
    [x, 0, z],
    [-x, 0, z],
    [0, 1, -z],
    [0, 1, z],
  ];
  // 各面均从外侧看逆时针：两个山墙面、两片坡面、底面
  const faces = [
    [0, 4, 1],
    [3, 2, 5],
    [0, 3, 5],
    [0, 5, 4],
    [1, 4, 5],
    [1, 5, 2],
    [0, 1, 2],
    [0, 2, 3],
  ];
  const positions: number[] = [];
  const uvs: number[] = [];
  for (const face of faces) {
    for (const index of face) {
      positions.push(...v[index]);
      uvs.push(v[index][0] + 0.5, v[index][2] + 0.5);
    }
  }
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  return geometry;
}

/** 楔形坡道：沿 −z 方向从 0 升到 1，宽 1（x）、长 1（z） */
function makeWedge(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  const x = 0.5;
  const z = 0.5;
  const v = [
    [-x, 0, z],
    [x, 0, z],
    [x, 0, -z],
    [-x, 0, -z],
    [-x, 1, -z],
    [x, 1, -z],
  ];
  // 各面均从外侧看逆时针
  const faces = [
    // 底面
    [0, 2, 1],
    [0, 3, 2],
    // 斜面
    [0, 5, 4],
    [0, 1, 5],
    // 立面
    [3, 5, 2],
    [3, 4, 5],
    // 两个侧面
    [0, 4, 3],
    [1, 2, 5],
  ];
  const positions: number[] = [];
  const uvs: number[] = [];
  for (const face of faces) {
    for (const index of face) {
      positions.push(...v[index]);
      uvs.push(v[index][0] + 0.5, v[index][2] + 0.5);
    }
  }
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  return geometry;
}

export type Primitive = THREE.BufferGeometry;

/** 共用的单位图元 */
export const PRIM = {
  box: finalize(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)),
  cylinder: finalize(new THREE.CylinderGeometry(0.5, 0.5, 1, 10, 1).translate(0, 0.5, 0)),
  cone: finalize(new THREE.ConeGeometry(0.5, 1, 10).translate(0, 0.5, 0)),
  /** 二十面体球：低多边形的树冠、岩石 */
  sphere: finalize(new THREE.IcosahedronGeometry(0.5, 1).translate(0, 0.5, 0)),
  /** 只剩 20 个面的二十面体与两端开口的六棱管：远处替换成低模的道具用 */
  blob: finalize(new THREE.IcosahedronGeometry(0.5, 0).translate(0, 0.5, 0)),
  tube: finalize(new THREE.CylinderGeometry(0.5, 0.5, 1, 6, 1, true).translate(0, 0.5, 0)),
  /** 半球穹顶 */
  dome: finalize(new THREE.SphereGeometry(0.5, 14, 5, 0, Math.PI * 2, 0, Math.PI / 2)),
  prism: finalize(makePrism()),
  wedge: finalize(makeWedge()),
  /** 水平朝上的单位四边形 */
  quad: finalize(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)),
  disc: finalize(new THREE.CircleGeometry(0.5, 20).rotateX(-Math.PI / 2)),
  /** 竖立的单位四边形，中心在原点，正面（法线）朝局部 −z，与模型的正面约定一致 */
  plane: finalize(new THREE.PlaneGeometry(1, 1).rotateY(Math.PI)),
} as const;

const position = new THREE.Vector3();
const quaternion = new THREE.Quaternion();
const euler = new THREE.Euler(0, 0, 0, 'YXZ');
const scale = new THREE.Vector3();
const matrix = new THREE.Matrix4();
const direction = new THREE.Vector3();
const tint = new THREE.Color();
/** 杆件图元的长度方向 */
const FORWARD = new THREE.Vector3(0, 0, 1);

/** 把颜色写进几何体的 color 属性 */
export function paint(geometry: THREE.BufferGeometry, color: number): void {
  tint.setHex(color);
  const attribute = geometry.getAttribute('color') as THREE.BufferAttribute;
  for (let k = 0; k < attribute.count; k++) attribute.setXYZ(k, tint.r, tint.g, tint.b);
  attribute.needsUpdate = true;
}

export type Vec3 = readonly [number, number, number];
export type Vec2 = readonly [number, number];

export class GeoBatch {
  private parts: THREE.BufferGeometry[] = [];

  get count(): number {
    return this.parts.length;
  }

  /**
   * 放置一个单位图元：先缩放，再绕 Y 轴转向，再绕局部 X 轴倾斜，最后平移到 (x, y, z)。
   * uvRect 给出时把图元的 [0,1] 贴图坐标重映射到图集里的 [u0, v0, u1, v1]。
   */
  add(
    prim: Primitive,
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    color: number,
    yaw = 0,
    tilt = 0,
    uvRect?: readonly [number, number, number, number],
  ): void {
    const geometry = prim.clone();
    position.set(x, y, z);
    euler.set(tilt, yaw, 0);
    quaternion.setFromEuler(euler);
    // 贴地的圆盘与四边形高度为 0；缩放分量不能是 0，否则矩阵不可逆，变换后的法线会变成 NaN
    scale.set(sx || 1, sy || 1, sz || 1);
    matrix.compose(position, quaternion, scale);
    geometry.applyMatrix4(matrix);
    paint(geometry, color);
    if (uvRect) {
      const uv = geometry.getAttribute('uv') as THREE.BufferAttribute;
      for (let k = 0; k < uv.count; k++) {
        uv.setXY(k, uvRect[0] + uv.getX(k) * (uvRect[2] - uvRect[0]), uvRect[1] + uv.getY(k) * (uvRect[3] - uvRect[1]));
      }
    }
    this.parts.push(geometry);
  }

  /**
   * 在两点之间摆一根截面为 thickness 的方杆：杆件沿自身局部 Z 轴，中心在两点的中点。
   * 摩天轮的轮缘、辐条等空间中任意方向的杆件用它。
   */
  addDirected(prim: Primitive, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, thickness: number, color: number): void {
    const geometry = prim.clone();
    direction.set(x1 - x0, y1 - y0, z1 - z0);
    const length = direction.length();
    if (length < 1e-4) {
      geometry.dispose();
      return;
    }
    direction.divideScalar(length);
    quaternion.setFromUnitVectors(FORWARD, direction);
    position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    scale.set(thickness, thickness, length);
    matrix.compose(position, quaternion, scale);
    geometry.applyMatrix4(matrix);
    paint(geometry, color);
    this.parts.push(geometry);
  }

  /**
   * 轴对齐的水平四边形。uv 取世界坐标除以贴图尺寸，相邻的四边形贴图自然连续。
   * 贴图的上边（v = 1）对应北边（z 较小的一侧）。
   */
  addGroundQuad(x0: number, z0: number, x1: number, z1: number, y: number, color: number, tile = 1, uOffset = 0, vOffset = 0): void {
    this.addQuad(
      [x0, y, z0],
      [x1, y, z0],
      [x1, y, z1],
      [x0, y, z1],
      [x0 / tile + uOffset, -z0 / tile + vOffset],
      [x1 / tile + uOffset, -z0 / tile + vOffset],
      [x1 / tile + uOffset, -z1 / tile + vOffset],
      [x0 / tile + uOffset, -z1 / tile + vOffset],
      color,
      [0, 1, 0],
    );
  }

  /**
   * 任意四边形（p0–p3 依次首尾相接）。若顶点绕向与期望法线 want 相反则自动翻转。
   */
  addQuad(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, uv0: Vec2, uv1: Vec2, uv2: Vec2, uv3: Vec2, color: number, want: Vec3): void {
    // n = (p1 − p0) × (p2 − p0)
    const ax = p1[0] - p0[0];
    const ay = p1[1] - p0[1];
    const az = p1[2] - p0[2];
    const bx = p2[0] - p0[0];
    const by = p2[1] - p0[1];
    const bz = p2[2] - p0[2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    const flip = nx * want[0] + ny * want[1] + nz * want[2] < 0;
    const length = Math.hypot(nx, ny, nz) || 1;
    // 顶点顺序翻转之后面朝向另一边，法线要跟着取反。不取反的话，凡是绕向与期望相反的四边形（地面上铺的矩形全是）
    // 法线都朝下：太阳照不到，只剩下地面反光，整片地面是黑的
    const sign = flip ? -1 : 1;
    const normal: Vec3 = [(sign * nx) / length, (sign * ny) / length, (sign * nz) / length];

    let pts = [p0, p1, p2, p3];
    let uvs = [uv0, uv1, uv2, uv3];
    if (flip) {
      pts = [p0, p3, p2, p1];
      uvs = [uv0, uv3, uv2, uv1];
    }
    const positions: number[] = [];
    const normals: number[] = [];
    const texcoords: number[] = [];
    const push = (index: number): void => {
      positions.push(...pts[index]);
      normals.push(...normal);
      texcoords.push(uvs[index][0], uvs[index][1]);
    };
    push(0);
    push(1);
    push(2);
    push(0);
    push(2);
    push(3);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(texcoords, 2));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(18), 3));
    paint(geometry, color);
    this.parts.push(geometry);
  }

  /** 合并成一个几何体；没有任何图元时返回 null */
  build(): THREE.BufferGeometry | null {
    if (this.parts.length === 0) return null;
    const merged = mergeGeometries(this.parts, false);
    for (const part of this.parts) part.dispose();
    this.parts = [];
    if (!merged) throw new Error('failed to merge geometry batch');
    merged.computeBoundingSphere();
    merged.computeBoundingBox();
    return merged;
  }
}
