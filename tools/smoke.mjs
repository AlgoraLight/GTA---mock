/*
 * 端到端冒烟测试：用本机的 Chrome 或 Edge 打开游戏，跑 tools/scenarios.js 里的全部场景。
 * 任何一条断言失败、页面抛出未捕获的异常或打印 console.error，都以非零状态退出。
 *
 *   node tools/smoke.mjs             开发服务器上的源码
 *   node tools/smoke.mjs --dist      构建产物 dist/index.html（经本地 HTTP 服务打开）
 *   node tools/smoke.mjs --file      构建产物 dist/index.html（以 file:// 直接打开，等同于双击文件）
 *   node tools/smoke.mjs --headed    显示浏览器窗口并实测帧率，低于 28 fps 判为失败（无头窗口的帧率只报数）
 *   node tools/smoke.mjs --shots     顺带截几张图，存到 smoke-out/
 *   node tools/smoke.mjs --only traffic --repeat 20   只反复跑一个场景，用来追偶发失败
 *
 * 页面里的指针锁定是假的（tools/fakePointerLock.js）：真的锁定会把桌面上真实的鼠标限制在页面范围里。
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer as createViteServer } from 'vite';
import { fakePointerLock } from './fakePointerLock.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const argv = process.argv.slice(2);
const args = new Set(argv);
const option = (name) => (args.has(name) ? argv[argv.indexOf(name) + 1] : undefined);
const useDist = args.has('--dist');
const useFile = args.has('--file');
const headed = args.has('--headed');
const shots = args.has('--shots');
const only = option('--only') ?? null;
const repeat = Math.max(1, Number(option('--repeat') ?? 1));
const MEASURE_SECONDS = 6;
/** 实测平均帧率低于这个值视为不达标 */
const FPS_FLOOR = 28;

/** 起一个本地服务或给出文件地址，返回页面地址；不再用时调用返回的 close */
async function serve() {
  if (useFile) {
    const file = path.join(root, 'dist', 'index.html');
    if (!existsSync(file)) throw new Error('找不到 dist/index.html，先执行 npm run build');
    return { url: `${pathToFileURL(file).href}?debug`, close: async () => {} };
  }
  if (useDist) {
    const file = path.join(root, 'dist', 'index.html');
    if (!existsSync(file)) throw new Error('找不到 dist/index.html，先执行 npm run build');
    const html = readFileSync(file);
    const server = createHttpServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(html);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return { url: `http://127.0.0.1:${server.address().port}/index.html?debug`, close: () => new Promise((resolve) => server.close(resolve)) };
  }
  const vite = await createViteServer({ root, logLevel: 'error', server: { host: '127.0.0.1', port: 0, open: false } });
  await vite.listen();
  return { url: `http://127.0.0.1:${vite.httpServer.address().port}/?debug`, close: () => vite.close() };
}

/** 优先用 Chrome，没有就用 Edge */
async function launch() {
  const base = { headless: !headed, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] };
  const failed = [];
  for (const channel of ['chrome', 'msedge']) {
    try {
      return await chromium.launch({ ...base, channel });
    } catch (error) {
      failed.push(`${channel}: ${String(error.message).split('\n')[0]}`);
    }
  }
  throw new Error(`没有找到可用的 Chrome 或 Edge\n${failed.join('\n')}`);
}

/** 在页面里跑几秒真实的动画帧，返回平均帧率、最长的一帧与渲染统计 */
function measureFps(page, label, prepare) {
  return page
    .evaluate(async ({ seconds, setup }) => {
      const nb = window.__neonbay;
      // prepare 是序列化过来的函数源码，还原成函数后调用
      await (new Function(`return (${setup});`)())(nb);
      return new Promise((resolve) => {
        let frames = 0;
        let worst = 0;
        let slow = 0;
        const start = performance.now();
        let last = start;
        const tick = (now) => {
          frames++;
          const gap = now - last;
          worst = Math.max(worst, gap);
          if (gap > 20) slow++;
          last = now;
          if (now - start < seconds * 1000) requestAnimationFrame(tick);
          else resolve({ fps: (frames * 1000) / (now - start), worst, slowRatio: slow / frames, stats: nb.stats() });
        };
        requestAnimationFrame(tick);
      });
    }, { seconds: MEASURE_SECONDS, setup: prepare.toString() })
    .then((result) => {
      const { fps, worst, slowRatio, stats } = result;
      const line = `${label}：平均 ${fps.toFixed(1)} fps，超过 20 ms 的帧占 ${(slowRatio * 100).toFixed(0)}%，最长一帧 ${worst.toFixed(0)} ms，像素比 ${stats.pixelRatio.toFixed(2)}，${stats.drawCalls} 个 draw call，${(stats.triangles / 1e6).toFixed(2)}M 三角形`;
      // 无头窗口的帧率受合成器调度影响，只报数不判定
      if (headed && fps < FPS_FLOOR) problems.push(`帧率不达标：${line}`);
      console.log(`  ${line}`);
    });
}

const problems = [];
let server;
let browser;
let result = { failures: 0, text: '' };

try {
  server = await serve();
  browser = await launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await context.addInitScript(fakePointerLock);
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(`HTTP ${response.status()}：${response.url()}`);
  });
  page.on('console', (message) => {
    // 资源加载失败只会打一行没有地址的 console.error，地址由 response 事件给出，这里跳过
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) problems.push(`console.error: ${message.text()} ${message.location().url ?? ''}`);
  });

  console.log(useFile ? '以 file:// 打开构建产物' : useDist ? '打开构建产物' : '打开开发服务器');
  await page.goto(server.url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__neonbay && window.__neonbay.ready, null, { timeout: 90000 });
  // 新局开头从黑场淡入，是按真实时间走的界面动画；截图和断言不等它，这里把过渡关掉，黑场在下一帧直接消失
  await page.addStyleTag({ content: '#fade { transition: none !important; }' });
  const gpu = await page.evaluate(() => {
    const gl = window.__neonbay.game.renderer.gl.getContext();
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return { renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), version: window.__neonbay.game.renderer.gl.getContext().getParameter(gl.VERSION) };
  });
  console.log(`图形设备：${gpu.renderer}`);

  if (shots) {
    const dir = path.join(root, 'smoke-out');
    mkdirSync(dir, { recursive: true });
    const snap = async (name, setup) => {
      await page.evaluate(async (source) => {
        await (new Function(`return (${source});`)())(window.__neonbay);
        // 等两帧让 WebGL 画布和 HUD DOM 都刷出新画面
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      }, setup.toString());
      await page.screenshot({ path: path.join(dir, `${name}.png`) });
    };
    await snap('title', (nb) => {
      for (let i = 0; i < 40; i++) nb.step(1 / 60);
    });
    await snap('street-day', (nb) => {
      nb.newGame();
      nb.setTime(10.5);
      nb.run(1);
    });
    await snap('street-night', (nb) => {
      nb.newGame();
      nb.setTime(22);
      nb.run(1);
    });
    await snap('map', (nb) => {
      nb.key('KeyM', true);
      nb.step(1 / 60);
      nb.key('KeyM', false);
      nb.step(1 / 60);
    });
    await snap('pause', (nb) => {
      // 上一张在地图里，先按一次 Esc 回到游玩，再按一次 Esc 暂停
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' }));
      nb.step(1 / 60);
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' }));
      nb.step(1 / 60);
    });
    console.log('截图已存到 smoke-out/');
  }

  await page.addScriptTag({ path: path.join(root, 'tools', 'scenarios.js') });
  console.log(only ? `反复运行场景 ${only} × ${repeat}……` : '运行场景……');
  result = await page.evaluate(
    ({ scenario, times }) => {
      const test = window.__nbTest;
      for (let i = 0; i < times; i++) {
        if (!scenario) {
          for (const name of Object.keys(test)) if (name !== 'all' && name !== 'report') test[name]();
        } else if (typeof test[scenario] === 'function') {
          test[scenario]();
        }
      }
      return test.report();
    },
    { scenario: only, times: repeat },
  );
  console.log(result.text);
  if (result.failures > 0) problems.push(`场景断言失败 ${result.failures} 条`);

  // 新局从黑场淡入：开局的那一下先是全黑，隔两帧开始淡出（把开头卡的重帧藏在黑场后面）
  const fade = await page.evaluate(async () => {
    const nb = window.__neonbay;
    nb.game.enterTitle();
    nb.newGame();
    const node = document.getElementById('fade');
    const atStart = node.style.opacity;
    for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
    return { atStart, later: getComputedStyle(node).opacity };
  });
  if (fade.atStart !== '1' || fade.later !== '0') problems.push(`开局黑场不对：开局时透明度 ${fade.atStart}，三帧后 ${fade.later}（应为 1 → 0）`);
  else console.log('开局黑场：开局时全黑，两帧后开始淡出 —— ok');

  // 真实的动画帧：步行与驾车、白天与夜间，再加一组 4 星通缉的高负载
  console.log(headed ? '实测帧率（显示窗口）：' : '帧率（无头窗口，仅供参考）：');
  await measureFps(page, '步行·白天', () => {
    const nb = window.__neonbay;
    nb.newGame();
    nb.setTime(10.5);
    nb.run(2);
  });
  await measureFps(page, '步行·夜间', () => {
    const nb = window.__neonbay;
    nb.setTime(22);
    nb.run(2);
  });
  await measureFps(page, '驾车·夜间', () => {
    const nb = window.__neonbay;
    nb.newGame();
    nb.setTime(22);
    const id = nb.spawnVehicle('sedan', 0, 3);
    const car = nb.game.world.vehicles.find((v) => v.id === id);
    nb.teleport(car.pos.x + 2, car.pos.z);
    nb.run(1 / 60);
    nb.key('KeyF', true);
    nb.run(1 / 60);
    nb.key('KeyF', false);
    nb.run(0.2);
    nb.key('KeyW', true);
    nb.run(1);
  });
  await measureFps(page, '驾车·夜间·4 星通缉', () => {
    const nb = window.__neonbay;
    nb.setWanted(4);
    nb.run(4);
  });
  await page.evaluate(() => window.__neonbay.key('KeyW', false));
} catch (error) {
  problems.push(error.stack || String(error));
} finally {
  await browser?.close();
  await server?.close();
}

if (problems.length > 0) {
  console.error(`\n冒烟测试失败（${problems.length} 个问题）：`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
if (only && result.failures === 0) console.log(`\n${only} × ${repeat} 全部通过`);
else console.log('\n冒烟测试通过');
