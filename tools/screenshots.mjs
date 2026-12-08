// 展示截图：在固定的位置与时刻摆好场景再各截一张图，用来检查画面、挑进 README 的图（挑出来的放 docs/screenshots/）。
// 用法：npm run shots -- [--dist] [--jpeg] [--width 1600] [--height 900] [名字片段...]（不带名字就全部截）
// --dist 对构建产物截图（file:// 直接打开），否则走开发服务器；产出在 smoke-out/shot-<场景名>.png|jpg。
// 场景靠调试接口（地址带 ?debug）摆出来，会直接改游戏内部的状态，只适合截图，不是测试。
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { pathToFileURL } from 'node:url';
import { fakePointerLock } from './fakePointerLock.js';

const args = process.argv.slice(2);
const useDist = args.includes('--dist');
const width = Number(args[args.indexOf('--width') + 1]) || 1600;
const height = Number(args[args.indexOf('--height') + 1]) || 900;
const jpeg = args.includes('--jpeg');
const wanted = args.filter((a) => !a.startsWith('--') && a !== String(width) && a !== String(height));

let vite = null;
let url;
let close = async () => {};
if (useDist) {
  url = pathToFileURL('dist/index.html').href + '?debug';
} else {
  vite = await createServer({ root: process.cwd(), logLevel: 'error', server: { host: '127.0.0.1', port: 0, open: false } });
  await vite.listen();
  url = `http://127.0.0.1:${vite.httpServer.address().port}/?debug`;
  close = async () => vite.close();
}

/** 页面里的辅助函数：装到 window.__shot 上，每个场景用它们摆场景 */
const helpers = () => {
  const nb = window.__neonbay;
  const g = nb.game;
  const w = g.world;
  const run = (seconds) => {
    const frames = Math.round(seconds * 60);
    for (let i = 0; i < frames; i++) {
      g.step(1 / 60);
      w.endFrame();
      g.input.endFrame();
    }
  };
  const frames = (count) => {
    for (let i = 0; i < count; i++) nb.step(1 / 60);
  };
  const tap = (code) => {
    nb.key(code, true);
    nb.step(1 / 60);
    nb.key(code, false);
    nb.step(1 / 60);
  };
  // 开新局时顺手清掉上一个场景留下的任务名（它在右下角停留几秒才淡出）
  const newGame = nb.newGame.bind(nb);
  nb.newGame = () => {
    newGame();
    g.hud.titleTimer = 0;
  };
  window.__shot = {
    nb,
    g,
    w,
    run,
    frames,
    tap,
    /** 看向世界坐标 (x, z)，pitch 为俯仰角（正值抬头 */
    lookAt(x, z, pitch = 0) {
      const p = g.player.vehicle ? g.player.vehicle.pos : g.player.actor.pos;
      nb.setCamera(Math.atan2(-(x - p.x), -(z - p.z)), pitch);
    },
    /** 清掉开局的三条操作提示 */
    clean() {
      g.hud.clearTransient();
    },
    /** 把一辆车放在玩家所在的位置，车头朝向 yaw；玩家站到车的右侧 */
    car(type, yaw) {
      const id = nb.spawnVehicle(type, 0, 0);
      const vehicle = w.vehicles.find((v) => v.id === id);
      vehicle.yaw = yaw;
      // 车漆是随机挑的：跑车固定成黄色，夜里也看得清
      if (type === 'sports') vehicle.color = 0xf0b429;
      vehicle.pos.y = w.groundAt(vehicle.pos.x, vehicle.pos.z);
      nb.teleport(vehicle.pos.x + Math.cos(yaw) * 2.2, vehicle.pos.z - Math.sin(yaw) * 2.2);
      run(0.1);
      tap('KeyF');
      run(0.1);
      return vehicle;
    },
    place(id) {
      return g.city.places.find((p) => p.id === id);
    },
    /** 把过场对白按回车跳完 */
    skipDialog() {
      for (let n = 0; g.missions.dialog && n < 80; n++) {
        if (g.dialogBlocking) tap('Enter');
        else run(0.1);
      }
      run(0.2);
    },
    /** 续着星级跑 seconds 秒（没人看见玩家时星星会往下掉），顺手给玩家回血、给车修好 */
    hold(stars, seconds, vehicle) {
      const a = g.player.actor;
      for (let t = 0; t < seconds; t += 0.5) {
        nb.setWanted(stars);
        a.health = a.maxHealth;
        if (vehicle) vehicle.health = vehicle.spec.health;
        run(0.5);
      }
    },
    /** 冻结或恢复仿真：画面停在这一刻，方便截图。场景结束时冻结着的，由脚本在截完图之后恢复 */
    freeze(on) {
      g.timeScale = on ? 0 : 1;
    },
    /** 清走玩家周围 radius 米内车流里正在开的车（挡住镜头的那些）；最后再调用，之后别让仿真跑太久 */
    clearTraffic(radius = 30) {
      const a = g.player.actor.pos;
      for (const vehicle of [...w.vehicles]) {
        if (vehicle !== g.player.vehicle && vehicle.controller === 'traffic' && Math.hypot(vehicle.pos.x - a.x, vehicle.pos.z - a.z) < radius) vehicle.remove = true;
      }
    },
    /** 清走贴着镜头的路人（正好从镜头旁边走过的人会在画面边上占掉一大块） */
    clearCrowd(radius = 5) {
      const c = g.player.camera.position;
      for (const actor of [...w.actors]) {
        if (actor !== g.player.actor && actor.role !== 'cop' && Math.hypot(actor.pos.x - c.x, actor.pos.z - c.z) < radius) actor.remove = true;
      }
    },
    /**
     * 挑一个朝向让最多的目标落在镜头里：返回 [朝向，落在视野正前方扇形里的目标数]。
     * 目标离得太远（超过 maxDistance）的不算
     */
    faceMost(targets, maxDistance = 60) {
      const a = g.player.actor.pos;
      let best = [0, -1];
      for (let step = 0; step < 48; step++) {
        const yaw = (step / 48) * Math.PI * 2;
        const fx = -Math.sin(yaw);
        const fz = -Math.cos(yaw);
        let count = 0;
        for (const t of targets) {
          const dx = t.pos.x - a.x;
          const dz = t.pos.z - a.z;
          const distance = Math.hypot(dx, dz);
          if (distance > maxDistance) continue;
          if ((dx * fx + dz * fz) / (distance || 1) > 0.5) count++;
        }
        if (count > best[1]) best = [yaw, count];
      }
      return best;
    },
  };
};

const shots = [
  [
    'title',
    async () => {
      await window.__shot.frames(30);
    },
  ],
  [
    'day-downtown',
    async () => {
      const s = window.__shot;
      s.nb.newGame();
      s.nb.setTime(10.4);
      s.nb.teleport(-153.25, -228);
      s.lookAt(-202.5, -283.5, 0.25);
      s.clean();
      s.run(30);
      s.frames(120);
    },
  ],
  [
    'day-street',
    async () => {
      const s = window.__shot;
      s.nb.newGame();
      s.nb.setTime(11);
      s.nb.teleport(-89.75, -100);
      s.lookAt(-89.75, -260, 0.06);
      s.clean();
      s.run(30);
      s.frames(120);
    },
  ],
  [
    'neon-night',
    async () => {
      const s = window.__shot;
      s.nb.newGame();
      s.nb.setTime(22);
      s.nb.teleport(7.5, -318);
      s.lookAt(4, -420, 0.1);
      s.clean();
      s.run(30);
      s.clearTraffic(34);
      s.clearCrowd();
      s.frames(30);
    },
  ],
  [
    'night-street',
    async () => {
      const s = window.__shot;
      s.nb.newGame();
      s.nb.setTime(22);
      s.nb.teleport(-89.75, -100);
      s.lookAt(-89.75, -260, 0.06);
      s.clean();
      s.run(30);
      s.frames(120);
    },
  ],
  [
    'sunset-pier',
    async () => {
      const s = window.__shot;
      s.nb.newGame();
      s.nb.setTime(18.7);
      s.nb.teleport(714, 127);
      s.lookAt(200, -60, 0.1);
      s.clean();
      s.run(8);
      s.frames(120);
    },
  ],
  [
    'sunset-beach',
    async () => {
      const s = window.__shot;
      s.nb.setTime(18.5);
      s.nb.teleport(500, 100);
      s.lookAt(696.5, 121.5, 0.2);
      s.run(2);
      s.frames(120);
    },
  ],
  [
    'sunset-ramp',
    async () => {
      const s = window.__shot;
      s.nb.setTime(18.3);
      s.nb.teleport(560, 121.5);
      s.lookAt(696.5, 121.5, 0.18);
      s.run(2);
      s.frames(120);
    },
  ],
  [
    'drive-day',
    async () => {
      const s = window.__shot;
      s.nb.newGame();
      s.nb.setTime(11);
      s.nb.teleport(-79.25, -60);
      s.clean();
      s.run(30);
      const car = s.car('sports', 0);
      s.run(0.5);
      s.nb.key('KeyW', true);
      s.frames(150);
      s.nb.setCamera(car.yaw, -0.06);
      s.frames(30);
    },
  ],
  [
    'drive-night',
    async () => {
      const s = window.__shot;
      s.nb.key('KeyW', false);
      s.nb.newGame();
      s.nb.setTime(22);
      s.nb.teleport(-79.25, -60);
      s.clean();
      s.run(30);
      const car = s.car('sports', 0);
      s.run(0.5);
      s.nb.key('KeyW', true);
      s.frames(150);
      s.nb.setCamera(car.yaw, -0.06);
      s.frames(30);
    },
  ],
  [
    'night-helicopter',
    async () => {
      // 四星通缉，夜里的港口堆场：直升机从远处飞过来，探照灯已经照到玩家身上。
      // 这里四周是低矮的仓库，天空是开的。等它飞近（水平距离 95 米左右）再定格：机身贴着地平线，光柱从机身一直落到玩家脚下
      const s = window.__shot;
      const { nb, g } = s;
      const a = g.player.actor;
      nb.newGame();
      nb.setTime(21.8);
      nb.teleport(-26, 322);
      s.lookAt(-40, 324, 0.1);
      s.clean();
      s.run(10);
      let helicopter = null;
      let distance = Infinity;
      for (let t = 0; t < 16 && distance > 95; t += 0.25) {
        s.hold(4, 0.25);
        helicopter = g.police.helicopter;
        distance = helicopter ? Math.hypot(helicopter.x - a.pos.x, helicopter.z - a.pos.z) : Infinity;
      }
      s.freeze(true);
      a.health = a.maxHealth;
      if (helicopter) {
        const dx = helicopter.x - a.pos.x;
        const dz = helicopter.z - a.pos.z;
        nb.setCamera(Math.atan2(-dx, -dz), Math.atan2(helicopter.y - 3, distance) - 0.14);
      }
      s.clean();
      s.frames(8);
    },
  ],
  [
    'night-chase',
    async () => {
      // 五星通缉：直升机到了头顶，玩家站在探照灯的光柱里，警车从街上围过来
      const s = window.__shot;
      const { nb, g, w } = s;
      const a = g.player.actor;
      nb.newGame();
      nb.setTime(21.6);
      nb.teleport(7.5, -318);
      s.lookAt(4, -420, 0.1);
      s.clean();
      s.run(12);
      s.hold(5, 11);
      let nearest = null;
      for (const v of w.vehicles) {
        if (v.controller !== 'police' || v.wrecked) continue;
        const d = Math.hypot(v.pos.x - a.pos.x, v.pos.z - a.pos.z);
        if (d > 14 && (!nearest || d < nearest.d)) nearest = { v, d };
      }
      s.freeze(true);
      a.health = a.maxHealth;
      if (nearest) nb.setCamera(Math.atan2(-(nearest.v.pos.x - a.pos.x), -(nearest.v.pos.z - a.pos.z)), 0.16);
      s.clean();
      s.frames(8);
    },
  ],
  [
    'day-roadblock',
    async () => {
      // 三星通缉开车：前方直路上的路障，两辆警车横着，步警守在车后。
      // 从路段中间出发：路障设在前方 90–120 米，从路口出发的话它会紧挨着下一个路口，画面里全是斑马线和路口拐角的楼
      const s = window.__shot;
      const { nb, g, w } = s;
      nb.newGame();
      nb.setTime(16.4);
      nb.teleport(-79.25, -100);
      s.clean();
      s.run(20);
      const car = s.car('sports', 0);
      nb.setWanted(3);
      nb.key('KeyW', true);
      for (let i = 0; i < 240 && !g.police.roadblock; i++) s.run(1 / 60);
      nb.key('KeyW', false);
      car.vel.set(0, 0, 0);
      const block = g.police.roadblock;
      // 停在路障前 14 米：再远警车在画面里太小。
      // 追尾镜头贴得低、离车尾近，玩家的车在画面里盖住的范围随着距离变宽：跟在路障正后方时整个路障都被它挡住，
      // 所以把车摆到对向的外侧车道上（也是绕过路障要走的那条道），路障整个露在车的右侧
      const standOff = 14;
      const oncoming = -5.9;
      if (block) {
        nb.teleport(block.x + oncoming, block.z + standOff);
        s.run(0.25);
        // 追捕的警车几秒内就会追到车尾、把镜头整个挡住：只留路障的那两辆和守着的步警
        for (const vehicle of [...w.vehicles]) if (vehicle.controller === 'police' && !block.vehicles.includes(vehicle)) vehicle.remove = true;
        for (const cop of [...w.actors]) if (cop.role === 'cop' && !block.cops.includes(cop)) cop.remove = true;
        // 清完就冻结：不冻的话新派来的警车转眼又挤到镜头前，把玩家的车盖住
        s.freeze(true);
        s.clearTraffic(30);
        // 路人或别的警察正好走在镜头与车之间的话，前景会被挡掉一角
        for (const actor of [...w.actors]) {
          if (actor !== g.player.actor && !block.cops.includes(actor) && Math.hypot(actor.pos.x - car.pos.x, actor.pos.z - car.pos.z) < 12) actor.remove = true;
        }
        car.pos.set(block.x + oncoming, w.groundAt(block.x + oncoming, block.z + standOff), block.z + standOff);
        car.vel.set(0, 0, 0);
        car.yaw = 0;
        g.player.actor.health = g.player.actor.maxHealth;
        nb.setCamera(0, 0.0);
      }
      s.clean();
      s.frames(45);
    },
  ],
  [
    'night-bank',
    async () => {
      // 银行大劫案：接应的车停在银行门口，警铃响到三星，两个同伙从银行大门跑向车
      const s = window.__shot;
      const { nb, g, w } = s;
      const m = g.missions;
      nb.newGame();
      nb.setTime(21.8);
      for (const id of ['borrowed-wheels', 'hot-delivery', 'pest-control']) m.completed.add(id);
      const club = s.place('clubSol');
      nb.teleport(club.x, club.z);
      s.clean();
      s.run(1.5);
      s.skipDialog();
      const getaway = w.vehicles.find((v) => v.controller === 'mission' && v.spec.id === 'sedan');
      nb.teleport(getaway.pos.x + 2.2, getaway.pos.z);
      s.run(0.2);
      s.tap('KeyF');
      s.run(0.3);
      const bank = s.place('bank');
      nb.teleport(bank.x, bank.z + 3);
      s.run(1.3);
      s.freeze(true);
      s.lookAt(bank.x, bank.z - 14, 0.05);
      s.clean();
      s.frames(6);
    },
  ],
  [
    'dusk-port-raid',
    async () => {
      // 港口突袭：堆场里端着冲锋枪面对看守军火的帮派成员，皮卡就停在人堆里
      const s = window.__shot;
      const { nb, g } = s;
      const m = g.missions;
      nb.newGame();
      nb.setTime(17.5);
      for (const id of ['borrowed-wheels', 'hot-delivery', 'pest-control', 'bank-job', 'rat-run']) m.completed.add(id);
      const club = s.place('clubSol');
      nb.teleport(club.x, club.z);
      s.clean();
      s.run(1.5);
      s.skipDialog();
      nb.teleport(-26, 322);
      s.run(0.9);
      s.freeze(true);
      s.lookAt(-40, 324, 0.1);
      s.clean();
      s.frames(6);
    },
  ],
  [
    'night-taxi',
    async () => {
      // 出租车任务：霓虹大道边上，乘客跑向停在路边的出租车
      const s = window.__shot;
      const { nb, g, w } = s;
      nb.newGame();
      nb.setTime(21.2);
      nb.teleport(10.5, -312);
      s.lookAt(4, -420, 0.08);
      s.clean();
      s.run(25);
      const id = nb.spawnVehicle('taxi', 0, 0);
      const taxi = w.vehicles.find((v) => v.id === id);
      taxi.pos.set(5.25, w.groundAt(5.25, -316), -316);
      taxi.yaw = 0;
      nb.teleport(taxi.pos.x + 2.2, taxi.pos.z);
      s.run(0.2);
      s.tap('KeyF');
      s.run(0.3);
      s.tap('KeyE');
      s.run(0.1);
      const fare = g.activities.side.fare;
      if (fare) {
        // 乘客站在车头右前方的人行道边上，正对着车跑过来：落在车灯照得到的地方，不会被车身挡住
        const p = fare.passenger;
        p.pos.set(taxi.pos.x + 3.2, w.groundAt(taxi.pos.x + 3.2, taxi.pos.z - 6.5), taxi.pos.z - 6.5);
        p.yaw = Math.atan2(-(taxi.pos.x - p.pos.x), -(taxi.pos.z - p.pos.z));
        s.run(0.2);
        s.freeze(true);
        // 镜头在车流的车道上，常有车正好从镜头和出租车之间开过，把车整个挡住
        s.clearTraffic(18);
      }
      s.clean();
      s.frames(6);
    },
  ],
  [
    'dusk-rampage',
    async () => {
      // 暴走挑战：科斯塔的帮派地盘上，对手从四周不断冒出来
      const s = window.__shot;
      const { nb, g, w } = s;
      nb.newGame();
      nb.setTime(18.5);
      const spot = g.activities.side.spots[0];
      nb.teleport(spot.x, spot.z);
      s.clean();
      s.run(10);
      s.tap('KeyE');
      s.run(0.2);
      const a = g.player.actor;
      const aliveOf = () => (g.activities.side.rampage ? g.activities.side.rampage.spawned.filter((member) => member.alive) : []);
      // 对手是隔一会儿刷出来几个的：等场上凑够六个再定格，最多等 16 秒
      for (let t = 0; t < 16 && aliveOf().length < 6; t += 0.5) {
        a.health = a.maxHealth;
        nb.setWanted(0);
        s.run(0.5);
      }
      const [yaw] = s.faceMost(aliveOf(), 45);
      s.freeze(true);
      a.health = a.maxHealth;
      nb.setCamera(yaw, 0.08);
      s.clean();
      s.frames(30);
    },
  ],
  [
    'sunset-jump',
    async () => {
      // 特技坡道：跑车冲出湾景公园的坡道，飞在湖面上空
      const s = window.__shot;
      const { nb, g } = s;
      nb.newGame();
      nb.setTime(17.9);
      const ramp = g.city.ramps.find((r) => r.id === 1);
      nb.teleport(ramp.x, ramp.z + 46);
      s.clean();
      s.run(12);
      const car = s.car('sports', 0);
      car.yaw = 0;
      nb.teleport(ramp.x, ramp.z + 45);
      s.run(0.2);
      nb.key('KeyW', true);
      let air = 0;
      for (let i = 0; i < 60 * 8; i++) {
        s.run(1 / 60);
        if (car.airborne) air += 1 / 60;
        if (air > 0.7) break;
      }
      nb.key('KeyW', false);
      s.freeze(true);
      // 侧后方的机位：车身和水面之间露出一段空，看得出是飞在半空中
      nb.setCamera(car.yaw + 1.25, -0.1);
      s.clean();
      s.frames(6);
    },
  ],
  [
    'settings',
    async () => {
      // 暂停菜单里的设置
      const s = window.__shot;
      const { nb, g } = s;
      nb.newGame();
      nb.setTime(21.6);
      nb.teleport(7.5, -318);
      s.lookAt(4, -420, 0.1);
      s.clean();
      s.run(20);
      s.frames(20);
      g.pause();
      document.getElementById('btn-pause-settings').click();
      s.frames(10);
    },
  ],
  [
    'map-route',
    async () => {
      // 全图：设了路径点之后画出的沿路网路线
      const s = window.__shot;
      const { nb, g } = s;
      nb.newGame();
      nb.setTime(21.6);
      s.clean();
      s.run(2);
      g.setWaypoint(-526.5, 210.5);
      s.tap('KeyM');
      s.frames(6);
    },
  ],
  [
    'drive-route',
    async () => {
      // 雷达上的路线：开着车朝路径点走
      const s = window.__shot;
      const { nb, g } = s;
      nb.newGame();
      g.setWaypoint(null);
      nb.setTime(20.9);
      nb.teleport(-79.25, -60);
      s.clean();
      s.run(25);
      const car = s.car('sports', 0);
      g.setWaypoint(-243, -20);
      s.run(0.5);
      nb.key('KeyW', true);
      s.frames(110);
      nb.setCamera(car.yaw, -0.05);
      s.frames(20);
      nb.key('KeyW', false);
    },
  ],
];

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist'] });
try {
  const context = await browser.newContext({ viewport: { width, height } });
  await context.addInitScript(fakePointerLock);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('pageerror', e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) console.log('console.error', m.text().slice(0, 600));
  });
  await page.goto(url);
  await page.waitForFunction(() => window.__neonbay && window.__neonbay.ready, null, { timeout: 90000 });
  // 开局从黑场淡入、右下角任务名的淡出都只随真实的动画帧进行：这里直接关掉过渡，黑场在下一帧消失，
  // 上一个场景留下的任务名也不会挂在这一个场景的截图里
  await page.addStyleTag({ content: '#fade { transition: none !important; } #mission-title { transition: none !important; }' });
  await page.evaluate(helpers);
  for (const [name, body] of shots) {
    if (wanted.length && !wanted.some((part) => name.includes(part))) continue;
    const info = await page.evaluate(async (source) => {
      const scene = new Function('return ' + source)();
      await scene();
      const s = window.__shot;
      // 让淡入、镜头这些跟着真实动画帧走的东西稳定下来
      await new Promise((resolve) => {
        let i = 0;
        const tick = () => (++i >= 4 ? resolve() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
      });
      s.frames(2);
      const st = s.nb.stats();
      const p = s.g.player.vehicle ? s.g.player.vehicle.pos : s.g.player.actor.pos;
      const timer = document.getElementById('timer').getBoundingClientRect();
      return `${s.g.mode}，${st.drawCalls} 个 draw call，${(st.triangles / 1e6).toFixed(3)}M 三角形，像素比 ${st.pixelRatio}，玩家 (${p.x.toFixed(1)}, ${p.z.toFixed(1)})，${s.g.police.stars} 星，时钟 ${s.g.dayNight.hour.toFixed(2)}，倒计时框 ${timer.width.toFixed(0)}×${timer.height.toFixed(0)}`;
    }, body.toString());
    await page.screenshot(jpeg ? { path: `smoke-out/shot-${name}.jpg`, type: 'jpeg', quality: 88 } : { path: `smoke-out/shot-${name}.png` });
    console.log(`shot-${name}.${jpeg ? 'jpg' : 'png'}  ${info}`);
    await page.evaluate(() => window.__shot.freeze(false));
  }
} finally {
  await browser.close();
  await close();
}
