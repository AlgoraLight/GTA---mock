import { angleDiff, clamp, damp, dampAngle, yawFromDir } from '@/core/math';
import { WEAPONS } from '@/data/gameplay';
import { Actor, steerPastObstacle } from '@/entities/Actor';
import { Vehicle } from '@/entities/Vehicle';
import { aiShoot } from '@/systems/PlayerSystem';
import { chooseNext, followLane, randomLook, type LaneResult } from '@/systems/TrafficSystem';
import { COLLISION_TAG, type StaticBox } from '@/world/Collision';
import { COLS, HALF_CORRIDOR, HALF_ROAD, ORIGIN_X, ORIGIN_Z, PITCH, ROWS, WATER_LEVEL } from '@/world/constants';
import { DIR_X, DIR_YAW, DIR_Z, RIGHT_X, RIGHT_Z } from '@/world/RoadNetwork';
import type { ElevatedZone } from '@/world/types';
import type { World } from '@/World';

/**
 * 通缉与警察。
 * 犯罪行为经 World.crime 汇成「热度」，按阈值换算成 1–5 星；星级决定出动的警车与步警数量。
 * 脱离所有警察的视线一段时间后星星开始闪烁并逐星消除，被再次看到则立刻停止。
 * 警车离得远时沿路网寻路逼近，看得见玩家时直接追撞；玩家步行时警车靠近后警察下车步战。
 * 一星时步警只会追上来逮捕，两星起开枪。三星起在玩家前方设路障，四星起出动直升机，五星出动特警防暴车。
 */

const THRESHOLDS = [0, 10, 60, 140, 240, 360] as const;
/** 各星级出动的警力：[警车, 步警]；特警防暴车与路障不计入 */
const RESPONSE: readonly (readonly [number, number])[] = [
  [0, 0],
  [0, 2],
  [2, 0],
  [3, 2],
  [4, 3],
  [5, 4],
];

/** 路障设在玩家前方的这段距离里；两次设卡之间至少隔这么久；玩家离得比这远就撤掉 */
const ROADBLOCK_AHEAD_MIN = 90;
const ROADBLOCK_AHEAD_MAX = 120;
const ROADBLOCK_COOLDOWN = 22;
const ROADBLOCK_RANGE = 200;
/** 路障的步警守在车后，玩家进到这个距离内才冲上来；再远一点的时候是站在原地开枪 */
const ROADBLOCK_HOLD = 30;
/** 特警防暴车：开到玩家这么近就减速下车；上一辆卸完人或者被打爆之后，隔这么久再来一辆 */
const SWAT_DEPLOY_RANGE = 45;
const SWAT_COOLDOWN = 14;
/** 直升机：悬停高度、水平速度上限、绕着玩家慢慢盘旋的半径与角速度 */
const HELI_HEIGHT = 40;
const HELI_SPEED = 30;
const HELI_ORBIT_RADIUS = 6;
const HELI_ORBIT_RATE = 0.45;

/** 路障的落点 */
export interface RoadblockPoint {
  x: number;
  z: number;
  /** 玩家驶来的方向（0 东、1 西、2 南、3 北），与 DIR_YAW / RIGHT_X 的下标一致 */
  d: number;
}

/**
 * 给前方设路障找一段合适的路面：玩家 (x, z) 朝 yaw 方向行驶，在正前方 minAhead 到 maxAhead 之间的同一条直路上找，
 * 由远及近。玩家不在路上、行驶方向与道路不平行、前方没有这么长的直路、落点在路口里或者高架桥面上时返回 false。
 * clear 用来再排除一些候选点：附近有车经过的位置不设卡，换近一点的候选点。
 */
export function findRoadblockPoint(
  net: World['city']['roadNetwork'],
  elevated: readonly ElevatedZone[],
  x: number,
  z: number,
  yaw: number,
  minAhead: number,
  maxAhead: number,
  out: RoadblockPoint,
  clear?: (x: number, z: number) => boolean,
): boolean {
  const road = { x: 0, z: 0, yaw: 0, axis: 'ns' as 'ns' | 'ew', dist: 0 };
  if (!net.snapToRoad(x, z, road) || road.dist > HALF_ROAD + 1.5) return false;
  const axis = road.axis;
  const line = axis === 'ns' ? road.x : road.z;
  const forwardX = -Math.sin(yaw);
  const forwardZ = -Math.cos(yaw);
  if ((axis === 'ns' ? Math.abs(forwardZ) : Math.abs(forwardX)) < 0.7) return false;
  const d = axis === 'ns' ? (forwardZ > 0 ? 2 : 3) : forwardX > 0 ? 0 : 1;
  for (let ahead = maxAhead; ahead >= minAhead; ahead -= 6) {
    if (!net.snapToRoad(x + DIR_X[d] * ahead, z + DIR_Z[d] * ahead, road) || road.axis !== axis) continue;
    // 必须还在玩家所在的这一条路上：路口被 T 掉或者到了城边时，吸附结果会变成横向的那条路
    if ((axis === 'ns' ? road.x : road.z) !== line || road.dist > HALF_ROAD) continue;
    const near = net.nearestNode(road.x, road.z);
    if (near && near.dist < HALF_CORRIDOR + 4) continue;
    let onBridge = false;
    for (const zone of elevated) {
      if (Math.abs(road.z - zone.z) < zone.halfWidth + 8 && road.x > zone.x0 - 8 && road.x < zone.x1 + 8) {
        onBridge = true;
        break;
      }
    }
    if (onBridge) continue;
    if (clear && !clear(road.x, road.z)) continue;
    out.x = road.x;
    out.z = road.z;
    out.d = d;
    return true;
  }
  return false;
}

/** 直升机：位置、姿态与探照灯的落点，渲染与声音每帧读取。没有直升机时 PoliceSystem.helicopter 为 null */
export interface HelicopterState {
  x: number;
  y: number;
  z: number;
  /** 机头朝向 */
  yaw: number;
  /** 加速时的低头、转弯时向转弯一侧的侧倾（弧度），都是 0–0.4 */
  pitch: number;
  roll: number;
  /** 探照灯照到的地面位置 */
  lightX: number;
  lightY: number;
  lightZ: number;
}

const roadPoint = { x: 0, z: 0, yaw: 0, axis: 'ns' as 'ns' | 'ew', dist: 0 };
const lane: LaneResult = { steer: 0, throttle: 0, brake: 0, progress: 0 };
const steering = { x: 0, z: 0 };

/** 该位置是否在玩家（相机）的视野里 */
function inView(x: number, z: number, focusX: number, focusZ: number, viewYaw: number): boolean {
  const dx = x - focusX;
  const dz = z - focusZ;
  const dist = Math.hypot(dx, dz);
  if (dist < 40) return true;
  return (-Math.sin(viewYaw) * dx - Math.cos(viewYaw) * dz) / (dist || 1) > 0.35;
}

/** 从路口 b 驶离时，在不走回头路的前提下选离 (x, z) 最近的那条路 */
function towardPoint(net: World['city']['roadNetwork'], b: number, previous: number, x: number, z: number): number {
  let best = previous;
  let bestDistance = Infinity;
  for (const edgeId of net.nodes[b].edges) {
    const other = net.nodes[net.otherEnd(net.edges[edgeId], b)];
    if (other.id === previous) continue;
    const d2 = (other.x - x) ** 2 + (other.z - z) ** 2;
    if (d2 < bestDistance) {
      bestDistance = d2;
      best = other.id;
    }
  }
  return best;
}

/** 找出位置 (x, z) 沿方向 d 行驶时身后与前方的两个路口 */
function nodesAlong(net: World['city']['roadNetwork'], x: number, z: number, d: number, out: { behind: number; ahead: number }): boolean {
  let columnA: number;
  let columnB: number;
  let rowA: number;
  let rowB: number;
  if (d >= 2) {
    const column = clamp(Math.round((x - ORIGIN_X) / PITCH), 0, COLS);
    const f = (z - ORIGIN_Z) / PITCH;
    rowB = clamp(d === 3 ? Math.floor(f + 1e-6) : Math.ceil(f - 1e-6), 0, ROWS);
    rowA = clamp(rowB + (d === 3 ? 1 : -1), 0, ROWS);
    columnA = columnB = column;
  } else {
    const row = clamp(Math.round((z - ORIGIN_Z) / PITCH), 0, ROWS);
    const f = (x - ORIGIN_X) / PITCH;
    columnB = clamp(d === 0 ? Math.ceil(f - 1e-6) : Math.floor(f + 1e-6), 0, COLS);
    columnA = clamp(columnB + (d === 0 ? -1 : 1), 0, COLS);
    rowA = rowB = row;
  }
  const behind = net.nodeAt(columnA, rowA);
  const ahead = net.nodeAt(columnB, rowB);
  if (!behind || !ahead || behind === ahead) return false;
  out.behind = behind.id;
  out.ahead = ahead.id;
  return true;
}

export class PoliceSystem {
  stars = 0;
  heat = 0;
  /** 星级是否正在闪烁（正在摆脱通缉） */
  blinking = false;
  /** 通缉等级变化时的回调，界面用它刷新 */
  onChange: (stars: number) => void = () => {};
  private unseen = 0;
  private blinkTimer = 0;
  private dispatchTimer = 0;
  private readonly nodes = { behind: -1, ahead: -1 };
  /** 当前的一处路障（两辆横着的警车与车后的步警）；没有时为 null */
  roadblock: { x: number; z: number; vehicles: Vehicle[]; cops: Actor[] } | null = null;
  /** 出动中的直升机；没有时为 null */
  helicopter: HelicopterState | null = null;
  private roadblockCooldown = 0;
  /** 路障的步警各自的岗位：守在那里，玩家靠近才出击 */
  private readonly posts = new Map<Actor, { x: number; z: number }>();
  /** 还在赶路的特警防暴车；卸完人、被打爆或者收队之后为 null。端到端测试要盯着它看特警车有没有被换过，所以是公开的 */
  swatVan: Vehicle | null = null;
  /** 离下一辆特警车出动还差多久 */
  private swatCooldown = 0;
  private heliLeaving = false;
  private heliLeaveTime = 0;
  private heliOrbit = 0;
  private heliVX = 0;
  private heliVY = 0;
  private heliVZ = 0;
  private readonly heliAway = { x: 0, z: 0 };
  private readonly roofBoxes: StaticBox[] = [];
  private readonly roadblockPoint: RoadblockPoint = { x: 0, z: 0, d: 0 };

  constructor(private readonly world: World) {
    world.onCrime = (amount) => this.addHeat(amount);
  }

  /** 玩家犯罪：累加热度并换算星级 */
  addHeat(amount: number): void {
    this.heat = Math.min(600, this.heat + amount);
    this.unseen = 0;
    this.blinking = false;
    this.blinkTimer = 0;
    this.recompute();
  }

  /** 清除通缉（喷漆店、重生） */
  clear(): void {
    this.heat = 0;
    this.stars = 0;
    this.blinking = false;
    this.onChange(0);
  }

  /** 直接设到指定星级（任务脚本用） */
  setStars(stars: number): void {
    this.heat = THRESHOLDS[clamp(Math.round(stars), 0, 5)];
    this.unseen = 0;
    this.blinking = false;
    this.recompute();
  }

  private recompute(): void {
    let stars = 0;
    for (let i = 1; i <= 5; i++) if (this.heat >= THRESHOLDS[i]) stars = i;
    if (stars === this.stars) return;
    this.stars = stars;
    this.onChange(stars);
  }

  /** 是否有警察看得见玩家 */
  private isSeen(player: Actor): boolean {
    const world = this.world;
    const px = player.pos.x;
    const py = player.pos.y + 1.2;
    const pz = player.pos.z;
    for (const actor of world.actors) {
      if (actor.role !== 'cop' || !actor.alive) continue;
      const dx = actor.pos.x - px;
      const dz = actor.pos.z - pz;
      const reach = actor.vehicle ? 120 : 80;
      if (dx * dx + dz * dz > reach * reach) continue;
      if (world.lineOfSight(actor.pos.x, actor.pos.y + 1.5, actor.pos.z, px, py, pz)) return true;
    }
    return false;
  }

  private retire(vehicle: Vehicle): void {
    vehicle.remove = true;
    for (const passenger of vehicle.passengers) if (passenger) passenger.remove = true;
  }

  update(dt: number, viewYaw: number, density: number): void {
    const world = this.world;
    const player = world.player;
    if (!player) return;

    if (this.stars > 0) {
      if (this.isSeen(player)) {
        this.unseen = 0;
        this.blinking = false;
        this.blinkTimer = 0;
      } else {
        this.unseen += dt;
        if (!this.blinking && this.unseen > 6 + this.stars * 2.5) this.blinking = true;
        if (this.blinking) {
          this.blinkTimer += dt;
          if (this.blinkTimer >= 3.5) {
            this.blinkTimer = 0;
            this.stars--;
            this.heat = this.stars === 0 ? 0 : THRESHOLDS[this.stars] - 1;
            if (this.stars === 0) this.blinking = false;
            this.onChange(this.stars);
          }
        }
      }
    }

    this.dispatchTimer -= dt;
    if (this.dispatchTimer <= 0) {
      this.dispatchTimer = 0.8;
      this.dispatch(player, viewYaw, density);
    }
    this.swatCooldown -= dt;
    this.updateRoadblock(player, dt);
    this.updateHelicopter(player, dt);
    for (const vehicle of world.vehicles) {
      if (vehicle.controller === 'police' && !vehicle.wrecked) this.driveCar(vehicle, player, dt);
    }
    for (const actor of world.actors) {
      if (actor.role === 'cop' && actor.alive && !actor.vehicle) this.updateCop(actor, player, dt);
    }
  }

  /** 按星级补足或裁减警力；通缉解除后让警察收队 */
  private dispatch(player: Actor, viewYaw: number, density: number): void {
    const world = this.world;
    const px = player.pos.x;
    const pz = player.pos.z;
    const scale = clamp(density, 0.5, 1.5);
    const response = RESPONSE[this.stars];
    const wantCars = Math.round(response[0] * scale) + (this.stars === 1 && player.vehicle ? 1 : 0);
    const wantCops = Math.round(response[1] * scale);
    let cars = 0;
    let cops = 0;
    let farthestCar: Vehicle | null = null;
    let farthestCarDistance = 0;
    let farthestCop: Actor | null = null;
    let farthestCopDistance = 0;

    for (const vehicle of world.vehicles) {
      if (vehicle.controller !== 'police' || vehicle.wrecked) continue;
      const distance = Math.hypot(vehicle.pos.x - px, vehicle.pos.z - pz);
      if (this.stars !== 0) {
        // 特警车不占警车的名额：它总是刚从离玩家最远的地方开过来，算进去的话满员的警力会把它当成多余的警车收走
        if (vehicle === this.swatVan) continue;
        cars++;
        if (distance > farthestCarDistance) {
          farthestCarDistance = distance;
          farthestCar = vehicle;
        }
      } else if (distance > 60) this.retire(vehicle);
      else {
        // 留在原地的警车熄火，车里的人下来待命，走远后再回收
        this.unload(vehicle);
        this.park(vehicle);
      }
    }
    // 上一辆特警车已经不在赶路了——被打爆，或者通缉解除时被当成普通警车收走、停下：从这里开始计冷却，到点再来一辆
    const van = this.swatVan;
    if (van && (van.wrecked || van.remove || van.controller !== 'police')) {
      this.swatVan = null;
      this.swatCooldown = SWAT_COOLDOWN;
    }
    for (const actor of world.actors) {
      if (actor.role !== 'cop' || !actor.alive) continue;
      // 坐在警车里的警察随车行动，不占步警的名额；否则超编时被裁掉的恰恰是还在赶路的那几个
      if (actor.vehicle) continue;
      const distance = Math.hypot(actor.pos.x - px, actor.pos.z - pz);
      if (this.stars === 0) {
        if (distance > 45) actor.remove = true;
        continue;
      }
      // 路障的步警是另外派的，不占追捕队伍的名额，否则名额全被守在几百米外的人占着
      if (this.posts.has(actor)) continue;
      cops++;
      if (distance > farthestCopDistance) {
        farthestCopDistance = distance;
        farthestCop = actor;
      }
    }
    if (this.stars === 0) return;
    if (cars > wantCars && farthestCar && farthestCarDistance > 90) this.retire(farthestCar);
    if (cops > wantCops && farthestCop && farthestCopDistance > 50) farthestCop.remove = true;
    if (cars < wantCars) this.spawnCar(px, pz, viewYaw, 'police');
    if (cops < wantCops) this.spawnCop(px, pz, viewYaw);
    // 五星：一辆载着特警的防暴车，上一辆卸完人或者被打爆之后隔一会儿再来一辆。
    // 没找到合适的生成位置就等下一次调度再试，不白白把冷却耗掉
    if (this.stars >= 5 && this.swatCooldown <= 0 && !this.swatVan) {
      const spawned = this.spawnCar(px, pz, viewYaw, 'swat');
      if (spawned) this.swatVan = spawned;
    }
  }

  /** 在视野外的道路上生成一辆载着警察、朝玩家方向驶来的警车；生成不了时返回 null */
  private spawnCar(px: number, pz: number, viewYaw: number, type: 'police' | 'swat'): Vehicle | null {
    const world = this.world;
    const net = world.city.roadNetwork;
    for (let tries = 0; tries < 10; tries++) {
      const angle = Math.random() * 6.2832;
      const dist = 100 + Math.random() * 70;
      const x = px + Math.cos(angle) * dist;
      const z = pz + Math.sin(angle) * dist;
      if (!net.snapToRoad(x, z, roadPoint) || roadPoint.dist > 14 || inView(x, z, px, pz, viewYaw)) continue;
      const d = roadPoint.axis === 'ns' ? (pz < z ? 3 : 2) : px < x ? 0 : 1;
      if (!nodesAlong(net, roadPoint.x, roadPoint.z, d, this.nodes)) continue;
      const vehicle = world.spawnVehicle(type, roadPoint.x + RIGHT_X[d] * 5.25, roadPoint.z + RIGHT_Z[d] * 5.25, DIR_YAW[d]);
      vehicle.controller = 'police';
      vehicle.siren = true;
      vehicle.lane = 5.25;
      vehicle.routeA = this.nodes.behind;
      vehicle.routeB = this.nodes.ahead;
      vehicle.routeC = chooseNext(net, this.nodes.ahead, this.nodes.behind);
      vehicle.handbrake = false;
      vehicle.speed = 12;
      vehicle.vel.set(-Math.sin(vehicle.yaw) * 12, 0, -Math.cos(vehicle.yaw) * 12);
      const swat = type === 'swat';
      const crew = Math.min(swat ? 4 : 2, vehicle.spec.seats);
      for (let seat = 0; seat < crew; seat++) {
        const cop = world.addActor(new Actor('cop', randomLook('cop'), { health: swat ? 220 : this.stars >= 4 ? 160 : 120 }));
        cop.weapon = 'pistol';
        world.enterVehicle(cop, vehicle, seat);
      }
      return vehicle;
    }
    return null;
  }

  /** 在视野外的人行道上生成一名步警 */
  private spawnCop(px: number, pz: number, viewYaw: number): boolean {
    const world = this.world;
    const graph = world.city.pedGraph;
    for (let tries = 0; tries < 10; tries++) {
      const angle = Math.random() * 6.2832;
      const dist = 45 + Math.random() * 35;
      const x = px + Math.cos(angle) * dist;
      const z = pz + Math.sin(angle) * dist;
      if (inView(x, z, px, pz, viewYaw)) continue;
      const node = graph.nearest(x, z, 20);
      if (!node || world.isBlocked(node.x, world.groundAt(node.x, node.z), node.z)) continue;
      const cop = world.addActor(new Actor('cop', randomLook('cop')));
      cop.pos.set(node.x, world.groundAt(node.x, node.z), node.z);
      cop.weapon = 'pistol';
      cop.setState('chase');
      return true;
    }
    return false;
  }

  /** 警车：看得见玩家就直线追撞，否则沿路网寻路逼近；卡住了就倒车；玩家步行时靠近后下车 */
  private driveCar(vehicle: Vehicle, player: Actor, dt: number): void {
    const world = this.world;
    const net = world.city.roadNetwork;
    const tx = player.vehicle ? player.vehicle.pos.x : player.pos.x;
    const tz = player.vehicle ? player.vehicle.pos.z : player.pos.z;
    const dist = Math.hypot(tx - vehicle.pos.x, tz - vehicle.pos.z);
    vehicle.deployCooldown -= dt;

    if (vehicle.reverseTime > 0) {
      vehicle.reverseTime -= dt;
      vehicle.throttle = 0;
      vehicle.brake = 1;
      vehicle.steerInput = vehicle.reverseSteer;
      vehicle.handbrake = false;
      vehicle.haltTime = 0;
      return;
    }
    vehicle.stuckTime = Math.abs(vehicle.speed) < 1 && vehicle.throttle > 0.5 ? vehicle.stuckTime + dt : 0;
    vehicle.haltTime = Math.abs(vehicle.speed) < 1.5 ? vehicle.haltTime + dt : 0;

    // 下车步战：开到近处停下；玩家没在开车（等灯、抛锚，或者车是被顶得在滑）时也下车来抓人；
    // 步行的玩家在 45 米内而警车停滞太久（被堵住、贴着墙）同样下车，不坐在车里干等。
    // 特警车不等玩家停车：追到近处就减速，四个人一起下来；被堵在近处也一样
    const target = player.vehicle;
    const playerOnFoot = !target;
    const swat = vehicle === this.swatVan;
    // 玩家是不是在开车，看的是车靠自己挣来的速度（Vehicle.earned）：被警车顶得滑出去的车不算在开
    const targetDriving = !!target && Math.abs(target.earned) > 1;
    const targetStopped = swat || !targetDriving;
    const arrive = dist < 20 || (playerOnFoot && dist < 45 && vehicle.haltTime > 1.2) || (swat && dist < SWAT_DEPLOY_RANGE && (dist < 26 || vehicle.haltTime > 1.2));
    if (arrive && targetStopped && Math.abs(vehicle.speed) < 3.5 && vehicle.deployCooldown <= 0) {
      vehicle.deployCooldown = 8;
      const crew = [...vehicle.passengers].filter((cop): cop is Actor => cop !== null);
      this.unload(vehicle);
      for (const cop of crew) {
        cop.setState('chase');
        cop.threatX = tx;
        cop.threatZ = tz;
      }
      this.park(vehicle);
      if (swat) {
        // 四个人都下来了，这辆车不再归特警管；冷却从这里算，隔一会儿再来一辆
        this.swatVan = null;
        this.swatCooldown = SWAT_COOLDOWN;
      }
      return;
    }

    if (vehicle.stuckTime > 1.3) {
      // 倒车脱困：倒车时反打方向，车头才会甩向目标
      const err = angleDiff(vehicle.yaw, yawFromDir(tx - vehicle.pos.x, tz - vehicle.pos.z));
      vehicle.reverseSteer = -clamp(err * 2.4, -1, 1);
      vehicle.reverseTime = 1.0;
      vehicle.stuckTime = 0;
      return;
    }

    // 看得见玩家（或者已经贴得很近）就直接逼近；隔着建筑时沿路网绕行
    const direct = dist < 62 && (dist < 14 || world.lineOfSight(vehicle.pos.x, vehicle.pos.y + 1.5, vehicle.pos.z, tx, player.pos.y + 1.2, tz));
    if (direct) {
      const lead = target ? 0.35 : 0.1;
      const gx = tx + player.vel.x * lead;
      const gz = tz + player.vel.z * lead;
      const err = angleDiff(vehicle.yaw, yawFromDir(gx - vehicle.pos.x, gz - vehicle.pos.z));
      // 目标已经在身后：刹住再倒车掉头（倒车时反打方向）
      const overshoot = Math.abs(err) > 2.2 && dist < 12;
      vehicle.steerInput = overshoot ? -clamp(err * 2.4, -1, 1) : clamp(err * 2.6, -1, 1);
      // 玩家步行：按剩余距离收油，停在 16 米外，不撞人；
      // 玩家开着车：追上去挤撞，相对车速封顶；
      // 玩家在车里但没在开（停着、被顶得在滑）：按剩余距离收油，停在离车心 5 米多的地方再下车。
      // 一头撞上去的话，停着的车会被一路顶出城——车辆低速时几乎没有阻力，被顶一下要滑出去十几米，警车追着再顶
      // 特警车到了近处先收油慢慢贴近，进了下车的距离就刹停
      let limit = playerOnFoot ? Math.min(14, Math.sqrt(12 * Math.max(0, dist - 16))) : Math.min(vehicle.spec.cruise * 1.6, Math.abs(target!.speed) + 9);
      if (target && !targetDriving) limit = Math.abs(target.speed) + Math.min(9, Math.sqrt(12 * Math.max(0, dist - 5.4)));
      if (swat && !playerOnFoot && dist < SWAT_DEPLOY_RANGE) limit = Math.min(limit, dist < 26 ? 0 : 6);
      const diff = (overshoot ? 0 : limit) - vehicle.speed;
      vehicle.throttle = overshoot ? 0 : clamp(diff * 0.4, 0, 1);
      vehicle.brake = overshoot ? 1 : clamp(-diff * 0.3, 0, 1);
      vehicle.handbrake = false;
      vehicle.path = null;
      return;
    }

    // 沿路网逼近：每 1.6 秒重新算一次到玩家的路线
    vehicle.routeTimer -= dt;
    if (vehicle.routeTimer <= 0 || !vehicle.path) {
      vehicle.routeTimer = 1.6;
      const from = net.nearestNode(vehicle.pos.x, vehicle.pos.z);
      const to = net.nearestNode(tx, tz);
      const path = from && to ? this.route(net, vehicle, from.node.id, to.node.id) : null;
      if (path) {
        vehicle.path = path;
        vehicle.pathIndex = 0;
      }
    }
    const path = vehicle.path;
    if (!path) return;
    const index = Math.min(vehicle.pathIndex, path.length - 2);
    // 路线只剩最后一段时，过了路口往哪边开选最靠近玩家的那条路
    const ahead = path[index + 2] ?? towardPoint(net, path[index + 1], path[index], tx, tz);
    followLane(net, vehicle, path[index], path[index + 1], ahead, vehicle.lane, vehicle.spec.cruise * 1.6, lane);
    vehicle.steerInput = lane.steer;
    vehicle.throttle = lane.throttle;
    vehicle.brake = lane.brake;
    vehicle.handbrake = false;
    if (lane.progress > 0 && vehicle.pathIndex < path.length - 2) vehicle.pathIndex++;
  }

  /**
   * 从警车到目标点的路口序列。两者离同一个路口最近时没有路可寻，
   * 就以离警车最近的相邻路口为起点，沿那段路开到该路口。
   */
  private route(net: World['city']['roadNetwork'], vehicle: Vehicle, from: number, to: number): number[] | null {
    if (from !== to) {
      const path = net.findPath(from, to);
      return path && path.length >= 2 ? path : null;
    }
    let best = -1;
    let bestDistance = Infinity;
    for (const edgeId of net.nodes[to].edges) {
      const other = net.nodes[net.otherEnd(net.edges[edgeId], to)];
      const d2 = (other.x - vehicle.pos.x) ** 2 + (other.z - vehicle.pos.z) ** 2;
      if (d2 < bestDistance) {
        bestDistance = d2;
        best = other.id;
      }
    }
    return best < 0 ? null : [best, to];
  }

  /** 让警车里的人全部下车（落在车身右侧），不动车辆本身 */
  private unload(vehicle: Vehicle): void {
    for (const cop of [...vehicle.passengers]) if (cop) this.world.leaveVehicle(cop);
  }

  /** 让警车熄火停在原地。没有控制器再给它写驾驶输入，必须清零并拉起手刹，否则它会按最后的油门一直冲出去 */
  private park(vehicle: Vehicle): void {
    vehicle.controller = 'none';
    vehicle.siren = false;
    vehicle.throttle = 0;
    vehicle.brake = 0;
    vehicle.steerInput = 0;
    vehicle.handbrake = true;
    vehicle.path = null;
  }

  /** 收队：立刻回收全部警车与步警（回到标题画面时用） */
  standDown(): void {
    this.heat = 0;
    this.blinking = false;
    this.unseen = 0;
    if (this.stars !== 0) {
      this.stars = 0;
      this.onChange(0);
    }
    for (const vehicle of this.world.vehicles) if (vehicle.controller === 'police') this.retire(vehicle);
    for (const actor of this.world.actors) if (actor.role === 'cop') actor.remove = true;
    this.helicopter = null;
    this.clearRoadblock();
    this.swatVan = null;
    this.swatCooldown = 0;
    this.roadblockCooldown = 0;
  }

  // ---------------------------------------------------------------- 路障

  /** 三星起、玩家开车在路上跑的时候，隔一阵在前方设一处路障；通缉降下来或者玩家走远了就撤掉 */
  private updateRoadblock(player: Actor, dt: number): void {
    const block = this.roadblock;
    if (block && (this.stars < 3 || Math.hypot(block.x - player.pos.x, block.z - player.pos.z) > ROADBLOCK_RANGE)) this.clearRoadblock();
    this.roadblockCooldown -= dt;
    if (this.roadblock || this.stars < 3 || this.roadblockCooldown > 0) return;
    const vehicle = player.vehicle;
    if (!vehicle || Math.hypot(vehicle.vel.x, vehicle.vel.z) < 6) return;
    const point = this.roadblockPoint;
    const city = this.world.city;
    if (!findRoadblockPoint(city.roadNetwork, city.elevated, vehicle.pos.x, vehicle.pos.z, yawFromDir(vehicle.vel.x, vehicle.vel.z), ROADBLOCK_AHEAD_MIN, ROADBLOCK_AHEAD_MAX, point, this.roadClear)) {
      // 前方没有合适的路段（快到路口尽头、上了桥），或者整段都堵着车：过一会儿再看
      this.roadblockCooldown = 2;
      return;
    }
    this.roadblockCooldown = ROADBLOCK_COOLDOWN + Math.random() * 4;
    this.roadblock = this.buildRoadblock(point);
  }

  /** 路障能不能设在 (x, z)：附近有车就不行，凭空叠在一起会把两辆车弹开 */
  private readonly roadClear = (x: number, z: number): boolean => !this.world.vehicles.some((other) => Math.hypot(other.pos.x - x, other.pos.z - z) < 10);

  /** 两辆警车车头相对横在玩家这一侧的车道上，成一个尖头朝前的楔形；两名步警守在车后 */
  private buildRoadblock(point: RoadblockPoint): { x: number; z: number; vehicles: Vehicle[]; cops: Actor[] } {
    const world = this.world;
    const d = point.d;
    const fx = DIR_X[d];
    const fz = DIR_Z[d];
    const rx = RIGHT_X[d];
    const rz = RIGHT_Z[d];
    // right、forward 是相对路障中心，沿右方向与前进方向的偏移
    const place = (right: number, forward: number, toRight: number): Vehicle => {
      // 车身几乎横在路上，车头略微朝向玩家来的方向；toRight 为正表示车头指向右侧
      const car = world.spawnVehicle('police', point.x + rx * right + fx * forward, point.z + rz * right + fz * forward, yawFromDir(fx * 0.3 + rx * toRight, fz * 0.3 + rz * toRight));
      this.park(car);
      car.siren = true;
      return car;
    };
    // 两辆车一前一后错开、车头相对，把玩家这一侧的车道整个堵死，只往对向车道多占一点；对向的外侧车道还留着可以绕。
    // 两辆车之间只留一条缝，要过去只能硬闯或者绕到对向车道去
    const vehicles = [place(4.55, 0.6, -0.95), place(-0.35, -1, 0.95)];
    const cops: Actor[] = [];
    for (const right of [1.5, 4]) {
      const x = point.x + rx * right + fx * 3.4;
      const z = point.z + rz * right + fz * 3.4;
      if (world.isBlocked(x, world.groundAt(x, z), z)) continue;
      const cop = world.addActor(new Actor('cop', randomLook('cop'), { health: 140 }));
      cop.pos.set(x, world.groundAt(x, z), z);
      cop.yaw = DIR_YAW[d] + Math.PI;
      cop.weapon = 'pistol';
      cop.setState('chase');
      cops.push(cop);
      this.posts.set(cop, { x, z });
    }
    return { x: point.x, z: point.z, vehicles, cops };
  }

  /** 撤掉路障：步警收队；警车离玩家远就直接收走，近处留成一辆熄了警灯的空车，免得当着玩家的面消失 */
  private clearRoadblock(): void {
    const block = this.roadblock;
    if (!block) return;
    this.roadblock = null;
    for (const cop of block.cops) {
      this.posts.delete(cop);
      cop.remove = true;
    }
    const player = this.world.player;
    for (const vehicle of block.vehicles) {
      vehicle.siren = false;
      // 已经被撞爆、被别的系统接手（比如被玩家抢走）的，留给它们自己的流程处理
      if (vehicle.controller === 'none' && (!player || Math.hypot(vehicle.pos.x - player.pos.x, vehicle.pos.z - player.pos.z) > 90)) vehicle.remove = true;
    }
  }

  // ---------------------------------------------------------------- 直升机

  /** (x, z) 周围 radius 米内最高的建筑顶；周围没有建筑时返回 −Infinity */
  private roofHeight(x: number, z: number, radius: number): number {
    const boxes = this.world.collision.query(x - radius, z - radius, x + radius, z + radius, this.roofBoxes, COLLISION_TAG.building);
    let top = -Infinity;
    for (const box of boxes) if (box.maxY > top) top = box.maxY;
    return top;
  }

  /**
   * 四星起出动一架直升机：跟着玩家上空慢慢盘旋，探照灯照着玩家；星级降下来之后拉高飞走。
   * 直升机看得再清楚也不算「警察看得见玩家」：不然四星通缉永远甩不掉。
   */
  private updateHelicopter(player: Actor, dt: number): void {
    const world = this.world;
    const state = this.helicopter;
    const px = player.pos.x;
    const pz = player.pos.z;
    if (!state) {
      if (this.stars < 4) return;
      // 从远处的地平线外飞进来
      const angle = Math.random() * 6.2832;
      const x = px + Math.cos(angle) * 190;
      const z = pz + Math.sin(angle) * 190;
      const ground = world.groundAt(x, z);
      this.helicopter = { x, y: (Number.isNaN(ground) ? WATER_LEVEL : ground) + 75, z, yaw: yawFromDir(px - x, pz - z), pitch: 0, roll: 0, lightX: px, lightY: player.pos.y, lightZ: pz };
      this.heliLeaving = false;
      this.heliVX = ((px - x) / 190) * HELI_SPEED * 0.9;
      this.heliVY = 0;
      this.heliVZ = ((pz - z) / 190) * HELI_SPEED * 0.9;
      return;
    }

    let tx: number;
    let ty: number;
    let tz: number;
    if (this.stars >= 4) {
      // 悬停点在玩家上空沿一个小圈慢慢转，追车时略微赶到前面；楼顶比这个高度还高时要飞到楼顶上面去
      this.heliLeaving = false;
      this.heliOrbit += dt * HELI_ORBIT_RATE;
      tx = px + player.vel.x * 0.8 + Math.cos(this.heliOrbit) * HELI_ORBIT_RADIUS;
      tz = pz + player.vel.z * 0.8 + Math.sin(this.heliOrbit) * HELI_ORBIT_RADIUS;
      ty = Math.max(player.pos.y, this.roofHeight(px, pz, 5)) + HELI_HEIGHT;
    } else {
      // 撤走：朝远离玩家的方向拉高飞出视野，几秒后回收
      if (!this.heliLeaving) {
        this.heliLeaving = true;
        this.heliLeaveTime = 0;
        const dx = state.x - px;
        const dz = state.z - pz;
        const distance = Math.hypot(dx, dz) || 1;
        this.heliAway.x = state.x + (dx / distance) * 700;
        this.heliAway.z = state.z + (dz / distance) * 700;
      }
      this.heliLeaveTime += dt;
      if (this.heliLeaveTime > 5) {
        this.helicopter = null;
        return;
      }
      tx = this.heliAway.x;
      tz = this.heliAway.z;
      ty = state.y + 200;
    }

    // 带惯性的跟随：速度逐渐趋近「目标速度」（离得越远越快，有上限）
    const dx = tx - state.x;
    const dz = tz - state.z;
    const distance = Math.hypot(dx, dz);
    const speed = Math.min(HELI_SPEED, distance * 0.6);
    const ease = 1 - Math.exp(-dt / 0.8);
    const oldVX = this.heliVX;
    const oldVZ = this.heliVZ;
    this.heliVX += ((distance > 0.01 ? (dx / distance) * speed : 0) - this.heliVX) * ease;
    this.heliVZ += ((distance > 0.01 ? (dz / distance) * speed : 0) - this.heliVZ) * ease;
    this.heliVY += (clamp((ty - state.y) * 0.9, -10, this.heliLeaving ? 22 : 18) - this.heliVY) * ease;
    state.x += this.heliVX * dt;
    state.z += this.heliVZ * dt;
    state.y += this.heliVY * dt;
    // 不能钻进楼里：现在所在的位置和下一秒要到的位置，上方都要给旋翼留出空间。升得快、降得慢，免得贴着屋顶擦过去
    const here = world.groundAt(state.x, state.z);
    const ahead = world.groundAt(state.x + this.heliVX, state.z + this.heliVZ);
    const floor =
      Math.max(Number.isNaN(here) ? WATER_LEVEL : here, Number.isNaN(ahead) ? WATER_LEVEL : ahead, this.roofHeight(state.x, state.z, 5), this.roofHeight(state.x + this.heliVX, state.z + this.heliVZ, 5)) + 12;
    if (state.y < floor) state.y = Math.min(floor, state.y + 34 * dt);

    // 机头对着飞行方向；几乎不动的时候对着玩家
    const moving = Math.hypot(this.heliVX, this.heliVZ);
    state.yaw = dampAngle(state.yaw, moving > 6 ? yawFromDir(this.heliVX, this.heliVZ) : yawFromDir(px - state.x, pz - state.z), 2.5, dt);
    // 加速时低头，往哪边拐就往哪边侧倾：取这一帧速度的变化量在机身前后、左右方向上的分量。
    // 帧间隔为 0 时（仿真暂停）算不出加速度，只能当成 0：0 除以 0 是无效数，写进姿态之后就再也恢复不了，机身在画面上消失
    const turnX = dt > 1e-6 ? clamp((this.heliVX - oldVX) / dt, -40, 40) : 0;
    const turnZ = dt > 1e-6 ? clamp((this.heliVZ - oldVZ) / dt, -40, 40) : 0;
    const sin = Math.sin(state.yaw);
    const cos = Math.cos(state.yaw);
    state.pitch = damp(state.pitch, clamp((turnX * -sin + turnZ * -cos) * 0.007, -0.3, 0.3), 6, dt);
    state.roll = damp(state.roll, clamp((turnX * cos + turnZ * -sin) * 0.007, -0.3, 0.3), 6, dt);

    // 探照灯照着玩家脚下
    const lit = world.groundAt(px, pz);
    state.lightX = px;
    state.lightZ = pz;
    state.lightY = Number.isNaN(lit) ? WATER_LEVEL : lit;
  }

  /** 步警：追向玩家；一星贴身逮捕，两星起在射程内开枪 */
  private updateCop(cop: Actor, player: Actor, dt: number): void {
    const world = this.world;
    if (cop.state === 'down') {
      cop.vel.x = 0;
      cop.vel.z = 0;
      return;
    }
    const px = player.vehicle ? player.vehicle.pos.x : player.pos.x;
    const py = player.vehicle ? player.vehicle.pos.y : player.pos.y;
    const pz = player.vehicle ? player.vehicle.pos.z : player.pos.z;
    if (this.stars === 0 || !player.alive) {
      cop.aiming = false;
      cop.vel.x = 0;
      cop.vel.z = 0;
      cop.setState('idle');
      return;
    }
    const dx = px - cop.pos.x;
    const dz = pz - cop.pos.z;
    const dist = Math.hypot(dx, dz) || 1;
    const aim = yawFromDir(dx, dz);
    cop.yaw = dampAngle(cop.yaw, aim, 12, dt);

    // 路障的步警守在车后：玩家还在远处就原地持枪戒备，进了射程就站着开枪；玩家再走近，或者自己被撞离了岗位，才冲上去
    const post = this.posts.get(cop);
    if (post && dist > ROADBLOCK_HOLD && Math.hypot(cop.pos.x - post.x, cop.pos.z - post.z) < 3) {
      if (!cop.aiming && this.stars >= 2) cop.fireCooldown = Math.max(cop.fireCooldown, 0.5 + Math.random() * 0.6);
      cop.aiming = this.stars >= 2;
      cop.aimYaw = aim;
      cop.vel.x = 0;
      cop.vel.z = 0;
      cop.setState('chase');
      if (cop.aiming && dist < 34 && cop.fireCooldown <= 0 && this.world.lineOfSight(cop.pos.x, cop.pos.y + 1.5, cop.pos.z, px, py, pz)) {
        cop.fireCooldown = 1.2 + Math.random();
        aiShoot(this.world, cop, player, WEAPONS.pistol, 0.3);
      }
      return;
    }
    if (post) this.posts.delete(cop);

    // 逮捕：玩家步行时被贴身，或坐在停下的车里被围住
    const stoppedCar = player.vehicle !== null && Math.abs(player.vehicle.speed) < 1;
    if ((player.vehicle === null && dist < 1.6) || (stoppedCar && dist < 2.6)) cop.arrestTimer += dt;
    else cop.arrestTimer = Math.max(0, cop.arrestTimer - dt * 2);
    if ((player.vehicle === null && cop.arrestTimer > 0.6) || (stoppedCar && cop.arrestTimer > 1.6)) {
      cop.arrestTimer = -10;
      world.onBusted();
      return;
    }

    const shooting = this.stars >= 2 && dist < 34;
    const stopAt = shooting ? 7 : 1.1;
    if (dist > stopAt) {
      steerPastObstacle(cop, dx / dist, dz / dist, dt, steering);
      cop.vel.x = steering.x * 6.4;
      cop.vel.z = steering.z * 6.4;
    } else {
      cop.vel.x = 0;
      cop.vel.z = 0;
    }
    // 刚举枪对准玩家：先有个反应时间再开第一枪
    if (!cop.aiming && this.stars >= 2) cop.fireCooldown = Math.max(cop.fireCooldown, 0.5 + Math.random() * 0.6);
    cop.aiming = this.stars >= 2;
    cop.aimYaw = aim;
    cop.setState('chase');
    if (shooting && cop.fireCooldown <= 0 && world.lineOfSight(cop.pos.x, cop.pos.y + 1.5, cop.pos.z, px, py + 1.2, pz)) {
      cop.fireCooldown = 1.2 + Math.random() * 1.0;
      // 枪法随星级变准，离得越远越打不中
      aiShoot(world, cop, player, WEAPONS.pistol, clamp(0.25 + this.stars * 0.06 - dist * 0.012, 0.08, 0.55));
    }
  }
}
