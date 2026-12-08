import { Vector3 } from 'three';
import { clamp } from '@/core/math';
import type { VehicleSpec } from '@/data/gameplay';
import { WATER_LEVEL } from '@/world/constants';
import { groundHeight } from '@/world/ground';
import type { Actor } from './Actor';
import type { World } from '@/World';

/**
 * 载具：街机式车辆物理。
 * pos 在车辆中轴线的地面接触点，yaw 是车头朝向；vel 是世界坐标下的速度。
 * 纵向按「引擎推力 − 刹车 − 阻力」推进，侧向速度按抓地力指数衰减，转向角随车速变小；
 * 手刹会大幅降低侧向抓地，于是可以漂移。
 */

export type VehicleController = 'none' | 'player' | 'traffic' | 'police' | 'mission';

/** 车靠自己挣来的速度要超过这么多（米/秒），它撞到的东西才算司机干的 */
const RAM_SPEED = 2;

/**
 * 车靠自己挣来的速度里，冲向 (nx, nz) 方向的那一部分。判断一次碰撞算不算这辆车的司机干的只看它：
 * 被别的车顶出去的速度不在里面，所以停在原地被警车撞、被顶走之后又撞到的，都不算
 */
export function earnedToward(vehicle: Vehicle, nx: number, nz: number): number {
  return vehicle.earned * (-Math.sin(vehicle.yaw) * nx - Math.cos(vehicle.yaw) * nz);
}

/** 车压到人算不算司机的：得是靠着油门（或倒挡）的速度压过去的 */
export function driverAtFault(vehicle: Vehicle): boolean {
  return Math.abs(vehicle.earned) > RAM_SPEED && vehicle.earned * vehicle.speed > 0;
}

let nextId = 1;

export class Vehicle {
  readonly id = nextId++;
  readonly spec: VehicleSpec;
  controller: VehicleController = 'none';
  /** 系统标记：本帧结束后回收 */
  remove = false;
  /** 最近是否被玩家打坏过（爆炸时用来归属）与爆炸发生的游戏时间 */
  lastHitByPlayer = false;
  explodedAt = -1;

  pos = new Vector3();
  vel = new Vector3();
  yaw = 0;
  yawRate = 0;
  steer = 0;

  /** 每帧由控制器（玩家输入或 AI）写入的驾驶输入，范围 0–1 */
  throttle = 0;
  brake = 0;
  steerInput = 0;
  handbrake = false;

  health: number;
  /** 起火倒计时（秒）；0 表示没有着火 */
  burning = 0;
  exploded = false;
  wrecked = false;
  color: number;

  driver: Actor | null = null;
  readonly passengers: (Actor | null)[];

  braking = false;
  reversing = false;
  siren = false;
  airborne = false;
  vy = 0;
  /** 当前纵向速度（m/s，倒车为负） */
  speed = 0;
  /** 车身的俯仰与侧倾（只影响显示） */
  pitch = 0;
  roll = 0;
  wheelSpin = 0;
  inWater = false;
  /** 最近一次撞出声响的游戏时间，用来给撞击音限频 */
  lastCrash = -10;
  /**
   * 车速里靠自己挣来的那一部分（米/秒，沿车头方向，倒车为负）：踩油门、挂倒挡加上去的；
   * 阻力让车速按比例变慢时它跟着变慢，撞墙、被撞得弹回来也按比例减掉，被别的车顶快了不增加。
   * 碰撞算不算司机干的只看它（earnedToward、driverAtFault）
   */
  earned = 0;

  /** AI（交通与警察）的路线状态：从 A 经 B 驶向 C，lane 是车道中心线到道路中心线的距离 */
  routeA = -1;
  routeB = -1;
  routeC = -1;
  lane = 5.25;
  routeTimer = 0;
  stuckTime = 0;
  reverseTime = 0;
  panicTime = 0;
  /** 逃跑车（任务用）：像车流一样沿路网行驶，但不等红灯、离得再远也不回收 */
  fleeing = false;
  hornTimer = 0;
  deployCooldown = 0;
  /** 低速停滞的累计时间（秒） */
  haltTime = 0;
  /** 倒车脱困期间的转向：倒车时反打方向，车头才会甩向目标 */
  reverseSteer = 0;
  path: number[] | null = null;
  pathIndex = 0;

  constructor(spec: VehicleSpec, color?: number) {
    this.spec = spec;
    this.health = spec.health;
    this.passengers = new Array<Actor | null>(spec.seats).fill(null);
    this.color = color ?? spec.paints[Math.floor(Math.random() * spec.paints.length)];
  }

  get isPlayerDriven(): boolean {
    return this.controller === 'player';
  }
}

/** 车头方向的水平单位向量 */
export function vehicleForward(v: Vehicle, out: Vector3): Vector3 {
  return out.set(-Math.sin(v.yaw), 0, -Math.cos(v.yaw));
}

/** 把世界坐标下的水平位移换算到车辆的自身坐标系：x 向左、z 向后 */
export function toVehicleLocal(v: Vehicle, dx: number, dz: number, out: { x: number; z: number }): void {
  const c = Math.cos(v.yaw);
  const s = Math.sin(v.yaw);
  out.x = c * dx - s * dz;
  out.z = s * dx + c * dz;
}

/** 推进一步物理：纵向、侧向、转向、离地与落地、与静态世界和其它载具的碰撞 */
export function stepVehicle(world: World, v: Vehicle, dt: number): void {
  const spec = v.spec;
  const cosY = Math.cos(v.yaw);
  const sinY = Math.sin(v.yaw);
  const fx = -sinY;
  const fz = -cosY;
  const lx = cosY;
  const lz = -sinY;

  if (v.wrecked) {
    v.throttle = 0;
    v.brake = 0;
    v.steerInput = 0;
    v.handbrake = true;
  }
  let forwardSpeed = v.vel.x * fx + v.vel.z * fz;
  let sideSpeed = v.vel.x * lx + v.vel.z * lz;

  // 上一步之后车速又被碰撞改过（v.speed 是上一步物理算完时的纵向速度）。撞慢了，挣来的那部分按同样的比例变少；
  // 被撞得掉了个头就不算自己开出来的了；被别的车顶快了不算自己挣的，不跟着涨
  if (v.earned !== 0) {
    if (forwardSpeed * v.speed <= 0) v.earned = 0;
    else if (Math.abs(forwardSpeed) < Math.abs(v.speed)) v.earned *= Math.abs(forwardSpeed) / Math.abs(v.speed);
  }

  if (v.airborne) {
    v.vy -= 18 * dt;
    v.pos.y += v.vy * dt;
    v.yaw += v.yawRate * dt;
    v.yawRate *= Math.exp(-0.6 * dt);
  } else {
    // 引擎与刹车带来的加速度：它们改变的速度是司机自己挣来的
    let drive = 0;
    if (v.throttle > 0) {
      const ratio = clamp(Math.max(0, forwardSpeed) / spec.maxSpeed, 0, 1);
      drive += v.throttle * spec.accel * (1 - ratio * ratio * 0.8);
    }
    // 刹车键在车已停住或正在后退时是倒挡
    if (v.brake > 0) drive -= forwardSpeed > 0.6 ? v.brake * 26 : v.brake * spec.accel * 0.75;
    const resist = -(forwardSpeed * 0.06 + forwardSpeed * Math.abs(forwardSpeed) * 0.0024) - (v.handbrake ? clamp(forwardSpeed * 6, -14, 14) : 0);
    // 阻力让车速变慢多少，挣来的那部分也按同一个比例变慢；引擎这一步新挣来的再加到它上面
    if (v.earned !== 0 && forwardSpeed !== 0) {
      const slowed = forwardSpeed + resist * dt;
      if (slowed * forwardSpeed <= 0) v.earned = 0;
      else v.earned *= Math.abs(slowed / forwardSpeed);
    }
    v.earned += drive * dt;
    forwardSpeed += (drive + resist) * dt;
    forwardSpeed = clamp(forwardSpeed, -spec.reverseSpeed, spec.maxSpeed);
    // 挣来的速度不会比实际速度还大，方向也不会相反
    v.earned = clamp(v.earned, -Math.abs(forwardSpeed), Math.abs(forwardSpeed));
    if (v.earned * forwardSpeed < 0) v.earned = 0;
    sideSpeed *= Math.exp(-(v.handbrake ? 2.0 : spec.grip) * dt);

    const targetSteer = (v.steerInput * spec.steer) / (1 + Math.abs(forwardSpeed) * 0.05);
    v.steer += (targetSteer - v.steer) * (1 - Math.exp(-8 * dt));
    const yawTarget = (forwardSpeed / spec.wheelbase) * Math.tan(v.steer);
    const response = v.handbrake ? 2.4 : 9;
    v.yawRate += (yawTarget - v.yawRate) * (1 - Math.exp(-response * dt));
    v.yaw += v.yawRate * dt;
    v.vel.x = fx * forwardSpeed + lx * sideSpeed;
    v.vel.z = fz * forwardSpeed + lz * sideSpeed;
  }

  v.pos.x += v.vel.x * dt;
  v.pos.z += v.vel.z * dt;
  v.braking = v.brake > 0 && forwardSpeed > 0.6;
  v.reversing = forwardSpeed < -0.5;
  v.wheelSpin += (forwardSpeed / spec.wheelRadius) * dt;

  const ground = groundHeight(world.city, v.pos.x, v.pos.z);
  if (Number.isNaN(ground)) {
    // 飞在水面上空的车要等落到水面才算入水：否则从坡道上飞越水面时，一探到脚下的水就会悬在半空往下沉
    const overWater = v.airborne && v.pos.y > WATER_LEVEL + 0.25;
    v.inWater = !overWater;
    if (!overWater) {
      // 入水：熄火下沉，车里的人溺水
      v.airborne = false;
      v.vel.x *= Math.exp(-2.5 * dt);
      v.vel.z *= Math.exp(-2.5 * dt);
      v.pos.y = Math.max(v.pos.y - 0.8 * dt, WATER_LEVEL - 1.7);
      for (const p of v.passengers) if (p) world.drown(p, dt);
    }
  } else {
    v.inWater = false;
    if (v.airborne) {
      if (v.pos.y <= ground + 0.02) {
        const impact = -v.vy;
        v.pos.y = ground;
        v.airborne = false;
        v.vy = 0;
        if (impact > 9) {
          world.damageVehicle(v, (impact - 9) * 22, { player: v.isPlayerDriven, silent: true });
          world.emitFx('crash', v.pos.x, v.pos.y, v.pos.z, impact / 16);
        }
      }
    } else {
      const dy = ground - v.pos.y;
      if (dy > -0.45) {
        // 贴着地面走；vy 记录沿坡度的竖直速度，冲出坡道断崖时就是起跳速度。帧间隔为 0（仿真暂停）时算不出来，按 0 算
        v.pos.y = ground;
        v.vy = dt > 1e-6 ? clamp(dy / dt, -25, 25) : 0;
      } else {
        v.airborne = true;
      }
    }
  }
  v.speed = forwardSpeed;

  if (v.burning > 0) {
    v.burning -= dt;
    if (v.burning <= 0) world.explodeVehicle(v, { player: v.lastHitByPlayer });
  }

  collideStatic(world, v);
  updateBodyTilt(world, v, dt);
}

/** 用四个车轮处的地面高度算出车身的俯仰与侧倾，再加上加减速和转向带来的动态摆动 */
function updateBodyTilt(world: World, v: Vehicle, dt: number): void {
  const spec = v.spec;
  const fx = -Math.sin(v.yaw);
  const fz = -Math.cos(v.yaw);
  const lx = Math.cos(v.yaw);
  const lz = -Math.sin(v.yaw);
  const halfBase = spec.wheelbase / 2;
  const halfTrack = spec.width / 2 - 0.1;
  let pitch: number;
  let roll: number;
  if (v.airborne) {
    pitch = v.pitch;
    roll = v.roll;
  } else {
    const hFront = (groundOrRear(world, v, fx * halfBase + lx * halfTrack, fz * halfBase + lz * halfTrack) + groundOrRear(world, v, fx * halfBase - lx * halfTrack, fz * halfBase - lz * halfTrack)) / 2;
    const hRear = (groundOrRear(world, v, -fx * halfBase + lx * halfTrack, -fz * halfBase + lz * halfTrack) + groundOrRear(world, v, -fx * halfBase - lx * halfTrack, -fz * halfBase - lz * halfTrack)) / 2;
    pitch = Math.atan2(hFront - hRear, spec.wheelbase);
    const hLeft = (groundOrRear(world, v, lx * halfTrack + fx * halfBase, lz * halfTrack + fz * halfBase) + groundOrRear(world, v, lx * halfTrack - fx * halfBase, lz * halfTrack - fz * halfBase)) / 2;
    const hRight = (groundOrRear(world, v, -lx * halfTrack + fx * halfBase, -lz * halfTrack + fz * halfBase) + groundOrRear(world, v, -lx * halfTrack - fx * halfBase, -lz * halfTrack - fz * halfBase)) / 2;
    roll = Math.atan2(hLeft - hRight, halfTrack * 2);
  }
  // 动态摆动：加速时抬头、刹车时点头、转弯时向外侧倾
  const accel = v.throttle * spec.accel - (v.braking ? 14 : 0);
  pitch += accel * 0.0035;
  roll += v.yawRate * v.speed * 0.006;
  const k = 1 - Math.exp(-10 * dt);
  v.pitch += (pitch - v.pitch) * k;
  v.roll += (roll - v.roll) * k;
}

function groundOrRear(world: World, v: Vehicle, ox: number, oz: number): number {
  const h = groundHeight(world.city, v.pos.x + ox, v.pos.z + oz);
  return Number.isNaN(h) ? v.pos.y : h;
}

/**
 * 与静态碰撞盒（建筑、护栏等）的碰撞：在车的两个轴与世界两个轴上做分离轴检测，
 * 沿重叠最小的方向推出，按法向速度反弹并施加偏心碰撞带来的转动。
 */
function collideStatic(world: World, v: Vehicle): void {
  const spec = v.spec;
  const hw = spec.width / 2;
  const hl = spec.length / 2;
  const reach = hl + 1;
  const boxes = world.city.collision.query(v.pos.x - reach, v.pos.z - reach, v.pos.x + reach, v.pos.z + reach, world.scratchBoxes);
  if (boxes.length === 0) return;
  const fx = -Math.sin(v.yaw);
  const fz = -Math.cos(v.yaw);
  const lx = Math.cos(v.yaw);
  const lz = -Math.sin(v.yaw);
  const radiusX = hl * Math.abs(fx) + hw * Math.abs(lx);
  const radiusZ = hl * Math.abs(fz) + hw * Math.abs(lz);

  for (let pass = 0; pass < 2; pass++) {
    let bestOverlap = 0;
    let bnx = 0;
    let bnz = 0;
    let bcx = 0;
    let bcz = 0;
    for (let k = 0; k < boxes.length; k++) {
      const box = boxes[k];
      if (box.minY > v.pos.y + 1.5 || box.maxY < v.pos.y + 0.25) continue;
      const cx = (box.minX + box.maxX) / 2;
      const cz = (box.minZ + box.maxZ) / 2;
      const ex = (box.maxX - box.minX) / 2;
      const ez = (box.maxZ - box.minZ) / 2;
      const tx = v.pos.x - cx;
      const tz = v.pos.z - cz;
      let overlap = Infinity;
      let nx = 0;
      let nz = 0;
      let separated = false;
      const axis = (ax: number, az: number, boxRadius: number, vehicleRadius: number): void => {
        const d = tx * ax + tz * az;
        const o = boxRadius + vehicleRadius - Math.abs(d);
        if (o <= 0) {
          separated = true;
          return;
        }
        if (o < overlap) {
          overlap = o;
          const sign = d < 0 ? -1 : 1;
          nx = ax * sign;
          nz = az * sign;
        }
      };
      axis(fx, fz, ex * Math.abs(fx) + ez * Math.abs(fz), hl);
      if (!separated) axis(lx, lz, ex * Math.abs(lx) + ez * Math.abs(lz), hw);
      if (!separated) axis(1, 0, ex, radiusX);
      if (!separated) axis(0, 1, ez, radiusZ);
      if (!separated && overlap > bestOverlap) {
        bestOverlap = overlap;
        bnx = nx;
        bnz = nz;
        bcx = cx;
        bcz = cz;
      }
    }
    if (bestOverlap <= 0) return;
    v.pos.x += bnx * bestOverlap;
    v.pos.z += bnz * bestOverlap;
    const vn = v.vel.x * bnx + v.vel.z * bnz;
    if (vn < 0) {
      const impact = -vn;
      v.vel.x -= bnx * vn * 1.25;
      v.vel.z -= bnz * vn * 1.25;
      const rx = bcx - v.pos.x;
      const rz = bcz - v.pos.z;
      v.yawRate += (rx * bnz - rz * bnx) * impact * 0.03;
      if (impact > 3) {
        world.damageVehicle(v, (impact - 3) * 16, { player: v.isPlayerDriven, silent: true });
        world.emitFx('crash', v.pos.x + bnx * hl, v.pos.y + 0.6, v.pos.z + bnz * hl, Math.min(1, impact / 14));
      }
    }
  }
}

/** 两辆车相撞：分离轴求重叠，按质量分配推开量并交换法向动量 */
export function collideVehicles(world: World, a: Vehicle, b: Vehicle): void {
  const dx = b.pos.x - a.pos.x;
  const dz = b.pos.z - a.pos.z;
  const reach = (a.spec.length + b.spec.length) / 2 + 1;
  if (dx * dx + dz * dz > reach * reach) return;
  if (Math.abs(a.pos.y - b.pos.y) > 2.2) return;
  const afx = -Math.sin(a.yaw);
  const afz = -Math.cos(a.yaw);
  const alx = Math.cos(a.yaw);
  const alz = -Math.sin(a.yaw);
  const bfx = -Math.sin(b.yaw);
  const bfz = -Math.cos(b.yaw);
  const blx = Math.cos(b.yaw);
  const blz = -Math.sin(b.yaw);
  const ahl = a.spec.length / 2;
  const ahw = a.spec.width / 2;
  const bhl = b.spec.length / 2;
  const bhw = b.spec.width / 2;
  let overlap = Infinity;
  let nx = 0;
  let nz = 0;
  const axis = (ax: number, az: number): void => {
    const d = dx * ax + dz * az;
    const ra = ahl * Math.abs(ax * afx + az * afz) + ahw * Math.abs(ax * alx + az * alz);
    const rb = bhl * Math.abs(ax * bfx + az * bfz) + bhw * Math.abs(ax * blx + az * blz);
    const o = ra + rb - Math.abs(d);
    if (o <= 0) {
      overlap = -1;
      return;
    }
    if (o < overlap) {
      overlap = o;
      const sign = d < 0 ? -1 : 1;
      nx = ax * sign;
      nz = az * sign;
    }
  };
  axis(afx, afz);
  if (overlap >= 0) axis(alx, alz);
  if (overlap >= 0) axis(bfx, bfz);
  if (overlap >= 0) axis(blx, blz);
  if (overlap <= 0) return;

  const total = a.spec.mass + b.spec.mass;
  const shareA = b.spec.mass / total;
  const shareB = a.spec.mass / total;
  a.pos.x -= nx * overlap * shareA;
  a.pos.z -= nz * overlap * shareA;
  b.pos.x += nx * overlap * shareB;
  b.pos.z += nz * overlap * shareB;
  const vrel = (b.vel.x - a.vel.x) * nx + (b.vel.z - a.vel.z) * nz;
  if (vrel >= 0) return;
  const impulse = -vrel * 1.2;
  a.vel.x -= nx * impulse * shareA;
  a.vel.z -= nz * impulse * shareA;
  b.vel.x += nx * impulse * shareB;
  b.vel.z += nz * impulse * shareB;
  const impact = -vrel;
  if (impact > 3) {
    const cx = a.pos.x + nx * ahl * 0.7;
    const cz = a.pos.z + nz * ahl * 0.7;
    world.emitFx('crash', cx, a.pos.y + 0.7, cz, Math.min(1, impact / 14));
    // 谁撞的谁，只看各自靠自己挣来的速度里冲向对方的分量（earnedToward）：停在原地被警车撞到的车不算是它撞的警车，
    // 不然警察一顶通缉就往上涨；被顶出去之后惯性带出来的碰撞同理
    const aFault = earnedToward(a, nx, nz) > RAM_SPEED;
    const bFault = earnedToward(b, -nx, -nz) > RAM_SPEED;
    world.damageVehicle(a, (impact - 3) * 9, { player: bFault && b.isPlayerDriven, silent: true });
    world.damageVehicle(b, (impact - 3) * 9, { player: aFault && a.isPlayerDriven, silent: true });
    if (world.time - a.lastCrash > 0.5) {
      a.lastCrash = world.time;
      if ((a.isPlayerDriven && aFault) || (b.isPlayerDriven && bFault)) {
        const other = a.isPlayerDriven ? b : a;
        world.crime(other.spec.police ? 12 : 2);
      }
    }
  }
}
