import { VEHICLES, type VehicleSpec, type VehicleType, type WeaponId } from '@/data/gameplay';
import { WATER_LEVEL } from '@/world/constants';
import type { PushOut, StaticBox } from '@/world/Collision';
import { groundHeight } from '@/world/ground';
import type { CityData, PropType } from '@/world/types';
import type { Actor } from './entities/Actor';
import { Vehicle, collideVehicles, driverAtFault, stepVehicle, toVehicleLocal } from './entities/Vehicle';

/**
 * 运行时世界：仿真各方共用的上下文。
 * 持有城市、全部角色与载具，提供移动/碰撞、伤害与犯罪归属、爆炸、落水、拾取物等基础能力；
 * 玩法系统（玩家、交通、行人、警察、任务）只通过它交互，渲染与音频只读取状态并消费特效事件。
 */

export type FxKind = 'shot' | 'tracer' | 'impact' | 'hit' | 'crash' | 'explosion' | 'punch' | 'horn';

/** 特效事件：仿真每帧产出，渲染与音频消费后清空 */
export interface FxEvent {
  kind: FxKind;
  x: number;
  y: number;
  z: number;
  /** 第二个端点（弹道） */
  x2: number;
  y2: number;
  z2: number;
  /** 强度 0–1 */
  power: number;
  /** 附加编号：武器序号、撞击的载具等 */
  id: number;
}

/** 伤害来源。player 为 true 表示由玩家造成，会影响通缉热度与掉落 */
export interface DamageSource {
  actor?: Actor | null;
  vehicle?: Vehicle | null;
  player: boolean;
  /** 静默伤害（溺水、坠地）不产生音效也不计热度 */
  silent?: boolean;
}

export type PickupKind = 'cash' | 'health' | 'armor' | 'weapon' | 'package';

export interface Pickup {
  id: number;
  kind: PickupKind;
  item: WeaponId | null;
  amount: number;
  x: number;
  y: number;
  z: number;
  active: boolean;
  /** 重新出现的游戏时间；0 表示一次性 */
  respawnAt: number;
  /** 消失的游戏时间；0 表示不消失 */
  expireAt: number;
}

/** 可撞倒的道具（路灯、消防栓等）的运行时状态 */
export interface KnockProp {
  type: PropType;
  /** 在同类道具实例里的序号 */
  slot: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
  vx: number;
  vy: number;
  vz: number;
  spin: number;
  tilt: number;
  /** 0 立着，1 飞在空中，2 倒在地上 */
  state: 0 | 1 | 2;
}

const KNOCKABLE: ReadonlySet<PropType> = new Set<PropType>(['lamp', 'hydrant', 'trash', 'umbrella', 'mailbox']);
const PROP_CELL = 16;
/** 两个步行角色圆心之间的最小距离（各自的碰撞半径 0.36 之和） */
const ACTOR_SPACE = 0.72;

/** 每种车型的座位在自身坐标系里的位置（x 向左、z 向后），下标即座位号，0 是驾驶位 */
export function seatPosition(spec: VehicleSpec, seat: number): readonly [number, number, number] {
  switch (spec.id) {
    case 'sports':
      return seat === 0 ? [0.36, -0.2, -0.02] : [-0.36, -0.2, -0.02];
    case 'van':
    case 'swat':
      return seat === 0 ? [0.5, 0.0, -1.5] : seat === 1 ? [-0.5, 0.0, -1.5] : seat === 2 ? [0.5, 0.0, 0.4] : [-0.5, 0.0, 0.4];
    case 'pickup':
      return seat === 0 ? [0.46, -0.08, -0.6] : [-0.46, -0.08, -0.6];
    case 'bus':
      return [0.8, 0.45, -3.7];
    default:
      return seat === 0 ? [0.37, -0.22, -0.12] : seat === 1 ? [-0.37, -0.22, -0.12] : seat === 2 ? [0.37, -0.22, 0.82] : [-0.37, -0.22, 0.82];
  }
}

export class World {
  readonly city: CityData;
  readonly collision: CityData['collision'];
  readonly actors: Actor[] = [];
  readonly vehicles: Vehicle[] = [];
  readonly fx: FxEvent[] = [];
  readonly pickups: Pickup[] = [];
  readonly knockProps: KnockProp[] = [];
  /** 本帧被撞动的道具，渲染层据此更新实例矩阵 */
  readonly propChanges: KnockProp[] = [];
  /** 分离轴检测等处复用的盒子列表 */
  readonly scratchBoxes: StaticBox[] = [];

  /** 仿真时间（秒），信号灯相位、限频计时都以它为准 */
  time = 0;
  /** 玩家角色；车流与行人围绕它生成 */
  player: Actor | null = null;
  /** 帮派是否已被玩家招惹 */
  gangProvoked = false;

  // 各玩法系统挂上来的回调
  onCrime: (amount: number) => void = () => {};
  onWasted: () => void = () => {};
  onBusted: () => void = () => {};
  onKill: (victim: Actor, byPlayer: boolean) => void = () => {};
  /** 返回 true 表示拾取物被消耗 */
  onPickup: (pickup: Pickup) => boolean = () => false;

  private readonly propCells = new Map<number, KnockProp[]>();
  private readonly flyingProps: KnockProp[] = [];
  private readonly push: PushOut = { x: 0, z: 0, nx: 0, nz: 0 };
  private readonly local = { x: 0, z: 0 };

  constructor(city: CityData) {
    this.city = city;
    this.collision = city.collision;
    const slots: Partial<Record<PropType, number>> = {};
    for (const prop of city.props) {
      if (!KNOCKABLE.has(prop.type)) continue;
      const slot = slots[prop.type] ?? 0;
      slots[prop.type] = slot + 1;
      const knock: KnockProp = {
        type: prop.type,
        slot,
        x: prop.x,
        y: prop.y,
        z: prop.z,
        yaw: prop.yaw,
        scale: prop.scale,
        vx: 0,
        vy: 0,
        vz: 0,
        spin: 0,
        tilt: 0,
        state: 0,
      };
      this.knockProps.push(knock);
      const key = this.cellKey(prop.x, prop.z);
      let cell = this.propCells.get(key);
      if (!cell) {
        cell = [];
        this.propCells.set(key, cell);
      }
      cell.push(knock);
    }
    this.createPickups();
  }

  /**
   * 清空运行时状态，回到刚构造时的样子：角色、载具、事件、临时拾取物全部清掉，
   * 被撞倒的道具立回原位。重开一局时调用；道具的实例矩阵由渲染层的 PropView.restore 还原。
   */
  reset(): void {
    this.actors.length = 0;
    this.vehicles.length = 0;
    this.fx.length = 0;
    this.propChanges.length = 0;
    this.flyingProps.length = 0;
    this.pickups.length = 0;
    this.player = null;
    this.gangProvoked = false;
    this.time = 0;
    let index = 0;
    for (const prop of this.city.props) {
      if (!KNOCKABLE.has(prop.type)) continue;
      const knock = this.knockProps[index++];
      knock.x = prop.x;
      knock.y = prop.y;
      knock.z = prop.z;
      knock.yaw = prop.yaw;
      knock.scale = prop.scale;
      knock.vx = 0;
      knock.vy = 0;
      knock.vz = 0;
      knock.spin = 0;
      knock.tilt = 0;
      knock.state = 0;
    }
    this.createPickups();
  }

  /** 按城市数据生成固定位置的拾取物（武器、生命、护甲、包裹） */
  private createPickups(): void {
    const { city } = this;
    city.pickups.forEach((spot, index) => {
      this.pickups.push({ id: index, kind: spot.kind as PickupKind, item: (spot.kind as WeaponId) ?? null, amount: 0, x: spot.x, y: this.groundAt(spot.x, spot.z), z: spot.z, active: true, respawnAt: 0, expireAt: 0 });
    });
    city.packages.forEach((spot, index) => {
      this.pickups.push({ id: 1000 + index, kind: 'package', item: null, amount: 100, x: spot.x, y: this.groundAt(spot.x, spot.z), z: spot.z, active: true, respawnAt: 0, expireAt: 0 });
    });
  }

  private cellKey(x: number, z: number): number {
    return (Math.floor(x / PROP_CELL) + 4096) * 16384 + (Math.floor(z / PROP_CELL) + 4096);
  }

  /** 该处可站立的地面高度；水面返回水面高度 */
  groundAt(x: number, z: number): number {
    const h = groundHeight(this.city, x, z);
    return Number.isNaN(h) ? WATER_LEVEL : h;
  }

  addActor(actor: Actor): Actor {
    this.actors.push(actor);
    return actor;
  }

  addVehicle(vehicle: Vehicle): Vehicle {
    this.vehicles.push(vehicle);
    return vehicle;
  }

  spawnVehicle(type: VehicleType, x: number, z: number, yaw: number, color?: number): Vehicle {
    const vehicle = new Vehicle(VEHICLES[type], color);
    vehicle.pos.set(x, this.groundAt(x, z), z);
    vehicle.yaw = yaw;
    vehicle.handbrake = true;
    return this.addVehicle(vehicle);
  }

  /** 在行人网络上或道路旁生成一个角色，并避开碰撞体 */
  spawnActor(actor: Actor, x: number, z: number): Actor {
    actor.pos.set(x, this.groundAt(x, z), z);
    actor.homeX = x;
    actor.homeZ = z;
    return this.addActor(actor);
  }

  emitFx(kind: FxKind, x: number, y: number, z: number, power = 0, x2 = 0, y2 = 0, z2 = 0, id = 0): void {
    this.fx.push({ kind, x, y, z, x2, y2, z2, power, id });
  }

  /** 玩家犯罪：交给通缉系统换算成星级 */
  crime(amount: number): void {
    if (amount > 0) this.onCrime(amount);
  }

  /** 两点之间没有被建筑或护栏挡住 */
  lineOfSight(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    return this.collision.raycast(ax, ay, az, bx - ax, by - ay, bz - az) === null;
  }

  /** 该位置能否站下一个人 */
  isBlocked(x: number, y: number, z: number, radius = 0.38): boolean {
    if (Number.isNaN(groundHeight(this.city, x, z))) return true;
    return this.collision.overlaps(x - radius, y + 0.25, z - radius, x + radius, y + 1.7, z + radius);
  }

  // ---------------------------------------------------------------- 伤害

  private crimeFor(target: Actor, killed: boolean): number {
    switch (target.role) {
      case 'cop':
        return killed ? 55 : 22;
      case 'gang':
        return killed ? 12 : 3;
      case 'ped':
        return killed ? 30 : 8;
      default:
        return 0;
    }
  }

  damageActor(target: Actor, amount: number, source: DamageSource, impulseX = 0, impulseY = 0, impulseZ = 0): void {
    if (!target.alive || amount <= 0) return;
    if (target.role === 'player' && target.armor > 0 && !source.silent) {
      const absorbed = Math.min(target.armor, amount * 0.65);
      target.armor -= absorbed;
      amount -= absorbed;
    }
    target.health -= amount;
    const byPlayer = source.player && target.role !== 'player';
    if (byPlayer) {
      this.crime(this.crimeFor(target, false));
      if (target.role === 'gang') this.gangProvoked = true;
      else if (target.role === 'ped') this.panicActor(target, source.actor?.pos.x ?? source.vehicle?.pos.x ?? target.pos.x, source.actor?.pos.z ?? source.vehicle?.pos.z ?? target.pos.z, 9);
    }
    if (!target.vehicle && (impulseX !== 0 || impulseZ !== 0)) {
      target.vel.x += impulseX;
      target.vel.z += impulseZ;
    }
    if (target.health <= 0) {
      target.health = 0;
      this.killActor(target, source);
      return;
    }
    if (target.role !== 'player' && !target.vehicle && impulseY > 2) {
      target.airborne = true;
      target.vy = impulseY;
      target.setState('down');
    }
  }

  private killActor(target: Actor, source: DamageSource): void {
    const byPlayer = source.player && target.role !== 'player';
    target.aiming = false;
    target.setState('dead');
    this.emitFx('hit', target.pos.x, target.pos.y + 1, target.pos.z);
    if (target.vehicle) this.leaveVehicle(target);
    if (byPlayer) {
      this.crime(this.crimeFor(target, true));
      if (target.role !== 'cop' && Math.random() < 0.6) {
        this.spawnPickup('cash', target.pos.x + (Math.random() - 0.5), target.pos.z + (Math.random() - 0.5), Math.floor(15 + Math.random() * 110), 35);
      }
    }
    this.onKill(target, byPlayer);
    if (target.role === 'player') this.onWasted();
  }

  /** 让附近的行人害怕并逃离 (tx, tz) */
  panicActor(ped: Actor, tx: number, tz: number, seconds: number): void {
    if (ped.role !== 'ped' || !ped.alive || ped.vehicle) return;
    ped.threatX = tx;
    ped.threatZ = tz;
    ped.panicTime = Math.max(ped.panicTime, seconds);
    if (ped.state !== 'down') ped.setState('flee');
  }

  damageVehicle(vehicle: Vehicle, amount: number, source: DamageSource): void {
    if (vehicle.wrecked || vehicle.exploded || amount <= 0) return;
    if (source.player) vehicle.lastHitByPlayer = true;
    vehicle.health -= amount;
    if (source.player && !source.silent) this.crime(vehicle.spec.police ? 6 : 1.5);
    if (vehicle.controller === 'traffic' && source.player) vehicle.panicTime = 14;
    if (vehicle.health <= vehicle.spec.health * 0.18 && vehicle.burning <= 0) vehicle.burning = 4 + Math.random() * 4;
    if (vehicle.health <= 0) this.explodeVehicle(vehicle, source);
  }

  explodeVehicle(vehicle: Vehicle, source: DamageSource): void {
    if (vehicle.exploded) return;
    const byPlayer = source.player || vehicle.lastHitByPlayer;
    vehicle.exploded = true;
    vehicle.explodedAt = this.time;
    vehicle.wrecked = true;
    vehicle.burning = 0;
    vehicle.health = 0;
    vehicle.color = 0x141414;
    vehicle.siren = false;
    vehicle.throttle = 0;
    this.emitFx('explosion', vehicle.pos.x, vehicle.pos.y + 1, vehicle.pos.z, 1);
    const occupants = vehicle.passengers.filter((p): p is Actor => p !== null);
    for (const p of occupants) {
      this.leaveVehicle(p);
      this.damageActor(p, 500, { player: p.role === 'player', silent: true }, 0, 5, 0);
    }
    for (const actor of this.actors) {
      if (!actor.alive || actor.vehicle || occupants.includes(actor)) continue;
      const dx = actor.pos.x - vehicle.pos.x;
      const dz = actor.pos.z - vehicle.pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 9.5) continue;
      const k = 1 - dist / 9.5;
      this.damageActor(actor, 130 * k, { player: byPlayer, silent: true }, (dx / (dist || 1)) * 7 * k, 3 + 5 * k, (dz / (dist || 1)) * 7 * k);
    }
    for (const other of this.vehicles) {
      if (other === vehicle || other.wrecked) continue;
      const dx = other.pos.x - vehicle.pos.x;
      const dz = other.pos.z - vehicle.pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 8) continue;
      const k = 1 - dist / 8;
      other.vel.x += (dx / (dist || 1)) * 7 * k;
      other.vel.z += (dz / (dist || 1)) * 7 * k;
      this.damageVehicle(other, 460 * k, { player: byPlayer, silent: true });
    }
    if (byPlayer) this.crime(vehicle.spec.police ? 50 : 22);
  }

  /** 溺水：持续掉血，直到死亡 */
  drown(actor: Actor, dt: number): void {
    this.damageActor(actor, 22 * dt, { player: false, silent: true });
  }

  // ---------------------------------------------------------------- 上下车

  /** 让车里的角色下车（被拽下来或自己下车），落在车身右侧 */
  leaveVehicle(actor: Actor): void {
    const vehicle = actor.vehicle;
    if (!vehicle) return;
    const sx = Math.sin(vehicle.yaw);
    const cx = Math.cos(vehicle.yaw);
    const side = vehicle.spec.width / 2 + 0.75;
    const x = vehicle.pos.x - cx * side;
    const z = vehicle.pos.z + sx * side;
    actor.pos.set(x, this.groundAt(x, z), z);
    actor.vehicle = null;
    if (vehicle.passengers[actor.seat] === actor) vehicle.passengers[actor.seat] = null;
    if (vehicle.driver === actor) vehicle.driver = null;
    actor.seat = -1;
    if (actor.alive) actor.setState('idle');
  }

  /** 坐进座位；座位上已有人则先把对方拽下来。返回是否成功 */
  enterVehicle(actor: Actor, vehicle: Vehicle, seat = 0): boolean {
    if (seat < 0 || seat >= vehicle.passengers.length || vehicle.wrecked) return false;
    const occupant = vehicle.passengers[seat];
    if (occupant && occupant !== actor) this.leaveVehicle(occupant);
    if (actor.vehicle) this.leaveVehicle(actor);
    vehicle.passengers[seat] = actor;
    if (seat === 0) vehicle.driver = actor;
    actor.vehicle = vehicle;
    actor.seat = seat;
    actor.vel.set(0, 0, 0);
    actor.airborne = false;
    actor.setState('sit');
    return true;
  }

  /** 每帧把车里角色的位置同步到座位上 */
  private syncSeats(): void {
    for (const vehicle of this.vehicles) {
      if (!vehicle.driver && vehicle.passengers.every((p) => p === null)) continue;
      const sx = Math.sin(vehicle.yaw);
      const cx = Math.cos(vehicle.yaw);
      for (let seat = 0; seat < vehicle.passengers.length; seat++) {
        const actor = vehicle.passengers[seat];
        if (!actor) continue;
        const offset = seatPosition(vehicle.spec, seat);
        actor.pos.set(vehicle.pos.x + cx * offset[0] + sx * offset[2], vehicle.pos.y + offset[1], vehicle.pos.z - sx * offset[0] + cx * offset[2]);
        actor.yaw = vehicle.yaw;
        actor.speed = Math.abs(vehicle.speed);
      }
    }
  }

  // ---------------------------------------------------------------- 角色移动

  /**
   * 按控制器写入的速度推进一个角色：跟随地面、跳跃与坠落、落水、与静态世界/载具/其他角色的碰撞。
   * 水平速度直接取自 vel，竖直速度在 vy。
   */
  moveActor(actor: Actor, dt: number): void {
    const p = actor.pos;
    const fromX = p.x;
    const fromZ = p.z;
    const ground = groundHeight(this.city, p.x, p.z);
    const inWater = Number.isNaN(ground);
    actor.inWater = inWater;
    if (actor.airborne) {
      actor.vy -= 22 * dt;
      p.y += actor.vy * dt;
      p.x += actor.vel.x * dt;
      p.z += actor.vel.z * dt;
      if (inWater) {
        if (p.y < WATER_LEVEL - 0.3) {
          actor.airborne = false;
          actor.vel.set(0, 0, 0);
        }
      } else if (p.y <= ground) {
        p.y = ground;
        actor.airborne = false;
        actor.vel.x *= 0.25;
        actor.vel.z *= 0.25;
      }
    } else if (inWater) {
      p.y = Math.max(p.y - 0.5 * dt, WATER_LEVEL - 1.2);
      p.x += actor.vel.x * dt * 0.35;
      p.z += actor.vel.z * dt * 0.35;
      this.drown(actor, dt);
    } else {
      const dy = ground - p.y;
      if (dy >= -0.35) p.y = ground;
      else actor.airborne = true;
      p.x += actor.vel.x * dt;
      p.z += actor.vel.z * dt;
    }
    if (!this.collision.resolveCircle(p.x, p.z, actor.radius, p.y + 0.25, p.y + 1.65, this.push)) {
      this.push.x = p.x;
      this.push.z = p.z;
    }
    p.x = this.push.x;
    p.z = this.push.z;
    for (const vehicle of this.vehicles) this.pushActorFromVehicle(actor, vehicle);
    // 与其他角色软分离，避免叠在一起；迎面相遇时各自往自己右侧让，否则会头顶头互相顶住、谁都走不过去
    const moveX = actor.vel.x;
    const moveZ = actor.vel.z;
    const moveLength = Math.hypot(moveX, moveZ) || 1;
    const hx = moveX / moveLength;
    const hz = moveZ / moveLength;
    for (const other of this.actors) {
      if (other === actor || !other.alive || other.vehicle || other.state === 'down') continue;
      const dx = p.x - other.pos.x;
      const dz = p.z - other.pos.z;
      const d2 = dx * dx + dz * dz;
      // 只在真正重叠时才推开。检查范围要是比 ACTOR_SPACE 大，推开量在这个范围之外就成了负数，变成把对方吸过来的力：
      // 角色会被吸在别人身边的一圈里出不去，绕着对方打转
      if (d2 >= ACTOR_SPACE * ACTOR_SPACE || d2 < 1e-6) continue;
      const d = Math.sqrt(d2);
      // 对方站着不动（等灯的行人、站着的玩家）时，走动的角色全部让开。各让一半的话，走动的一方会以三分之一的步速
      // 把站着的人一路推着走：既挪动了别人，自己也只是慢下来，绕障也判断不出「前面被挡住了」。
      // 玩家推开人群时不在此列，否则站着不动的行人会像柱子一样把路堵死
      const push = (ACTOR_SPACE - d) * (actor.role !== 'player' && other.speed < 0.3 ? 1 : 0.5);
      p.x += (dx / d) * push;
      p.z += (dz / d) * push;
      // 对方也在走、而且和我的方向相反：让路的幅度随「正对程度」增大
      if (other.speed < 0.3) continue;
      const headOn = Math.max(0, -(hx * other.vel.x + hz * other.vel.z) / other.speed);
      if (headOn < 0.2) continue;
      const side = (ACTOR_SPACE - d) * 0.45 * headOn;
      p.x -= hz * side;
      p.z += hx * side;
    }
    actor.speed = Math.hypot(actor.vel.x, actor.vel.z);
    actor.movedX = p.x - fromX;
    actor.movedZ = p.z - fromZ;
  }

  /** 把站在车身上（或被车门夹住）的角色推到车外 */
  private pushActorFromVehicle(actor: Actor, vehicle: Vehicle): void {
    if (actor.vehicle === vehicle) return;
    const dx = actor.pos.x - vehicle.pos.x;
    const dz = actor.pos.z - vehicle.pos.z;
    const reach = vehicle.spec.length / 2 + 1.5;
    if (dx * dx + dz * dz > reach * reach) return;
    if (actor.pos.y > vehicle.pos.y + vehicle.spec.height + 0.05 || actor.pos.y + 1.7 < vehicle.pos.y) return;
    toVehicleLocal(vehicle, dx, dz, this.local);
    const hx = vehicle.spec.width / 2 + actor.radius;
    const hz = vehicle.spec.length / 2 + actor.radius;
    if (Math.abs(this.local.x) >= hx || Math.abs(this.local.z) >= hz) return;
    const px = hx - Math.abs(this.local.x);
    const pz = hz - Math.abs(this.local.z);
    let ox = 0;
    let oz = 0;
    if (px < pz) ox = (this.local.x < 0 ? -1 : 1) * px;
    else oz = (this.local.z < 0 ? -1 : 1) * pz;
    const sx = Math.sin(vehicle.yaw);
    const cx = Math.cos(vehicle.yaw);
    actor.pos.x += cx * ox + sx * oz;
    actor.pos.z += -sx * ox + cx * oz;
  }

  // ---------------------------------------------------------------- 每帧推进

  /** 角色身上的通用计时：状态时长、动画相位、倒地程度、后坐力衰减 */
  updateActorCommon(actor: Actor, dt: number): void {
    actor.stateTime += dt;
    actor.fireCooldown -= dt;
    actor.aimTime += dt;
    actor.recoil *= Math.exp(-11 * dt);
    actor.animPhase += (actor.speed > 0.2 ? 6.283 * (0.55 + 0.17 * actor.speed) : 1.4) * dt;
    const lying = actor.state === 'dead' || actor.state === 'down';
    actor.lie += ((lying ? 1 : 0) - actor.lie) * (1 - Math.exp(-9 * dt));
    if (lying && actor.airborne) actor.tumble += 5 * dt;
    else actor.tumble *= Math.exp(-5 * dt);
    if (actor.panicTime > 0) actor.panicTime -= dt;
    if (actor.state === 'down' && actor.stateTime > 2.6 && !actor.airborne) {
      actor.setState(actor.panicTime > 0 ? 'flee' : 'idle');
    }
  }

  /** 推进全部载具及其相互碰撞、撞人与撞道具 */
  updateVehicles(dt: number): void {
    const list = this.vehicles;
    for (const vehicle of list) stepVehicle(this, vehicle, dt);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) collideVehicles(this, list[i], list[j]);
    }
    for (const vehicle of list) {
      this.runOverActors(vehicle);
      this.hitProps(vehicle);
    }
    this.syncSeats();
    this.updateProps(dt);
  }

  /** 行人网络与车流系统标记的回收在本帧末统一执行 */
  sweep(): void {
    for (let i = this.actors.length - 1; i >= 0; i--) {
      const actor = this.actors[i];
      const gone =
        actor.remove ||
        (actor.role !== 'player' && ((actor.state === 'dead' && actor.stateTime > 30) || (actor.inWater && actor.stateTime > 4)));
      if (gone) this.actors.splice(i, 1);
    }
    for (let i = this.vehicles.length - 1; i >= 0; i--) {
      if (this.vehicles[i].remove) this.vehicles.splice(i, 1);
    }
  }

  /** 特效事件被消费后调用：清空本帧的事件与道具变更 */
  endFrame(): void {
    this.fx.length = 0;
    this.propChanges.length = 0;
  }

  private runOverActors(vehicle: Vehicle): void {
    const speed = Math.abs(vehicle.speed);
    if (speed < 2.5) return;
    const hw = vehicle.spec.width / 2 + 0.35;
    const hl = vehicle.spec.length / 2 + 0.3;
    for (const actor of this.actors) {
      // 已经被撞飞的等落地再说；刚被撞过的短时间内不再重复计算伤害
      if (actor.vehicle || actor.airborne || (actor.state === 'dead' && actor.stateTime > 0.4)) continue;
      if (this.time - actor.runOverAt < 0.6) continue;
      const dx = actor.pos.x - vehicle.pos.x;
      const dz = actor.pos.z - vehicle.pos.z;
      const reach = hl + 1;
      if (dx * dx + dz * dz > reach * reach) continue;
      if (actor.pos.y > vehicle.pos.y + 1.3 || actor.pos.y + 1.7 < vehicle.pos.y) continue;
      toVehicleLocal(vehicle, dx, dz, this.local);
      if (Math.abs(this.local.x) > hw || Math.abs(this.local.z) > hl) continue;
      actor.runOverAt = this.time;
      actor.airborne = true;
      actor.vy = Math.min(8, 2.5 + speed * 0.16);
      actor.vel.set(vehicle.vel.x * 0.9, 0, vehicle.vel.z * 0.9);
      actor.pos.y += 0.1;
      this.emitFx('hit', actor.pos.x, actor.pos.y + 1, actor.pos.z, 1);
      // 车要是玩家自己在开：停着被警车顶走之后撞到人，不记在玩家头上
      const driving = vehicle.isPlayerDriven && driverAtFault(vehicle);
      this.damageActor(actor, speed * 5 + 8, { player: driving, vehicle, silent: true }, 0, 0, 0);
      if (driving) this.crime(this.crimeFor(actor, !actor.alive) + 4);
      // 撞到人只掉一点车速
      vehicle.vel.x *= 0.93;
      vehicle.vel.z *= 0.93;
    }
  }

  private hitProps(vehicle: Vehicle): void {
    const speed = Math.abs(vehicle.speed);
    if (speed < 2) return;
    const hw = vehicle.spec.width / 2 + 0.35;
    const hl = vehicle.spec.length / 2 + 0.4;
    const cx0 = Math.floor((vehicle.pos.x - hl) / PROP_CELL);
    const cx1 = Math.floor((vehicle.pos.x + hl) / PROP_CELL);
    const cz0 = Math.floor((vehicle.pos.z - hl) / PROP_CELL);
    const cz1 = Math.floor((vehicle.pos.z + hl) / PROP_CELL);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const cell = this.propCells.get((cx + 4096) * 16384 + (cz + 4096));
        if (!cell) continue;
        for (const prop of cell) {
          if (prop.state !== 0) continue;
          toVehicleLocal(vehicle, prop.x - vehicle.pos.x, prop.z - vehicle.pos.z, this.local);
          if (Math.abs(this.local.x) > hw || Math.abs(this.local.z) > hl) continue;
          prop.state = 1;
          prop.vx = vehicle.vel.x * 0.45 + (Math.random() - 0.5) * 3;
          prop.vz = vehicle.vel.z * 0.45 + (Math.random() - 0.5) * 3;
          prop.vy = 3 + speed * 0.12 + Math.random() * 2;
          prop.spin = 4 + Math.random() * 6;
          this.flyingProps.push(prop);
          this.propChanges.push(prop);
          this.emitFx('crash', prop.x, prop.y + 0.6, prop.z, 0.25);
          if (prop.type === 'lamp' || prop.type === 'hydrant') this.damageVehicle(vehicle, 10, { player: vehicle.isPlayerDriven, silent: true });
          vehicle.vel.x *= 0.985;
          vehicle.vel.z *= 0.985;
        }
      }
    }
  }

  private updateProps(dt: number): void {
    for (let i = this.flyingProps.length - 1; i >= 0; i--) {
      const prop = this.flyingProps[i];
      prop.vy -= 18 * dt;
      prop.x += prop.vx * dt;
      prop.y += prop.vy * dt;
      prop.z += prop.vz * dt;
      prop.tilt += prop.spin * dt;
      const ground = this.groundAt(prop.x, prop.z);
      if (prop.vy < 0 && prop.y <= ground + 0.15) {
        prop.state = 2;
        prop.y = ground;
        prop.tilt = Math.PI / 2;
        prop.spin = 0;
        this.flyingProps.splice(i, 1);
        this.propChanges.push(prop);
      }
    }
  }

  // ---------------------------------------------------------------- 拾取物

  spawnPickup(kind: PickupKind, x: number, z: number, amount: number, life = 0, item: WeaponId | null = null): Pickup {
    const pickup: Pickup = {
      id: 100000 + this.pickups.length * 7 + Math.floor(Math.random() * 6),
      kind,
      item,
      amount,
      x,
      y: this.groundAt(x, z),
      z,
      active: true,
      respawnAt: 0,
      expireAt: life > 0 ? this.time + life : 0,
    };
    this.pickups.push(pickup);
    return pickup;
  }

  /** 刷新到期的拾取物，并让玩家拾取脚下的东西。返回本帧被拾取的数量 */
  updatePickups(dt: number): number {
    void dt;
    for (let i = this.pickups.length - 1; i >= 0; i--) {
      const pickup = this.pickups[i];
      if (!pickup.active && pickup.respawnAt > 0 && this.time >= pickup.respawnAt) pickup.active = true;
      if (pickup.active && pickup.expireAt > 0 && this.time >= pickup.expireAt) {
        this.pickups.splice(i, 1);
        continue;
      }
      if (pickup.expireAt === 0 && !pickup.active && pickup.respawnAt === 0) this.pickups.splice(i, 1);
    }
    const player = this.player;
    if (!player || !player.alive) return 0;
    let taken = 0;
    for (const pickup of this.pickups) {
      if (!pickup.active) continue;
      const dx = pickup.x - player.pos.x;
      const dz = pickup.z - player.pos.z;
      if (dx * dx + dz * dz > 1.7 || Math.abs(pickup.y - player.pos.y) > 2) continue;
      if (!this.onPickup(pickup)) continue;
      pickup.active = false;
      taken++;
      if (pickup.kind === 'weapon' || pickup.kind === 'health' || pickup.kind === 'armor') pickup.respawnAt = this.time + 75;
    }
    return taken;
  }

}
