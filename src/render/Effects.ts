import * as THREE from 'three';
import type { FxEvent, World } from '@/World';
import { PRIM } from './GeoBatch';
import { groundHeight } from '@/world/ground';

/**
 * 特效层：粒子（火花、火、烟、枪口火光）、弹道、拾取物与地点标记。
 * 只消费世界产出的特效事件与载具状态，不参与仿真。
 */

const STRIDE = 14;

const PARTICLE_VERTEX = /* glsl */ `
attribute float aAlpha;
varying vec3 vColor;
varying float vAlpha;
varying vec2 vUv;
void main() {
  vec4 center = instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 );
  float size = length( instanceMatrix[0].xyz );
  vColor = instanceColor;
  vAlpha = aAlpha;
  vUv = uv;
  vec4 mvPosition = modelViewMatrix * center;
  mvPosition.xy += position.xy * size;
  gl_Position = projectionMatrix * mvPosition;
}
`;

const PARTICLE_FRAGMENT = /* glsl */ `
uniform sampler2D uMap;
varying vec3 vColor;
varying float vAlpha;
varying vec2 vUv;
void main() {
  vec4 tex = texture2D( uMap, vUv );
  gl_FragColor = vec4( vColor * tex.rgb, tex.a * vAlpha );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** 始终面向相机的方形粒子池；实例矩阵只用到位置与缩放 */
class ParticlePool {
  readonly mesh: THREE.InstancedMesh;
  private readonly data: Float32Array;
  private readonly alpha: THREE.InstancedBufferAttribute;
  private count = 0;
  private readonly position = new THREE.Vector3();
  private readonly quaternion = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();
  private readonly matrix = new THREE.Matrix4();
  private readonly color = new THREE.Color();

  constructor(capacity: number, blending: THREE.Blending, map: THREE.Texture, depthWrite: boolean) {
    const geometry = new THREE.PlaneGeometry(1, 1);
    this.alpha = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
    this.alpha.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aAlpha', this.alpha);
    const material = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: map } },
      vertexShader: PARTICLE_VERTEX,
      fragmentShader: PARTICLE_FRAGMENT,
      transparent: true,
      depthWrite,
      blending,
    });
    this.mesh = new THREE.InstancedMesh(geometry, material, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.setColorAt(0, this.color.setHex(0xffffff));
    this.mesh.count = 0;
    this.data = new Float32Array(capacity * STRIDE);
  }

  spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size0: number, size1: number, r: number, g: number, b: number, gravity: number): void {
    if (this.count * STRIDE >= this.data.length) return;
    const o = this.count * STRIDE;
    const d = this.data;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = z;
    d[o + 3] = vx;
    d[o + 4] = vy;
    d[o + 5] = vz;
    d[o + 6] = life;
    d[o + 7] = life;
    d[o + 8] = size0;
    d[o + 9] = size1;
    d[o + 10] = r;
    d[o + 11] = g;
    d[o + 12] = b;
    d[o + 13] = gravity;
    this.count++;
  }

  update(dt: number): void {
    const d = this.data;
    const mesh = this.mesh;
    let i = 0;
    while (i < this.count) {
      const o = i * STRIDE;
      d[o + 6] -= dt;
      if (d[o + 6] <= 0) {
        // 用最后一个粒子覆盖掉失效的粒子
        const last = (this.count - 1) * STRIDE;
        if (o !== last) d.copyWithin(o, last, last + STRIDE);
        this.count--;
        continue;
      }
      d[o + 4] -= d[o + 13] * dt;
      const drag = Math.exp(-1.6 * dt);
      d[o + 3] *= drag;
      d[o + 4] *= Math.exp(-0.6 * dt);
      d[o + 5] *= drag;
      d[o] += d[o + 3] * dt;
      d[o + 1] += d[o + 4] * dt;
      d[o + 2] += d[o + 5] * dt;
      const t = 1 - d[o + 6] / d[o + 7];
      const size = d[o + 8] + (d[o + 9] - d[o + 8]) * t;
      this.matrix.compose(this.position.set(d[o], d[o + 1], d[o + 2]), this.quaternion, this.scale.set(size, size, size));
      mesh.setMatrixAt(i, this.matrix);
      mesh.setColorAt(i, this.color.setRGB(d[o + 10], d[o + 11], d[o + 12]));
      this.alpha.setX(i, 1 - t * t);
      i++;
    }
    mesh.count = this.count;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.alpha.needsUpdate = true;
  }
}

export interface Marker {
  x: number;
  y: number;
  z: number;
  radius: number;
  color: number | string;
}

const PICKUP_COLORS: Record<string, number> = { cash: 0x5fd068, health: 0xff5a5a, armor: 0x58a6ff, weapon: 0xf3d26b, package: 0x7dffb0 };
const MAX_PICKUPS = 96;
const MAX_MARKERS = 12;
const MAX_TRACERS = 48;

export class Effects {
  readonly group = new THREE.Group();
  private readonly spark: ParticlePool;
  private readonly smoke: ParticlePool;
  private readonly tracers: THREE.InstancedMesh;
  private readonly tracerLife: number[] = [];
  private readonly tracerSegments: number[] = [];
  private readonly pickups: THREE.InstancedMesh;
  private readonly pickupGlows: THREE.InstancedMesh;
  private readonly discs: THREE.InstancedMesh;
  private readonly beams: THREE.InstancedMesh;
  private readonly beamMaterial: THREE.MeshBasicMaterial;
  private markers: readonly Marker[] = [];
  private time = 0;
  private frame = 0;
  private readonly position = new THREE.Vector3();
  private readonly quaternion = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();
  private readonly matrix = new THREE.Matrix4();
  private readonly color = new THREE.Color();
  private readonly direction = new THREE.Vector3();
  private readonly forward = new THREE.Vector3(0, 0, 1);
  private readonly tint = new THREE.Color();

  constructor(glow: THREE.Texture) {
    this.group.name = 'effects';
    this.spark = new ParticlePool(700, THREE.AdditiveBlending, glow, false);
    this.smoke = new ParticlePool(280, THREE.NormalBlending, glow, false);
    this.group.add(this.spark.mesh, this.smoke.mesh);

    this.tracers = new THREE.InstancedMesh(PRIM.box, new THREE.MeshBasicMaterial({ color: 0xffe9a8, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false }), MAX_TRACERS);
    this.tracers.name = 'tracers';
    this.tracers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.tracers.frustumCulled = false;
    this.tracers.count = 0;
    this.group.add(this.tracers);

    this.pickups = new THREE.InstancedMesh(PRIM.box, new THREE.MeshBasicMaterial({ color: 0xffffff }), MAX_PICKUPS);
    this.pickups.name = 'pickups';
    this.pickups.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.pickups.frustumCulled = false;
    this.pickups.setColorAt(0, this.color.setHex(0xffffff));
    this.pickups.count = 0;
    this.pickupGlows = new THREE.InstancedMesh(
      PRIM.quad,
      new THREE.MeshBasicMaterial({ map: glow, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, color: 0xffffff }),
      MAX_PICKUPS,
    );
    this.pickupGlows.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.pickupGlows.frustumCulled = false;
    this.pickupGlows.renderOrder = 2;
    this.pickupGlows.count = 0;
    this.group.add(this.pickups, this.pickupGlows);

    this.discs = new THREE.InstancedMesh(PRIM.disc, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }), MAX_MARKERS);
    this.discs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.discs.frustumCulled = false;
    this.discs.setColorAt(0, this.color.setHex(0xffffff));
    this.discs.renderOrder = 2;
    this.beamMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.2, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    this.beams = new THREE.InstancedMesh(PRIM.box, this.beamMaterial, MAX_MARKERS);
    this.beams.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.beams.frustumCulled = false;
    this.beams.setColorAt(0, this.color.setHex(0xffffff));
    this.group.add(this.discs, this.beams);
  }

  private burst(pool: ParticlePool, count: number, x: number, y: number, z: number, speed: number, up: number, life: number, size0: number, size1: number, hex: number, gravity: number): void {
    this.tint.setHex(hex);
    for (let k = 0; k < count; k++) {
      const a = Math.random() * Math.PI * 2;
      const b = (Math.random() - 0.3) * Math.PI;
      const s = speed * (0.4 + Math.random() * 0.6);
      pool.spawn(
        x + (Math.random() - 0.5) * 0.2,
        y + (Math.random() - 0.5) * 0.2,
        z + (Math.random() - 0.5) * 0.2,
        Math.cos(a) * Math.cos(b) * s,
        Math.sin(b) * s + up,
        Math.sin(a) * Math.cos(b) * s,
        life * (0.6 + Math.random() * 0.8),
        size0,
        size1,
        this.tint.r,
        this.tint.g,
        this.tint.b,
        gravity,
      );
    }
  }

  private addTracer(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
    if (this.tracerSegments.length / 6 >= MAX_TRACERS) return;
    this.tracerSegments.push(x0, y0, z0, x1, y1, z1);
    this.tracerLife.push(0.07);
  }

  /** 消费本帧的特效事件 */
  process(fx: readonly FxEvent[]): void {
    for (const e of fx) {
      switch (e.kind) {
        case 'shot':
          this.spark.spawn(e.x, e.y, e.z, 0, 0, 0, 0.06, 0.55, 0.1, 1, 0.85, 0.5, 0);
          this.burst(this.spark, 2, e.x, e.y, e.z, 3, 0.5, 0.12, 0.1, 0.02, 0xffd27a, 4);
          this.burst(this.smoke, 1, e.x, e.y, e.z, 0.5, 0.7, 0.5, 0.12, 0.55, 0xd0d0d0, -0.4);
          break;
        case 'tracer':
          this.addTracer(e.x, e.y, e.z, e.x2, e.y2, e.z2);
          break;
        case 'impact':
          this.burst(this.spark, 6, e.x, e.y, e.z, 5, 1.5, 0.3, 0.1, 0.02, 0xffc060, 11);
          this.burst(this.smoke, 1, e.x, e.y, e.z, 0.8, 0.6, 0.45, 0.12, 0.5, 0xb8b0a4, -0.4);
          break;
        case 'hit':
          this.burst(this.smoke, 3, e.x, e.y, e.z, 1.4, 0.6, 0.4, 0.14, 0.5, 0xd8c8c0, -0.3);
          break;
        case 'crash':
          this.burst(this.spark, 3 + Math.round(e.power * 9), e.x, e.y, e.z, 5 + e.power * 5, 1.5, 0.35, 0.1, 0.02, 0xffd080, 11);
          this.burst(this.smoke, 1 + Math.round(e.power * 2), e.x, e.y, e.z, 1.2, 1, 0.8, 0.3, 1.3, 0xc8c4bc, -0.5);
          break;
        case 'explosion':
          this.burst(this.spark, 30, e.x, e.y, e.z, 9, 4, 0.75, 1.4, 3.4, 0xff9a2a, -2);
          this.burst(this.spark, 12, e.x, e.y, e.z, 12, 5, 0.5, 0.8, 1.8, 0xffe27a, 3);
          this.burst(this.smoke, 16, e.x, e.y + 0.5, e.z, 3.5, 4.5, 2.4, 1.5, 6.5, 0x2a2826, -1.6);
          break;
        case 'punch':
          this.burst(this.smoke, 2, e.x, e.y, e.z, 1.5, 0.5, 0.25, 0.1, 0.35, 0xe8e4dc, 0);
          break;
        default:
          break;
      }
    }
  }

  setMarkers(markers: readonly Marker[]): void {
    this.markers = markers;
  }

  /** 逐帧推进：粒子与弹道、载具的烟与火、拾取物与标记的动画 */
  update(dt: number, world: World): void {
    this.time += dt;
    this.frame++;
    const t = this.time;
    // 燃烧与冒烟的载具
    for (const vehicle of world.vehicles) {
      const burning = vehicle.burning > 0 || (vehicle.wrecked && world.time - vehicle.explodedAt < 9);
      if (burning) {
        const spec = vehicle.spec;
        const ox = (Math.random() - 0.5) * spec.width * 0.7;
        const oz = (Math.random() - 0.5) * spec.length * 0.6;
        const sinY = Math.sin(vehicle.yaw);
        const cosY = Math.cos(vehicle.yaw);
        const x = vehicle.pos.x + cosY * ox + sinY * oz;
        const z = vehicle.pos.z - sinY * ox + cosY * oz;
        const y = vehicle.pos.y + spec.height * 0.7;
        this.burst(this.spark, 2, x, y, z, 0.8, 2.6, 0.5, 0.8, 1.5, Math.random() < 0.5 ? 0xff8a1e : 0xffc23a, -1.5);
        this.burst(this.smoke, 1, x, y + 0.6, z, 1, 3, 1.6, 0.9, 3.4, 0x2e2c2a, -1.2);
      } else if (!vehicle.wrecked && vehicle.health < vehicle.spec.health * 0.35 && (this.frame + vehicle.id) % 3 === 0) {
        const sinY = Math.sin(vehicle.yaw);
        const cosY = Math.cos(vehicle.yaw);
        const hx = vehicle.pos.x - sinY * vehicle.spec.length * 0.32;
        const hz = vehicle.pos.z - cosY * vehicle.spec.length * 0.32;
        this.burst(this.smoke, 1, hx, vehicle.pos.y + 0.9, hz, 0.6, 1.6, 1.3, 0.3, 1.7, 0xbcb8b0, -0.8);
      }
    }
    this.spark.update(dt);
    this.smoke.update(dt);

    // 弹道
    let tracerIndex = 0;
    for (let k = this.tracerLife.length - 1; k >= 0; k--) {
      this.tracerLife[k] -= dt;
      if (this.tracerLife[k] <= 0) {
        this.tracerLife.splice(k, 1);
        this.tracerSegments.splice(k * 6, 6);
      }
    }
    for (let k = 0; k < this.tracerLife.length && tracerIndex < MAX_TRACERS; k++) {
      const o = k * 6;
      const s = this.tracerSegments;
      const dx = s[o + 3] - s[o];
      const dy = s[o + 4] - s[o + 1];
      const dz = s[o + 5] - s[o + 2];
      const length = Math.hypot(dx, dy, dz);
      if (length < 0.1) continue;
      this.direction.set(dx / length, dy / length, dz / length);
      this.quaternion.setFromUnitVectors(this.forward, this.direction);
      this.matrix.compose(this.position.set(s[o] + dx * 0.5, s[o + 1] + dy * 0.5, s[o + 2] + dz * 0.5), this.quaternion, this.scale.set(0.05, 0.05, length));
      this.tracers.setMatrixAt(tracerIndex++, this.matrix);
    }
    this.tracers.count = tracerIndex;
    this.tracers.instanceMatrix.needsUpdate = true;

    // 拾取物：悬空旋转的方块加地面上的光斑
    let pickupIndex = 0;
    for (const pickup of world.pickups) {
      if (!pickup.active || pickupIndex >= MAX_PICKUPS) continue;
      const big = pickup.kind === 'package' ? 1.35 : 1;
      this.color.setHex(PICKUP_COLORS[pickup.kind] ?? 0xffffff);
      this.quaternion.setFromEuler(new THREE.Euler(0, t * 1.6 + pickup.id, 0));
      this.matrix.compose(this.position.set(pickup.x, pickup.y + 0.55 * big + Math.sin(t * 2.2 + pickup.id) * 0.1, pickup.z), this.quaternion, this.scale.set(0.42 * big, 0.42 * big, 0.42 * big));
      this.pickups.setMatrixAt(pickupIndex, this.matrix);
      this.pickups.setColorAt(pickupIndex, this.color);
      this.matrix.makeScale(1.7 * big, 1, 1.7 * big);
      this.matrix.setPosition(pickup.x, pickup.y + 0.08, pickup.z);
      this.pickupGlows.setMatrixAt(pickupIndex, this.matrix);
      this.pickupGlows.setColorAt(pickupIndex, this.color);
      pickupIndex++;
    }
    this.pickups.count = pickupIndex;
    this.pickupGlows.count = pickupIndex;
    this.pickups.instanceMatrix.needsUpdate = true;
    this.pickupGlows.instanceMatrix.needsUpdate = true;
    if (this.pickups.instanceColor) this.pickups.instanceColor.needsUpdate = true;
    if (this.pickupGlows.instanceColor) this.pickupGlows.instanceColor.needsUpdate = true;

    // 地点标记：地面上的圆环加一道竖直的光柱
    const markers = this.markers;
    let markerIndex = 0;
    for (const marker of markers) {
      if (markerIndex >= MAX_MARKERS) break;
      const ground = Number.isNaN(marker.y) ? groundHeight(world.city, marker.x, marker.z) : marker.y;
      const pulse = 1 + Math.sin(t * 3.2 + markerIndex) * 0.05;
      this.color.set(marker.color);
      this.matrix.makeScale(marker.radius * 2 * pulse, 1, marker.radius * 2 * pulse);
      this.matrix.setPosition(marker.x, ground + 0.12, marker.z);
      this.discs.setMatrixAt(markerIndex, this.matrix);
      this.discs.setColorAt(markerIndex, this.color);
      this.matrix.makeScale(0.28, 7, 0.28);
      this.matrix.setPosition(marker.x, ground + 0.1, marker.z);
      this.beams.setMatrixAt(markerIndex, this.matrix);
      this.beams.setColorAt(markerIndex, this.color);
      markerIndex++;
    }
    this.discs.count = markerIndex;
    this.beams.count = markerIndex;
    this.discs.instanceMatrix.needsUpdate = true;
    this.beams.instanceMatrix.needsUpdate = true;
    if (this.discs.instanceColor) this.discs.instanceColor.needsUpdate = true;
    if (this.beams.instanceColor) this.beams.instanceColor.needsUpdate = true;
    this.beamMaterial.opacity = 0.1 + Math.sin(t * 3.2) * 0.025;
  }
}
