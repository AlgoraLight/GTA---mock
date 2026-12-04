import { angleDiff, clamp, dampAngle, yawFromDir } from '@/core/math';
import { WEAPONS } from '@/data/gameplay';
import { Actor, steerPastObstacle } from '@/entities/Actor';
import { Vehicle } from '@/entities/Vehicle';
import { aiShoot } from '@/systems/PlayerSystem';
import { chooseNext, followLane, randomLook, type LaneResult } from '@/systems/TrafficSystem';
import { COLS, ORIGIN_X, ORIGIN_Z, PITCH, ROWS } from '@/world/constants';
import { DIR_YAW, RIGHT_X, RIGHT_Z } from '@/world/RoadNetwork';
import type { World } from '@/World';

/**
 * 通缉与警察。
 * 犯罪行为经 World.crime 汇成「热度」，按阈值换算成 1–5 星；星级决定出动的警车与步警数量。
 * 脱离所有警察的视线一段时间后星星开始闪烁并逐星消除，被再次看到则立刻停止。
 * 警车离得远时沿路网寻路逼近，看得见玩家时直接追撞；玩家步行时警车靠近后警察下车步战。
 * 一星时步警只会追上来逮捕，两星起开枪。
 */

const THRESHOLDS = [0, 10, 60, 140, 240, 360] as const;
/** 各星级出动的警力：[警车, 步警] */
const RESPONSE: readonly (readonly [number, number])[] = [
  [0, 0],
  [0, 2],
  [2, 0],
  [3, 2],
  [4, 3],
  [5, 4],
];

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
    for (const actor of world.actors) {
      if (actor.role !== 'cop' || !actor.alive) continue;
      // 坐在警车里的警察随车行动，不占步警的名额；否则超编时被裁掉的恰恰是还在赶路的那几个
      if (actor.vehicle) continue;
      const distance = Math.hypot(actor.pos.x - px, actor.pos.z - pz);
      if (this.stars === 0) {
        if (distance > 45) actor.remove = true;
        continue;
      }
      cops++;
      if (distance > farthestCopDistance) {
        farthestCopDistance = distance;
        farthestCop = actor;
      }
    }
    if (this.stars === 0) return;
    if (cars > wantCars && farthestCar && farthestCarDistance > 90) this.retire(farthestCar);
    if (cops > wantCops && farthestCop && farthestCopDistance > 50) farthestCop.remove = true;
    if (cars < wantCars) this.spawnCar(px, pz, viewYaw);
    if (cops < wantCops) this.spawnCop(px, pz, viewYaw);
  }

  /** 在视野外的道路上生成一辆载着警察、朝玩家方向驶来的警车 */
  private spawnCar(px: number, pz: number, viewYaw: number): boolean {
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
      const type = this.stars >= 5 && Math.random() < 0.35 ? 'swat' : 'police';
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
      const crew = Math.min(type === 'swat' ? 3 : 2, vehicle.spec.seats);
      for (let seat = 0; seat < crew; seat++) {
        const cop = world.addActor(new Actor('cop', randomLook('cop'), { health: this.stars >= 4 ? 160 : 120 }));
        cop.weapon = 'pistol';
        world.enterVehicle(cop, vehicle, seat);
      }
      return true;
    }
    return false;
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

    // 下车步战：开到近处停下；玩家的车停着不动（等灯、抛锚）时也下车来抓人；
    // 步行的玩家在 45 米内而警车停滞太久（被堵住、贴着墙）同样下车，不坐在车里干等
    const target = player.vehicle;
    const playerOnFoot = !target;
    const targetStopped = !target || Math.abs(target.speed) < 1.5;
    const arrive = dist < 20 || (playerOnFoot && dist < 45 && vehicle.haltTime > 1.2);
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
      // 玩家步行：按剩余距离收油，停在 16 米外，不撞人；玩家开车：追上去挤撞，相对车速封顶
      const limit = playerOnFoot ? Math.min(14, Math.sqrt(12 * Math.max(0, dist - 16))) : Math.min(vehicle.spec.cruise * 1.6, Math.abs(target!.speed) + 9);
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
