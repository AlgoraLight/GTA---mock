import * as THREE from 'three';
import { MAT } from '@/world/types';
import type { SignAtlas } from './textures';

/**
 * 材质表。
 *
 * 昼夜与天空颜色通过一组共享的 uniform 进入各个材质（见 NightUniforms），DayNight 每帧只更新这一处。
 * 需要自定义着色时用 onBeforeCompile 往内置材质里注入代码，以保留雾、阴影、色调映射等内置功能。
 */

export interface NightUniforms {
  /** 0 白天 → 1 夜晚 */
  uNight: { value: number };
  /** 玻璃幕墙反射的天空色与地面色 */
  uSkyTint: { value: THREE.Color };
  uGroundTint: { value: THREE.Color };
  /** 游戏时间（秒），警灯闪烁等周期性效果用 */
  uTime: { value: number };
}

export function createNightUniforms(): NightUniforms {
  return {
    uNight: { value: 0 },
    uSkyTint: { value: new THREE.Color(0x9fc8ec) },
    uGroundTint: { value: new THREE.Color(0x5a5f66) },
    uTime: { value: 0 },
  };
}

const FACADE_PARS_VERTEX = /* glsl */ `
attribute vec3 aLocal;
attribute vec3 aSize;
attribute float aFacade;
varying vec3 vFacadeLocal;
varying vec3 vFacadeSize;
varying vec3 vFacadeNormal;
varying float vFacadeStyle;
`;

const FACADE_VERTEX = /* glsl */ `
vFacadeLocal = aLocal;
vFacadeSize = aSize;
vFacadeNormal = normal;
vFacadeStyle = aFacade;
`;

const FACADE_PARS_FRAGMENT = /* glsl */ `
uniform float uNight;
uniform vec3 uSkyTint;
uniform vec3 uGroundTint;
varying vec3 vFacadeLocal;
varying vec3 vFacadeSize;
varying vec3 vFacadeNormal;
varying float vFacadeStyle;
float facadeHash( vec2 p ) {
  return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 );
}
`;

/**
 * 立面着色：按盒子的局部坐标（米）划分窗格，每个窗格用哈希决定夜里是否亮灯。
 * 样式（aFacade）决定窗格尺寸、窗洞占比与亮灯概率，见 FACADE。
 */
const FACADE_WINDOWS = /* glsl */ `
{
  vec3 fn = normalize( vFacadeNormal );
  if ( fn.y > 0.5 ) {
    diffuseColor.rgb *= 0.6 + 0.07 * facadeHash( floor( vFacadeLocal.xz * 2.0 ) );
  } else if ( fn.y > -0.5 ) {
    float style = vFacadeStyle;
    bool alongZ = abs( fn.x ) > 0.5;
    vec2 meters = alongZ ? vec2( vFacadeLocal.z, vFacadeLocal.y ) : vec2( vFacadeLocal.x, vFacadeLocal.y );
    vec2 extent = alongZ ? vec2( vFacadeSize.z, vFacadeSize.y ) : vec2( vFacadeSize.x, vFacadeSize.y );
    vec2 uvw = meters + extent * 0.5;
    vec2 cell = vec2( 3.2, 3.4 );
    vec2 inset = vec2( 0.85, 1.05 );
    float litChance = 0.42;
    bool curtain = style < 1.5;
    bool shop = style > 2.5 && style < 3.5;
    if ( curtain ) { cell = vec2( 2.6, 3.4 ); inset = vec2( 0.35, 0.55 ); litChance = 0.55; }
    else if ( style < 2.5 ) { cell = vec2( 4.2, 3.1 ); inset = vec2( 2.5, 1.7 ); litChance = 0.5; }
    else if ( shop ) { cell = vec2( 3.6, 3.1 ); inset = vec2( 0.7, 0.9 ); litChance = 0.5; }
    else if ( style < 4.5 ) { cell = vec2( 6.0, 4.0 ); inset = vec2( 4.6, 2.6 ); litChance = 0.25; }
    else if ( style < 5.5 ) { cell = vec2( 3.0, 3.0 ); inset = vec2( 1.5, 0.7 ); litChance = 0.6; }
    vec2 grid = uvw / cell;
    vec2 id = floor( grid );
    vec2 f = fract( grid );
    // 底层：办公与幕墙是大堂玻璃，商铺是通高橱窗，夜里几乎都亮着
    if ( id.y < 0.5 && ( curtain || style < 0.5 ) ) inset = vec2( 0.8, 0.7 );
    if ( id.y < 0.5 && shop ) { inset = vec2( 0.45, 0.5 ); litChance = 0.92; }
    float window = step( inset.x * 0.5, f.x ) * step( f.x, 1.0 - inset.x * 0.5 ) * step( inset.y * 0.5, f.y ) * step( f.y, 1.0 - inset.y * 0.5 );
    if ( style > 5.5 ) window = 0.0;
    float h = facadeHash( id + vec2( style * 7.0, 100.0 * fn.x + 50.0 * fn.z + dot( extent, vec2( 3.1, 5.7 ) ) ) );
    float heightT = clamp( ( vFacadeLocal.y + extent.y * 0.5 ) / max( extent.y, 1.0 ), 0.0, 1.0 );
    vec3 reflection = mix( uGroundTint, uSkyTint, smoothstep( 0.0, 1.0, heightT ) * 0.8 + 0.12 * h );
    vec3 glassDay = mix( vec3( 0.09, 0.12, 0.16 ), reflection, curtain ? 0.8 : 0.35 );
    diffuseColor.rgb = mix( diffuseColor.rgb, glassDay, window );
    float on = step( 1.0 - litChance, h ) * uNight;
    vec3 warm = mix( vec3( 1.0, 0.78, 0.5 ), vec3( 0.85, 0.95, 1.0 ), step( 0.72, h ) );
    totalEmissiveRadiance += warm * window * on * 1.5;
  }
}
`;

/** 建筑立面材质：Lambert + 注入的窗格着色 */
export function createFacadeMaterial(shared: NightUniforms): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${FACADE_PARS_VERTEX}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${FACADE_VERTEX}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FACADE_PARS_FRAGMENT}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${FACADE_WINDOWS}`);
  };
  material.customProgramCacheKey = () => 'neonbay-facade';
  return material;
}

/** 给不受光的材质加上「夜里更亮」的系数（配合 bloom 形成霓虹辉光） */
function patchNightBoost<T extends THREE.Material>(material: T, shared: NightUniforms, nightFactor: number, key: string): T {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = shared.uNight;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;')
      .replace('#include <color_fragment>', `#include <color_fragment>\n\tdiffuseColor.rgb *= mix( 1.0, ${nightFactor.toFixed(2)}, uNight );`);
  };
  material.customProgramCacheKey = () => key;
  return material;
}

export interface StaticMaterials {
  matte: THREE.MeshLambertMaterial;
  glow: THREE.MeshBasicMaterial;
  glass: THREE.MeshPhongMaterial;
  pool: THREE.MeshBasicMaterial;
  signs: THREE.MeshBasicMaterial;
  road: THREE.MeshLambertMaterial;
  asphalt: THREE.MeshLambertMaterial;
  crosswalk: THREE.MeshLambertMaterial;
  sidewalk: THREE.MeshLambertMaterial;
  /** 场地贴图：键为 world/types 的 MAT.tex* */
  grounds: Map<number, THREE.MeshLambertMaterial>;
}

export function createStaticMaterials(shared: NightUniforms, textures: {
  road: THREE.Texture;
  asphalt: THREE.Texture;
  crosswalk: THREE.Texture;
  sidewalk: THREE.Texture;
  grass: THREE.Texture;
  sand: THREE.Texture;
  wood: THREE.Texture;
  concrete: THREE.Texture;
  pool: THREE.Texture;
  signs: SignAtlas;
}): StaticMaterials {
  const ground = (map: THREE.Texture): THREE.MeshLambertMaterial => new THREE.MeshLambertMaterial({ map, vertexColors: true });
  const signs = new THREE.MeshBasicMaterial({
    map: textures.signs.texture,
    vertexColors: true,
    transparent: true,
    alphaTest: 0.08,
    side: THREE.FrontSide,
    toneMapped: true,
  });
  return {
    matte: new THREE.MeshLambertMaterial({ vertexColors: true }),
    glow: patchNightBoost(new THREE.MeshBasicMaterial({ vertexColors: true }), shared, 2.8, 'neonbay-glow'),
    glass: new THREE.MeshPhongMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.5,
      shininess: 90,
      specular: new THREE.Color(0x555555),
      depthWrite: false,
    }),
    pool: new THREE.MeshBasicMaterial({ map: textures.pool, vertexColors: true }),
    signs: patchNightBoost(signs, shared, 2.4, 'neonbay-signs'),
    road: ground(textures.road),
    asphalt: ground(textures.asphalt),
    crosswalk: ground(textures.crosswalk),
    sidewalk: ground(textures.sidewalk),
    grounds: new Map<number, THREE.MeshLambertMaterial>([
      [MAT.texAsphalt, ground(textures.asphalt)],
      [MAT.texConcrete, ground(textures.concrete)],
      [MAT.texGrass, ground(textures.grass)],
      [MAT.texSand, ground(textures.sand)],
      [MAT.texWood, ground(textures.wood)],
      [MAT.texPaving, ground(textures.concrete)],
    ]),
  };
}
