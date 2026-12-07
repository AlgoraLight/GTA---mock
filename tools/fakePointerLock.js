/**
 * 冒烟测试用的假指针锁定：在页面加载任何脚本之前注入（context.addInitScript）。
 *
 * 游戏开局时会请求指针锁定。无头 Chrome 也会答应，而 Windows 上的 Chrome 即使窗口不可见，
 * 照样把桌面上的真实鼠标限制在页面的矩形里——不处理的话，每跑一次冒烟测试，开发者的鼠标都会被困在屏幕一角。
 * 这里接管 Document / Element 上的指针锁定接口：锁定状态与 pointerlockchange 事件照常存在，
 * 也照浏览器那样异步到达，游戏里「解除锁定的事件晚于新一局到达」这类时序依然测得到，但不再碰真实的鼠标。
 * 自己起浏览器驱动游戏的诊断脚本同样要注入。
 */
export function fakePointerLock() {
  let locked = null;
  /** 最近一次锁定请求的序号：被之后的请求或解除取代的请求不会再生效 */
  let latest = 0;
  /** 最近一次解除的序号：连续解除只派发一次事件 */
  let latestExit = 0;

  Object.defineProperty(Document.prototype, 'pointerLockElement', {
    configurable: true,
    get: () => locked,
  });

  Element.prototype.requestPointerLock = function requestPointerLock() {
    const element = this;
    const request = ++latest;
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        if (request !== latest) {
          reject(new DOMException('The user has exited the lock before this request was completed.', 'NotAllowedError'));
          return;
        }
        locked = element;
        document.dispatchEvent(new Event('pointerlockchange'));
        resolve(undefined);
      }, 0);
    });
  };

  Document.prototype.exitPointerLock = function exitPointerLock() {
    const request = ++latestExit;
    // 等待中的锁定请求作废
    ++latest;
    setTimeout(() => {
      if (request !== latestExit || locked === null) return;
      locked = null;
      document.dispatchEvent(new Event('pointerlockchange'));
    }, 0);
  };
}
