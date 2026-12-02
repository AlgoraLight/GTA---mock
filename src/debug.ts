import type { Game } from './Game';

/**
 * 调试接口：URL 带 `?debug` 时挂到 `window.__neonbay`。
 * 供冒烟测试与开发调试传送玩家、生成载具、设置通缉与时间、读取状态，正式游玩时不暴露。
 */
export interface DebugApi {
  /** 就绪后为 true */
  ready: boolean;
  /** 游戏实例本体，便于在控制台里直接查看场景与状态 */
  game: Game;
  setCamera(x: number, y: number, z: number, yaw: number, pitch: number): void;
  setTime(hour: number): void;
  setTimeFlows(flows: boolean): void;
  /** 不依赖动画帧，手动推进 dt 秒并渲染一帧（后台标签页里 requestAnimationFrame 会被节流） */
  step(dt: number): void;
  stats(): Record<string, number>;
}

export function installDebugApi(game: Game): DebugApi {
  const api: DebugApi = {
    ready: true,
    game,
    setCamera(x, y, z, yaw, pitch) {
      const camera = game.renderer.camera;
      camera.position.set(x, y, z);
      camera.rotation.set(pitch, yaw, 0, 'YXZ');
      camera.updateMatrixWorld();
    },
    setTime(hour) {
      game.dayNight.setHour(hour);
      game.step(0);
    },
    setTimeFlows(flows) {
      game.timeFlows = flows;
    },
    step(dt) {
      game.step(dt);
      game.draw();
    },
    stats() {
      const { stats } = game.renderer;
      return {
        fps: Math.round(stats.fps),
        pixelRatio: stats.pixelRatio,
        drawCalls: stats.drawCalls,
        triangles: stats.triangles,
        hour: game.dayNight.hour,
        night: game.dayNight.night,
      };
    },
  };
  (window as unknown as { __neonbay: DebugApi }).__neonbay = api;
  return api;
}
