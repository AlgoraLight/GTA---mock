import * as THREE from 'three';
import { Rng } from '@/core/Rng';
import { SIGN_HORIZONTAL, SIGN_VERTICAL } from '@/data/signs';

/**
 * 程序化贴图：全部用 Canvas 2D 画出来，仓库不带任何图片资源。
 * 噪声来自固定种子的随机源，所以每次启动生成的贴图完全一样。
 */

function makeCanvas(size: number, height = size): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas is not available');
  return [canvas, ctx];
}

function toTexture(canvas: HTMLCanvasElement, repeat = false, srgb = true): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  texture.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  if (srgb) texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  return texture;
}

/** 细颗粒噪点 */
function speckle(ctx: CanvasRenderingContext2D, rng: Rng, size: number, count: number, alpha: number, light = true): void {
  for (let k = 0; k < count; k++) {
    const v = light ? 255 : 0;
    ctx.fillStyle = `rgba(${v},${v},${v},${alpha * rng.range(0.3, 1)})`;
    const s = rng.range(1, 2.6);
    ctx.fillRect(rng.range(0, size), rng.range(0, size), s, s);
  }
}

/** 大块的明暗斑驳 */
function blotches(ctx: CanvasRenderingContext2D, rng: Rng, size: number, count: number, radius: number, colors: string[]): void {
  for (let k = 0; k < count; k++) {
    const x = rng.range(0, size);
    const y = rng.range(0, size);
    const r = rng.range(radius * 0.4, radius);
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, r);
    const color = rng.pick(colors);
    gradient.addColorStop(0, color);
    gradient.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
}

/** 直路一块贴图：覆盖整幅车行道（14 m 宽）× 14 m 长。u 横跨路面，v 沿路方向平铺。 */
export function makeRoadTexture(): THREE.CanvasTexture {
  const size = 512;
  const m = size / 14;
  const [canvas, ctx] = makeCanvas(size);
  const rng = new Rng(101);
  ctx.fillStyle = '#767a81';
  ctx.fillRect(0, 0, size, size);
  blotches(ctx, rng, size, 26, 120, ['rgba(255,255,255,0.035)', 'rgba(0,0,0,0.06)']);
  speckle(ctx, rng, size, 5200, 0.07, true);
  speckle(ctx, rng, size, 4200, 0.09, false);
  // 路缘内侧的排水槽略深
  const gutter = ctx.createLinearGradient(0, 0, size, 0);
  gutter.addColorStop(0, 'rgba(0,0,0,0.22)');
  gutter.addColorStop(0.04, 'rgba(0,0,0,0)');
  gutter.addColorStop(0.96, 'rgba(0,0,0,0)');
  gutter.addColorStop(1, 'rgba(0,0,0,0.22)');
  ctx.fillStyle = gutter;
  ctx.fillRect(0, 0, size, size);

  const center = size / 2;
  // 双黄中线
  ctx.fillStyle = '#e5b931';
  ctx.fillRect(center - 0.26 * m, 0, 0.13 * m, size);
  ctx.fillRect(center + 0.13 * m, 0, 0.13 * m, size);
  // 车道虚线：周期 7 m（3.5 m 线 + 3.5 m 空档），一块贴图里正好两个周期
  ctx.fillStyle = '#e9e9e2';
  for (const offset of [-1.75, 1.75]) {
    for (let k = 0; k < 2; k++) {
      ctx.fillRect(center + offset * m - 0.07 * m, (k * 7 + 1.2) * m, 0.14 * m, 3.5 * m);
    }
  }
  // 车道边线
  for (const offset of [-6.6, 6.6]) {
    ctx.fillRect(center + offset * m - 0.08 * m, 0, 0.16 * m, size);
  }
  // 线上的磨损
  speckle(ctx, rng, size, 700, 0.05, false);
  const texture = toTexture(canvas, true);
  // 只有沿路方向（v）平铺，横向上严格贴满路面
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.repeat.set(1, 1);
  return texture;
}

/**
 * 斑马线带：覆盖路口进口处 3.5 × 14 m 的带子。u 横跨带子（3.5 m），v 沿被穿越的道路（14 m）。
 * 模板是路口的东侧进口（贴图右端朝外）：条带沿 u 铺满、沿 v 每 1.1 m 一道；
 * 停止线只画在朝路口驶来的那半幅——靠右行驶时自东向西驶来的车在北半幅，即 v 较小的半幅。
 * 其余三个进口靠翻转 uv 旋转得到（不能只镜像一个方向，那样会把停止线换到驶离路口的车道上）。
 */
export function makeCrosswalkTexture(): THREE.CanvasTexture {
  const width = 112;
  const height = 448;
  const [canvas, ctx] = makeCanvas(width, height);
  const rng = new Rng(211);
  ctx.fillStyle = '#767a81';
  ctx.fillRect(0, 0, width, height);
  blotches(ctx, rng, height, 6, 90, ['rgba(255,255,255,0.035)', 'rgba(0,0,0,0.06)']);
  ctx.fillStyle = '#eeeeea';
  for (let z = -6.4; z < 6.4; z += 1.1) {
    ctx.fillRect(3, (z + 7) * 32, width - 6, 0.55 * 32);
  }
  // 画布的 y 轴向下、贴图采样时上下翻转，所以 v 较小的半幅在画布的下半边
  ctx.fillRect(width - 12.8, height - 6.8 * 32, 12.8, 6.6 * 32);
  speckle(ctx, rng, height, 1400, 0.07, true);
  speckle(ctx, rng, height, 1100, 0.08, false);
  const texture = toTexture(canvas);
  return texture;
}

/** 素沥青：路口中央等没有标线的路面，色调与直路贴图一致 */
export function makePlainAsphaltTexture(): THREE.CanvasTexture {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size);
  const rng = new Rng(212);
  ctx.fillStyle = '#767a81';
  ctx.fillRect(0, 0, size, size);
  blotches(ctx, rng, size, 12, 80, ['rgba(255,255,255,0.035)', 'rgba(0,0,0,0.06)']);
  speckle(ctx, rng, size, 2200, 0.07, true);
  speckle(ctx, rng, size, 1800, 0.09, false);
  return toTexture(canvas, true);
}

/** 人行道：3.5 × 3.5 m 一块，中间一道分格缝 */
export function makeSidewalkTexture(): THREE.CanvasTexture {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size);
  const rng = new Rng(303);
  ctx.fillStyle = '#d2ccc0';
  ctx.fillRect(0, 0, size, size);
  blotches(ctx, rng, size, 10, 70, ['rgba(255,255,255,0.06)', 'rgba(0,0,0,0.05)']);
  speckle(ctx, rng, size, 1800, 0.08, true);
  speckle(ctx, rng, size, 1400, 0.07, false);
  ctx.strokeStyle = 'rgba(70,66,60,0.42)';
  ctx.lineWidth = 2;
  for (const t of [0, size / 2]) {
    ctx.beginPath();
    ctx.moveTo(t, 0);
    ctx.lineTo(t, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, t);
    ctx.lineTo(size, t);
    ctx.stroke();
  }
  return toTexture(canvas, true);
}

/** 场地用的素沥青（停车场、码头堆场） */
export function makeAsphaltTexture(): THREE.CanvasTexture {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size);
  const rng = new Rng(404);
  ctx.fillStyle = '#7c8086';
  ctx.fillRect(0, 0, size, size);
  blotches(ctx, rng, size, 14, 80, ['rgba(255,255,255,0.04)', 'rgba(0,0,0,0.07)']);
  speckle(ctx, rng, size, 2400, 0.08, true);
  speckle(ctx, rng, size, 1800, 0.09, false);
  return toTexture(canvas, true);
}

/** 草地：4 × 4 m */
export function makeGrassTexture(): THREE.CanvasTexture {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size);
  const rng = new Rng(505);
  ctx.fillStyle = '#7aa356';
  ctx.fillRect(0, 0, size, size);
  blotches(ctx, rng, size, 22, 70, ['rgba(190,214,110,0.22)', 'rgba(70,110,50,0.22)', 'rgba(150,180,90,0.16)']);
  for (let k = 0; k < 3600; k++) {
    ctx.fillStyle = rng.chance(0.5) ? `rgba(190,220,120,${rng.range(0.05, 0.16)})` : `rgba(50,90,40,${rng.range(0.05, 0.18)})`;
    const x = rng.range(0, size);
    const y = rng.range(0, size);
    ctx.fillRect(x, y, 1.2, rng.range(1.5, 3.5));
  }
  return toTexture(canvas, true);
}

/** 沙滩：4 × 4 m */
export function makeSandTexture(): THREE.CanvasTexture {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size);
  const rng = new Rng(606);
  ctx.fillStyle = '#e8dab2';
  ctx.fillRect(0, 0, size, size);
  blotches(ctx, rng, size, 16, 80, ['rgba(255,248,220,0.22)', 'rgba(196,172,120,0.16)']);
  speckle(ctx, rng, size, 3600, 0.1, true);
  speckle(ctx, rng, size, 1800, 0.05, false);
  return toTexture(canvas, true);
}

/** 木板道：2 × 2 m，板缝沿 z 方向 */
export function makeWoodTexture(): THREE.CanvasTexture {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size);
  const rng = new Rng(707);
  const plank = size / 4;
  for (let k = 0; k < 4; k++) {
    const tone = rng.range(-14, 14);
    ctx.fillStyle = `rgb(${172 + tone},${128 + tone},${86 + tone})`;
    ctx.fillRect(k * plank, 0, plank, size);
    // 木纹
    for (let g = 0; g < 26; g++) {
      ctx.fillStyle = `rgba(70,45,20,${rng.range(0.03, 0.1)})`;
      ctx.fillRect(k * plank + rng.range(2, plank - 6), 0, rng.range(1, 2.4), size);
    }
    ctx.fillStyle = 'rgba(50,32,16,0.55)';
    ctx.fillRect(k * plank, 0, 2, size);
  }
  speckle(ctx, rng, size, 900, 0.05, false);
  return toTexture(canvas, true);
}

/** 混凝土铺装：4 × 4 m，每 2 m 一道分格 */
export function makeConcreteTexture(): THREE.CanvasTexture {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size);
  const rng = new Rng(808);
  ctx.fillStyle = '#cfc8ba';
  ctx.fillRect(0, 0, size, size);
  blotches(ctx, rng, size, 14, 80, ['rgba(255,255,255,0.07)', 'rgba(0,0,0,0.05)', 'rgba(150,130,100,0.06)']);
  speckle(ctx, rng, size, 2200, 0.08, true);
  speckle(ctx, rng, size, 1600, 0.06, false);
  ctx.strokeStyle = 'rgba(70,66,60,0.34)';
  ctx.lineWidth = 1.5;
  for (const t of [0, size / 2]) {
    ctx.beginPath();
    ctx.moveTo(t, 0);
    ctx.lineTo(t, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, t);
    ctx.lineTo(size, t);
    ctx.stroke();
  }
  return toTexture(canvas, true);
}

/** 静水（泳池、湖面、喷泉） */
export function makePoolTexture(): THREE.CanvasTexture {
  const size = 128;
  const [canvas, ctx] = makeCanvas(size);
  const rng = new Rng(909);
  ctx.fillStyle = '#49c2dc';
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = 'rgba(255,255,255,0.3)';
  ctx.lineWidth = 1.4;
  for (let k = 0; k < 22; k++) {
    const x = rng.range(0, size);
    const y = rng.range(0, size);
    ctx.beginPath();
    ctx.arc(x, y, rng.range(6, 16), rng.range(0, 3), rng.range(3.5, 6));
    ctx.stroke();
  }
  return toTexture(canvas, true);
}

/** 地面类贴图 */
export interface GroundTextures {
  road: THREE.CanvasTexture;
  asphalt: THREE.CanvasTexture;
  crosswalk: THREE.CanvasTexture;
  sidewalk: THREE.CanvasTexture;
  grass: THREE.CanvasTexture;
  sand: THREE.CanvasTexture;
  wood: THREE.CanvasTexture;
  concrete: THREE.CanvasTexture;
  pool: THREE.CanvasTexture;
}

/** 一次创建全部贴图 */
export function createTextures(): GroundTextures & {
  glow: THREE.CanvasTexture;
  disc: THREE.CanvasTexture;
  signs: SignAtlas;
} {
  return {
    road: makeRoadTexture(),
    asphalt: makePlainAsphaltTexture(),
    crosswalk: makeCrosswalkTexture(),
    sidewalk: makeSidewalkTexture(),
    grass: makeGrassTexture(),
    sand: makeSandTexture(),
    wood: makeWoodTexture(),
    concrete: makeConcreteTexture(),
    pool: makePoolTexture(),
    glow: makeGlowTexture(),
    disc: makeDiscTexture(),
    signs: makeSignAtlas(),
  };
}

/** 径向渐变的发光精灵图，用于粒子、路灯光斑、车灯光斑 */
export function makeGlowTexture(): THREE.CanvasTexture {
  const size = 128;
  const [canvas, ctx] = makeCanvas(size);
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.25, 'rgba(255,255,255,0.62)');
  gradient.addColorStop(0.6, 'rgba(255,255,255,0.16)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const texture = toTexture(canvas);
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  return texture;
}

/** 柔边圆形（信号灯、扁平光点） */
export function makeDiscTexture(): THREE.CanvasTexture {
  const size = 64;
  const [canvas, ctx] = makeCanvas(size);
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.8, 'rgba(255,255,255,1)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const texture = toTexture(canvas);
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  return texture;
}

export interface SignAtlas {
  texture: THREE.CanvasTexture;
  /** 横排字牌的 UV 矩形 [u0, v0, u1, v1] */
  horizontal: [number, number, number, number][];
  /** 竖排字牌的 UV 矩形 */
  vertical: [number, number, number, number][];
}

/**
 * 招牌图集：2048² 画布。左半边 4 列 × 16 行的横排格子（512×128），右半边 4 列 × 4 行的竖排格子（128×512）。
 * 文字画成白色，颜色由字牌的顶点色相乘；背景透明。
 */
export function makeSignAtlas(): SignAtlas {
  const size = 2048;
  const [canvas, ctx] = makeCanvas(size);
  ctx.clearRect(0, 0, size, size);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = 'rgba(255,255,255,0.85)';
  ctx.shadowBlur = 14;

  const horizontal: [number, number, number, number][] = [];
  SIGN_HORIZONTAL.forEach((text, index) => {
    const col = index % 4;
    const row = Math.floor(index / 4);
    const x0 = col * 512;
    const y0 = row * 128;
    let fontSize = 86;
    ctx.font = `900 ${fontSize}px "Arial Black", "Microsoft YaHei", Impact, sans-serif`;
    const width = ctx.measureText(text).width;
    if (width > 484) fontSize = Math.floor((fontSize * 484) / width);
    ctx.font = `900 ${fontSize}px "Arial Black", "Microsoft YaHei", Impact, sans-serif`;
    ctx.fillText(text, x0 + 256, y0 + 66, 490);
    horizontal.push([x0 / size, 1 - (y0 + 128) / size, (x0 + 512) / size, 1 - y0 / size]);
  });

  const vertical: [number, number, number, number][] = [];
  SIGN_VERTICAL.forEach((text, index) => {
    const col = index % 4;
    const row = Math.floor(index / 4);
    const x0 = 1024 + col * 128;
    const y0 = row * 512;
    const letters = text.split('');
    const cell = 512 / letters.length;
    const fontSize = Math.min(104, cell * 0.92);
    ctx.font = `900 ${fontSize}px "Arial Black", "Microsoft YaHei", Impact, sans-serif`;
    letters.forEach((letter, k) => {
      ctx.fillText(letter, x0 + 64, y0 + cell * (k + 0.5), 120);
    });
    vertical.push([x0 / size, 1 - (y0 + 512) / size, (x0 + 128) / size, 1 - y0 / size]);
  });

  const texture = toTexture(canvas);
  texture.anisotropy = 8;
  return { texture, horizontal, vertical };
}
