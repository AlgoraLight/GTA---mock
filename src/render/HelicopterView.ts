import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { HelicopterState } from '@/systems/PoliceSystem';
import { GeoBatch, PRIM } from './GeoBatch';
import { makeGlowTexture } from './textures';

/**
 * 警用直升机。机身、旋翼和警灯合成一个网格，只占一个 draw call：旋翼的转动与警灯的闪烁都在顶点着色器里做，
 * 不用为了转旋翼多拆出几个网格。另有一束指向地面的探照灯光柱和落在地上的光斑，各占一个 draw call。
 * 真正照亮地面的聚光灯是 Renderer 里预留的那一盏（数量固定，运行中不增删光源）。
 * 没有直升机时 PoliceSystem.helicopter 为 null，传进来之后整个组都不画。
 */

const BODY = 0x1d2a47;
const TRIM = 0xe9eef5;
const GLASS = 0x0c141d;
const METAL = 0x3a414c;
const BLADE = 0x1c2026;

/** 旋翼转动的视觉角速度（弧度/秒）。真实转速在 60 帧下会频闪，转得慢一些反而像在转 */
const ROTOR_RATE = 17;
/** 主旋翼桨毂、尾旋翼桨毂在模型坐标里的位置（机头朝局部 −z，起落橇贴地） */
const ROTOR_MAIN: [number, number, number] = [0, 2.66, 0];
const ROTOR_TAIL: [number, number, number] = [0.3, 2.1, 4.45];
const DOWN = new THREE.Vector3(0, -1, 0);
/** 探照灯从机腹下面打出去 */
const LAMP_Y = 0.6;
/** 夜里机身自己发出的微光：机腹只被地面反光照到，不发光的话和夜空分不出来 */
const NIGHT_GLOW = 0x3b4c80;
/**
 * 光柱的半角。比 Renderer 里那盏聚光灯的半角（0.2）窄：玩家自己的镜头就在身后四五米，光柱比这还宽的话，
 * 镜头总在光柱里面或者正对着柱底，看到的是一整片雾和几道横穿画面的亮边。窄下来才是从外面看到的一根光柱，
 * 聚光灯照亮的地面比光柱的落点大一圈，看起来是光洒开了
 */
const BEAM_ANGLE = 0.1;
/**
 * 聚光灯的强度。这盏灯的衰减指数是 1.1 而不是 2（见 Renderer 里建聚光灯的地方），直升机在 40 米高，
 * 这个强度在正下方的照度约是 2：地面是一圈明显的亮斑。强度再往上加十倍，照到的地面整个过曝成白色
 */
const SEARCHLIGHT = 125;

const VERTEX_PARS = /* glsl */ `
attribute vec4 aRotor;
attribute vec3 aGlow;
attribute float aBlink;
uniform float uSpin;
uniform float uTime;
varying vec3 vGlow;
`;

// objectNormal 在 begin_vertex 之前就算完了，叶片的朝向要在这里改
const VERTEX_NORMAL = /* glsl */ `
if ( aRotor.x > 0.5 ) objectNormal = vec3( 0.0, 1.0, 0.0 );
`;

const VERTEX_SPIN = /* glsl */ `
{
  float lit = 1.0;
  if ( aBlink > 3.5 ) lit = step( 0.5, fract( uTime * 0.8 ) );
  else if ( aBlink > 2.5 ) lit = step( 0.5, fract( uTime * 2.2 + 0.5 ) );
  else if ( aBlink > 0.5 ) lit = step( 0.5, fract( uTime * 2.2 ) );
  vGlow = aGlow * lit;
  if ( aRotor.x > 0.5 ) {
    // x：1 是绕竖直轴的主旋翼，2 是绕机身横轴的尾旋翼；yzw 是桨毂位置
    vec3 p = transformed - aRotor.yzw;
    float angle = uSpin * ( aRotor.x > 1.5 ? 4.2 : 1.0 );
    mat2 turn = mat2( cos( angle ), -sin( angle ), sin( angle ), cos( angle ) );
    if ( aRotor.x > 1.5 ) p.yz = turn * p.yz;
    else p.xz = turn * p.xz;
    transformed = p + aRotor.yzw;
  }
}
`;

const FRAGMENT_PARS = /* glsl */ `
varying vec3 vGlow;
`;

const FRAGMENT_EMISSIVE = /* glsl */ `
totalEmissiveRadiance += vGlow;
`;

/** 给一批已经合并好的构件写上旋翼与警灯的信息：rotor 为 0 表示跟随机身不动，1、2 是两副旋翼；glow 是自发光的颜色 */
function tag(geometry: THREE.BufferGeometry, rotor: number, hub: readonly [number, number, number], glow: number, blink: number): THREE.BufferGeometry {
  const count = geometry.getAttribute('position').count;
  const rotors = new Float32Array(count * 4);
  const glows = new Float32Array(count * 3);
  const blinks = new Float32Array(count);
  const color = new THREE.Color(glow);
  for (let k = 0; k < count; k++) {
    rotors.set([rotor, hub[0], hub[1], hub[2]], k * 4);
    glows.set([color.r, color.g, color.b], k * 3);
    blinks[k] = blink;
  }
  geometry.setAttribute('aRotor', new THREE.BufferAttribute(rotors, 4));
  geometry.setAttribute('aGlow', new THREE.BufferAttribute(glows, 3));
  geometry.setAttribute('aBlink', new THREE.BufferAttribute(blinks, 1));
  return geometry;
}

/** 拼出整机：返回可以直接合在一起的若干块几何体 */
function buildParts(): THREE.BufferGeometry[] {
  const statics = new GeoBatch();
  // 起落橇与撑杆
  for (const side of [-1, 1]) {
    statics.add(PRIM.box, side, 0, -0.3, 0.12, 0.12, 3.0, METAL);
    statics.add(PRIM.box, side * 0.85, 0.1, -1.0, 0.1, 0.8, 0.1, METAL);
    statics.add(PRIM.box, side * 0.85, 0.1, 0.45, 0.1, 0.8, 0.1, METAL);
  }
  // 座舱、机头、侧窗与风挡
  statics.add(PRIM.box, 0, 0.75, 0.1, 1.9, 1.45, 2.6, BODY);
  statics.add(PRIM.wedge, 0, 0.75, -1.85, 1.7, 0.75, 1.3, BODY, Math.PI);
  statics.add(PRIM.box, 0, 1.25, -0.2, 1.94, 0.55, 1.2, GLASS);
  statics.add(PRIM.box, 0, 1.5, -1.32, 1.5, 0.5, 0.08, GLASS, 0, 0.55);
  // 尾梁、垂尾、平尾
  statics.add(PRIM.box, 0, 1.5, 2.6, 0.42, 0.42, 3.8, BODY);
  statics.add(PRIM.box, 0, 1.6, 4.35, 0.1, 1.2, 0.7, BODY);
  statics.add(PRIM.box, 0, 2.2, 4.35, 0.12, 0.3, 0.5, TRIM);
  statics.add(PRIM.box, 0, 1.6, 3.4, 1.5, 0.07, 0.5, BODY);
  // 旋翼轴
  statics.add(PRIM.box, 0, 2.2, 0, 0.14, 0.42, 0.14, METAL);

  const main = new GeoBatch();
  main.add(PRIM.cylinder, 0, 2.58, 0, 0.5, 0.18, 0.5, METAL);
  main.add(PRIM.box, 0, 2.63, 0, 9.6, 0.05, 0.36, BLADE);
  main.add(PRIM.box, 0, 2.63, 0, 0.36, 0.05, 9.6, BLADE);

  const tail = new GeoBatch();
  tail.add(PRIM.cylinder, 0.22, 2.02, 4.45, 0.16, 0.16, 0.16, METAL, 0, Math.PI / 2);
  tail.add(PRIM.box, 0.3, 2.1 - 0.8, 4.45, 0.05, 1.6, 0.17, BLADE);
  tail.add(PRIM.box, 0.3, 2.1 - 0.085, 4.45, 0.05, 0.17, 1.6, BLADE);

  // 侧面的白色饰条：夜里自己发一点光。机身是深蓝色，夜里从下面看只被地面反光照到，和夜空几乎分不出来
  const trim = new GeoBatch();
  trim.add(PRIM.box, 0, 0.95, 0.2, 1.94, 0.16, 2.0, TRIM);

  const lamp = (x: number, y: number, z: number, glow: number, blink: number): THREE.BufferGeometry[] => {
    const batch = new GeoBatch();
    batch.add(PRIM.box, x, y, z, 0.26, 0.2, 0.26, 0x101010);
    return [tag(batch.build()!, 0, ROTOR_MAIN, glow, blink)];
  };
  return [
    tag(statics.build()!, 0, ROTOR_MAIN, 0, 0),
    tag(trim.build()!, 0, ROTOR_MAIN, 0x3a4358, 0),
    tag(main.build()!, 1, ROTOR_MAIN, 0, 0),
    tag(tail.build()!, 2, ROTOR_TAIL, 0, 0),
    // 机腹的红蓝闪灯交替亮，机头一盏常亮的着陆灯，机身两侧左红右绿的航行灯常亮，垂尾顶上是慢闪的红色防撞灯
    ...lamp(-0.98, 0.72, -0.4, 0x2050ff, 1),
    ...lamp(0.98, 0.72, -0.4, 0xff2a1a, 2),
    ...lamp(-0.98, 0.8, 1.0, 0xff1a1a, 0),
    ...lamp(0.98, 0.8, 1.0, 0x1aff5a, 0),
    ...lamp(0, 2.8, 4.35, 0xff2a1a, 3),
    ...lamp(0, 0.78, -2.42, 0xfff0d0, 0),
  ];
}

/** 一根从原点指向 −y、长 1、底面半径 1 的开口光柱；颜色带透明度，越往底下越淡 */
function buildBeam(): THREE.BufferGeometry {
  const cone = new THREE.ConeGeometry(1, 1, 18, 1, true).translate(0, -0.5, 0);
  const geometry = cone.toNonIndexed();
  cone.dispose();
  const position = geometry.getAttribute('position');
  const colors = new Float32Array(position.count * 4);
  for (let k = 0; k < position.count; k++) {
    // y 在 0（顶端）到 −1（底面）之间
    colors.set([1, 0.97, 0.86, 0.26 * (1 + position.getY(k))], k * 4);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 4));
  return geometry;
}

export class HelicopterView {
  readonly group = new THREE.Group();
  private readonly body: THREE.Mesh;
  private readonly bodyMaterial: THREE.MeshLambertMaterial;
  private readonly beam: THREE.Mesh;
  private readonly pool: THREE.Mesh;
  private readonly uniforms = { uSpin: { value: 0 }, uTime: { value: 0 } };
  private readonly beamMaterial: THREE.MeshBasicMaterial;
  private readonly poolMaterial: THREE.MeshBasicMaterial;
  private readonly quaternion = new THREE.Quaternion();
  private readonly direction = new THREE.Vector3();
  private spin = 0;
  private time = 0;

  /** searchlight 是渲染器里预留的那盏聚光灯：位置、朝向、强度都由这里每帧设置 */
  constructor(private readonly searchlight: THREE.SpotLight) {
    this.group.name = 'helicopter';
    const material = new THREE.MeshLambertMaterial({ vertexColors: true });
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uSpin = this.uniforms.uSpin;
      shader.uniforms.uTime = this.uniforms.uTime;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${VERTEX_PARS}`)
        .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${VERTEX_NORMAL}`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERTEX_SPIN}`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${FRAGMENT_PARS}`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${FRAGMENT_EMISSIVE}`);
    };
    material.customProgramCacheKey = () => 'neonbay-helicopter';
    this.bodyMaterial = material;
    const geometry = mergeGeometries(buildParts(), false)!;
    geometry.computeBoundingSphere();
    this.body = new THREE.Mesh(geometry, material);
    this.body.name = 'helicopter-body';

    this.beamMaterial = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
    this.beam = new THREE.Mesh(buildBeam(), this.beamMaterial);
    this.beam.name = 'helicopter-beam';
    this.beam.renderOrder = 2;

    this.poolMaterial = new THREE.MeshBasicMaterial({ map: makeGlowTexture(), color: 0xfff3dc, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    this.pool = new THREE.Mesh(PRIM.quad, this.poolMaterial);
    this.pool.name = 'helicopter-pool';
    this.pool.renderOrder = 2;

    this.group.add(this.body, this.beam, this.pool);
    // 加载阶段预编译着色器时三样都还在场景里（放到很低的地下，看不见），之后按有没有直升机决定画不画
    this.body.position.y = -1000;
    this.beam.position.y = -1000;
    this.pool.position.y = -1000;
  }

  /**
   * 每帧调用。state 为 null 表示现在没有直升机。
   * @param night 夜间程度 0–1：探照灯白天不开
   */
  update(state: HelicopterState | null, dt: number, night: number): void {
    if (!state) {
      this.group.visible = false;
      this.searchlight.intensity = 0;
      return;
    }
    this.group.visible = true;
    this.bodyMaterial.emissive.setHex(NIGHT_GLOW).multiplyScalar(Math.max(0, Math.min(1, night)));
    this.spin += dt * ROTOR_RATE;
    this.time += dt;
    this.uniforms.uSpin.value = this.spin;
    this.uniforms.uTime.value = this.time;
    // 低头是绕机身横轴转正角（机头朝局部 −z），往右倾是绕纵轴转负角
    this.body.rotation.set(state.pitch, state.yaw, -state.roll, 'YXZ');
    this.body.position.set(state.x, state.y, state.z);

    // 光柱从机腹射向地面上的落点；斜着照的时候地上的光斑被拉成椭圆
    const topY = state.y + LAMP_Y;
    const length = Math.hypot(state.lightX - state.x, state.lightY - topY, state.lightZ - state.z);
    const radius = length * Math.tan(BEAM_ANGLE);
    this.direction.set(state.lightX - state.x, state.lightY - topY, state.lightZ - state.z).normalize();
    this.quaternion.setFromUnitVectors(DOWN, this.direction);
    this.beam.position.set(state.x, topY, state.z);
    this.beam.quaternion.copy(this.quaternion);
    this.beam.scale.set(radius, length, radius);
    this.beam.visible = true;
    this.beamMaterial.opacity = 0.14 + night * 0.34;

    const flat = Math.max(0.35, this.direction.y);
    this.pool.position.set(state.lightX, state.lightY + 0.12, state.lightZ);
    this.pool.rotation.set(0, Math.atan2(-this.direction.z, this.direction.x), 0);
    this.pool.scale.set((radius * 2.6) / flat, 1, radius * 2.6);
    this.pool.visible = true;
    // 光斑是叠加混合，夜里还要再乘 2.2 倍曝光：再亮的话玩家站进光柱里时，脚下这一片整个过曝成白色
    this.poolMaterial.opacity = 0.08 + night * 0.2;

    this.searchlight.position.set(state.x, topY, state.z);
    this.searchlight.target.position.set(state.lightX, state.lightY, state.lightZ);
    this.searchlight.intensity = SEARCHLIGHT * night;
  }
}
