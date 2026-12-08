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

  /**
   * 「通缉升级后的增援」的正文。这个场景让玩家一直坐在停着的车里：按规则，坐在停下的车里被警察贴身一会儿就被捕，
   * 被捕之后后面的断言全都落空。这里测的是增援，所以正文跑的时候把「被捕」挡掉（onBusted 是 Game 挂在 World 上的回调），跑完再挂回去
   */
  const reinforcementsBody = () => {
    const onBusted = w.onBusted;
    w.onBusted = () => {};
    try {
      nb.newGame();
      run(1);
      const police = g.police;
      const view = g.renderer.helicopter;
      const a = g.player.actor;
      /**
       * 每半秒把星级续一次：没有警察看得见玩家时，过十几秒星星就开始往下掉。玩家站着挨枪子，顺手回满生命；
       * 车也一直是好的——停着的车挨二十几秒顶撞就会被撞坏，这里测的是增援，不是玩家能在车里活多久
       */
      const hold = (stars, seconds) => {
        for (let t = 0; t < seconds; t += 0.5) {
          nb.setWanted(stars);
          a.health = a.maxHealth;
          if (g.player.vehicle) g.player.vehicle.health = g.player.vehicle.spec.health;
          run(0.5);
        }
      };
      // 旋翼声的音量要过一会儿才爬上去，这里只确认游戏每帧把直升机的位置交给了音频
      let rotorAt = null;
      const setRotor = g.audio.setRotor.bind(g.audio);
      g.audio.setRotor = (x, z, lx, lz, yaw) => {
        rotorAt = x === null ? null : [x, z];
        return setRotor(x, z, lx, lz, yaw);
      };
      g.draw(1 / 60);
      check(police.helicopter === null && !view.group.visible && g.renderer.searchlight.intensity === 0 && rotorAt === null, '没有通缉时没有直升机：不画、探照灯关着、没有旋翼声');

      // 三星：在前方的直路上设路障。车停在南北向的主干道上，车头朝北
      const car = w.spawnVehicle('sports', -79.25, -60, 0);
      nb.teleport(car.pos.x + 2.2, car.pos.z);
      run(0.2);
      tap('KeyF');
      run(0.3);
      check(g.player.vehicle === car, '坐上路边的跑车');
      nb.setWanted(3);
      nb.key('KeyW', true);
      let blockAt = -1;
      for (let t = 0; t < 4; t += 1 / 60) {
        run(1 / 60);
        if (police.roadblock) {
          blockAt = t;
          break;
        }
      }
      nb.key('KeyW', false);
      run(0.1);
      const block = police.roadblock;
      if (!block) {
        check(false, '三星开车后 4 秒内没有设路障');
        return;
      }
      const ahead = Math.hypot(block.x - car.pos.x, block.z - car.pos.z);
      check(ahead > 85 && ahead < 125 && block.z < car.pos.z, `三星开车后 ${blockAt.toFixed(1)} 秒在前方 ${ahead.toFixed(0)} 米设下路障`);
      check(block.vehicles.length === 2 && block.vehicles.every((v) => v.handbrake && v.siren), '路障是两辆拉着警笛的警车');
      check(block.cops.length >= 1 && block.cops.every((cop) => cop.alive && !cop.vehicle), '路障后面有步警守着');

      // 步警守在车后：玩家停在远处不动，开近了才冲上来
      const posts = block.cops.map((cop) => [cop.pos.x, cop.pos.z]);
      nb.teleport(block.x, block.z + 40);
      hold(3, 3);
      const held = block.cops.map((cop, i) => Math.hypot(cop.pos.x - posts[i][0], cop.pos.z - posts[i][1]));
      check(police.roadblock === block && held.every((moved) => moved < 0.1), `玩家停在 40 米外：步警守在原地（挪动 ${held.map((moved) => moved.toFixed(2)).join('、')} 米）`);
      nb.teleport(block.x, block.z + 22);
      hold(3, 2.5);
      const engaged = block.cops.map((cop, i) => Math.hypot(cop.pos.x - posts[i][0], cop.pos.z - posts[i][1]));
      // 要绕过横在路上的两辆警车，个别人会在车后被挡一下，所以只要求都离开了岗位、至少一人冲出去
      check(engaged.every((moved) => moved > 1) && engaged.some((moved) => moved > 5) && police.posts.size === 0, `开到 22 米内：步警冲上来（离开岗位 ${engaged.map((moved) => moved.toFixed(1)).join('、')} 米）`);
      nb.setWanted(2);
      run(0.3);
      check(police.roadblock === null && police.posts.size === 0, '降到三星以下：路障撤掉');
      // 挪远一点再接着测，免得追上来的警察把车顶得到处跑
      nb.teleport(-79.25, -60);
      car.vel.set(0, 0, 0);
      for (const vehicle of [...w.vehicles]) if (vehicle !== car && vehicle.controller === 'police') vehicle.remove = true;
      for (const cop of w.actors) if (cop.role === 'cop') cop.remove = true;
      run(0.3);

      // 四星：直升机
      nb.setTime(22);
      nb.setWanted(4);
      run(1);
      const spawned = police.helicopter;
      check(!!spawned && Math.hypot(spawned.x - a.pos.x, spawned.z - a.pos.z) > 150, spawned ? '四星：直升机从视野外进场' : '四星之后没有直升机');
      hold(4, 9);
      const heli = police.helicopter;
      const horizontal = heli ? Math.hypot(heli.x - a.pos.x, heli.z - a.pos.z) : -1;
      const above = heli ? heli.y - a.pos.y : -1;
      check(horizontal >= 0 && horizontal < 10 && above > 35 && above < 45, heli ? `飞到玩家上空盘旋（水平 ${horizontal.toFixed(1)} 米，高出 ${above.toFixed(0)} 米）` : '直升机飞走了');
      check(!!heli && Math.hypot(heli.lightX - a.pos.x, heli.lightZ - a.pos.z) < 1.5, '探照灯照着玩家');
      nb.setCamera(Math.atan2(-(heli.x - a.pos.x), -(heli.z - a.pos.z)), 0.6);
      g.draw(1 / 60);
      check(view.group.visible && g.renderer.searchlight.intensity > 0, '画面上画出直升机，夜里探照灯亮着（强度 ' + Number(g.renderer.searchlight.intensity.toFixed(0)) + '）');
      check(!!rotorAt && Math.hypot(rotorAt[0] - heli.x, rotorAt[1] - heli.z) < 0.01, '旋翼声跟着直升机的位置');
      check(g.collectBlips().filter((blip) => Math.hypot(blip.x - heli.x, blip.z - heli.z) < 1).length === 1, '雷达上标出直升机');
      // 这段时间里警车还在往停着的玩家车上撞：数一数撞了几下
      let rams = 0;
      const emitFx = w.emitFx;
      w.emitFx = (kind, x, y, z, ...rest) => {
        if (kind === 'crash' && Math.hypot(x - car.pos.x, z - car.pos.z) < 6) rams++;
        return emitFx.call(w, kind, x, y, z, ...rest);
      };
      nb.setWanted(0);
      run(6.5);
      delete w.emitFx;
      g.draw(1 / 60);
      check(police.helicopter === null && !view.group.visible && g.renderer.searchlight.intensity === 0 && rotorAt === null, '解除通缉：直升机飞走，画面与声音都收掉');
      check(police.heat === 0 && police.stars === 0 && g.mode === 'playing', `通缉解除后警车又顶了玩家的车 ${rams} 下：停在原地挨撞不再涨回星级`);

      // 五星：特警防暴车
      nb.setWanted(5);
      let vanSeen = false;
      let deployedAt = -1;
      let firstVan = null;
      let replaced = false;
      for (let t = 0; t < 60 && deployedAt < 0; t += 0.5) {
        hold(5, 0.5);
        const van = police.swatVan;
        if (van) {
          if (!firstVan) firstVan = van;
          else if (van !== firstVan) replaced = true;
          vanSeen = van.spec.id === 'swat' && van.passengers.filter(Boolean).length === 4;
        }
        if (vanSeen && !van) deployedAt = t;
      }
      check(vanSeen, '五星：特警防暴车出动，车里四名特警');
      check(!replaced, '警车满员时也不会把赶路中的特警车当成多余的收走');
      const swat = w.actors.filter((cop) => cop.role === 'cop' && cop.alive && !cop.vehicle && cop.maxHealth >= 220);
      check(deployedAt >= 0 && swat.length >= 4, deployedAt >= 0 ? `特警车追到跟前后停下，四名特警下车（第 ${deployedAt.toFixed(1)} 秒，离玩家 ${swat.map((cop) => Math.hypot(cop.pos.x - a.pos.x, cop.pos.z - a.pos.z).toFixed(0)).join('、')} 米）` : '60 秒内特警车没有卸人');
      hold(5, 4);
      check(police.swatVan === null, '特警下车之后不会立刻再来一辆');
      hold(5, 13);
      check(police.swatVan !== null && police.swatVan !== firstVan && police.swatVan.passengers.filter(Boolean).length === 4, '隔了十几秒，下一辆特警车出动');
      // 通缉解除：赶路中的特警车收队；再上五星还会来
      nb.setWanted(0);
      run(2);
      check(police.swatVan === null && !w.vehicles.some((v) => v.spec.id === 'swat' && v.controller === 'police'), '通缉解除：赶路中的特警车收队');
      hold(5, 15);
      check(police.swatVan !== null, '再上五星：特警车还会来');
      nb.setWanted(0);
      run(1);
      g.enterTitle();
      g.draw(1 / 60);
      check(police.helicopter === null && police.roadblock === null && police.swatVan === null && police.posts.size === 0, '回到标题：增援全部清空');
    } finally {
      w.onBusted = onBusted;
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
        // 黑场要等真实的动画帧才开始淡出，只推进仿真的 run() 不会让它变化
        check(document.getElementById('fade').style.opacity === '1', '开局先切到黑场');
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
          // 这里等的是警车开到跟前，不是玩家能站多久：步警已经在近处开枪了，生命续着（站着的玩家能挨多久另外单独测）
          a.health = a.maxHealth;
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
        // 屏幕上的文字是在 draw() 的末尾写的，读之前画一帧；倒计时这一行在样式表里默认隐藏，要看计算后的样式
        g.draw(1 / 60);
        const timerNode = document.getElementById('timer');
        check(getComputedStyle(timerNode).display !== 'none' && timerNode.getBoundingClientRect().height > 0, '屏幕上显示倒计时：' + timerNode.textContent);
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
        run(0.3);

        s = startMission('clubSol');
        check(s.started === 'bank-job', '开始第四个任务：银行大劫案');
        const getaway = w.vehicles.find((v) => v.controller === 'mission' && v.spec.id === 'sedan');
        check(!!getaway, '俱乐部门口停着接应用的黑色轿车');
        nb.teleport(getaway.pos.x + 2.2, getaway.pos.z);
        run(0.2);
        tap('KeyF');
        run(0.3);
        check(g.player.vehicle === getaway, '坐上接应的车');
        const bank = place('bank');
        nb.teleport(bank.x, bank.z + 3);
        run(0.5);
        check(g.police.stars === 3 && m.objective.includes('等同伙'), '停到银行门口：警铃响到 3 星，等同伙出来' + '：' + m.objective);
        check(m.blips.length === 2, '雷达上标出两个同伙（' + m.blips.length + ' 个）');
        let boardedAt = -1;
        for (let t = 0.5; t <= 15; t += 0.5) {
          run(0.5);
          if (getaway.passengers.slice(1).filter(Boolean).length === 2) {
            boardedAt = t;
            break;
          }
        }
        check(boardedAt >= 0, '同伙从银行跑到车上坐下' + (boardedAt >= 0 ? '（' + boardedAt + ' 秒）' : ''));
        check(m.objective.includes('甩掉'), '两人上车后目标变为甩掉通缉：' + m.objective);
        nb.setWanted(0);
        run(0.4);
        nb.teleport(lockup.x, lockup.z + 5);
        run(0.6);
        check(m.completed.has('bank-job') && g.player.money === 4200, '开回仓库：任务通过、奖励 $2500');
        check(getaway.passengers.slice(1).every((p) => p === null), '任务结束后同伙下车散场');
        tap('KeyF');
        run(0.3);

        s = startMission('clubSol');
        check(s.started === 'rat-run', '开始第五个任务：捉内鬼');
        const rat = w.vehicles.find((v) => v.fleeing);
        check(!!rat && !!rat.driver, '内鬼开车逃跑');
        const d0 = distanceToPlayer(rat.pos.x, rat.pos.z);
        run(6);
        check(w.vehicles.includes(rat) && distanceToPlayer(rat.pos.x, rat.pos.z) > d0, '逃跑车沿路网越开越远，且不被回收');
        kill(rat.driver);
        run(0.4);
        check(m.completed.has('rat-run') && g.player.money === 5700, '拦下内鬼：任务通过、奖励 $1500');

        s = startMission('clubSol');
        check(s.started === 'port-raid', '开始第六个任务：港口突袭');
        nb.teleport(-30, 324);
        run(0.5);
        const keepers = w.actors.filter((x) => x.role === 'gang' && x.gang === '' && x.alive);
        check(keepers.length === 8 && m.objective.includes('消灭'), '到达堆场：刷新 8 名看守（' + keepers.length + ' 个）');
        const truck = w.vehicles.find((v) => v.controller === 'mission' && v.spec.id === 'pickup');
        check(!!truck, '堆场里停着运载军火的皮卡');
        for (const c of keepers) kill(c);
        run(0.4);
        nb.teleport(truck.pos.x + 2.2, truck.pos.z);
        run(0.2);
        tap('KeyF');
        run(0.3);
        check(g.player.vehicle === truck && g.police.stars === 3 && m.objective.includes('甩开'), '抢到皮卡：3 星通缉，目标变为甩开追兵：' + m.objective);
        nb.setWanted(0);
        run(0.4);
        nb.teleport(dex.x + 4, dex.z + 4);
        run(0.6);
        check(m.completed.has('port-raid') && g.player.money === 8700 && g.player.weapons.rifle.owned, '送回修车厂：任务通过、奖励 $3000，拿到步枪');
        tap('KeyF');
        run(0.3);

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
        check(m.completed.size === 7 && g.player.money === 18700, '甩掉警察：最终任务通过、奖励 $10000');
        check(m.available === null, '任务链全部完成');
      });
    },

    sideActivities() {
      withGame('支线活动', () => {
        const side = g.activities.side;
        // 屏幕上的文字是在 draw() 的末尾写的，只推进仿真的 run() 不会更新：读之前画一帧
        const screen = () => {
          g.draw(1 / 60);
          return { objective: document.getElementById('objective').textContent, timer: document.getElementById('timer') };
        };
        nb.newGame();
        run(2);

        // 出租车任务：连续接送五单。乘客在几百米外等车，不能被行人系统回收
        const money0 = g.player.money;
        const taxiId = nb.spawnVehicle('taxi', 0, 3);
        const taxi = w.vehicles.find((v) => v.id === taxiId);
        nb.teleport(taxi.pos.x + 2.2, taxi.pos.z);
        run(0.2);
        tap('KeyF');
        run(0.3);
        check(g.player.vehicle === taxi && g.activities.prompt().includes('出租车任务'), '坐上出租车后提示可以开始出租车任务');
        tap('KeyE');
        run(1.5);
        check(!!side.fare && w.actors.includes(side.fare?.passenger), '开始出租车任务：远处有乘客在等车，没有被回收');
        // 读计算后的样式与实际尺寸：样式表里这一行默认是隐藏的，只看内联样式会被骗过
        const timerShown = () => {
          const timer = document.getElementById('timer');
          const style = getComputedStyle(timer);
          return style.display !== 'none' && style.visibility !== 'hidden' && timer.getBoundingClientRect().height > 0;
        };
        const first = screen();
        check(first.objective.includes('去接乘客'), '目标文字显示在屏幕上：' + first.objective);
        check(timerShown() && /^\d+:\d\d$/.test(first.timer.textContent), '显示倒计时：' + first.timer.textContent);
        const boarding = [];
        for (let n = 0; n < 5 && side.fare; n++) {
          const passenger = side.fare.passenger;
          nb.teleport(passenger.pos.x + 4, passenger.pos.z);
          let at = -1;
          for (let t = 0.5; t <= 12; t += 0.5) {
            run(0.5);
            if (passenger.vehicle === taxi) {
              at = t;
              break;
            }
          }
          if (at < 0) break;
          boarding.push(at);
          const drop = side.fare;
          if (!drop || drop.stage !== 'dropoff') break;
          nb.teleport(drop.x + 4, drop.z);
          run(0.6);
          if (passenger.vehicle) break;
        }
        check(side.fare === null && boarding.length === 5, '连续五单：乘客上车、到目的地下车（上车用时 ' + boarding.join('、') + ' 秒）');
        check(g.player.money > money0 + 400, '车费与整轮奖金到账：$' + money0 + ' → $' + g.player.money);
        check(document.getElementById('big-main').textContent === '出租车任务', '整轮完成时显示大字：' + document.getElementById('big-main').textContent);
        tap('KeyE');
        run(0.3);
        check(!!side.fare, '可以再次开始出租车任务');
        tap('KeyF');
        run(0.3);
        check(side.fare === null && !screen().objective.includes('出租车'), '中途下车：出租车任务结束，目标文字撤掉');

        // 暴走挑战：成功一次，再超时失败一次
        const spot = side.spots[0];
        nb.teleport(spot.x, spot.z);
        run(0.3);
        check(g.activities.prompt().includes('暴走挑战'), '帮派地盘上提示可以开始暴走挑战');
        check(side.blips.filter((b) => b.color === '#ff7a3c').length === 3, '三处暴走挑战都标在雷达上');
        tap('KeyE');
        run(0.3);
        check(!!side.rampage && g.player.weapon === 'smg', '开始暴走挑战：拿到并端起冲锋枪');
        const rage = screen();
        check(rage.objective.includes('干掉 12 名'), '目标文字：' + rage.objective);
        check(timerShown() && /^\d+:\d\d$/.test(rage.timer.textContent), '显示倒计时：' + rage.timer.textContent);
        run(4);
        check(side.rampage.spawned.filter((a) => a.alive).length >= 2, '对手不断出现（' + side.rampage.spawned.length + ' 个）');
        let before = g.player.money;
        let guard = 0;
        while (side.rampage && guard++ < 60) {
          g.player.actor.health = g.player.actor.maxHealth;
          nb.setWanted(0);
          for (const member of [...side.rampage.spawned]) if (member.alive) kill(member);
          run(0.5);
        }
        check(!side.rampage && side.rampageDone.has(0), '消灭足够多的对手：挑战完成');
        check(g.player.money === before + 600, '奖金到账：$' + before + ' → $' + g.player.money);
        check(document.getElementById('big-main').textContent === '暴走挑战', '完成时显示大字：' + document.getElementById('big-main').textContent);
        check(side.blips.filter((b) => b.color === '#ff7a3c').length === 2, '做过的地点不再标出');
        nb.setWanted(0);
        const second = side.spots[1];
        nb.teleport(second.x, second.z);
        run(0.3);
        tap('KeyE');
        run(0.3);
        check(!!side.rampage && g.player.weapon === 'shotgun', '第二处暴走挑战：霰弹枪');
        for (let i = 0; i < 170 && side.rampage; i++) {
          g.player.actor.health = g.player.actor.maxHealth;
          nb.setWanted(0);
          run(0.5);
        }
        check(!side.rampage && !side.rampageDone.has(1), '时间到了：挑战失败，这一处可以重来');
        for (const member of w.actors.filter((x) => x.role === 'gang' && x.gang === '')) member.remove = true;
        run(0.2);

        // 特技坡道：从南边冲上公园里那条坡道，飞过湖面
        nb.newGame();
        run(1);
        const ramp = g.city.ramps.find((r) => r.id === 1);
        const car = w.spawnVehicle('sports', ramp.x, ramp.z + 45, 0);
        nb.teleport(car.pos.x + 2.2, car.pos.z);
        run(0.2);
        tap('KeyF');
        run(0.3);
        check(g.player.vehicle === car, '在坡道正南 45 米坐上车');
        nb.key('KeyW', true);
        let airtime = 0;
        let flying = false;
        for (let i = 0; i < 60 * 9; i++) {
          run(1 / 60);
          if (car.airborne) {
            airtime += 1 / 60;
            flying = true;
          } else if (flying) break;
        }
        nb.key('KeyW', false);
        run(0.2);
        check(flying && airtime > 0.45, '冲出坡道顶端、飞越湖面（腾空 ' + airtime.toFixed(2) + ' 秒）');
        check(!car.inWater && !car.wrecked, '落在对岸，车还能开');
        check(side.stuntDone.has(1) && g.player.money === 550, '落地后记为完成这条坡道，首次飞跃有奖励 $300');
        // 坡道一落地就自动存档；读档后做过的记录还在
        const saved = JSON.parse(localStorage.getItem('neon-bay-save'));
        check(saved && saved.stunts.includes(1) && saved.rampages.length === 0, '做过的坡道写进了存档：' + JSON.stringify({ rampages: saved && saved.rampages, stunts: saved && saved.stunts }));
        g.enterTitle();
        g.continueGame();
        run(0.5);
        check(g.mode === 'playing' && side.stuntDone.has(1) && g.player.money === 550, '读档后做过的坡道还在');
        g.enterTitle();
      });
    },

    settings() {
      withGame('设置与路径点', () => {
        nb.newGame();
        run(0.5);
        const keyEvent = (code) => window.dispatchEvent(new KeyboardEvent('keydown', { code }));
        const id = (name) => document.getElementById(name);
        const stored = () => JSON.parse(localStorage.getItem('neon-bay-settings') || '{}');
        const original = { ...g.settings };
        const drag = (key, value) => {
          const slider = id('set-' + key);
          slider.value = String(value);
          slider.dispatchEvent(new Event('input'));
        };
        // 改过的设置要复原：灵敏度、反转留在那里，后面场景里走位与视角的断言就不准了
        const restore = () => {
          drag('sensitivity', original.sensitivity);
          drag('volumeSfx', original.volumeSfx);
          if (g.player.camera.invertY !== original.invertY) id('btn-set-invert').click();
        };

        try {
          tap('Escape');
          run(0.1);
          id('btn-pause-settings').click();
          check(g.mode === 'settings' && id('settings').classList.contains('on') && !id('pause').classList.contains('on'), '暂停菜单里打开设置，暂停面板收起');
          drag('sensitivity', 1.5);
          check(g.settings.sensitivity === 1.5 && g.player.camera.sensitivity === 1.5 && stored().sensitivity === 1.5, '灵敏度：拖动滑杆立刻生效，并存进浏览器');
          check(id('out-sensitivity').textContent !== '', '滑杆旁边显示当前数值：' + id('out-sensitivity').textContent);
          drag('volumeSfx', 0.5);
          check(g.settings.volumeSfx === 0.5 && stored().volumeSfx === 0.5, '音效音量：' + id('out-volumeSfx').textContent);
          id('btn-set-invert').click();
          check(g.player.camera.invertY === true && id('btn-set-invert').textContent === '开', 'Y 轴反转：开关立刻生效');
          keyEvent('Escape');
          check(g.mode === 'paused' && id('pause').classList.contains('on'), 'Esc 关闭设置，回到暂停菜单');
          keyEvent('Escape');
          run(0.2);
          check(g.mode === 'playing', '继续游戏');
        } finally {
          restore();
        }

        // 路径点与沿路网算出来的路线
        g.setWaypoint(-40.5, -82.8);
        check(!!g.waypoint && g.route.length >= 3, '设路径点之后沿路网算出路线（' + g.route.length + ' 个点）');
        let backtracks = 0;
        for (let i = 2; i < g.route.length; i++) {
          const [ax, az] = g.route[i - 2];
          const [bx, bz] = g.route[i - 1];
          const [cx, cz] = g.route[i];
          if ((bx - ax) * (cx - bx) + (bz - az) * (cz - bz) < -0.5 * Math.hypot(bx - ax, bz - az) * Math.hypot(cx - bx, cz - bz)) backtracks++;
        }
        check(backtracks === 0, '路线没有往回折的路段');
        g.draw(1 / 60);
        check(id('btn-clear-waypoint').style.display !== 'none', '出现「清除路径点」按钮');
        g.setWaypoint(-40, -83);
        check(g.waypoint === null && g.route.length === 0, '在路径点旁边再设一次是取消');
        g.setWaypoint(-40.5, -82.8);
        id('btn-clear-waypoint').click();
        check(g.waypoint === null && id('btn-clear-waypoint').style.display === 'none', '「清除路径点」按钮');

        // 全图上点一下
        tap('KeyM');
        run(0.1);
        g.draw(1 / 60);
        const canvas = id('mapcanvas');
        const rect = canvas.getBoundingClientRect();
        const click = (fx, fy) => canvas.dispatchEvent(new MouseEvent('click', { clientX: rect.left + rect.width * fx, clientY: rect.top + rect.height * fy, bubbles: true }));
        check(g.mode === 'map' && rect.width > 100, 'M 打开全图');
        click(0.7, 0.5);
        const picked = g.waypoint;
        check(!!picked && Number.isFinite(picked.x) && g.route.length >= 2, '点全图设路径点：(' + Math.round(picked && picked.x) + ', ' + Math.round(picked && picked.z) + '）');
        click(0.7, 0.5);
        check(g.waypoint === null, '在同一个地方再点一次是取消');
        click(0.3, 0.3);
        check(!!picked && !!g.waypoint && Math.hypot(g.waypoint.x - picked.x, g.waypoint.z - picked.z) > 25, '点别处是换一个路径点');
        keyEvent('Escape');
        run(0.1);
        check(g.mode === 'playing' && !!g.waypoint, '关掉全图后路径点还在');

        // 走到跟前自动清除：挑离安全屋最近的一个路口，那里一定站得下人
        const home = place('safehouse');
        let node = null;
        for (const candidate of g.city.roadNetwork.nodes) {
          const distance = Math.hypot(candidate.x - home.x, candidate.z - home.z);
          if (distance > 30 && distance < 120 && (!node || distance < Math.hypot(node.x - home.x, node.z - home.z))) node = candidate;
        }
        g.setWaypoint(node.x, node.z);
        check(!!node && !!g.waypoint && Math.hypot(g.route[g.route.length - 1][0] - node.x, g.route[g.route.length - 1][1] - node.z) < 0.01, '路线的终点落在路径点上');
        nb.teleport(node.x + 5, node.z);
        run(0.2);
        check(g.waypoint === null, '走到路径点跟前，路径点自动清除');

        // 标题画面里也有设置
        g.enterTitle();
        id('btn-settings').click();
        check(g.mode === 'settings' && id('settings').classList.contains('on') && id('title').classList.contains('quiet'), '标题画面里打开设置，标志与菜单不露出来');
        id('btn-settings-back').click();
        check(g.mode === 'title' && !id('title').classList.contains('quiet'), '「返回」回到标题画面');
      });
    },

    englishUi() {
      withGame('英文界面', () => {
        nb.newGame();
        g.hud.clearTransient();
        run(1);
        const id = (name) => document.getElementById(name);
        const root = id('hud').parentElement;
        const cjk = /[㐀-鿿豈-﫿]/;
        /** 当前显示着的界面里还剩下的汉字（隐藏着的面板不算；语言选项上的「简体中文」在任何语言下都是原文，也不算） */
        const leftover = () => {
          const found = new Set();
          const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          for (let node = walk.nextNode(); node; node = walk.nextNode()) {
            if (node.parentElement && node.parentElement.getClientRects().length > 0 && cjk.test(node.data) && !node.parentElement.closest('#btn-set-zh')) found.add(node.data.trim());
          }
          return [...found];
        };
        const noChinese = (message) => check(leftover().length === 0, message + (leftover().length ? '，还剩：' + leftover().join('｜') : ''));
        try {
          tap('Escape');
          run(0.1);
          id('btn-pause-settings').click();
          /** 两个语言选项，带 * 的是当前选中的 */
          const languageOptions = () => [id('btn-set-zh'), id('btn-set-en')].map((button) => button.textContent + (button.classList.contains('on') ? '*' : '')).join(' | ');
          check(languageOptions() === '简体中文* | English', '设置里语言是并排的两项，当前是简体中文：' + languageOptions());
          // 点的本来就是当前语言：什么都不变
          id('btn-set-zh').click();
          check(g.settings.language === 'zh' && !root.classList.contains('en') && languageOptions() === '简体中文* | English', '点的就是当前语言时不变');
          id('btn-set-en').click();
          check(g.settings.language === 'en' && root.classList.contains('en') && languageOptions() === '简体中文 | English*', '设置里切到英文');
          noChinese('设置面板里没有剩下汉字');
          window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' }));
          check(g.mode === 'paused' && id('btn-quit').textContent === 'Quit to Title', '暂停菜单：「回到标题」变成 Quit to Title');
          noChinese('暂停菜单里没有剩下汉字');
          window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' }));
          run(0.3);
          g.draw(1 / 60);
          check(g.mode === 'playing' && id('objective').textContent === 'Go to the blue marker to start: Borrowed Wheels' && id('weapon-name').textContent === 'Fists', '抬头显示：任务提示与武器名是英文');
          noChinese('抬头显示里没有剩下汉字');

          const car = w.spawnVehicle('sports', -79.25, -60, 0);
          nb.teleport(car.pos.x + 2.2, car.pos.z);
          run(0.2);
          tap('KeyF');
          run(0.3);
          g.draw(1 / 60);
          check(g.player.vehicle === car && g.hud.noteTimers[g.hud.noteTimers.length - 1].node.textContent === 'Radio: NEON 104.5 · Synthwave', '电台通知是英文');
          tap('KeyT');
          check(g.hud.noteTimers[g.hud.noteTimers.length - 1].node.textContent === 'Radio: CORAL BAY 91.3 · Hip-hop', '切台的通知是英文');
          tap('Slash');
          run(0.1);
          check(g.mode === 'help' && id('help').textContent.includes('Switch radio station (in a vehicle)'), '操作说明里有切换电台');
          noChinese('操作说明里没有剩下汉字');
          // 面板开着的时候玩法输入是停的，关面板要走菜单按键那条路
          window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Slash' }));
          run(0.1);
          check(g.mode === 'playing', '关掉操作说明回到游戏');
          tap('KeyM');
          run(0.1);
          g.draw(1 / 60);
          check(g.mode === 'map', '打开全图');
          noChinese('全图上没有剩下汉字');
          window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' }));
          run(0.2);
          g.enterTitle();
          noChinese('标题画面里没有剩下汉字');
          check(id('btn-new').textContent.includes('New') || id('title').textContent.includes('New'), '标题画面的菜单是英文');

          // 切回中文
          id('btn-settings').click();
          id('btn-set-zh').click();
          id('btn-settings-back').click();
          check(g.settings.language === 'zh' && !root.classList.contains('en') && leftover().length > 0, '切回中文：界面上又是中文');
        } finally {
          // 留在英文的话，后面场景里核对文字的断言就都不准了
          if (g.settings.language !== 'zh') g.setSetting('language', 'zh');
        }
      });
    },

    radio() {
      withGame('车内电台', () => {
        nb.newGame();
        g.hud.clearTransient();
        run(1);
        const notes = () => g.hud.noteTimers.map((note) => note.text);
        const last = () => notes()[notes().length - 1];
        /** 电台是每帧画面刷新时交给音频系统的，所以要画一帧才看得到现在调到哪 */
        let tuned = '还没画过';
        const setRadio = g.audio.setRadio.bind(g.audio);
        g.audio.setRadio = (station) => {
          tuned = station;
          return setRadio(station);
        };
        const screen = () => {
          g.draw(1 / 60);
          return tuned;
        };
        const KEY = 'neon-bay-save';

        check(screen() === null, '步行时电台不响');
        tap('KeyT');
        run(0.1);
        check(g.radioStation === 0 && last() === '电台只能在车里收听' && screen() === null, '步行时按 T：提示电台只能在车里收听');
        const car = w.spawnVehicle('sports', -79.25, -60, 0);
        nb.teleport(car.pos.x + 2.2, car.pos.z);
        run(0.2);
        tap('KeyF');
        run(0.3);
        check(g.player.vehicle === car && screen() === 0 && last() === '电台：NEON 104.5 · Synthwave', '坐进车里：电台打开，默认第一台，并报出台名');
        check(g.audio.radioOn === true, '电台开着时引擎声让位');
        tap('KeyT');
        check(g.radioStation === 1 && screen() === 1 && last() === '电台：CORAL BAY 91.3 · Hip-hop', 'T：第二台');
        tap('KeyT');
        check(g.radioStation === 2 && screen() === 2 && last() === '电台：SUNSET PIER 101.9 · House', 'T：第三台');
        tap('KeyT');
        check(g.radioStation === null && screen() === null && g.audio.radioOn === false && last() === '电台已关闭', '再按 T：关掉，不响，引擎声恢复');
        tap('KeyT');
        check(g.radioStation === 0 && screen() === 0 && last() === '电台：NEON 104.5 · Synthwave', '关着时再按 T：从第一台重新开始');

        tap('KeyT');
        tap('KeyT');
        tap('KeyT');
        g.hud.clearTransient();
        tap('KeyF');
        run(0.3);
        check(g.player.vehicle === null && screen() === null, '下车：电台不响');
        nb.teleport(car.pos.x + 2.2, car.pos.z);
        run(0.2);
        tap('KeyF');
        run(0.3);
        check(g.player.vehicle === car && g.radioStation === null && screen() === null && !notes().some((text) => text.startsWith('电台：')), '关掉之后下车再上车：还是关着的，也不报台名');

        tap('KeyT');
        tap('Escape');
        run(0.1);
        // 这里不先画一帧：暂停的当下电台就该停，不能等到下一帧画面刷新（标签页在后台时没有画面刷新）
        check(g.mode === 'paused' && tuned === null, '暂停：电台当下就停');
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' }));
        run(0.2);
        check(g.mode === 'playing' && screen() === 0, '继续：接着播');
        tap('KeyM');
        run(0.1);
        check(g.mode === 'map' && screen() === null, '看地图：电台停');
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' }));
        run(0.2);
        check(g.mode === 'playing' && screen() === 0, '关掉地图：接着播');

        // 存读档
        tap('KeyT');
        tap('KeyT');
        g.save();
        check(g.radioStation === 2 && JSON.parse(localStorage.getItem(KEY)).radio === 2, '存档里记着电台调在第几台');
        g.enterTitle();
        g.continueGame();
        run(0.3);
        check(g.mode === 'playing' && g.radioStation === 2 && screen() === null, '读档：台号回来了，人在车外所以不响');
        const legacy = JSON.parse(localStorage.getItem(KEY));
        delete legacy.radio;
        localStorage.setItem(KEY, JSON.stringify(legacy));
        g.enterTitle();
        g.continueGame();
        run(0.2);
        check(g.radioStation === 0, '没有电台这一项的旧存档：按第一台算');
        localStorage.setItem(KEY, JSON.stringify({ ...legacy, radio: -1 }));
        g.enterTitle();
        g.continueGame();
        run(0.2);
        check(g.radioStation === null, '存档里记着「关」：读档之后还是关着的');
        g.radioStation = 0;
      });
    },

    reinforcements() {
      withGame('通缉升级后的增援', reinforcementsBody);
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

        // 在一个行人正前方横一辆停着的车：他要从旁边绕过去，不能顶着车一直不动。
        // 只挑走在开阔人行道上、离玩家不到 110 米的行人：更远的行人走不了多远就会被回收，
        // 挡路的位置附近已经有车、或者正朝玩家走过去的，绕行会受别的东西干扰，都不算数
        let walker = null;
        let blocker = null;
        for (const ped of w.actors) {
          if (ped.role !== 'ped' || ped.state !== 'walk' || ped.vehicle || ped.remove) continue;
          const node = g.city.pedGraph.nodes[ped.node];
          if (!node) continue;
          const dx = node.x - ped.pos.x;
          const dz = node.z - ped.pos.z;
          const length = Math.hypot(dx, dz);
          if (length < 14) continue;
          if (Math.hypot(ped.pos.x - w.player.pos.x, ped.pos.z - w.player.pos.z) > 110) continue;
          if (Math.abs(w.groundAt(ped.pos.x, ped.pos.z) - w.groundAt(node.x, node.z)) > 0.01) continue;
          const nx = dx / length;
          const nz = dz / length;
          const x = ped.pos.x + nx * 2.4;
          const z = ped.pos.z + nz * 2.4;
          if (w.isBlocked(x, w.groundAt(x, z), z, 3)) continue;
          if (w.vehicles.some((v) => Math.hypot(v.pos.x - x, v.pos.z - z) < 9)) continue;
          if (Math.hypot(w.player.pos.x - (ped.pos.x + nx * 4), w.player.pos.z - (ped.pos.z + nz * 4)) < 4) continue;
          // 车身横在行人的去路上：车头指向行人的右侧
          blocker = w.spawnVehicle('sedan', x, z, Math.atan2(nz, -nx));
          walker = ped;
          break;
        }
        if (walker) {
          const start = [walker.pos.x, walker.pos.z];
          // 失败时把轨迹一起打出来：每半秒离起点的直线距离与状态
          const trace = [];
          const limit = 12;
          let passed = -1;
          for (let t = 0.5; t <= limit; t += 0.5) {
            run(0.5);
            const moved = Math.hypot(walker.pos.x - start[0], walker.pos.z - start[1]);
            if (moved > 5) {
              passed = t;
              break;
            }
            trace.push(t.toFixed(1) + 's ' + moved.toFixed(1) + 'm ' + walker.state);
          }
          const travelled = Math.hypot(walker.pos.x - start[0], walker.pos.z - start[1]);
          check(
            passed >= 0,
            '行人绕得开横在路上的车' +
              (passed >= 0 ? '（' + passed + ' 秒走出 5 米）' : '（' + limit + ' 秒只走了 ' + travelled.toFixed(1) + ' 米，状态 ' + walker.state + '；轨迹 ' + trace.join('，') + '）'),
          );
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
