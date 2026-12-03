/**
 * 玩法数值表：车型、武器、人物着装配色。调手感只改这里。
 */

export type VehicleType = 'compact' | 'sedan' | 'sports' | 'taxi' | 'police' | 'van' | 'pickup' | 'bus' | 'swat';

export interface VehicleSpec {
  id: VehicleType;
  label: string;
  length: number;
  width: number;
  height: number;
  wheelbase: number;
  wheelRadius: number;
  /** 最高车速（m/s）与加速度（m/s²） */
  maxSpeed: number;
  accel: number;
  reverseSpeed: number;
  /** 侧向速度每秒衰减的比例，越大越「抓地」 */
  grip: number;
  /** 低速时的最大前轮转角（弧度） */
  steer: number;
  /** 碰撞时用的相对质量 */
  mass: number;
  health: number;
  /** 交通 AI 的巡航速度（m/s） */
  cruise: number;
  seats: number;
  police: boolean;
  /** 可选车漆 */
  paints: readonly number[];
}

const COMMON_PAINTS = [0xf2f2f0, 0xc4c7cc, 0x1b1d21, 0xc0392b, 0x2a6db5, 0x1f3a5f, 0x2e7d5b, 0x6b7078, 0xd9cbb0, 0xe0652f, 0x6b4a33, 0x7a2a2a, 0x2a9d8f, 0x8fc1e3] as const;

export const VEHICLES: Record<VehicleType, VehicleSpec> = {
  compact: { id: 'compact', label: '小型车', length: 3.9, width: 1.7, height: 1.56, wheelbase: 2.45, wheelRadius: 0.31, maxSpeed: 33, accel: 8.5, reverseSpeed: 9, grip: 7.5, steer: 0.6, mass: 0.85, health: 850, cruise: 12, seats: 4, police: false, paints: COMMON_PAINTS },
  sedan: { id: 'sedan', label: '轿车', length: 4.5, width: 1.82, height: 1.5, wheelbase: 2.7, wheelRadius: 0.33, maxSpeed: 39, accel: 9.5, reverseSpeed: 10, grip: 7.5, steer: 0.56, mass: 1, health: 1000, cruise: 13, seats: 4, police: false, paints: COMMON_PAINTS },
  sports: { id: 'sports', label: '跑车', length: 4.4, width: 1.9, height: 1.16, wheelbase: 2.6, wheelRadius: 0.33, maxSpeed: 56, accel: 14.5, reverseSpeed: 11, grip: 9, steer: 0.5, mass: 1, health: 850, cruise: 14, seats: 2, police: false, paints: [0xc0392b, 0xe0652f, 0xf2f2f0, 0x1b1d21, 0x2a9d8f, 0xf0c419, 0x2a6db5] as const },
  taxi: { id: 'taxi', label: '出租车', length: 4.5, width: 1.82, height: 1.5, wheelbase: 2.7, wheelRadius: 0.33, maxSpeed: 38, accel: 9.5, reverseSpeed: 10, grip: 7.5, steer: 0.56, mass: 1, health: 1000, cruise: 12.5, seats: 4, police: false, paints: [0xf0c419] as const },
  police: { id: 'police', label: '警车', length: 4.6, width: 1.84, height: 1.5, wheelbase: 2.75, wheelRadius: 0.33, maxSpeed: 48, accel: 12.5, reverseSpeed: 11, grip: 8.8, steer: 0.56, mass: 1.1, health: 1200, cruise: 14, seats: 4, police: true, paints: [0xf2f2f0] as const },
  van: { id: 'van', label: '厢式货车', length: 5.2, width: 2.0, height: 2.1, wheelbase: 3.1, wheelRadius: 0.36, maxSpeed: 31, accel: 6.8, reverseSpeed: 8, grip: 6.2, steer: 0.6, mass: 1.6, health: 1300, cruise: 11.5, seats: 2, police: false, paints: COMMON_PAINTS },
  pickup: { id: 'pickup', label: '皮卡', length: 5.3, width: 2.0, height: 1.98, wheelbase: 3.2, wheelRadius: 0.38, maxSpeed: 33, accel: 7.5, reverseSpeed: 9, grip: 6.6, steer: 0.58, mass: 1.5, health: 1300, cruise: 12, seats: 2, police: false, paints: COMMON_PAINTS },
  bus: { id: 'bus', label: '公交车', length: 11, width: 2.5, height: 3.1, wheelbase: 5.4, wheelRadius: 0.48, maxSpeed: 27, accel: 5.2, reverseSpeed: 6, grip: 5.6, steer: 0.56, mass: 4, health: 2200, cruise: 10.5, seats: 1, police: false, paints: [0x2a9d8f, 0xe0652f, 0x2a6db5] as const },
  swat: { id: 'swat', label: '特警防暴车', length: 5.4, width: 2.1, height: 2.2, wheelbase: 3.2, wheelRadius: 0.4, maxSpeed: 35, accel: 8.5, reverseSpeed: 9, grip: 7.2, steer: 0.58, mass: 2.6, health: 3000, cruise: 12, seats: 4, police: true, paints: [0x1b2436] as const },
};

/** 民用车流里的车型构成：[车型, 权重] */
export const TRAFFIC_MIX: readonly (readonly [VehicleType, number])[] = [
  ['compact', 24],
  ['sedan', 30],
  ['sports', 8],
  ['taxi', 12],
  ['van', 13],
  ['pickup', 10],
  ['bus', 3],
];

export type WeaponId = 'fist' | 'pistol' | 'smg' | 'shotgun' | 'rifle';

export const WEAPON_IDS: readonly WeaponId[] = ['fist', 'pistol', 'smg', 'shotgun', 'rifle'];

export interface WeaponSpec {
  id: WeaponId;
  label: string;
  damage: number;
  /** 两次射击的最短间隔（秒） */
  cooldown: number;
  /** 按住是否连发 */
  auto: boolean;
  mag: number;
  /** 散布（弧度）、射程（米）与每发的弹丸数 */
  spread: number;
  range: number;
  pellets: number;
  /** 换弹时间（秒） */
  reloadTime: number;
  /** 商店售价与一盒弹药的价格（$） */
  price: number;
  ammoPrice: number;
}

export const WEAPONS: Record<WeaponId, WeaponSpec> = {
  fist: { id: 'fist', label: '拳头', damage: 22, cooldown: 0.42, auto: true, mag: 0, spread: 0, range: 1.9, pellets: 1, reloadTime: 0, price: 0, ammoPrice: 0 },
  pistol: { id: 'pistol', label: '手枪', damage: 27, cooldown: 0.24, auto: false, mag: 12, spread: 0.011, range: 75, pellets: 1, reloadTime: 1.1, price: 320, ammoPrice: 48 },
  smg: { id: 'smg', label: '冲锋枪', damage: 16, cooldown: 0.085, auto: true, mag: 30, spread: 0.034, range: 60, pellets: 1, reloadTime: 1.6, price: 1400, ammoPrice: 120 },
  shotgun: { id: 'shotgun', label: '霰弹枪', damage: 13, cooldown: 0.85, auto: false, mag: 8, spread: 0.07, range: 30, pellets: 8, reloadTime: 2.2, price: 1800, ammoPrice: 160 },
  rifle: { id: 'rifle', label: '步枪', damage: 34, cooldown: 0.115, auto: true, mag: 30, spread: 0.019, range: 115, pellets: 1, reloadTime: 1.9, price: 3200, ammoPrice: 240 },
};

/** 武器在商店里的陈列顺序 */
export const SHOP_WEAPONS: readonly WeaponId[] = ['pistol', 'smg', 'shotgun', 'rifle'];

/** 人物着装配色。玩家固定一身，其他人从各自的色板里随机搭配。 */
export interface Look {
  skin: number;
  shirt: number;
  pants: number;
  shoes: number;
  hair: number;
  /** 帽子的颜色；null 表示不戴帽子 */
  hat: number | null;
}

const SKIN = [0xf1c9a5, 0xd9a57b, 0xb87a52, 0x8a5a3b, 0x5c3a26] as const;
const HAIR = [0x1b1b1b, 0x3a2a1a, 0x6b4a2a, 0xb59a6b, 0x8a8a8a, 0x9b3b2a] as const;

export const OUTFITS = {
  ped: {
    skin: SKIN,
    hair: HAIR,
    shirt: [0xe8e4da, 0x4f7ecb, 0xd9534f, 0x5cb85c, 0xf0ad4e, 0x8e6bb5, 0x2a9d8f, 0xef8fb5, 0xffffff, 0x3d5a80, 0xf4d35e, 0x9a8c98] as const,
    pants: [0x2b3a55, 0x1b1d21, 0x5a6b7a, 0x6b4a33, 0xc9c2b4, 0x3f6f36] as const,
    shoes: [0xffffff, 0x1b1d21, 0x6b4a33, 0xd9534f] as const,
  },
  cop: { shirt: [0x2a4a7f] as const, pants: [0x1f3355] as const, shoes: [0x1b1d21] as const, hat: 0x24406b },
  gang: { shirt: [0x6a2c91, 0x6a2c91, 0xf4d35e, 0x3d2a55] as const, pants: [0x1b1d21, 0x2b3a55] as const, shoes: [0xffffff, 0x1b1d21] as const },
  player: { skin: 0xd9a57b, shirt: 0x2aa89a, pants: 0x2b3a55, shoes: 0xffffff, hair: 0x1b1b1b, hat: null } as Look,
} as const;
