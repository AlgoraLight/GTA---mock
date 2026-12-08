import type { WeaponId } from '@/data/gameplay';
import type { PlayerStats, WeaponState } from '@/systems/PlayerSystem';
import type { Language } from '@/ui/strings';

/** 存档与设置的本地持久化（localStorage）。存档带版本号，结构变化时在这里做迁移。 */

export interface SaveData {
  version: 1;
  money: number;
  weapons: Record<WeaponId, WeaponState>;
  completed: string[];
  packages: number[];
  stats: PlayerStats;
  hour: number;
  /** 做过的暴走挑战（地点下标）与跃过的特技坡道（坡道编号）；这两项加入之前的存档里没有 */
  rampages?: number[];
  stunts?: number[];
  /** 车内电台调在第几台（RADIO_STATIONS 的下标），−1 是关着的；这一项加入之前的存档里没有 */
  radio?: number;
}

export interface Settings {
  sensitivity: number;
  invertY: boolean;
  volumeMaster: number;
  volumeSfx: number;
  volumeMusic: number;
  /** 界面语言 */
  language: Language;
}

const SAVE_KEY = 'neon-bay-save';
const SETTINGS_KEY = 'neon-bay-settings';

const DEFAULT_SETTINGS: Settings = { sensitivity: 1, invertY: false, volumeMaster: 0.8, volumeSfx: 1, volumeMusic: 0.5, language: 'zh' };

function read(key: string): unknown {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 存储不可用（隐私模式等）时静默放弃
  }
}

export function loadSave(): SaveData | null {
  const data = read(SAVE_KEY) as Partial<SaveData> | null;
  if (!data || data.version !== 1 || typeof data.money !== 'number' || !data.weapons || !Array.isArray(data.completed)) return null;
  return data as SaveData;
}

export function writeSave(data: SaveData): void {
  write(SAVE_KEY, data);
}

export function hasSave(): boolean {
  return loadSave() !== null;
}

export function loadSettings(): Settings {
  const data = read(SETTINGS_KEY) as Partial<Settings> | null;
  if (!data || typeof data !== 'object') return { ...DEFAULT_SETTINGS };
  return {
    sensitivity: typeof data.sensitivity === 'number' ? data.sensitivity : DEFAULT_SETTINGS.sensitivity,
    invertY: data.invertY === true,
    volumeMaster: typeof data.volumeMaster === 'number' ? data.volumeMaster : DEFAULT_SETTINGS.volumeMaster,
    volumeSfx: typeof data.volumeSfx === 'number' ? data.volumeSfx : DEFAULT_SETTINGS.volumeSfx,
    volumeMusic: typeof data.volumeMusic === 'number' ? data.volumeMusic : DEFAULT_SETTINGS.volumeMusic,
    language: data.language === 'en' ? 'en' : 'zh',
  };
}

export function writeSettings(settings: Settings): void {
  write(SETTINGS_KEY, settings);
}
