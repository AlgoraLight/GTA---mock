import * as THREE from 'three';
import { groundHeight } from '@/world/ground';
import { COLORS } from '@/world/palettes';
import type { GroundData, Prop, PropType } from '@/world/types';
import { GeoBatch, PRIM } from './GeoBatch';
import type { StaticMaterials } from './materials';

/**
 * 类型化道具（路灯、树、棕榈、消防栓等）的实例化渲染：每种道具一个 InstancedMesh。
 * 模型用 GeoBatch 在自身坐标系里拼出来，底面在 y = 0。
 * 路灯的灯头单独放进一个自发光的实例网格；夜里还在灯头下方的地面铺一圈加贴的光斑。
 */

const POLE = 0x3c4248;
const TAU = Math.PI * 2;

function lampModel(): { body: THREE.BufferGeometry; glow: THREE.BufferGeometry } {
  const body = new GeoBatch();
  body.add(PRIM.cylinder, 0, 0, 0, 0.34, 0.5, 0.34, POLE);
  body.add(PRIM.cylinder, 0, 0, 0, 0.17, 7.4, 0.17, POLE);
  // 悬臂沿局部 −Z 伸向车行道
  body.add(PRIM.box, 0, 7.3, -1.1, 0.12, 0.12, 2.5, POLE);
  body.add(PRIM.box, 0, 7.0, -1.7, 0.1, 0.1, 1.3, POLE, 0, -0.5);
  body.add(PRIM.box, 0, 7.12, -2.2, 0.5, 0.2, 0.95, POLE);
  const glow = new GeoBatch();
  glow.add(PRIM.box, 0, 7.09, -2.2, 0.4, 0.06, 0.75, 0xfff1cc);
  return { body: body.build()!, glow: glow.build()! };
}

function treeModel(): THREE.BufferGeometry {
  const batch = new GeoBatch();
  batch.add(PRIM.cylinder, 0, 0, 0, 0.42, 2.6, 0.42, COLORS.trunk);
  batch.add(PRIM.sphere, 0, 1.9, 0, 3.4, 3.0, 3.4, 0xffffff);
  batch.add(PRIM.sphere, 0.9, 2.5, 0.5, 2.3, 2.0, 2.3, 0xf2f8ea);
  batch.add(PRIM.sphere, -0.8, 2.9, -0.5, 2.1, 1.9, 2.1, 0xe4f0d8);
  return batch.build()!;
}

/** 绕 X 轴倾斜 a、再绕 Y 轴转向 yaw 之后，局部 −Z 方向上距离 L 的点 */
function reach(yaw: number, tilt: number, length: number): [number, number, number] {
  const y = length * Math.sin(tilt);
  const z = -length * Math.cos(tilt);
  return [z * Math.sin(yaw), y, z * Math.cos(yaw)];
}

function palmModel(): THREE.BufferGeometry {
  const batch = new GeoBatch();
  // 树干略向局部 +Z 倾斜
  const lean = 0.1;
  batch.add(PRIM.cylinder, 0, 0, 0, 0.34, 7.4, 0.34, COLORS.trunkPalm, 0, lean);
  const top: [number, number, number] = [0, 7.4 * Math.cos(lean), 7.4 * Math.sin(lean)];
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

/** 树冠的颜色变体：乘到模型颜色上的色调 */
const LEAF_TINTS = [0xffffff, 0xe8ffd6, 0xffe9c4, 0xd2f5e0, 0xf3ffb8].map((hex) => new THREE.Color(hex));
const UMBRELLA_TINTS = COLORS.umbrella.map((hex) => new THREE.Color(hex));

const MODEL: Record<PropType, () => THREE.BufferGeometry> = {
  lamp: () => lampModel().body,
  tree: treeModel,
  palm: palmModel,
  hydrant: hydrantModel,
  trash: trashModel,
  umbrella: umbrellaModel,
  bollard: bollardModel,
  mailbox: mailboxModel,
};

const SMALL: ReadonlySet<PropType> = new Set<PropType>(['hydrant', 'trash', 'umbrella', 'bollard', 'mailbox']);

/** 路灯悬臂末端（灯头）相对灯杆底部的位置 */
export const LAMP_HEAD = { x: 0, y: 7.05, z: -2.2 } as const;

export class PropView {
  readonly group = new THREE.Group();
  private readonly meshes = new Map<PropType, THREE.InstancedMesh>();
  private readonly lampGlow: THREE.InstancedMesh | null = null;
  private readonly pools: THREE.InstancedMesh | null = null;
  private readonly dummy = new THREE.Object3D();

  constructor(props: readonly Prop[], city: GroundData, materials: StaticMaterials, glowTexture: THREE.Texture) {
    this.group.name = 'props';
    const dummy = this.dummy;
    const counts = new Map<PropType, number>();
    for (const prop of props) counts.set(prop.type, (counts.get(prop.type) ?? 0) + 1);

    const slots = new Map<PropType, number>();
    let lampCount = 0;
    for (const prop of props) {
      if (!this.meshes.has(prop.type)) {
        const mesh = new THREE.InstancedMesh(MODEL[prop.type](), materials.matte, counts.get(prop.type)!);
        mesh.name = `props-${prop.type}`;
        mesh.castShadow = !SMALL.has(prop.type);
        mesh.receiveShadow = true;
        mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
        this.meshes.set(prop.type, mesh);
        this.group.add(mesh);
        slots.set(prop.type, 0);
      }
      const mesh = this.meshes.get(prop.type)!;
      const slot = slots.get(prop.type)!;
      slots.set(prop.type, slot + 1);
      dummy.position.set(prop.x, prop.y, prop.z);
      dummy.rotation.set(0, prop.yaw, 0);
      dummy.scale.setScalar(prop.scale);
      dummy.updateMatrix();
      mesh.setMatrixAt(slot, dummy.matrix);
      mesh.setColorAt(slot, this.tintFor(prop));
    }
    for (const mesh of this.meshes.values()) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
    }

    // 路灯的发光灯头与实例一一对应
    if (lampCount > 0) {
      const glow = new THREE.InstancedMesh(lampModel().glow, materials.glow, lampCount);
      glow.name = 'props-lamp-glow';
      const lampMesh = this.meshes.get('lamp')!;
      for (let k = 0; k < lampCount; k++) {
        lampMesh.getMatrixAt(k, glowMatrix);
        glow.setMatrixAt(k, glowMatrix);
      }
      glow.instanceMatrix.needsUpdate = true;
      glow.computeBoundingSphere();
      this.lampGlow = glow;
      this.group.add(glow);

      // 夜里的地面光斑
      const poolMaterial = new THREE.MeshBasicMaterial({
        map: glowTexture,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        color: 0xffd9a0,
        opacity: 0,
      });
      const pools = new THREE.InstancedMesh(PRIM.quad, poolMaterial, lampCount);
      pools.name = 'lamp-pools';
      let n = 0;
      for (const prop of props) {
        if (prop.type !== 'lamp') continue;
        const fx = -Math.sin(prop.yaw);
        const fz = -Math.cos(prop.yaw);
        const hx = prop.x + fx * -LAMP_HEAD.z * prop.scale;
        const hz = prop.z + fz * -LAMP_HEAD.z * prop.scale;
        const ground = groundHeight(city, hx, hz);
        dummy.position.set(hx, (Number.isNaN(ground) ? prop.y : ground) + 0.07, hz);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(12, 1, 12);
        dummy.updateMatrix();
        pools.setMatrixAt(n++, dummy.matrix);
      }
      pools.instanceMatrix.needsUpdate = true;
      pools.computeBoundingSphere();
      pools.renderOrder = 2;
      this.pools = pools;
      this.group.add(pools);
    }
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

  /** 隐藏第 index 盏路灯（灯杆、灯头与地面光斑），例如路灯被撞倒后 */
  hideLamp(index: number): void {
    const lamp = this.meshes.get('lamp');
    if (!lamp) return;
    lamp.setMatrixAt(index, HIDDEN_MATRIX);
    lamp.instanceMatrix.needsUpdate = true;
    if (this.lampGlow) {
      this.lampGlow.setMatrixAt(index, HIDDEN_MATRIX);
      this.lampGlow.instanceMatrix.needsUpdate = true;
    }
    if (this.pools) {
      this.pools.setMatrixAt(index, HIDDEN_MATRIX);
      this.pools.instanceMatrix.needsUpdate = true;
    }
  }

  /** 被撞动的道具：按世界给出的新位置与姿态更新实例。路灯倒下后灯头与地面光斑一并熄灭 */
  applyKnock(prop: { type: PropType; slot: number; x: number; y: number; z: number; yaw: number; scale: number; tilt: number }): void {
    const mesh = this.meshes.get(prop.type);
    if (!mesh) return;
    if (prop.type === 'lamp') {
      if (this.lampGlow) {
        this.lampGlow.setMatrixAt(prop.slot, HIDDEN_MATRIX);
        this.lampGlow.instanceMatrix.needsUpdate = true;
      }
      if (this.pools) {
        this.pools.setMatrixAt(prop.slot, HIDDEN_MATRIX);
        this.pools.instanceMatrix.needsUpdate = true;
      }
    }
    const dummy = this.dummy;
    dummy.position.set(prop.x, prop.y, prop.z);
    dummy.rotation.set(prop.tilt, prop.yaw, 0);
    dummy.scale.setScalar(prop.scale);
    dummy.updateMatrix();
    mesh.setMatrixAt(prop.slot, dummy.matrix);
    mesh.instanceMatrix.needsUpdate = true;
  }

  /** 夜间程度 0–1，决定路灯光斑的强度 */
  setNight(night: number): void {
    if (this.pools) (this.pools.material as THREE.MeshBasicMaterial).opacity = night * 0.5;
    if (this.pools) this.pools.visible = night > 0.02;
  }
}

const WHITE = new THREE.Color(0xffffff);
const HIDDEN_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);
const glowMatrix = new THREE.Matrix4();
