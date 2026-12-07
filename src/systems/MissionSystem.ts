import { WEAPONS, type VehicleType } from '@/data/gameplay';
import { Actor } from '@/entities/Actor';
import type { Vehicle } from '@/entities/Vehicle';
import type { PlayerSystem } from '@/systems/PlayerSystem';
import type { PoliceSystem } from '@/systems/PoliceSystem';
import { chooseNext, randomLook } from '@/systems/TrafficSystem';
import { DIR_YAW, RIGHT_X, RIGHT_Z } from '@/world/RoadNetwork';
import type { World } from '@/World';

/**
 * 任务系统：数据驱动的线性任务链。
 * 每个任务是一段生成器协程：按顺序「等待」各种条件成立（到达、上车、送到、消灭、摆脱通缉），
 * 引擎每帧检查当前等待的条件、计时与失败条件，全部走完即任务通过。
 */

export interface MissionMarker {
  x: number;
  z: number;
  radius: number;
  color: string;
}

export interface MissionBlip {
  x: number;
  z: number;
  color: string;
}

export type DialogLine = readonly [speaker: string, text: string];

/** 一个等待：条件成立时 done() 返回 true；fail() 返回失败原因，null 表示没有失败 */
interface Wait {
  text: string;
  marker?: MissionMarker;
  blips?: () => MissionBlip[];
  done: () => boolean;
  fail?: () => string | null;
}

export interface MissionDef {
  id: string;
  title: string;
  /** 任务给予者的位置（标记所在） */
  x: number;
  z: number;
  intro: readonly DialogLine[];
  outro: readonly DialogLine[];
  reward: number;
  run: (ctx: MissionContext) => Generator<Wait>;
}

const YELLOW = '#ffd23f';

/** 任务脚本的编写接口：每个方法都是可以 yield* 的协程 */
export class MissionContext {
  constructor(
    private readonly system: MissionSystem,
    readonly world: World,
  ) {}

  /** 过场对白：逐句显示，玩家可以按回车跳过 */
  *dialog(lines: readonly DialogLine[]): Generator<Wait, void, void> {
    const s = this.system;
    s.dialog = lines;
    s.dialogDone = false;
    yield { text: '', done: () => s.dialogDone };
    s.dialog = null;
  }

  /** 走到（或开到）标记处 */
  *goto(x: number, z: number, radius: number, text: string): Generator<Wait, void, void> {
    const player = this.world.player!;
    yield {
      text,
      marker: { x, z, radius, color: YELLOW },
      done: () => {
        const px = player.vehicle ? player.vehicle.pos.x : player.pos.x;
        const pz = player.vehicle ? player.vehicle.pos.z : player.pos.z;
        return Math.hypot(px - x, pz - z) < radius;
      },
    };
  }

  /** 在指定位置放一辆车，等玩家把它开走（被别人开走或撞毁则失败） */
  *stealVehicle(type: VehicleType, x: number, z: number, yaw: number, color: number, text: string): Generator<Wait, Vehicle, void> {
    const vehicle = this.world.spawnVehicle(type, x, z, yaw, color);
    vehicle.controller = 'mission';
    yield* this.enterVehicle(vehicle, text);
    return vehicle;
  }

  *enterVehicle(vehicle: Vehicle, text: string): Generator<Wait, void, void> {
    yield {
      text,
      marker: { x: vehicle.pos.x, z: vehicle.pos.z, radius: 3.5, color: YELLOW },
      blips: () => [{ x: vehicle.pos.x, z: vehicle.pos.z, color: YELLOW }],
      done: () => vehicle.controller === 'player',
      fail: () => (vehicle.wrecked ? '车辆被毁了' : null),
    };
  }

  /** 开车（任意一辆，或指定的那辆）停到标记处 */
  *driveTo(x: number, z: number, radius: number, text: string, vehicle: Vehicle | null = null): Generator<Wait, void, void> {
    const player = this.world.player!;
    yield {
      text,
      marker: { x, z, radius, color: YELLOW },
      done: () => {
        const current = player.vehicle;
        if (!current || (vehicle && current !== vehicle) || Math.abs(current.speed) > 3) return false;
        return Math.hypot(current.pos.x - x, current.pos.z - z) < radius;
      },
      fail: () => (vehicle && vehicle.wrecked ? '车辆被毁了' : null),
    };
  }

  /** 消灭全部目标 */
  *killAll(targets: readonly Actor[], text: string): Generator<Wait, void, void> {
    const alive = (): Actor[] => targets.filter((t) => t.alive);
    yield {
      text,
      blips: () => alive().map((t) => ({ x: t.pos.x, z: t.pos.z, color: '#ff4a4a' })),
      done: () => alive().length === 0,
    };
  }

  /** 摆脱通缉 */
  *loseWanted(text: string): Generator<Wait, void, void> {
    const police = this.system.police;
    yield { text, done: () => police.stars === 0 };
  }

  /** 从现在开始限时（秒），直到调用 noTimeLimit */
  timeLimit(seconds: number): void {
    this.system.timer = seconds;
  }

  noTimeLimit(): void {
    this.system.timer = null;
  }

  setWanted(stars: number): void {
    this.system.police.setStars(stars);
  }

  give(weapon: keyof typeof WEAPONS, ammo: number): void {
    this.system.players.giveWeapon(weapon, ammo);
  }

  /** 在 (x, z) 周围生成一伙持枪的帮派成员 */
  spawnGang(x: number, z: number, count: number, health = 110): Actor[] {
    const world = this.world;
    const spawned: Actor[] = [];
    for (let attempt = 0; attempt < count * 10 && spawned.length < count; attempt++) {
      const angle = Math.random() * Math.PI * 2;
      const px = x + Math.cos(angle) * (5 + Math.random() * 8);
      const pz = z + Math.sin(angle) * (5 + Math.random() * 8);
      const y = world.groundAt(px, pz);
      if (world.isBlocked(px, y, pz)) continue;
      const actor = world.addActor(new Actor('gang', randomLook('gang'), { health }));
      actor.pos.set(px, y, pz);
      actor.weapon = 'pistol';
      spawned.push(actor);
    }
    world.gangProvoked = true;
    return spawned;
  }

  /** 在离 (x, z) 最近的路 口旁放一辆沿着车流方向逃跑的车，车里坐一个持枪的帮派成员 */
  spawnRunaway(type: VehicleType, x: number, z: number, color: number): Vehicle {
    const world = this.world;
    const net = world.city.roadNetwork;
    const from = net.nearestNode(x, z)!;
    let toward = from.node.edges[0];
    for (const edgeId of from.node.edges) {
      const other = net.otherEnd(net.edges[edgeId], from.node.id);
      if (other !== from.node.id) {
        toward = edgeId;
        break;
      }
    }
    const next = net.otherEnd(net.edges[toward], from.node.id);
    const target = net.nodes[next];
    const d = Math.abs(target.x - from.node.x) > 0 ? (target.x > from.node.x ? 0 : 1) : target.z > from.node.z ? 2 : 3;
    const vehicle = world.spawnVehicle(type, from.node.x + RIGHT_X[d] * 5.25, from.node.z + RIGHT_Z[d] * 5.25, DIR_YAW[d], color);
    vehicle.controller = 'mission';
    vehicle.fleeing = true;
    vehicle.lane = 5.25;
    vehicle.routeA = from.node.id;
    vehicle.routeB = next;
    vehicle.routeC = chooseNext(net, next, from.node.id);
    vehicle.handbrake = false;
    vehicle.speed = 10;
    return vehicle;
  }
}

export class MissionSystem {
  active: { mission: MissionDef; iterator: Generator<Wait>; wait: Wait | null } | null = null;
  completed = new Set<string>();
  /** 当前显示在地面上的标记与雷达上的目标点，由游戏每帧读取 */
  markers: MissionMarker[] = [];
  blips: MissionBlip[] = [];
  /** 过场对白：设置后由游戏逐句显示，结束时把 dialogDone 置为 true */
  dialog: readonly DialogLine[] | null = null;
  dialogDone = false;
  timer: number | null = null;
  objective = '';
  onStarted: ((mission: MissionDef) => void) | null = null;
  onPassed: ((mission: MissionDef) => void) | null = null;
  onFailed: ((reason: string) => void) | null = null;
  onNotify: ((text: string) => void) | null = null;
  private readonly context: MissionContext;
  /** 任务中止后为 true：要先离开任务标记，站在标记上不会被立刻拉进同一个任务 */
  private mustLeave = false;

  constructor(
    private readonly world: World,
    readonly police: PoliceSystem,
    readonly players: PlayerSystem,
    private readonly missions: readonly MissionDef[],
  ) {
    this.context = new MissionContext(this, world);
  }

  /** 重开一局、读档或回到标题时调用：丢掉进行中的任务 */
  reset(): void {
    this.active = null;
    this.dialog = null;
    this.timer = null;
    this.markers = [];
    this.blips = [];
    this.objective = '';
    this.mustLeave = false;
  }

  /** 任务链上下一个还没做的任务 */
  get available(): MissionDef | null {
    for (const mission of this.missions) if (!this.completed.has(mission.id)) return mission;
    return null;
  }

  get inProgress(): boolean {
    return this.active !== null;
  }

  start(mission: MissionDef): void {
    this.active = { mission, iterator: mission.run(this.context), wait: null };
    this.timer = null;
    this.onStarted?.(mission);
    const first = this.active.iterator.next();
    if (first.done) {
      this.pass();
      return;
    }
    this.setWait(first.value);
  }

  private setWait(wait: Wait): void {
    const active = this.active!;
    active.wait = wait;
    this.objective = wait.text;
    this.refresh();
  }

  /** 玩家死亡、被捕或离开任务时放弃当前任务 */
  abort(reason: string): void {
    if (!this.active) return;
    this.active = null;
    this.dialog = null;
    this.timer = null;
    this.markers = [];
    this.blips = [];
    this.objective = '';
    this.mustLeave = true;
    this.onFailed?.(reason);
  }

  private pass(): void {
    const mission = this.active!.mission;
    this.active = null;
    this.timer = null;
    this.markers = [];
    this.blips = [];
    this.objective = '';
    this.completed.add(mission.id);
    this.onPassed?.(mission);
  }

  /** 把当前的等待条件换算成标记与雷达目标 */
  refresh(): void {
    const wait = this.active?.wait;
    if (!wait || this.dialog) {
      this.markers = [];
      this.blips = [];
      return;
    }
    this.markers = wait.marker ? [wait.marker] : [];
    this.blips = wait.blips ? wait.blips() : wait.marker ? [{ x: wait.marker.x, z: wait.marker.z, color: wait.marker.color }] : [];
  }

  update(dt: number): void {
    const world = this.world;
    const player = world.player;
    if (!player) return;
    if (!this.active) {
      // 走到任务给予者的标记上就开始下一个任务
      const next = this.available;
      if (!next) {
        this.markers = [];
        this.blips = [];
        return;
      }
      this.markers = [{ x: next.x, z: next.z, radius: 2.2, color: '#7fb2ff' }];
      this.blips = [{ x: next.x, z: next.z, color: '#7fb2ff' }];
      // 刚失败过、人还没离开标记：提示要走开再回来，否则失败提示还没消失就又被拉进开场对白
      if (this.mustLeave && Math.hypot(player.pos.x - next.x, player.pos.z - next.z) < 4) {
        this.objective = `离开标记再回来可以重试：${next.title}`;
        return;
      }
      this.mustLeave = false;
      this.objective = `到蓝色标记处开始任务：${next.title}`;
      if (Math.hypot(player.pos.x - next.x, player.pos.z - next.z) < 2.2 && !player.vehicle) this.start(next);
      return;
    }
    // 过场对白期间不推进任务；但「对白播完」本身就是当前等待的条件，所以要放行去检查它
    if (this.dialog && !this.active.wait?.done()) return;
    const wait = this.active.wait;
    if (!wait) return;
    if (this.timer !== null) {
      this.timer -= dt;
      if (this.timer <= 0) {
        this.timer = 0;
        this.abort('时间到了');
        return;
      }
    }
    const reason = wait.fail ? wait.fail() : null;
    if (reason) {
      this.abort(reason);
      return;
    }
    this.refresh();
    if (!wait.done()) return;
    const step = this.active.iterator.next();
    if (step.done) this.pass();
    else this.setWait(step.value);
  }
}

const place = (world: World, id: string): { x: number; z: number } => {
  const found = world.city.places.find((p) => p.id === id);
  return found ?? { x: 0, z: 0 };
};

/** 任务脚本 */
export function createMissions(world: World): MissionDef[] {
  const dex = place(world, 'garage-door');
  const lockup = place(world, 'lockup');
  const clubSol = place(world, 'clubSol');
  const clubCuervo = place(world, 'clubCuervo');
  const hangout = place(world, 'gangHangout');
  const hotel = place(world, 'taxiStand');

  return [
    {
      id: 'borrowed-wheels',
      title: '借花献佛',
      x: dex.x,
      z: dex.z,
      intro: [
        ['德克斯', '新人？我叫德克斯，这间修车厂是我的。'],
        ['德克斯', '码头仓库那边停着一辆红色跑车，车主欠我一大笔钱。'],
        ['德克斯', '去把它开回来。记住，别刮花。'],
      ],
      outro: [
        ['德克斯', '一辆漆面完好的跑车，不错，你手挺稳。'],
        ['德克斯', '这是你的那份。想干活随时来找我。'],
      ],
      reward: 300,
      run: function* (ctx: MissionContext) {
        yield* ctx.dialog(this.intro);
        const car = yield* ctx.stealVehicle('sports', lockup.x, lockup.z + 5, Math.PI, 0xc0392b, '偷走码头仓库的红色跑车');
        yield* ctx.driveTo(dex.x, dex.z, 6, '把跑车开回德克斯的修车厂', car);
      },
    },
    {
      id: 'hot-delivery',
      title: '限时快递',
      x: dex.x,
      z: dex.z,
      intro: [
        ['德克斯', '正好，有批货要送。开着我的货车去码头仓库取件。'],
        ['德克斯', '客户在海滨大道的酒店门口等着，取到货以后别让他久等。'],
      ],
      outro: [['德克斯', '准时送到。客户很满意，钱给你算好了。']],
      reward: 450,
      run: function* (ctx: MissionContext) {
        yield* ctx.dialog(this.intro);
        const van = yield* ctx.stealVehicle('van', dex.x - 9, dex.z, 0, 0xd9cbb0, '坐上德克斯的厢式货车');
        yield* ctx.driveTo(lockup.x, lockup.z + 5, 7, '开货车去码头仓库取货', van);
        ctx.timeLimit(110);
        yield* ctx.driveTo(hotel.x, hotel.z, 9, '限时把货送到海滨大道的酒店门口', van);
        ctx.noTimeLimit();
      },
    },
    {
      id: 'pest-control',
      title: '清场',
      x: clubSol.x,
      z: clubSol.z,
      intro: [
        ['玛丽索尔', '你就是德克斯说的那个新人？我是玛丽索尔，这家俱乐部是我的。'],
        ['玛丽索尔', '毒蛇帮在科斯塔的地盘上收我店面的保护费，得给他们个教训。'],
        ['玛丽索尔', '拿着这把枪，去他们的地盘，把人清干净。'],
      ],
      outro: [['玛丽索尔', '干净利落。以后有大生意，我第一个找你。']],
      reward: 700,
      run: function* (ctx: MissionContext) {
        yield* ctx.dialog(this.intro);
        ctx.give('pistol', 60);
        yield* ctx.goto(hangout.x, hangout.z, 12, '去科斯塔的毒蛇帮地盘');
        const crew = ctx.spawnGang(hangout.x, hangout.z + 4, 4);
        yield* ctx.killAll(crew, '干掉 4 名毒蛇帮成员');
      },
    },
    {
      id: 'bank-job',
      title: '银行大劫案',
      x: clubSol.x,
      z: clubSol.z,
      intro: [
        ['玛丽索尔', '有大生意。市中心那家银行，今晚金库值班的是我们自己人。'],
        ['玛丽索尔', '我两个伙计进去拿钱，你开车在门口等着，一得手就接上他们走人。'],
        ['玛丽索尔', '警铃一响就是三颗星。别急着回俱乐部，先把警察甩干净，再去码头仓库。'],
      ],
      outro: [
        ['玛丽索尔', '警察连你的车牌都没看清。钱分好了，你的那份拿走。'],
        ['玛丽索尔', '只是有一件事想不通：他们怎么会知道我们今晚动手。'],
      ],
      reward: 2500,
      run: function* (ctx: MissionContext) {
        yield* ctx.dialog(this.intro);
        const world = ctx.world;
        const bank = place(world, 'bank');
        const warehouse = place(world, 'lockup');
        const car = yield* ctx.stealVehicle('sedan', clubSol.x + 5, clubSol.z + 5.25, -Math.PI / 2, 0x1c1f26, '坐上停在俱乐部门口的黑色轿车');
        yield* ctx.driveTo(bank.x, bank.z, 7, '把车开到市中心银行门口接应', car);
        // 同伙从银行大门（地块南立面）跑向车；警铃一响就是三颗星
        ctx.setWanted(3);
        const crew = [0, 1].map((index) => {
          const actor = world.spawnActor(new Actor('ped', randomLook('gang')), bank.x + (index === 0 ? -1.5 : 1.5), bank.z - 14);
          return actor;
        });
        yield {
          text: '保持在车旁，等同伙上车',
          blips: () => crew.filter((member) => member.vehicle !== car).map((member) => ({ x: member.pos.x, z: member.pos.z, color: YELLOW })),
          done: () => {
            for (const member of crew) {
              if (member.vehicle === car) continue;
              const dx = car.pos.x - member.pos.x;
              const dz = car.pos.z - member.pos.z;
              const distance = Math.hypot(dx, dz) || 1;
              if (distance < 3.4) {
                // 上车后不再受惊乱跑
                member.panicTime = 0;
                world.enterVehicle(member, car, crew.indexOf(member) + 1);
              } else {
                // 受惊逃跑是「背对威胁点跑」：把威胁点放在自己身后、车的反方向，每帧重新瞄准，跑丢、被挤开都会折回来
                world.panicActor(member, member.pos.x - (dx / distance) * 6, member.pos.z - (dz / distance) * 6, 1.2);
              }
            }
            return crew.every((member) => member.vehicle === car);
          },
          fail: () => {
            if (car.wrecked) return '接应的车被毁了';
            if (crew.some((member) => !member.alive || !world.actors.includes(member))) return '同伙没能上车';
            return null;
          },
        };
        yield* ctx.loseWanted('甩掉 3 星通缉');
        yield* ctx.driveTo(warehouse.x, warehouse.z + 5, 8, '把车开回码头仓库', car);
        // 人下了车就散场：他们不是这辆车的主人，留着会被当成路人
        for (const member of crew) {
          world.leaveVehicle(member);
          member.remove = true;
        }
      },
    },
    {
      id: 'rat-run',
      title: '捉内鬼',
      x: clubSol.x,
      z: clubSol.z,
      intro: [
        ['玛丽索尔', '出事了。蒂科把我的账本偷走了，正开车往警察局跑。'],
        ['玛丽索尔', '他开一辆黄色跑车。拦下他，把账本拿回来。'],
      ],
      outro: [['玛丽索尔', '账本拿回来了。行，这件事算你立了大功。']],
      reward: 1500,
      run: function* (ctx: MissionContext) {
        yield* ctx.dialog(this.intro);
        const rat = ctx.spawnRunaway('sports', clubSol.x, clubSol.z + 10, 0xf0c419);
        const world = ctx.world;
        const driver = world.addActor(new Actor('gang', randomLook('gang'), { health: 120 }));
        driver.weapon = 'pistol';
        world.enterVehicle(driver, rat, 0);
        yield {
          text: '追上内鬼蒂科的黄色跑车，把车拦下',
          blips: () => (rat.wrecked || rat.controller === 'player' || !rat.driver ? [] : [{ x: rat.pos.x, z: rat.pos.z, color: '#ff4a4a' }]),
          done: () => rat.wrecked || rat.controller === 'player' || !rat.driver || !rat.driver.alive,
        };
      },
    },
    {
      id: 'port-raid',
      title: '港口突袭',
      x: clubSol.x,
      z: clubSol.z,
      intro: [
        ['玛丽索尔', '科斯塔有一批军火，今晚就停在港区堆场，看守的都是他的人。'],
        ['玛丽索尔', '把这把冲锋枪带上，杀进去，开走装货的那辆皮卡。'],
        ['玛丽索尔', '出了堆场就会被警察盯上。甩掉他们以后把车交给德克斯，他答应给你弄一把好枪。'],
      ],
      outro: [
        ['玛丽索尔', '货到手了。德克斯已经把答应你的步枪备好。'],
        ['玛丽索尔', '军火的事一了，就只剩下最后一个人了。'],
      ],
      reward: 3000,
      run: function* (ctx: MissionContext) {
        yield* ctx.dialog(this.intro);
        const world = ctx.world;
        // 堆场里的一片空地：四周是集装箱，离最近的路口四十多米，只能从堆场里的通道开进去
        const stashX = -40;
        const stashZ = 324;
        ctx.give('smg', 150);
        yield* ctx.goto(stashX, stashZ, 16, '杀进港区堆场');
        const guards = ctx.spawnGang(stashX, stashZ, 8, 120);
        const truck = world.spawnVehicle('pickup', stashX, stashZ, -Math.PI / 2, 0x4b5a3a);
        truck.controller = 'mission';
        yield* ctx.killAll(guards, '消灭看守军火的帮派成员');
        yield* ctx.enterVehicle(truck, '抢运载军火的皮卡');
        ctx.setWanted(3);
        yield* ctx.loseWanted('甩开追兵');
        yield* ctx.driveTo(dex.x, dex.z, 7, '把皮卡开回德克斯的修车厂', truck);
        ctx.give('rifle', 120);
      },
    },
    {
      id: 'last-call',
      title: '最后的通话',
      x: clubSol.x,
      z: clubSol.z,
      intro: [
        ['玛丽索尔', '账本里写着：一直在给毒蛇帮撑腰的是「乌鸦」。'],
        ['玛丽索尔', '他今晚在霓虹大道的俱乐部里。带上家伙，做个了断。'],
        ['玛丽索尔', '动手之后警察一定会来，离开那里再甩掉他们。'],
      ],
      outro: [['玛丽索尔', '乌鸦倒了。霓虹湾，从今晚起是我们说了算。']],
      reward: 10000,
      run: function* (ctx: MissionContext) {
        yield* ctx.dialog(this.intro);
        ctx.give('smg', 150);
        yield* ctx.goto(clubCuervo.x, clubCuervo.z + 6, 14, '去霓虹大道的乌鸦俱乐部');
        const crew = ctx.spawnGang(clubCuervo.x, clubCuervo.z + 8, 7, 120);
        yield* ctx.killAll(crew, '消灭乌鸦和他的保镖');
        ctx.setWanted(4);
        yield* ctx.loseWanted('甩掉 4 星通缉');
      },
    },
  ];
}
