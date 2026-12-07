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

/** 绕行至少坚持到从起点沿前进方向走出这么远 */
const DETOUR_LENGTH = 3;
/**
 * 绕行时侧向分量相对前进分量（为 1）的大小。前进被挡住时取 SIDE_BLOCKED，几乎是纯侧向：贴着横在路上的车身滑向车头，
 * 而顶在车身上的那一小份前进分量留着急着探路。前进方向一通畅，这一份就走得动了，权重随之减到 SIDE_CLEAR，转回前进方向。
 */
const SIDE_BLOCKED = 2.4;
const SIDE_CLEAR = 0.2;
/**
 * 沿前进方向走过的比例低于它算「前方被挡」——不管是被建筑、载具还是别的角色顶回来的。
 * 斜着走的时候前进分量最多只占 SIDE_BLOCKED 对应的那一份（约 0.38），所以门槛必须低于它：
 * 否则斜着走时永远算「被挡」，侧向分量降不下来，走不回前进方向。
 */
const BLOCKED_BELOW = 0.25;
/** 判断「原地不动」的时间窗：这段时间里的净位移不到 STALL_MOVE 米就换另一侧 */
const STALL_WINDOW = 0.3;
const STALL_MOVE = 0.1;
/** 一次绕行里换边换到这个次数，说明两边都走不通 */
const MAX_FLIPS = 3;

/**
 * 给「直线走向目标」的角色叠上绕障。dx、dz 是指向目标的单位向量；结果写进 out（单位向量），乘上步速就是速度。
 *
 * 沿前进方向几乎没走算「前方被挡」——不管是被建筑、载具还是别的角色顶回来的——持续一小会儿就开始绕行：
 * 随机挑一侧，朝「前进 + 这一侧」的斜方向走，被挡着的时候几乎纯侧向。
 * 绕行一旦开始，坚持到从起点沿前进方向走满 DETOUR_LENGTH 为止，中途不换边：按时间窗绕行、窗口一过又马上被挡就换边的话，
 * 贴着同一个障碍物只会来回打转。只有一小段时间里几乎没挪动（撞在拐角上）才换另一侧；这里看净位移，
 * 被别的角色挤来挤去的逐帧抖动不算。换边几次还是走不动，就是两边都堵死了（夹在墙和站着的人之间）：
 * 这时置上 turnBack，由调用方决定怎么办，本函数不再给方向。
 * 前进方向不再被挡之后侧向分量很快减小，所以绕过灯柱这类细障碍不会甩出很大的弧线，绕过汽车的拐角之后也不会一头撞回它的端面。
 */
export function steerPastObstacle(actor: Actor, dx: number, dz: number, dt: number, out: { x: number; z: number }): void {
  // 以「不受阻碍时这一帧该走的步长」为单位：along 是沿前进方向走过的比例
  const step = Math.max(0.004, actor.speed * dt);
  const along = (actor.movedX * dx + actor.movedZ * dz) / step;
  const blocked = along < BLOCKED_BELOW;
  if (!actor.detour) {
    actor.stuckTime = blocked ? actor.stuckTime + dt : Math.max(0, actor.stuckTime - dt * 2);
    if (actor.stuckTime <= 0.25) {
      out.x = dx;
      out.z = dz;
      return;
    }
    actor.stuckTime = 0;
    actor.detour = true;
    actor.detourX = actor.pos.x;
    actor.detourZ = actor.pos.z;
    actor.detourDir = Math.random() < 0.5 ? -1 : 1;
    actor.sideWeight = SIDE_BLOCKED;
    actor.detourFlips = 0;
    actor.stallTime = 0;
    actor.anchorX = actor.pos.x;
    actor.anchorZ = actor.pos.z;
  } else {
    actor.stallTime += dt;
    if (actor.stallTime >= STALL_WINDOW) {
      if (Math.hypot(actor.pos.x - actor.anchorX, actor.pos.z - actor.anchorZ) < STALL_MOVE) {
        actor.detourDir = -actor.detourDir;
        if (++actor.detourFlips >= MAX_FLIPS) {
          actor.detour = false;
          actor.turnBack = true;
          out.x = dx;
          out.z = dz;
          return;
        }
      }
      actor.stallTime = 0;
      actor.anchorX = actor.pos.x;
      actor.anchorZ = actor.pos.z;
    }
    if ((actor.pos.x - actor.detourX) * dx + (actor.pos.z - actor.detourZ) * dz >= DETOUR_LENGTH) {
      actor.detour = false;
      out.x = dx;
      out.z = dz;
      return;
    }
  }
  actor.sideWeight += ((blocked ? SIDE_BLOCKED : SIDE_CLEAR) - actor.sideWeight) * (1 - Math.exp(-dt / 0.2));
  // 绕行方向是相对前进方向的左侧或右侧：前进方向转开时它跟着转，永远不会变成倒着走
  const x = dx - dz * actor.detourDir * actor.sideWeight;
  const z = dz + dx * actor.detourDir * actor.sideWeight;
  // 斜着走只改方向、不改步速
  const length = Math.hypot(x, z) || 1;
  out.x = x / length;
  out.z = z / length;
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
  /**
   * 绕障状态：是否正在绕行；绕行起点的位置；绕行方向（相对前进方向的左侧 −1 或右侧 +1）与侧向分量的大小
   * （前进被挡住时大，不再受阻后很快减小）
   */
  detour = false;
  detourX = 0;
  detourZ = 0;
  detourDir = 1;
  sideWeight = SIDE_BLOCKED;
  /** 这次绕行里换过几次边；换到 MAX_FLIPS 次就认为两边都走不通 */
  detourFlips = 0;
  /** 绕障的两边都走不通，调用方处理完要清掉（行人掉头换路；追击目标的角色可以不管） */
  turnBack = false;
  /** 前方被挡住的累计时间；绕行时用来判断原地不动的时间窗与这一窗开始时的位置 */
  stuckTime = 0;
  stallTime = 0;
  anchorX = 0;
  anchorZ = 0;
  /** 最近一次被车撞到的游戏时间，撞飞后落地前的短时间内不再重复计算碾压伤害 */
  runOverAt = -10;
  /** 上一帧实际移动的位移（米），已经算上被碰撞体、载具和其他角色推回的部分；绕障用它判断前方有没有路 */
  movedX = 0;
  movedZ = 0;

  /** 系统标记：本帧结束后回收 */
  remove = false;
  /** 留在原地等玩家的角色（等车的乘客）：离玩家再远也不按距离回收，由安排他的人负责收场 */
  keep = false;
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
