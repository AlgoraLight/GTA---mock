import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { SENTENCES, TERMS, TEMPLATES, hasCJK, tr, useLanguage } from '@/ui/strings';

/**
 * 界面文字的英文覆盖率。
 *
 * 扫描 src/ 里所有含中文的字符串字面量（不含注释），逐条核对它在词典里：玩家看得到的话漏翻一句，这里就失败。
 * 顺便核对翻译出来的结果里没有剩下汉字，以及中文模式下 tr() 原样返回。
 */

const SRC = fileURLToPath(new URL('../src', import.meta.url));
/** 词典自己的键就是中文，不在扫描范围内 */
const DICTIONARY = 'src/ui/strings.ts';

interface Scanned {
  file: string;
  line: number;
  /** 引号的种类：单引号、双引号、反引号（模板字符串）或斜杠（正则字面量） */
  quote: string;
  /** 字面量的内容；模板字符串把各段字面文字拼在一起，表达式记成 ${} */
  text: string;
}

/** 可以直接接正则字面量的关键字 */
const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'instanceof', 'new', 'void', 'delete', 'do', 'else', 'yield', 'await']);

/**
 * 扫描一段源码，返回其中含中文的字符串字面量与正则字面量。
 * 不求完整的语法分析，只要注释里的中文不被当成字符串、模板字符串里的表达式不被当成文字。
 */
function scanChineseStrings(code: string, file: string): Scanned[] {
  const out: Scanned[] = [];
  let i = 0;
  const n = code.length;
  let line = 1;
  /** 上一个有意义的记号：运算符与括号各记一个字符，标识符记整个词，字符串与正则记作 `str` */
  let last = '';
  /** 正在读的模板字符串，每层一帧：depth 是这层模板当前 ${ 表达式里未闭合的花括号数 */
  const templates: { line: number; depth: number; text: string }[] = [];

  /** 读字符串的主体（i 在第一个字符上），停在结束引号之后；模板停在 ${ 之后并返回 partial */
  function readBody(quote: string): { text: string; partial: boolean } {
    let text = '';
    while (i < n) {
      const c = code[i];
      if (c === '\\') {
        text += code.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (quote === '`' && c === '$' && code[i + 1] === '{') {
        i += 2;
        return { text: text + '${}', partial: true };
      }
      if (c === quote) {
        i++;
        return { text, partial: false };
      }
      if (c === '\n') line++;
      text += c;
      i++;
    }
    return { text, partial: false };
  }

  function readString(quote: string): { text: string; partial: boolean } {
    i++;
    return readBody(quote);
  }

  /** 读正则字面量（i 在开头的斜杠上），返回它的内容 */
  function readRegex(): string {
    let j = i + 1;
    let inClass = false;
    let text = '';
    while (j < n && code[j] !== '\n') {
      if (code[j] === '\\') {
        text += code.slice(j, j + 2);
        j += 2;
        continue;
      }
      if (code[j] === '[') inClass = true;
      else if (code[j] === ']') inClass = false;
      else if (code[j] === '/' && !inClass) break;
      text += code[j];
      j++;
    }
    i = j + 1;
    while (i < n && /[a-z]/i.test(code[i])) i++;
    return text;
  }

  /** 接着读栈顶那层模板的文字，直到它结束或者遇到下一个 ${ */
  function readTemplate(): void {
    const frame = templates[templates.length - 1];
    const chunk = readBody('`');
    frame.text += chunk.text;
    if (chunk.partial) return;
    templates.pop();
    if (hasCJK(frame.text)) out.push({ file, line: frame.line, quote: '`', text: frame.text });
  }

  while (i < n) {
    const c = code[i];
    if (c === '\n') line++;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '/' && code[i + 1] === '/') {
      while (i < n && code[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && code[i + 1] === '*') {
      i += 2;
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) {
        if (code[i] === '\n') line++;
        i++;
      }
      i += 2;
      continue;
    }
    if (c === "'" || c === '"') {
      const startLine = line;
      const chunk = readString(c);
      if (hasCJK(chunk.text)) out.push({ file, line: startLine, quote: c, text: chunk.text });
      last = 'str';
      continue;
    }
    if (c === '`') {
      templates.push({ line, depth: 0, text: '' });
      i++;
      readTemplate();
      last = 'str';
      continue;
    }
    if (c === '{') {
      if (templates.length) templates[templates.length - 1].depth++;
      i++;
      last = c;
      continue;
    }
    if (c === '}') {
      const frame = templates[templates.length - 1];
      if (frame && frame.depth === 0) {
        // 当前 ${ 表达式结束：回到模板里接着读
        i++;
        readTemplate();
        last = 'str';
        continue;
      }
      if (frame) frame.depth--;
      i++;
      last = c;
      continue;
    }
    if (c === '/') {
      // 前面是运算符、括号或能接正则的关键字时，这个斜杠开的是正则字面量而不是除号
      const regexAllowed = last !== '' && last !== 'str' && (REGEX_KEYWORDS.has(last) || !/[A-Za-z0-9_$)\]]/.test(last));
      if (regexAllowed) {
        const text = readRegex();
        if (hasCJK(text)) out.push({ file, line, quote: '/', text });
        last = 'str';
        continue;
      }
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_$]/.test(code[j])) j++;
      last = code.slice(i, j);
      i = j;
      continue;
    }
    last = c;
    i++;
  }
  return out;
}

function scanSourceTree(): Scanned[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true})) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|js|mjs|css)$/.test(entry.name)) files.push(full);
    }
  };
  walk(SRC);
  const root = path.dirname(SRC);
  return files
    .sort()
    .flatMap((file) => scanChineseStrings(fs.readFileSync(file, 'utf8'), path.relative(root, file).replace(/\\/g, '/')))
    .filter((item) => item.file !== DICTIONARY);
}

/**
 * 不用翻译的中文字面量。每一条都要写明为什么不显示给玩家；一条都对不上的话测试失败（说明对应的声音码已经不在了）。
 */
const NOT_PLAYER_FACING: readonly { file: string; startsWith: string; reason: string }[] = [
  { file: 'src/render/Bloom.ts', startsWith: 'OutputShader 结构发生变化', reason: '抛给开发者的异常信息，不显示给玩家' },
  { file: 'src/render/HelicopterView.ts', startsWith: '\n{\n  float lit = 1.0;', reason: '着色器源码，中文只在 GLSL 注释里' },
  { file: 'src/render/Sky.ts', startsWith: '\nvarying vec3 vDir;', reason: '着色器源码，中文只在 GLSL 注释里' },
  { file: 'src/render/Sky.ts', startsWith: '\nuniform vec3 uZenith;', reason: '着色器源码，中文只在 GLSL 注释里' },
  { file: 'src/render/Water.ts', startsWith: '\nuniform float uTime;', reason: '着色器源码，中文只在 GLSL 注释里' },
  { file: 'src/render/materials.ts', startsWith: '\n{\n  vec3 fn = normalize( vFacadeNormal );', reason: '着色器源码，中文只在 GLSL 注释里' },
];

/**
 * 语言选项上写的是语言自己的名字：「简体中文」在英文界面下也照原样显示，所以不用翻（English 本来就没有汉字）
 */
const NATIVE_NAME = new Set(['简体中文']);

/**
 * 词典里先备好、源码里还没有对应文字的词条（按开头匹配）。等对应的文字加进源码之后，这里就可以清空。
 */
const RESERVED_PREFIXES = ['电台：', '电台已关闭'];

/** 一段文字是不是单独的一个词条，或者是某个模板（源码里用加号接在参数前面的那一截） */
function isEntry(text: string): boolean {
  if (NATIVE_NAME.has(text)) return true;
  if (Object.hasOwn(SENTENCES, text) || Object.hasOwn(TERMS, text)) return true;
  return TEMPLATES.some((template) => template.zh === text + '${}' || template.zh === '${}' + text);
}

const isTemplate = (text: string): boolean => TEMPLATES.some((template) => template.zh === text);

/** HTML 字面量里的文字节点：结束标签当作换行，去掉其余的标签，按行切开，只留带汉字的 */
function htmlTextNodes(html: string): string[] {
  return html
    .replace(/<\/[a-z][a-z0-9-]*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .split('\n')
    .map((piece) => piece.trim())
    .filter((piece) => hasCJK(piece));
}

const isHtml = (text: string): boolean => /<[a-z][^>]*>/i.test(text);

/** 一条字面量要拿来试译的几段文字：普通字面量是它自己（表达式换成占位符），HTML 是它的各个文字节点 */
function samples(item: Scanned): string[] {
  if (isHtml(item.text)) return htmlTextNodes(item.text).filter((piece) => !NATIVE_NAME.has(piece));
  if (NATIVE_NAME.has(item.text)) return [];
  let index = 0;
  return [item.text.replace(/\$\{\}/g, () => String.fromCharCode(0xe000 + index++))];
}

/** 词典里对不上的字面量及其原因，供失败信息使用 */
function uncovered(items: readonly Scanned[]): string[] {
  const missing: string[] = [];
  for (const item of items) {
    if (NOT_PLAYER_FACING.some((entry) => entry.file === item.file && item.text.startsWith(entry.startsWith))) continue;
    const text = item.text;
    if (isHtml(text)) {
      const pieces = htmlTextNodes(text);
      if (pieces.length === 0) continue;
      if (!pieces.every(isEntry)) missing.push(`${item.file}:${item.line} HTML 里的文字：${pieces.filter((piece) => !isEntry(piece)).join('｜')}`);
      continue;
    }
    if (text.includes('${}') ? !isTemplate(text) : !isEntry(text)) {
      missing.push(`${item.file}:${item.line} ${item.quote}${text.length > 60 ? text.slice(0, 60) + '…' : text}${item.quote}`);
    }
  }
  return missing;
}

describe('界面文字的英文覆盖', () => {
  const scanned = scanSourceTree();

  afterEach(() => {
    useLanguage('zh');
  });

  it('扫描器看得到模板字符串里的文字，并且不把注释当成字符串', () => {
    const code = [
      "// 注释里的中文：'不算'",
      '/* 块注释里的中文："不算" */',
      "const a = '到蓝色标记处开始任务';",
      'const b = `被通缉：${stars} 星${stars === 1 ? "（提示）" : ""}`;',
      'const c = `外层 ${`内层 ${x} 结束`} 收尾`;',
      'const d = /中文/;',
      'const e = a / b;',
    ].join('\n');
    // 模板表达式里的字符串先读完；嵌套的模板里层先结束
    expect(scanChineseStrings(code, 'x.ts')).toEqual([
      { file: 'x.ts', line: 3, quote: "'", text: '到蓝色标记处开始任务' },
      { file: 'x.ts', line: 4, quote: '"', text: '（提示）' },
      { file: 'x.ts', line: 4, quote: '`', text: '被通缉：${} 星${}' },
      { file: 'x.ts', line: 5, quote: '`', text: '内层 ${} 结束' },
      { file: 'x.ts', line: 5, quote: '`', text: '外层 ${} 收尾' },
      { file: 'x.ts', line: 6, quote: '/', text: '中文' },
    ]);
  });

  it('src/ 里每一句玩家看得到的中文都在词典里', () => {
    expect(scanned.length).toBeGreaterThan(150);
    expect(uncovered(scanned)).toEqual([]);
  });

  it('英文模式下每一句都翻得出来，结果里没有剩下汉字', () => {
    useLanguage('en');
    const whitelisted = (item: Scanned): boolean => NOT_PLAYER_FACING.some((entry) => entry.file === item.file && item.text.startsWith(entry.startsWith));
    const leftover = scanned
      .filter((item) => !whitelisted(item))
      .flatMap((item) => samples(item).map((sample) => ({ item, sample, shown: tr(sample) })))
      .filter((entry) => hasCJK(entry.shown));
    expect(leftover.map((entry) => `${entry.item.file}:${entry.item.line} ${JSON.stringify(entry.sample)} → ${JSON.stringify(entry.shown)}`)).toEqual([]);
  });

  it('中文模式下原样返回', () => {
    useLanguage('zh');
    for (const item of scanned) for (const sample of samples(item)) expect(tr(sample)).toBe(sample);
    expect(tr('')).toBe('');
    expect(tr(' 到蓝色标记处开始任务：借花献佛　')).toBe(' 到蓝色标记处开始任务：借花献佛　');
  });

  it('参数里的名词会再翻一次，数字与标点按英文习惯排', () => {
    useLanguage('en');
    expect(tr('到蓝色标记处开始任务：借花献佛')).toBe('Go to the blue marker to start: Borrowed Wheels');
    expect(tr('离开标记再回来可以重试：最后的通话')).toBe('Step off the marker and come back to retry: Last Call');
    expect(tr('被通缉：3 星')).toBe('Wanted: 3 stars');
    expect(tr('被通缉：1 星（甩开警察后星星会闪烁并消除）')).toBe('Wanted: 1 star (stars blink and clear once you lose the police)');
    expect(tr('暴走挑战开始：80 秒内干掉 12 名帮派成员')).toBe('Rampage started: kill 12 gang members in 80s');
    expect(tr('按 E 开始暴走挑战：75 秒内用霰弹枪干掉 10 名帮派成员')).toBe('Press E to start a rampage: kill 10 gang members with the Shotgun in 75s');
    expect(tr('出租车任务失败：时间到了')).toBe("Taxi run failed: Time's up");
    expect(tr('车费 +$120（第 2/5 单）')).toBe('Fare +$120 (ride 2/5)');
    expect(tr('找到隐藏包裹 +$100（3/15）')).toBe('Hidden package found +$100 (3/15)');
    expect(tr('手枪 弹药 ×12　$60')).toBe('Pistol ammo ×12   $60');
    expect(tr('冲锋枪（含 90 发）　$900')).toBe('SMG (incl. 90 rounds)   $900');
    expect(tr('防弹护甲（补满）　$500')).toBe('Body armor (full)   $500');
    expect(tr('现金 $250')).toBe('Cash $250');
    expect(tr('特技完成（1/5）：飞跃奖励 +$300')).toBe('Stunt jump 1/5: jump bonus +$300');
    expect(tr('暴走挑战：干掉 12 名帮派成员（还差 5 个）')).toBe('Rampage: kill 12 gang members (5 to go)');
    expect(tr('奖金 $400')).toBe('Bonus $400');
    expect(tr('奖励 $10000')).toBe('Reward $10000');
    expect(tr('喷漆完成：车已修好、换了新漆，通缉消除（−$100）')).toBe('Respray done: car repaired and repainted, wanted level cleared (−$100)');
    expect(tr('现金不足，需要 $500')).toBe('Not enough cash: need $500');
  });

  it('对白后面的「回车跳过」与电台通知的前缀', () => {
    useLanguage('en');
    expect(tr('账本拿回来了。行，这件事算你立了大功。　　（回车跳过）')).toBe("Got the ledger back. Good. I won't forget this.  (Enter to skip)");
    expect(tr('电台：NEON FM · Synthwave')).toBe('Radio: NEON FM · Synthwave');
    expect(tr('电台已关闭')).toBe('Radio off');
  });

  it('首尾空白原样保留，不含汉字的文字直接返回', () => {
    useLanguage('en');
    expect(tr(' 移动 / 驾驶')).toBe(' Move / drive');
    expect(tr('德克斯')).toBe('Dex');
    expect(tr('德克斯 ')).toBe('Dex ');
    expect(tr('$00250')).toBe('$00250');
    expect(tr('12 / 60')).toBe('12 / 60');
    expect(tr('MISSION FAILED')).toBe('MISSION FAILED');
  });

  it('词典外的句子退而求其次：把认得的名词换掉', () => {
    useLanguage('en');
    expect(tr('去科斯塔找德克斯')).toBe('去Costa找Dex');
  });

  it('白名单里的每一条都对得上一条真实存在的字面量', () => {
    const matches = (entry: (typeof NOT_PLAYER_FACING)[number], item: Scanned): boolean => item.file === entry.file && item.text.startsWith(entry.startsWith);
    const stale = NOT_PLAYER_FACING.filter((entry) => !scanned.some((item) => matches(entry, item)));
    expect(stale.map((entry) => `${entry.file} ${JSON.stringify(entry.startsWith)}`)).toEqual([]);
    const all = scanned.filter((item) => !NOT_PLAYER_FACING.some((entry) => matches(entry, item)));
    expect(all.length).toBeGreaterThan(150);
  });

  it('词典里没有过期词条、空译文，模板的参数个数对得上', () => {
    const isWhitelisted = (item: Scanned): boolean => NOT_PLAYER_FACING.some((entry) => entry.file === item.file && item.text.startsWith(entry.startsWith));
    const samplesOf = (item: Scanned): string[] => (isHtml(item.text) ? htmlTextNodes(item.text) : [item.text]);
    const all = scanned.filter((item) => !isWhitelisted(item)).flatMap(samplesOf);
    const stale = Object.keys(SENTENCES).filter((key) => !RESERVED_PREFIXES.some((prefix) => key.startsWith(prefix)) && !all.some((text) => text === key || text.includes(key)));
    expect(stale).toEqual([]);
    // 模板要么就是源码里的一个模板字符串，要么是源码里用加号接在参数前（后）的那一截
    const unusedTemplates = TEMPLATES.map((template) => template.zh).filter((zh) => {
      if (RESERVED_PREFIXES.some((prefix) => zh.startsWith(prefix))) return false;
      return !scanned.some((item) => item.text === zh || item.text + '${}' === zh || '${}' + item.text === zh);
    });
    expect(unusedTemplates).toEqual([]);
    for (const [zh, en] of [...Object.entries(SENTENCES), ...Object.entries(TERMS)]) {
      expect(hasCJK(zh), zh).toBe(true);
      expect(hasCJK(en), `${zh} → ${en}`).toBe(false);
      expect(en.length, zh).toBeGreaterThan(0);
    }
    for (const template of TEMPLATES) {
      const slots = template.zh.split('${}').length - 1;
      expect(slots, template.zh).toBeGreaterThan(0);
      if (typeof template.en === 'string') {
        for (const match of template.en.matchAll(/\{(\d+)\}/g)) expect(Number(match[1]), template.zh).toBeLessThanOrEqual(slots);
        expect(hasCJK(template.en), template.zh).toBe(false);
      }
    }
  });
});
