/*
 * 浏览器端的游戏场景库：给 tools/smoke.mjs 与调试会话用，不属于游戏代码。
 * 依赖页面地址带 ?debug 时挂上的 window.__neonbay。
 * 每个场景用调试接口驱动游戏（开局、传送、注入按键、只推进仿真），边跑边断言；
 * 返回 { failures, text }，text 是逐条的通过/失败记录。
 */
(function () {
  'use strict';

  let lines = [];
  let failures = 0;
  const log = (...parts) => lines.push(parts.join(' '));
  const check = (condition, message) => {
    if (condition) log('  ok   ' + message);
    else {
      failures++;
      log('  FAIL ' + message);
    }
    return !!condition;
  };
  const close = (actual, expected, tolerance, message) => check(Math.abs(actual - expected) <= tolerance, message + '（实际 ' + Number(actual.toFixed(2)) + '，期望 ' + expected + '）');

  let nb;
  let g;
  let w;
  let m;

  const attach = () => {
    nb = window.__neonbay;
    g = nb.game;
    w = g.world;
    m = g.missions;
  };

  /** 只推进仿真 seconds 秒 */
  const run = (seconds) => {
    const frames = Math.round(seconds * 60);
    for (let i = 0; i < frames; i++) {
      g.step(1 / 60);
      w.endFrame();
      g.input.endFrame();
    }
  };
  /** 按一下键：按下沿只保留一帧 */
  const tap = (code) => {
    nb.key(code, true);
    run(1 / 60);
    nb.key(code, false);
    run(1 / 60);
  };
  const place = (id) => g.city.places.find((p) => p.id === id) ?? { x: 0, z: 0 };
  const distanceToPlayer = (x, z) => {
    const v = g.player.vehicle;
    const p = v ? v.pos : g.player.actor.pos;
    return Math.hypot(p.x - x, p.z - z);
  };
  const kill = (actor) => w.damageActor(actor, 99999, { player: true });

  /** 把过场对白按回车跳完；返回是否跳完 */
  const skipDialog = () => {
    let n = 0;
    while (m.dialog && n++ < 80) {
      if (g.dialogBlocking) tap('Enter');
      else run(0.1);
    }
    run(0.2);
    return m.dialog === null;
  };
  /** 走到任务给予者处开始任务并跳过对白 */
  const startMission = (placeId) => {
    const p = place(placeId);
    nb.teleport(p.x, p.z);
    run(0.2);
    const started = m.active ? m.active.mission.id : null;
    const talked = skipDialog();
    return { started, talked, objective: m.objective };
  };

  const withGame = (title, body) => {
    log('## ' + title);
    try {
      attach();
      body();
    } catch (error) {
      failures++;
      log('  FAIL 场景因异常中断：' + (error && error.stack ? error.stack : error));
    }
  };

  const api = {
    /** 取走累计的结果并清零 */
    report() {
      const text = lines.join('\n');
      const count = failures;
      lines = [];
      failures = 0;
      return { failures: count, text };
    },

    boot() {
      withGame('开局', () => {
        nb.newGame();
        run(1 / 60);
        check(g.mode === 'playing', '进入游玩状态');
        const state = nb.state();
        check(state.vehicles.traffic >= 20, '开局车流已填满（' + state.vehicles.traffic + ' 辆在行驶）');
        check(state.vehicles.parked >= 10, '周围有停放的车（' + state.vehicles.parked + ' 辆）');
        check(state.actors.ped >= 25, '周围有行人（' + state.actors.ped + ' 个）');
        const drivers = w.vehicles.filter((v) => v.controller === 'traffic');
        check(drivers.length > 0 && drivers.every((v) => v.driver && w.actors.includes(v.driver)), '行驶的车里都有司机（' + drivers.length + ' 辆）');
        check(w.actors.filter((x) => x.role === 'ped' && !x.vehicle).length >= 25, '人行道上的行人没有被司机挤占名额');
        const a = g.player.actor;
        close(a.pos.y, w.groundAt(a.pos.x, a.pos.z), 0.05, '玩家站在地面上');
        check(m.available !== null && m.markers.length === 1, '地图上有任务标记');
        check(w.vehicles.every((v) => Math.abs(v.speed) < 40), '没有失控的车辆');
        nb.newGame();
        check(w.vehicles.length < 140 && g.police.stars === 0, '重开一局后世界是干净的（' + w.vehicles.length + ' 辆车）');
      });
    },

    onFoot() {
      withGame('步行', () => {
        nb.newGame();
        const a = g.player.actor;
        const ground = a.pos.y;
        let from = a.pos.clone();
        nb.key('KeyW', true);
        run(1);
        nb.key('KeyW', false);
        run(0.3);
        close(a.pos.distanceTo(from), 5.6, 0.5, '步行 1 秒前进约 5.6 米');
        from = a.pos.clone();
        nb.key('KeyW', true);
        nb.key('ShiftLeft', true);
        run(1);
        nb.key('ShiftLeft', false);
        nb.key('KeyW', false);
        run(0.3);
        close(a.pos.distanceTo(from), 8.4, 0.6, '冲刺 1 秒前进约 8.4 米');
        from = a.pos.clone();
        nb.key('KeyD', true);
        run(1);
        nb.key('KeyD', false);
        run(0.2);
        close(a.pos.distanceTo(from), 5.6, 0.6, '横移 1 秒约 5.6 米');
        nb.key('Space', true);
        run(1 / 60);
        nb.key('Space', false);
        let peak = a.pos.y;
        for (let i = 0; i < 90; i++) {
          run(1 / 60);
          peak = Math.max(peak, a.pos.y);
        }
        check(peak - ground > 0.6 && !a.airborne && Math.abs(a.pos.y - ground) < 0.05, '跳跃后落回地面（跳起 ' + (peak - ground).toFixed(2) + ' 米）');
        close(a.health, a.maxHealth, 0.01, '全程没有掉血');
      });
    },

    shooting() {
      withGame('射击', () => {
        nb.newGame();
        const a = g.player.actor;
        const cam = g.player.camera;
        nb.give('pistol', 60);
        nb.key('Mouse2', true);
        run(0.3);
        check(a.aiming, '按住右键进入瞄准');
        const ped = w.actors.find((x) => x.role === 'ped' && !x.vehicle);
        const tx = cam.position.x + cam.forward.x * 9;
        const tz = cam.position.z + cam.forward.z * 9;
        ped.pos.set(tx, w.groundAt(tx, tz), tz);
        ped.state = 'down';
        ped.stateTime = 0;
        ped.vel.set(0, 0, 0);
        let shots = 0;
        while (ped.alive && shots < 6) {
          nb.key('Mouse0', true);
          run(0.05);
          nb.key('Mouse0', false);
          run(0.3);
          shots++;
        }
        check(!ped.alive, '准星上的行人被击毙（' + shots + ' 发）');
        check(shots <= 5, '手枪 5 发以内致死');
        check(g.police.stars >= 1, '当街杀人会招来警察（' + g.police.stars + ' 星）');
        const pistol = g.player.weapons.pistol;
        check(pistol.clip === 12 - shots, '弹匣按发数递减');
        nb.key('Mouse2', false);
        tap('KeyR');
        run(0.1);
        check(g.player.reloading > 0, '按 R 开始换弹');
        run(2);
        check(pistol.clip === 12 && pistol.reserve === 60 - shots, '换弹后弹匣补满、备用弹相应减少');

        nb.give('smg', 60);
        check(g.player.weapon === 'smg', '拿到新武器后自动装备');
        tap('Digit1');
        check(g.player.weapon === 'fist', '数字键 1 切到拳头');
        tap('Digit2');
        check(g.player.weapon === 'pistol', '数字键 2 切到手枪');
        g.input.virtualWheel(1);
        run(1 / 60);
        check(g.player.weapon === 'smg', '滚轮切换武器');

        tap('Digit1');
        run(0.4);
        const fx = -Math.sin(cam.yaw);
        const fz = -Math.cos(cam.yaw);
        const ped2 = w.actors.find((x) => x.role === 'ped' && x !== ped && !x.vehicle);
        const mx = a.pos.x + fx * 1.2;
        const mz = a.pos.z + fz * 1.2;
        ped2.pos.set(mx, w.groundAt(mx, mz), mz);
        ped2.state = 'down';
        ped2.stateTime = 0;
        const hp0 = ped2.health;
        nb.key('Mouse0', true);
        run(0.05);
        nb.key('Mouse0', false);
        run(0.2);
        close(ped2.health, hp0 - 22, 0.5, '拳击命中身前的目标');
        check(g.mode === 'playing', '场景结束时仍在游玩');
      });
    },

    police() {
      withGame('警察', () => {
        nb.newGame();
        const a = g.player.actor;
        const isPolice = (v) => v.spec.police;
        const nearestCar = () => {
          let best = Infinity;
          for (const v of w.vehicles) if (v.controller === 'police') best = Math.min(best, Math.hypot(v.pos.x - a.pos.x, v.pos.z - a.pos.z));
          return best;
        };
        nb.setWanted(3);
        let arrived = -1;
        let deployed = -1;
        let nearest = Infinity;
        let seated = 0;
        let vanished = 0;
        for (let t = 0.5; t <= 30; t += 0.5) {
          run(0.5);
          if (g.mode !== 'playing') break;
          for (const v of w.vehicles) {
            if (v.controller !== 'police') continue;
            for (const cop of v.passengers) {
              if (!cop) continue;
              seated++;
              if (!w.actors.includes(cop)) vanished++;
            }
          }
          const d = nearestCar();
          nearest = Math.min(nearest, d);
          if (arrived < 0 && d < 30) arrived = t;
          const leftCar = w.vehicles.some((v) => isPolice(v) && v.controller === 'none' && !v.driver && Math.hypot(v.pos.x - a.pos.x, v.pos.z - a.pos.z) < 30);
          if (deployed < 0 && leftCar) deployed = t;
          if (arrived >= 0 && deployed >= 0) break;
        }
        check(seated > 0 && vanished === 0, '坐在警车里的警察不会当作多余的步警被回收（' + vanished + '/' + seated + ' 次检查不在）');
        check(arrived >= 0, '警车开到 30 米内' + (arrived >= 0 ? '（' + arrived + ' 秒）' : ''));
        check(deployed >= 0, '警车停下、警察下车步战' + (deployed >= 0 ? '（' + deployed + ' 秒）' : ''));
        check(g.mode === 'playing' && nearest > 9, '步行的玩家没有被警车撞死（最近 ' + nearest.toFixed(1) + ' 米）');
        const cops = w.actors.filter((c) => c.role === 'cop' && !c.vehicle && c.state === 'chase');
        check(cops.length >= 2, '有步警在追击（' + cops.length + ' 名）');
        check(g.police.stars === 3, '被警察看见时星级保持');
        nb.setWanted(0);
        run(1.5);
        check(g.police.stars === 0, '清除通缉');
        check(!w.vehicles.some((v) => isPolice(v) && v.controller === 'none' && !v.driver && (v.throttle > 0 || !v.handbrake)), '留下的警车全部熄火停放');
        check(!w.vehicles.some((v) => isPolice(v) && v.passengers.some((p) => p !== null)), '通缉解除后没有警察还坐在车里');
        // 步警枪法：站着挨打 6 秒不该没命
        nb.newGame();
        nb.setWanted(2);
        run(14);
        check(g.mode === 'playing', '两星通缉下站着的玩家 14 秒内没有被打死（生命 ' + Math.round(g.player.actor.health) + '）');
      });
    },

    missions() {
      withGame('任务链', () => {
        nb.newGame();
        const dex = place('garage-door');
        const lockup = place('lockup');
        // 先在任务外死一次：之后的任务失败不该因此被当成「死亡导致的中止」而不给提示
        w.damageActor(g.player.actor, 9999, { player: false, silent: true });
        run(4.5);
        // 重生扣掉了一成医药费，补回来，后面的奖金数额才对得上
        g.player.money = 250;
        let s = startMission('garage-door');
        check(s.started === 'borrowed-wheels', '走到修车厂开始第一个任务');
        check(s.talked, '回车能跳过开场对白');
        check(s.objective.includes('偷走'), '对白后给出目标：' + s.objective);
        const titleNode = document.getElementById('mission-title');
        check(titleNode.textContent === '借花献佛' && g.hud.titleTimer > 0, '任务开始时显示任务名：' + titleNode.textContent);
        const car = w.vehicles.find((v) => v.controller === 'mission');
        check(!!car && car.spec.id === 'sports', '码头刷新出红色跑车');
        // 把任务车打爆：任务失败、给出提示，回到任务点可以重来
        w.damageVehicle(car, 99999, { player: false, silent: true });
        run(0.2);
        check(m.active === null && !m.completed.has('borrowed-wheels') && document.getElementById('big-main').textContent === 'MISSION FAILED', '任务车被毁：任务失败并提示');
        check(m.objective.includes('离开标记'), '站在标记上不会立刻重新开始：' + m.objective);
        // 走开再回来才能重试
        nb.teleport(dex.x + 10, dex.z);
        run(0.2);
        s = startMission('garage-door');
        check(s.started === 'borrowed-wheels', '回到任务点可以重来');
        const redo = w.vehicles.find((v) => v.controller === 'mission' && !v.wrecked);
        nb.teleport(lockup.x + 1.5, lockup.z + 5);
        run(0.2);
        tap('KeyF');
        run(0.3);
        check(g.player.vehicle === redo && m.objective.includes('开回'), '上车后目标更新为：' + m.objective);
        nb.teleport(dex.x + 4, dex.z + 4);
        run(0.6);
        check(m.completed.has('borrowed-wheels') && g.player.money === 550, '送回跑车：任务通过、奖励 $300');
        check(JSON.parse(localStorage.getItem('neon-bay-save')).completed.includes('borrowed-wheels'), '任务通过后自动存档');
        tap('KeyF');
        run(0.3);
        s = startMission('garage-door');
        check(s.started === 'hot-delivery', '开始第二个任务：限时快递');
        const van = w.vehicles.find((v) => v.controller === 'mission' && v.spec.id === 'van');
        check(!!van, '修车厂刷新出厢式货车');
        nb.teleport(van.pos.x + 2, van.pos.z);
        run(0.2);
        tap('KeyF');
        run(0.3);
        check(g.player.vehicle === van, '坐上厢式货车');
        nb.teleport(lockup.x, lockup.z + 5);
        run(0.6);
        check(m.timer !== null && m.timer > 100, '取到货后开始限时（' + Number(m.timer?.toFixed(0)) + ' 秒）');
        nb.teleport(place('taxiStand').x, place('taxiStand').z);
        run(0.6);
        check(m.completed.has('hot-delivery') && g.player.money === 1000, '限时送达：任务通过、奖励 $450');
        tap('KeyF');
        run(0.3);
        s = startMission('clubSol');
        check(s.started === 'pest-control' && g.player.weapons.pistol.owned, '开始第三个任务：清场，并拿到手枪');
        nb.teleport(place('gangHangout').x, place('gangHangout').z + 1);
        run(0.5);
        const crew = w.actors.filter((x) => x.role === 'gang' && x.gang === '');
        check(crew.length === 4 && m.objective.includes('干掉'), '到达地盘后刷新 4 名帮派成员');
        for (const c of crew) kill(c);
        run(0.4);
        check(m.completed.has('pest-control') && g.player.money === 1700, '清场完成：任务通过、奖励 $700');
        nb.setWanted(0);
        s = startMission('clubSol');
        check(s.started === 'rat-run', '开始第四个任务：捉内鬼');
        const rat = w.vehicles.find((v) => v.fleeing);
        check(!!rat && !!rat.driver, '内鬼开车逃跑');
        const d0 = distanceToPlayer(rat.pos.x, rat.pos.z);
        run(6);
        check(w.vehicles.includes(rat) && distanceToPlayer(rat.pos.x, rat.pos.z) > d0, '逃跑车沿路网越开越远，且不被回收');
        kill(rat.driver);
        run(0.4);
        check(m.completed.has('rat-run') && g.player.money === 3200, '拦下内鬼：任务通过、奖励 $1500');
        s = startMission('clubSol');
        check(s.started === 'last-call' && g.player.weapons.smg.owned, '开始最终任务：最后的通话，并拿到冲锋枪');
        nb.teleport(place('clubCuervo').x, place('clubCuervo').z + 6);
        run(0.5);
        const guards = w.actors.filter((x) => x.role === 'gang' && x.gang === '' && x.alive);
        check(guards.length === 7, '俱乐部外有 7 名对手（' + guards.length + '）');
        for (const c of guards) kill(c);
        run(0.4);
        check(g.police.stars === 4 && m.objective.includes('甩掉'), '得手后被 4 星通缉：' + m.objective);
        nb.setWanted(0);
        run(0.4);
        check(m.completed.size === 5 && g.player.money === 13200, '甩掉警察：最终任务通过、奖励 $10000');
        check(m.available === null, '任务链全部完成');
      });
    },

    respawn() {
      withGame('重生', () => {
        nb.newGame();
        const a = g.player.actor;
        g.player.money = 500;
        w.damageActor(a, 9999, { player: false, silent: true });
        check(g.mode === 'wasted' && g.player.stats.wasted === 1, '生命归零进入 wasted');
        run(4.5);
        const hospital = place('hospital');
        check(g.mode === 'playing' && distanceToPlayer(hospital.x, hospital.z) < 8, '片刻后在医院外重生');
        close(a.health, a.maxHealth, 0.01, '重生时生命回满');
        check(g.player.money === 450, '付了一成现金的医药费');
        check(g.police.stars === 0, '重生后通缉清零');
        nb.setWanted(1);
        let bustedAt = -1;
        for (let t = 0.5; t <= 40; t += 0.5) {
          run(0.5);
          if (g.mode === 'busted') {
            bustedAt = t;
            break;
          }
        }
        check(bustedAt >= 0, '一星通缉下被步警追上逮捕' + (bustedAt >= 0 ? '（' + bustedAt + ' 秒）' : ''));
        run(4.5);
        const station = place('police');
        check(g.mode === 'playing' && distanceToPlayer(station.x, station.z) < 8, '在警察局外被释放');
        check(g.player.stats.busted === 1 && g.player.money === 405, '被捕计入统计并扣一成保释金');

        // 车毁人亡：重生后不能再绑在那堆残骸上，而且医院门口的街道要像刚开局一样热闹
        const id = nb.spawnVehicle('sedan', 0, 5);
        const car = w.vehicles.find((v) => v.id === id);
        nb.teleport(car.pos.x + 2, car.pos.z);
        run(0.1);
        tap('KeyF');
        run(0.3);
        check(g.player.vehicle === car, '上车');
        w.damageVehicle(car, 99999, { player: false, silent: true });
        run(0.1);
        check(g.mode === 'wasted', '车被炸毁时人跟着没命');
        run(4.5);
        check(g.mode === 'playing' && g.player.vehicle === null, '重生后不再绑在残骸上');
        const from = a.pos.clone();
        nb.key('KeyW', true);
        run(0.6);
        nb.key('KeyW', false);
        run(0.2);
        check(a.pos.distanceTo(from) > 2, '重生后可以走动（走了 ' + a.pos.distanceTo(from).toFixed(1) + ' 米）');
        check(g.player.money === 365, '车毁人亡同样付一成医药费（$' + g.player.money + '）');
        check(w.vehicles.filter((v) => v.controller === 'traffic').length >= 20, '医院外的街道已经重新填满（' + w.vehicles.filter((v) => v.controller === 'traffic').length + ' 辆车在行驶）');
        check(w.actors.filter((x) => x.role === 'ped' && !x.vehicle).length >= 25, '医院外人行道上有行人（' + w.actors.filter((x) => x.role === 'ped' && !x.vehicle).length + ' 个）');
      });
    },

    activities() {
      withGame('武器店、喷漆店、安全屋', () => {
        nb.newGame();
        const a = g.player.actor;
        g.player.money = 2000;
        const shop = place('gunshop-midtown');
        nb.teleport(shop.x, shop.z);
        run(0.3);
        check(String(g.prompt()).includes('进店'), '武器店门口给出提示');
        tap('KeyE');
        run(0.1);
        check(g.mode === 'shop' && g.activities.shopOpen, '按 E 打开武器店');
        const buttons = () => Array.from(document.querySelectorAll('#shop-list button'));
        buttons()[0].click();
        run(0.05);
        check(g.player.weapons.pistol.owned && g.player.money === 1680, '买到手枪（$320）');
        buttons()[buttons().length - 1].click();
        run(0.05);
        check(a.armor === 100 && g.player.money === 1180, '买到护甲（$500）');
        document.querySelector('#shop-close').click();
        run(0.1);
        check(g.mode === 'playing', '点「离开」回到游戏');

        const id = nb.spawnVehicle('sedan', 0, 5);
        const car = w.vehicles.find((v) => v.id === id);
        nb.teleport(car.pos.x + 2, car.pos.z);
        run(0.1);
        tap('KeyF');
        run(0.3);
        check(g.player.vehicle === car, '上车');
        nb.setWanted(2);
        w.damageVehicle(car, 40, { player: false, silent: true });
        const spray = place('spray-midtown');
        nb.teleport(spray.x, spray.z);
        run(0.3);
        check(String(g.prompt()).includes('喷漆'), '喷漆店门口给出提示');
        tap('KeyE');
        run(0.3);
        check(g.police.stars === 0 && car.health === car.spec.health && g.player.money === 1080, '喷漆：修好车、消除通缉、扣 $100');
        tap('KeyF');
        run(0.3);
        check(g.player.vehicle === null && car.handbrake, '下车后车停住不动');

        a.health = 40;
        const hour = g.dayNight.hour;
        const home = place('safehouse');
        nb.teleport(home.x, home.z);
        run(0.3);
        tap('KeyE');
        run(0.1);
        close(a.health, a.maxHealth, 0.01, '安全屋里生命回满');
        close(((g.dayNight.hour - hour) % 24 + 24) % 24, 6, 0.01, '时间前进 6 小时');
        const save = JSON.parse(localStorage.getItem('neon-bay-save'));
        check(!!save && save.money === 1080, '写入存档');
      });
    },

    menus() {
      withGame('菜单与存读档', () => {
        nb.newGame();
        const keyEvent = (code) => window.dispatchEvent(new KeyboardEvent('keydown', { code }));
        tap('Escape');
        run(0.1);
        check(g.mode === 'paused', 'Esc 暂停');
        keyEvent('Escape');
        run(0.1);
        check(g.mode === 'playing', '再按 Esc 继续');
        tap('KeyM');
        run(0.1);
        check(g.mode === 'map', 'M 打开全图');
        keyEvent('Escape');
        run(0.1);
        check(g.mode === 'playing', 'Esc 关闭全图');
        tap('Escape');
        run(0.1);
        keyEvent('Slash');
        run(0.1);
        check(g.mode === 'help', '暂停时可以打开帮助');
        keyEvent('Escape');
        run(0.1);
        check(g.mode === 'paused', '关闭帮助回到暂停');
        keyEvent('Escape');
        run(0.1);
        check(g.mode === 'playing', '继续游戏');
        g.player.money = 777;
        g.player.giveWeapon('smg', 30);
        g.player.stats.kills = 3;
        g.player.stats.wasted = 2;
        const hour = g.dayNight.hour;
        // 找回来过的包裹：读档后不应该再出现
        const collected = w.pickups.find((p) => p.kind === 'package' && p.active);
        g.player.collectedPackages.add(collected.id);
        collected.active = false;
        tap('F5');
        run(0.1);
        const save = JSON.parse(localStorage.getItem('neon-bay-save'));
        check(!!save && save.money === 777 && save.weapons.smg.owned, 'F5 快速存档');
        // 「回到标题」要点两次：第一次只是亮出警告
        tap('Escape');
        run(0.1);
        const quitButton = document.getElementById('btn-quit');
        quitButton.click();
        check(g.mode === 'paused' && quitButton.textContent.includes('再点一次'), '「回到标题」先要求确认');
        quitButton.click();
        run(0.3);
        check(g.mode === 'title' && w.player === null, '回到标题画面时街道照常运转（' + w.vehicles.filter((v) => v.controller === 'traffic').length + ' 辆车在行驶）');
        g.player.money = 1;
        g.continueGame();
        run(0.3);
        check(g.mode === 'playing' && g.player.money === 777 && g.player.weapon === 'smg', '继续游戏读回金钱与武器');
        close(g.dayNight.hour, hour, 0.05, '读回存档时的游戏时间');
        check(g.player.stats.kills === 3 && g.player.stats.wasted === 2, '读回统计');
        const again = w.pickups.find((p) => p.id === collected.id);
        check(!again || !again.active, '找过的包裹不会重新出现');
        g.player.stats.kills = 9;
        g.enterTitle();
        g.newGame();
        run(0.3);
        check(g.player.money === 250 && g.player.weapon === 'fist' && g.player.stats.kills === 0 && g.player.stats.wasted === 0, '新游戏从头开始：金钱、武器与统计都归零');
      });
    },

    carJack() {
      withGame('抢车', () => {
        nb.newGame();
        const victim = w.vehicles.find((v) => v.controller === 'traffic' && !!v.driver && v.spec.id !== 'bus');
        check(!!victim, '街上有载着司机的车');
        const driver = victim.driver;
        const heat = g.police.heat;
        victim.vel.set(0, 0, 0);
        victim.speed = 0;
        nb.teleport(victim.pos.x + 1.6, victim.pos.z);
        run(1 / 60);
        tap('KeyF');
        run(0.4);
        check(g.player.vehicle === victim && victim.driver === g.player.actor, '把司机拽下来、自己坐进驾驶位');
        check(driver.vehicle === null && driver.alive, '司机被拽下车但没有死');
        check(g.police.heat > heat && g.player.stats.carsJacked === 1, '抢车计入热度与统计');
      });
    },

    vehicles() {
      withGame('载具损毁', () => {
        nb.newGame();
        const id = nb.spawnVehicle('sedan', 8, 0);
        const car = w.vehicles.find((v) => v.id === id);
        const ped = w.actors.find((x) => x.role === 'ped' && !x.vehicle);
        ped.pos.set(car.pos.x + 3, w.groundAt(car.pos.x + 3, car.pos.z), car.pos.z);
        ped.state = 'down';
        ped.stateTime = 0;
        let explosions = 0;
        const emit = w.emitFx.bind(w);
        w.emitFx = (...event) => {
          if (event[0] === 'explosion') explosions++;
          return emit(...event);
        };
        w.damageVehicle(car, 99999, { player: true });
        w.emitFx = emit;
        check(car.wrecked && car.exploded && explosions === 1, '载具被打爆');
        check(!ped.alive || ped.health < ped.maxHealth, '爆炸波及旁边的行人');
        check(g.city.collision.boxes.length > 2000, '树干有碰撞体（静态碰撞盒 ' + g.city.collision.boxes.length + ' 个）');
        run(50);
        check(!w.vehicles.includes(car), '残骸在 45 秒后回收');
      });
    },

    traffic() {
      withGame('街道', () => {
        nb.newGame();
        run(30);
        // 只看步行的行人：坐在车里的司机随车流等灯，不算卡住
        const peds = w.actors.filter((x) => x.role === 'ped' && !x.vehicle);
        const before = new Map(peds.map((x) => [x, [x.pos.x, x.pos.z]]));
        run(4);
        const stuck = peds.filter((x) => x.state !== 'wait' && Math.hypot(x.pos.x - before.get(x)[0], x.pos.z - before.get(x)[1]) < 1.5).length;
        check(stuck <= Math.max(3, peds.length * 0.1), '行人没有成片卡住（' + stuck + '/' + peds.length + ' 在 4 秒内没动）');
        const traffic = w.vehicles.filter((v) => v.controller === 'traffic');
        const jammed = traffic.filter((v) => Math.abs(v.speed) < 0.5 && (v.throttle > 0.5 || v.brake > 0.5)).length;
        check(traffic.length >= 20 && jammed <= 6, '车流在动（' + traffic.length + ' 辆，' + jammed + ' 辆停着）');
        check(!w.vehicles.some((v) => Number.isNaN(v.pos.x) || Number.isNaN(v.pos.z)), '没有车辆的坐标变成 NaN');
        check(!w.actors.some((x) => Number.isNaN(x.pos.x) || Number.isNaN(x.pos.z)), '没有角色的坐标变成 NaN');
        check(w.vehicles.length <= 150, '车辆总数有上限（' + w.vehicles.length + '）');

        // 在一个行人正前方横一辆停着的车：他要从旁边绕过去，不能顶着车一直不动
        let walker = null;
        let blocker = null;
        for (const ped of peds) {
          if (ped.state !== 'walk' || ped.vehicle) continue;
          const node = g.city.pedGraph.nodes[ped.node];
          const dx = node.x - ped.pos.x;
          const dz = node.z - ped.pos.z;
          const length = Math.hypot(dx, dz);
          if (length < 14) continue;
          const nx = dx / length;
          const nz = dz / length;
          const x = ped.pos.x + nx * 2.4;
          const z = ped.pos.z + nz * 2.4;
          if (w.isBlocked(x, w.groundAt(x, z), z, 3)) continue;
          // 车身横在行人的去路上：车头指向行人的右侧
          blocker = w.spawnVehicle('sedan', x, z, Math.atan2(nz, -nx));
          walker = ped;
          break;
        }
        if (walker) {
          const start = [walker.pos.x, walker.pos.z];
          let passed = -1;
          for (let t = 0.5; t <= 10; t += 0.5) {
            run(0.5);
            if (Math.hypot(walker.pos.x - start[0], walker.pos.z - start[1]) > 5) {
              passed = t;
              break;
            }
          }
          const travelled = Math.hypot(walker.pos.x - start[0], walker.pos.z - start[1]);
          check(passed >= 0, '行人绕得开横在路上的车' + (passed >= 0 ? '（' + passed + ' 秒走出 5 米）' : '（10 秒只走了 ' + travelled.toFixed(1) + ' 米，状态 ' + walker.state + '）'));
          check(Math.abs(blocker.speed) < 0.5 && blocker.controller === 'none', '挡路的车没有被行人推动');
        } else check(false, '找到可以挡路的行人');
      });
    },

    perf() {
      withGame('仿真耗时', () => {
        nb.newGame();
        run(3);
        const start = performance.now();
        for (let i = 0; i < 600; i++) {
          g.step(1 / 60);
          w.endFrame();
          g.input.endFrame();
        }
        const ms = (performance.now() - start) / 600;
        log('  info 仿真一步平均 ' + ms.toFixed(2) + ' ms（' + w.vehicles.length + ' 辆车，' + w.actors.length + ' 个角色）');
        check(ms < 8, '仿真一步不超过 8 ms');
      });
    },
  };

  api.all = () => {
    for (const name of Object.keys(api)) if (name !== 'all' && name !== 'report') api[name]();
    return api.report();
  };

  window.__nbTest = api;
})();
