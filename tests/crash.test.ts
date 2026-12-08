import { describe, expect, it } from 'vitest';
import { generateCity } from '@/world/CityGenerator';
import { gridX } from '@/world/constants';
import { World } from '@/World';
import { Actor } from '@/entities/Actor';
import { Vehicle, collideVehicles, stepVehicle } from '@/entities/Vehicle';
import { randomLook } from '@/systems/TrafficSystem';

const city = generateCity();
/** 一条南北向道路的路面上，拿来放车和人不碍事 */
const ROAD_X = gridX(7);
const ROAD_Z = -100;

/** 一个空场景：世界与记下来的热度 */
function scene(): { world: World; crimes: number[] } {
  const world = new World(city);
  const crimes: number[] = [];
  world.onCrime = (amount) => crimes.push(amount);
  return { world, crimes };
}

function playerCar(world: World): Vehicle {
  const car = world.spawnVehicle('sports', 0, 0, 0);
  car.controller = 'player';
  return car;
}

/** 一辆与玩家车头尾相接的车，center 是两车中心的间距（米） */
function facing(world: World, type: 'police' | 'sedan', center: number): Vehicle {
  return world.spawnVehicle(type, 0, -center, 0);
}

/** 在路上把车推进一步：给定的油门/刹车，车头朝北 */
function drive(world: World, car: Vehicle, seconds: number, input: { throttle?: number; brake?: number }): void {
  car.handbrake = false;
  car.throttle = input.throttle ?? 0;
  car.brake = input.brake ?? 0;
  for (let i = 0; i < Math.round(seconds * 60); i++) stepVehicle(world, car, 1 / 60);
}

describe('车靠自己挣来的速度', () => {
  it('踩油门加起来的速度都算挣来的；松开油门之后它跟着车速一起变小', () => {
    const { world } = scene();
    const car = playerCar(world);
    car.pos.set(ROAD_X, 0, ROAD_Z);
    drive(world, car, 2, { throttle: 1 });
    expect(car.speed).toBeGreaterThan(15);
    expect(car.earned).toBeCloseTo(car.speed, 5);
    const top = car.speed;
    drive(world, car, 3, {});
    expect(car.speed).toBeLessThan(top);
    expect(car.earned).toBeCloseTo(car.speed, 5);
  });

  it('刹停之后就没有挣来的速度了；刹车按到底是倒挡，倒车的速度同样算挣来的', () => {
    const { world } = scene();
    const car = playerCar(world);
    car.pos.set(ROAD_X, 0, ROAD_Z);
    drive(world, car, 2, { throttle: 1 });
    car.handbrake = false;
    car.throttle = 0;
    car.brake = 1;
    for (let i = 0; car.speed > 1 && i < 300; i++) stepVehicle(world, car, 1 / 60);
    expect(car.speed).toBeLessThanOrEqual(1);
    expect(Math.abs(car.earned)).toBeLessThanOrEqual(Math.abs(car.speed) + 1e-9);
    drive(world, car, 2, { brake: 1 });
    expect(car.speed).toBeLessThan(-5);
    expect(car.earned).toBeCloseTo(car.speed, 5);
  });

  it('停在原地被警车撞得滑出去：车速有了，挣来的速度还是零', () => {
    const { world, crimes } = scene();
    const car = playerCar(world);
    const cop = facing(world, 'police', 4);
    cop.vel.set(0, 0, 12);
    collideVehicles(world, car, cop);
    expect(car.vel.length()).toBeGreaterThan(3);
    drive(world, car, 1, {});
    expect(Math.abs(car.speed)).toBeGreaterThan(2);
    expect(crimes).toEqual([]);
    // 滑出去的车顶上前面的一辆车：也不算
    car.pos.set(0, 0, 0);
    const sedan = facing(world, 'sedan', 4);
    collideVehicles(world, car, sedan);
    expect(crimes).toEqual([]);
    expect(sedan.lastHitByPlayer).toBe(false);
    expect(car.earned).toBe(0);
  });

  it('开着车撞慢了，挣来的速度按同样的比例变少', () => {
    const { world } = scene();
    const car = playerCar(world);
    car.pos.set(ROAD_X, 0, ROAD_Z);
    drive(world, car, 2, { throttle: 1 });
    const before = car.speed;
    // 前面横着一辆停着的公交车：质量是跑车的四倍，车尾刚被跑车车头顶到
    const bus = world.spawnVehicle('bus', car.pos.x, car.pos.z - car.spec.length / 2 - 1.25 + 0.3, Math.PI / 2);
    collideVehicles(world, car, bus);
    stepVehicle(world, car, 1 / 60);
    expect(Math.abs(car.speed)).toBeLessThan(before * 0.6);
    expect(Math.abs(car.earned)).toBeLessThanOrEqual(Math.abs(car.speed) + 1e-9);
    expect(Math.abs(car.earned)).toBeGreaterThan(0);
  });
});

describe('撞车的归属', () => {
  it('警车撞上停着不动的玩家车：不加热度，警车也不算被玩家打过', () => {
    const { world, crimes } = scene();
    const car = playerCar(world);
    const cop = facing(world, 'police', 4);
    cop.vel.set(0, 0, 12);
    collideVehicles(world, car, cop);
    expect(crimes).toEqual([]);
    expect(cop.lastHitByPlayer).toBe(false);
  });

  it('玩家开车撞警车：加热度，警车算被玩家打过', () => {
    const { world, crimes } = scene();
    const car = playerCar(world);
    car.vel.set(0, 0, -12);
    car.speed = 12;
    car.earned = 12;
    const cop = facing(world, 'police', 4);
    collideVehicles(world, car, cop);
    expect(crimes).toEqual([12]);
    expect(cop.lastHitByPlayer).toBe(true);
  });

  it('开着车被警车追尾不算玩家的；接着顶上前面的车才算', () => {
    const { world, crimes } = scene();
    const car = playerCar(world);
    car.vel.set(0, 0, -15);
    car.speed = 15;
    car.earned = 15;
    // 警车在后面，开得更快
    const rammer = world.spawnVehicle('police', 0, 4, 0);
    rammer.vel.set(0, 0, -22);
    collideVehicles(world, car, rammer);
    expect(crimes).toEqual([]);
    expect(rammer.lastHitByPlayer).toBe(false);
    car.pos.set(0, 0, 0);
    car.vel.set(0, 0, -6);
    car.speed = 6;
    car.earned = 6;
    const sedan = facing(world, 'sedan', 4);
    world.time = 0.6;
    collideVehicles(world, car, sedan);
    expect(crimes).toEqual([2]);
    expect(sedan.lastHitByPlayer).toBe(true);
  });

  it('倒车撞到后面的车也算司机的', () => {
    const { world, crimes } = scene();
    const car = playerCar(world);
    car.vel.set(0, 0, 6);
    car.speed = -6;
    car.earned = -6;
    const sedan = world.spawnVehicle('sedan', 0, 4, 0);
    collideVehicles(world, car, sedan);
    expect(crimes).toEqual([2]);
  });
});

describe('车撞到人', () => {
  const roll = (world: World, car: Vehicle, earned: number): Actor => {
    // 车头朝北，往前走 6 米/秒；earned 是其中靠自己挣来的部分
    car.pos.set(ROAD_X, 0, ROAD_Z);
    car.vel.set(0, 0, -6);
    car.speed = 6;
    car.earned = earned;
    const cop = world.addActor(new Actor('cop', randomLook('cop')));
    cop.pos.set(ROAD_X, 0, ROAD_Z - 1.5);
    world.updateVehicles(1e-6);
    return cop;
  };

  it('自己开的车压到警察：记在玩家头上', () => {
    const { world, crimes } = scene();
    const car = playerCar(world);
    const cop = roll(world, car, 6);
    expect(cop.airborne).toBe(true);
    expect(crimes).toEqual([22, 26]);
  });

  it('停着被警车顶走的车压到警察：人照样被撞，但不记在玩家头上', () => {
    const { world, crimes } = scene();
    const car = playerCar(world);
    const cop = roll(world, car, 0);
    expect(cop.airborne).toBe(true);
    expect(crimes).toEqual([]);
  });
});
