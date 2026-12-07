import * as THREE from 'three';
import { groundHeight } from '@/world/ground';
import { COLORS } from '@/world/palettes';
import type { GroundData, Prop, PropType } from '@/world/types';
import { GeoBatch, PRIM } from './GeoBatch';
import type { StaticMaterials } from './materials';

/**
 * 类型化道具（路灯、树、棕榈、消防栓等）的实例化渲染。
 * 模型用 GeoBatch 在自身坐标系里拼出来，底面在 y = 0。
 *
 * 全城有两千多个道具。整张地图各合成一个网格的话，每一帧都要把它们全部提交给显卡（身后几百米外的也照画，
 * 阴影贴图里再画一遍）。这里改为每帧按镜头位置筛选：只有镜头附近的实例才写进实例缓冲，
 * 靠实例数量控制实际画多少，所以每种道具仍然只占一两个 draw call。
 * 高大的道具（树、棕榈、路灯）分两层：近处用精细模型并投影，远处换成低模、不投影，再远就不画。
 * 小件东西隔远了不到一个像素，只在近处画一层。
 *
 * 实例在缓冲里的次序每一帧都可能变，所以不能按缓冲下标改单个实例；要改就调 pose / hide 改按道具序号保存的位姿，
 * 下一帧筛选时生效。
 */

const POLE = 0x3c4248;
const TAU = Math.PI * 2;
/** 镜头正后方这个距离（米）以内的实例不按「在身后」剔除，给出画面的树冠、棕榈叶留余量 */
const FRONT_MARGIN = 8;

/** 一类道具的可见范围（米） */
interface Range {
  /** 这个距离以内各个方向都要画（阴影贴图会用到），用精细模型并往阴影贴图里投影 */
  near: number;
  /** 最远画到哪；超过 near 的那一层只保留镜头前方的实例。等于 near 时只有近处一层 */
  far: number;
}

const RANGE: Record<PropType, Range> = {
  tree: { near: 160, far: 440 },
  palm: { near: 160, far: 440 },
  lamp: { near: 160, far: 400 },
  umbrella: { near: 200, far: 200 },
  hydrant: { near: 130, far: 130 },
  trash: { near: 130, far: 130 },
  mailbox: { near: 130, far: 130 },
  bollard: { near: 110, far: 110 },
};
/** 路灯的灯头是亮点，夜里隔很远也看得见。没有低模，所以整个可见范围都算「近处一层」 */
const HEAD_RANGE: Range = { near: 650, far: 650 };
/** 灯头下方的地面光斑铺得很大，只在近处画 */
const POOL_RANGE: Range = { near: 170, far: 170 };

function buildLamp(): { body: THREE.BufferGeometry; glow: THREE.BufferGeometry; far: THREE.BufferGeometry } {
  const body = new GeoBatch();
  body.add(PRIM.cylinder, 0, 0, 0, 0.34, 0.5, 0.34, POLE);
  body.add(PRIM.cylinder, 0, 0, 0, 0.17, 7.4, 0.17, POLE);
  // 悬臂沿局部 −Z 伸向车行道
  body.add(PRIM.box, 0, 7.3, -1.1, 0.12, 0.12, 2.5, POLE);
  body.add(PRIM.box, 0, 7.0, -1.7, 0.1, 0.1, 1.3, POLE, 0, -0.5);
  body.add(PRIM.box, 0, 7.12, -2.2, 0.5, 0.2, 0.95, POLE);
  const glow = new GeoBatch();
  glow.add(PRIM.box, 0, 7.09, -2.2, 0.4, 0.06, 0.75, 0xfff1cc);
  // 远处只留灯杆、悬臂和灯头的轮廓，省掉底座与吊杆
  const far = new GeoBatch();
  far.add(PRIM.tube, 0, 0, 0, 0.17, 7.4, 0.17, POLE);
  far.add(PRIM.box, 0, 7.3, -1.1, 0.12, 0.12, 2.5, POLE);
  far.add(PRIM.box, 0, 7.12, -2.2, 0.5, 0.2, 0.95, POLE);
  return { body: body.build()!, glow: glow.build()!, far: far.build()! };
}

function treeModel(): THREE.BufferGeometry {
  const batch = new GeoBatch();
  batch.add(PRIM.cylinder, 0, 0, 0, 0.42, 2.6, 0.42, COLORS.trunk);
  batch.add(PRIM.sphere, 0, 1.9, 0, 3.4, 3.0, 3.4, 0xffffff);
  batch.add(PRIM.sphere, 0.9, 2.5, 0.5, 2.3, 2.0, 2.3, 0xf2f8ea);
  batch.add(PRIM.sphere, -0.8, 2.9, -0.5, 2.1, 1.9, 2.1, 0xe4f0d8);
  return batch.build()!;
}

/** 远处的树：轮廓与配色和精细模型一致，树干用六棱管、三团树冠各用 20 个面 */
function treeFarModel(): THREE.BufferGeometry {
  const batch = new GeoBatch();
  batch.add(PRIM.tube, 0, 0, 0, 0.42, 2.6, 0.42, COLORS.trunk);
  batch.add(PRIM.blob, 0, 1.9, 0, 3.4, 3.0, 3.4, 0xffffff);
  batch.add(PRIM.blob, 0.9, 2.5, 0.5, 2.3, 2.0, 2.3, 0xf2f8ea);
  batch.add(PRIM.blob, -0.8, 2.9, -0.5, 2.1, 1.9, 2.1, 0xe4f0d8);
  return batch.build()!;
}

/** 绕 X 轴倾斜 a、再绕 Y 轴转向 yaw 之后，局部 −Z 方向上距离 L 的点 */
function reach(yaw: number, tilt: number, length: number): [number, number, number] {
  const y = length * Math.sin(tilt);
  const z = -length * Math.cos(tilt);
  return [z * Math.sin(yaw), y, z * Math.cos(yaw)];
}

const PALM_LEAN = 0.1;
const PALM_HEIGHT = 7.4;

function palmModel(): THREE.BufferGeometry {
  const batch = new GeoBatch();
  // 树干略向局部 +Z 倾斜
  batch.add(PRIM.cylinder, 0, 0, 0, 0.34, PALM_HEIGHT, 0.34, COLORS.trunkPalm, 0, PALM_LEAN);
  const top: [number, number, number] = [0, PALM_HEIGHT * Math.cos(PALM_LEAN), PALM_HEIGHT * Math.sin(PALM_LEAN)];
  batch.add(PRIM.sphere, top[0], top[1] - 0.4, top[2], 1.2, 0.9, 1.2, 0x6f8f3a);
  // 八片叶子：每片两段，先上扬再下垂，从树顶端点向外伸出
  for (let k = 0; k < 8; k++) {
    const yaw = (k / 8) * TAU + 0.2;
    const color = k % 2 === 0 ? 0x4c9a4a : 0x5fae52;
    const rise = 0.45 + (k % 3) * 0.08;
    const len1 = 1.9;
    const len2 = 2.1;
    const mid = reach(yaw, rise, len1 / 2);
    batch.add(PRIM.box, top[0] + mid[0], top[1] + mid[1], top[2] + mid[2], 0.5, 0.06, len1, color, yaw, rise);
    const joint = reach(yaw, rise, len1);
    const drop = -0.6 - (k % 2) * 0.15;
    const tail = reach(yaw, drop, len2 / 2);
    batch.add(PRIM.box, top[0] + joint[0] + tail[0], top[1] + joint[1] + tail[1], top[2] + joint[2] + tail[2], 0.72, 0.05, len2, color, yaw, drop);
  }
  return batch.build()!;
}

/** 远处的棕榈：细干顶上一团压扁的绿，远看只分辨得出这个轮廓 */
function palmFarModel(): THREE.BufferGeometry {
  const batch = new GeoBatch();
  batch.add(PRIM.tube, 0, 0, 0, 0.34, PALM_HEIGHT, 0.34, COLORS.trunkPalm, 0, PALM_LEAN);
  batch.add(PRIM.blob, 0, PALM_HEIGHT * Math.cos(PALM_LEAN) - 1.2, PALM_HEIGHT * Math.sin(PALM_LEAN), 7.4, 2.0, 7.4, 0x4c9a4a);
  return batch.build()!;
}

function hydrantModel(): THREE.BufferGeometry {
  const batch = new GeoBatch();
  batch.add(PRIM.cylinder, 0, 0, 0, 0.34, 0.14, 0.34, 0xb23c31);
  batch.add(PRIM.cylinder, 0, 0.1, 0, 0.26, 0.6, 0.26, COLORS.hydrant);
  batch.add(PRIM.sphere, 0, 0.62, 0, 0.32, 0.3, 0.32, COLORS.hydrant);
  batch.add(PRIM.box, 0, 0.36, 0, 0.62, 0.14, 0.16, COLORS.hydrant);
  return batch.build()!;
}

function trashModel(): THREE.BufferGeometry {
  const batch = new GeoBatch();
  batch.add(PRIM.cylinder, 0, 0, 0, 0.68, 1.0, 0.68, COLORS.trash);
  batch.add(PRIM.cylinder, 0, 1.0, 0, 0.74, 0.1, 0.74, 0x2a3138);
  return batch.build()!;
}

function umbrellaModel(): THREE.BufferGeometry {
  const batch = new GeoBatch();
  batch.add(PRIM.cylinder, 0, 0, 0, 0.07, 2.1, 0.07, 0xd8d4cc);
  // 伞面画成白色，颜色由实例色调给出
  batch.add(PRIM.cone, 0, 1.55, 0, 2.7, 0.75, 2.7, 0xffffff);
  return batch.build()!;
}

function bollardModel(): THREE.BufferGeometry {
  const batch = new GeoBatch();
  batch.add(PRIM.cylinder, 0, 0, 0, 0.22, 0.9, 0.22, 0x2f353b);
  batch.add(PRIM.cylinder, 0, 0.72, 0, 0.24, 0.1, 0.24, 0xd9b23a);
  return batch.build()!;
}

function mailboxModel(): THREE.BufferGeometry {
  const batch = new GeoBatch();
  batch.add(PRIM.box, 0, 0, 0, 0.1, 0.9, 0.1, 0x3c4248);
  batch.add(PRIM.box, 0, 0.85, 0, 0.52, 0.5, 0.45, 0x2f5fa8);
  batch.add(PRIM.box, 0, 1.3, 0, 0.5, 0.16, 0.4, 0x27508f);
  return batch.build()!;
}

/** 近处的模型；路灯的另外两个几何体在 buildLamp 里 */
const MODEL: Record<PropType, () => THREE.BufferGeometry> = {
  lamp: () => buildLamp().body,
  tree: treeModel,
  palm: palmModel,
  hydrant: hydrantModel,
  trash: trashModel,
  umbrella: umbrellaModel,
  bollard: bollardModel,
  mailbox: mailboxModel,
};

/** 远处的低模；没有列出的类型只在 RANGE.near 以内画 */
const FAR_MODEL: Partial<Record<PropType, () => THREE.BufferGeometry>> = {
  lamp: () => buildLamp().far,
  tree: treeFarModel,
  palm: palmFarModel,
};

/** 实例是否带颜色变体（树冠、伞面的色调） */
const TINTED: ReadonlySet<PropType> = new Set<PropType>(['tree', 'umbrella']);

/** 树冠的颜色变体：乘到模型颜色上的色调 */
const LEAF_TINTS = [0xffffff, 0xe8ffd6, 0xffe9c4, 0xd2f5e0, 0xf3ffb8].map((hex) => new THREE.Color(hex));
const UMBRELLA_TINTS = COLORS.umbrella.map((hex) => new THREE.Color(hex));
const WHITE = new THREE.Color(0xffffff);

/** 路灯悬臂末端（灯头）相对灯杆底部的位置 */
export const LAMP_HEAD = { x: 0, y: 7.05, z: -2.2 } as const;

/** 被撞动的道具的新姿态；slot 是它在同类道具里的序号 */
export interface PropPose {
  type: PropType;
  slot: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
  tilt: number;
}

/**
 * 一类道具（或路灯的灯头、光斑这类与道具一一对应的附属物）的全部实例。
 * 位姿按「同类中的序号」保存；每帧按镜头位置把要画的实例紧凑地写进实例缓冲。
 * 近处一层各个方向都要；远处一层（如果有）只留镜头前方的。
 */
class PropSet {
  readonly mesh: THREE.InstancedMesh;
  readonly far: THREE.InstancedMesh | null;
  private readonly xs: Float32Array;
  private readonly zs: Float32Array;
  /** 每个实例当前的位姿矩阵（16 个浮点数），下标是道具在同类里的序号 */
  private readonly matrices: Float32Array;
  private readonly rows: Float32Array[];
  private readonly colors: Float32Array | null;
  private readonly colorRows: Float32Array[];
  /** 构造完成时的位姿，道具被撞动后照它还原 */
  private upright: Float32Array | null = null;
  private readonly nearRadius2: number;
  private readonly farRadius2: number;

  constructor(
    xs: Float32Array,
    zs: Float32Array,
    geometry: THREE.BufferGeometry,
    farGeometry: THREE.BufferGeometry | null,
    range: Range,
    material: THREE.Material,
    tinted: boolean,
    /** 这一层往阴影贴图里投影 */
    castShadow: boolean,
  ) {
    this.xs = xs;
    this.zs = zs;
    this.nearRadius2 = range.near * range.near;
    this.farRadius2 = range.far * range.far;
    const capacity = xs.length;
    this.matrices = new Float32Array(capacity * 16);
    this.colors = tinted ? new Float32Array(capacity * 3) : null;
    this.rows = Array.from({ length: capacity }, (_unused, slot) => this.matrices.subarray(slot * 16, slot * 16 + 16));
    this.colorRows = tinted ? Array.from({ length: capacity }, (_unused, slot) => this.colors!.subarray(slot * 3, slot * 3 + 3)) : [];
    this.mesh = PropSet.makeMesh(geometry, material, capacity, tinted, castShadow);
    this.far = farGeometry ? PropSet.makeMesh(farGeometry, material, capacity, tinted, false) : null;
  }

  private static makeMesh(geometry: THREE.BufferGeometry, material: THREE.Material, capacity: number, tinted: boolean, castShadow: boolean): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    // 画哪些实例由 PropSet 按镜头决定，覆盖整张地图的包围盒对视锥剔除没有意义
    mesh.frustumCulled = false;
    // 只有近处那一层投影：阴影贴图只覆盖镜头周围，远处的树影落不进去
    mesh.castShadow = castShadow;
    mesh.receiveShadow = castShadow;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (tinted) {
      const colors = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3).fill(1), 3);
      colors.setUsage(THREE.DynamicDrawUsage);
      mesh.instanceColor = colors;
    }
    return mesh;
  }

  /** 写入一个实例的位姿；color 是乘到模型颜色上的色调 */
  pose(slot: number, matrix: THREE.Matrix4, color?: THREE.Color): void {
    matrix.toArray(this.matrices, slot * 16);
    if (color && this.colors) color.toArray(this.colors, slot * 3);
  }

  /** 让一个实例消失（例如路灯被撞倒后它的灯头与光斑） */
  hide(slot: number): void {
    this.matrices.fill(0, slot * 16, slot * 16 + 16);
  }

  /** 全部实例的位姿都已写入：留一份原始位姿 */
  seal(): void {
    this.upright = new Float32Array(this.matrices);
  }

  /** 把所有实例立回原位 */
  restore(): void {
    if (this.upright) this.matrices.set(this.upright);
  }

  /**
   * 按镜头位置重新筛选要画的实例。(cx, cz) 是镜头在地面上的位置，(vx, vz) 是视线方向的水平分量。
   */
  rebuild(cx: number, cz: number, vx: number, vz: number): void {
    const { xs, zs, rows, colorRows } = this;
    const nearMatrices = this.mesh.instanceMatrix.array as Float32Array;
    const nearColors = this.mesh.instanceColor ? (this.mesh.instanceColor.array as Float32Array) : null;
    const far = this.far;
    const farMatrices = far ? (far.instanceMatrix.array as Float32Array) : null;
    const farColors = far && far.instanceColor ? (far.instanceColor.array as Float32Array) : null;
    let nearCount = 0;
    let farCount = 0;
    for (let slot = 0, total = xs.length; slot < total; slot++) {
      const dx = xs[slot] - cx;
      const dz = zs[slot] - cz;
      const distance2 = dx * dx + dz * dz;
      let matrices: Float32Array;
      let colors: Float32Array | null;
      let index: number;
      if (distance2 < this.nearRadius2) {
        matrices = nearMatrices;
        colors = nearColors;
        index = nearCount++;
      } else if (farMatrices && distance2 < this.farRadius2 && dx * vx + dz * vz > -FRONT_MARGIN) {
        matrices = farMatrices;
        colors = farColors;
        index = farCount++;
      } else {
        continue;
      }
      matrices.set(rows[slot], index * 16);
      if (colors) colors.set(colorRows[slot], index * 3);
    }
    PropSet.upload(this.mesh, nearCount);
    if (far) PropSet.upload(far, farCount);
  }

  /** 把实例缓冲的前 count 个传给显卡；一个都没有时不产生 draw call */
  private static upload(mesh: THREE.InstancedMesh, count: number): void {
    mesh.count = count;
    if (count === 0) return;
    const matrix = mesh.instanceMatrix;
    matrix.clearUpdateRanges();
    matrix.addUpdateRange(0, count * 16);
    matrix.needsUpdate = true;
    const color = mesh.instanceColor;
    if (color) {
      color.clearUpdateRanges();
      color.addUpdateRange(0, count * 3);
      color.needsUpdate = true;
    }
  }
}

export class PropView {
  readonly group = new THREE.Group();
  private readonly sets: PropSet[] = [];
  private readonly bodies = new Map<PropType, PropSet>();
  /** 路灯的灯头与地面光斑：与路灯一一对应 */
  private readonly lampHeads: PropSet | null = null;
  private readonly lampPools: PropSet | null = null;
  private poolMaterial: THREE.MeshBasicMaterial | null = null;
  private readonly dummy = new THREE.Object3D();
  private readonly view = new THREE.Vector3();
  /** 上一次筛选时的镜头位置与朝向：镜头没动、道具也没变就不重做 */
  private lastX = Number.NaN;
  private lastZ = 0;
  private lastVX = 0;
  private lastVZ = 0;
  private dirty = true;

  constructor(props: readonly Prop[], city: GroundData, materials: StaticMaterials, glowTexture: THREE.Texture) {
    this.group.name = 'props';
    const counts = new Map<PropType, number>();
    for (const prop of props) counts.set(prop.type, (counts.get(prop.type) ?? 0) + 1);
    // 各类道具在地面上的位置，次序与 props 里出现的次序一致
    const positions = new Map<PropType, [Float32Array, Float32Array]>();
    for (const [type, count] of counts) positions.set(type, [new Float32Array(count), new Float32Array(count)]);
    const filled = new Map<PropType, number>();
    for (const prop of props) {
      const [xs, zs] = positions.get(prop.type)!;
      const slot = filled.get(prop.type) ?? 0;
      filled.set(prop.type, slot + 1);
      xs[slot] = prop.x;
      zs[slot] = prop.z;
    }

    const add = (name: string, xs: Float32Array, zs: Float32Array, geometry: THREE.BufferGeometry, farGeometry: THREE.BufferGeometry | null, range: Range, material: THREE.Material, tinted: boolean, castShadow: boolean): PropSet => {
      const set = new PropSet(xs, zs, geometry, farGeometry, range, material, tinted, castShadow);
      set.mesh.name = name;
      if (set.far) {
        set.far.name = `${name}-far`;
        this.group.add(set.far);
      }
      this.group.add(set.mesh);
      this.sets.push(set);
      return set;
    };

    for (const type of Object.keys(MODEL) as PropType[]) {
      const position = positions.get(type);
      if (!position) continue;
      const far = FAR_MODEL[type];
      this.bodies.set(type, add(`props-${type}`, position[0], position[1], MODEL[type](), far ? far() : null, RANGE[type], materials.matte, TINTED.has(type), true));
    }

    // 路灯的发光灯头与地面的光斑，和灯杆共用位置表
    let heads: PropSet | null = null;
    let pools: PropSet | null = null;
    const lamp = positions.get('lamp');
    if (lamp) {
      heads = add('props-lamp-glow', lamp[0], lamp[1], buildLamp().glow, null, HEAD_RANGE, materials.glow, false, false);
      this.poolMaterial = new THREE.MeshBasicMaterial({
        map: glowTexture,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        color: 0xffd9a0,
        opacity: 0,
      });
      pools = add('lamp-pools', lamp[0], lamp[1], PRIM.quad, null, POOL_RANGE, this.poolMaterial, false, false);
      pools.mesh.renderOrder = 2;
      this.lampHeads = heads;
      this.lampPools = pools;
    }

    const dummy = this.dummy;
    const slots = new Map<PropType, number>();
    for (const prop of props) {
      // 道具在同类里按出现次序的编号，与世界里可撞道具的 slot 一致
      const slot = slots.get(prop.type) ?? 0;
      slots.set(prop.type, slot + 1);
      dummy.position.set(prop.x, prop.y, prop.z);
      dummy.rotation.set(0, prop.yaw, 0);
      dummy.scale.setScalar(prop.scale);
      dummy.updateMatrix();
      this.bodies.get(prop.type)!.pose(slot, dummy.matrix, TINTED.has(prop.type) ? this.tintFor(prop) : undefined);
      if (prop.type === 'lamp') {
        heads!.pose(slot, dummy.matrix);
        // 光斑铺在灯头下方的地面上
        const reach = -LAMP_HEAD.z * prop.scale;
        const hx = prop.x - Math.sin(prop.yaw) * reach;
        const hz = prop.z - Math.cos(prop.yaw) * reach;
        const ground = groundHeight(city, hx, hz);
        dummy.position.set(hx, (Number.isNaN(ground) ? prop.y : ground) + 0.07, hz);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(12, 1, 12);
        dummy.updateMatrix();
        pools!.pose(slot, dummy.matrix);
      }
    }
    for (const set of this.sets) set.seal();
  }

  /** 把所有道具立回原位（世界重置后调用） */
  restore(): void {
    for (const set of this.sets) set.restore();
    this.dirty = true;
  }

  /** 被撞动的道具：按世界给出的新位置与姿态更新实例。路灯倒下后灯头与地面光斑一并熄灭 */
  applyKnock(prop: PropPose): void {
    const body = this.bodies.get(prop.type);
    if (!body) return;
    if (prop.type === 'lamp') {
      this.lampHeads?.hide(prop.slot);
      this.lampPools?.hide(prop.slot);
    }
    const dummy = this.dummy;
    dummy.position.set(prop.x, prop.y, prop.z);
    dummy.rotation.set(prop.tilt, prop.yaw, 0);
    dummy.scale.setScalar(prop.scale);
    dummy.updateMatrix();
    body.pose(prop.slot, dummy.matrix);
    this.dirty = true;
  }

  /** 每帧调用：镜头的位置或朝向变了、有道具被撞动时，重新筛选各类道具要画的实例 */
  update(camera: THREE.Camera): void {
    camera.getWorldDirection(this.view);
    const x = camera.position.x;
    const z = camera.position.z;
    const vx = this.view.x;
    const vz = this.view.z;
    if (!this.dirty && x === this.lastX && z === this.lastZ && vx === this.lastVX && vz === this.lastVZ) return;
    this.lastX = x;
    this.lastZ = z;
    this.lastVX = vx;
    this.lastVZ = vz;
    this.dirty = false;
    for (const set of this.sets) set.rebuild(x, z, vx, vz);
  }

  /** 夜间程度 0–1，决定路灯光斑的强度 */
  setNight(night: number): void {
    if (!this.lampPools) return;
    this.poolMaterial!.opacity = night * 0.62;
    this.lampPools.mesh.visible = night > 0.02;
  }

  private tintFor(prop: Prop): THREE.Color {
    switch (prop.type) {
      case 'tree':
        return LEAF_TINTS[prop.color % LEAF_TINTS.length];
      case 'umbrella':
        return UMBRELLA_TINTS[prop.color % UMBRELLA_TINTS.length];
      default:
        return WHITE;
    }
  }
}
