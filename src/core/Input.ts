import { Emitter } from './Emitter';

export type Action =
  | 'forward'
  | 'back'
  | 'left'
  | 'right'
  | 'sprint'
  | 'jump'
  | 'attack'
  | 'aim'
  | 'interact'
  | 'enterExit'
  | 'radio'
  | 'reload'
  | 'horn'
  | 'map'
  | 'pause'
  | 'help'
  | 'quicksave'
  | 'confirm'
  | 'cancel';

/** 鼠标键在按键集合中的写法 */
export const MOUSE_LEFT = 'Mouse0';
export const MOUSE_MIDDLE = 'Mouse1';
export const MOUSE_RIGHT = 'Mouse2';

/**
 * action → 触发它的 KeyboardEvent.code 列表。载具内 Space 复用为手刹。
 * 改键只改这里；操作说明是一段写死的文字（ui/HUD.ts 的 CONTROLS），要一起改。
 */
export const BINDINGS: Record<Action, readonly string[]> = {
  forward: ['KeyW', 'ArrowUp'],
  back: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  jump: ['Space'],
  attack: [MOUSE_LEFT],
  aim: [MOUSE_RIGHT],
  interact: ['KeyE'],
  enterExit: ['KeyF'],
  radio: ['KeyT'],
  reload: ['KeyR'],
  horn: ['KeyH'],
  map: ['KeyM', 'Tab'],
  pause: ['Escape'],
  help: ['Slash'],
  quicksave: ['F5'],
  confirm: ['Enter', 'NumpadEnter'],
  cancel: ['Backspace'],
};

/** 武器快捷键 Digit1–Digit5 */
export const WEAPON_KEYS = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5'] as const;

const CAPTURED_CODES = new Set<string>(Object.values(BINDINGS).flat());

export type LookMode = 'locked' | 'free';

/**
 * 键鼠输入。统一用「按键集合」表示键盘与鼠标键，动作（Action）通过 BINDINGS 映射到按键。
 * 游戏接管输入（capture）时才读取玩法按键并阻止浏览器默认行为，菜单打开时不接管。
 * 另提供虚拟输入接口，供冒烟测试与调试脚本注入按键与视角移动。
 */
export class Input {
  /** 指针锁定状态变化（进入/退出锁定） */
  readonly events = new Emitter<{ lockChange: boolean }>();

  /** 为 true 时读取玩法按键；菜单打开时应设为 false，避免边操作菜单边开枪 */
  capture = false;
  pointerLocked = false;
  /**
   * locked：靠 pointer lock 取得鼠标增量；free：pointer lock 不可用时退化为直接读 movementX/Y。
   * free 模式下光标会碰到屏幕边缘，只作为兜底。
   */
  lookMode: LookMode = 'locked';

  private readonly held = new Set<string>();
  private readonly pressed = new Set<string>();
  private readonly released = new Set<string>();
  private mdx = 0;
  private mdy = 0;
  private wheelDelta = 0;
  private canvas: HTMLCanvasElement | null = null;

  attach(canvas: HTMLCanvasElement): void {
    this.canvas = canvas;
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('contextmenu', this.onContextMenu);
    document.addEventListener('pointerlockchange', this.onLockChange);
    document.addEventListener('pointerlockerror', this.onLockError);
  }

  detach(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('contextmenu', this.onContextMenu);
    document.removeEventListener('pointerlockchange', this.onLockChange);
    document.removeEventListener('pointerlockerror', this.onLockError);
    this.canvas = null;
    this.clear();
  }

  /** 按键当前是否按住 */
  isDown(code: string): boolean {
    return this.held.has(code);
  }

  /** 按键是否在本帧按下（边沿触发） */
  wasPressed(code: string): boolean {
    return this.pressed.has(code);
  }

  wasReleased(code: string): boolean {
    return this.released.has(code);
  }

  /** 任一绑定按键按住 */
  actionDown(action: Action): boolean {
    const codes = BINDINGS[action];
    for (let i = 0; i < codes.length; i++) if (this.held.has(codes[i])) return true;
    return false;
  }

  /** 任一绑定按键在本帧按下 */
  actionHit(action: Action): boolean {
    const codes = BINDINGS[action];
    for (let i = 0; i < codes.length; i++) if (this.pressed.has(codes[i])) return true;
    return false;
  }

  /** −1 / 0 / 1：左、右输入合成的转向轴（右为正） */
  steerAxis(): number {
    return (this.actionDown('right') ? 1 : 0) - (this.actionDown('left') ? 1 : 0);
  }

  /** −1 / 0 / 1：前、后输入合成的油门轴（前为正） */
  throttleAxis(): number {
    return (this.actionDown('forward') ? 1 : 0) - (this.actionDown('back') ? 1 : 0);
  }

  /** 取出自上一帧以来累计的鼠标位移并清零 */
  consumeMouseDelta(out: { dx: number; dy: number }): void {
    out.dx = this.mdx;
    out.dy = this.mdy;
    this.mdx = 0;
    this.mdy = 0;
  }

  /** 取出自上一帧以来累计的滚轮格数（向下为正）并清零 */
  consumeWheel(): number {
    const w = this.wheelDelta;
    this.wheelDelta = 0;
    return w;
  }

  /** 每帧仿真结束后调用：清空边沿集合与未读取的增量 */
  endFrame(): void {
    this.pressed.clear();
    this.released.clear();
    this.mdx = 0;
    this.mdy = 0;
    this.wheelDelta = 0;
  }

  /**
   * 请求指针锁定。浏览器拒绝时（没有用户手势、权限不足等）退化为 free 模式：直接读鼠标位移，
   * 视角还能转，代价是光标会碰到屏幕边缘。之后锁定成功会自动回到 locked 模式。
   */
  requestLock(): void {
    if (!this.canvas || !('pointerLockElement' in document)) {
      this.lookMode = 'free';
      return;
    }
    try {
      const result = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      // 新版浏览器返回 Promise，旧版只派发 pointerlockerror 事件
      if (result && typeof result.then === 'function') result.catch(() => this.useFreeLook());
    } catch {
      this.useFreeLook();
    }
  }

  exitLock(): void {
    if (document.pointerLockElement != null) document.exitPointerLock();
  }

  /** 清空所有按住状态（失焦、打开菜单时调用，避免按键卡住） */
  clear(): void {
    for (const code of this.held) this.released.add(code);
    this.held.clear();
    this.pressed.clear();
    this.mdx = 0;
    this.mdy = 0;
    this.wheelDelta = 0;
  }

  // ---- 虚拟输入（测试与调试） ----

  virtualKey(code: string, down: boolean): void {
    if (down) {
      if (!this.held.has(code)) {
        this.held.add(code);
        this.pressed.add(code);
      }
    } else if (this.held.delete(code)) {
      this.released.add(code);
    }
  }

  virtualLook(dx: number, dy: number): void {
    this.mdx += dx;
    this.mdy += dy;
  }

  virtualWheel(steps: number): void {
    this.wheelDelta += steps;
  }

  // ---- DOM 事件处理 ----

  private onKeyDown = (e: KeyboardEvent): void => {
    if (!this.capture) return;
    // 保留浏览器快捷键（刷新、开发者工具、地址栏等）
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (CAPTURED_CODES.has(e.code) || WEAPON_KEYS.some((k) => k === e.code)) e.preventDefault();
    if (e.repeat) return;
    this.held.add(e.code);
    this.pressed.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    if (this.held.delete(e.code)) this.released.add(e.code);
  };

  private onMouseDown = (e: MouseEvent): void => {
    if (!this.capture) return;
    e.preventDefault();
    const code = `Mouse${e.button}`;
    if (!this.held.has(code)) {
      this.held.add(code);
      this.pressed.add(code);
    }
  };

  private onMouseUp = (e: MouseEvent): void => {
    const code = `Mouse${e.button}`;
    if (this.held.delete(code)) this.released.add(code);
  };

  private onMouseMove = (e: MouseEvent): void => {
    if (!this.capture) return;
    if (this.pointerLocked || this.lookMode === 'free') {
      this.mdx += e.movementX;
      this.mdy += e.movementY;
    }
  };

  private onWheel = (e: WheelEvent): void => {
    if (!this.capture) return;
    e.preventDefault();
    // 归一成「格」：高精度滚轮（触控板）累计到超过一档才算一格
    this.wheelAccum += e.deltaY;
    const step = 100;
    while (this.wheelAccum >= step) {
      this.wheelAccum -= step;
      this.wheelDelta += 1;
    }
    while (this.wheelAccum <= -step) {
      this.wheelAccum += step;
      this.wheelDelta -= 1;
    }
  };

  private onBlur = (): void => {
    const hadKeys = this.held.size > 0;
    this.clear();
    if (hadKeys) this.events.emit('lockChange', false);
  };

  private onContextMenu = (e: MouseEvent): void => {
    if (this.capture) e.preventDefault();
  };

  private onLockChange = (): void => {
    const locked = document.pointerLockElement === this.canvas;
    if (locked === this.pointerLocked) return;
    this.pointerLocked = locked;
    if (locked) this.lookMode = 'locked';
    this.events.emit('lockChange', locked);
  };

  private onLockError = (): void => {
    this.useFreeLook();
  };

  private useFreeLook(): void {
    this.lookMode = 'free';
  }

  private wheelAccum = 0;
}
