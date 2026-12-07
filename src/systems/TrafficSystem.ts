import { angleDiff, clamp, dampAngle, yawFromDir } from '@/core/math';
import { OUTFITS, TRAFFIC_MIX, VEHICLES, WEAPONS, type Look, type VehicleType } from '@/data/gameplay';
import { Actor, steerPastObstacle } from '@/entities/Actor';
import { Vehicle } from '@/entities/Vehicle';
import { aiShoot } from '@/systems/PlayerSystem';
import { COLS, ORIGIN_X, ORIGIN_Z, PITCH, ROWS } from '@/world/constants';
import { canWalk, type PedEdge, type PedGraph } from '@/world/PedGraph';
import { DIR_YAW, RIGHT_X, RIGHT_Z, RoadNetwork, axisOfDir, dirIndex, signalColor } from '@/world/RoadNetwork';
import type { World } from '@/World';

/**
 * 街道上的生命：民用车的交通 AI、路边停放的车、行人、帮派成员。
 * 车辆和行人都只在玩家周围一圈距离内存在，远了就回收，近了再生成，所以城市看起来总是满满的。
 */

const OUTER_LANE = 5.25;
const INNER_LANE = 1.75;
const TRAFFIC_TARGET = 26;
const PED_TARGET = 34;
const TRAFFIC_DESPAWN = 235;
const PED_DESPAWN = 145;
/** 路边停放的车：在这个半径内生成，超出回收；总数有上限，要与渲染层的实例容量相称 */
const PARK_RADIUS = 200;
const PARK_DESPAWN = 260;
const PARK_TARGET = 80;

export interface LaneResult {
  steer: number;
  throttle: number;
  brake: number;
  /** 大于 0 表示已经接近下一个路口，调用方应该推进路线 */
  progress: number;
}

/** 随机搭配一套着装 */
export function randomLook(role: 'ped' | 'cop' | 'gang'): Look {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)];
  const skin = pick(OUTFITS.ped.skin);
  const hair = pick(OUTFITS.ped.hair);
  if (role === 'cop') return { skin, hair, shirt: OUTFITS.cop.shirt[0], pants: OUTFITS.cop.pants[0], shoes: OUTFITS.cop.shoes[0], hat: OUTFITS.cop.hat };
  if (role === 'gang') return { skin, hair, shirt: pick(OUTFITS.gang.shirt), pants: pick(OUTFITS.gang.pants), shoes: pick(OUTFITS.gang.shoes), hat: null };
  return { skin, hair, shirt: pick(OUTFITS.ped.shirt), pants: pick(OUTFITS.ped.pants), shoes: pick(OUTFITS.ped.shoes), hat: null };
}

/** 从路口 b 驶离时的下一个路口：不调头，直行优先，其次右转 */
export function chooseNext(net: RoadNetwork, b: number, previous: number): number {
  const node = net.nodes[b];
  const options: number[] = [];
  for (const edgeId of node.edges) {
    const next = net.otherEnd(net.edges[edgeId], b);
    if (next !== previous) options.push(next);
  }
  if (options.length === 0) return previous;
  const from = net.nodes[previous];
  const d1 = dirIndex(Math.sign(node.x - from.x), Math.sign(node.z - from.z));
  let total = 0;
  const weights = options.map((next) => {
    const other = net.nodes[next];
    const d2 = dirIndex(Math.sign(other.x - node.x), Math.sign(other.z - node.z));
    const w = d2 === d1 ? 3 : RIGHT_X[d1] * (other.x - node.x) + RIGHT_Z[d1] * (other.z - node.z) > 0 ? 1.3 : 0.9;
    total += w;
    return w;
  });
  let roll = Math.random() * total;
  for (let k = 0; k < options.length; k++) {
    roll -= weights[k];
    if (roll <= 0) return options[k];
  }
  return options[options.length - 1];
}

/** 车辆在从 a 驶向 b 这一段车道上的进度：s 是沿车道中心线离起点的距离，leg 是这段路的长度 */
function laneProgress(net: RoadNetwork, x: number, z: number, a: number, b: number, lane: number, out: { s: number; leg: number; d1: number }): void {
  const A = net.nodes[a];
  const B = net.nodes[b];
  const dx = Math.sign(B.x - A.x);
  const dz = Math.sign(B.z - A.z);
  const d1 = dirIndex(dx, dz);
  const ax = A.x + RIGHT_X[d1] * lane;
  const az = A.z + RIGHT_Z[d1] * lane;
  out.s = (x - ax) * dx + (z - az) * dz;
  out.leg = Math.abs(B.x - A.x) + Math.abs(B.z - A.z);
  out.d1 = d1;
}

/**
 * 让车辆沿车道从 a 经 b 驶向 c：按「前视点」求转向，并按弯道与允许速度决定油门和刹车。
 * 车道中心线在路口处用一段二次贝塞尔曲线把两段直道连起来，右转弯道短、左转弯道长。
 */
export function followLane(net: RoadNetwork, v: Vehicle, a: number, b: number, c: number, lane: number, allowedSpeed: number, out: LaneResult): void {
  const A = net.nodes[a];
  const B = net.nodes[b];
  const C = net.nodes[c];
  const dx1 = Math.sign(B.x - A.x);
  const dz1 = Math.sign(B.z - A.z);
  const d1 = dirIndex(dx1, dz1);
  const dx2 = Math.sign(C.x - B.x);
  const dz2 = Math.sign(C.z - B.z);
  const d2 = dirIndex(dx2, dz2);
  const ax = A.x + RIGHT_X[d1] * lane;
  const az = A.z + RIGHT_Z[d1] * lane;
  const s = (v.pos.x - ax) * dx1 + (v.pos.z - az) * dz1;
  const leg = Math.abs(B.x - A.x) + Math.abs(B.z - A.z);
  const turning = d1 !== d2;
  const corner = turning ? (RIGHT_X[d1] * dx2 + RIGHT_Z[d1] * dz2 > 0 ? 7 : 12) : 4;
  const cornerStart = leg - corner;

  // 前视点：车速越快看得越远
  const look = clamp(5 + Math.abs(v.speed) * 0.5, 6, 16);
  let tx: number;
  let tz: number;
  if (s + look <= cornerStart) {
    tx = ax + dx1 * (s + look);
    tz = az + dz1 * (s + look);
  } else if (s + look <= cornerStart + corner * 2) {
    const t = (s + look - cornerStart) / (corner * 2);
    const u = 1 - t;
    const q0x = ax + dx1 * cornerStart;
    const q0z = az + dz1 * cornerStart;
    const vpx = B.x + lane * (RIGHT_X[d1] + RIGHT_X[d2]);
    const vpz = B.z + lane * (RIGHT_Z[d1] + RIGHT_Z[d2]);
    const q1x = B.x + RIGHT_X[d2] * lane + dx2 * corner;
    const q1z = B.z + RIGHT_Z[d2] * lane + dz2 * corner;
    tx = u * u * q0x + 2 * u * t * vpx + t * t * q1x;
    tz = u * u * q0z + 2 * u * t * vpz + t * t * q1z;
  } else {
    const beyond = s + look - cornerStart - corner * 2;
    tx = B.x + RIGHT_X[d2] * lane + dx2 * (corner + beyond);
    tz = B.z + RIGHT_Z[d2] * lane + dz2 * (corner + beyond);
  }

  const err = angleDiff(v.yaw, yawFromDir(tx - v.pos.x, tz - v.pos.z));
  out.steer = clamp(err * 2.4, -1, 1);
  let limit = allowedSpeed;
  if (turning) {
    const toCorner = cornerStart - s;
    if (toCorner < 16) limit = Math.min(limit, (corner < 10 ? 5.5 : 8) + Math.max(0, toCorner) * 0.55);
  }
  if (Math.abs(err) > 0.6) limit = Math.min(limit, 4);
  const diff = limit - v.speed;
  out.throttle = clamp(diff * 0.4, 0, 1);
  out.brake = clamp(-diff * 0.3, 0, 1);
  out.progress = s - (leg - 6);
}

/** 红灯约束：路口有信号灯且当前是红灯时，返回允许速度（越接近停止线越小）；已经越过停止线则不管 */
function lightConstraint(net: RoadNetwork, world: World, v: Vehicle): number {
  if (!net.isJunction(v.routeB)) return Infinity;
  const p = progress;
  laneProgress(net, v.pos.x, v.pos.z, v.routeA, v.routeB, v.lane, p);
  const dist = p.leg - 9.5 - v.spec.length / 2 - p.s;
  if (dist < 0) return Infinity;
  const color = signalColor(axisOfDir(p.d1), world.time);
  if (color === 'green' || (color === 'yellow' && dist < 7)) return Infinity;
  return Math.max(0, dist - 1) * 0.9;
}

const progress = { s: 0, leg: 0, d1: 0 };
const result: LaneResult = { steer: 0, throttle: 0, brake: 0, progress: 0 };
const roadPoint = { x: 0, z: 0, yaw: 0, axis: 'ns' as 'ns' | 'ew', dist: 0 };
const steering = { x: 0, z: 0 };

/** 前方有没有车或人挡路：返回留出安全距离后允许的速度，前方畅通时为 Infinity */
function senseAhead(world: World, v: Vehicle): number {
  const fx = -Math.sin(v.yaw);
  const fz = -Math.cos(v.yaw);
  const lx = Math.cos(v.yaw);
  const lz = -Math.sin(v.yaw);
  const half = v.spec.length / 2;
  const sensor = 7 + Math.abs(v.speed) * 1.2;
  let gap = Infinity;
  for (const other of world.vehicles) {
    if (other === v) continue;
    const dx = other.pos.x - v.pos.x;
    const dz = other.pos.z - v.pos.z;
    const reach = sensor + other.spec.length / 2 + 2;
    if (dx * dx + dz * dz > reach * reach || Math.abs(other.pos.y - v.pos.y) > 2) continue;
    const ahead = dx * fx + dz * fz;
    if (ahead < 0 || ahead > sensor + other.spec.length / 2) continue;
    if (Math.abs(dx * lx + dz * lz) > (v.spec.width + other.spec.width) * 0.42) continue;
    gap = Math.min(gap, ahead - half - other.spec.length / 2);
  }
  for (const actor of world.actors) {
    if (!actor.alive || actor.vehicle || actor.pos.y > v.pos.y + 1.5) continue;
    const dx = actor.pos.x - v.pos.x;
    const dz = actor.pos.z - v.pos.z;
    const reach = sensor + 2;
    if (dx * dx + dz * dz > reach * reach) continue;
    const ahead = dx * fx + dz * fz;
    if (ahead < 0 || ahead > sensor) continue;
    if (Math.abs(dx * lx + dz * lz) > v.spec.width * 0.5 + 0.5) continue;
    gap = Math.min(gap, ahead - half - 0.3);
    // 玩家站在路中间挡道：按喇叭
    if (actor.role === 'player' && world.time - v.hornTimer > 2.2 && Math.abs(v.speed) < 1) {
      v.hornTimer = world.time;
      world.emitFx('horn', v.pos.x, v.pos.y + 1, v.pos.z, 0.7);
    }
  }
  return gap === Infinity ? Infinity : Math.max(0, gap - 2.5) * 1.1;
}

/** 该位置是否在玩家（相机）的视野里 */
function inView(x: number, z: number, focusX: number, focusZ: number, viewYaw: number): boolean {
  const dx = x - focusX;
  const dz = z - focusZ;
  const dist = Math.hypot(dx, dz);
  if (dist < 45) return true;
  if (dist > 175) return false;
  return (-Math.sin(viewYaw) * dx - Math.cos(viewYaw) * dz) / dist > 0.35;
}

export class TrafficSystem {
  private spawnTimer = 0.5;
  private parkTimer = 0.2;
  /** 已经生成的停放车：键是停放位在 city.parkingSpots 里的序号 */
  private readonly parked = new Map<number, Vehicle>();
  /** 开局预填期间为 true：此时不看玩家朝哪，周围直接填满 */
  private filling = false;

  constructor(private readonly world: World) {}

  /** 世界重置后调用：忘掉登记过的停放车，让补充计时从头开始 */
  reset(): void {
    this.parked.clear();
    this.spawnTimer = 0.5;
    this.parkTimer = 0.2;
  }

  /** 开局时把玩家周围一次填满，免得头几秒街上空荡荡 */
  populate(focusX: number, focusZ: number, viewYaw: number, density: number): void {
    this.filling = true;
    for (let i = 0; i < 14; i++) this.maintain(0.5, focusX, focusZ, viewYaw, density);
    this.filling = false;
  }

  /**
   * 玩家瞬间换了个地方（在医院或警察局外重生）时调用：
   * 回收离新位置太远的车辆与行人，再把周围填满，否则街道要过好几秒才重新热闹起来。
   */
  refocus(focusX: number, focusZ: number, viewYaw: number, density: number): void {
    const world = this.world;
    for (const vehicle of world.vehicles) {
      if (vehicle.controller === 'player' || vehicle.controller === 'mission') continue;
      if ((vehicle.pos.x - focusX) ** 2 + (vehicle.pos.z - focusZ) ** 2 > PARK_DESPAWN * PARK_DESPAWN) this.retire(vehicle);
    }
    for (const actor of world.actors) {
      if (actor.role !== 'ped' || actor.vehicle) continue;
      if (!actor.keep && (actor.pos.x - focusX) ** 2 + (actor.pos.z - focusZ) ** 2 > PED_DESPAWN * PED_DESPAWN) actor.remove = true;
    }
    // 立刻清掉打了回收标记的，下面的补足才数得准
    world.sweep();
    this.populate(focusX, focusZ, viewYaw, density);
  }

  /** (x, z) 附近 range 米内是否停着车 */
  private vehicleNear(x: number, z: number, range: number): boolean {
    for (const v of this.world.vehicles) {
      const dx = v.pos.x - x;
      const dz = v.pos.z - z;
      if (dx * dx + dz * dz < range * range) return true;
    }
    return false;
  }

  private randomType(): VehicleType {
    let total = 0;
    for (const [, weight] of TRAFFIC_MIX) total += weight;
    let roll = Math.random() * total;
    for (const [type, weight] of TRAFFIC_MIX) {
      roll -= weight;
      if (roll <= 0) return type;
    }
    return 'sedan';
  }

  /** 回收一辆车和车里的人 */
  private retire(vehicle: Vehicle): void {
    vehicle.remove = true;
    for (const passenger of vehicle.passengers) if (passenger) passenger.remove = true;
  }

  /** 在玩家视野之外的道路上生成一辆行驶中的车 */
  private spawnCar(focusX: number, focusZ: number, viewYaw: number): boolean {
    const world = this.world;
    const net = world.city.roadNetwork;
    for (let tries = 0; tries < 10; tries++) {
      const angle = Math.random() * 6.2832;
      const dist = 95 + Math.random() * 75;
      const x = focusX + Math.cos(angle) * dist;
      const z = focusZ + Math.sin(angle) * dist;
      // dist 是随机点到最近道路中心线的距离；放宽到 14 米，反正最后用的是吸附到路上的点
      if (!net.snapToRoad(x, z, roadPoint) || roadPoint.dist > 14) continue;
      if (!this.filling && inView(x, z, focusX, focusZ, viewYaw)) continue;
      // 行驶方向：六成概率朝玩家驶来，其余反向
      let d: number;
      let columnA: number;
      let columnB: number;
      let rowA: number;
      let rowB: number;
      if (roadPoint.axis === 'ns') {
        const column = clamp(Math.round((roadPoint.x - ORIGIN_X) / PITCH), 0, COLS);
        const f = (z - ORIGIN_Z) / PITCH;
        const toward = focusZ < z ? 3 : 2;
        d = Math.random() < 0.6 ? toward : toward === 3 ? 2 : 3;
        rowB = clamp(d === 3 ? Math.floor(f + 1e-6) : Math.ceil(f - 1e-6), 0, ROWS);
        rowA = clamp(rowB + (d === 3 ? 1 : -1), 0, ROWS);
        columnA = columnB = column;
      } else {
        const row = clamp(Math.round((roadPoint.z - ORIGIN_Z) / PITCH), 0, ROWS);
        const f = (x - ORIGIN_X) / PITCH;
        const toward = focusX < x ? 0 : 1;
        d = Math.random() < 0.6 ? toward : toward === 0 ? 1 : 0;
        columnB = clamp(d === 0 ? Math.ceil(f - 1e-6) : Math.floor(f + 1e-6), 0, COLS);
        columnA = clamp(columnB + (d === 0 ? -1 : 1), 0, COLS);
        rowA = rowB = row;
      }
      const behind = net.nodeAt(columnA, rowA);
      const ahead = net.nodeAt(columnB, rowB);
      if (!behind || !ahead || behind === ahead) continue;
      const lane = Math.random() < 0.8 ? OUTER_LANE : INNER_LANE;
      const px = roadPoint.x + RIGHT_X[d] * lane;
      const pz = roadPoint.z + RIGHT_Z[d] * lane;
      if (this.vehicleNear(px, pz, 10)) continue;
      const vehicle = world.spawnVehicle(this.randomType(), px, pz, DIR_YAW[d]);
      vehicle.controller = 'traffic';
      vehicle.lane = lane;
      vehicle.routeA = behind.id;
      vehicle.routeB = ahead.id;
      vehicle.routeC = chooseNext(net, ahead.id, behind.id);
      vehicle.handbrake = false;
      vehicle.speed = 9;
      vehicle.vel.set(-Math.sin(vehicle.yaw) * 9, 0, -Math.cos(vehicle.yaw) * 9);
      world.enterVehicle(world.spawnActor(new Actor('ped', randomLook('ped'), { scale: 0.9 + Math.random() * 0.16 }), px, pz), vehicle, 0);
      return true;
    }
    return false;
  }

  private spawnPed(focusX: number, focusZ: number, viewYaw: number, graph: PedGraph): boolean {
    const world = this.world;
    for (let tries = 0; tries < 8; tries++) {
      const angle = Math.random() * 6.2832;
      const dist = 55 + Math.random() * 50;
      const x = focusX + Math.cos(angle) * dist;
      const z = focusZ + Math.sin(angle) * dist;
      if (!this.filling && inView(x, z, focusX, focusZ, viewYaw)) continue;
      const node = graph.nearest(x, z, 22);
      if (!node || world.isBlocked(node.x, world.groundAt(node.x, node.z), node.z)) continue;
      const actor = world.spawnActor(new Actor('ped', randomLook('ped'), { scale: 0.9 + Math.random() * 0.16 }), node.x, node.z);
      actor.node = node.id;
      actor.prevNode = -1;
      return true;
    }
    return false;
  }

  private spawnGang(group: string, x: number, z: number): void {
    const world = this.world;
    for (let tries = 0; tries < 6; tries++) {
      const px = x + (Math.random() - 0.5) * 22;
      const pz = z + (Math.random() - 0.5) * 22;
      const y = world.groundAt(px, pz);
      if (world.isBlocked(px, y, pz)) continue;
      const actor = world.spawnActor(new Actor('gang', randomLook('gang')), px, pz);
      actor.gang = group;
      actor.yaw = Math.random() * 6.2832;
      return;
    }
  }

  /** 按与玩家的距离回收太远的，并补足车流、停放的车、行人与帮派成员 */
  private maintain(dt: number, focusX: number, focusZ: number, viewYaw: number, density: number): void {
    const world = this.world;
    this.spawnTimer -= dt;
    this.parkTimer -= dt;
    if (this.parkTimer <= 0) {
      this.parkTimer = 0.5;
      const spots = world.city.parkingSpots;
      let spawned = 0;
      for (let i = 0; i < spots.length && spawned < 5; i++) {
        const spot = spots[i];
        const known = this.parked.get(i);
        if (known) {
          if (known.remove || known.controller !== 'none' || known.driver) this.parked.delete(i);
          continue;
        }
        const d2 = (spot.x - focusX) ** 2 + (spot.z - focusZ) ** 2;
        // 离玩家太近的位置不凭空出现一辆车；玩家正看着的方向、110 米内的空位也先留着，等移开视线再补
        if (d2 > PARK_RADIUS * PARK_RADIUS || d2 < 22 * 22 || this.vehicleNear(spot.x, spot.z, 4)) continue;
        if (!this.filling && d2 < 110 * 110 && inView(spot.x, spot.z, focusX, focusZ, viewYaw)) continue;
        if (this.parked.size >= PARK_TARGET) break;
        const wanted = spot.vehicle as VehicleType | null;
        const car = world.spawnVehicle(wanted && VEHICLES[wanted] ? wanted : this.randomType(), spot.x, spot.z, spot.yaw);
        car.controller = 'none';
        this.parked.set(i, car);
        spawned++;
      }
    }
    if (this.spawnTimer > 0) return;
    this.spawnTimer = 0.4;

    let cars = 0;
    let peds = 0;
    const gangCounts = new Map<string, number>();
    for (const vehicle of world.vehicles) {
      if (vehicle.controller === 'player' || vehicle.controller === 'police' || vehicle.controller === 'mission') continue;
      const d2 = (vehicle.pos.x - focusX) ** 2 + (vehicle.pos.z - focusZ) ** 2;
      if (vehicle.wrecked) {
        if (d2 > 120 * 120 || world.time - vehicle.explodedAt > 45) this.retire(vehicle);
      } else if (vehicle.controller === 'traffic') {
        if (d2 > TRAFFIC_DESPAWN * TRAFFIC_DESPAWN) this.retire(vehicle);
        else cars++;
      } else if (!vehicle.driver && d2 > PARK_DESPAWN * PARK_DESPAWN) {
        this.retire(vehicle);
      }
    }
    const carTarget = Math.round(TRAFFIC_TARGET * density);
    for (let k = 0; k < 2 && cars < carTarget; k++) if (this.spawnCar(focusX, focusZ, viewYaw)) cars++;

    for (const actor of world.actors) {
      const d2 = (actor.pos.x - focusX) ** 2 + (actor.pos.z - focusZ) ** 2;
      if (actor.role === 'gang') {
        // 倒下的成员要等尸体消失后才补人，否则清场类任务会打不完
        gangCounts.set(actor.gang, (gangCounts.get(actor.gang) ?? 0) + 1);
        if (d2 > 190 * 190) actor.remove = true;
      } else if (actor.role === 'ped') {
        // 开车的行人随车回收，也不占步行的名额；刚坐进车的司机位置还没同步到座位上，更不能按离玩家的距离去算
        if (actor.vehicle) continue;
        if (!actor.keep && d2 > PED_DESPAWN * PED_DESPAWN) actor.remove = true;
        else peds++;
      }
    }
    const pedTarget = Math.round(PED_TARGET * density);
    for (let k = 0; k < 3 && peds < pedTarget; k++) if (this.spawnPed(focusX, focusZ, viewYaw, world.city.pedGraph)) peds++;

    const zones = world.city.gangZones;
    for (let index = 0; index < zones.length; index++) {
      const zone = zones[index];
      const d2 = (zone.x - focusX) ** 2 + (zone.z - focusZ) ** 2;
      if (d2 > 170 * 170) continue;
      const group = 'zone' + index;
      const count = gangCounts.get(group) ?? 0;
      for (let k = count; k < 3; k++) this.spawnGang(group, zone.x, zone.z);
    }
  }

  update(dt: number, focusX: number, focusZ: number, viewYaw: number, density: number): void {
    this.maintain(dt, focusX, focusZ, viewYaw, density);
    const world = this.world;
    const net = world.city.roadNetwork;
    const player = world.player;

    for (const vehicle of world.vehicles) {
      if (vehicle.wrecked || (vehicle.controller !== 'traffic' && !vehicle.fleeing)) continue;
      if (vehicle.panicTime > 0) vehicle.panicTime -= dt;
      // 被玩家袭击过的车会不顾红灯加速逃离
      let allowed = vehicle.spec.cruise * (vehicle.panicTime > 0 ? 1.8 : 1);
      allowed = Math.min(allowed, senseAhead(world, vehicle));
      if (vehicle.panicTime <= 0 && !vehicle.fleeing) allowed = Math.min(allowed, lightConstraint(net, world, vehicle));
      followLane(net, vehicle, vehicle.routeA, vehicle.routeB, vehicle.routeC, vehicle.lane, allowed, result);
      vehicle.steerInput = result.steer;
      vehicle.throttle = result.throttle;
      vehicle.brake = result.brake;
      vehicle.handbrake = false;
      if (result.progress > 0) {
        const next = chooseNext(net, vehicle.routeC, vehicle.routeB);
        vehicle.routeA = vehicle.routeB;
        vehicle.routeB = vehicle.routeC;
        vehicle.routeC = next;
      }
    }

    // 枪声与爆炸吓到附近的行人
    for (const event of world.fx) {
      if (event.kind !== 'shot' && event.kind !== 'explosion') continue;
      const radius = event.kind === 'shot' ? 30 : 65;
      for (const actor of world.actors) {
        if (actor.role !== 'ped' || !actor.alive || actor.vehicle || actor.panicTime > 3) continue;
        const dx = actor.pos.x - event.x;
        const dz = actor.pos.z - event.z;
        if (dx * dx + dz * dz < radius * radius) world.panicActor(actor, event.x, event.z, 6 + Math.random() * 5);
      }
    }

    for (const actor of world.actors) {
      if (actor.role === 'ped' && actor.alive) this.updatePed(world.city.pedGraph, actor, dt);
      else if (actor.role === 'gang' && actor.alive) this.updateGang(actor, player, dt);
    }
  }

  /** 行人：沿人行道网络走到下一个路口节点，按信号灯过街，受惊时背对威胁逃跑 */
  private updatePed(graph: PedGraph, actor: Actor, dt: number): void {
    if (actor.state === 'down') {
      actor.vel.x = 0;
      actor.vel.z = 0;
      return;
    }
    if (actor.panicTime > 0) {
      const dx = actor.pos.x - actor.threatX;
      const dz = actor.pos.z - actor.threatZ;
      const length = Math.hypot(dx, dz) || 1;
      // 每个人稍微偏一点方向，不至于排成一条直线
      const sway = Math.sin(actor.animPhase * 0.7 + actor.id) * 0.35;
      const x = dx / length - (dz / length) * sway;
      const z = dz / length + (dx / length) * sway;
      actor.vel.x = x * 5.2;
      actor.vel.z = z * 5.2;
      actor.yaw = dampAngle(actor.yaw, yawFromDir(x, z), 12, dt);
      actor.setState('flee');
      if (actor.panicTime - dt <= 0) {
        actor.node = -1;
        actor.prevNode = -1;
      }
      return;
    }
    if (actor.node < 0) {
      const near = graph.nearest(actor.pos.x, actor.pos.z, 80);
      actor.node = near ? near.id : -1;
      if (actor.node < 0) {
        actor.vel.x = 0;
        actor.vel.z = 0;
        actor.setState('idle');
        return;
      }
    }
    const node = graph.nodes[actor.node];
    const dx = node.x - actor.pos.x;
    const dz = node.z - actor.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.8) {
      // 选下一条边：不走来时的路，除非只能回头；要等红灯就停在路口
      const options: number[] = [];
      let backEdge: PedEdge | null = null;
      for (const edgeId of node.edges) {
        const edge = graph.edges[edgeId];
        const next = edge.a === node.id ? edge.b : edge.a;
        if (next === actor.prevNode) {
          backEdge = edge;
          continue;
        }
        if (canWalk(edge, this.world.time)) options.push(next);
      }
      if (options.length === 0 && backEdge && canWalk(backEdge, this.world.time)) options.push(actor.prevNode);
      if (options.length === 0) {
        actor.vel.x = 0;
        actor.vel.z = 0;
        actor.setState('wait');
        return;
      }
      actor.prevNode = actor.node;
      actor.node = options[Math.floor(Math.random() * options.length)];
      return;
    }
    const speed = 1.25 + (actor.id % 5) * 0.1;
    // 走向「所在这条边」上前方的某一点，而不是直接走向远处的节点：绕开障碍或者被挤开之后，走几步就能回到人行道中线上。
    // 直接走向节点的话，离节点越远回得越慢，绕过一辆车之后会斜着在车行道上走出几十米
    let dirX = dx / dist;
    let dirZ = dz / dist;
    const previous = graph.nodes[actor.prevNode];
    if (previous) {
      const edgeX = node.x - previous.x;
      const edgeZ = node.z - previous.z;
      const length = Math.hypot(edgeX, edgeZ);
      if (length > 1e-3) {
        const fromX = actor.pos.x - previous.x;
        const fromZ = actor.pos.z - previous.z;
        const along = (fromX * edgeX + fromZ * edgeZ) / length;
        const lateral = Math.abs(fromX * edgeZ - fromZ * edgeX) / length;
        // 偏得越远，瞄准的点也越远：回来的方向始终贴着这条边，不会在障碍物的拐角上猛拐回去
        const ahead = Math.min(length, Math.max(0, along) + 3 + lateral * 1.5);
        const toX = previous.x + (edgeX / length) * ahead - actor.pos.x;
        const toZ = previous.z + (edgeZ / length) * ahead - actor.pos.z;
        const toTarget = Math.hypot(toX, toZ);
        if (toTarget > 1e-3) {
          dirX = toX / toTarget;
          dirZ = toZ / toTarget;
        }
      }
    }
    steerPastObstacle(actor, dirX, dirZ, dt, steering);
    if (actor.turnBack) {
      // 两边都走不通（比如夹在墙和站着的人之间）：掉头回到上一个路口，从那里换一条路。
      // 不知道自己是从哪个路口走过来的（受惊乱跑之后），就当作已经掉过头，下一帧重新试
      actor.turnBack = false;
      if (actor.prevNode >= 0) {
        const head = actor.node;
        actor.node = actor.prevNode;
        actor.prevNode = head;
      }
      return;
    }
    actor.vel.x = steering.x * speed;
    actor.vel.z = steering.z * speed;
    actor.yaw = dampAngle(actor.yaw, yawFromDir(steering.x, steering.z), 9, dt);
    actor.setState('walk');
  }

  /** 帮派成员：没被招惹时在地盘上站着；招惹之后，离得近的拔枪追击玩家，追出一段距离就放弃 */
  private updateGang(actor: Actor, player: Actor | null, dt: number): void {
    if (actor.state === 'down') {
      actor.vel.x = 0;
      actor.vel.z = 0;
      return;
    }
    const tx = player ? (player.vehicle ? player.vehicle.pos.x : player.pos.x) : 0;
    const ty = player ? (player.vehicle ? player.vehicle.pos.y : player.pos.y) : 0;
    const tz = player ? (player.vehicle ? player.vehicle.pos.z : player.pos.z) : 0;
    const dx = tx - actor.pos.x;
    const dz = tz - actor.pos.z;
    const dist = Math.hypot(dx, dz) || 1;
    // 已经拔枪的追出 110 米才罢手；还没拔枪的只管 48 米内的事，不会隔着几个街区跑来围攻
    const engaged = actor.weapon === 'pistol' ? dist < 110 : dist < 48;
    if (!player || !player.alive || !this.world.gangProvoked || !engaged) {
      actor.aiming = false;
      actor.weapon = 'fist';
      actor.vel.x = 0;
      actor.vel.z = 0;
      actor.setState('idle');
      return;
    }
    const aim = yawFromDir(dx, dz);
    actor.yaw = dampAngle(actor.yaw, aim, 12, dt);
    // 刚发现玩家：先愣一下再开枪
    if (!actor.aiming) actor.fireCooldown = Math.max(actor.fireCooldown, 0.7 + Math.random() * 0.9);
    actor.weapon = 'pistol';
    actor.aiming = true;
    actor.aimYaw = aim;
    actor.setState('chase');
    if (dist > 11) {
      steerPastObstacle(actor, dx / dist, dz / dist, dt, steering);
      actor.vel.x = steering.x * 5.4;
      actor.vel.z = steering.z * 5.4;
    } else if (dist < 5) {
      actor.vel.x = (-dx / dist) * 3;
      actor.vel.z = (-dz / dist) * 3;
    } else {
      actor.vel.x = 0;
      actor.vel.z = 0;
    }
    if (dist < 32 && actor.fireCooldown <= 0 && this.world.lineOfSight(actor.pos.x, actor.pos.y + 1.5, actor.pos.z, tx, ty + 1.2, tz)) {
      actor.fireCooldown = 1.6 + Math.random() * 1.2;
      aiShoot(this.world, actor, player, WEAPONS.pistol, clamp(0.3 - dist * 0.008, 0.06, 0.3));
    }
  }
}
