import { createNightUniforms } from '@/render/materials';
import { CityView } from '@/render/CityView';
import { Renderer, QUALITY_PRESETS } from '@/render/Renderer';
import { Sky } from '@/render/Sky';
import { createTextures } from '@/render/textures';
import { Water } from '@/render/Water';
import { DayNight } from '@/systems/DayNight';
import { DEFAULT_SEED, generateCity } from '@/world/CityGenerator';

/**
 * 游戏的总装：拥有城市数据、渲染器、各个视图与系统，并驱动主循环。
 */
export class Game {
  readonly renderer: Renderer;
  readonly city = generateCity(DEFAULT_SEED);
  readonly night = createNightUniforms();
  readonly sky = new Sky();
  readonly water = new Water();
  readonly dayNight = new DayNight();
  readonly cityView: CityView;
  /** 游戏开始以来经过的秒数（未暂停的时间） */
  time = 0;
  /** 游戏时间是否流动 */
  timeFlows = true;
  private last = 0;
  private readonly frame = (now: number): void => {
    const dt = this.last === 0 ? 1 / 60 : Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.step(dt);
    this.draw();
    requestAnimationFrame(this.frame);
  };

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new Renderer(canvas);
    this.renderer.setQuality(QUALITY_PRESETS.medium);
    this.cityView = new CityView(this.city, createTextures(), this.night);
    this.renderer.scene.add(this.sky.mesh);
    this.renderer.scene.add(this.water.mesh);
    this.renderer.scene.add(this.cityView.group);
    window.addEventListener('resize', this.onResize);
    this.dayNight.evaluate();
  }

  private readonly onResize = (): void => {
    this.renderer.resize();
  };

  start(): void {
    requestAnimationFrame(this.frame);
  }

  /** 推进仿真 */
  step(dt: number): void {
    this.time += dt;
    if (this.timeFlows) this.dayNight.update(dt);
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
    this.cityView.update(dt, this.time, this.dayNight.night);
    this.water.uniforms.uTime.value = this.time;
    this.sky.uniforms.uTime.value = this.time;
  }

  /** 渲染一帧。相机由外部（摄像机系统或调试接口）摆好之后调用。 */
  draw(): void {
    const camera = this.renderer.camera;
    this.sky.follow(camera);
    this.water.follow(camera);
    // 阴影范围跟随相机前方约 25 m 处，高度取相机高度的一半以免贴近地面时阴影相机切进地里
    const fx = -Math.sin(camera.rotation.y) * Math.cos(camera.rotation.x);
    const fz = -Math.cos(camera.rotation.y) * Math.cos(camera.rotation.x);
    this.renderer.focus(camera.position.x + fx * 25, Math.max(0, camera.position.y * 0.5), camera.position.z + fz * 25, this.dayNight.keyDir);
    this.renderer.render();
  }

  dispose(): void {
    window.removeEventListener('resize', this.onResize);
    this.renderer.gl.dispose();
  }
}
