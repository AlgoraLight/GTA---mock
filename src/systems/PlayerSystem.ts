import { Vector3 } from 'three';
import { damp, dampAngle, yawFromDir } from '@/core/math';
import type { Input } from '@/core/Input';
import { OUTFITS, WEAPON_IDS, WEAPONS, type WeaponId, type WeaponSpec } from '@/data/gameplay';
import { Actor } from '@/entities/Actor';
import type { Vehicle } from '@/entities/Vehicle';
import { CameraRig } from '@/render/CameraRig';
import type { Pickup, World } from '@/World';

/**
 * 玩家：步行、瞄准射击、近战、上下车与抢车、武器与弹药、金钱、拾取。
 * 相机由 CameraRig 负责；本系统只读它的朝向来决定移动方向和弹道。
 */

export interface WeaponState {
  owned: boolean;
  clip: number;
  reserve: number;
}

export interface PlayerStats {
  kills: number;
  copKills: number;
  carsJacked: number;
  missionsPassed: number;
  packages: number;
  wasted: number;
  busted: number;
}

const FIRE_ORIGIN = new Vector3();
const MUZZLE = new Vector3();

/** 射线与轴对齐包围盒的最近交点距离；不相交返回 null */
function rayBox(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): number | null {
  let tmin = 0;
  let tmax = Infinity;
  const axes = [ox, oy, oz];
  const dirs = [dx, dy, dz];
  const mins = [minX, minY, minZ];
  const maxs = [maxX, maxY, maxZ];
  for (let k = 0; k < 3; k++) {
    if (Math.abs(dirs[k]) < 1e-9) {
      if (axes[k] < mins[k] || axes[k] > maxs[k]) return null;
      continue;
    }
    let t1 = (mins[k] - axes[k]) / dirs[k];
    let t2 = (maxs[k] - axes[k]) / dirs[k];
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }
  return tmin;
}

/** 射线与载具（有朝向的盒子）的交点距离 */
function rayVehicle(v: Vehicle, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): number | null {
  const c = Math.cos(v.yaw);
  const s = Math.sin(v.yaw);
  const rx = ox - v.pos.x;
  const rz = oz - v.pos.z;
  const hw = v.spec.width / 2;
  const hl = v.spec.length / 2;
  return rayBox(c * rx - s * rz, oy - v.pos.y, s * rx + c * rz, c * dx - s * dz, dy, s * dx + c * dz, -hw, 0, -hl, hw, v.spec.height, hl);
}

/**
 * 即时命中的射击：从 (ox, oy, oz) 沿 (dx, dy, dz) 发射，取静态世界、角色、载具里最近的命中。
 * 弹道的视觉效果从枪口 (mx, my, mz) 画到命中点。
 */
export function fireHitscan(world: World, shooter: Actor, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, spec: WeaponSpec, source: { actor: Actor | null; player: boolean }, mx: number, my: number, mz: number): void {
  for (let pellet = 0; pellet < spec.pellets; pellet++) {
    let sx = dx;
    let sy = dy;
    let sz = dz;
    if (spec.spread > 0) {
      sx += (Math.random() - 0.5) * 2 * spec.spread;
      sy += (Math.random() - 0.5) * 2 * spec.spread;
      sz += (Math.random() - 0.5) * 2 * spec.spread;
      const length = Math.hypot(sx, sy, sz);
      sx /= length;
      sy /= length;
      sz /= length;
    }
    let best = spec.range;
    let hitActor: Actor | null = null;
    let hitVehicle: Vehicle | null = null;
    const hit = world.collision.raycast(ox, oy, oz, sx * best, sy * best, sz * best);
    if (hit) best = hit.t;
    for (const actor of world.actors) {
      if (actor === shooter || !actor.alive || actor.vehicle) continue;
      const t = rayBox(ox, oy, oz, sx, sy, sz, actor.pos.x - 0.36, actor.pos.y, actor.pos.z - 0.36, actor.pos.x + 0.36, actor.pos.y + 1.8, actor.pos.z + 0.36);
      if (t !== null && t < best) {
        best = t;
        hitActor = actor;
        hitVehicle = null;
      }
    }
    for (const vehicle of world.vehicles) {
      if (vehicle === shooter.vehicle) continue;
      const t = rayVehicle(vehicle, ox, oy, oz, sx, sy, sz);
      if (t !== null && t < best) {
        best = t;
        hitVehicle = vehicle;
        hitActor = null;
      }
    }
    const ex = ox + sx * best;
    const ey = oy + sy * best;
    const ez = oz + sz * best;
    world.emitFx('tracer', mx, my, mz, 1, ex, ey, ez);
    if (hitActor) {
      world.emitFx('hit', ex, ey, ez, 0.6);
      world.damageActor(hitActor, spec.damage, { actor: source.actor, player: source.player }, sx * 1.4, 0, sz * 1.4);
    } else if (hitVehicle) {
      world.emitFx('impact', ex, ey, ez, 0.5);
      world.damageVehicle(hitVehicle, spec.damage * 0.8, { actor: source.actor, player: source.player });
    } else if (hit) {
      world.emitFx('impact', ex, ey, ez, 0.5);
    }
  }
  world.emitFx('shot', mx, my, mz, 1, 0, 0, 0, WEAPON_IDS.indexOf(spec.id));
}

/**
 * 朝 target 开一枪，命中概率由 accuracy（0–1）决定：偏差的大小保证脱靶时打不中。
 * 目标在移动时更难打中（跑动约减三成，车速越快越明显）；AI 的枪伤取武器伤害的六成，被围攻时不至于两轮齐射就没命。
 */
export function aiShoot(world: World, shooter: Actor, target: Actor, spec: WeaponSpec, accuracy: number): void {
  const muzzle = shooter.muzzle(MUZZLE);
  const ox = shooter.pos.x;
  const oy = shooter.pos.y + 1.35 * shooter.scale;
  const oz = shooter.pos.z;
  const tx = target.vehicle ? target.vehicle.pos.x : target.pos.x;
  const ty = (target.vehicle ? target.vehicle.pos.y + 0.9 : target.pos.y + 1.15 * target.scale) - oy;
  const tz = target.vehicle ? target.vehicle.pos.z : target.pos.z;
  const dx = tx - ox;
  const dz = tz - oz;
  const dist = Math.hypot(dx, ty, dz);
  const move = Math.hypot(target.vel.x, target.vel.z) + (target.vehicle ? Math.abs(target.vehicle.speed) : 0);
  const effective = accuracy * (1 - Math.min(0.45, Math.max(0, move / 20)));
  // 横向偏差取 ±0.45 m：accuracy 为 1 时正中，为 0 时必然偏出
  const miss = (Math.random() > effective ? 0.55 + Math.random() * 0.5 : Math.random() * 0.3) * (Math.random() < 0.5 ? -1 : 1);
  const len = Math.hypot(dx, dz) || 1;
  const px = -dz / len;
  const pz = dx / len;
  const sideStep = miss;
  const up = ty / dist + (Math.random() - 0.5) * 0.02;
  const dirX = dx / dist + (px * sideStep) / dist;
  const dirY = up;
  const dirZ = dz / dist + (pz * sideStep) / dist;
  const length = Math.hypot(dirX, dirY, dirZ);
  shooter.recoil = 1;
  fireHitscan(world, shooter, ox, oy, oz, dirX / length, dirY / length, dirZ / length, { ...spec, pellets: 1, spread: 0, damage: spec.damage * 0.6 }, { actor: shooter, player: false }, muzzle.x, muzzle.y, muzzle.z);
}

export class PlayerSystem {
  readonly actor: Actor = new Actor('player', { ...OUTFITS.player });
  vehicle: Vehicle | null = null;
  money = 250;
  readonly weapons: Record<WeaponId, WeaponState> = {
    fist: { owned: true, clip: 0, reserve: 0 },
    pistol: { owned: false, clip: 0, reserve: 0 },
    smg: { owned: false, clip: 0, reserve: 0 },
    shotgun: { owned: false, clip: 0, reserve: 0 },
    rifle: { owned: false, clip: 0, reserve: 0 },
  };
  weapon: WeaponId = 'fist';
  reloading = 0;
  readonly camera = new CameraRig();
  readonly stats: PlayerStats = { kills: 0, copKills: 0, carsJacked: 0, missionsPassed: 0, packages: 0, wasted: 0, busted: 0 };
  readonly collectedPackages = new Set<number>();
  /** 车外开枪计入热度的限频计时 */
  private gunfireHeatTimer = 0;
  private hornTimer = 0;
  /** 本帧的射击请求（界面与音频用） */
  firedThisFrame = false;
  onNotify: (text: string, kind?: string) => void = () => {};

  /** 在指定位置开始一局。不碰金钱、武器与弹药：新开局由 Game 清空，读档则要保留读回的值 */
  reset(world: World, x: number, z: number, yaw: number): void {
    const a = this.actor;
    a.pos.set(x, world.groundAt(x, z), z);
    a.yaw = yaw;
    a.vel.set(0, 0, 0);
    a.health = a.maxHealth;
    a.armor = 0;
    a.setState('idle');
    a.airborne = false;
    a.lie = 0;
    this.vehicle = null;
    this.reloading = 0;
    this.camera.yaw = yaw;
    this.camera.pitch = -0.14;
    world.player = a;
    if (!world.actors.includes(a)) world.addActor(a);
  }

  giveWeapon(id: WeaponId, ammo: number): void {
    const state = this.weapons[id];
    const spec = WEAPONS[id];
    const wasOwned = state.owned;
    state.owned = true;
    if (!wasOwned) {
      state.clip = spec.mag;
      state.reserve = ammo;
    } else {
      state.reserve += ammo;
    }
    if (!wasOwned) this.weapon = id;
    this.actor.weapon = this.weapon;
  }

  private collect(pickup: Pickup): boolean {
    const a = this.actor;
    switch (pickup.kind) {
      case 'cash':
        this.money += pickup.amount;
        this.onNotify(`+$${pickup.amount}`, 'money');
        return true;
      case 'package':
        this.money += pickup.amount;
        this.collectedPackages.add(pickup.id);
        this.stats.packages++;
        this.onNotify(`找到隐藏包裹 +$${pickup.amount}（${this.stats.packages}/15）`, 'package');
        return true;
      case 'health':
        if (a.health >= a.maxHealth) return false;
        a.health = Math.min(a.maxHealth, a.health + 50);
        return true;
      case 'armor':
        if (a.armor >= 100) return false;
        a.armor = Math.min(100, a.armor + 50);
        return true;
      case 'weapon':
        if (pickup.item) this.giveWeapon(pickup.item, WEAPONS[pickup.item].mag * 2);
        return true;
      default:
        return false;
    }
  }

  private reload(): void {
    const state = this.weapons[this.weapon];
    const spec = WEAPONS[this.weapon];
    if (this.reloading > 0 || state.clip >= spec.mag || state.reserve <= 0) return;
    this.reloading = spec.reloadTime;
  }

  /** 直接切到一把已经持有的武器（支线活动发枪之后用）；没持有的不变 */
  equip(id: WeaponId): void {
    if (this.weapons[id].owned) this.selectWeapon(id);
  }

  private selectWeapon(id: WeaponId): void {
    if (!this.weapons[id].owned || id === this.weapon) return;
    this.weapon = id;
    this.actor.weapon = id;
    this.reloading = 0;
  }

  /** 离玩家最近、可以上车的一辆车 */
  private nearestVehicle(world: World): Vehicle | null {
    const a = this.actor;
    let best: Vehicle | null = null;
    let bestDistance = Infinity;
    for (const vehicle of world.vehicles) {
      if (vehicle.wrecked || vehicle.inWater || Math.abs(vehicle.pos.y - a.pos.y) > 2) continue;
      const dx = vehicle.pos.x - a.pos.x;
      const dz = vehicle.pos.z - a.pos.z;
      const reach = vehicle.spec.length / 2 + 1.9;
      if (dx * dx + dz * dz > reach * reach) continue;
      const distance = Math.hypot(dx, dz);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = vehicle;
      }
    }
    return best;
  }

  private enterVehicle(world: World, vehicle: Vehicle): void {
    const a = this.actor;
    const driver = vehicle.driver;
    if (driver && driver !== a) {
      // 抢车：把司机拽下来，乘客也跟着下车逃跑
      world.crime(driver.role === 'cop' ? 40 : 14);
      for (const passenger of [...vehicle.passengers]) {
        if (!passenger || passenger === a) continue;
        world.leaveVehicle(passenger);
        if (passenger.role === 'ped') {
          passenger.threatX = a.pos.x;
          passenger.threatZ = a.pos.z;
          passenger.panicTime = 10;
          passenger.setState('flee');
        } else {
          passenger.setState('chase');
        }
      }
      this.stats.carsJacked++;
    }
    world.enterVehicle(a, vehicle, 0);
    vehicle.controller = 'player';
    vehicle.handbrake = false;
    vehicle.throttle = 0;
    vehicle.brake = 0;
    vehicle.siren = false;
    vehicle.panicTime = 0;
    vehicle.path = null;
    this.vehicle = vehicle;
    a.lie = 0;
  }

  /** 下车并把车停住。不要求正在游玩：回到标题画面与重生时也要用它清掉对车辆的引用 */
  exitVehicle(world: World): void {
    const vehicle = this.vehicle;
    if (!vehicle) return;
    world.leaveVehicle(this.actor);
    vehicle.controller = 'none';
    vehicle.throttle = 0;
    vehicle.brake = 0;
    vehicle.steerInput = 0;
    vehicle.handbrake = true;
    this.vehicle = null;
    this.camera.freeLookTimer = 0;
  }

  private updateOnFoot(world: World, input: Input, dt: number): void {
    const a = this.actor;
    const cam = this.camera;
    const aiming = input.actionDown('aim') && this.weapon !== 'fist';
    const speed = a.airborne ? 8.4 : aiming ? 2.7 : input.actionDown('sprint') ? 8.4 : 5.6;
    const throttle = input.throttleAxis();
    const steer = input.steerAxis();
    let mx = cam.forward.x * throttle + cam.right.x * steer;
    let mz = cam.forward.z * throttle + cam.right.z * steer;
    const length = Math.hypot(mx, mz);
    if (length > 1) {
      mx /= length;
      mz /= length;
    }
    const rate = a.airborne ? 2.5 : 13;
    a.vel.x = damp(a.vel.x, mx * speed, rate, dt);
    a.vel.z = damp(a.vel.z, mz * speed, rate, dt);
    if (input.actionHit('jump') && !a.airborne) {
      a.airborne = true;
      a.vy = 6.6;
    }
    a.aiming = aiming;
    a.aimPitch = cam.pitch;
    a.aimYaw = cam.yaw;
    if (aiming) {
      a.yaw = dampAngle(a.yaw, cam.yaw, 16, dt);
    } else if (length > 0.1) {
      a.yaw = dampAngle(a.yaw, yawFromDir(mx, mz), 11, dt);
    }
    if (a.state !== 'down') a.setState(a.speed > 6.4 ? 'run' : a.speed > 0.4 ? 'walk' : 'idle');

    // 射击
    const spec = WEAPONS[this.weapon];
    if (this.weapon === 'fist') {
      if (input.actionDown('attack') && a.fireCooldown <= 0 && !a.airborne) {
        a.fireCooldown = spec.cooldown;
        a.recoil = 1;
        this.punch(world);
      }
    } else {
      const want = spec.auto ? input.actionDown('attack') : input.actionHit('attack');
      const state = this.weapons[this.weapon];
      if (want && a.fireCooldown <= 0 && this.reloading <= 0) {
        if (state.clip <= 0) {
          if (state.reserve > 0) this.reload();
          a.fireCooldown = 0.25;
        } else {
          state.clip--;
          a.fireCooldown = spec.cooldown;
          a.recoil = 1;
          this.firedThisFrame = true;
          const muzzle = a.muzzle(MUZZLE);
          const cosPitch = Math.cos(cam.pitch);
          FIRE_ORIGIN.copy(cam.position);
          fireHitscan(world, a, FIRE_ORIGIN.x, FIRE_ORIGIN.y, FIRE_ORIGIN.z, cam.forward.x * cosPitch, Math.sin(cam.pitch), cam.forward.z * cosPitch, spec, { actor: a, player: true }, muzzle.x, muzzle.y, muzzle.z);
          if (this.gunfireHeatTimer <= 0) {
            world.crime(4);
            this.gunfireHeatTimer = 2.5;
          }
          cam.shake = Math.max(cam.shake, this.weapon === 'shotgun' ? 0.09 : 0.03);
        }
      }
      if (state.clip === 0 && state.reserve > 0 && this.reloading <= 0) this.reload();
    }
  }

  /** 近战：打中身前最近的一个角色 */
  private punch(world: World): void {
    const a = this.actor;
    const fx = -Math.sin(a.yaw);
    const fz = -Math.cos(a.yaw);
    let best: Actor | null = null;
    let bestDistance = 2.1;
    for (const actor of world.actors) {
      if (actor === a || !actor.alive || actor.vehicle) continue;
      const dx = actor.pos.x - a.pos.x;
      const dz = actor.pos.z - a.pos.z;
      const distance = Math.hypot(dx, dz);
      if (distance > bestDistance || (dx * fx + dz * fz) / (distance || 1) < 0.35) continue;
      best = actor;
      bestDistance = distance;
    }
    world.emitFx('punch', a.pos.x + fx * 1.1, a.pos.y + 1.3, a.pos.z + fz * 1.1, best ? 1 : 0.4);
    if (best) world.damageActor(best, WEAPONS.fist.damage, { actor: a, player: true }, fx * 2.4, 1.3, fz * 2.4);
  }

  private updateInVehicle(world: World, input: Input, dt: number): void {
    const vehicle = this.vehicle;
    if (!vehicle) return;
    const a = this.actor;
    vehicle.throttle = input.actionDown('forward') ? 1 : 0;
    vehicle.brake = input.actionDown('back') ? 1 : 0;
    vehicle.steerInput = -input.steerAxis();
    vehicle.handbrake = input.actionDown('jump');
    // 喇叭
    this.hornTimer -= dt;
    if (input.actionDown('horn') && this.hornTimer <= 0) {
      this.hornTimer = 0.55;
      world.emitFx('horn', vehicle.pos.x, vehicle.pos.y + 1, vehicle.pos.z, 1);
    }
    // 驾车射击：沿视线方向
    const spec = WEAPONS[this.weapon];
    if (this.weapon !== 'fist') {
      const state = this.weapons[this.weapon];
      const want = spec.auto ? input.actionDown('attack') : input.actionHit('attack');
      if (want && a.fireCooldown <= 0 && this.reloading <= 0 && state.clip > 0) {
        state.clip--;
        a.fireCooldown = spec.cooldown * 1.4;
        a.recoil = 1;
        this.firedThisFrame = true;
        const muzzle = a.muzzle(MUZZLE);
        const cam = this.camera;
        const cosPitch = Math.cos(cam.pitch);
        fireHitscan(world, a, cam.position.x, cam.position.y, cam.position.z, cam.forward.x * cosPitch, Math.sin(cam.pitch), cam.forward.z * cosPitch, { ...spec, spread: spec.spread * 3 }, { actor: a, player: true }, muzzle.x, muzzle.y, muzzle.z);
        if (this.gunfireHeatTimer <= 0) {
          world.crime(4);
          this.gunfireHeatTimer = 2.5;
        }
      }
    }
    a.aiming = false;
    a.setState('sit');
  }

  /** @param active 游戏是否正在接受输入（暂停时为 false，只更新计时） */
  update(world: World, input: Input, dt: number, active: boolean): void {
    const a = this.actor;
    this.firedThisFrame = false;
    if (this.reloading > 0) {
      this.reloading -= dt;
      if (this.reloading <= 0) {
        const state = this.weapons[this.weapon];
        const spec = WEAPONS[this.weapon];
        const need = spec.mag - state.clip;
        const take = Math.min(need, state.reserve);
        state.clip += take;
        state.reserve -= take;
      }
    }
    this.gunfireHeatTimer -= dt;
    if (active && a.alive) {
      if (this.vehicle) {
        if (input.actionHit('enterExit')) this.exitVehicle(world);
        else this.updateInVehicle(world, input, dt);
      } else {
        if (input.actionHit('enterExit')) {
          const vehicle = this.nearestVehicle(world);
          if (vehicle) this.enterVehicle(world, vehicle);
        }
        if (!this.vehicle) this.updateOnFoot(world, input, dt);
      }
      // 切换武器
      const wheel = input.consumeWheel();
      if (wheel !== 0) {
        const step = wheel > 0 ? 1 : -1;
        let index = WEAPON_IDS.indexOf(this.weapon);
        for (let k = 0; k < WEAPON_IDS.length; k++) {
          index = (index + step + WEAPON_IDS.length) % WEAPON_IDS.length;
          if (this.weapons[WEAPON_IDS[index]].owned) break;
        }
        this.selectWeapon(WEAPON_IDS[index]);
      }
      for (let k = 0; k < 5; k++) {
        if (input.wasPressed(`Digit${k + 1}`)) this.selectWeapon(WEAPON_IDS[k]);
      }
      if (input.actionHit('reload')) this.reload();
      a.weapon = this.weapon;
    }
    world.updateActorCommon(a, dt);
    if (!a.vehicle) world.moveActor(a, dt);
    else a.vel.set(0, 0, 0);
    this.camera.update(dt, active && a.alive ? input : null, this.vehicle ? 'vehicle' : a.aiming ? 'aim' : 'foot', this.vehicle ? this.vehicle.pos : a.pos, this.vehicle ? this.vehicle.yaw : a.yaw, this.vehicle ? Math.abs(this.vehicle.speed) : a.speed, world.city, this.vehicle !== null && input.actionDown('aim'));
  }

  /** 把拾取、击杀等回调接到世界上 */
  attach(world: World): void {
    world.player = this.actor;
    if (!world.actors.includes(this.actor)) world.addActor(this.actor);
    world.onPickup = (pickup) => this.collect(pickup);
    world.onKill = (_victim, byPlayer) => {
      if (!byPlayer) return;
      this.stats.kills++;
      if (_victim.role === 'cop') this.stats.copKills++;
    };
  }
}
