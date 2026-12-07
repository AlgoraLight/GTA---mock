import { WEAPONS, type WeaponId } from '@/data/gameplay';
import { Actor } from '@/entities/Actor';
import type { Vehicle } from '@/entities/Vehicle';
import type { MissionBlip, MissionMarker } from '@/systems/MissionSystem';
import type { PlayerSystem } from '@/systems/PlayerSystem';
import { randomLook } from '@/systems/TrafficSystem';
import type { PedNode } from '@/world/PedGraph';
import type { Ramp } from '@/world/types';
import type { RoadPoint } from '@/world/RoadNetwork';
import type { World } from '@/World';

/**
 * 支线活动：出租车任务、暴走挑战、特技坡道。它们不在任务链里，随时可以开始、随时可以放弃，
 * 和进行中的主线任务互不影响。屏幕上的目标文字、倒计时、地面标记与雷达目标由游戏每帧来读。
 */

const YELLOW = '#ffd23f';
const RAMPAGE_COLOR = '#ff7a3c';
/** 一轮出租车任务要连续完成的单数与完成后的奖金 */
const FARES_PER_RUN = 5;
const TAXI_BONUS = 400;
const RAMPAGE_REWARD = 600;
const STUNT_REWARD = 300;
const STUNT_BONUS = 1500;
/**
 * 暴走挑战时场上最多同时有几个对手、每过多久补一个、总数最多比目标多出几个。
 * 补人的间隔要短：等上两秒才来一个的话，大部分时间是在空等目标
 */
const RAMPAGE_ALIVE = 6;
const RAMPAGE_INTERVAL = 1.3;
const RAMPAGE_SPARE = 4;

/** 暴走挑战的三个地点：各在一处帮派地盘的中心，武器、目标数与时限不同 */
const RAMPAGES = [
  { x: -526.5, z: 210.5, weapon: 'smg' as WeaponId, ammo: 240, goal: 12, time: 80 },
  { x: -607.5, z: 364.5, weapon: 'shotgun' as WeaponId, ammo: 48, goal: 10, time: 75 },
  { x: -364.5, z: 364.5, weapon: 'rifle' as WeaponId, ammo: 150, goal: 15, time: 80 },
];

/** 一单出租车生意 */
interface Fare {
  taxi: Vehicle;
  passenger: Actor;
  /** 当前目标点：接人时是乘客等车的位置，送人时是目的地 */
  x: number;
  z: number;
  /** 等车 → 跑向车 → 已上车送人 */
  stage: 'pickup' | 'boarding' | 'dropoff';
  /** 截止时刻（世界时间，秒） */
  deadline: number;
  reward: number;
}

interface Rampage {
  index: number;
  goal: number;
  deadline: number;
  spawned: Actor[];
  killed: Set<Actor>;
  cooldown: number;
}

/** 车是不是刚从这条坡道的顶端冲出去：坡道沿着朝向升高，(x, z) 是它的中心 */
function launchedFrom(ramp: Ramp, x: number, z: number): boolean {
  const dx = x - ramp.x;
  const dz = z - ramp.z;
  const sin = Math.sin(ramp.yaw);
  const cos = Math.cos(ramp.yaw);
  const along = dx * -sin + dz * -cos;
  const across = Math.abs(dx * cos + dz * -sin);
  // 车要等脚下的地面落下去才算离地，这时已经在顶端之外一米多，所以顶端之外再多算两米
  return across <= ramp.width / 2 + 0.5 && along >= -ramp.length / 2 - 0.5 && along <= ramp.length / 2 + 2.5;
}

export class SideActivities {
  /** 这一帧要画在世界里的光柱标记与雷达上的目标，由游戏每帧读取 */
  markers: MissionMarker[] = [];
  blips: MissionBlip[] = [];
  /** 进行中的支线活动的目标文字与倒计时（秒）；没有活动时为空 */
  objective = '';
  timer: number | null = null;
  /** 做过的暴走挑战与跃过的坡道（下标 / 坡道编号），存档时由游戏读写 */
  readonly rampageDone = new Set<number>();
  readonly stuntDone = new Set<number>();
  onNotify: (text: string, kind?: string) => void = () => {};
  /** 一整项支线完成（五单生意、一次暴走挑战、全部坡道）：由游戏显示大字 */
  onComplete: (title: string, bonus: number) => void = () => {};
  /** 做过的暴走挑战或坡道多了一项：由游戏存档 */
  onProgress: () => void = () => {};

  /** 进行中的活动；冒烟脚本会读它们来核对流程，所以不设私有 */
  fare: Fare | null = null;
  rampage: Rampage | null = null;
  private fares = 0;
  /** 正在空中的一次飞跃：从哪条坡道起跳、已经腾空多久 */
  private jump: { ramp: number; time: number } | null = null;
  private airborne = false;
  /** 暴走挑战的标记落在离地盘中心最近的路面点上，站在马路上才看得到 */
  readonly spots: { x: number; z: number }[] = [];

  constructor(
    private readonly world: World,
    private readonly players: PlayerSystem,
  ) {
    const point: RoadPoint = { x: 0, z: 0, yaw: 0, axis: 'ns', dist: 0 };
    for (const spot of RAMPAGES) {
      this.spots.push(this.world.city.roadNetwork.snapToRoad(spot.x, spot.z, point) ? { x: point.x, z: point.z } : { x: spot.x, z: spot.z });
    }
  }

  /** 开新一局、读档、回到标题、被浪费或被捕后重生时调用：丢掉进行中的活动（做过的记录留着） */
  reset(): void {
    if (this.fare) this.dropPassenger(this.fare.passenger);
    this.fare = null;
    this.rampage = null;
    this.jump = null;
    this.airborne = false;
    this.markers.length = 0;
    this.blips.length = 0;
    this.objective = '';
    this.timer = null;
  }

  /** 当前可以触发的互动提示；没有则返回空串 */
  prompt(): string {
    if (this.fare || this.rampage || !this.players.actor.alive) return '';
    const vehicle = this.players.vehicle;
    if (vehicle) {
      if (vehicle.spec.id === 'taxi' && Math.abs(vehicle.speed) < 3 && !vehicle.wrecked) return `按 E 开始出租车任务（连续接送 ${FARES_PER_RUN} 单）`;
      return '';
    }
    const index = this.spotNear();
    if (index < 0) return '';
    const spot = RAMPAGES[index];
    return `按 E 开始暴走挑战：${spot.time} 秒内用${WEAPONS[spot.weapon].label}干掉 ${spot.goal} 名帮派成员`;
  }

  /** 按 E：开始一项支线活动。返回 false：支线活动不打开界面 */
  interact(): boolean {
    if (this.fare || this.rampage) return false;
    const vehicle = this.players.vehicle;
    if (vehicle) {
      if (vehicle.spec.id !== 'taxi' || Math.abs(vehicle.speed) >= 3 || vehicle.wrecked) return false;
      this.fares = 0;
      this.nextFare(vehicle);
      this.onNotify(`出租车任务开始：连续完成 ${FARES_PER_RUN} 单有奖金`);
      return false;
    }
    const index = this.spotNear();
    if (index < 0 || this.rampageDone.has(index)) return false;
    const spot = RAMPAGES[index];
    this.players.giveWeapon(spot.weapon, spot.ammo);
    this.players.equip(spot.weapon);
    this.rampage = { index, goal: spot.goal, deadline: this.world.time + spot.time, spawned: [], killed: new Set(), cooldown: 0.6 };
    this.onNotify(`暴走挑战开始：${spot.time} 秒内干掉 ${spot.goal} 名帮派成员`);
    return false;
  }

  /** 每帧推进。要在人行道系统之后调用：等车与跑向车的乘客不受行人 AI 控制 */
  update(dt: number): void {
    const player = this.players.actor;
    if (!player.alive) {
      if (this.fare) this.endFare('你倒下了');
      if (this.rampage) {
        this.rampage = null;
        this.onNotify('暴走挑战中断');
      }
    } else {
      this.updateTaxi();
      this.updateRampage(dt);
      this.updateStunt(dt);
    }
    this.refresh();
  }

  // ---------------------------------------------------------------- 出租车任务

  private updateTaxi(): void {
    const fare = this.fare;
    if (!fare) return;
    const world = this.world;
    const taxi = fare.taxi;
    const passenger = fare.passenger;
    if (world.time > fare.deadline) return this.endFare('时间到了');
    if (taxi.wrecked || taxi.inWater) return this.endFare('出租车被毁了');
    if (this.players.vehicle !== taxi) return this.endFare('你离开了出租车');
    if (!passenger.alive || !world.actors.includes(passenger)) return this.endFare('乘客出了事');
    if (fare.stage === 'pickup') {
      // 原地等车：行人 AI 每帧都会给他写一个走向路口的速度，这里清掉
      passenger.vel.x = 0;
      passenger.vel.z = 0;
      passenger.setState('wait');
      if (Math.hypot(taxi.pos.x - passenger.pos.x, taxi.pos.z - passenger.pos.z) < 9 && Math.abs(taxi.speed) < 2) fare.stage = 'boarding';
      return;
    }
    if (fare.stage === 'boarding') {
      const dx = taxi.pos.x - passenger.pos.x;
      const dz = taxi.pos.z - passenger.pos.z;
      const distance = Math.hypot(dx, dz) || 1;
      if (distance < 3.4) {
        passenger.panicTime = 0;
        world.enterVehicle(passenger, taxi, 1);
        this.chooseDestination(fare);
      } else {
        // 受惊逃跑是「背对威胁点跑」：威胁点放在自己的身后、车的反方向，每帧重新瞄准，跑偏、被挡都会折回来
        world.panicActor(passenger, passenger.pos.x - (dx / distance) * 6, passenger.pos.z - (dz / distance) * 6, 1.2);
      }
      return;
    }
    if (Math.hypot(taxi.pos.x - fare.x, taxi.pos.z - fare.z) < 7 && Math.abs(taxi.speed) < 2) {
      this.dropPassenger(passenger);
      this.players.money += fare.reward;
      this.onNotify(`车费 +$${fare.reward}（第 ${this.fares + 1}/${FARES_PER_RUN} 单）`, 'money');
      this.fares++;
      this.fare = null;
      if (this.fares >= FARES_PER_RUN) {
        this.players.money += TAXI_BONUS;
        this.onComplete('出租车任务', TAXI_BONUS);
      } else {
        this.nextFare(taxi);
      }
    }
  }

  /** 乘客下车，之后作为普通行人自己走开 */
  private dropPassenger(passenger: Actor): void {
    if (passenger.vehicle) this.world.leaveVehicle(passenger);
    passenger.keep = false;
    passenger.node = -1;
    passenger.prevNode = -1;
  }

  /** 在离 (fromX, fromZ) 一段距离之外的人行道上挑一个点；太远的话逐步放宽上限 */
  private farNode(fromX: number, fromZ: number, min: number, max: number): PedNode | null {
    const nodes = this.world.city.pedGraph.nodes;
    for (let round = 0; round < 4; round++, max += 250) {
      for (let attempt = 0; attempt < 80; attempt++) {
        const node = nodes[Math.floor(Math.random() * nodes.length)];
        const distance = Math.hypot(node.x - fromX, node.z - fromZ);
        if (distance < min || distance > max) continue;
        return node;
      }
    }
    return null;
  }

  private nextFare(taxi: Vehicle): void {
    const node = this.farNode(taxi.pos.x, taxi.pos.z, 160, 420);
    if (!node) return this.endFare('这一带已经没有乘客了');
    const passenger = this.world.spawnActor(new Actor('ped', randomLook('ped')), node.x, node.z);
    // 乘客可能在几百米外等车，不能被行人系统按距离回收
    passenger.keep = true;
    const distance = Math.hypot(node.x - taxi.pos.x, node.z - taxi.pos.z);
    this.fare = { taxi, passenger, x: node.x, z: node.z, stage: 'pickup', deadline: this.world.time + 30 + distance / 9, reward: 0 };
  }

  private chooseDestination(fare: Fare): void {
    const node = this.farNode(fare.x, fare.z, 220, 520) ?? this.farNode(fare.x, fare.z, 100, 900);
    if (!node) return this.endFare('乘客临时改了主意');
    const distance = Math.hypot(node.x - fare.x, node.z - fare.z);
    fare.x = node.x;
    fare.z = node.z;
    fare.stage = 'dropoff';
    fare.deadline = this.world.time + 25 + distance / 9.5;
    // 路越远越贵，越往后几单也越贵
    fare.reward = Math.round((30 + distance * 0.2) * (1 + 0.25 * this.fares));
  }

  private endFare(reason: string): void {
    if (this.fare) this.dropPassenger(this.fare.passenger);
    this.fare = null;
    this.fares = 0;
    this.onNotify(`出租车任务失败：${reason}`);
  }

  // ---------------------------------------------------------------- 暴走挑战

  private spotNear(): number {
    const a = this.players.actor.pos;
    for (let index = 0; index < this.spots.length; index++) {
      if (this.rampageDone.has(index)) continue;
      if (Math.hypot(this.spots[index].x - a.x, this.spots[index].z - a.z) < 2.4) return index;
    }
    return -1;
  }

  private updateRampage(dt: number): void {
    const rampage = this.rampage;
    if (!rampage) return;
    const world = this.world;
    for (const member of rampage.spawned) if (!member.alive) rampage.killed.add(member);
    if (rampage.killed.size >= rampage.goal) {
      this.rampageDone.add(rampage.index);
      this.players.money += RAMPAGE_REWARD;
      this.onComplete('暴走挑战', RAMPAGE_REWARD);
      this.onProgress();
      this.rampage = null;
      return;
    }
    if (world.time > rampage.deadline) {
      this.rampage = null;
      this.onNotify(`暴走挑战失败：还差 ${rampage.goal - rampage.killed.size} 个`);
      return;
    }
    // 对手从四周不断冒出来：打倒一个补一个，直到凑够目标数（多留几个余量，免得有人卡在远处不过来）
    rampage.cooldown -= dt;
    const alive = rampage.spawned.filter((member) => member.alive && world.actors.includes(member)).length;
    if (rampage.cooldown > 0 || alive >= RAMPAGE_ALIVE || rampage.spawned.length >= rampage.goal + RAMPAGE_SPARE) return;
    const a = this.players.actor.pos;
    for (let attempt = 0; attempt < 14; attempt++) {
      const angle = Math.random() * Math.PI * 2;
      const px = a.x + Math.cos(angle) * (20 + Math.random() * 18);
      const pz = a.z + Math.sin(angle) * (20 + Math.random() * 18);
      const y = world.groundAt(px, pz);
      if (Number.isNaN(y) || world.isBlocked(px, y, pz)) continue;
      const member = world.spawnActor(new Actor('gang', randomLook('gang')), px, pz);
      member.weapon = 'pistol';
      rampage.spawned.push(member);
      world.gangProvoked = true;
      rampage.cooldown = RAMPAGE_INTERVAL;
      return;
    }
  }

  // ---------------------------------------------------------------- 特技坡道

  private updateStunt(dt: number): void {
    const vehicle = this.players.vehicle;
    const wasAirborne = this.airborne;
    this.airborne = vehicle !== null && vehicle.airborne;
    if (!vehicle) {
      this.jump = null;
      return;
    }
    if (vehicle.airborne) {
      if (!wasAirborne) {
        // 刚离地：只有从坡道顶端冲出去的那一次才算飞跃，从路缘、桥头颠起来不算
        const ramp = this.world.city.ramps.find((candidate) => launchedFrom(candidate, vehicle.pos.x, vehicle.pos.z));
        this.jump = ramp ? { ramp: ramp.id, time: 0 } : null;
      } else if (this.jump) {
        this.jump.time += dt;
      }
      return;
    }
    const jump = this.jump;
    this.jump = null;
    // 落地时人车都要完好，并且确实腾空了一会儿：冲出坡道头朝下栽下来的不算
    if (!wasAirborne || !jump || jump.time < 0.45 || vehicle.wrecked || vehicle.inWater || this.stuntDone.has(jump.ramp)) return;
    this.stuntDone.add(jump.ramp);
    const total = this.world.city.ramps.length;
    this.players.money += STUNT_REWARD;
    this.onNotify(`特技完成（${this.stuntDone.size}/${total}）：飞跃奖励 +$${STUNT_REWARD}`, 'money');
    if (this.stuntDone.size >= total) {
      this.players.money += STUNT_BONUS;
      this.onComplete('特技飞跃', STUNT_BONUS);
    }
    // 奖金到账之后才存档，否则存下来的是加奖金之前的钱
    this.onProgress();
  }

  // ---------------------------------------------------------------- 屏幕上的文字与标记

  private refresh(): void {
    this.markers.length = 0;
    this.blips.length = 0;
    this.objective = '';
    this.timer = null;
    const world = this.world;
    const fare = this.fare;
    if (fare) {
      this.markers.push({ x: fare.x, z: fare.z, radius: 4, color: YELLOW });
      this.blips.push({ x: fare.x, z: fare.z, color: YELLOW });
      this.objective =
        fare.stage === 'dropoff' ? `出租车（第 ${this.fares + 1}/${FARES_PER_RUN} 单）：把乘客送到目的地` : `出租车（第 ${this.fares + 1}/${FARES_PER_RUN} 单）：去接乘客`;
      this.timer = Math.max(0, fare.deadline - world.time);
    }
    const rampage = this.rampage;
    if (rampage) {
      this.objective = `暴走挑战：干掉 ${rampage.goal} 名帮派成员（还差 ${rampage.goal - rampage.killed.size} 个）`;
      this.timer = Math.max(0, rampage.deadline - world.time);
    }
    // 没做过的暴走挑战一直标在雷达上；人就在旁边时不再画光柱，免得糊住镜头
    const a = this.players.actor.pos;
    for (let index = 0; index < this.spots.length; index++) {
      if (this.rampageDone.has(index)) continue;
      const spot = this.spots[index];
      this.blips.push({ x: spot.x, z: spot.z, color: RAMPAGE_COLOR });
      const d2 = (spot.x - a.x) ** 2 + (spot.z - a.z) ** 2;
      if (d2 < 300 * 300 && d2 > 5.5 * 5.5) this.markers.push({ x: spot.x, z: spot.z, radius: 2, color: RAMPAGE_COLOR });
    }
  }
}
