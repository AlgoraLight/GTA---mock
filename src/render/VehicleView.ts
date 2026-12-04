import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { VehicleSpec, VehicleType } from '@/data/gameplay';
import { groundHeight } from '@/world/ground';
import type { World } from '@/World';
import { GeoBatch, PRIM } from './GeoBatch';
import type { NightUniforms } from './materials';

/**
 * 载具的程序化建模与实例化渲染。
 * 每种车型两个 InstancedMesh：不透明的部分（车漆车身、深色构件、车灯）合在一个网格里，半透明的玻璃单独一个；
 * 全部车轮合为一个，夜里车灯在路面上铺一圈加贴的光斑。
 * 模型的正面朝自身局部 −Z，底面在 y = 0。顶点属性 aPaint 标出车漆顶点：它们取「顶点色 × 每个实例的车漆颜色」，
 * 其余顶点只取顶点色。
 * 车灯的亮灭由每个实例的 aLights（车灯、刹车、警灯）与每个顶点的 aLamp（灯的种类）在着色器里决定。
 */

/**
 * 每种车型的实例数上限。要容得下「停放车上限 + 车流 + 警车」最坏情况下全是同一车型，
 * 超出的车不会被绘制。
 */
const CAPACITY: Record<VehicleType, number> = { compact: 96, sedan: 96, sports: 72, taxi: 72, police: 20, van: 72, pickup: 72, bus: 16, swat: 8 };
const MAX_VEHICLES = 160;
const WHITE = 0xffffff;
const TRIM = 0x24262a;
const GRILLE = 0x15171a;

interface Model {
  /** 车漆车身、深色构件与车灯 */
  solid: THREE.BufferGeometry;
  glass: THREE.BufferGeometry;
}

function box(batch: GeoBatch, x: number, y: number, z: number, w: number, h: number, d: number, color: number): void {
  batch.add(PRIM.box, x, y, z, w, h, d, color);
}

/** 给几何体的每个顶点补上一个取值相同的 float 属性 */
function mark(geometry: THREE.BufferGeometry, name: string, value: number): THREE.BufferGeometry {
  geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(geometry.getAttribute('position').count).fill(value), 1));
  return geometry;
}

/** 车灯格子：顶点属性 aLamp 记录种类（1 前灯、2 尾灯、3 红色警灯、4 蓝色警灯、5 常亮灯） */
function lamp(x: number, y: number, z: number, w: number, h: number, d: number, color: number, kind: number): THREE.BufferGeometry {
  const batch = new GeoBatch();
  box(batch, x, y, z, w, h, d, color);
  return mark(batch.build()!, 'aLamp', kind);
}

function buildModel(spec: VehicleSpec): Model {
  const body = new GeoBatch();
  const trim = new GeoBatch();
  const glass = new GeoBatch();
  const lamps: THREE.BufferGeometry[] = [];
  const W = spec.width;
  const L = spec.length;
  const hl = L / 2;

  /** 前后保险杠、进气格栅与前灯尾灯；frontY 是车灯的高度 */
  const ends = (frontY: number): void => {
    box(trim, 0, 0.3, -hl + 0.04, W, 0.22, 0.16, TRIM);
    box(trim, 0, 0.3, hl - 0.04, W, 0.22, 0.16, TRIM);
    box(trim, 0, frontY + 0.04, -hl + 0.01, W - 0.9, 0.16, 0.06, GRILLE);
    lamps.push(lamp(W / 2 - 0.34, frontY, -hl + 0.02, 0.44, 0.14, 0.1, 0xfff6e0, 1));
    lamps.push(lamp(-W / 2 + 0.34, frontY, -hl + 0.02, 0.44, 0.14, 0.1, 0xfff6e0, 1));
    lamps.push(
      lamp(W / 2 - 0.32, frontY, hl - 0.02, 0.42, 0.13, 0.1, 0xff2020, 2),
      lamp(-W / 2 + 0.32, frontY, hl - 0.02, 0.42, 0.13, 0.1, 0xff2020, 2),
    );
  };
  const mirrors = (y: number, z: number): void => {
    box(trim, W / 2 + 0.08, y, z, 0.16, 0.1, 0.2, TRIM);
    box(trim, -W / 2 - 0.08, y, z, 0.16, 0.1, 0.2, TRIM);
  };
  /** 座舱的 A 柱与 C 柱 */
  const pillars = (y: number, h: number, zFront: number, zRear: number): void => {
    for (const sx of [-1, 1]) {
      box(body, sx * (W / 2 - 0.1), y, zFront, 0.08, h, 0.1, WHITE);
      box(body, sx * (W / 2 - 0.1), y, zRear, 0.08, h, 0.1, WHITE);
    }
  };
  const lightBar = (y: number, z: number): void => {
    box(trim, 0, y - 0.03, z, 1.3, 0.04, 0.26, TRIM);
    lamps.push(lamp(0.36, y, z, 0.5, 0.13, 0.24, 0xff2020, 3), lamp(-0.36, y, z, 0.5, 0.13, 0.24, 0x2060ff, 4));
  };

  switch (spec.id) {
    case 'compact':
      box(body, 0, 0.3, 0, W - 0.06, 0.68, L - 0.12, WHITE);
      box(glass, 0, 0.98, 0.22, W - 0.16, 0.5, L - 1.55, 0x18202c);
      pillars(0.98, 0.5, -0.92, 1.3);
      box(body, 0, 1.48, 0.22, W - 0.2, 0.08, L - 1.5, WHITE);
      mirrors(1.0, -0.78);
      ends(0.72);
      break;
    case 'sports':
      box(body, 0, 0.24, 0, W - 0.06, 0.5, L - 0.1, WHITE);
      box(glass, 0, 0.74, 0.2, W - 0.2, 0.38, 1.8, 0x18202c);
      pillars(0.74, 0.38, -0.7, 1.1);
      box(body, 0, 1.12, 0.2, W - 0.26, 0.07, 1.86, WHITE);
      box(trim, 0, 0.96, hl - 0.12, W - 0.3, 0.05, 0.34, TRIM);
      box(trim, W / 2 - 0.4, 0.74, hl - 0.14, 0.06, 0.22, 0.1, TRIM);
      box(trim, -W / 2 + 0.4, 0.74, hl - 0.14, 0.06, 0.22, 0.1, TRIM);
      mirrors(0.82, -0.62);
      ends(0.6);
      break;
    case 'van':
    case 'swat':
      box(body, 0, 0.3, 0.45, W - 0.06, 1.8, L - 0.9, WHITE);
      box(body, 0, 0.3, -hl + 0.45, W - 0.06, 0.8, 0.86, WHITE);
      box(glass, 0, 1.18, -2.13, W - 0.3, 0.82, 0.08, 0x18202c);
      box(glass, W / 2 - 0.02, 1.25, -0.85, 0.06, 0.62, 1.5, 0x18202c);
      box(glass, -W / 2 + 0.02, 1.25, -0.85, 0.06, 0.62, 1.5, 0x18202c);
      mirrors(1.25, -1.95);
      ends(0.8);
      if (spec.id === 'swat') lightBar(2.14, -1.2);
      break;
    case 'pickup':
      box(body, 0, 0.34, 0, W - 0.06, 0.68, L - 0.12, WHITE);
      box(glass, 0, 1.02, -0.45, W - 0.16, 0.8, 1.5, 0x18202c);
      pillars(1.02, 0.8, -1.18, 0.28);
      box(body, 0, 1.82, -0.45, W - 0.2, 0.08, 1.56, WHITE);
      box(trim, 0, 1.0, 1.6, W - 0.3, 0.04, 2.0, 0x1b1d21);
      box(body, W / 2 - 0.09, 1.02, 1.6, 0.1, 0.36, 2.0, WHITE);
      box(body, -W / 2 + 0.09, 1.02, 1.6, 0.1, 0.36, 2.0, WHITE);
      box(body, 0, 1.02, hl - 0.07, W - 0.08, 0.36, 0.1, WHITE);
      mirrors(1.1, -1.1);
      ends(0.78);
      break;
    case 'bus':
      box(body, 0, 0.5, 0, W - 0.06, 2.6, L - 0.2, WHITE);
      box(glass, W / 2 - 0.02, 1.75, 0.5, 0.06, 0.9, L - 2.8, 0x18202c);
      box(glass, -W / 2 + 0.02, 1.75, 0.5, 0.06, 0.9, L - 2.8, 0x18202c);
      box(glass, 0, 1.6, -hl + 0.06, W - 0.3, 1.15, 0.08, 0x18202c);
      box(trim, 0, 0.32, -hl + 0.06, W, 0.3, 0.14, TRIM);
      box(trim, 0, 0.32, hl - 0.06, W, 0.3, 0.14, TRIM);
      lamps.push(
        lamp(W / 2 - 0.4, 0.95, -hl + 0.02, 0.42, 0.16, 0.1, 0xfff6e0, 1),
        lamp(-W / 2 + 0.4, 0.95, -hl + 0.02, 0.42, 0.16, 0.1, 0xfff6e0, 1),
        lamp(W / 2 - 0.4, 0.95, hl - 0.02, 0.4, 0.16, 0.1, 0xff2020, 2),
        lamp(-W / 2 + 0.4, 0.95, hl - 0.02, 0.4, 0.16, 0.1, 0xff2020, 2),
      );
      break;
    default:
      // 轿车、出租车、警车共用一套车身
      box(body, 0, 0.28, 0, W - 0.06, 0.64, L - 0.14, WHITE);
      box(glass, 0, 0.92, 0.2, W - 0.16, 0.48, 2.05, 0x18202c);
      pillars(0.92, 0.48, -0.82, 1.22);
      box(body, 0, 1.4, 0.2, W - 0.2, 0.08, 2.1, WHITE);
      mirrors(1.0, -0.72);
      ends(0.66);
      if (spec.id === 'taxi') lamps.push(lamp(0, 1.48, 0.2, 0.7, 0.2, 0.3, 0xffe27a, 5));
      if (spec.id === 'police') {
        box(trim, W / 2 - 0.01, 0.46, 0.15, 0.04, 0.34, 1.5, 0x111214);
        box(trim, -W / 2 + 0.01, 0.46, 0.15, 0.04, 0.34, 1.5, 0x111214);
        lightBar(1.52, -0.4);
      }
      break;
  }
  const painted = mark(mark(body.build()!, 'aPaint', 1), 'aLamp', 0);
  const fittings = mark(mark(trim.build()!, 'aPaint', 0), 'aLamp', 0);
  const bulbs = mark(mergeGeometries(lamps, false)!, 'aPaint', 0);
  return { solid: mergeGeometries([painted, fittings, bulbs], false)!, glass: glass.build()! };
}

const VEHICLE_VERTEX = /* glsl */ `
#include <common>
attribute vec3 aLights;
attribute float aLamp;
attribute float aPaint;
varying vec3 vBase;
varying vec3 vLights;
varying float vLamp;
varying float vPaint;
`;

const VEHICLE_FRAGMENT = /* glsl */ `
uniform float uNight;
uniform float uTime;
varying vec3 vBase;
varying vec3 vLights;
varying float vLamp;
varying float vPaint;
`;

/** 取色：车漆顶点用「顶点色 × 车漆颜色」（three.js 的 vColor 已经乘好），其余顶点只取顶点色；车灯的底色压得很暗，亮不亮全靠自发光 */
const VEHICLE_COLOR = /* glsl */ `
{
  diffuseColor.rgb = mix( vBase, vColor.rgb, vPaint );
  diffuseColor.rgb *= mix( 1.0, 0.14, step( 0.5, vLamp ) );
}
`;

const VEHICLE_EMISSIVE = /* glsl */ `
{
  float on = 0.0;
  float flash = step( 0.5, fract( uTime * 7.0 ) );
  if ( vLamp < 0.5 ) on = 0.0;
  else if ( vLamp < 1.5 ) on = vLights.x * 2.2;
  else if ( vLamp < 2.5 ) on = 0.3 * uNight + 0.95 * vLights.y;
  else if ( vLamp < 3.5 ) on = vLights.z * flash * 2.6;
  else if ( vLamp < 4.5 ) on = vLights.z * ( 1.0 - flash ) * 2.6;
  else on = 0.35 + uNight * 1.6;
  totalEmissiveRadiance += vBase * on;
}
`;

interface VehicleSet {
  solid: THREE.InstancedMesh;
  glass: THREE.InstancedMesh;
  aLights: THREE.InstancedBufferAttribute;
  count: number;
}

export class VehicleView {
  readonly group = new THREE.Group();
  private readonly sets = new Map<VehicleType, VehicleSet>();
  private readonly wheels: THREE.InstancedMesh;
  private readonly pools: THREE.InstancedMesh;
  private readonly poolMaterial: THREE.MeshBasicMaterial;
  private readonly euler = new THREE.Euler();
  private readonly matrix = new THREE.Matrix4();
  private readonly local = new THREE.Matrix4();
  private readonly position = new THREE.Vector3();
  private readonly quaternion = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();
  private readonly color = new THREE.Color();

  constructor(specs: readonly VehicleSpec[], night: NightUniforms, glowTexture: THREE.Texture) {
    this.group.name = 'vehicles';
    // 构件原本的高光比车漆弱；合并后共用一组高光参数，深色底子上差别看不出来
    const solidMaterial = new THREE.MeshPhongMaterial({ color: 0xffffff, vertexColors: true, shininess: 70, specular: new THREE.Color(0x3a3a3a) });
    const glassMaterial = new THREE.MeshPhongMaterial({ vertexColors: true, transparent: true, opacity: 0.55, shininess: 120, specular: new THREE.Color(0x666666), depthWrite: false });
    solidMaterial.onBeforeCompile = (shader) => {
      shader.uniforms.uNight = night.uNight;
      shader.uniforms.uTime = night.uTime;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', VEHICLE_VERTEX)
        .replace('#include <color_vertex>', '#include <color_vertex>\nvBase = color.rgb;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLights = aLights;\nvLamp = aLamp;\nvPaint = aPaint;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${VEHICLE_FRAGMENT}`)
        .replace('#include <color_fragment>', `#include <color_fragment>\n${VEHICLE_COLOR}`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${VEHICLE_EMISSIVE}`);
    };
    solidMaterial.customProgramCacheKey = () => 'neonbay-vehicle';

    for (const spec of specs) {
      const model = buildModel(spec);
      const capacity = CAPACITY[spec.id];
      const make = (geometry: THREE.BufferGeometry, material: THREE.Material, paint: boolean, shadows: boolean): THREE.InstancedMesh => {
        const mesh = new THREE.InstancedMesh(geometry, material, capacity);
        mesh.name = `vehicles-${spec.id}-${paint ? 'body' : 'glass'}`;
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.castShadow = shadows;
        mesh.receiveShadow = shadows;
        mesh.frustumCulled = false;
        if (paint) mesh.setColorAt(0, this.color.setHex(0xffffff));
        mesh.count = 0;
        this.group.add(mesh);
        return mesh;
      };
      const aLights = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
      model.solid.setAttribute('aLights', aLights);
      this.sets.set(spec.id, {
        solid: make(model.solid, solidMaterial, true, true),
        glass: make(model.glass, glassMaterial, false, false),
        aLights,
        count: 0,
      });
    }

    // 车轮：轮胎加轮毂合成一个单位几何，轴向沿 X
    const wheelBase = PRIM.cylinder.clone().rotateZ(Math.PI / 2).translate(0.5, 0, 0);
    const wheelBatch = new GeoBatch();
    wheelBatch.add(wheelBase, 0, 0, 0, 1, 1, 1, 0x15161a);
    wheelBatch.add(wheelBase, 0, 0, 0, 0.56, 1.04, 0.56, 0xb9c0c6);
    wheelBase.dispose();
    this.wheels = new THREE.InstancedMesh(wheelBatch.build()!, new THREE.MeshLambertMaterial({ vertexColors: true }), MAX_VEHICLES * 4);
    this.wheels.name = 'vehicle-wheels';
    this.wheels.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.wheels.castShadow = true;
    this.wheels.frustumCulled = false;
    this.wheels.count = 0;
    this.group.add(this.wheels);

    this.poolMaterial = new THREE.MeshBasicMaterial({ map: glowTexture, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, color: 0xfff0c8, opacity: 0 });
    this.pools = new THREE.InstancedMesh(PRIM.quad, this.poolMaterial, MAX_VEHICLES);
    this.pools.name = 'headlight-pools';
    this.pools.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.pools.frustumCulled = false;
    this.pools.renderOrder = 2;
    this.pools.count = 0;
    this.group.add(this.pools);
  }

  /** 把世界里所有载具写成实例。night 是夜间程度（0–1），决定车灯是否点亮 */
  sync(world: World, night: number): void {
    for (const set of this.sets.values()) set.count = 0;
    let wheelIndex = 0;
    let poolIndex = 0;
    const lightsOn = night > 0.35;
    for (const vehicle of world.vehicles) {
      const set = this.sets.get(vehicle.spec.id);
      if (!set || set.count >= CAPACITY[vehicle.spec.id]) continue;
      const slot = set.count++;
      this.matrix.makeRotationFromEuler(this.euler.set(vehicle.pitch, vehicle.yaw, vehicle.roll, 'YXZ'));
      this.matrix.setPosition(vehicle.pos.x, vehicle.pos.y, vehicle.pos.z);
      this.color.setHex(vehicle.color);
      // 受损后车漆逐渐发暗
      const damage = 1 - vehicle.health / vehicle.spec.health;
      if (damage > 0) this.color.multiplyScalar(Math.max(0.45, 1 - damage * 0.55));
      const occupied = vehicle.driver !== null;
      set.solid.setMatrixAt(slot, this.matrix);
      set.solid.setColorAt(slot, this.color);
      set.glass.setMatrixAt(slot, this.matrix);
      set.aLights.setXYZ(slot, lightsOn && occupied ? 1 : 0, vehicle.braking || (vehicle.handbrake && Math.abs(vehicle.speed) > 0.5) ? 1 : 0, vehicle.siren ? 1 : 0);

      const spec = vehicle.spec;
      const sinY = Math.sin(vehicle.yaw);
      const cosY = Math.cos(vehicle.yaw);
      const wheelX = spec.width / 2 - 0.04;
      const halfBase = spec.wheelbase / 2;
      const wheelWidth = spec.wheelRadius * 0.72;
      for (const [lx, lz, steered] of [
        [wheelX, -halfBase, true],
        [-wheelX, -halfBase, true],
        [wheelX, halfBase, false],
        [-wheelX, halfBase, false],
      ] as const) {
        this.quaternion.setFromEuler(this.euler.set(vehicle.wheelSpin, steered ? vehicle.steer : 0, 0, 'YXZ'));
        this.local.compose(this.position.set(lx, spec.wheelRadius, lz), this.quaternion, this.scale.set(wheelWidth, spec.wheelRadius * 2, spec.wheelRadius * 2));
        this.local.premultiply(this.matrix);
        this.wheels.setMatrixAt(wheelIndex++, this.local);
      }

      if (lightsOn && occupied && !vehicle.inWater && poolIndex < MAX_VEHICLES) {
        const reach = spec.length / 2 + 6.5;
        const px = vehicle.pos.x - sinY * reach;
        const pz = vehicle.pos.z - cosY * reach;
        const ground = groundHeight(world.city, px, pz);
        if (!Number.isNaN(ground)) {
          this.local.makeRotationY(vehicle.yaw);
          this.local.scale(this.scale.set(5.2, 1, 11.5));
          this.local.setPosition(px, ground + 0.09, pz);
          this.pools.setMatrixAt(poolIndex++, this.local);
        }
      }
    }
    for (const set of this.sets.values()) {
      set.solid.count = set.glass.count = set.count;
      // 街上没有这个车型时不画，实例缓冲也不用传
      if (set.count === 0) continue;
      set.solid.instanceMatrix.needsUpdate = true;
      set.glass.instanceMatrix.needsUpdate = true;
      if (set.solid.instanceColor) set.solid.instanceColor.needsUpdate = true;
      set.aLights.needsUpdate = true;
    }
    this.wheels.count = wheelIndex;
    this.wheels.instanceMatrix.needsUpdate = true;
    this.pools.count = poolIndex;
    this.pools.instanceMatrix.needsUpdate = true;
    this.poolMaterial.opacity = 0.2 * night;
  }
}
