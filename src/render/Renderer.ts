import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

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
  low: { bloom: false, shadowMapSize: 1024, shadowExtent: 90, maxPixelRatio: 1, adaptive: true },
  medium: { bloom: true, shadowMapSize: 2048, shadowExtent: 120, maxPixelRatio: 1.25, adaptive: true },
  high: { bloom: true, shadowMapSize: 4096, shadowExtent: 150, maxPixelRatio: 2, adaptive: false },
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
  readonly fog = new THREE.FogExp2(0xcfe4f0, 0.0006);
  readonly exposure = { value: 1 };
  readonly stats: RenderStats = { fps: 60, pixelRatio: 1, drawCalls: 0, triangles: 0 };

  private composer: EffectComposer | null = null;
  private settings: QualitySettings = QUALITY_PRESETS.medium;
  private resolutionScale = 1;
  private slowFrames = 0;
  private fastFrames = 0;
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

    this.composer?.dispose();
    this.composer = null;
    if (settings.bloom) {
      const size = this.gl.getDrawingBufferSize(new THREE.Vector2());
      const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
      const composer = new EffectComposer(this.gl, target);
      composer.addPass(new RenderPass(this.scene, this.camera));
      const bloom = new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), 0.55, 0.6, 0.92);
      composer.addPass(bloom);
      composer.addPass(new OutputPass());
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
    const horizontal = Math.sqrt(Math.max(0, 1 - lift * lift)) / Math.max(1e-4, Math.hypot(direction.x, direction.z)) ;
    this.keyLight.position.set(sx + direction.x * horizontal * 350, y + lift * 350, sz + direction.z * horizontal * 350);
  }

  /**
   * 每帧调用一次：统计帧率，并在自适应模式下按实测帧时间升降渲染分辨率。
   * 返回是否发生了重设尺寸。
   */
  tick(dt: number): boolean {
    if (dt <= 0 || dt > 0.5) return false;
    this.stats.fps += (1 / dt - this.stats.fps) * 0.05;
    if (!this.settings.adaptive) return false;
    if (dt > 0.021) {
      this.slowFrames++;
      this.fastFrames = 0;
    } else if (dt < 0.0145) {
      this.fastFrames++;
      this.slowFrames = 0;
    } else {
      this.slowFrames = 0;
      this.fastFrames = 0;
    }
    // 连续 90 帧（约 1.5 秒）偏慢才降档，偏快则升档，避免在阈值附近来回抖动
    if (this.slowFrames > 90 && this.resolutionScale > 0.6) {
      this.resolutionScale = Math.max(0.6, this.resolutionScale - 0.1);
      this.slowFrames = 0;
      this.resize();
      return true;
    }
    if (this.fastFrames > 240) {
      const base = Math.min(window.devicePixelRatio || 1, this.settings.maxPixelRatio);
      if (this.resolutionScale < 1 && base * this.resolutionScale < base - 0.01) {
        this.resolutionScale = Math.min(1, this.resolutionScale + 0.1);
        this.fastFrames = 0;
        this.resize();
        return true;
      }
    }
    return false;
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
