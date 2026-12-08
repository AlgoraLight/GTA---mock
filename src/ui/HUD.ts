import { HALF_CORRIDOR, ROAD, gridX } from '@/world/constants';
import { LAND_RECTS, MAP_BOUNDS } from '@/world/layout';
import type { Settings } from '@/save';
import type { CityData } from '@/world/types';
import { getLanguage, hasCJK, tr, useLanguage, type Language } from './strings';

/**
 * 界面：HUD、雷达、全图、标题画面与暂停菜单。
 * 文字和菜单用 DOM + CSS；雷达与全图用 Canvas 2D，底图在城市生成时一次性画到离屏画布上，每帧只做旋转裁剪和标记绘制。
 * 游戏传进来的文字一律是中文，写进界面前过一遍 tr()：语言是中文时它原样返回，是英文时换成英文（词典见 strings.ts）。
 */

export interface Blip {
  x: number;
  z: number;
  color: string;
  /** 相对默认大小的倍率 */
  size?: number;
  /** 画成方块而不是圆点 */
  square?: boolean;
}

/** 路线上的一个点（世界坐标） */
export type RoutePoint = readonly [number, number];

type SettingKey = keyof Settings;
type SliderKey = Exclude<SettingKey, 'invertY' | 'language'>;
/** 设置项的取值：滑杆是数字，开关是布尔值，语言是 'zh' 或 'en' */
export type SettingValue = number | boolean | Language;

/** 设置界面上的滑杆：取值范围与数值旁边显示的文字 */
const SLIDERS: Record<SliderKey, { min: number; max: number; text: (value: number) => string }> = {
  sensitivity: { min: 0.3, max: 2.5, text: (value) => value.toFixed(2) },
  volumeMaster: { min: 0, max: 1, text: percent },
  volumeSfx: { min: 0, max: 1, text: percent },
  volumeMusic: { min: 0, max: 1, text: percent },
};

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/** GPS 路线与路径点的颜色 */
const ROUTE_COLOR = '#ffd23f';

const CSS = `
#ui-root { font-family: 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', 'Noto Sans SC', system-ui, sans-serif; color: #fff; }
#ui-root * { box-sizing: border-box; }
.nb-display { font-family: Impact, 'Arial Black', 'Microsoft YaHei', sans-serif; letter-spacing: 0.03em; }
#hud { position: absolute; inset: 0; }
#radar-wrap { position: absolute; left: 22px; bottom: 22px; width: 300px; }
#radar { display: block; width: 300px; height: 190px; border-radius: 24px; box-shadow: 0 0 0 3px rgba(0,0,0,0.55); }
#bars { display: flex; gap: 6px; margin: 8px 10px 0; }
#bars .bar { flex: 1; height: 9px; border-radius: 5px; background: rgba(0,0,0,0.6); overflow: hidden; }
#bars .bar i { display: block; height: 100%; width: 100%; border-radius: 5px; transition: width 0.2s; }
#bar-health i { background: #67c46a; }
#bar-armor i { background: #58a6ff; }
#topright { position: absolute; right: 26px; top: 20px; text-align: right; text-shadow: 0 2px 0 #000, 0 0 6px rgba(0,0,0,0.8); }
#money { font-size: 34px; line-height: 1.05; color: #7fe08a; }
#stars { font-size: 26px; line-height: 1.1; color: #3a3a3a; letter-spacing: 0.06em; }
#stars.lit { color: #ffd23f; }
#stars.blink { animation: nb-blink 0.6s steps(2) infinite; }
#timer { font-size: 30px; color: #ffd23f; display: none; }
#weapon { margin-top: 4px; font-size: 20px; color: #e9e9e2; }
#weapon .ammo { font-family: Consolas, 'Courier New', monospace; font-size: 22px; }
#weapon .reload { color: #ffd23f; font-size: 16px; }
#bottomright { position: absolute; right: 26px; bottom: 22px; text-align: right; text-shadow: 0 2px 0 #000, 0 0 6px rgba(0,0,0,0.8); }
#area { font-size: 34px; font-style: italic; color: #ffd79a; opacity: 0; transition: opacity 0.8s; }
#mission-title { font-size: 30px; font-style: italic; color: #ffd23f; opacity: 0; transition: opacity 0.6s; }
#clock { font-size: 22px; margin-top: 4px; }
#speed { font-size: 22px; color: #cfd8e3; display: none; }
#objective { position: absolute; left: 50%; bottom: 56px; transform: translateX(-50%); max-width: 60%; text-align: center; font-size: 20px; color: #ffe37a; text-shadow: 0 2px 0 #000, 0 0 6px rgba(0,0,0,0.85); }
#subtitle { position: absolute; left: 50%; bottom: 110px; transform: translateX(-50%); max-width: 70%; text-align: center; font-size: 21px; line-height: 1.45; color: #f2f2f2; text-shadow: 0 2px 0 #000, 0 0 6px #000; }
#subtitle b { color: #8fd3ff; font-weight: 600; }
#prompt { position: absolute; left: 50%; bottom: 150px; transform: translateX(-50%); font-size: 19px; color: #fff; background: rgba(0,0,0,0.55); padding: 6px 14px; border-radius: 6px; }
#prompt:empty, #objective:empty, #subtitle:empty { display: none; }
#notes { position: absolute; left: 22px; bottom: 250px; width: 340px; }
.note { margin-top: 6px; padding: 7px 12px; font-size: 16px; background: rgba(0,0,0,0.62); border-left: 4px solid #ffd23f; border-radius: 4px; animation: nb-slide 0.25s ease-out; }
.note.money { border-left-color: #67c46a; }
.note.wanted { border-left-color: #ff4a4a; }
#crosshair { position: absolute; left: 50%; top: 50%; width: 18px; height: 18px; margin: -9px 0 0 -9px; display: none; }
#crosshair::before, #crosshair::after { content: ''; position: absolute; background: #fff; box-shadow: 0 0 3px #000; }
#crosshair::before { left: 8px; top: 0; width: 2px; height: 18px; }
#crosshair::after { left: 0; top: 8px; width: 18px; height: 2px; }
#big { position: absolute; left: 0; right: 0; top: 36%; text-align: center; opacity: 0; transition: opacity 0.5s; text-shadow: 0 4px 0 #000, 0 0 18px rgba(0,0,0,0.9); }
#big-main { font-size: 92px; line-height: 1.05; }
#big-sub { font-size: 26px; color: #e9e9e2; }
#damage { position: absolute; inset: 0; pointer-events: none; background: radial-gradient(ellipse at center, rgba(255,0,0,0) 45%, rgba(200,0,0,0.55) 100%); opacity: 0; }
#letterbox i { position: absolute; left: 0; right: 0; height: 0; background: #000; transition: height 0.5s; }
#letterbox i.top { top: 0; }
#letterbox i.bottom { bottom: 0; }
#letterbox.on i { height: 11%; }
.screen { position: absolute; inset: 0; display: none; pointer-events: auto; }
.screen.on { display: block; }
#title { background: linear-gradient(180deg, rgba(6,8,18,0.25) 0%, rgba(6,8,18,0.05) 40%, rgba(6,8,18,0.78) 100%); }
#title .logo { position: absolute; left: 60px; top: 9%; font-size: 128px; line-height: 0.95; color: #fff; background: linear-gradient(180deg, #ffe29a 0%, #ff8a5c 48%, #ff4fa3 100%); -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent; filter: drop-shadow(0 6px 0 rgba(0,0,0,0.75)); }
#title .tag { position: absolute; left: 64px; top: calc(9% + 250px); font-size: 30px; color: #dfe8f5; text-shadow: 0 2px 0 #000; }
#ui-root.en #title .tag { max-width: 400px; line-height: 1.25; }
#title .menu { position: absolute; left: 64px; bottom: 12%; display: flex; flex-direction: column; gap: 10px; }
#title.quiet .logo, #title.quiet .tag, #title.quiet .menu { visibility: hidden; }
.panel { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); min-width: 360px; padding: 26px 34px; background: rgba(8,10,20,0.9); border-radius: 12px; box-shadow: 0 10px 40px rgba(0,0,0,0.6); }
.panel h2 { margin: 0 0 14px; font-size: 30px; color: #ffd23f; }
.menu { display: flex; flex-direction: column; gap: 8px; }
.nb-btn { font: inherit; font-size: 22px; text-align: left; color: #e9edf5; background: rgba(255,255,255,0.06); border: 0; border-left: 5px solid transparent; padding: 10px 18px; cursor: pointer; transition: background 0.15s, border-color 0.15s; }
.nb-btn:hover, .nb-btn:focus { background: rgba(255,210,63,0.16); border-left-color: #ffd23f; outline: none; }
.controls { font-size: 17px; line-height: 1.7; color: #cfd8e3; columns: 2; column-gap: 34px; }
.controls b { color: #fff; font-weight: 600; }
#settings .panel { min-width: 520px; }
#settings .row { display: flex; align-items: center; gap: 16px; margin-top: 12px; font-size: 19px; color: #e9edf5; }
#settings .row label, #settings .row .label { flex: 0 0 128px; }
#settings .row output { flex: 0 0 58px; text-align: right; font-family: Consolas, 'Courier New', monospace; color: #ffd23f; }
#settings input[type=range] { flex: 1; min-width: 0; accent-color: #ffd23f; cursor: pointer; }
#settings .nb-btn.toggle { flex: 0 0 96px; padding: 6px 12px; text-align: center; font-size: 18px; border: 1px solid rgba(255,255,255,0.18); }
#settings .nb-btn.toggle.on { color: #ffd23f; background: rgba(255,210,63,0.18); border-left-color: #ffd23f; }
#settings .choice { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; }
#settings .choice .nb-btn.toggle + .nb-btn.toggle { border-left: 0; }
#map { background: rgba(6,8,18,0.94); }
#map canvas { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); }
#map .hint { position: absolute; left: 24px; top: 20px; font-size: 18px; color: #cfd8e3; }
#map .nb-btn { position: absolute; right: 24px; top: 14px; padding: 6px 14px; font-size: 18px; border: 1px solid rgba(255,255,255,0.18); }
#fade { position: absolute; inset: 0; background: #000; opacity: 0; pointer-events: none; transition: opacity 0.6s; }
@keyframes nb-blink { 50% { opacity: 0.15; } }
@keyframes nb-slide { from { transform: translateX(-20px); opacity: 0; } }
`;

const CONTROLS = `
<div class="controls">
<div><b>W A S D</b> 移动 / 驾驶</div><div><b>鼠标</b> 视角</div>
<div><b>Shift</b> 冲刺</div><div><b>空格</b> 跳跃 / 手刹</div>
<div><b>左键</b> 出拳 / 射击</div><div><b>右键</b> 瞄准（车内为向后看）</div>
<div><b>滚轮 / 1–5</b> 切换武器</div><div><b>R</b> 换弹</div>
<div><b>F</b> 上车 / 抢车 / 下车</div><div><b>H</b> 喇叭</div>
<div><b>E</b> 互动（商店、安全屋）</div><div><b>M / Tab</b> 地图</div>
<div><b>T</b> 切换电台（车内）</div><div><b>/</b> 操作说明</div>
<div><b>Esc</b> 暂停</div><div><b>F5</b> 快速存档</div>
</div>`;

const SLIDER_ROWS = (Object.keys(SLIDERS) as SliderKey[])
  .map((key) => {
    const label = { sensitivity: '鼠标灵敏度', volumeMaster: '主音量', volumeSfx: '音效', volumeMusic: '音乐' }[key];
    const { min, max } = SLIDERS[key];
    return `<div class="row"><label for="set-${key}">${label}</label><input type="range" id="set-${key}" min="${min}" max="${max}" step="0.05"><output id="out-${key}"></output></div>`;
  })
  .join('\n    ');

const HUD_HTML = `
<div id="hud" style="display:none">
  <div id="radar-wrap"><canvas id="radar" width="300" height="190"></canvas>
    <div id="bars"><div class="bar" id="bar-health"><i></i></div><div class="bar" id="bar-armor"><i style="width:0"></i></div></div>
  </div>
  <div id="topright">
    <div id="money" class="nb-display">$00250</div>
    <div id="stars" class="nb-display">★★★★★</div>
    <div id="timer" class="nb-display"></div>
    <div id="weapon"><span id="weapon-name"></span> <span class="ammo" id="ammo"></span></div>
  </div>
  <div id="bottomright">
    <div id="mission-title" class="nb-display"></div>
    <div id="area" class="nb-display"></div>
    <div id="clock" class="nb-display"></div>
    <div id="speed" class="nb-display"></div>
  </div>
  <div id="notes"></div>
  <div id="prompt"></div>
  <div id="subtitle"></div>
  <div id="objective"></div>
  <div id="crosshair"></div>
  <div id="big"><div id="big-main" class="nb-display"></div><div id="big-sub"></div></div>
  <div id="damage"></div>
  <div id="letterbox"><i class="top"></i><i class="bottom"></i></div>
</div>
<div id="title" class="screen">
  <div class="logo nb-display">NEON<br>BAY</div>
  <div class="tag">霓虹湾 · 开放世界犯罪动作游戏</div>
  <div class="menu">
    <button class="nb-btn" id="btn-new">开始新游戏</button>
    <button class="nb-btn" id="btn-continue">继续游戏</button>
    <button class="nb-btn" id="btn-help">操作说明</button>
    <button class="nb-btn" id="btn-settings">设置</button>
  </div>
</div>
<div id="pause" class="screen">
  <div class="panel">
    <h2 class="nb-display">已暂停</h2>
    <div class="menu">
      <button class="nb-btn" id="btn-resume">继续</button>
      <button class="nb-btn" id="btn-map">地图</button>
      <button class="nb-btn" id="btn-pause-help">操作说明</button>
      <button class="nb-btn" id="btn-pause-settings">设置</button>
      <button class="nb-btn" id="btn-quit">回到标题</button>
    </div>
  </div>
</div>
<div id="help" class="screen">
  <div class="panel"><h2 class="nb-display">操作说明</h2>${CONTROLS}
    <div class="menu" style="margin-top:18px"><button class="nb-btn" id="btn-help-back">返回</button></div>
  </div>
</div>
<div id="settings" class="screen">
  <div class="panel"><h2 class="nb-display">设置</h2>
    ${SLIDER_ROWS}
    <div class="row"><span class="label">Y 轴反转</span><button class="nb-btn toggle" id="btn-set-invert">关</button></div>
    <div class="row"><span class="label">语言</span><span class="choice"><button class="nb-btn toggle" id="btn-set-zh">简体中文</button><button class="nb-btn toggle" id="btn-set-en">English</button></span></div>
    <div class="menu" style="margin-top:22px"><button class="nb-btn" id="btn-settings-back">返回</button></div>
  </div>
</div>
<div id="map" class="screen"><div class="hint">按 M 或 Esc 关闭地图 · 点击地图设置路径点</div><button class="nb-btn" id="btn-clear-waypoint" style="display:none">清除路径点</button><canvas id="mapcanvas"></canvas></div>
<div id="fade"></div>`;

/** 「回到标题」按钮平时的文字；点过一次后换成确认警告 */
const QUIT_LABEL = '回到标题';
const QUIT_WARNING = '再点一次：未存档的进度会丢失';

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`ui element #${id} is missing`);
  return node as T;
}

/** 圆角矩形路径 */
function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export class HUD {
  private readonly mapCanvas: HTMLCanvasElement;
  private readonly mapScale = 1.4;
  private readonly radar!: HTMLCanvasElement;
  private readonly mapView!: HTMLCanvasElement;
  private readonly money!: HTMLElement;
  private readonly stars!: HTMLElement;
  private readonly timer!: HTMLElement;
  private readonly weaponName!: HTMLElement;
  private readonly ammo!: HTMLElement;
  private readonly healthBar!: HTMLElement;
  private readonly armorBar!: HTMLElement;
  private readonly objective!: HTMLElement;
  private readonly prompt!: HTMLElement;
  private readonly subtitle!: HTMLElement;
  private readonly notes!: HTMLElement;
  private readonly area!: HTMLElement;
  private readonly missionTitle!: HTMLElement;
  private readonly clock!: HTMLElement;
  private readonly speed!: HTMLElement;
  private readonly crosshair!: HTMLElement;
  private readonly big!: HTMLElement;
  private readonly bigMain!: HTMLElement;
  private readonly bigSub!: HTMLElement;
  private readonly damage!: HTMLElement;
  private readonly letterboxNode!: HTMLElement;
  private readonly fadeNode!: HTMLElement;
  private readonly hud!: HTMLElement;
  private readonly title!: HTMLElement;
  private readonly pause!: HTMLElement;
  private readonly help!: HTMLElement;
  private readonly settings!: HTMLElement;
  private readonly map!: HTMLElement;
  private areaTimer = 0;
  private titleTimer = 0;
  private bigTimer = 0;
  private damageOpacity = 0;
  private lastStars = -1;
  private blinking = false;
  private clockText = '';
  private lastHealth = 100;
  private readonly noteTimers: { node: HTMLElement; left: number; text: string }[] = [];
  /** 「回到标题」点过一次、等玩家再点一次确认 */
  private quitArmed = false;
  private invertY = false;
  /**
   * 各处文字的中文原文。游戏只在自己的状态变化时才重写某几处（区域名、任务标题、大字、通知），
   * 切换语言时要靠它们把屏幕上已有的文字换掉
   */
  private objectiveSource = '';
  private promptSource = '';
  private subtitleSource: { speaker: string; text: string } = { speaker: '', text: '' };
  private readonly weaponSource: { label: string; clip: number; reserve: number; reload: number } = { label: '', clip: 0, reserve: 0, reload: -1 };
  private areaSource = '';
  private missionTitleSource = '';
  private readonly bigSource: { main: string; sub: string } = { main: '', sub: '' };
  /** 静态面板（标题、暂停、帮助、设置、全图）里的文字节点与它的中文原文 */
  private readonly staticText: { node: Text; zh: string }[] = [];
  /** 地图上设的路径点（世界坐标）；没有路径点时为 null */
  private waypoint: { x: number; z: number } | null = null;
  /** 全图最近一次绘制时的缩放：点击换算成世界坐标要用 */
  private mapViewScale = 1;

  constructor(
    private readonly root: HTMLElement,
    private readonly city: CityData,
  ) {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    this.root.innerHTML = HUD_HTML;
    this.radar = el<HTMLCanvasElement>('radar');
    this.mapView = el<HTMLCanvasElement>('mapcanvas');
    this.money = el('money');
    this.stars = el('stars');
    this.timer = el('timer');
    this.weaponName = el('weapon-name');
    this.ammo = el('ammo');
    this.objective = el('objective');
    this.prompt = el('prompt');
    this.subtitle = el('subtitle');
    this.notes = el('notes');
    this.area = el('area');
    this.missionTitle = el('mission-title');
    this.clock = el('clock');
    this.speed = el('speed');
    this.crosshair = el('crosshair');
    this.big = el('big');
    this.bigMain = el('big-main');
    this.bigSub = el('big-sub');
    this.damage = el('damage');
    this.letterboxNode = el('letterbox');
    this.fadeNode = el('fade');
    this.hud = el('hud');
    this.title = el('title');
    this.pause = el('pause');
    this.help = el('help');
    this.settings = el('settings');
    this.map = el('map');
    this.healthBar = el('bar-health').querySelector('i') as HTMLElement;
    this.armorBar = el('bar-armor').querySelector('i') as HTMLElement;
    this.mapCanvas = this.buildMap();
    this.collectStaticText();
  }

  /**
   * 把静态面板里的文字节点连着中文原文记下来，切换语言时整体换掉。
   * 文字由代码随时改写的按钮（「回到标题」的确认警告、Y 轴反转开关的当前状态）不在此列，它们各自按状态重写；
   * 语言选项上的「简体中文」也不在此列：选项写的是语言自己的名字，换成英文界面之后也不翻。
   */
  private collectStaticText(): void {
    const managed = new Set(['btn-quit', 'btn-set-invert', 'btn-set-zh']);
    for (const screen of [this.title, this.pause, this.help, this.settings, this.map]) {
      const walker = document.createTreeWalker(screen, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const zh = node.textContent ?? '';
        if (!hasCJK(zh) || managed.has(node.parentElement?.id ?? '')) continue;
        this.staticText.push({ node: node as Text, zh });
      }
    }
  }

  /** 画一张全城的底图：水域、陆地、街区、公园、沙滩、道路、大桥与栈桥 */
  private buildMap(): HTMLCanvasElement {
    const s = this.mapScale;
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil((MAP_BOUNDS.maxX - MAP_BOUNDS.minX) * s);
    canvas.height = Math.ceil((MAP_BOUNDS.maxZ - MAP_BOUNDS.minZ) * s);
    const ctx = canvas.getContext('2d')!;
    const px = (x: number): number => (x - MAP_BOUNDS.minX) * s;
    const pz = (z: number): number => (z - MAP_BOUNDS.minZ) * s;
    ctx.fillStyle = '#3f6f8f';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (const rect of LAND_RECTS) {
      ctx.fillStyle = '#cfc9bd';
      ctx.fillRect(px(rect.x0), pz(rect.z0), (rect.x1 - rect.x0) * s, (rect.z1 - rect.z0) * s);
    }
    // 屏障岛海滨大道以东的沙滩
    const island = LAND_RECTS[1];
    const beachX = gridX(14) + HALF_CORRIDOR;
    ctx.fillStyle = '#e6dcb4';
    ctx.fillRect(px(beachX), pz(island.z0), (island.x1 - beachX) * s, (island.z1 - island.z0) * s);
    for (const block of this.city.blocks) {
      if (block.i >= 14) continue;
      ctx.fillStyle = block.kind === 'park' ? '#86b574' : '#b9b2a5';
      ctx.fillRect(px(block.x0), pz(block.z0), (block.x1 - block.x0) * s, (block.z1 - block.z0) * s);
    }
    const net = this.city.roadNetwork;
    ctx.strokeStyle = '#f6f4ee';
    ctx.lineWidth = ROAD * s;
    ctx.lineCap = 'butt';
    for (const edge of net.edges) {
      const a = net.nodes[edge.a];
      const b = net.nodes[edge.b];
      ctx.beginPath();
      ctx.moveTo(px(a.x), pz(a.z));
      ctx.lineTo(px(b.x), pz(b.z));
      ctx.stroke();
    }
    ctx.strokeStyle = '#d9b98c';
    ctx.lineWidth = 15 * s;
    for (const zone of this.city.elevated) {
      if (zone.id !== 'pier') continue;
      ctx.beginPath();
      ctx.moveTo(px(zone.x0), pz(zone.z));
      ctx.lineTo(px(zone.x1), pz(zone.z));
      ctx.stroke();
    }
    return canvas;
  }

  private setScreen(node: HTMLElement, on: boolean): void {
    node.classList.toggle('on', on);
  }

  showHud(on: boolean): void {
    this.hud.style.display = on ? '' : 'none';
  }

  showTitle(on: boolean, hasSave = false): void {
    this.setScreen(this.title, on);
    el('btn-continue').style.display = hasSave ? '' : 'none';
    this.showHud(!on);
  }

  showPause(on: boolean): void {
    this.setScreen(this.pause, on);
    if (on) {
      // 每次打开菜单都从「未确认」开始
      this.quitArmed = false;
      el('btn-quit').textContent = tr(QUIT_LABEL);
    }
  }

  showHelp(on: boolean): void {
    this.setScreen(this.help, on);
  }

  fade(opacity: number): void {
    this.fadeNode.style.opacity = String(opacity);
  }

  /** 直接切到黑场、不做淡出；之后再调用 fade(0) 就是从黑场淡入 */
  cutToBlack(): void {
    this.fadeNode.style.transition = 'none';
    this.fadeNode.style.opacity = '1';
    // 强制样式立即生效，否则紧接着恢复过渡时浏览器会把前后两次修改合并，黑场根本不出现
    void this.fadeNode.offsetWidth;
    this.fadeNode.style.transition = '';
  }

  bind(actions: { new: () => void; continue: () => void; help: () => void; resume: () => void; map: () => void; quit: () => void; settings?: () => void }): void {
    el('btn-new').onclick = actions.new;
    el('btn-continue').onclick = actions.continue;
    el('btn-help').onclick = actions.help;
    el('btn-pause-help').onclick = actions.help;
    el('btn-help-back').onclick = actions.help;
    el('btn-resume').onclick = actions.resume;
    el('btn-map').onclick = actions.map;
    // 标题画面与暂停菜单的「设置」、设置界面的「返回」走同一个切换：设置界面开着时它是关闭，没开时它是打开
    if (actions.settings) {
      el('btn-settings').onclick = actions.settings;
      el('btn-pause-settings').onclick = actions.settings;
      el('btn-settings-back').onclick = actions.settings;
    }
    // 回到标题会丢掉上次存档之后的进度：第一次点只是亮出警告，再点一次才真的走
    const quit = el('btn-quit');
    quit.onclick = () => {
      if (!this.quitArmed) {
        this.quitArmed = true;
        quit.textContent = tr(QUIT_WARNING);
        return;
      }
      actions.quit();
    };
  }

  /** 显示或隐藏设置界面；打开时把滑杆与开关摆成 values 的样子 */
  showSettings(on: boolean, values?: Settings): void {
    this.setScreen(this.settings, on);
    // 从标题画面进来时，标题的标志、标语和菜单先藏起来，只留它那层渐变当背景：设置面板是居中的，会和左边的标语叠在一起
    this.title.classList.toggle('quiet', on && this.title.classList.contains('on'));
    if (!on || !values) return;
    // 每次打开都按当前设置摆好滑杆与开关：设置也可能在别处被改过
    for (const key of Object.keys(SLIDERS) as SliderKey[]) {
      el<HTMLInputElement>(`set-${key}`).value = String(values[key]);
      this.showSetting(key, values[key]);
    }
    this.showSetting('invertY', values.invertY);
    this.showSetting('language', values.language);
  }

  /**
   * 设置界面上的改动：滑杆拖动、开关点选时立刻回调，由调用方应用并保存。
   * 滑杆的取值范围写在了 input 上，这里不再校验。
   */
  bindSettings(change: (key: SettingKey, value: SettingValue) => void): void {
    for (const key of Object.keys(SLIDERS) as SliderKey[]) {
      const input = el<HTMLInputElement>(`set-${key}`);
      input.addEventListener('input', () => {
        const value = Number(input.value);
        this.showSetting(key, value);
        change(key, value);
      });
    }
    const invert = el('btn-set-invert');
    invert.onclick = () => {
      const value = !this.invertY;
      this.showSetting('invertY', value);
      change('invertY', value);
    };
    // 语言是并排的两项，点哪一项用哪一项
    const pick = (language: Language) => () => {
      this.showSetting('language', language);
      change('language', language);
    };
    el('btn-set-zh').onclick = pick('zh');
    el('btn-set-en').onclick = pick('en');
  }

  /** 切换界面语言：之后写进界面的文字按新语言显示，已经在屏幕上的也立即换掉 */
  setLanguage(language: Language): void {
    useLanguage(language);
    // 英文的文字比中文长，个别地方要靠样式收一收（比如标题画面的标语折成两行）；中文下不加这个类
    this.root.classList.toggle('en', language === 'en');
    for (const entry of this.staticText) entry.node.data = tr(entry.zh);
    el('btn-quit').textContent = tr(this.quitArmed ? QUIT_WARNING : QUIT_LABEL);
    this.showSetting('invertY', this.invertY);
    this.showSetting('language', language);
    this.renderSubtitle();
    this.renderWeapon();
    this.objective.textContent = tr(this.objectiveSource);
    this.prompt.textContent = tr(this.promptSource);
    this.area.textContent = tr(this.areaSource);
    this.missionTitle.textContent = tr(this.missionTitleSource);
    this.bigMain.textContent = tr(this.bigSource.main);
    this.bigSub.textContent = tr(this.bigSource.sub);
    for (const note of this.noteTimers) note.node.textContent = tr(note.text);
  }

  /** 更新设置界面上一个项目旁边显示的数值或开关状态 */
  private showSetting(key: SettingKey, value: SettingValue): void {
    if (key === 'invertY') {
      this.invertY = value === true;
      el('btn-set-invert').classList.toggle('on', this.invertY);
      el('btn-set-invert').textContent = tr(this.invertY ? '开' : '关');
      return;
    }
    if (key === 'language') {
      el('btn-set-zh').classList.toggle('on', value === 'zh');
      el('btn-set-en').classList.toggle('on', value === 'en');
      return;
    }
    const slider = key as SliderKey;
    el<HTMLOutputElement>(`out-${slider}`).textContent = SLIDERS[slider].text(value as number);
  }

  /**
   * 全图上点一下：把点击位置换算成世界坐标交给 pick；「清除路径点」交给 clear。
   * 全图每一帧都在重画，画布的位置与缩放以点击那一刻为准。
   */
  bindMap(pick: (x: number, z: number) => void, clear: () => void): void {
    this.map.addEventListener('click', (event) => {
      // 只响应点在地图本身上的：右上角的按钮也在这一层里，点它不能顺带在那个角上设个路径点
      if (event.target !== this.mapView) return;
      const rect = this.mapView.getBoundingClientRect();
      const scale = this.mapScale * this.mapViewScale;
      pick((event.clientX - rect.left) / scale + MAP_BOUNDS.minX, (event.clientY - rect.top) / scale + MAP_BOUNDS.minZ);
    });
    el('btn-clear-waypoint').onclick = clear;
  }

  /** 设置或清除路径点：它画在雷达与全图上；「清除路径点」按钮只在有路径点时显示 */
  setWaypoint(point: { x: number; z: number } | null): void {
    this.waypoint = point;
    el('btn-clear-waypoint').style.display = point ? '' : 'none';
  }

  setMoney(amount: number): void {
    this.money.textContent = '$' + String(Math.max(0, Math.round(amount))).padStart(5, '0');
  }

  setStars(stars: number, blinking: boolean): void {
    if (stars !== this.lastStars) {
      this.stars.textContent = '★'.repeat(stars) + '☆'.repeat(5 - stars);
      this.stars.classList.toggle('lit', stars > 0);
      this.lastStars = stars;
    }
    if (blinking !== this.blinking) {
      this.stars.classList.toggle('blink', blinking);
      this.blinking = blinking;
    }
  }

  setWeapon(label: string, clip: number, reserve: number, reloadProgress: number): void {
    const source = this.weaponSource;
    source.label = label;
    source.clip = clip;
    source.reserve = reserve;
    source.reload = reloadProgress;
    this.renderWeapon();
  }

  private renderWeapon(): void {
    const { label, clip, reserve, reload } = this.weaponSource;
    this.weaponName.textContent = tr(label);
    if (reload >= 0) this.ammo.innerHTML = `<span class="reload">${tr('换弹中')} ${'▌'.repeat(1 + Math.floor(reload * 6))}</span>`;
    else this.ammo.textContent = reserve < 0 ? '' : `${clip} / ${reserve}`;
  }

  setVitals(health: number, maxHealth: number, armor: number, dt: number): void {
    const ratio = Math.max(0, health / maxHealth);
    this.healthBar.style.width = `${ratio * 100}%`;
    this.healthBar.style.background = ratio < 0.25 ? '#e5534b' : '#67c46a';
    this.armorBar.style.width = `${Math.max(0, Math.min(100, armor))}%`;
    if (health < this.lastHealth - 0.5) this.damageOpacity = Math.min(1, this.damageOpacity + (this.lastHealth - health) * 0.05 + 0.25);
    this.lastHealth = health;
    this.damageOpacity = Math.max(0, this.damageOpacity - dt * 0.9);
    this.damage.style.opacity = String(Math.min(0.9, this.damageOpacity));
  }

  setObjective(text: string): void {
    this.objectiveSource = text;
    const shown = tr(text);
    if (this.objective.textContent !== shown) this.objective.textContent = shown;
  }

  setTimer(seconds: number | null): void {
    // 样式表里默认是 display: none，显示时必须明确写成 block：写空串等于删掉内联样式，样式表的隐藏又生效了
    this.timer.style.display = seconds === null ? 'none' : 'block';
    if (seconds !== null) this.timer.textContent = `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
  }

  setPrompt(text: string): void {
    this.promptSource = text;
    const shown = tr(text);
    if (this.prompt.textContent !== shown) this.prompt.textContent = shown;
  }

  setSubtitle(speaker: string, text: string): void {
    this.subtitleSource = { speaker, text };
    this.renderSubtitle();
  }

  private renderSubtitle(): void {
    const { speaker, text } = this.subtitleSource;
    if (!speaker) {
      this.subtitle.innerHTML = tr(text);
      return;
    }
    // 中文用全角冒号，英文用半角冒号加空格
    this.subtitle.innerHTML = `<b>${tr(speaker)}</b>${getLanguage() === 'en' ? ': ' : '：'}${tr(text)}`;
  }

  setCrosshair(visible: boolean): void {
    this.crosshair.style.display = visible ? '' : 'none';
  }

  /** 进入新的区域时淡入区域名 */
  setArea(name: string): void {
    if (this.areaSource !== name) {
      this.areaSource = name;
      this.area.textContent = tr(name);
      this.areaTimer = 4;
    }
  }

  showMissionTitle(title: string): void {
    this.missionTitleSource = title;
    this.missionTitle.textContent = tr(title);
    this.titleTimer = 5;
  }

  setClock(hour: number): void {
    const text = `${String(Math.floor(hour)).padStart(2, '0')}:${String(Math.floor((hour % 1) * 60)).padStart(2, '0')}`;
    if (text !== this.clockText) {
      this.clockText = text;
      this.clock.textContent = text;
    }
  }

  setSpeed(kmh: number | null): void {
    this.speed.style.display = kmh === null ? 'none' : '';
    if (kmh !== null) this.speed.textContent = `${Math.round(kmh)} km/h`;
  }

  /** 通知（左下角，雷达上方） */
  notify(text: string, kind = ''): void {
    const node = document.createElement('div');
    node.className = `note ${kind}`;
    node.textContent = tr(text);
    this.notes.appendChild(node);
    this.noteTimers.push({ node, left: 5, text });
    while (this.noteTimers.length > 5) {
      this.noteTimers.shift()!.node.remove();
    }
  }

  /** 清掉屏幕上的通知与中央大字（重开一局、读档时用） */
  clearTransient(): void {
    for (const note of this.noteTimers) note.node.remove();
    this.noteTimers.length = 0;
    this.bigTimer = 0;
  }

  /** 屏幕中央的大字，例如 WASTED */
  showBig(main: string, sub: string, color: string, seconds: number): void {
    this.bigSource.main = main;
    this.bigSource.sub = sub;
    this.bigMain.textContent = tr(main);
    this.bigMain.style.color = color;
    this.bigSub.textContent = tr(sub);
    this.big.style.opacity = '1';
    this.bigTimer = seconds;
  }

  letterbox(on: boolean): void {
    this.letterboxNode.classList.toggle('on', on);
  }

  /** 每帧推进界面上的计时：通知的消失、区域名与大字的淡出 */
  tick(dt: number): void {
    for (let i = this.noteTimers.length - 1; i >= 0; i--) {
      const note = this.noteTimers[i];
      note.left -= dt;
      if (note.left <= 0) {
        note.node.remove();
        this.noteTimers.splice(i, 1);
      }
    }
    this.areaTimer = Math.max(0, this.areaTimer - dt);
    this.area.style.opacity = String(Math.min(1, this.areaTimer));
    this.titleTimer = Math.max(0, this.titleTimer - dt);
    this.missionTitle.style.opacity = String(Math.min(1, this.titleTimer));
    this.bigTimer = Math.max(0, this.bigTimer - dt);
    this.big.style.opacity = this.bigTimer > 0 ? '1' : '0';
  }

  /**
   * 雷达：以玩家为中心、随视角旋转的小地图。
   * range 是从中心到雷达边缘对应的米数。route 是 GPS 路线（世界坐标的折线），连同路径点一起画在标记下面。
   */
  drawRadar(x: number, z: number, yaw: number, range: number, blips: readonly Blip[], route: readonly RoutePoint[] = []): void {
    const canvas = this.radar;
    const ctx = canvas.getContext('2d')!;
    const w = canvas.width;
    const h = canvas.height;
    const cx = w / 2;
    const cy = h * 0.62;
    const radius = w / 2 - 6;
    ctx.save();
    ctx.clearRect(0, 0, w, h);
    roundRect(ctx, 0, 0, w, h, 24);
    ctx.clip();
    ctx.fillStyle = '#274557';
    ctx.fillRect(0, 0, w, h);
    const k = radius / range / this.mapScale;
    ctx.translate(cx, cy);
    ctx.rotate(yaw);
    ctx.scale(k, k);
    ctx.translate(-(x - MAP_BOUNDS.minX) * this.mapScale, -(z - MAP_BOUNDS.minZ) * this.mapScale);
    ctx.drawImage(this.mapCanvas, 0, 0);
    ctx.restore();

    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const project = (wx: number, wz: number): [number, number] => {
      const dx = wx - x;
      const dz = wz - z;
      return [cx + (dx * cos - dz * sin) * (radius / range), cy + (dx * sin + dz * cos) * (radius / range)];
    };
    // 路线超出雷达的部分被画布边界裁掉；路径点贴在雷达边缘上，远远的也看得见它在哪个方向
    this.strokeRoute(ctx, route.map((point) => project(point[0], point[1])));
    const marker = this.waypoint ? project(this.waypoint.x, this.waypoint.z) : null;
    if (marker) {
      const length = Math.hypot(marker[0] - cx, marker[1] - cy);
      const limit = radius - 12;
      this.strokeWaypoint(ctx, length > limit ? cx + ((marker[0] - cx) * limit) / length : marker[0], length > limit ? cy + ((marker[1] - cy) * limit) / length : marker[1]);
    }
    for (const blip of blips) {
      const dx = blip.x - x;
      const dz = blip.z - z;
      let rx = (dx * cos - dz * sin) * (radius / range);
      let ry = (dx * sin + dz * cos) * (radius / range);
      // 超出雷达的目标贴在边缘上
      const length = Math.hypot(rx, ry);
      const limit = radius - 7;
      if (length > limit) {
        rx *= limit / length;
        ry *= limit / length;
      }
      const size = 5 * (blip.size ?? 1);
      ctx.fillStyle = blip.color;
      ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.lineWidth = 1.5;
      if (blip.square) {
        ctx.fillRect(cx + rx - size, cy + ry - size, size * 2, size * 2);
        ctx.strokeRect(cx + rx - size, cy + ry - size, size * 2, size * 2);
      } else {
        ctx.beginPath();
        ctx.arc(cx + rx, cy + ry, size, 0, 6.2832);
        ctx.fill();
        ctx.stroke();
      }
    }
    // 北向指示
    const nx = sin;
    const ny = -cos;
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 13px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', cx + nx * (radius - 13), Math.max(11, Math.min(h - 11, cy + ny * (radius - 13))));
    // 玩家：雷达正中朝上的箭头
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 9);
    ctx.lineTo(cx + 7, cy + 7);
    ctx.lineTo(cx, cy + 3);
    ctx.lineTo(cx - 7, cy + 7);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  /** 全图：整张底图缩放到窗口大小，标出玩家与各个标记；GPS 路线与路径点画在标记下面 */
  drawMap(x: number, z: number, yaw: number, blips: readonly Blip[], route: readonly RoutePoint[] = []): void {
    const canvas = this.mapView;
    const pad = 40;
    const availW = Math.max(320, window.innerWidth - pad * 2);
    const availH = Math.max(240, window.innerHeight - pad * 2);
    const k = Math.min(availW / this.mapCanvas.width, availH / this.mapCanvas.height);
    this.mapViewScale = k;
    canvas.width = Math.floor(this.mapCanvas.width * k);
    canvas.height = Math.floor(this.mapCanvas.height * k);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(this.mapCanvas, 0, 0, canvas.width, canvas.height);
    const px = (wx: number): number => (wx - MAP_BOUNDS.minX) * this.mapScale * k;
    const pz = (wz: number): number => (wz - MAP_BOUNDS.minZ) * this.mapScale * k;
    this.strokeRoute(ctx, route.map((point) => [px(point[0]), pz(point[1])]));
    if (this.waypoint) this.strokeWaypoint(ctx, px(this.waypoint.x), pz(this.waypoint.z));
    for (const blip of blips) {
      ctx.fillStyle = blip.color;
      ctx.strokeStyle = '#000';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(px(blip.x), pz(blip.z), 6 * (blip.size ?? 1), 0, 6.2832);
      ctx.fill();
      ctx.stroke();
    }
    ctx.save();
    ctx.translate(px(x), pz(z));
    ctx.rotate(yaw);
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(8, 9);
    ctx.lineTo(0, 4);
    ctx.lineTo(-8, 9);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  /** GPS 路线：先描一圈深色边再画亮色线，压在浅色的道路上也看得清 */
  private strokeRoute(ctx: CanvasRenderingContext2D, points: readonly (readonly [number, number])[]): void {
    if (points.length < 2) return;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const [color, width] of [['rgba(0,0,0,0.6)', 7], [ROUTE_COLOR, 4]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(points[0][0], points[0][1]);
      for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
      ctx.stroke();
    }
  }

  /** 路径点：描边的环加中心一个点，一眼能和任务、商店这些实心标记区分开 */
  private strokeWaypoint(ctx: CanvasRenderingContext2D, x: number, y: number): void {
    ctx.beginPath();
    ctx.arc(x, y, 9, 0, 6.2832);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fill();
    ctx.strokeStyle = ROUTE_COLOR;
    ctx.lineWidth = 3.5;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, 3, 0, 6.2832);
    ctx.fillStyle = ROUTE_COLOR;
    ctx.fill();
  }

  showMap(on: boolean): void {
    this.setScreen(this.map, on);
  }
}
