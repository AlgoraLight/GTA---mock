import { Vector3 } from 'three';
import type { WeaponId } from '@/data/gameplay';
import type { Vehicle } from './Vehicle';

/**
 * 行人、警察、帮派成员与玩家共用的角色类。只保存状态；移动、碰撞与 AI 分别在世界和各个系统里。
 * pos 在脚底；yaw 是身体朝向（约定见 core/math）；vel 的 x、z 是水平速度，竖直速度单独放在 vy。
 */

export type ActorRole = 'player' | 'ped' | 'cop' | 'gang';

export type ActorState =
  | 'idle'
  | 'walk'
  | 'run'
  /** 逃跑：双臂举在身前 */
  | 'flee'
  /** 追击目标，带枪时举枪瞄准 */
  | 'chase'
  /** 在路口等红灯 */
  | 'wait'
  | 'sit'
  /** 被撞飞或打倒后躺在地上，伤势不重的话过一会儿会爬起来 */
  | 'down'
  | 'dead';

export interface Look {
  skin: number;
  shirt: number;
  pants: number;
  shoes: number;
  hair: number;
  hat: number | null;
}

let nextId = 1;

export class Actor {
  readonly id = nextId++;
  readonly role: ActorRole;
  readonly look: Look;
  /** 体型缩放 */
  readonly scale: number;

  pos = new Vector3();
  vel = new Vector3();
  yaw = 0;
  vy = 0;
  airborne = false;

  health: number;
  readonly maxHealth: number;
  armor = 0;
  state: ActorState = 'idle';
  /** 处于当前状态的时长（秒） */
  stateTime = 0;
  /** 当前水平速度的大小，动画用它决定步频与幅度 */
  speed = 0;
  /** 动画相位与倒地程度（0 站立 → 1 躺平） */
  animPhase = Math.random() * 6.28;
  lie = 0;
  /** 空中翻滚的累计角度 */
  tumble = 0;
  /** 开枪后坐力的视觉强度，随时间衰减 */
  recoil = 0;
  aimTime = 0;

  weapon: WeaponId = 'fist';
  fireCooldown = 0;
  /** 举枪时的朝向 */
  aiming = false;
  aimYaw = 0;
  aimPitch = 0;

  vehicle: Vehicle | null = null;
  seat = -1;

  /** AI 记忆 */
  node = -1;
  prevNode = -1;
  threatX = 0;
  threatZ = 0;
  panicTime = 0;
  wanderTime = 0;
  homeX = 0;
  homeZ = 0;
  arrestTimer = 0;
  stuckTime = 0;
  sidestepTime = 0;
  sidestepDir = 1;

  /** 系统标记：本帧结束后回收 */
  remove = false;
  /** 碰撞半径与是否落水 */
  radius = 0.36;
  inWater = false;
  /** 所属的帮派地盘（用于按地盘补充成员） */
  gang = '';

  constructor(role: ActorRole, look: Look, options: { health?: number; scale?: number } = {}) {
    this.role = role;
    this.look = look;
    this.maxHealth = options.health ?? (role === 'cop' ? 120 : role === 'gang' ? 150 : 100);
    this.health = this.maxHealth;
    this.scale = options.scale ?? 1;
  }

  get alive(): boolean {
    return this.state !== 'dead';
  }

  setState(state: ActorState): void {
    if (this.state === state) return;
    this.state = state;
    this.stateTime = 0;
  }

  /** 枪口的大致位置（世界坐标）：右肩前方 */
  muzzle(out: Vector3): Vector3 {
    const s = Math.sin(this.yaw);
    const c = Math.cos(this.yaw);
    const arm = this.aiming ? 0.75 : 0.35;
    return out.set(this.pos.x - s * arm + c * 0.28, this.pos.y + 1.32 * this.scale, this.pos.z - c * arm - s * 0.28);
  }
}
