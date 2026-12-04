import { AudioSystem } from '@/audio/AudioSystem';
import { Input } from '@/core/Input';
import { clamp, yawFromDir } from '@/core/math';
import { VEHICLES, WEAPONS } from '@/data/gameplay';
import { CharacterView } from '@/render/CharacterView';
import { CityView } from '@/render/CityView';
import { Effects, type Marker } from '@/render/Effects';
import { createNightUniforms } from '@/render/materials';
import { QUALITY_PRESETS, Renderer } from '@/render/Renderer';
import { Sky } from '@/render/Sky';
import { createTextures } from '@/render/textures';
import { VehicleView } from '@/render/VehicleView';
import { Water } from '@/render/Water';
import { hasSave, loadSave, type Settings, loadSettings, writeSave } from '@/save';
import { Activities } from '@/systems/Activities';
import { DayNight } from '@/systems/DayNight';
import { createMissions, type DialogLine, type MissionDef, MissionSystem } from '@/systems/MissionSystem';
import { PlayerSystem } from '@/systems/PlayerSystem';
import { PoliceSystem } from '@/systems/PoliceSystem';
import { TrafficSystem } from '@/systems/TrafficSystem';
import type { Blip } from '@/ui/HUD';
import { HUD } from '@/ui/HUD';
import { DEFAULT_SEED, generateCity } from '@/world/CityGenerator';
import { gridX, gridZ } from '@/world/constants';
import { districtAt } from '@/world/layout';
import { World } from '@/World';

/**
 * 游戏的总装：拥有城市、世界、各系统与视图，驱动主循环，并管理游戏状态。
 * 状态之间：标题 → 游玩 ⇄ 暂停 / 地图 / 商店 / 帮助；游玩中被浪费或被捕进入慢动作后重生。
 */

type Mode = 'title' | 'playing' | 'paused' | 'map' | 'help' | 'shop' | 'wasted' | 'busted';

const DISTRICT_NAMES: Record<string, string> = {
  maple: '枫林区',
  downtown: '市中心',
  strip: '霓虹大道',
  midtown: '中城',
  park: '湾景公园',
  costa: '科斯塔',
  docks: '码头区',
  ocean: '海滨大道',
  pier: '日落码头',
  palms: '棕榈岸',
  coralBay: '珊瑚湾',
};

/** 车流与行人的密度倍率 */
const DENSITY = 1;

export class Game {
  readonly renderer: Renderer;
  readonly city = generateCity(DEFAULT_SEED);
  readonly world = new World(this.city);
  readonly night = createNightUniforms();
  readonly sky = new Sky();
  readonly water = new Water();
  readonly dayNight = new DayNight();
  readonly cityView: CityView;
  readonly characters = new CharacterView();
  readonly vehicleView: VehicleView;
  readonly effects: Effects;
  readonly input = new Input();
  readonly player = new PlayerSystem();
  readonly police: PoliceSystem;
  readonly traffic: TrafficSystem;
  readonly missions: MissionSystem;
  readonly activities: Activities;
  readonly hud: HUD;
  readonly audio = new AudioSystem();

  mode: Mode = 'title';
  /** 时间流速：被浪费、被捕时进入慢动作 */
  timeScale = 1;
  /** 游戏时间是否流动 */
  timeFlows = true;
  settings: Settings = loadSettings();

  private modeTimer = 0;
  private last = 0;
  private elapsed = 0;
  private titleAngle = 0;
  private dialogLines: readonly DialogLine[] | null = null;
  private dialogIndex = 0;
  private dialogTimer = 0;
  /** 对白是否阻塞任务推进 */
  private dialogBlocking = false;
  private suppressFail = false;
  private faded = false;
  private lastDistrict = '';
  private lastStars = 0;
  private flash = 0;
  private helpReturn: Mode = 'title';
  /** 游戏自己申请了解除指针锁定、对应的事件还没到：事件到了也不当作玩家按 Esc 掉了锁定 */
  private unlockRequested = false;
  private readonly markers: Marker[] = [];
  private readonly blips: Blip[] = [];

  constructor(canvas: HTMLCanvasElement, root: HTMLElement) {
    this.renderer = new Renderer(canvas);
    this.renderer.setQuality(QUALITY_PRESETS.medium);
    const textures = createTextures();
    this.cityView = new CityView(this.city, textures, this.night);
    this.vehicleView = new VehicleView(Object.values(VEHICLES), this.night, textures.glow);
    this.effects = new Effects(textures.glow);
    this.renderer.scene.add(this.sky.mesh, this.water.mesh, this.cityView.group, this.characters.mesh, this.vehicleView.group, this.effects.group);
    this.player.attach(this.world);
    this.police = new PoliceSystem(this.world);
    this.traffic = new TrafficSystem(this.world);
    this.missions = new MissionSystem(this.world, this.police, this.player, createMissions(this.world));
    // 界面容器先交给 HUD 重写，再挂商店面板，否则会被 HUD 的 innerHTML 抹掉
    this.hud = new HUD(root, this.city);
    this.activities = new Activities(root, this.world, this.player, this.police);
    this.wire();
    this.applySettings();
    this.input.attach(canvas);
    this.input.events.on('lockChange', (locked) => {
      if (locked) return;
      // 解锁是游戏自己申请的就不算数：回标题画面后紧接着开新一局时，这个事件会比新一局晚到
      if (this.unlockRequested) {
        this.unlockRequested = false;
        return;
      }
      if (this.mode === 'playing') this.pause();
    });
    // 游玩中没能锁定鼠标（比如按 Esc 关地图，浏览器不把 Esc 当作用户手势）：点一下画面重新锁定
    canvas.addEventListener('mousedown', this.onCanvasDown);
    window.addEventListener('keydown', this.onMenuKey);
    window.addEventListener('resize', this.onResize);
    this.enterTitle();
  }

  private wire(): void {
    const { hud, missions, activities, player } = this;
    this.world.onWasted = () => this.onDown('wasted');
    this.world.onBusted = () => this.onDown('busted');
    this.police.onChange = (stars) => {
      if (stars > this.lastStars) hud.notify(`被通缉：${stars} 星${stars === 1 ? '（甩开警察后星星会闪烁并消除）' : ''}`, 'wanted');
      else if (stars === 0 && this.lastStars > 0) hud.notify('通缉已解除');
      this.lastStars = stars;
    };
    missions.onStarted = (mission) => hud.showMissionTitle(mission.title);
    missions.onPassed = (mission) => this.onMissionPassed(mission);
    missions.onFailed = (reason) => {
      if (!this.suppressFail) hud.showBig('MISSION FAILED', reason, '#c9c9c9', 3.5);
      this.suppressFail = false;
    };
    player.onNotify = (text, kind) => hud.notify(text, kind);
    activities.onBought = (text) => hud.notify(text, 'money');
    activities.onClose = () => this.resume();
    activities.onSaved = () => {
      // 在安全屋睡一觉：时间前进 6 小时
      this.dayNight.setHour(this.dayNight.hour + 6);
      this.save();
      hud.notify('已存档：生命回满，时间前进了 6 小时');
    };
    hud.bind({
      new: () => this.newGame(),
      continue: () => this.continueGame(),
      help: () => this.toggleHelp(),
      resume: () => this.resume(),
      map: () => this.openMap(),
      quit: () => this.enterTitle(),
    });
  }

  private applySettings(): void {
    this.player.camera.sensitivity = this.settings.sensitivity;
    this.player.camera.invertY = this.settings.invertY;
    this.audio.setVolumes(this.settings.volumeMaster, this.settings.volumeSfx, this.settings.volumeMusic);
  }

  // ---------------------------------------------------------------- 状态切换

  private setMode(mode: Mode): void {
    this.mode = mode;
    this.modeTimer = 0;
    this.input.capture = mode === 'playing';
    if (mode !== 'playing') this.input.clear();
  }

  private place(id: string): { x: number; z: number } {
    return this.world.city.places.find((p) => p.id === id) ?? { x: 0, z: 0 };
  }

  private releaseLock(): void {
    if (document.pointerLockElement == null) return;
    this.unlockRequested = true;
    this.input.exitLock();
  }

  enterTitle(): void {
    const a = this.player.actor;
    // 连 PlayerSystem 那边的「我开着哪辆车」一起清掉，否则标题画面上还会响着引擎声、亮着车灯
    this.player.exitVehicle(this.world);
    const index = this.world.actors.indexOf(a);
    if (index >= 0) this.world.actors.splice(index, 1);
    this.world.player = null;
    this.police.standDown();
    this.missions.reset();
    this.dialogLines = null;
    this.setMode('title');
    this.hud.showTitle(true, hasSave());
    this.hud.showPause(false);
    this.hud.showHelp(false);
    this.hud.showMap(false);
    this.hud.letterbox(false);
    this.hud.setSubtitle('', '');
    this.activities.closeShop();
    this.releaseLock();
    this.dayNight.setHour(18.2);
  }

  private begin(): void {
    this.audio.unlock();
    // 清掉标题画面或上一局留下的车辆、行人、警察与事件，再把玩家周围的街道填满
    this.world.reset();
    this.traffic.reset();
    this.cityView.props.restore();
    const spawn = this.place('safehouse');
    this.player.reset(this.world, spawn.x, spawn.z + 3.2, Math.PI);
    this.traffic.populate(spawn.x, spawn.z + 3.2, Math.PI, DENSITY);
    this.police.clear();
    this.lastStars = 0;
    this.lastDistrict = '';
    this.missions.reset();
    this.hud.clearTransient();
    this.hud.showTitle(false);
    this.hud.showHelp(false);
    this.timeScale = 1;
    this.faded = false;
    this.hud.fade(0);
    this.setMode('playing');
    void this.input.requestLock();
  }

  newGame(): void {
    if (this.mode !== 'title') return;
    const ps = this.player;
    ps.money = 250;
    ps.weapon = 'fist';
    ps.reloading = 0;
    for (const id of Object.keys(ps.weapons) as (keyof typeof ps.weapons)[]) {
      const state = ps.weapons[id];
      state.owned = id === 'fist';
      state.clip = 0;
      state.reserve = 0;
    }
    ps.collectedPackages.clear();
    Object.assign(ps.stats, { kills: 0, copKills: 0, carsJacked: 0, missionsPassed: 0, packages: 0, wasted: 0, busted: 0 });
    this.missions.completed.clear();
    this.dayNight.setHour(15);
    this.begin();
    this.hud.notify('WASD 移动，鼠标转视角，Shift 冲刺');
    this.hud.notify('走近车辆按 F 上车；有司机的车会被你拽下来');
    this.hud.notify('跟着雷达上的蓝色标记去接任务');
  }

  continueGame(): void {
    if (this.mode !== 'title') return;
    const data = loadSave();
    if (!data) return;
    const ps = this.player;
    ps.money = data.money;
    for (const id of Object.keys(ps.weapons) as (keyof typeof ps.weapons)[]) Object.assign(ps.weapons[id], data.weapons[id]);
    ps.weapon = 'fist';
    for (const id of Object.keys(ps.weapons) as (keyof typeof ps.weapons)[]) if (ps.weapons[id].owned && id !== 'fist') ps.weapon = id;
    ps.collectedPackages.clear();
    for (const id of data.packages) ps.collectedPackages.add(id);
    Object.assign(ps.stats, data.stats);
    this.missions.completed.clear();
    for (const id of data.completed) this.missions.completed.add(id);
    this.dayNight.setHour(data.hour);
    this.begin();
    // begin 会重建全部拾取物，找回来的包裹要在这之后再去掉
    for (const pickup of this.world.pickups) if (data.packages.includes(pickup.id)) pickup.active = false;
  }

  pause(): void {
    if (this.mode !== 'playing') return;
    this.setMode('paused');
    this.hud.showPause(true);
    this.releaseLock();
  }

  resume(): void {
    this.hud.showPause(false);
    this.setMode('playing');
    void this.input.requestLock();
  }

  toggleHelp(): void {
    if (this.mode === 'help') {
      this.hud.showHelp(false);
      if (this.helpReturn === 'paused') this.setMode('paused');
      else if (this.helpReturn === 'playing') this.resume();
      else this.setMode('title');
      return;
    }
    if (this.mode !== 'title' && this.mode !== 'paused' && this.mode !== 'playing') return;
    this.helpReturn = this.mode;
    if (this.mode === 'playing') this.releaseLock();
    this.setMode('help');
    this.hud.showHelp(true);
  }

  private openMap(): void {
    if (this.mode !== 'playing') return;
    this.setMode('map');
    this.hud.showMap(true);
    this.releaseLock();
  }

  private closeMap(): void {
    this.hud.showMap(false);
    this.setMode('playing');
    void this.input.requestLock();
  }

  /** 被浪费或被捕：慢动作、大字提示，片刻后在医院或警察局外重生 */
  private onDown(kind: 'wasted' | 'busted'): void {
    if (this.mode !== 'playing') return;
    // 任务因死亡或被捕而中止时不另出「任务失败」的大字；没有任务在身时要把这个标志留着不动，否则下一次真正的失败会被它吞掉
    this.suppressFail = this.missions.active !== null;
    this.missions.abort('');
    this.setMode(kind);
    this.timeScale = 0.35;
    this.faded = false;
    if (kind === 'wasted') {
      this.player.stats.wasted++;
      this.hud.showBig('WASTED', '被浪费了', '#d9534f', 6);
    } else {
      this.player.stats.busted++;
      this.hud.showBig('BUSTED', '被捕了', '#5b8def', 6);
    }
    // 指针锁定留着不动：重生是在主循环里触发的，没有用户手势，到那时再申请会被浏览器拒绝，鼠标就转不动视角了
  }

  /** 在指定地点外重生：回满生命、清空通缉、扣掉一成现金 */
  private respawn(id: 'hospital' | 'police'): void {
    const a = this.player.actor;
    // 车毁人亡时角色早已被从车里甩出来，但 PlayerSystem 还记着那辆车：不清理的话相机和操控会一直绑在残骸上
    this.player.exitVehicle(this.world);
    const spot = this.place(id);
    a.pos.set(spot.x, this.world.groundAt(spot.x, spot.z + 2.2), spot.z + 2.2);
    a.yaw = Math.PI;
    a.vel.set(0, 0, 0);
    a.health = a.maxHealth;
    a.lie = 0;
    a.tumble = 0;
    a.airborne = false;
    a.setState('idle');
    this.player.money = Math.max(0, this.player.money - Math.floor(this.player.money * 0.1));
    this.player.camera.yaw = Math.PI;
    this.police.clear();
    this.lastStars = 0;
    this.timeScale = 1;
    this.faded = false;
    this.hud.fade(0);
    this.hud.setSubtitle('', '');
    this.hud.letterbox(false);
    this.dialogLines = null;
    this.setMode('playing');
    // 死在哪儿的街道不用留着了：把新位置周围的车辆与行人一次填满
    this.traffic.refocus(a.pos.x, a.pos.z, Math.PI, DENSITY);
    void this.input.requestLock();
    this.hud.notify(id === 'hospital' ? '你在医院外醒来，付了一成现金的医药费' : '你被释放了，交了一成现金的保释金', 'wanted');
  }

  private onMissionPassed(mission: MissionDef): void {
    this.player.money += mission.reward;
    this.player.stats.missionsPassed++;
    this.hud.showBig('MISSION PASSED!', `奖励 $${mission.reward}`, '#ffd23f', 4.5);
    this.audio.tone(660, 0.12, 0.14);
    this.startDialog(mission.outro, false);
    this.save();
  }

  save(): void {
    if (!this.world.player) return;
    const ps = this.player;
    writeSave({
      version: 1,
      money: ps.money,
      weapons: structuredClone(ps.weapons),
      completed: [...this.missions.completed],
      packages: [...ps.collectedPackages],
      stats: structuredClone(ps.stats),
      hour: this.dayNight.hour,
    });
  }

  // ---------------------------------------------------------------- 过场对白

  private startDialog(lines: readonly DialogLine[], blocking: boolean): void {
    this.dialogLines = lines;
    this.dialogIndex = 0;
    this.dialogTimer = 0;
    this.dialogBlocking = blocking;
    this.hud.letterbox(blocking);
  }

  private finishDialog(): void {
    const blocking = this.dialogBlocking;
    this.dialogLines = null;
    this.dialogBlocking = false;
    this.hud.setSubtitle('', '');
    this.hud.letterbox(false);
    if (blocking) this.missions.dialogDone = true;
  }

  private updateDialog(real: number): void {
    const lines = this.dialogLines;
    if (!lines) return;
    if (this.dialogBlocking && (this.input.actionHit('confirm') || this.input.actionHit('jump'))) {
      this.finishDialog();
      return;
    }
    this.dialogTimer -= real;
    if (this.dialogTimer > 0) return;
    if (this.dialogIndex >= lines.length) {
      this.finishDialog();
      return;
    }
    const [speaker, text] = lines[this.dialogIndex++];
    this.dialogTimer = Math.max(2.4, 1.4 + text.length * 0.085);
    this.hud.setSubtitle(speaker, text + (this.dialogBlocking ? '　　（回车跳过）' : ''));
  }

  // ---------------------------------------------------------------- 主循环

  start(): void {
    requestAnimationFrame(this.frame);
  }

  private frame = (now: number): void => {
    const real = this.last === 0 ? 1 / 60 : Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.step(real);
    this.draw(real);
    // 本帧的按键按下/松开边沿只有效一帧
    this.input.endFrame();
    requestAnimationFrame(this.frame);
  };

  step(real: number): void {
    const mode = this.mode;
    const dt = real * this.timeScale;
    this.modeTimer += real;
    this.elapsed += real;
    if (mode === 'wasted' || mode === 'busted') {
      if (this.modeTimer > 3.2 && !this.faded) {
        this.faded = true;
        this.hud.fade(1);
      }
      if (this.modeTimer > 4) this.respawn(mode === 'wasted' ? 'hospital' : 'police');
    }
    if (mode !== 'playing' && mode !== 'wasted' && mode !== 'busted' && mode !== 'title') return;

    this.world.time += dt;
    if (this.timeFlows) this.dayNight.update(dt);
    const player = this.world.player;
    const playing = mode === 'playing';
    if (player) {
      this.player.update(this.world, this.input, dt, playing && !this.dialogBlocking);
      this.traffic.update(dt, player.pos.x, player.pos.z, this.player.camera.yaw, DENSITY);
      this.missions.update(dt);
      this.police.update(dt, this.player.camera.yaw, DENSITY);
      if (playing && player.alive) {
        if (this.input.actionHit('pause')) this.pause();
        else if (this.input.actionHit('map')) this.openMap();
        else if (this.input.actionHit('help')) this.toggleHelp();
        else if (this.input.actionHit('quicksave')) {
          this.save();
          this.hud.notify('已快速存档');
        } else if (this.input.actionHit('interact')) {
          if (this.activities.interact()) {
            this.setMode('shop');
            this.releaseLock();
          }
        }
      }
      if (this.world.updatePickups(dt) > 0) this.audio.tone(880, 0.1, 0.1);
    } else {
      // 标题画面：镜头环绕市中心，街道照常运转
      this.titleAngle += real * 0.045;
      this.traffic.update(dt, gridX(5) + 40, gridZ(2) + 40, this.titleAngle + Math.PI, DENSITY);
    }
    for (const actor of this.world.actors) {
      if (actor === player) continue;
      this.world.updateActorCommon(actor, dt);
      if (!actor.vehicle && (actor.airborne || (actor.state !== 'down' && actor.state !== 'dead'))) this.world.moveActor(actor, dt);
    }
    this.world.updateVehicles(dt);
    this.world.sweep();
    // 任务的对白优先：上一个任务的收尾对白还没播完时直接接管
    if (playing && this.missions.dialog && (!this.dialogLines || !this.dialogBlocking)) this.startDialog(this.missions.dialog, true);
    this.updateDialog(real);
  }

  /** 标记：任务目标、安全屋、武器店与喷漆店 */
  private collectMarkers(): Marker[] {
    const markers = this.markers;
    markers.length = 0;
    for (const marker of this.missions.markers) markers.push({ x: marker.x, y: NaN, z: marker.z, radius: marker.radius, color: marker.color });
    const player = this.world.player;
    if (!player) return markers;
    for (const place of this.world.city.places) {
      if (place.kind !== 'safehouse' && place.kind !== 'gunshop' && place.kind !== 'spray') continue;
      const d2 = (place.x - player.pos.x) ** 2 + (place.z - player.pos.z) ** 2;
      if (d2 > 260 * 260) continue;
      // 人已经到了门口就不再画光柱：相机贴得很近时半透明的柱子会糊住整个画面
      if (d2 < 5.5 * 5.5) continue;
      const color = place.kind === 'safehouse' ? '#67c46a' : place.kind === 'gunshop' ? '#ff9a3c' : '#39d6e8';
      markers.push({ x: place.x, y: NaN, z: place.z, radius: place.kind === 'spray' ? 4.5 : 1.5, color });
    }
    return markers;
  }

  /** 雷达上的点：任务目标、城市设施，以及通缉中的警察 */
  private collectBlips(): Blip[] {
    const blips = this.blips;
    blips.length = 0;
    for (const blip of this.missions.blips) blips.push({ x: blip.x, z: blip.z, color: blip.color, size: 1.3 });
    const player = this.world.player;
    if (!player) return blips;
    for (const place of this.world.city.places) {
      if (place.kind !== 'safehouse' && place.kind !== 'gunshop' && place.kind !== 'spray') continue;
      blips.push({ x: place.x, z: place.z, color: place.kind === 'safehouse' ? '#67c46a' : place.kind === 'gunshop' ? '#ff9a3c' : '#39d6e8', square: true, size: 0.8 });
    }
    if (this.police.stars === 0) return blips;
    const flash = Math.floor(this.elapsed * 5) % 2 === 0;
    for (const vehicle of this.world.vehicles) {
      if (vehicle.controller !== 'police' || vehicle.wrecked) continue;
      blips.push({ x: vehicle.pos.x, z: vehicle.pos.z, color: flash ? '#ff3b30' : '#3b7bff' });
    }
    for (const actor of this.world.actors) {
      if (actor.role !== 'cop' || !actor.alive || actor.vehicle) continue;
      blips.push({ x: actor.pos.x, z: actor.pos.z, color: '#3b7bff', size: 0.7 });
    }
    return blips;
  }

  draw(real: number): void {
    const camera = this.renderer.camera;
    const nightAmount = this.dayNight.night;
    if (this.mode === 'title') {
      const cx = gridX(5) + 40;
      const cz = gridZ(2) + 40;
      const radius = 250;
      const x = cx + Math.cos(this.titleAngle) * radius;
      const z = cz + Math.sin(this.titleAngle) * radius;
      const y = 115 + Math.sin(this.titleAngle * 0.7) * 18;
      camera.position.set(x, y, z);
      camera.rotation.set(Math.atan2(22 - y, radius), yawFromDir(cx - x, cz - z), 0, 'YXZ');
    } else {
      this.player.camera.apply(camera);
    }
    this.dayNight.evaluate();
    this.dayNight.apply({
      sky: this.sky,
      water: this.water,
      keyLight: this.renderer.keyLight,
      hemi: this.renderer.hemi,
      fog: this.renderer.fog,
      night: this.night,
      exposure: this.renderer.exposure,
    });
    this.night.uTime.value = this.world.time;
    // 先让被撞动的道具换上新姿态，再按镜头筛选这一帧要画的道具实例
    for (const prop of this.world.propChanges) this.cityView.props.applyKnock(prop);
    this.cityView.update(camera, real, this.world.time, nightAmount);
    this.characters.sync(this.world);
    this.vehicleView.sync(this.world, nightAmount);
    this.effects.process(this.world.fx);
    this.effects.update(real * this.timeScale, this.world);
    this.effects.setMarkers(this.collectMarkers());

    // 玩家载具的车灯用真实的聚光灯，枪口火光用一盏点光源
    const vehicle = this.player.vehicle;
    const headlights = this.renderer.headlights;
    for (let k = 0; k < headlights.length; k++) {
      const light = headlights[k];
      if (vehicle && nightAmount > 0.3 && !vehicle.wrecked) {
        const sinY = Math.sin(vehicle.yaw);
        const cosY = Math.cos(vehicle.yaw);
        const side = k === 0 ? 0.62 : -0.62;
        const front = vehicle.spec.length / 2 - 0.2;
        light.position.set(vehicle.pos.x + cosY * side - sinY * front, vehicle.pos.y + 0.75, vehicle.pos.z - sinY * side - cosY * front);
        light.target.position.set(vehicle.pos.x - sinY * 28, vehicle.pos.y - 0.4, vehicle.pos.z - cosY * 28);
        light.intensity = 1500 * nightAmount;
      } else {
        light.intensity = 0;
      }
    }
    if (this.player.firedThisFrame) this.flash = 1;
    this.flash *= Math.exp(-16 * real);
    const flashLight = this.renderer.flash;
    if (this.flash > 0.02) {
      this.player.actor.muzzle(flashLight.position);
      flashLight.intensity = this.flash * 90;
    } else {
      flashLight.intensity = 0;
    }

    // 声音：一次性音效、引擎、打滑、警笛
    const a = this.player.actor;
    const viewYaw = this.mode === 'title' ? this.titleAngle : this.player.camera.yaw;
    const lx = this.mode === 'title' ? camera.position.x : a.pos.x;
    const lz = this.mode === 'title' ? camera.position.z : a.pos.z;
    this.audio.process(this.world.fx, lx, lz, viewYaw);
    if (vehicle) {
      const speed = Math.abs(vehicle.speed);
      const gear = 0.3;
      const rpm = speed < 0.5 ? 0.08 + vehicle.throttle * 0.2 : 0.2 + (((speed / vehicle.spec.maxSpeed) % gear) / gear) * 0.8;
      this.audio.setEngine(true, rpm, vehicle.throttle);
      const sideSpeed = Math.abs(vehicle.vel.x * Math.cos(vehicle.yaw) - vehicle.vel.z * Math.sin(vehicle.yaw));
      this.audio.setSkid(vehicle.airborne ? 0 : clamp((sideSpeed - 2.5) / 6, 0, 1));
    } else {
      this.audio.setEngine(false, 0, 0);
      this.audio.setSkid(0);
    }
    let sirenX: number | null = null;
    let sirenZ = 0;
    let sirenDistance = Infinity;
    for (const v of this.world.vehicles) {
      if (!v.siren || v.wrecked) continue;
      const d = (v.pos.x - lx) ** 2 + (v.pos.z - lz) ** 2;
      if (d < sirenDistance) {
        sirenDistance = d;
        sirenX = v.pos.x;
        sirenZ = v.pos.z;
      }
    }
    this.audio.setSiren(sirenX, sirenZ, lx, lz, viewYaw);
    for (const event of this.world.fx) {
      if (event.kind === 'explosion') {
        const d = Math.hypot(event.x - a.pos.x, event.z - a.pos.z);
        if (d < 70) this.player.camera.shake = Math.max(this.player.camera.shake, 0.6 * (1 - d / 70));
      }
    }

    this.sky.follow(camera);
    this.water.follow(camera);
    const fx = -Math.sin(camera.rotation.y) * Math.cos(camera.rotation.x);
    const fz = -Math.cos(camera.rotation.y) * Math.cos(camera.rotation.x);
    this.renderer.focus(camera.position.x + fx * 25, Math.max(0, camera.position.y * 0.5), camera.position.z + fz * 25, this.dayNight.keyDir);
    this.renderer.render();
    this.renderer.tick(real);
    this.world.endFrame();
    this.updateHud(real);
  }

  private updateHud(real: number): void {
    this.hud.tick(real);
    if (this.mode === 'title') return;
    const { hud } = this;
    const ps = this.player;
    const a = ps.actor;
    const spec = WEAPONS[ps.weapon];
    const state = ps.weapons[ps.weapon];
    hud.setMoney(ps.money);
    hud.setStars(this.police.stars, this.police.blinking);
    hud.setWeapon(spec.label, state.clip, ps.weapon === 'fist' ? -1 : state.reserve, ps.reloading > 0 ? 1 - ps.reloading / spec.reloadTime : -1);
    hud.setVitals(a.health, a.maxHealth, a.armor, real);
    hud.setTimer(this.missions.timer);
    hud.setObjective(this.missions.objective);
    hud.setPrompt(this.prompt());
    hud.setCrosshair(this.mode === 'playing' && !ps.vehicle && a.aiming);
    hud.setClock(this.dayNight.hour);
    const vehicle = ps.vehicle;
    hud.setSpeed(vehicle ? Math.abs(vehicle.speed) * 3.6 : null);
    const district = districtAt(a.pos.x, a.pos.z);
    const name = district ? DISTRICT_NAMES[district] ?? district : null;
    if (name && name !== this.lastDistrict) {
      this.lastDistrict = name;
      hud.setArea(name);
    }
    const cam = ps.camera;
    const px = vehicle ? vehicle.pos.x : a.pos.x;
    const pz = vehicle ? vehicle.pos.z : a.pos.z;
    if (this.mode === 'map') hud.drawMap(px, pz, cam.yaw, this.collectBlips());
    else hud.drawRadar(px, pz, cam.yaw, vehicle ? 150 + Math.abs(vehicle.speed) * 1.3 : 100, this.collectBlips());
  }

  /** 当前该显示的操作提示 */
  private prompt(): string {
    if (this.mode !== 'playing') return '';
    const ps = this.player;
    const a = ps.actor;
    if (!a.alive || this.dialogBlocking) return '';
    if (!ps.vehicle) {
      const activity = this.activities.prompt();
      if (activity) return activity;
      // 附近有车就提示可以上车
      for (const vehicle of this.world.vehicles) {
        if (vehicle.wrecked || vehicle.inWater || Math.abs(vehicle.pos.y - a.pos.y) > 2) continue;
        const reach = vehicle.spec.length / 2 + 1.9;
        if ((vehicle.pos.x - a.pos.x) ** 2 + (vehicle.pos.z - a.pos.z) ** 2 < reach * reach) return vehicle.driver ? '按 F 抢车：把司机拽下来' : '按 F 上车';
      }
      return '';
    }
    return this.activities.prompt() || '按 F 下车';
  }

  // ---------------------------------------------------------------- 菜单按键与窗口事件

  private onMenuKey = (event: KeyboardEvent): void => {
    if (this.input.capture) return;
    const code = event.code;
    if (this.mode === 'map' && (code === 'Escape' || code === 'KeyM' || code === 'Tab')) {
      event.preventDefault();
      this.closeMap();
    } else if (this.mode === 'paused' && code === 'Slash') {
      this.toggleHelp();
    } else if (this.mode === 'paused' && code === 'Escape') {
      this.resume();
    } else if (this.mode === 'shop' && code === 'Escape') {
      this.activities.closeShop();
      this.resume();
    } else if (this.mode === 'help' && (code === 'Escape' || code === 'Slash')) {
      this.toggleHelp();
    } else if (this.mode === 'title' && code === 'Enter') {
      this.newGame();
    }
  };

  /** 游戏时间是否流动（调试用） */
  setTimeFlows(flows: boolean): void {
    this.timeFlows = flows;
  }

  private onResize = (): void => {
    this.renderer.resize();
  };

  private onCanvasDown = (): void => {
    if (this.mode === 'playing' && !this.input.pointerLocked) this.input.requestLock();
  };

  dispose(): void {
    window.removeEventListener('keydown', this.onMenuKey);
    window.removeEventListener('resize', this.onResize);
    this.input.detach();
    this.renderer.gl.dispose();
  }
}
