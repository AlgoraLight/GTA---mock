import { CollisionWorld, COLLISION_TAG } from './Collision';
import {
  MAT,
  SHAPE,
  type Building,
  type BuildingBox,
  type Prop,
  type PropType,
  type Shape,
  type SignDef,
} from './types';

/**
 * 城市生成器的输出容器与几何辅助函数。
 * 生成器只通过它写入数据，因此所有坐标约定集中在这里：
 * 形状以 (x, y, z) 为基准点，y 是底面高度（quad/disc 为所在平面）。
 */
export class Build {
  readonly buildings: Building[] = [];
  readonly shapes: Shape[] = [];
  readonly props: Prop[] = [];
  readonly signs: SignDef[] = [];
  readonly collision = new CollisionWorld();

  /**
   * 立面盒子：参与窗格着色。solid 为 true 时按占地登记碰撞盒（同一栋楼只有底层盒子需要）。
   */
  facade(x0: number, z0: number, x1: number, z1: number, y0: number, y1: number, color: number, facade: number, solid = false): void {
    const box: BuildingBox = {
      x: (x0 + x1) / 2,
      y: y0,
      z: (z0 + z1) / 2,
      sx: x1 - x0,
      sy: y1 - y0,
      sz: z1 - z0,
      color,
      facade,
    };
    this.buildings.push({
      id: this.buildings.length,
      boxes: [box],
      x0,
      z0,
      x1,
      z1,
      height: y1,
    });
    if (solid) this.solid(x0, z0, x1, z1, 0, y1);
  }

  /** 以中心和尺寸登记立面盒子 */
  facadeC(cx: number, cz: number, sx: number, sz: number, y0: number, y1: number, color: number, facade: number, solid = false): void {
    this.facade(cx - sx / 2, cz - sz / 2, cx + sx / 2, cz + sz / 2, y0, y1, color, facade, solid);
  }

  /** 轴对齐盒子：用两个对角点在 XZ 上的范围与 y 区间给出 */
  box(x0: number, z0: number, x1: number, z1: number, y0: number, y1: number, color: number, mat: number = MAT.matte): void {
    this.shapes.push({ kind: SHAPE.box, mat, x: (x0 + x1) / 2, y: y0, z: (z0 + z1) / 2, sx: x1 - x0, sy: y1 - y0, sz: z1 - z0, yaw: 0, tilt: 0, color });
  }

  /** 中心尺寸盒子，可带朝向与倾角 */
  boxC(x: number, y: number, z: number, sx: number, sy: number, sz: number, color: number, mat: number = MAT.matte, yaw = 0, tilt = 0): void {
    this.shapes.push({ kind: SHAPE.box, mat, x, y, z, sx, sy, sz, yaw, tilt, color });
  }

  quad(x0: number, z0: number, x1: number, z1: number, y: number, mat: number, color = 0xffffff): void {
    this.shapes.push({ kind: SHAPE.quad, mat, x: (x0 + x1) / 2, y, z: (z0 + z1) / 2, sx: x1 - x0, sy: 0, sz: z1 - z0, yaw: 0, tilt: 0, color });
  }

  quadC(x: number, z: number, sx: number, sz: number, y: number, mat: number, yaw = 0, color = 0xffffff): void {
    this.shapes.push({ kind: SHAPE.quad, mat, x, y, z, sx, sy: 0, sz, yaw, tilt: 0, color });
  }

  disc(x: number, z: number, sx: number, sz: number, y: number, mat: number, color = 0xffffff): void {
    this.shapes.push({ kind: SHAPE.disc, mat, x, y, z, sx, sy: 0, sz, yaw: 0, tilt: 0, color });
  }

  cylinder(x: number, y: number, z: number, sx: number, sy: number, color: number, sz = sx, mat: number = MAT.matte): void {
    this.shapes.push({ kind: SHAPE.cylinder, mat, x, y, z, sx, sy, sz, yaw: 0, tilt: 0, color });
  }

  cone(x: number, y: number, z: number, sx: number, sy: number, color: number, mat: number = MAT.matte): void {    this.shapes.push({ kind: SHAPE.cone, mat, x, y, z, sx, sy, sz: sx, yaw: 0, tilt: 0, color });
  }

  dome(x: number, y: number, z: number, sx: number, sy: number, color: number, sz = sx): void {
    this.shapes.push({ kind: SHAPE.dome, mat: MAT.matte, x, y, z, sx, sy, sz, yaw: 0, tilt: 0, color });
  }

  /** 人字坡屋顶：屋脊沿朝向后的局部 Z 轴 */
  prism(x: number, y: number, z: number, sx: number, sy: number, sz: number, color: number, yaw = 0): void {
    this.shapes.push({ kind: SHAPE.prism, mat: MAT.matte, x, y, z, sx, sy, sz, yaw, tilt: 0, color });
  }

  /** 楔形坡道：沿朝向后的局部 −Z 方向升高（前端低、尾端高） */
  wedge(x: number, y: number, z: number, sx: number, sy: number, sz: number, color: number, yaw = 0): void {
    this.shapes.push({ kind: SHAPE.wedge, mat: MAT.matte, x, y, z, sx, sy, sz, yaw, tilt: 0, color });
  }

  prop(type: PropType, x: number, y: number, z: number, yaw = 0, scale = 1, color = 0): void {
    this.props.push({ type, x, y, z, yaw, scale, color });
    // 树干是实心的：人、车、子弹都穿不过去
    if (type === 'tree' || type === 'palm') {
      const r = (type === 'tree' ? 0.32 : 0.22) * scale;
      this.solid(x - r, z - r, x + r, z + r, y, y + 4, COLLISION_TAG.prop);
    }
  }

  sign(x: number, y: number, z: number, yaw: number, width: number, height: number, text: number, color: number, vertical = false): void {
    this.signs.push({ x, y, z, yaw, width, height, text, color, vertical });
  }

  /** 登记静态碰撞盒（占地的 XZ 范围与 y 区间） */
  solid(x0: number, z0: number, x1: number, z1: number, y0: number, y1: number, tag: number = COLLISION_TAG.building): void {
    this.collision.add(x0, y0, z0, x1, y1, z1, tag);
  }

  /**
   * 连接两点的细长杆件（斜拉索、支撑等），沿自身局部 Z 轴延伸。
   * 变换顺序是「绕 Y 转向 → 绕局部 X 轴倾斜」；局部 +Z 轴在倾角 tilt > 0 时向下，
   * 而 yaw 把 +Z 转向起点一侧，所以这里取正的仰角即可让终点一侧翘起。
   */
  strut(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, thickness: number, color: number): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dz = z1 - z0;
    const length = Math.hypot(dx, dy, dz);
    if (length < 1e-3) return;
    const yaw = Math.atan2(-dx, -dz);
    const tilt = Math.atan2(dy, Math.hypot(dx, dz));
    this.shapes.push({
      kind: SHAPE.box,
      mat: MAT.matte,
      // 盒子的 y 是底面；倾斜很小的杆件直接用中点当作底面，误差不超过杆件厚度的一半
      x: (x0 + x1) / 2,
      y: (y0 + y1) / 2 - thickness / 2,
      z: (z0 + z1) / 2,
      sx: thickness,
      sy: thickness,
      sz: length,
      yaw,
      tilt,
      color,
    });
  }
}
