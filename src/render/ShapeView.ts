import * as THREE from 'three';
import { ORIGIN_X, ORIGIN_Z, PITCH } from '@/world/constants';
import { MAT, SHAPE, type CityData, type ShapeKind, type SignDef, type SignalHead } from '@/world/types';
import { GeoBatch, PRIM, type Primitive } from './GeoBatch';
import type { StaticMaterials } from './materials';
import type { SignAtlas } from './textures';

/**
 * 静态几何体：建筑立面、场景形状、招牌、信号灯。
 * 建筑立面单独成一个网格并附带窗格着色需要的属性；其余形状按材质各合并成一个大网格。
 */

const SHAPE_PRIM: Record<ShapeKind, Primitive> = {
  [SHAPE.box]: PRIM.box,
  [SHAPE.prism]: PRIM.prism,
  [SHAPE.cylinder]: PRIM.cylinder,
  [SHAPE.cone]: PRIM.cone,
  [SHAPE.dome]: PRIM.dome,
  [SHAPE.sphere]: PRIM.sphere,
  [SHAPE.quad]: PRIM.quad,
  [SHAPE.wedge]: PRIM.wedge,
  [SHAPE.disc]: PRIM.disc,
};

/** 带平铺贴图的地面每种材质一格贴图覆盖多少米 */
const GROUND_TILE: Record<number, number> = {
  [MAT.texAsphalt]: 8,
  [MAT.texConcrete]: 4,
  [MAT.texGrass]: 4,
  [MAT.texSand]: 4,
  [MAT.texWood]: 2,
  [MAT.texPaving]: 4,
};

const tint = new THREE.Color();

/** 所有建筑立面盒子合成一个网格。属性以米为单位，着色器据此划分窗格。 */
export function buildBuildings(city: CityData, material: THREE.Material): THREE.Mesh | null {
  const unit = PRIM.box;
  const source = unit.getAttribute('position');
  const sourceNormal = unit.getAttribute('normal');
  const sourceUv = unit.getAttribute('uv');
  const vertsPerBox = source.count;
  let boxCount = 0;
  for (const building of city.buildings) boxCount += building.boxes.length;
  if (boxCount === 0) return null;

  const total = boxCount * vertsPerBox;
  const positions = new Float32Array(total * 3);
  const normals = new Float32Array(total * 3);
  const uvs = new Float32Array(total * 2);
  const colors = new Float32Array(total * 3);
  const locals = new Float32Array(total * 3);
  const sizes = new Float32Array(total * 3);
  const facades = new Float32Array(total);

  let v = 0;
  for (const building of city.buildings) {
    for (const box of building.boxes) {
      tint.setHex(box.color);
      for (let k = 0; k < vertsPerBox; k++, v++) {
        // 单位盒子的 x、z 在 ±0.5 之间，y 在 0–1 之间（底面为 0）；数据的 (x, z) 是底面中心
        const lx = source.getX(k) * box.sx;
        const ly = source.getY(k) * box.sy;
        const lz = source.getZ(k) * box.sz;
        positions[v * 3] = box.x + lx;
        positions[v * 3 + 1] = box.y + ly;
        positions[v * 3 + 2] = box.z + lz;
        normals[v * 3] = sourceNormal.getX(k);
        normals[v * 3 + 1] = sourceNormal.getY(k);
        normals[v * 3 + 2] = sourceNormal.getZ(k);
        uvs[v * 2] = sourceUv.getX(k);
        uvs[v * 2 + 1] = sourceUv.getY(k);
        colors[v * 3] = tint.r;
        colors[v * 3 + 1] = tint.g;
        colors[v * 3 + 2] = tint.b;
        locals[v * 3] = lx;
        locals[v * 3 + 1] = ly;
        locals[v * 3 + 2] = lz;
        sizes[v * 3] = box.sx;
        sizes[v * 3 + 1] = box.sy;
        sizes[v * 3 + 2] = box.sz;
        facades[v] = box.facade;
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('aLocal', new THREE.BufferAttribute(locals, 3));
  geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 3));
  geometry.setAttribute('aFacade', new THREE.BufferAttribute(facades, 1));
  geometry.computeBoundingSphere();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'buildings';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** 各种形状的三角形数，用来估计每种材质的几何量 */
const SHAPE_TRIANGLES: Record<ShapeKind, number> = { [SHAPE.box]: 12, [SHAPE.prism]: 8, [SHAPE.cylinder]: 40, [SHAPE.cone]: 20, [SHAPE.dome]: 126, [SHAPE.sphere]: 80, [SHAPE.quad]: 2, [SHAPE.wedge]: 8, [SHAPE.disc]: 20 };
/** 三角形总数不少于这个值的材质按空间分块，其余的整城合成一个网格 */
const CHUNK_MIN_TRIANGLES = 30000;
/** 分块的边长（米）：4 × 4 个街区。块太小会多出很多 draw call，而每次绘制的主线程开销远大于省下的那点三角形 */
const SHAPE_CELL = PITCH * 4;

const shapeMaterial = (mat: number, materials: StaticMaterials): THREE.Material =>
  mat === MAT.glow ? materials.glow : mat === MAT.glass ? materials.glass : mat === MAT.water ? materials.pool : materials.grounds.get(mat) ?? materials.matte;

/**
 * 场景形状：按材质合并，同一材质的网格都叫 shapes-<材质编号>；几何量大的材质再按空间分块，
 * 这样不在视锥里的块、阴影贴图覆盖不到的块可以整块不画。
 * 返回的网格都投射并接收阴影（贴地的大面与半透明玻璃除外）。
 */
export function buildShapes(city: CityData, materials: StaticMaterials): THREE.Mesh[] {
  const triangles = new Map<number, number>();
  for (const shape of city.shapes) triangles.set(shape.mat, (triangles.get(shape.mat) ?? 0) + SHAPE_TRIANGLES[shape.kind]);
  const batches = new Map<number, { mat: number; batch: GeoBatch }>();
  const batchFor = (mat: number, x: number, z: number): GeoBatch => {
    // 分块编号：城市坐标每 SHAPE_CELL 米一格（城市范围之外是负数格）；不分块的材质一律记作第 0 块
    const cell = triangles.get(mat)! < CHUNK_MIN_TRIANGLES ? 0 : Math.floor((x - ORIGIN_X) / SHAPE_CELL) + 4096 * Math.floor((z - ORIGIN_Z) / SHAPE_CELL);
    const key = cell * 16 + mat;
    let entry = batches.get(key);
    if (!entry) {
      entry = { mat, batch: new GeoBatch() };
      batches.set(key, entry);
    }
    return entry.batch;
  };
  for (const shape of city.shapes) {
    const tile = GROUND_TILE[shape.mat];
    if (shape.kind === SHAPE.quad && tile !== undefined && shape.yaw === 0) {
      // 轴对齐的贴图四边形：贴图坐标取世界坐标，相邻四边形连续
      batchFor(shape.mat, shape.x, shape.z).addGroundQuad(shape.x - shape.sx / 2, shape.z - shape.sz / 2, shape.x + shape.sx / 2, shape.z + shape.sz / 2, shape.y, shape.color, tile);
    } else {
      batchFor(shape.mat, shape.x, shape.z).add(SHAPE_PRIM[shape.kind], shape.x, shape.y, shape.z, shape.sx, shape.sy, shape.sz, shape.color, shape.yaw, shape.tilt);
    }
  }

  const meshes: THREE.Mesh[] = [];
  for (const { mat, batch } of batches.values()) {
    const geometry = batch.build();
    if (!geometry) continue;
    const mesh = new THREE.Mesh(geometry, shapeMaterial(mat, materials));
    mesh.name = `shapes-${mat}`;
    // 贴地的大面不需要投射阴影，半透明玻璃也不投
    mesh.castShadow = mat !== MAT.glass && mat !== MAT.water && !(mat >= 10);
    mesh.receiveShadow = mat !== MAT.glow && mat !== MAT.glass;
    meshes.push(mesh);
  }
  return meshes;
}

/** 招牌：深色背板 + 发光的文字面。挑出墙面的竖排招牌两面都贴字。 */
export function buildSigns(signs: readonly SignDef[], atlas: SignAtlas, materials: StaticMaterials): THREE.Group {
  const group = new THREE.Group();
  group.name = 'signs';
  const boards = new GeoBatch();
  const faces = new GeoBatch();
  for (const sign of signs) {
    const rect = (sign.vertical ? atlas.vertical : atlas.horizontal)[sign.text];
    if (!rect) continue;
    boards.add(PRIM.box, sign.x, sign.y - sign.height / 2 - 0.06, sign.z, sign.width + 0.24, sign.height + 0.12, 0.14, 0x15171c, sign.yaw);
    // 字牌的法线朝向 yaw：前方向量 (−sin yaw, −cos yaw)
    const nx = -Math.sin(sign.yaw);
    const nz = -Math.cos(sign.yaw);
    faces.add(PRIM.plane, sign.x + nx * 0.09, sign.y, sign.z + nz * 0.09, sign.width, sign.height, 1, sign.color, sign.yaw, 0, rect);
    if (sign.vertical) {
      faces.add(PRIM.plane, sign.x - nx * 0.09, sign.y, sign.z - nz * 0.09, sign.width, sign.height, 1, sign.color, sign.yaw + Math.PI, 0, rect);
    }
  }
  const boardGeometry = boards.build();
  if (boardGeometry) group.add(new THREE.Mesh(boardGeometry, materials.matte));
  const faceGeometry = faces.build();
  if (faceGeometry) {
    const mesh = new THREE.Mesh(faceGeometry, materials.signs);
    mesh.name = 'sign-faces';
    group.add(mesh);
  }
  return group;
}

const SIGNAL_VERTEX = /* glsl */ `
attribute vec3 color;
attribute float aLamp;
attribute float aAxis;
varying vec3 vColor;
varying vec2 vUv;
varying float vLamp;
varying float vAxis;
void main() {
  vColor = color;
  vUv = uv;
  vLamp = aLamp;
  vAxis = aAxis;
  gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
}
`;

const SIGNAL_FRAGMENT = /* glsl */ `
uniform sampler2D uMap;
uniform float uNs;
uniform float uEw;
varying vec3 vColor;
varying vec2 vUv;
varying float vLamp;
varying float vAxis;
void main() {
  float current = vAxis < 0.5 ? uNs : uEw;
  float lit = abs( current - vLamp ) < 0.5 ? 1.0 : 0.0;
  vec3 outgoing = vColor * mix( 0.16, 2.2, lit );
  gl_FragColor = vec4( outgoing, texture2D( uMap, vUv ).a );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export interface SignalView {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
}

/** 信号灯：每个灯头三盏灯（红、黄、绿），亮哪一盏由全城的信号相位决定 */
export function buildSignals(heads: readonly SignalHead[], disc: THREE.Texture): SignalView | null {
  if (heads.length === 0) return null;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const lamps: number[] = [];
  const axes: number[] = [];
  const LAMP_COLORS = [0xff2a2a, 0xffc531, 0x37e05a];
  const size = 0.34;
  for (const head of heads) {
    // 灯面平面内的横轴：法线绕 y 轴转 90°
    const tx = Math.cos(head.yaw);
    const tz = -Math.sin(head.yaw);
    for (let lamp = 0; lamp < 3; lamp++) {
      const cy = head.y + (1 - lamp) * 0.56;
      const cx = head.x;
      const cz = head.z;
      const corners = [
        [-size / 2, size / 2, 0, 1],
        [size / 2, size / 2, 1, 1],
        [size / 2, -size / 2, 1, 0],
        [-size / 2, size / 2, 0, 1],
        [size / 2, -size / 2, 1, 0],
        [-size / 2, -size / 2, 0, 0],
      ];
      tint.setHex(LAMP_COLORS[lamp]);
      for (const [along, up, u, v] of corners) {
        positions.push(cx + tx * along, cy + up, cz + tz * along);
        uvs.push(u, v);
        colors.push(tint.r, tint.g, tint.b);
        lamps.push(lamp);
        axes.push(head.axis);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('aLamp', new THREE.Float32BufferAttribute(lamps, 1));
  geometry.setAttribute('aAxis', new THREE.Float32BufferAttribute(axes, 1));
  const material = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: disc }, uNs: { value: 0 }, uEw: { value: 0 } },
    vertexShader: SIGNAL_VERTEX,
    fragmentShader: SIGNAL_FRAGMENT,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'signals';
  return { mesh, material };
}
