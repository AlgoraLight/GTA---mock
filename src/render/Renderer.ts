import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { BloomOutputPass, BloomPass } from './Bloom';
import { HelicopterView } from './HelicopterView';

/**
 * 渲染器：WebGL 上下文、场景、相机、固定的几盏灯、后期处理与自适应分辨率。
 *
 * 光源的数量在运行期间不变（只改强度），这样着色器不会因为增删光源而重新编译：
 * 1 个主方向光（带阴影，白天是太阳、夜里是月亮）、1 个半球光、
 * 2 个聚光灯（玩家车灯）、1 个聚光灯（直升机探照灯）、1 个点光源（枪口火光/爆炸的闪光）。
 */

export interface QualitySettings {
  /** 是否开启 bloom */
  bloom: boolean;
  /** 开启 bloom 时使用的抗锯齿方式（关闭 bloom 时走画布自带的抗锯齿） */
  antialias: 'none' | 'fxaa' | 'msaa';
  /** 阴影贴图边长（像素），0 表示关闭阴影 */
  shadowMapSize: number;
  /** 阴影相机覆盖的半宽（米） */
  shadowExtent: number;
  /** 渲染像素比的上限（相对设备像素比） */
  maxPixelRatio: number;
  /** 帧率不足时自动降低渲染分辨率 */
  adaptive: boolean;
}

export const QUALITY_PRESETS: Record<'low' | 'medium' | 'high', QualitySettings> = {
  low: { bloom: false, antialias: 'none', shadowMapSize: 1024, shadowExtent: 90, maxPixelRatio: 1, adaptive: true },
  medium: { bloom: true, antialias: 'fxaa', shadowMapSize: 2048, shadowExtent: 120, maxPixelRatio: 1.25, adaptive: true },
  high: { bloom: true, antialias: 'msaa', shadowMapSize: 4096, shadowExtent: 150, maxPixelRatio: 2, adaptive: false },
};

export interface RenderStats {
  fps: number;
  /** 当前实际使用的像素比 */
  pixelRatio: number;
  drawCalls: number;
  triangles: number;
}

export class Renderer {
  readonly gl: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly keyLight: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight = new THREE.HemisphereLight(0xbfe3ff, 0x8a7f6a, 1.2);
  readonly headlights: THREE.SpotLight[];
  readonly searchlight: THREE.SpotLight;
  readonly flash: THREE.PointLight;
  /** 警用直升机的视图；每帧用 renderer.helicopter.update(police.helicopter, dt, 夜间程度) 更新 */
  readonly helicopter: HelicopterView;
  readonly fog = new THREE.FogExp2(0xcfe4f0, 0.0006);
  readonly exposure = { value: 1 };
  readonly stats: RenderStats = { fps: 60, pixelRatio: 1, drawCalls: 0, triangles: 0 };

  private composer: EffectComposer | null = null;
  private readonly bufferSize = new THREE.Vector2();
  private settings: QualitySettings = QUALITY_PRESETS.medium;
  private resolutionScale = 1;
  private avgFrame = 0.016;
  private checkTimer = 0;
  /** 一个统计窗口里跑满刷新率与明显偏慢的帧数 */
  private fastFrames = 0;
  private slowFrames = 0;
  /** 距上一次调整分辨率过了多久，以及试出来的分辨率上界（升上去就画不动的档位）及其有效期 */
  private sinceChange = 100;
  private ceiling = 1;
  private ceilingTimer = 0;
  private readonly lightTarget = new THREE.Object3D();

  constructor(canvas: HTMLCanvasElement) {
    this.gl = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
    this.gl.toneMapping = THREE.ACESFilmicToneMapping;
    this.gl.shadowMap.enabled = true;
    this.gl.shadowMap.type = THREE.PCFShadowMap;
    this.gl.setClearColor(0x000000, 1);
    this.gl.info.autoReset = false;

    this.camera = new THREE.PerspectiveCamera(60, 1, 0.35, 9000);
    this.scene.fog = this.fog;

    this.keyLight = new THREE.DirectionalLight(0xfff3df, 3);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.bias = -0.0004;
    this.keyLight.shadow.normalBias = 0.7;
    this.keyLight.shadow.camera.near = 1;
    this.keyLight.shadow.camera.far = 900;
    this.scene.add(this.keyLight);
    this.scene.add(this.lightTarget);
    this.keyLight.target = this.lightTarget;
    this.scene.add(this.hemi);

    const makeSpot = (angle: number, distance: number): THREE.SpotLight => {
      const light = new THREE.SpotLight(0xfff2d6, 0, distance, angle, 0.5, 1.1);
      light.castShadow = false;
      const target = new THREE.Object3D();
      this.scene.add(light);
      this.scene.add(target);
      light.target = target;
      return light;
    };
    this.headlights = [makeSpot(0.52, 75), makeSpot(0.52, 75)];
    this.searchlight = makeSpot(0.2, 160);
    this.flash = new THREE.PointLight(0xffc070, 0, 30, 1.6);
    this.scene.add(this.flash);
    // 直升机的机身、光柱与光斑；探照灯就是上面预留的那一盏，由视图每帧摆位置
    this.helicopter = new HelicopterView(this.searchlight);
    this.scene.add(this.helicopter.group);

    this.resize();
  }

  /** 应用画质设置：bloom、阴影分辨率、像素比上限 */
  setQuality(settings: QualitySettings): void {
    this.settings = settings;
    const size = Math.max(1, settings.shadowMapSize);
    if (this.keyLight.shadow.mapSize.x !== size) {
      this.keyLight.shadow.mapSize.set(size, size);
      // 换分辨率必须释放旧的阴影贴图，否则不会重新分配
      this.keyLight.shadow.map?.dispose();
      this.keyLight.shadow.map = null;
    }
    this.gl.shadowMap.enabled = settings.shadowMapSize > 0;
    const extent = settings.shadowExtent;
    const shadowCamera = this.keyLight.shadow.camera;
    shadowCamera.left = -extent;
    shadowCamera.right = extent;
    shadowCamera.top = extent;
    shadowCamera.bottom = -extent;
    shadowCamera.updateProjectionMatrix();

    if (this.composer) {
      for (const pass of this.composer.passes) pass.dispose();
      this.composer.dispose();
      this.composer = null;
    }
    if (settings.bloom) {
      const size = this.gl.getDrawingBufferSize(this.bufferSize);
      const samples = settings.antialias === 'msaa' ? 4 : 0;
      const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples });
      const composer = new EffectComposer(this.gl, target);
      composer.addPass(new RenderPass(this.scene, this.camera));
      const bloom = new BloomPass(size.x, size.y, 0.92);
      composer.addPass(bloom);
      composer.addPass(new BloomOutputPass(bloom, size.x, size.y, 0.34, 0.28, settings.antialias === 'fxaa'));
      this.composer = composer;
    }
    this.resize();
  }

  /** 画布尺寸变化后调用：更新相机与后期处理链的尺寸 */
  resize(): void {
    const canvas = this.gl.domElement;
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    const base = Math.min(window.devicePixelRatio || 1, this.settings.maxPixelRatio);
    const ratio = Math.max(0.5, base * this.resolutionScale);
    this.gl.setPixelRatio(ratio);
    this.gl.setSize(width, height, false);
    this.camera.aspect = width / height;
    // 视野较宽的屏幕（带鱼屏）保持竖直视野不变
    this.camera.fov = width / height > 2.1 ? 50 : 60;
    this.camera.updateProjectionMatrix();
    if (this.composer) {
      this.composer.setPixelRatio(ratio);
      this.composer.setSize(width, height);
    }
    this.stats.pixelRatio = ratio;
  }

  /**
   * 提前编译场景里所有材质的着色器程序，包括暂时看不见的对象（只在夜里出现的灯塔光束、路灯光斑等），
   * 免得它们第一次进画面时卡一下。场景组装完成后调用一次。
   */
  precompile(): void {
    // 开着后期处理时，场景是画进处理链的缓冲区、最后一步才输出到屏幕。着色器程序按「画到哪里」分成不同的版本
    // （色调映射和颜色空间只在输出到屏幕的那一步做），所以要先把同一个缓冲区绑上再编译，否则编出来的是用不上的版本。
    const target = this.composer ? this.composer.renderTarget1 : null;
    this.gl.setRenderTarget(target);
    this.gl.compile(this.scene, this.camera);
    this.gl.setRenderTarget(null);
    // 着色器程序要到第一次使用时才真正等显卡驱动编译完：这里挨个「用」一遍，把等待留在加载阶段
    for (const program of this.gl.info.programs ?? []) program.getUniforms();
  }

  /**
   * 把主光的阴影相机对准关注点；按阴影纹素对齐以减少移动时的阴影抖动。
   * @param direction 主光的方向（指向光源），y 不会小于 0.08，避免阴影相机退化
   */
  focus(x: number, y: number, z: number, direction: THREE.Vector3): void {
    const texel = (this.settings.shadowExtent * 2) / Math.max(1, this.settings.shadowMapSize);
    const sx = Math.round(x / texel) * texel;
    const sz = Math.round(z / texel) * texel;
    this.lightTarget.position.set(sx, y, sz);
    this.lightTarget.updateMatrixWorld();
    // 主光放在关注点沿光线反方向 350 m 处
    const lift = Math.max(0.08, direction.y);
    const horizontal = Math.sqrt(Math.max(0, 1 - lift * lift)) / Math.max(1e-4, Math.hypot(direction.x, direction.z));
    this.keyLight.position.set(sx + direction.x * horizontal * 350, y + lift * 350, sz + direction.z * horizontal * 350);
  }

  /**
   * 每帧调用一次：统计帧率，并在自适应模式下按实测帧时间升降渲染分辨率。
   * gameplay 为 false 表示这一帧画面上是菜单：只统计帧率，不据此调整分辨率——
   * 菜单的界面动画、打开和关闭那一两帧的耗时说明不了游戏本身画不画得动。
   * 返回是否发生了重设尺寸。
   */
  tick(dt: number, gameplay: boolean): boolean {
    // 超过 45 ms 的帧是被节流或卡住后的补帧，不代表渲染性能
    if (dt <= 0 || dt > 0.045) return false;
    this.stats.fps += (1 / dt - this.stats.fps) * 0.05;
    if (!this.settings.adaptive) return false;
    // 标签页不可见时浏览器会把动画帧节流到很低的频率，这样的帧时间同样说明不了显卡忙不忙
    if (!gameplay || document.visibilityState !== 'visible') {
      this.clearWindow();
      return false;
    }
    this.avgFrame += (dt - this.avgFrame) * 0.05;
    if (dt > 0.02) this.slowFrames++;
    else if (dt < 0.0185) this.fastFrames++;
    this.checkTimer += dt;
    this.sinceChange += dt;
    this.ceilingTimer -= dt;
    if (this.ceilingTimer <= 0) this.ceiling = 1;
    // 每 2.5 秒调一次，避免在阈值附近来回抖动
    if (this.checkTimer < 2.5) return false;
    this.checkTimer = 0;
    let scale = this.resolutionScale;
    // 跑满刷新率的帧（60 Hz 下约 16.7 ms）占八成以上说明显卡有余量，升一档；慢帧比快帧还多才是画不动，降一档。
    // 只看平均帧时间不行：60 Hz 屏幕上显卡再快，帧时间也降不到 16.7 ms 以下，降过的分辨率就永远升不回来。
    if (this.fastFrames >= (this.fastFrames + this.slowFrames) * 0.8) scale = Math.min(this.ceiling, scale + 0.1);
    else if (this.slowFrames > this.fastFrames && this.avgFrame > 0.022) {
      scale = Math.max(0.6, scale - 0.1);
      // 刚升上去就又画不动：记住这个上界，半分钟内不再往上试
      if (this.sinceChange < 6) {
        this.ceiling = scale;
        this.ceilingTimer = 30;
      }
    }
    this.fastFrames = 0;
    this.slowFrames = 0;
    if (scale === this.resolutionScale) return false;
    this.resolutionScale = scale;
    this.sinceChange = 0;
    this.resize();
    return true;
  }

  /** 清空统计窗口：之后的帧时间重新累计 */
  private clearWindow(): void {
    this.avgFrame = 0;
    this.fastFrames = 0;
    this.slowFrames = 0;
    this.checkTimer = 0;
  }

  render(): void {
    this.gl.info.reset();
    this.gl.toneMappingExposure = this.exposure.value;
    if (this.composer) this.composer.render();
    else this.gl.render(this.scene, this.camera);
    this.stats.drawCalls = this.gl.info.render.calls;
    this.stats.triangles = this.gl.info.render.triangles;
  }
}
