/**
 * 界面文字的英文版与翻译入口。
 *
 * 各个系统照旧产出中文；只有在文字写进界面的地方（HUD 的各个 setter、商店面板）过一遍 tr()。
 * 语言是中文时 tr() 原样返回，界面上不会有任何变化。
 *
 * 词典分三类：
 * - TERMS：人名、帮派、任务名、地名、区域名、武器与车辆名称。可以单独出现，也可以作为参数嵌在别的文字里；
 * - SENTENCES：各处写死的整句；
 * - TEMPLATES：带参数的句子。zh 是源码里模板字符串的样子（表达式换成 `${}`），en 里的 {1}、{2}… 是对应的参数，
 *   参数本身是中文（任务名、武器名）时会再翻一次。
 *
 * tests/strings.test.ts 会扫描 src/ 里所有含中文的字符串字面量，逐条核对是不是在词典里，所以新增一句玩家看得到的话，
 * 都要在这里加词条。兜底：整句不在词典里时，把句子里认得的名词换掉，其余保留中文。
 */

export type Language = 'zh' | 'en';

/** 汉字：扩展 A 区、统一表意文字、兼容表意文字三个区块。端点用转义写，免得肉眼相同的字符写错码点 */
const CJK = /[㐀-䶿一-鿿豈-﫿]/;

export function hasCJK(text: string): boolean {
  return CJK.test(text);
}

let language: Language = 'zh';

export function getLanguage(): Language {
  return language;
}

export function useLanguage(next: Language): void {
  language = next;
}

/** 人名、帮派、任务、地点、区域、武器与车辆 */
export const TERMS: Readonly<Record<string, string>> = {
  德克斯: 'Dex',
  玛丽索尔: 'Marisol',
  蒂科: 'Tico',
  乌鸦: 'the Crow',
  毒蛇帮: 'the Vipers',
  霓虹湾: 'Neon Bay',
  借花献佛: 'Borrowed Wheels',
  限时快递: 'Hot Delivery',
  清场: 'Pest Control',
  银行大劫案: 'The Bank Job',
  捉内鬼: 'Rat Run',
  港口突袭: 'Port Raid',
  最后的通话: 'Last Call',
  枫林区: 'Maplewood',
  市中心: 'Downtown',
  霓虹大道: 'Neon Strip',
  中城: 'Midtown',
  湾景公园: 'Bayview Park',
  科斯塔: 'Costa',
  码头区: 'Docks',
  海滨大道: 'Ocean Drive',
  日落码头: 'Sunset Pier',
  棕榈岸: 'Palm Shores',
  珊瑚湾: 'Coral Bay',
  拳头: 'Fists',
  手枪: 'Pistol',
  冲锋枪: 'SMG',
  霰弹枪: 'Shotgun',
  步枪: 'Rifle',
  小型车: 'Compact',
  轿车: 'Sedan',
  跑车: 'Sports car',
  出租车: 'Taxi',
  警车: 'Police car',
  厢式货车: 'Van',
  皮卡: 'Pickup',
  公交车: 'Bus',
  特警防暴车: 'SWAT van',
};

/** 各处写死的整句 */
export const SENTENCES: Readonly<Record<string, string>> = {
  // 主线：对白
  '新人？我叫德克斯，这间修车厂是我的。': "New kid? I'm Dex. This garage is mine.",
  '码头仓库那边停着一辆红色跑车，车主欠我一大笔钱。': "There's a red sports car parked over by the dock warehouses. Its owner owes me a lot of money.",
  '去把它开回来。记住，别刮花。': "Go bring it back. And don't scratch it.",
  '一辆漆面完好的跑车，不错，你手挺稳。': "Not a scratch on it. Nice, steady hands.",
  '这是你的那份。想干活随时来找我。': "Here's your cut. Come see me whenever you want work.",
  '正好，有批货要送。开着我的货车去码头仓库取件。': "Perfect timing, I've got a delivery. Take my van to the dock warehouses and pick up the package.",
  '客户在海滨大道的酒店门口等着，取到货以后别让他久等。': "The client is waiting outside the hotel on Ocean Drive. Once you've got the package, don't keep him waiting.",
  '准时送到。客户很满意，钱给你算好了。': "Delivered on time. The client's happy, your money's counted out.",
  '你就是德克斯说的那个新人？我是玛丽索尔，这家俱乐部是我的。': "So you're the new kid Dex told me about? I'm Marisol. This club is mine.",
  '毒蛇帮在科斯塔的地盘上收我店面的保护费，得给他们个教训。': 'The Vipers are shaking down my businesses on their turf in Costa. Time someone taught them a lesson.',
  '拿着这把枪，去他们的地盘，把人清干净。': 'Take this gun, go to their turf and clean the place out.',
  '干净利落。以后有大生意，我第一个找你。': "Clean work. When something big comes up, you're the first I'll call.",
  '有大生意。市中心那家银行，今晚金库值班的是我们自己人。': "Big job tonight. The man on vault duty at the downtown bank is one of ours.",
  '我两个伙计进去拿钱，你开车在门口等着，一得手就接上他们走人。': "Two of my crew go in for the money. You wait out front with the car and drive them away the second they're out.",
  '警铃一响就是三颗星。别急着回俱乐部，先把警察甩干净，再去码头仓库。': "The alarm means three stars. Don't rush back to the club: lose the police first, then head for the dock warehouses.",
  '警察连你的车牌都没看清。钱分好了，你的那份拿走。': "The cops never even got your plate. The money's split. Here's your share.",
  '只是有一件事想不通：他们怎么会知道我们今晚动手。': 'One thing still bugs me: how did they know we were hitting it tonight?',
  '出事了。蒂科把我的账本偷走了，正开车往警察局跑。': "We have a problem. Tico stole my ledger and he's driving to the police station right now.",
  '他开一辆黄色跑车。拦下他，把账本拿回来。': "He's in a yellow sports car. Stop him and bring the ledger back.",
  '账本拿回来了。行，这件事算你立了大功。': "Got the ledger back. Good. I won't forget this.",
  '科斯塔有一批军火，今晚就停在港区堆场，看守的都是他的人。': "Costa's got a cache of guns sitting in the port yard tonight, and his own people are guarding it.",
  '把这把冲锋枪带上，杀进去，开走装货的那辆皮卡。': 'Take this SMG, shoot your way in and drive off with the pickup truck that is carrying the load.',
  '出了堆场就会被警察盯上。甩掉他们以后把车交给德克斯，他答应给你弄一把好枪。': "The cops will be on you the moment you leave the yard. Lose them, then take the truck to Dex. He's promised to get you a decent gun.",
  '货到手了。德克斯已经把答应你的步枪备好。': 'The load is ours. Dex has that rifle he promised you ready.',
  '军火的事一了，就只剩下最后一个人了。': "With the guns sorted, there's only one person left.",
  '账本里写着：一直在给毒蛇帮撑腰的是「乌鸦」。': "The ledger says the one backing the Vipers all along is 'the Crow'.",
  '他今晚在霓虹大道的俱乐部里。带上家伙，做个了断。': "He's at his club on the Neon Strip tonight. Bring your hardware and end it.",
  '动手之后警察一定会来，离开那里再甩掉他们。': 'The cops will come once the shooting starts. Get away from there before you lose them.',
  '乌鸦倒了。霓虹湾，从今晚起是我们说了算。': 'The Crow is down. Neon Bay answers to us from tonight.',

  // 主线：目标与失败原因
  偷走码头仓库的红色跑车: 'Steal the red sports car at the dock warehouses',
  把跑车开回德克斯的修车厂: "Drive the sports car back to Dex's garage",
  坐上德克斯的厢式货车: "Get into Dex's van",
  开货车去码头仓库取货: 'Drive the van to the dock warehouses to pick up the package',
  限时把货送到海滨大道的酒店门口: 'Deliver the package to the hotel entrance on Ocean Drive before time runs out',
  去科斯塔的毒蛇帮地盘: "Go to the Vipers' turf in Costa",
  '干掉 4 名毒蛇帮成员': 'Kill 4 Vipers',
  坐上停在俱乐部门口的黑色轿车: 'Get into the black sedan parked outside the club',
  把车开到市中心银行门口接应: 'Drive to the downtown bank entrance and wait',
  '保持在车旁，等同伙上车': 'Stay by the car until the crew gets in',
  接应的车被毁了: 'The getaway car was wrecked',
  同伙没能上车: 'The crew never made it to the car',
  '甩掉 3 星通缉': 'Lose the 3-star wanted level',
  把车开回码头仓库: 'Drive back to the dock warehouses',
  '追上内鬼蒂科的黄色跑车，把车拦下': "Chase down the rat Tico's yellow sports car and stop it",
  杀进港区堆场: 'Fight your way into the port yard',
  消灭看守军火的帮派成员: 'Kill the gang members guarding the guns',
  抢运载军火的皮卡: 'Steal the pickup truck carrying the guns',
  甩开追兵: 'Lose the pursuers',
  把皮卡开回德克斯的修车厂: "Drive the pickup back to Dex's garage",
  去霓虹大道的乌鸦俱乐部: "Go to the Crow's club on the Neon Strip",
  消灭乌鸦和他的保镖: 'Kill the Crow and his bodyguards',
  '甩掉 4 星通缉': 'Lose the 4-star wanted level',
  车辆被毁了: 'The vehicle was wrecked',
  时间到了: "Time's up",

  // 电台
  电台已关闭: 'Radio off',
  电台只能在车里收听: 'The radio only plays in a vehicle',

  // 提示、通知与中央大字
  '（甩开警察后星星会闪烁并消除）': '(stars blink and clear once you lose the police)',
  通缉已解除: 'Wanted level cleared',
  '已存档：生命回满，时间前进了 6 小时': 'Game saved: health restored, 6 hours have passed',
  'WASD 移动，鼠标转视角，Shift 冲刺': 'WASD to move, mouse to look, Shift to sprint',
  '走近车辆按 F 上车；有司机的车会被你拽下来': 'Press F next to a vehicle to get in; cars with a driver get jacked',
  跟着雷达上的蓝色标记去接任务: 'Follow the blue marker on the radar to pick up missions',
  已到达路径点: 'Waypoint reached',
  被浪费了: "You're wasted",
  被捕了: "You're busted",
  '你在医院外醒来，付了一成现金的医药费': 'You wake up outside the hospital and pay 10% of your cash in medical bills',
  '你被释放了，交了一成现金的保释金': "You're released on bail and pay 10% of your cash",
  '（回车跳过）': '(Enter to skip)',
  已快速存档: 'Quicksaved',
  '按 F 抢车：把司机拽下来': 'Press F to jack the car: drag the driver out',
  '按 F 上车': 'Press F to get in',
  '按 F 下车': 'Press F to get out',

  // 支线活动
  你倒下了: 'You went down',
  暴走挑战中断: 'Rampage interrupted',
  出租车被毁了: 'The taxi was wrecked',
  你离开了出租车: 'You left the taxi',
  乘客出了事: 'Something happened to the passenger',
  这一带已经没有乘客了: 'No more passengers around here',
  乘客临时改了主意: 'The passenger changed their mind',
  出租车任务: 'TAXI RUN',
  暴走挑战: 'RAMPAGE',
  特技飞跃: 'STUNT JUMPS',

  // 商店与互动
  枪火军械店: 'Guns & Ammo',
  '离开（Esc）': 'Leave (Esc)',
  '按 E 进店购买武器与护甲': 'Press E to enter the shop and buy weapons and armor',
  '按 E 进入安全屋：存档、回血、时间前进 6 小时': 'Press E to enter the safehouse: save, heal, advance 6 hours',
  护甲已经是完好的: 'Armor is already full',
  防弹护甲已装备: 'Body armor equipped',

  // 界面
  '霓虹湾 · 开放世界犯罪动作游戏': 'NEON BAY · Open-world crime action',
  开始新游戏: 'New Game',
  继续游戏: 'Continue',
  操作说明: 'Controls',
  设置: 'Settings',
  已暂停: 'Paused',
  继续: 'Resume',
  地图: 'Map',
  回到标题: 'Quit to Title',
  返回: 'Back',
  '按 M 或 Esc 关闭地图 · 点击地图设置路径点': 'Press M or Esc to close the map · Click the map to set a waypoint',
  清除路径点: 'Clear Waypoint',
  '再点一次：未存档的进度会丢失': 'Click again: unsaved progress will be lost',
  '移动 / 驾驶': 'Move / drive',
  视角: 'Look',
  冲刺: 'Sprint',
  '跳跃 / 手刹': 'Jump / handbrake',
  '出拳 / 射击': 'Punch / shoot',
  '瞄准（车内为向后看）': 'Aim (look back in a car)',
  切换武器: 'Switch weapon',
  换弹: 'Reload',
  '上车 / 抢车 / 下车': 'Get in / jack / get out',
  喇叭: 'Horn',
  '互动（商店、安全屋）': 'Interact (shops, safehouse)',
  '切换电台（车内）': 'Switch radio station (in a vehicle)',
  暂停: 'Pause',
  快速存档: 'Quicksave',
  鼠标: 'Mouse',
  空格: 'Space',
  左键: 'Left click',
  右键: 'Right click',
  '滚轮 / 1–5': 'Wheel / 1–5',
  鼠标灵敏度: 'Sensitivity',
  主音量: 'Master',
  音效: 'SFX',
  音乐: 'Music',
  'Y 轴反转': 'Invert Y',
  语言: 'Language',
  开: 'On',
  关: 'Off',
  换弹中: 'Reloading',
};

/** 带参数的句子 */
export interface TextTemplate {
  /** 源码里模板字符串的样子，表达式换成 ${} */
  zh: string;
  /** {1}、{2}… 是对应的参数；写成函数时可以按参数决定单复数等 */
  en: string | ((args: readonly string[]) => string);
}

export const TEMPLATES: readonly TextTemplate[] = [
  { zh: '到蓝色标记处开始任务：${}', en: 'Go to the blue marker to start: {1}' },
  { zh: '离开标记再回来可以重试：${}', en: 'Step off the marker and come back to retry: {1}' },
  {
    zh: '被通缉：${} 星${}',
    // 一星时括号里多一句提示；英文里括号前要有空格，中文靠着全角括号不用
    en: ([stars, note]) => `Wanted: ${stars} ${stars === '1' ? 'star' : 'stars'}${note ? ` ${note}` : ''}`,
  },
  { zh: '奖金 $${}', en: 'Bonus ${1}' },
  { zh: '奖励 $${}', en: 'Reward ${1}' },
  { zh: '找到隐藏包裹 +$${}（${}/15）', en: 'Hidden package found +${1} ({2}/15)' },
  { zh: '按 E 开始出租车任务（连续接送 ${} 单）', en: 'Press E to start the taxi run ({1} fares in a row)' },
  { zh: '按 E 开始暴走挑战：${} 秒内用${}干掉 ${} 名帮派成员', en: 'Press E to start a rampage: kill {3} gang members with the {2} in {1}s' },
  { zh: '出租车任务开始：连续完成 ${} 单有奖金', en: 'Taxi run started: complete {1} fares in a row for a bonus' },
  { zh: '暴走挑战开始：${} 秒内干掉 ${} 名帮派成员', en: 'Rampage started: kill {2} gang members in {1}s' },
  { zh: '车费 +$${}（第 ${}/${} 单）', en: 'Fare +${1} (ride {2}/{3})' },
  { zh: '出租车任务失败：${}', en: 'Taxi run failed: {1}' },
  { zh: '暴走挑战失败：还差 ${} 个', en: 'Rampage failed: {1} short' },
  { zh: '特技完成（${}/${}）：飞跃奖励 +$${}', en: 'Stunt jump {1}/{2}: jump bonus +${3}' },
  { zh: '出租车（第 ${}/${} 单）：把乘客送到目的地', en: 'Taxi (ride {1}/{2}): drop the passenger at the destination' },
  { zh: '出租车（第 ${}/${} 单）：去接乘客', en: 'Taxi (ride {1}/{2}): pick up the passenger' },
  { zh: '暴走挑战：干掉 ${} 名帮派成员（还差 ${} 个）', en: 'Rampage: kill {1} gang members ({2} to go)' },
  { zh: '按 E 喷漆修车并消除通缉（${}）', en: 'Press E to respray: repairs the car and clears your wanted level (${1})' },
  { zh: '现金不足，喷漆需要 $${}', en: 'Not enough cash: a respray costs ${1}' },
  { zh: '喷漆完成：车已修好、换了新漆，通缉消除（−$${}）', en: 'Respray done: car repaired and repainted, wanted level cleared (−${1})' },
  { zh: '现金不足，需要 $${}', en: 'Not enough cash: need ${1}' },
  { zh: '${} 弹药 ×${}　$${}', en: '{1} ammo ×{2}   ${3}' },
  { zh: '${} 弹药 +${}', en: '{1} ammo +{2}' },
  { zh: '${}（含 ${} 发）　$${}', en: '{1} (incl. {2} rounds)   ${3}' },
  { zh: '买到了 ${}', en: 'Bought: {1}' },
  { zh: '防弹护甲（补满）　$${}', en: 'Body armor (full)   ${1}' },
  { zh: '现金 $${}', en: 'Cash ${1}' },
  // 对白后面缀着的「回车跳过」；电台通知的前缀，后面是什么台都一样
  { zh: '${}　　（回车跳过）', en: '{1}  (Enter to skip)' },
  { zh: '电台：${} · ${}', en: 'Radio: {1} · {2}' },
  { zh: '电台：${}', en: 'Radio: {1}' },
];

interface Compiled extends TextTemplate {
  pattern: RegExp;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 把模板的中文样子编译成正则：每个 ${} 是一个捕获组，可以为空；两头的 ^ $ 保证整句匹配 */
function compile(template: TextTemplate): Compiled {
  return { ...template, pattern: new RegExp('^' + template.zh.split('${}').map(escapeRegExp).join('(.*?)') + '$') };
}

const COMPILED: readonly Compiled[] = TEMPLATES.map(compile);

/** 长的名词先换：一个名词是另一个的一部分时（「跑车」与某个更长的含「跑车」的名词），先换了短的，长的就对不上了 */
const SORTED_TERMS: readonly (readonly [string, string])[] = Object.entries(TERMS).sort(([a], [b]) => b.length - a.length);

function render(template: Compiled, match: RegExpMatchArray): string {
  // 参数里可能还是中文（任务名、武器名、失败原因），再翻一次
  const args = match.slice(1).map(tr);
  if (typeof template.en === 'function') return template.en(args);
  return template.en.replace(/\{(\d+)\}/g, (_, index: string) => args[Number(index) - 1] ?? '');
}

function translate(text: string): string {
  const exact = Object.hasOwn(SENTENCES, text) ? SENTENCES[text] : Object.hasOwn(TERMS, text) ? TERMS[text] : undefined;
  if (exact !== undefined) return exact;
  for (const template of COMPILED) {
    const match = template.pattern.exec(text);
    if (match) return render(template, match);
  }
  let out = text;
  for (const [zh, en] of SORTED_TERMS) if (out.includes(zh)) out = out.replaceAll(zh, en);
  return out;
}

/**
 * 把一句中文翻成当前语言。首尾的空白原样保留：帮助面板里「<b>W A S D</b> 移动」的文字节点带着前导空格。
 * 不含汉字的文字（数字、英文、符号）直接返回，所以每帧调用也没有开销。
 */
export function tr(text: string): string {
  if (language === 'zh' || !text || !CJK.test(text)) return text;
  const body = text.trim();
  const lead = text.length - text.trimStart().length;
  const trail = text.length - text.trimEnd().length;
  return text.slice(0, lead) + translate(body) + (trail ? text.slice(text.length - trail) : '');
}
