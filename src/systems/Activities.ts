import { SHOP_WEAPONS, WEAPONS, type WeaponId } from '@/data/gameplay';
import type { PlayerSystem } from '@/systems/PlayerSystem';
import type { PoliceSystem } from '@/systems/PoliceSystem';
import { SideActivities } from '@/systems/SideActivities';
import type { MissionBlip, MissionMarker } from '@/systems/MissionSystem';
import { tr } from '@/ui/strings';
import type { World } from '@/World';

/**
 * 城市里的固定互动点：武器店、喷漆店、安全屋。
 * 走到（或把车开到）标记附近时给出提示，按 E 触发。出租车任务、暴走挑战与特技坡道（SideActivities）
 * 也挂在这里：游戏只认这一个入口，提示、互动与每帧更新都从这里转过去。
 */

const SPRAY_COST = 100;
const ARMOR_COST = 500;

interface ShopItem {
  label: string;
  price: number;
  buy: () => boolean;
}

export class Activities {
  private readonly shopNode: HTMLElement;
  private readonly shopList: HTMLElement;
  /** 界面是否正开着 */
  shopOpen = false;
  onBought: (text: string) => void = () => {};
  onSaved: () => void = () => {};
  /** 支线活动 */
  readonly side: SideActivities;
  /** 玩家点了「离开」：界面关闭后由游戏回到游玩状态 */
  onClose: () => void = () => {};

  constructor(
    root: HTMLElement,
    private readonly world: World,
    private readonly players: PlayerSystem,
    private readonly police: PoliceSystem,
  ) {
    this.side = new SideActivities(world, players);
    this.shopNode = document.createElement('div');
    this.shopNode.id = 'shop';
    this.shopNode.className = 'screen';
    // 面板上的两处文字由 renderShop() 每次打开时按当前语言写
    this.shopNode.innerHTML = '<div class="panel"><h2 class="nb-display"></h2><div class="menu" id="shop-list"></div><div class="menu" style="margin-top:14px"><button class="nb-btn" id="shop-close"></button></div></div>';
    root.appendChild(this.shopNode);
    this.shopList = this.shopNode.querySelector('#shop-list')!;
    this.shopNode.querySelector('#shop-close')!.addEventListener('click', () => {
      this.closeShop();
      this.onClose();
    });
  }

  private place(id: string): { x: number; z: number } | null {
    return this.world.city.places.find((p) => p.id === id) ?? null;
  }

  /** 玩家离名为 id 的地点有多近（水平距离）；不在附近返回 Infinity */
  private distanceTo(id: string): number {
    const place = this.place(id);
    const p = this.players.actor.pos;
    return place ? Math.hypot(place.x - p.x, place.z - p.z) : Infinity;
  }

  /** 步行走进武器店的标记 */
  private nearGunshop(): boolean {
    if (this.players.vehicle) return false;
    return this.distanceTo('gunshop-midtown') < 2.8 || this.distanceTo('gunshop-ocean') < 2.8;
  }

  /** 把车停在喷漆店门口的标记里 */
  private nearSpray(): boolean {
    const vehicle = this.players.vehicle;
    if (!vehicle || Math.abs(vehicle.speed) > 3) return false;
    const p = vehicle.pos;
    for (const id of ['spray-midtown', 'spray-palms']) {
      const place = this.place(id);
      if (place && Math.hypot(place.x - p.x, place.z - p.z) < 4.8) return true;
    }
    return false;
  }

  /** 当前可以触发的互动提示；没有则返回空串 */
  prompt(): string {
    if (this.nearGunshop()) return '按 E 进店购买武器与护甲';
    if (this.nearSpray()) return `按 E 喷漆修车并消除通缉（${SPRAY_COST}）`;
    if (this.nearSafehouse()) return '按 E 进入安全屋：存档、回血、时间前进 6 小时';
    return this.side.prompt();
  }

  /** 每帧推进支线活动（要在人行道系统之后） */
  update(dt: number): void {
    this.side.update(dt);
  }

  /** 重开一局、读档或回到标题时调用 */
  reset(): void {
    this.closeShop();
    this.side.reset();
  }

  get markers(): MissionMarker[] {
    return this.side.markers;
  }

  get blips(): MissionBlip[] {
    return this.side.blips;
  }

  /** 进行中的支线活动的目标文字与倒计时；没有活动时为空串 / null */
  get objective(): string {
    return this.side.objective;
  }

  get timer(): number | null {
    return this.side.timer;
  }

  /** 步行走到安全屋门口 */
  private nearSafehouse(): boolean {
    return !this.players.vehicle && this.distanceTo('safehouse') < 1.9;
  }

  /** 按 E：执行当前的互动。返回 true 表示打开了商店界面 */
  interact(): boolean {
    if (this.nearGunshop()) {
      this.openShop();
      return true;
    }
    if (this.nearSpray()) {
      const vehicle = this.players.vehicle!;
      if (this.players.money < SPRAY_COST) {
        this.onBought(`现金不足，喷漆需要 $${SPRAY_COST}`);
      } else {
        this.players.money -= SPRAY_COST;
        vehicle.health = vehicle.spec.health;
        vehicle.burning = 0;
        vehicle.lastHitByPlayer = false;
        vehicle.color = vehicle.spec.paints[Math.floor(Math.random() * vehicle.spec.paints.length)];
        this.police.clear();
        this.onBought(`喷漆完成：车已修好、换了新漆，通缉消除（−$${SPRAY_COST}）`);
      }
      return false;
    }
    if (this.nearSafehouse()) {
      const a = this.players.actor;
      a.health = a.maxHealth;
      this.onSaved();
      return false;
    }
    return this.side.interact();
  }

  private items(): ShopItem[] {
    const players = this.players;
    const pay = (price: number): boolean => {
      if (players.money < price) {
        this.onBought(`现金不足，需要 $${price}`);
        return false;
      }
      players.money -= price;
      return true;
    };
    const items: ShopItem[] = [];
    for (const id of SHOP_WEAPONS) {
      const spec = WEAPONS[id as WeaponId];
      const state = players.weapons[id];
      items.push(
        state.owned
          ? {
              label: `${spec.label} 弹药 ×${spec.mag}　$${spec.ammoPrice}`,
              price: spec.ammoPrice,
              buy: () => {
                if (!pay(spec.ammoPrice)) return false;
                state.reserve += spec.mag;
                this.onBought(`${spec.label} 弹药 +${spec.mag}`);
                return true;
              },
            }
          : {
              // 一匣上膛，另送两匣备用
              label: `${spec.label}（含 ${spec.mag * 3} 发）　$${spec.price}`,
              price: spec.price,
              buy: () => {
                if (!pay(spec.price)) return false;
                players.giveWeapon(id, spec.mag * 2);
                this.onBought(`买到了 ${spec.label}`);
                return true;
              },
            },
      );
    }
    items.push({
      label: '防弹护甲（补满）　$' + ARMOR_COST,
      price: ARMOR_COST,
      buy: () => {
        if (players.actor.armor >= 100) {
          this.onBought('护甲已经是完好的');
          return false;
        }
        if (!pay(ARMOR_COST)) return false;
        players.actor.armor = 100;
        this.onBought('防弹护甲已装备');
        return true;
      },
    });
    return items;
  }

  /** 把菜单写进面板。这里的文字都还是中文，写进界面时才按当前语言翻译 */
  private renderShop(): void {
    this.shopNode.querySelector('h2')!.textContent = tr('枪火军械店');
    this.shopNode.querySelector('#shop-close')!.textContent = tr('离开（Esc）');
    this.shopList.innerHTML = '';
    for (const item of this.items()) {
      const button = document.createElement('button');
      button.className = 'nb-btn';
      button.textContent = tr(item.label);
      button.addEventListener('click', () => {
        item.buy();
        this.renderShop();
      });
      this.shopList.appendChild(button);
    }
    const money = document.createElement('div');
    money.style.cssText = 'margin-top:10px;font-size:20px;color:#7fe08a';
    money.textContent = tr(`现金 $${this.players.money}`);
    this.shopList.appendChild(money);
  }

  openShop(): void {
    this.shopOpen = true;
    this.renderShop();
    this.shopNode.classList.add('on');
  }

  closeShop(): void {
    this.shopOpen = false;
    this.shopNode.classList.remove('on');
  }
}
