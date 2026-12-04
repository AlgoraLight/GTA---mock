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

/**
 * 给「直线走向目标」的角色叠上绕障。dx、dz 是指向目标的单位向量；结果写进 out（不必是单位向量），乘上步速就是速度。
 * 这一帧沿前进方向几乎没走算「前方被挡」——不管是被建筑、载具还是别的角色顶回来的——持续一小会儿就开始侧向绕行。
 * 贴着障碍物滑的时候顺着滑的方向走（否则去路与障碍物斜交时，大半分量还是顶在它身上，挪得很慢）；
 * 原地不动说明撞在了拐角上，换另一侧再试。绕出障碍物后前进方向不再被抵消，会自己转回目标。
 */
export function steerPastObstacle(actor: Actor, dx: number, dz: number, dt: number, out: { x: number; z: number }): void {
  // 以「不受阻碍时这一帧该走的步长」为单位：along 是沿前进方向走过的比例，moved 是实际走过的比例
  const step = Math.max(0.004, actor.speed * dt);
  const movedX = actor.movedX / step;
  const movedZ = actor.movedZ / step;
  const moved = Math.hypot(movedX, movedZ);
  const along = movedX * dx + movedZ * dz;
  if (along < 0.25) actor.stuckTime += dt;
  else actor.stuckTime = Math.max(0, actor.stuckTime - dt * 2);
  if (actor.sidestepTime > 0) {
    actor.stallTime = moved < 0.2 ? actor.stallTime + dt : 0;
    if (actor.stallTime > 0.3) {
      actor.stallTime = 0;
      actor.sidestepDir = -actor.sidestepDir;
      actor.sidestepTime = 0.8;
    }
  }
  if (actor.stuckTime > 0.25) {
    actor.stuckTime = 0;
    // 上一次绕行刚结束就又撞上，说明那一侧绕不过去：换边；隔了有一阵子了就当作新的障碍，随机挑一边
    if (actor.sidestepTime <= 0) actor.sidestepDir = actor.sidestepTime > -0.45 ? -actor.sidestepDir : Math.random() < 0.5 ? -1 : 1;
    actor.sidestepTime = 0.8;
  }
  actor.sidestepTime -= dt;
  out.x = dx;
  out.z = dz;
  if (actor.sidestepTime <= 0) return;
  const sideX = -dz * actor.sidestepDir;
  const sideZ = dx * actor.sidestepDir;
  const slide = moved > 0 ? (movedX * sideX + movedZ * sideZ) / moved : 0;
  if (along < 0.25 && moved > 0.2 && slide > 0.5) {
    // 正贴着障碍物往绕行的那一侧滑：顺着滑的方向走，留一点向前的分量探路
    out.x = movedX / moved + dx * 0.35;
    out.z = movedZ / moved + dz * 0.35;
  } else {
    out.x += sideX * 1.3;
    out.z += sideZ * 1.3;
  }
}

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
  /** 绕障状态：前方被挡住的累计时间、侧向绕行的剩余时间与方向、绕行时原地不动的累计时间（秒） */
  stuckTime = 0;
  sidestepTime = 0;
  sidestepDir = 1;
  stallTime = 0;
  /** 最近一次被车撞到的游戏时间，撞飞后落地前的短时间内不再重复计算碾压伤害 */
  runOverAt = -10;
  /** 上一帧实际移动的位移（米），已经算上被碰撞体、载具和其他角色推回的部分；绕障用它判断前方有没有路 */
  movedX = 0;
  movedZ = 0;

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
    this.maxHealth = options.health ?? (role === 'cop' ? 120 : role === 'gang' ? 100 : 100);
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
