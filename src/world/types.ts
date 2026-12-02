import type { CollisionWorld } from './Collision';
import type { PedGraph } from './PedGraph';
import type { RoadNetwork } from './RoadNetwork';

/**
 * 城市数据的词汇表。生成器只允许产出这里定义的东西，渲染器为每一种写一个实现。
 * 两边都只认这张表，加新内容时在这里登记即可。
 */

export type BlockKind = 'downtown' | 'strip' | 'maple' | 'midtown' | 'park' | 'costa' | 'docks' | 'ocean' | 'pier' | 'palms';

export type DistrictId = 'maple' | 'downtown' | 'strip' | 'midtown' | 'park' | 'costa' | 'docks' | 'ocean' | 'pier' | 'palms' | 'coralBay';

export type BlockGround = 'lot' | 'grass' | 'paving';

export type SpecialId =
  | 'plaza'
  | 'cityhall'
  | 'bank'
  | 'tower'
  | 'hospital'
  | 'police'
  | 'safehouse'
  | 'garage'
  | 'lockup'
  | 'clubSol'
  | 'clubCuervo'
  | 'casino'
  | 'gangHangout'
  | 'gunshop'
  | 'spray'
  | 'taxiStand'
  | 'arcade';

export interface Block {
  i: number;
  j: number;
  /** 可建设区域的世界坐标范围（不含道路走廊） */
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  kind: BlockKind;
  ground: BlockGround;
  special: SpecialId | null;
  /** 所属超级街区的 id；普通街区为 null */
  area: 'park' | 'portYard' | null;
}

/** 立面样式：决定窗格着色器的参数 */
export const FACADE = {
  office: 0,
  glass: 1,
  house: 2,
  shop: 3,
  warehouse: 4,
  deco: 5,
  /** 无窗：车库、围墙、装饰体块 */
  blank: 6,
} as const;

export interface BuildingBox {
  x: number;
  /** 盒子底面的高度 */
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  /** 立面颜色 */
  color: number;
  facade: number;
}

export interface Building {
  id: number;
  boxes: BuildingBox[];
  /** 占地范围 */
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  height: number;
}

/** 形状种类 */
export const SHAPE = {
  box: 0,
  /** 人字坡屋顶：屋脊沿局部 Z 轴 */
  prism: 1,
  cylinder: 2,
  cone: 3,
  /** 半球穹顶 */
  dome: 4,
  sphere: 5,
  /** 水平贴地四边形（铺装、地贴） */
  quad: 6,
  /** 楔形坡道：沿局部 −Z 方向升高 */
  wedge: 7,
  /** 水平圆盘（湖面、水池、环形广场） */
  disc: 8,
} as const;

export type ShapeKind = (typeof SHAPE)[keyof typeof SHAPE];

/** 材质分组。静态几何按它合并成若干大网格。 */
export const MAT = {
  /** 受光的哑光表面，顶点色 */
  matte: 0,
  /** 不受光的自发光表面（霓虹、灯罩、字牌） */
  glow: 1,
  /** 半透明深色玻璃 */
  glass: 2,
  /** 静水（泳池、湖面） */
  water: 3,
  /** 以下为带平铺贴图的表面，仅用于 quad */
  texAsphalt: 10,
  texConcrete: 11,
  texGrass: 12,
  texSand: 13,
  texWood: 14,
  texPaving: 15,
} as const;

export type MatId = (typeof MAT)[keyof typeof MAT];

export interface Shape {
  kind: ShapeKind;
  mat: number;
  x: number;
  /** 底面（quad 为所在平面）的高度 */
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  /** 绕 Y 轴的朝向 */
  yaw: number;
  /** 绕（朝向之后的）局部 X 轴的倾角，斜拉索、支架等斜向构件使用 */
  tilt: number;
  color: number;
}

/**
 * 类型化道具：由实例化网格渲染。
 * 可撞倒的道具（路灯、消防栓等）没有静态碰撞盒，由道具系统在车辆撞击时响应。
 */
export type PropType = 'lamp' | 'tree' | 'palm' | 'hydrant' | 'trash' | 'umbrella' | 'bollard' | 'mailbox';

export interface Prop {
  type: PropType;
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
  /** 颜色变体索引（按道具类型解释） */
  color: number;
}

/** 霓虹字牌。文字取自字牌图集，vertical 为竖排（逐字向下） */
export interface SignDef {
  x: number;
  y: number;
  z: number;
  /** 字牌面法线的朝向 */
  yaw: number;
  width: number;
  height: number;
  text: number;
  color: number;
  vertical: boolean;
}

/** 高架区（桥面、栈桥）：横跨水面，两端有引桥坡道 */
export interface ElevatedZone {
  id: string;
  x0: number;
  x1: number;
  z: number;
  halfWidth: number;
  height: number;
  /** 西端引桥长度 */
  rampLength: number;
  /** 东端引桥长度；0 表示东端没有引桥（伸入海面的栈桥） */
  endRampLength: number;
}

/** 特技坡道：沿 yaw 方向升高，末端是断崖 */
export interface Ramp {
  id: number;
  x: number;
  z: number;
  yaw: number;
  length: number;
  width: number;
  height: number;
}

/** 椭圆形的水面（公园的湖）：中心与两个半轴 */
export interface Pond {
  x: number;
  z: number;
  rx: number;
  rz: number;
}

/** 信号灯头的灯面：三盏灯沿 y 方向排在 (x, y ± 0.55, z)，法线朝 yaw */
export interface SignalHead {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** 控制的车流走向：0 南北，1 东西 */
  axis: 0 | 1;
}

export type PlaceKind =
  | 'safehouse'
  | 'hospital'
  | 'police'
  | 'spray'
  | 'gunshop'
  | 'garage'
  | 'club'
  | 'bank'
  | 'lockup'
  | 'gangHangout'
  | 'taxiStand';

/** 轴对齐矩形（XZ 平面），用于避让区等生成期间的约定 */
export interface Rect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/** 有固定用途的地点：重生点、商店、任务点 */
export interface Place {
  id: string;
  kind: PlaceKind;
  /** 标记（进入后触发）的中心 */
  x: number;
  z: number;
  yaw: number;
  radius: number;
}

/** 预置停放位。type 为空表示随机民用车 */
export interface ParkingSpot {
  x: number;
  z: number;
  yaw: number;
  vehicle: string | null;
}

/** 静态NPC出生点（帮派守卫、聚会的行人等） */
export interface NpcSpawn {
  x: number;
  z: number;
  yaw: number;
  role: 'gang' | 'ped';
  group: string;
}

/** 地面查询所需的子集 */
export interface GroundData {
  blocks: Block[];
  elevated: ElevatedZone[];
  ramps: Ramp[];
  ponds: Pond[];
  /** 架在水面上、可以行走的甲板（码头的浮桥） */
  decks: Rect[];
}

export interface CityData extends GroundData {
  seed: number;
  roadNetwork: RoadNetwork;
  pedGraph: PedGraph;
  collision: CollisionWorld;
  buildings: Building[];
  shapes: Shape[];
  props: Prop[];
  signs: SignDef[];
  signals: SignalHead[];
  places: Place[];
  parkingSpots: ParkingSpot[];
  npcSpawns: NpcSpawn[];
  /** 隐藏包裹位置 */
  packages: { x: number; z: number }[];
  /** 定时刷新的武器/生命/护甲拾取点 */
  pickups: { kind: string; x: number; z: number }[];
  /** 帮派地盘（暴走挑战与帮派生成用） */
  gangZones: { x: number; z: number; radius: number }[];
  /** 摩天轮：需要逐帧转动，由渲染器单独建模 */
  ferris: { x: number; y: number; z: number; radius: number } | null;
  /** 灯塔：夜间有旋转光束 */
  lighthouse: { x: number; y: number; z: number } | null;
}
