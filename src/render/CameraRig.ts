import { Euler, Vector3 } from 'three';
import { clamp, damp, dampAngle, wrapAngle } from '@/core/math';
import type { Input } from '@/core/Input';
import type { CityData } from '@/world/types';
import { groundHeight } from '@/world/ground';

/**
 * 第三人称摄像机。
 * yaw、pitch 是视线方向（与相机的 rotation.y / rotation.x 一致）：鼠标右移视线右转、上移视线上抬。
 * 摄像机始终位于枢轴的后上方；枢轴到摄像机之间被建筑挡住时，把摄像机拉近到障碍物之前。
 */

export type CameraMode = 'foot' | 'aim' | 'vehicle';

const UP = new Vector3(0, 1, 0);

export class CameraRig {
  yaw = 0;
  pitch = -0.14;
  sensitivity = 1;
  invertY = false;
  shakeEnabled = true;
  /** 摄像机抖动的强度，随时间衰减 */
  shake = 0;
  /** 车内视角：鼠标静止超过一会儿之后自动回到车头朝向 */
  freeLookTimer = 0;
  readonly position = new Vector3();
  /** 视线的水平前方向量 */
  readonly forward = new Vector3();
  /** 视线的水平右方向量 */
  readonly right = new Vector3();
  fov = 60;

  private distance = 4.6;
  private allowedDistance = 4.6;
  private readonly pivot = new Vector3();
  private readonly delta = { dx: 0, dy: 0 };

  /**
   * @param input     为 null 时不读取鼠标（过场、暂停）
   * @param target    跟随的对象（角色的脚底或车辆的接地点）
   * @param targetYaw 对象的朝向，车内视角自动回正时用
   */
  update(dt: number, input: Input | null, mode: CameraMode, target: Vector3, targetYaw: number, targetSpeed: number, city: CityData, lookBack = false): void {
    if (input) {
      input.consumeMouseDelta(this.delta);
      const sens = 0.0023 * this.sensitivity;
      this.yaw -= this.delta.dx * sens;
      this.pitch -= (this.invertY ? -1 : 1) * this.delta.dy * sens;
      if (mode === 'vehicle' && Math.abs(this.delta.dx) + Math.abs(this.delta.dy) > 0.5) this.freeLookTimer = 1.5;
    }
    this.yaw = wrapAngle(this.yaw);
    const low = mode === 'vehicle' ? -1.05 : -1.25;
    const high = mode === 'vehicle' ? 0.55 : 1.15;
    this.pitch = clamp(this.pitch, low, high);

    let wantDistance = 4.6;
    let height = 1.5;
    let side = 0;
    if (mode === 'vehicle') {
      wantDistance = 6.4 + Math.min(6, targetSpeed * 0.055);
      height = 1.15;
      this.freeLookTimer -= dt;
      if (this.freeLookTimer <= 0) this.yaw = dampAngle(this.yaw, targetYaw, 2.4, dt);
    } else if (mode === 'aim') {
      wantDistance = 2.4;
      side = 0.6;
    }
    this.distance = damp(this.distance, wantDistance, 7, dt);

    const viewYaw = this.yaw + (lookBack ? Math.PI : 0);
    const cosPitch = Math.cos(this.pitch);
    const dirX = -Math.sin(viewYaw) * cosPitch;
    const dirY = Math.sin(this.pitch);
    const dirZ = -Math.cos(viewYaw) * cosPitch;

    this.pivot.set(target.x, target.y + height, target.z);
    this.pivot.x += Math.cos(viewYaw) * side;
    this.pivot.z -= Math.sin(viewYaw) * side;

    const back = this.distance;
    const hit = city.collision.raycast(this.pivot.x, this.pivot.y, this.pivot.z, -dirX * back, -dirY * back, -dirZ * back);
    const allowed = hit ? Math.max(0.5, hit.t - 0.35) : back;
    // 被挡住时立刻拉近，离开遮挡后缓慢拉远
    this.allowedDistance = allowed < this.allowedDistance ? allowed : damp(this.allowedDistance, allowed, 5, dt);
    const d = Math.min(this.distance, this.allowedDistance);
    this.position.set(this.pivot.x - dirX * d, this.pivot.y - dirY * d, this.pivot.z - dirZ * d);

    // 不钻到地面以下
    const ground = groundHeight(city, this.position.x, this.position.z);
    if (!Number.isNaN(ground) && this.position.y < ground + 0.35) this.position.y = ground + 0.35;

    if (this.shake > 0.001) {
      const s = this.shakeEnabled ? this.shake : 0;
      this.position.x += (Math.random() - 0.5) * s;
      this.position.y += (Math.random() - 0.5) * s;
      this.position.z += (Math.random() - 0.5) * s;
      this.shake *= Math.exp(-7 * dt);
    }
    this.forward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    this.right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    this.fov = damp(this.fov, mode === 'aim' ? 50 : 60 + Math.min(14, targetSpeed * 0.22), 4, dt);
  }

  private readonly euler = new Euler(0, 0, 0, 'YXZ');

  /** 把推算结果写进相机 */
  apply(camera: { position: Vector3; rotation: Euler; fov: number; updateProjectionMatrix(): void; up: Vector3 }): void {
    camera.position.copy(this.position);
    this.euler.set(this.pitch, this.yaw, 0, 'YXZ');
    camera.rotation.copy(this.euler);
    camera.up.copy(UP);
    if (camera.fov !== this.fov) {
      camera.fov = this.fov;
      camera.updateProjectionMatrix();
    }
  }
}
