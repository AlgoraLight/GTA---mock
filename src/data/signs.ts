/**
 * 招牌文字表。SignDef.text 是下标：横排字牌取 SIGN_HORIZONTAL，竖排取 SIGN_VERTICAL。
 * 渲染器把两张表烘进同一张图集；增删条目时保持下标稳定即可（只追加，不插入）。
 */
export const SIGN_HORIZONTAL: readonly string[] = [
  'HOTEL',
  'CASINO',
  'LIQUOR',
  'DINER',
  'TATTOO',
  'ARCADE',
  'MOTEL',
  'PAWN SHOP',
  'TACOS',
  'CINEMA',
  'SURF SHOP',
  'BAR',
  'PIZZA',
  'RECORDS',
  'SUSHI',
  'NOODLES',
  'THEATRE',
  '24 HOUR',
  'MARKET',
  'LAUNDRY',
  'FUEL',
  'BOWLING',
  'COFFEE',
  'JEWELERS',
  'CIGARS',
  'DONUTS',
  'GARAGE',
  'AMMO DEPOT',
  'PAY-N-SPRAY',
  'POLICE',
  'HOSPITAL',
  'BANK',
  'CITY HALL',
  'SUNSET PIER',
  'CLUB SOL',
  'CLUB CUERVO',
  'MERIDIAN',
  'CASINO ORO',
  'TAXI',
  'LOCKUP',
  'PIER',
  'FUNHOUSE',
  'PALMS MOTEL',
  'BAIT & TACKLE',
  'MARINA',
  'BURGERS',
  'ICE CREAM',
  'MOTEL',
  'RADIO',
];

export const SIGN_VERTICAL: readonly string[] = [
  'HOTEL',
  'MARLIN',
  'PELICAN',
  'CORAL',
  'FLAMINGO',
  'STARFISH',
  'WAVES',
  'COLONY',
  'TROPIC',
  'NEON',
  'ORO',
  'LUNA',
  'BAR',
  'REY',
  'SIREN',
  'MOTEL',
];

function indexOf(list: readonly string[], text: string): number {
  const index = list.indexOf(text);
  if (index < 0) throw new Error(`sign text not found: ${text}`);
  return index;
}

/** 有固定用途的招牌下标 */
export const SIGN_ID = {
  garage: indexOf(SIGN_HORIZONTAL, 'GARAGE'),
  gunshop: indexOf(SIGN_HORIZONTAL, 'AMMO DEPOT'),
  spray: indexOf(SIGN_HORIZONTAL, 'PAY-N-SPRAY'),
  police: indexOf(SIGN_HORIZONTAL, 'POLICE'),
  hospital: indexOf(SIGN_HORIZONTAL, 'HOSPITAL'),
  bank: indexOf(SIGN_HORIZONTAL, 'BANK'),
  cityhall: indexOf(SIGN_HORIZONTAL, 'CITY HALL'),
  pier: indexOf(SIGN_HORIZONTAL, 'SUNSET PIER'),
  clubSol: indexOf(SIGN_HORIZONTAL, 'CLUB SOL'),
  clubCuervo: indexOf(SIGN_HORIZONTAL, 'CLUB CUERVO'),
  meridian: indexOf(SIGN_HORIZONTAL, 'MERIDIAN'),
  casinoOro: indexOf(SIGN_HORIZONTAL, 'CASINO ORO'),
  taxi: indexOf(SIGN_HORIZONTAL, 'TAXI'),
  lockup: indexOf(SIGN_HORIZONTAL, 'LOCKUP'),
  arcade: indexOf(SIGN_HORIZONTAL, 'ARCADE'),
  marina: indexOf(SIGN_HORIZONTAL, 'MARINA'),
  hotel: indexOf(SIGN_VERTICAL, 'HOTEL'),
} as const;

/** 招牌可随机选用的文字范围（排除上面有固定用途的条目，避免满街都是警局和医院） */
export const SIGN_RANDOM_POOL: readonly number[] = [0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 42, 43, 44, 45, 46, 47];
export const SIGN_VERTICAL_POOL: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
