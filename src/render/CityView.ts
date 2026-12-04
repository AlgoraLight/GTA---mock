import * as THREE from 'three';
import { Rng } from '@/core/Rng';
import { signalColor } from '@/world/RoadNetwork';
import type { CityData } from '@/world/types';
import { GeoBatch, PRIM } from './GeoBatch';
import { buildGround } from './GroundView';
import { createFacadeMaterial, createStaticMaterials, type NightUniforms, type StaticMaterials } from './materials';
import { PropView } from './PropView';
import { buildBuildings, buildShapes, buildSigns, buildSignals, type SignalView } from './ShapeView';
import { createTextures } from './textures';

/** 远处的山脊与岛屿剪影：[x, z, 宽, 高, 深, 颜色]。城市四面环海，它们只作为天际线的背景 */
const HILLS: readonly (readonly [number, number, number, number, number, number])[] = [
  [-1750, -500, 1500, 330, 950, 0x5f8468],
  [-2150, 450, 1750, 470, 1150, 0x52765e],
  [-1750, 1350, 1300, 290, 800, 0x668b6e],
  [-2450, -1550, 1900, 420, 1050, 0x587d64],
  [-1500, -1650, 1100, 230, 700, 0x6d9174],
  [2700, -1100, 1000, 150, 650, 0x56757c],
  [2900, 900, 1300, 190, 800, 0x4f6d75],
  [500, 2900, 1700, 210, 750, 0x537580],
];

const CLOUD_COUNT = 64;
const CLOUD_AREA = 6800;
const CLOUD_WIND = 5;
const FERRIS_SEGMENTS = 16;
const FERRIS_GONDOLAS = 12;
const GONDOLA_COLORS = [0xef476f, 0xffd166, 0x06d6a0, 0x118ab2, 0xf78c6b, 0x9b5de5];
const WHEEL_WHITE = 0xf4f4f0;
const WHEEL_STEEL = 0xdfe4ea;

function buildHills(): THREE.Mesh {
  const batch = new GeoBatch();
  for (const [x, z, sx, sy, sz, color] of HILLS) batch.add(PRIM.sphere, x, -40, z, sx, sy + 40, sz, color);
  const mesh = new THREE.Mesh(batch.build()!, new THREE.MeshLambertMaterial({ vertexColors: true }));
  mesh.name = 'hills';
  return mesh;
}

function buildClouds(): THREE.InstancedMesh {
  const blob = new GeoBatch();
  blob.add(PRIM.sphere, 0, 0, 0, 1, 0.62, 0.8, 0xffffff);
  blob.add(PRIM.sphere, 0.55, -0.05, 0.12, 0.7, 0.5, 0.6, 0xf4f7fb);
  blob.add(PRIM.sphere, -0.5, -0.08, -0.1, 0.62, 0.44, 0.55, 0xe9eef5);
  blob.add(PRIM.sphere, 0.1, 0.16, -0.25, 0.5, 0.4, 0.5, 0xffffff);
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.88, depthWrite: false });
  const clouds = new THREE.InstancedMesh(blob.build()!, material, CLOUD_COUNT);
  clouds.name = 'clouds';
  const rng = new Rng(4242);
  const dummy = new THREE.Object3D();
  for (let k = 0; k < CLOUD_COUNT; k++) {
    const size = rng.range(55, 150);
    dummy.position.set(rng.range(-CLOUD_AREA / 2, CLOUD_AREA / 2), rng.range(430, 660), rng.range(-CLOUD_AREA / 2, CLOUD_AREA / 2));
    dummy.rotation.set(0, rng.range(0, Math.PI * 2), 0);
    dummy.scale.set(size, size * 0.8, size);
    dummy.updateMatrix();
    clouds.setMatrixAt(k, dummy.matrix);
  }
  clouds.instanceMatrix.needsUpdate = true;
  clouds.frustumCulled = false;
  return clouds;
}

export type CityTextures = ReturnType<typeof createTextures>;

/** 整座城市的 Three.js 表现：静态网格、实例化道具、摩天轮、灯塔光束、云 */
export class CityView {
  readonly group = new THREE.Group();
  readonly materials: StaticMaterials;
  readonly props: PropView;
  private readonly signalView: SignalView | null = null;
  private wheel: THREE.Group | null = null;
  private gondolas: THREE.InstancedMesh | null = null;
  private gondolaRadius = 0;
  private readonly gondola = new THREE.Object3D();
  private readonly tint = new THREE.Color();
  private beams: THREE.Group | null = null;
  private beamMaterial: THREE.MeshBasicMaterial | null = null;
  private readonly clouds: THREE.InstancedMesh;
  private elapsed = 0;

  constructor(city: CityData, textures: CityTextures, night: NightUniforms) {
    this.group.name = 'city';
    this.materials = createStaticMaterials(night, textures);

    this.group.add(buildGround(city, this.materials));
    const buildings = buildBuildings(city, createFacadeMaterial(night));
    if (buildings) this.group.add(buildings);
    for (const mesh of buildShapes(city, this.materials)) this.group.add(mesh);
    this.group.add(buildSigns(city.signs, textures.signs, this.materials));
    this.signalView = buildSignals(city.signals, textures.disc);
    if (this.signalView) this.group.add(this.signalView.mesh);
    this.props = new PropView(city.props, city, this.materials, textures.glow);
    this.group.add(this.props.group);
    this.group.add(buildHills());
    this.clouds = buildClouds();
    this.group.add(this.clouds);

    if (city.ferris) {
      const ferris = city.ferris;
      this.buildFerris(ferris.x, ferris.y, ferris.z, ferris.radius);
    }
    if (city.lighthouse) this.buildBeams(city.lighthouse.x, city.lighthouse.y, city.lighthouse.z);
  }

  /** 摩天轮：轮体在 XY 平面内绕 Z 轴转动，吊舱各自反向旋转以保持竖直 */
  private buildFerris(x: number, y: number, z: number, radius: number): void {
    const wheel = new THREE.Group();
    wheel.name = 'ferris-wheel';
    wheel.position.set(x, y, z);
    const radiusPx = radius / 12;
    const frame = new GeoBatch();
    const bulbs = new GeoBatch();
    const halfWidth = 1.7 * radiusPx;
    for (const side of [-1, 1]) {
      for (let k = 0; k < FERRIS_SEGMENTS; k++) {
        const a0 = (k / FERRIS_SEGMENTS) * Math.PI * 2;
        const a1 = ((k + 1) / FERRIS_SEGMENTS) * Math.PI * 2;
        // 轮缘
        frame.addDirected(PRIM.box, Math.cos(a0) * radius, Math.sin(a0) * radius, side * halfWidth, Math.cos(a1) * radius, Math.sin(a1) * radius, side * halfWidth, 0.22 * radiusPx, WHEEL_WHITE);
        // 辐条
        frame.addDirected(PRIM.box, 0, 0, side * halfWidth, Math.cos(a0) * radius, Math.sin(a0) * radius, side * halfWidth, 0.12 * radiusPx, WHEEL_STEEL);
        // 轮缘上的灯泡
        bulbs.add(PRIM.box, Math.cos(a0) * (radius + 0.5 * radiusPx), Math.sin(a0) * (radius + 0.5 * radiusPx), side * (halfWidth + 0.35 * radiusPx), 0.42 * radiusPx, 0.42 * radiusPx, 0.42 * radiusPx, 0xfff1cc);
        // 两侧轮缘之间的横撑
        if (k % 2 === 0) {
          frame.addDirected(PRIM.box, Math.cos(a0) * radius, Math.sin(a0) * radius, -halfWidth, Math.cos(a0) * radius, Math.sin(a0) * radius, halfWidth, 0.14 * radiusPx, WHEEL_STEEL);
        }
      }
    }
    // 轮毂
    frame.addDirected(PRIM.box, 0, 0, -halfWidth - 1.2 * radiusPx, 0, 0, halfWidth + 1.2 * radiusPx, 1.3 * radiusPx, WHEEL_STEEL);
    const frameMesh = new THREE.Mesh(frame.build()!, this.materials.matte);
    frameMesh.castShadow = true;
    wheel.add(frameMesh);
    const bulbMesh = new THREE.Mesh(bulbs.build()!, this.materials.glow);
    wheel.add(bulbMesh);

    // 吊舱合成一个实例网格（每个实例一种颜色）：各自是一个网格的话，主画面与阴影贴图里要多出二十多次绘制
    const gondolaGeometry = new GeoBatch();
    gondolaGeometry.add(PRIM.box, 0, -2.1 * radiusPx, 0, 1.5 * radiusPx, 1.5 * radiusPx, 1.6 * radiusPx, 0xffffff);
    // 吊杆的顶点色会跟着车舱一起被实例颜色染色，取接近白色的浅色，染完仍然像金属
    gondolaGeometry.add(PRIM.box, 0, -0.3 * radiusPx, 0, 0.14 * radiusPx, 1.2 * radiusPx, 0.14 * radiusPx, 0xf4f4f0);
    const gondolas = new THREE.InstancedMesh(gondolaGeometry.build()!, new THREE.MeshLambertMaterial({ vertexColors: true }), FERRIS_GONDOLAS);
    gondolas.name = 'ferris-gondolas';
    gondolas.castShadow = true;
    gondolas.receiveShadow = true;
    gondolas.frustumCulled = false;
    gondolas.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let k = 0; k < FERRIS_GONDOLAS; k++) gondolas.setColorAt(k, this.tint.setHex(GONDOLA_COLORS[k % GONDOLA_COLORS.length]));
    wheel.add(gondolas);
    this.gondolas = gondolas;
    this.gondolaRadius = radius;
    this.wheel = wheel;
    this.group.add(wheel);
  }

  /** 灯塔的光束：两支相对的半透明光锥绕竖轴旋转，只在夜里可见 */
  private buildBeams(x: number, y: number, z: number): void {
    const material = new THREE.MeshBasicMaterial({
      color: 0xfff0b8,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    const beams = new THREE.Group();
    beams.name = 'lighthouse-beams';
    beams.position.set(x, y, z);
    // 光锥的细端在原点、粗端在 130 m 外；圆柱的轴向是 Y，先平移再转到 X 轴上
    const cone = new THREE.CylinderGeometry(0.5, 16, 130, 18, 1, true).translate(0, 65, 0).rotateZ(-Math.PI / 2);
    for (const flip of [0, Math.PI]) {
      const mesh = new THREE.Mesh(cone, material);
      mesh.rotation.y = flip;
      beams.add(mesh);
    }
    this.beamMaterial = material;
    this.beams = beams;
    this.group.add(beams);
  }

  /**
   * @param camera 用来决定哪些道具实例要画
   * @param dt     距上一帧的秒数
   * @param clock  全城共用的信号灯时钟（秒）
   */
  update(camera: THREE.Camera, dt: number, clock: number, nightAmount: number): void {
    this.elapsed += dt;
    this.props.update(camera);
    if (this.wheel && this.gondolas) {
      this.wheel.rotation.z += dt * 0.16;
      // 吊舱挂在轮缘上跟着转，自身反向旋转以保持竖直
      const turn = this.wheel.rotation.z;
      const pose = this.gondola;
      for (let k = 0; k < FERRIS_GONDOLAS; k++) {
        const angle = (k / FERRIS_GONDOLAS) * Math.PI * 2 + turn;
        pose.position.set(Math.cos(angle) * this.gondolaRadius, Math.sin(angle) * this.gondolaRadius, 0);
        pose.rotation.set(0, 0, -turn);
        pose.updateMatrix();
        this.gondolas.setMatrixAt(k, pose.matrix);
      }
      this.gondolas.instanceMatrix.needsUpdate = true;
    }
    if (this.beams) {
      this.beams.rotation.y = this.elapsed * 0.9;
      this.beamMaterial!.opacity = nightAmount * 0.16;
      this.beams.visible = nightAmount > 0.03;
    }
    if (this.signalView) {
      const toState = (color: 'green' | 'yellow' | 'red'): number => (color === 'green' ? 2 : color === 'yellow' ? 1 : 0);
      this.signalView.material.uniforms.uNs.value = toState(signalColor('ns', clock));
      this.signalView.material.uniforms.uEw.value = toState(signalColor('ew', clock));
    }
    this.props.setNight(nightAmount);
    // 云随风漂移，漂出一圈后回到起点
    this.clouds.position.x = ((this.elapsed * CLOUD_WIND) % CLOUD_AREA) - CLOUD_AREA / 2;
  }
}
