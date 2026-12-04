import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js';
import { OutputShader } from 'three/addons/shaders/OutputShader.js';

/**
 * 精简 bloom 后期处理：只用 1/4 和 1/8 两级分辨率（共 6 个小尺寸通道），
 * 再在最终输出通道里把两级辉光叠加进线性画面、顺手做 tone mapping 与 sRGB 转换。
 * 相比 UnrealBloomPass 的 13 个通道，纹理采样面积不到原来的 1/8，且省掉单独的合成写入。
 */

const QUAD_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
}
`;

/** 4 次双线性采样覆盖 4×4 源像素做抗闪烁下采样，再按柔和阈值筛出高光 */
const PREFILTER_FRAGMENT = /* glsl */ `
uniform sampler2D tSource;
uniform vec2 uTexel;
uniform float uThreshold;
varying vec2 vUv;
void main() {
  vec3 c = texture2D( tSource, vUv + uTexel * vec2( -1.0, -1.0 ) ).rgb
         + texture2D( tSource, vUv + uTexel * vec2(  1.0, -1.0 ) ).rgb
         + texture2D( tSource, vUv + uTexel * vec2( -1.0,  1.0 ) ).rgb
         + texture2D( tSource, vUv + uTexel * vec2(  1.0,  1.0 ) ).rgb;
  c *= 0.25;
  float luma = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
  float factor = smoothstep( uThreshold, uThreshold + 0.06, luma );
  gl_FragColor = vec4( c * factor, 1.0 );
}
`;

/** 2×2 双线性盒式下采样，从 1/4 缩到 1/8 以获得更宽的柔和光晕 */
const DOWN_FRAGMENT = /* glsl */ `
uniform sampler2D tSource;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec3 c = texture2D( tSource, vUv + uTexel * vec2( -0.5, -0.5 ) ).rgb
         + texture2D( tSource, vUv + uTexel * vec2(  0.5, -0.5 ) ).rgb
         + texture2D( tSource, vUv + uTexel * vec2( -0.5,  0.5 ) ).rgb
         + texture2D( tSource, vUv + uTexel * vec2(  0.5,  0.5 ) ).rgb;
  gl_FragColor = vec4( c * 0.25, 1.0 );
}
`;

/** 9-tap 分离高斯模糊，利用硬件双线性插值压成 5 次采样 */
const BLUR_FRAGMENT = /* glsl */ `
uniform sampler2D tSource;
uniform vec2 uStep;
varying vec2 vUv;
void main() {
  vec3 c = texture2D( tSource, vUv ).rgb * 0.2270270270;
  c += ( texture2D( tSource, vUv + uStep * 1.3846153846 ).rgb
       + texture2D( tSource, vUv - uStep * 1.3846153846 ).rgb ) * 0.3162162162;
  c += ( texture2D( tSource, vUv + uStep * 3.2307692308 ).rgb
       + texture2D( tSource, vUv - uStep * 3.2307692308 ).rgb ) * 0.0702702703;
  gl_FragColor = vec4( c, 1.0 );
}
`;

function makeTarget(width: number, height: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(Math.max(1, width), Math.max(1, height), {
    type: THREE.HalfFloatType,
    depthBuffer: false,
    stencilBuffer: false,
  });
}

function makeMaterial(fragmentShader: string, uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: QUAD_VERTEX,
    fragmentShader,
    depthTest: false,
    depthWrite: false,
  });
}

/** 计算 1/4（近晕）与 1/8（宽晕）两张辉光贴图，不改动 composer 的主缓冲 */
export class BloomPass extends Pass {
  private readonly quarterA: THREE.WebGLRenderTarget;
  private readonly quarterB: THREE.WebGLRenderTarget;
  private readonly eighthA: THREE.WebGLRenderTarget;
  private readonly eighthB: THREE.WebGLRenderTarget;
  private readonly prefilter: THREE.ShaderMaterial;
  private readonly down: THREE.ShaderMaterial;
  private readonly blur: THREE.ShaderMaterial;
  private readonly quad: FullScreenQuad;

  constructor(width: number, height: number, threshold = 0.92) {
    super();
    this.needsSwap = false;
    const qw = Math.max(1, Math.round(width / 4));
    const qh = Math.max(1, Math.round(height / 4));
    const ew = Math.max(1, Math.round(width / 8));
    const eh = Math.max(1, Math.round(height / 8));
    this.quarterA = makeTarget(qw, qh);
    this.quarterB = makeTarget(qw, qh);
    this.eighthA = makeTarget(ew, eh);
    this.eighthB = makeTarget(ew, eh);

    this.prefilter = makeMaterial(PREFILTER_FRAGMENT, {
      tSource: { value: null },
      uTexel: { value: new THREE.Vector2(1 / Math.max(1, width), 1 / Math.max(1, height)) },
      uThreshold: { value: threshold },
    });
    this.down = makeMaterial(DOWN_FRAGMENT, {
      tSource: { value: null },
      uTexel: { value: new THREE.Vector2(1 / qw, 1 / qh) },
    });
    this.blur = makeMaterial(BLUR_FRAGMENT, {
      tSource: { value: null },
      uStep: { value: new THREE.Vector2(1 / qw, 0) },
    });
    this.quad = new FullScreenQuad(this.prefilter);
  }

  /** 1/4 分辨率的近距辉光贴图 */
  get near(): THREE.Texture {
    return this.quarterA.texture;
  }

  /** 1/8 分辨率的宽距辉光贴图 */
  get far(): THREE.Texture {
    return this.eighthA.texture;
  }

  override setSize(width: number, height: number): void {
    const qw = Math.max(1, Math.round(width / 4));
    const qh = Math.max(1, Math.round(height / 4));
    const ew = Math.max(1, Math.round(width / 8));
    const eh = Math.max(1, Math.round(height / 8));
    this.quarterA.setSize(qw, qh);
    this.quarterB.setSize(qw, qh);
    this.eighthA.setSize(ew, eh);
    this.eighthB.setSize(ew, eh);
  }

  override render(renderer: THREE.WebGLRenderer, _writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget): void {
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;

    // 1. 下采样到 1/4 并筛出高光
    this.prefilter.uniforms.tSource.value = readBuffer.texture;
    this.prefilter.uniforms.uTexel.value.set(1 / Math.max(1, readBuffer.width), 1 / Math.max(1, readBuffer.height));
    this.quad.material = this.prefilter;
    renderer.setRenderTarget(this.quarterA);
    this.quad.render(renderer);

    // 2. 1/4 分辨率分离高斯模糊（先横后竖）
    this.quad.material = this.blur;
    this.blur.uniforms.tSource.value = this.quarterA.texture;
    this.blur.uniforms.uStep.value.set(1 / this.quarterA.width, 0);
    renderer.setRenderTarget(this.quarterB);
    this.quad.render(renderer);

    this.blur.uniforms.tSource.value = this.quarterB.texture;
    this.blur.uniforms.uStep.value.set(0, 1 / this.quarterA.height);
    renderer.setRenderTarget(this.quarterA);
    this.quad.render(renderer);

    // 3. 下采样到 1/8 并做一次分离模糊，得到更宽的光晕
    this.down.uniforms.tSource.value = this.quarterA.texture;
    this.down.uniforms.uTexel.value.set(1 / this.quarterA.width, 1 / this.quarterA.height);
    this.quad.material = this.down;
    renderer.setRenderTarget(this.eighthA);
    this.quad.render(renderer);

    this.quad.material = this.blur;
    this.blur.uniforms.tSource.value = this.eighthA.texture;
    this.blur.uniforms.uStep.value.set(1 / this.eighthA.width, 0);
    renderer.setRenderTarget(this.eighthB);
    this.quad.render(renderer);

    this.blur.uniforms.tSource.value = this.eighthB.texture;
    this.blur.uniforms.uStep.value.set(0, 1 / this.eighthA.height);
    renderer.setRenderTarget(this.eighthA);
    this.quad.render(renderer);

    renderer.autoClear = prevAutoClear;
  }

  override dispose(): void {
    this.quarterA.dispose();
    this.quarterB.dispose();
    this.eighthA.dispose();
    this.eighthB.dispose();
    this.prefilter.dispose();
    this.down.dispose();
    this.blur.dispose();
    this.quad.dispose();
  }
}

const OUTPUT_DECL_ANCHOR = 'uniform sampler2D tDiffuse;';
const OUTPUT_SAMPLE_ANCHOR = 'gl_FragColor = texture2D( tDiffuse, vUv );';

function buildOutputFragment(): string {
  const source = OutputShader.fragmentShader;
  if (!source.includes(OUTPUT_DECL_ANCHOR) || !source.includes(OUTPUT_SAMPLE_ANCHOR)) {
    throw new Error('OutputShader 结构发生变化，无法注入辉光叠加代码');
  }
  return source
    .replace(
      OUTPUT_DECL_ANCHOR,
      `${OUTPUT_DECL_ANCHOR}\nuniform sampler2D tGlowNear;\nuniform sampler2D tGlowFar;\nuniform float uGlowNear;\nuniform float uGlowFar;`,
    )
    .replace(
      OUTPUT_SAMPLE_ANCHOR,
      `${OUTPUT_SAMPLE_ANCHOR}\ngl_FragColor.rgb += texture2D( tGlowNear, vUv ).rgb * uGlowNear + texture2D( tGlowFar, vUv ).rgb * uGlowFar;`,
    );
}

/**
 * 叠加 BloomPass 算好的两级辉光，并按渲染器配置执行 tone mapping 与色域转换。
 * 开启 fxaa 时，先写入自带的 8-bit 中间缓冲（带宽是 composer HalfFloat 缓冲的一半），再做一次 FXAA 输出到屏幕。
 */
export class BloomOutputPass extends Pass {
  readonly isOutputPass = true;
  private readonly uniforms: Record<string, THREE.IUniform>;
  private readonly material: THREE.RawShaderMaterial;
  private readonly quad: FullScreenQuad;
  private readonly ldrTarget: THREE.WebGLRenderTarget | null;
  private readonly fxaaMaterial: THREE.ShaderMaterial | null;
  private outputColorSpace: string | null = null;
  private toneMapping: THREE.ToneMapping | null = null;

  constructor(bloom: BloomPass, width: number, height: number, nearWeight = 0.34, farWeight = 0.28, fxaa = false) {
    super();
    this.uniforms = {
      ...THREE.UniformsUtils.clone(OutputShader.uniforms),
      tGlowNear: { value: bloom.near },
      tGlowFar: { value: bloom.far },
      uGlowNear: { value: nearWeight },
      uGlowFar: { value: farWeight },
    };
    this.material = new THREE.RawShaderMaterial({
      name: 'BloomOutputShader',
      uniforms: this.uniforms,
      vertexShader: OutputShader.vertexShader,
      fragmentShader: buildOutputFragment(),
    });
    this.quad = new FullScreenQuad(this.material);
    if (fxaa) {
      const w = Math.max(1, width);
      const h = Math.max(1, height);
      this.ldrTarget = new THREE.WebGLRenderTarget(w, h, { depthBuffer: false, stencilBuffer: false });
      const fxaaUniforms = THREE.UniformsUtils.clone(FXAAShader.uniforms);
      fxaaUniforms.tDiffuse.value = this.ldrTarget.texture;
      fxaaUniforms.resolution.value.set(1 / w, 1 / h);
      this.fxaaMaterial = new THREE.ShaderMaterial({
        name: FXAAShader.name,
        uniforms: fxaaUniforms,
        vertexShader: FXAAShader.vertexShader,
        fragmentShader: FXAAShader.fragmentShader,
        depthTest: false,
        depthWrite: false,
      });
    } else {
      this.ldrTarget = null;
      this.fxaaMaterial = null;
    }
  }

  override setSize(width: number, height: number): void {
    if (!this.ldrTarget || !this.fxaaMaterial) return;
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    this.ldrTarget.setSize(w, h);
    this.fxaaMaterial.uniforms.resolution.value.set(1 / w, 1 / h);
  }

  override render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget): void {
    this.uniforms.tDiffuse.value = readBuffer.texture;
    this.uniforms.toneMappingExposure.value = renderer.toneMappingExposure;

    if (this.outputColorSpace !== renderer.outputColorSpace || this.toneMapping !== renderer.toneMapping) {
      this.outputColorSpace = renderer.outputColorSpace;
      this.toneMapping = renderer.toneMapping;
      const defines: Record<string, string> = {};
      if (THREE.ColorManagement.getTransfer(renderer.outputColorSpace) === THREE.SRGBTransfer) defines.SRGB_TRANSFER = '';
      if (this.toneMapping === THREE.LinearToneMapping) defines.LINEAR_TONE_MAPPING = '';
      else if (this.toneMapping === THREE.ReinhardToneMapping) defines.REINHARD_TONE_MAPPING = '';
      else if (this.toneMapping === THREE.CineonToneMapping) defines.CINEON_TONE_MAPPING = '';
      else if (this.toneMapping === THREE.ACESFilmicToneMapping) defines.ACES_FILMIC_TONE_MAPPING = '';
      else if (this.toneMapping === THREE.AgXToneMapping) defines.AGX_TONE_MAPPING = '';
      else if (this.toneMapping === THREE.NeutralToneMapping) defines.NEUTRAL_TONE_MAPPING = '';
      else if (this.toneMapping === THREE.CustomToneMapping) defines.CUSTOM_TONE_MAPPING = '';
      this.material.defines = defines;
      this.material.needsUpdate = true;
    }

    const destination = this.renderToScreen ? null : writeBuffer;
    if (this.ldrTarget && this.fxaaMaterial) {
      this.quad.material = this.material;
      renderer.setRenderTarget(this.ldrTarget);
      this.quad.render(renderer);

      this.quad.material = this.fxaaMaterial;
      renderer.setRenderTarget(destination);
      if (destination && this.clear) renderer.clear(renderer.autoClearColor, renderer.autoClearDepth, renderer.autoClearStencil);
      this.quad.render(renderer);
    } else {
      this.quad.material = this.material;
      renderer.setRenderTarget(destination);
      if (destination && this.clear) renderer.clear(renderer.autoClearColor, renderer.autoClearDepth, renderer.autoClearStencil);
      this.quad.render(renderer);
    }
  }

  override dispose(): void {
    this.material.dispose();
    this.ldrTarget?.dispose();
    this.fxaaMaterial?.dispose();
    this.quad.dispose();
  }
}
