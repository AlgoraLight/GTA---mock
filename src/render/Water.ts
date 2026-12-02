import * as THREE from 'three';
import { LAND_RECTS, MAP_BOUNDS } from '@/world/layout';
import { WATER_LEVEL } from '@/world/constants';

/**
 * 海面：一张盖住整个世界的大平面，着色器里做深浅渐变、天空反射、日光高光与岸边的白沫。
 * 「离岸多远」用一张低分辨率的陆地遮罩图采样得到，不需要额外的几何。
 */

const VERTEX = /* glsl */ `
varying vec3 vWorld;
#include <fog_pars_vertex>
void main() {
  vec4 worldPosition = modelMatrix * vec4( position, 1.0 );
  vWorld = worldPosition.xyz;
  vec4 mvPosition = viewMatrix * worldPosition;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const FRAGMENT = /* glsl */ `
uniform float uTime;
uniform vec3 uDeep;
uniform vec3 uShallow;
uniform vec3 uSky;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunPower;
uniform sampler2D uLandMask;
uniform vec4 uMaskRect;
varying vec3 vWorld;
#include <common>
#include <fog_pars_fragment>

// 以 (uv, 半径) 为圆心取八个方向上的最小陆地值：1 表示这个半径内有陆地
float nearLand( vec2 uv, vec2 radius ) {
  float ring = 1.0;
  for ( int k = 0; k < 8; k ++ ) {
    float a = float( k ) * 0.785398;
    vec2 offset = vec2( cos( a ), sin( a ) ) * radius;
    ring = min( ring, texture2D( uLandMask, uv + offset ).r );
  }
  return 1.0 - ring;
}

void main() {
  vec2 p = vWorld.xz;
  vec2 uv = ( p - uMaskRect.xy ) * uMaskRect.zw;
  vec2 pixel = uMaskRect.zw;

  float shallow = nearLand( uv, pixel * 7.0 );
  float shelf = nearLand( uv, pixel * 26.0 );
  float edge = nearLand( uv, pixel * 2.0 );

  vec3 base = mix( uDeep, uShallow, clamp( shelf * 0.8 + shallow * 0.25, 0.0, 1.0 ) );

  // 波纹法线：几组方向不同的正弦波叠加后取梯度
  float t = uTime;
  float dx =
      cos( p.x * 0.31 + t * 1.3 ) * 0.31 * 0.20
    + cos( ( p.x + p.y ) * 0.93 + t * 2.1 ) * 0.93 * 0.05
    + cos( ( p.x - p.y * 0.6 ) * 1.7 - t * 2.7 ) * 1.7 * 0.018;
  float dz =
      cos( p.y * 0.27 - t * 1.1 ) * 0.27 * 0.20
    + cos( ( p.x + p.y ) * 0.93 + t * 2.1 ) * 0.93 * 0.05
    - cos( ( p.x - p.y * 0.6 ) * 1.7 - t * 2.7 ) * 1.02 * 0.018;
  vec3 n = normalize( vec3( - dx, 1.0, - dz ) );
  vec3 viewDir = normalize( cameraPosition - vWorld );

  // 菲涅尔：掠射角看水面时映出天空
  float fresnel = pow( 1.0 - max( dot( viewDir, n ), 0.0 ), 5.0 );
  vec3 col = mix( base, uSky, fresnel * 0.75 );

  // 太阳（或月亮）在水面上的高光带
  vec3 reflected = reflect( - uSunDir, n );
  float glint = pow( max( dot( reflected, viewDir ), 0.0 ), 220.0 );
  float sparkle = pow( max( dot( reflected, viewDir ), 0.0 ), 24.0 ) * 0.12;
  col += uSunColor * ( glint * 2.2 + sparkle ) * uSunPower;

  // 岸边的白沫：一圈贴岸的亮边，加上随时间起伏的泡沫带
  float waves = 0.5 + 0.5 * sin( t * 1.5 + ( p.x + p.y ) * 0.32 );
  float foam = edge * 0.75 + smoothstep( 0.2, 1.0, shallow ) * waves * 0.28 * shallow;
  col = mix( col, vec3( 0.93, 0.96, 0.98 ), clamp( foam, 0.0, 0.9 ) );

  gl_FragColor = vec4( col, 1.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

/** 画一张陆地遮罩图：白是陆地、黑是水面。覆盖整个地图范围。 */
function makeLandMask(): THREE.CanvasTexture {
  const width = 512;
  const height = 384;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#ffffff';
  const spanX = MAP_BOUNDS.maxX - MAP_BOUNDS.minX;
  const spanZ = MAP_BOUNDS.maxZ - MAP_BOUNDS.minZ;
  const rect = (landRect: { x0: number; z0: number; x1: number; z1: number }): void => {
    const x = ((landRect.x0 - MAP_BOUNDS.minX) / spanX) * width;
    const z = ((landRect.z0 - MAP_BOUNDS.minZ) / spanZ) * height;
    const w = ((landRect.x1 - landRect.x0) / spanX) * width;
    const h = ((landRect.z1 - landRect.z0) / spanZ) * height;
    ctx.fillRect(x, z, w, h);
  };
  for (const rectData of LAND_RECTS) rect(rectData);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.NoColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  return texture;
}

export class Water {
  readonly mesh: THREE.Mesh;
  readonly uniforms: {
    uTime: { value: number };
    uDeep: { value: THREE.Color };
    uShallow: { value: THREE.Color };
    uSky: { value: THREE.Color };
    uSunDir: { value: THREE.Vector3 };
    uSunColor: { value: THREE.Color };
    uSunPower: { value: number };
    uLandMask: { value: THREE.Texture };
    uMaskRect: { value: THREE.Vector4 };
  };

  constructor() {
    const geometry = new THREE.PlaneGeometry(12000, 12000, 1, 1).rotateX(-Math.PI / 2);
    const spanX = MAP_BOUNDS.maxX - MAP_BOUNDS.minX;
    const spanZ = MAP_BOUNDS.maxZ - MAP_BOUNDS.minZ;
    this.uniforms = {
      uTime: { value: 0 },
      uDeep: { value: new THREE.Color(0x0f4a66) },
      uShallow: { value: new THREE.Color(0x2aa0a6) },
      uSky: { value: new THREE.Color(0xbfe0f5) },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunColor: { value: new THREE.Color(0xfff4e0) },
      uSunPower: { value: 1 },
      uLandMask: { value: makeLandMask() },
      uMaskRect: { value: new THREE.Vector4(MAP_BOUNDS.minX, MAP_BOUNDS.minZ, 1 / spanX, 1 / spanZ) },
    };
    // 自定义着色器开启雾之后，必须自带雾的 uniform（与内置材质共享同一组对象）
    const material = new THREE.ShaderMaterial({
      uniforms: { ...THREE.UniformsLib.fog, ...this.uniforms },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      fog: true,
    });
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.name = 'water';
    this.mesh.position.y = WATER_LEVEL;
    this.mesh.receiveShadow = false;
  }

  /** 让水面跟着相机水平移动，永远铺满视野；波纹取自世界坐标，看不出在动 */
  follow(camera: THREE.Camera): void {
    this.mesh.position.x = camera.position.x;
    this.mesh.position.z = camera.position.z;
  }
}
