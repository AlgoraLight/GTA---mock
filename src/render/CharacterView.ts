import * as THREE from 'three';
import { angleDiff, clamp } from '@/core/math';
import type { Look, WeaponId } from '@/data/gameplay';
import type { Actor } from '@/entities/Actor';
import type { World } from '@/World';

/**
 * 角色的程序化骨骼动画与实例化渲染。
 * 所有角色共用一个单位盒子的 InstancedMesh：身体的每个部件是一个实例，带层级的关节变换逐帧在 CPU 上算好。
 * 关节的局部旋转只用来摆姿势；步态、逃跑、举枪、坐姿、倒地都由状态和动画相位直接算出，不依赖动画资源。
 *
 * 旋转方向的约定：部件从关节向下垂，绕局部 X 轴正向旋转时下端向前（−Z）摆。
 */

const PELVIS = 0;
const TORSO = 1;
const HEAD = 2;
const UPPER_ARM_L = 3;
const LOWER_ARM_L = 4;
const UPPER_ARM_R = 5;
const LOWER_ARM_R = 6;
const THIGH_L = 7;
const SHIN_L = 8;
const THIGH_R = 9;
const SHIN_R = 10;
const JOINTS = 11;

/** 关节的父关节与关节相对父关节的偏移：[父关节, x, y, z] */
const JOINT_PARENT: readonly number[] = [-1, PELVIS, TORSO, TORSO, UPPER_ARM_L, TORSO, UPPER_ARM_R, PELVIS, THIGH_L, PELVIS, THIGH_R];
const JOINT_OFFSET: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [0, 0.1, 0],
  [0, 0.56, 0],
  [0.27, 0.5, 0],
  [0, -0.31, 0],
  [-0.27, 0.5, 0],
  [0, -0.31, 0],
  [0.1, -0.04, 0],
  [0, -0.44, 0],
  [-0.1, -0.04, 0],
  [0, -0.44, 0],
];

interface PartDef {
  joint: number;
  pivot: readonly [number, number, number];
  size: readonly [number, number, number];
  center: readonly [number, number, number];
  /** 返回颜色；null 表示这个部件不显示 */
  color: (look: Look) => number | null;
}

const shirt = (look: Look): number => look.shirt;
const skin = (look: Look): number => look.skin;
const pants = (look: Look): number => look.pants;

const PARTS: readonly PartDef[] = [
  { joint: PELVIS, pivot: [0, 0, 0], size: [0.36, 0.22, 0.22], center: [0, 0.02, 0], color: pants },
  { joint: TORSO, pivot: [0, 0.1, 0], size: [0.42, 0.52, 0.24], center: [0, 0.26, 0], color: shirt },
  { joint: HEAD, pivot: [0, 0.56, 0], size: [0.24, 0.27, 0.25], center: [0, 0.15, 0], color: skin },
  { joint: HEAD, pivot: [0, 0.56, 0], size: [0.26, 0.12, 0.27], center: [0, 0.27, 0.012], color: (look) => look.hair },
  { joint: HEAD, pivot: [0, 0.56, 0], size: [0.27, 0.09, 0.28], center: [0, 0.3, 0], color: (look) => look.hat },
  { joint: UPPER_ARM_L, pivot: [0.27, 0.5, 0], size: [0.12, 0.31, 0.12], center: [0, -0.155, 0], color: shirt },
  { joint: LOWER_ARM_L, pivot: [0, -0.31, 0], size: [0.1, 0.28, 0.1], center: [0, -0.14, 0], color: skin },
  { joint: UPPER_ARM_R, pivot: [-0.27, 0.5, 0], size: [0.12, 0.31, 0.12], center: [0, -0.155, 0], color: shirt },
  { joint: LOWER_ARM_R, pivot: [0, -0.31, 0], size: [0.1, 0.28, 0.1], center: [0, -0.14, 0], color: skin },
  { joint: THIGH_L, pivot: [0.1, -0.04, 0], size: [0.16, 0.44, 0.17], center: [0, -0.22, 0], color: pants },
  { joint: SHIN_L, pivot: [0, -0.44, 0], size: [0.14, 0.44, 0.15], center: [0, -0.22, 0], color: pants },
  { joint: SHIN_L, pivot: [0, -0.44, 0], size: [0.15, 0.1, 0.27], center: [0, 0, -0.05], color: (look) => look.shoes },
  { joint: THIGH_R, pivot: [-0.1, -0.04, 0], size: [0.16, 0.44, 0.17], center: [0, -0.22, 0], color: pants },
  { joint: SHIN_R, pivot: [0, -0.44, 0], size: [0.14, 0.44, 0.15], center: [0, -0.22, 0], color: pants },
  { joint: SHIN_R, pivot: [0, -0.44, 0], size: [0.15, 0.1, 0.27], center: [0, 0, -0.05], color: (look) => look.shoes },
];
/** 手里的枪：挂在右前臂末端 */
const GUN_JOINT = LOWER_ARM_R;
const GUN_PIVOT: readonly [number, number, number] = [0, -0.28, 0];
const GUN_COLOR = 0x1c1e22;
const GUN_SIZE: Record<WeaponId, readonly [number, number, number]> = {
  fist: [0, 0, 0],
  pistol: [0.05, 0.14, 0.22],
  smg: [0.06, 0.15, 0.38],
  shotgun: [0.05, 0.1, 0.72],
  rifle: [0.05, 0.13, 0.74],
};
const PART_COUNT = PARTS.length + 1;
const MAX_ACTORS = 110;
const HIP_HEIGHT = 0.97;

/** 计算一个角色此刻各关节的局部旋转，以及骨盆高度与整体的俯仰 */
function computePose(actor: Actor, rot: Float32Array): { hip: number; pitch: number } {
  rot.fill(0);
  const set = (joint: number, x: number, y: number, z: number): void => {
    rot[joint * 3] = x;
    rot[joint * 3 + 1] = y;
    rot[joint * 3 + 2] = z;
  };
  const phase = actor.animPhase;
  const speed = actor.speed;
  const lie = actor.lie;
  if (actor.state === 'sit') {
    set(TORSO, -0.06, 0, 0);
    set(THIGH_L, 1.45, 0, 0.1);
    set(THIGH_R, 1.45, 0, -0.1);
    set(SHIN_L, -1.35, 0, 0);
    set(SHIN_R, -1.35, 0, 0);
    set(UPPER_ARM_L, 1.0, -0.15, 0.1);
    set(UPPER_ARM_R, 1.0, 0.15, -0.1);
    set(LOWER_ARM_L, 0.55, 0, 0);
    set(LOWER_ARM_R, 0.55, 0, 0);
    return { hip: HIP_HEIGHT, pitch: 0 };
  }
  if (actor.state === 'dead' || actor.state === 'down') {
    // 仰面倒下：身体的「上」转向前方，四肢摊开
    set(THIGH_L, 0.12, 0, 0.16);
    set(THIGH_R, -0.06, 0, -0.2);
    set(UPPER_ARM_L, 0.25, 0, 1.0);
    set(UPPER_ARM_R, 0.15, 0, -1.15);
    set(LOWER_ARM_L, 0.2, 0, 0);
    set(LOWER_ARM_R, 0.2, 0, 0);
    set(HEAD, 0.1, 0.2, 0);
    set(TORSO, 0, 0, 0.05);
    return { hip: HIP_HEIGHT - 0.8 * lie, pitch: (-Math.PI / 2) * lie - actor.tumble };
  }
  const amp = clamp(speed * 0.15, 0, 0.8) * (1 - lie);
  const swing = Math.sin(phase);
  set(THIGH_L, swing * amp + 0.05, 0, 0.02);
  set(THIGH_R, -swing * amp + 0.05, 0, -0.02);
  set(SHIN_L, -Math.max(0, Math.sin(phase - 1.1)) * amp * 1.5 - 0.06, 0, 0);
  set(SHIN_R, -Math.max(0, Math.sin(phase - 1.1 + Math.PI)) * amp * 1.5 - 0.06, 0, 0);
  set(TORSO, -speed * 0.03, 0, 0);
  set(HEAD, speed * 0.02, 0, 0);
  const hip = HIP_HEIGHT - Math.abs(Math.cos(phase)) * 0.05 * Math.min(1, speed / 3) - lie * 0.9;
  const idle = Math.sin(actor.stateTime * 1.3) * 0.02;
  if (actor.state === 'flee') {
    set(UPPER_ARM_L, 2.35 + Math.sin(phase * 2) * 0.12, 0, 0.25);
    set(UPPER_ARM_R, 2.35 + Math.sin(phase * 2 + 1) * 0.12, 0, -0.25);
    set(LOWER_ARM_L, -0.5, 0, 0);
    set(LOWER_ARM_R, -0.5, 0, 0);
  } else if (actor.aiming) {
    const twist = angleDiff(actor.yaw, actor.aimYaw);
    set(TORSO, -0.05, twist * 0.55, 0);
    set(HEAD, 0, twist * 0.4, 0);
    const lift = 1.42 + actor.aimPitch - actor.recoil * 0.35;
    set(UPPER_ARM_R, lift, -0.12, -0.1);
    set(LOWER_ARM_R, 0.1 + actor.recoil * 0.5, 0, 0);
    set(UPPER_ARM_L, lift - 0.12, 0.5, 0.18);
    set(LOWER_ARM_L, 0.55, -0.2, 0);
  } else {
    const arm = amp * 0.85;
    set(UPPER_ARM_L, -swing * arm + 0.05 + idle, 0, 0.12);
    set(UPPER_ARM_R, swing * arm + 0.05 - idle, 0, -0.12);
    set(LOWER_ARM_L, 0.3 + Math.max(0, -swing) * arm * 0.8, 0, 0);
    set(LOWER_ARM_R, 0.3 + Math.max(0, swing) * arm * 0.8, 0, 0);
  }
  return { hip, pitch: 0 };
}

const IDENTITY = new THREE.Quaternion();

export class CharacterView {
  readonly mesh: THREE.InstancedMesh;
  private readonly joints: THREE.Matrix4[] = Array.from({ length: JOINTS }, () => new THREE.Matrix4());
  private readonly root = new THREE.Matrix4();
  private readonly local = new THREE.Matrix4();
  private readonly offset = new THREE.Matrix4();
  private readonly position = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  private readonly euler = new THREE.Euler();
  private readonly color = new THREE.Color();
  private readonly rot = new Float32Array(JOINTS * 3);

  constructor() {
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const material = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.mesh = new THREE.InstancedMesh(geometry, material, MAX_ACTORS * PART_COUNT);
    this.mesh.name = 'characters';
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.setColorAt(0, this.color.setHex(0xffffff));
    this.mesh.count = 0;
  }

  /** 把世界里所有角色写成实例 */
  sync(world: World): void {
    const mesh = this.mesh;
    let index = 0;
    const limit = MAX_ACTORS * PART_COUNT;
    for (const actor of world.actors) {
      if (index + PART_COUNT > limit) break;
      const pose = computePose(actor, this.rot);
      this.root.makeRotationFromEuler(this.euler.set(pose.pitch, actor.yaw, 0, 'YXZ'));
      this.root.scale(this.scale.setScalar(actor.scale));
      this.root.multiply(this.local.makeTranslation(0, pose.hip, 0));
      this.root.setPosition(actor.pos.x, actor.pos.y, actor.pos.z);
      for (let joint = 0; joint < JOINTS; joint++) {
        this.local.makeRotationFromEuler(this.euler.set(this.rot[joint * 3], this.rot[joint * 3 + 1], this.rot[joint * 3 + 2], 'XYZ'));
        const offset = JOINT_OFFSET[joint];
        this.local.setPosition(offset[0], offset[1], offset[2]);
        const parent = JOINT_PARENT[joint];
        this.joints[joint].multiplyMatrices(parent < 0 ? this.root : this.joints[parent], this.local);
      }
      for (const part of PARTS) {
        const hex = part.color(actor.look);
        if (hex === null) {
          mesh.setMatrixAt(index, HIDDEN);
        } else {
          this.offset.compose(this.position.set(part.center[0], part.center[1], part.center[2]), IDENTITY, this.scale.set(part.size[0], part.size[1], part.size[2]));
          this.local.multiplyMatrices(this.joints[part.joint], this.offset);
          mesh.setMatrixAt(index, this.local);
          mesh.setColorAt(index, this.color.setHex(hex));
        }
        index++;
      }
      const gun = GUN_SIZE[actor.weapon];
      if (gun[0] === 0 || !actor.alive) {
        mesh.setMatrixAt(index, HIDDEN);
      } else {
        this.offset.compose(this.position.set(0, 0, -0.1), IDENTITY, this.scale.set(gun[0], gun[1], gun[2]));
        this.local.makeTranslation(GUN_PIVOT[0], GUN_PIVOT[1], GUN_PIVOT[2]);
        this.local.multiply(this.offset);
        this.offset.multiplyMatrices(this.joints[GUN_JOINT], this.local);
        mesh.setMatrixAt(index, this.offset);
        mesh.setColorAt(index, this.color.setHex(GUN_COLOR));
      }
      index++;
    }
    mesh.count = index;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }
}

const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0);
