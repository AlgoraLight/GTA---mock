import type { Game } from './Game';
import type { WeaponId } from '@/data/gameplay';

/**
 * 调试接口：URL 带 `?debug` 时挂到 `window.__neonbay`。
 * 供冒烟测试与开发调试直接驱动游戏：开始新游戏、传送、发武器、设置通缉与时间、注入按键与鼠标移动、读取状态。
 * 正式游玩（不带参数）时不暴露。
 */
export interface DebugApi {
  ready: boolean;
  game: Game;
  newGame(): void;
  /** 瞬移到 (x, z)；y 取该处的地面高度 */
  teleport(x: number, z: number): void;
  /** 设置视角朝向 */
  setCamera(yaw: number, pitch: number): void;
  /** 注入鼠标移动（像素） */
  look(dx: number, dy: number): void;
  /** 按住或松开一个键（KeyboardEvent.code），或鼠标键 Mouse0 / Mouse2 */
  key(code: string, down: boolean): void;
  give(weapon: WeaponId, ammo: number): void;
  setWanted(stars: number): void;
  setTime(hour: number): void;
  setTimeFlows(flows: boolean): void;
  /** 在玩家前方 dx、dz 米处放一辆车，返回它的编号 */
  spawnVehicle(type: string, dx: number, dz: number): number;
  /** 不依赖动画帧，手动推进 dt 秒并渲染一帧（后台标签页里 requestAnimationFrame 会被节流） */
  step(dt: number): void;
  /** 只推进仿真、不渲染，按 1/60 秒步进 seconds 秒 */
  run(seconds: number): void;
  state(): Record<string, unknown>;
  stats(): Record<string, number>;
}

export function installDebugApi(game: Game): DebugApi {
  const input = game.input;
  const world = game.world;
  const api: DebugApi = {
    ready: true,
    game,
    newGame() {
      // 上一局还在进行时先退回标题画面，这样从任何状态都能重开一局
      if (game.mode !== 'title') game.enterTitle();
      game.newGame();
    },
    teleport(x, z) {
      const actor = game.player.actor;
      const y = world.groundAt(x, z);
      actor.pos.set(x, y, z);
      actor.vel.set(0, 0, 0);
      if (game.player.vehicle) {
        game.player.vehicle.pos.set(x, y, z);
        game.player.vehicle.vel.set(0, 0, 0);
      }
    },
    setCamera(yaw, pitch) {
      game.player.camera.yaw = yaw;
      game.player.camera.pitch = pitch;
    },
    look(dx, dy) {
      input.virtualLook(dx, dy);
    },
    key(code, down) {
      input.virtualKey(code, down);
    },
    give(weapon, ammo) {
      game.player.giveWeapon(weapon, ammo);
    },
    setWanted(stars) {
      if (stars > 0) game.police.setStars(stars);
      else game.police.clear();
    },
    setTime(hour) {
      game.dayNight.setHour(hour);
    },
    setTimeFlows(flows) {
      game.setTimeFlows(flows);
    },
    step(dt) {
      game.step(dt);
      game.draw(dt);
      game.input.endFrame();
    },
    /** 只推进仿真、不渲染，按 1/60 秒步进 seconds 秒（比逐步渲染快得多） */
    run(seconds: number) {
      const frames = Math.round(seconds * 60);
      for (let i = 0; i < frames; i++) {
        game.step(1 / 60);
        // 特效事件平时由渲染一帧时消费并清空；只推进仿真时要手动清，否则会越积越多
        game.world.endFrame();
        game.input.endFrame();
      }
    },
    spawnVehicle(type, dx, dz) {
      const actor = game.player.actor;
      const vehicle = world.spawnVehicle(type as never, actor.pos.x + dx, actor.pos.z + dz, actor.yaw);
      vehicle.controller = 'none';
      return vehicle.id;
    },
    state() {
      const player = game.player;
      const a = player.actor;
      let traffic = 0;
      let parked = 0;
      let police = 0;
      for (const v of world.vehicles) {
        if (v.controller === 'traffic') traffic++;
        else if (v.controller === 'police') police++;
        else if (v.controller === 'none' && !v.driver) parked++;
      }
      const roles: Record<string, number> = {};
      for (const actor of world.actors) roles[actor.role] = (roles[actor.role] ?? 0) + 1;
      return {
        mode: game.mode,
        player: {
          x: Math.round(a.pos.x * 10) / 10,
          y: Math.round(a.pos.y * 10) / 10,
          z: Math.round(a.pos.z * 10) / 10,
          health: Math.round(a.health),
          armor: Math.round(a.armor),
          state: a.state,
          weapon: player.weapon,
          money: player.money,
          inVehicle: player.vehicle !== null,
          speed: player.vehicle ? Math.round(player.vehicle.speed * 10) / 10 : 0,
        },
        camera: { yaw: Math.round(player.camera.yaw * 100) / 100, pitch: Math.round(player.camera.pitch * 100) / 100 },
        wanted: game.police.stars,
        mission: { active: game.missions.active?.mission.id ?? null, objective: game.missions.objective, completed: [...game.missions.completed] },
        vehicles: { traffic, parked, police, total: world.vehicles.length },
        actors: roles,
        pickups: world.pickups.filter((p) => p.active).length,
      };
    },
    stats() {
      const { stats } = game.renderer;
      return {
        fps: Math.round(stats.fps),
        pixelRatio: stats.pixelRatio,
        drawCalls: stats.drawCalls,
        triangles: stats.triangles,
        hour: Math.round(game.dayNight.hour * 100) / 100,
        night: Math.round(game.dayNight.night * 100) / 100,
      };
    },
  };
  (window as unknown as { __neonbay: DebugApi }).__neonbay = api;
  return api;
}
