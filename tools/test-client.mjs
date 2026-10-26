/**
 * 客户端半边加载自检
 *
 * 为什么需要这个文件：client.js 是浏览器模块，Node 直接 import 只会炸在没有 window 上，
 * 于是「它到底能不能加载、apply 到底注册上没有」在装完插件后完全看不到 ——
 * 而「插件是 active 的，界面上却什么都没有」是最难查的一种失败。
 * 这个脚本用最小桩件把 factory 真跑一遍，把静默失败变成一条可复现的命令。
 *
 * 覆盖：模块能否加载、apply 能否跑完、三个槽位的 name/id/key 两两是否自洽、
 *      每个 T("x") 是否都有词条、locale/*.json 的展示元数据是否中英齐全。
 * 不覆盖：渲染结果、hook 行为、真实浏览器里的 Slot 冲突 —— 那些只能在页面上看。
 *
 * 用法：node tools/test-client.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { compareOptions } from '../lib/options.js';
import { briefing } from '../lib/briefing.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(join(ROOT, 'client.js'), 'utf8');

// 五问的 verdict 词表在宿主侧（lib/narrate.js），颜色表在客户端（ADV_TONE）。
// 两张表分文件放，漏一行的后果是「词能出来但颜色是灰的」—— 界面上不报错，只是难看，
// 所以这条一致性必须由测试盯着。
const { ADVICE_VERDICT } = await import('../lib/narrate.js');

let pass = 0;
let fail = 0;
const check = (name, ok, extra = '') => {
  if (ok) { pass++; console.log(`  PASS ${name}${extra ? `  → ${extra}` : ''}`); }
  else { fail++; console.log(`  FAIL ${name}${extra ? `  → ${extra}` : ''}`); }
};

// ---- 桩件 ----------------------------------------------------------------
class Component {
  constructor(props) { this.props = props ?? {}; this.state = {}; }
  setState(partial) {
    this.state = { ...this.state, ...(typeof partial === 'function' ? partial(this.state) : partial) };
  }
}
const createElement = (type, props, ...children) => ({ type, props, children });

const React = {
  createElement,
  Fragment: Symbol('Fragment'),
      Component,
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useCallback: (fn) => fn,
  useMemo: (fn) => fn(),
  useRef: (v) => ({ current: v }),
  useSyncExternalStore: (_sub, get) => get(),
};

const styleTags = [];
globalThis.window = { __ModuleLoader__: { load: (entry) => { globalThis.__entry = entry; } } };
// localStorage：药丸的显隐存在这里。没有它就没法验「关掉之后还打得开」，
// 而那正是用户叉掉药丸后卡住的地方。
const memStore = new Map();
globalThis.window.localStorage = {
  getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
  setItem: (k, v) => { memStore.set(k, String(v)); },
  removeItem: (k) => { memStore.delete(k); },
};
// sessionStorage：解读结果的跨页面缓存。切页回来不该重新等两分钟，这条要有地方验
const sessStore = new Map();
globalThis.window.sessionStorage = {
  getItem: (k) => (sessStore.has(k) ? sessStore.get(k) : null),
  setItem: (k, v) => { sessStore.set(k, String(v)); },
  removeItem: (k) => { sessStore.delete(k); },
};
globalThis.document = {
  querySelector: () => null,
  createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
  head: { appendChild: (t) => styleTags.push(t) },
};
// createDesk 的轮询会真发请求；这里只验证 apply，不需要行情
globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, data: {} }) });

/**
 * 组件里用 setInterval 每 60 秒补一次周/月均价。Node 里只要还有活着的 interval，
 * 进程就不会退出 —— 整套断言跑完却卡在最后不返回。桩成「登记但永不自动触发」，
 * 顺便还能断言「挂载时确实登记了、卸载时确实清了」。
 */
const intervals = [];
globalThis.setInterval = (fn, ms) => { intervals.push({ fn, ms, cleared: false }); return intervals.length; };
globalThis.clearInterval = (id) => { if (intervals[id - 1]) intervals[id - 1].cleared = true; };

// ---- 加载 -----------------------------------------------------------------
console.log('客户端半边加载自检\n');

await import(`file:///${join(ROOT, 'client.js').replace(/\\/g, '/')}`);
const entry = globalThis.__entry;

check('调用了 __ModuleLoader__.load', entry !== null && entry !== undefined);
// id 应当是包名：它只用于模块标识，与槽位 id 无关，所以在这里单独钉死
check('模块 id 是包名', entry?.id === 'dsh-stock-desk', `实际 ${entry?.id}`);
check('factory 是函数', typeof entry?.factory === 'function');

let mod = null;
let loadError = null;
try {
  mod = entry.factory((spec) => {
    if (spec === 'react') return React;
    throw new Error(`未预期的 require("${spec}")`);
  });
} catch (err) {
  loadError = err;
}
check('factory 执行不抛错', loadError === null, String(loadError?.stack ?? '').split('\n')[0]);
check('返回了 { inject, apply }', typeof mod?.apply === 'function');
check('inject 声明了 slots 与 locale',
  Array.isArray(mod?.inject) && mod.inject.includes('slots') && mod.inject.includes('locale'),
  JSON.stringify(mod?.inject));

// ---- apply ----------------------------------------------------------------
const effects = [];
const localeRegs = [];
const slotRegs = [];
let boundNs = null;

const ctx = {
  effect: (fn, label) => { effects.push(label); fn(); return () => {}; },
  locale: {
    register: (ns, dicts) => { localeRegs.push({ ns, dicts }); return () => {}; },
    bind: (ns) => {
      boundNs = ns;
      // 真实实现按当前语言查表；这里固定用 zh，验证的是「键能查到值」而不是语言切换
      const dict = localeRegs.at(-1)?.dicts?.zh ?? {};
      return (key) => dict[key] ?? key;
    },
  },
  slots: {
    inject: (slot, fn) => { fn(); return () => {}; },
    register: (reg, Component) => { slotRegs.push({ ...reg, Component }); return () => {}; },
  },
};

let applyError = null;
try { mod.apply(ctx); } catch (err) { applyError = err; }
check('apply 执行不抛错', applyError === null, String(applyError?.stack ?? '').split('\n')[0]);

check('注册了 1 次语言包', localeRegs.length === 1);
check('bind 的命名空间与 register 的一致', boundNs === localeRegs[0]?.ns,
  `bind=${boundNs} register=${localeRegs[0]?.ns}`);
check('语言包 zh/en 都有',
  Boolean(localeRegs[0]?.dicts?.zh && localeRegs[0]?.dicts?.en));
check('注册了内联样式 effect', effects.includes('dsh-stock-desk.client.styles'));
check('插入了 1 个 <style> 标签',
  styleTags.length === 1 && styleTags[0].dataset.pluginCss === 'dsh-stock-desk/client');

// 样式里有两条约定桩件永远验不出来，只能自己断言住：
// 1. 颜色一律走 --dsw-* 主题令牌，写死十六进制切主题就不跟随（方案 §8 第 8 条）。
// 2. shell.overlay 整层是 click-through，药丸必须自己打开指针事件，否则点不动、拖不动、关不掉。
const css = styleTags[0]?.textContent ?? '';
// 白名单只有一处：主按钮上的白字。令牌表里没有 on-brand / label-inverse 这类令牌，
// 而 brand-primary 是饱和色，白字在明暗两套主题下都成立。
const allowedHex = new Set(['#fff']);
const foundHex = [...new Set((css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).map((x) => x.toLowerCase()))];
const strayHex = foundHex.filter((x) => !allowedHex.has(x));
check('样式里没有写死的十六进制颜色（白名单只有主按钮白字）', strayHex.length === 0, strayHex.join(', '));
check('确实用上了主题令牌', css.includes('var(--dsw-alias-'), '一个都没用');
check('药丸显式打开了指针事件（shell.overlay 整层穿透）',
  /\.skd-pill\{[^}]*pointer-events:\s*auto/.test(css), '找不到 pointer-events:auto，药丸会点不动');

// ---- 三个槽位 --------------------------------------------------------------
const bySlot = (name) => slotRegs.filter((r) => r.name === name);
const panel = bySlot('sidebar.panellist')[0];
const main = bySlot('main')[0];

check('sidebar.panellist 注册 1 次', bySlot('sidebar.panellist').length === 1);
check('main 注册 1 次', bySlot('main').length === 1);
check('shell.overlay 注册 1 次', bySlot('shell.overlay').length === 1);
check('共注册 4 个槽位', slotRegs.length === 4, `实际 ${slotRegs.length}`);

// 崩溃兜底：面板里任何一个组件抛错，React 会卸载整棵子树 —— 用户看到的就是「一片黑」。
// 包一层错误边界之后至少能把错误显示出来，下一轮才有线索可查。
{
  const Boundary = mod.__test.DeskBoundary;
  const b = new Boundary({});
  b.state = { err: new Error('boom-test') };
  const txt = JSON.stringify(b.render()).slice(0, 400);
  check('错误边界：出错时渲染出错误信息而不是空白/黑屏', txt.includes('boom-test'), txt.slice(0, 140));
  const ok = new Boundary({});
  ok.state = { err: null };
  ok.props = { children: 'ok-child' };
  check('错误边界：正常时直接透传子节点', ok.render() === 'ok-child');
}
check('main 注册的是带错误边界的外壳 DeskSafe，不是裸面板',
  (() => { const m = slotRegs.find((x) => x.name === 'main'); return Boolean(m && m.Component && m.Component.name === 'DeskSafe'); })(),
  JSON.stringify(slotRegs.map((x) => `${x.name}:${x.Component?.name ?? '?'}`)));
check('三个注册点的组件都是函数', slotRegs.every((r) => typeof r.Component === 'function'));

// 这一条是整个客户端最要紧的不变量：侧边栏按钮的 id 必须等于 main 的 key，
// 否则点按钮打不开自己那一页，而且是静默失败
check('sidebar.panellist.id === main.key', panel?.id === main?.key,
  `id=${panel?.id} key=${main?.key}`);
// 再跨文件交叉验证：槽位 id 必须等于 HTTP 路由里的插件 slug，
// 否则「一个 slug 写歪」会在很远处才暴露
const apiSlug = SRC.match(/const API = "\/api\/([a-z0-9-]+)"/)?.[1];
check('槽位 id 与 API 前缀的 slug 一致', panel?.id === apiSlug,
  `槽位=${panel?.id} API=${apiSlug}`);
check('sidebar.panellist 有 order', typeof panel?.order === 'number');
// label 必须是 thunk：槽位目录写明它每次投影都重新读，传字符串则切语言后不会跟着变
check('label 是函数（切语言能跟着变）', typeof panel?.label === 'function',
  `实际 ${typeof panel?.label}`);
check('label() 解析成中文而不是 key', panel?.label?.() === localeRegs[0]?.dicts?.zh?.title,
  `实际 ${JSON.stringify(panel?.label?.())}`);

// ---- 词条完整性 ------------------------------------------------------------
const { zh, en } = localeRegs[0].dicts;
const missingEn = Object.keys(zh).filter((k) => !(k in en));
check('zh 与 en 词条一一对应', missingEn.length === 0, `en 缺少 ${missingEn.join(', ')}`);

const used = [...new Set([...SRC.matchAll(/T\("([a-zA-Z0-9_]+)"\)/g)].map((m) => m[1]))];
const undeclared = used.filter((k) => !(k in zh));
check(`${used.length} 个 T() 调用都有词条`, undeclared.length === 0, `缺 ${undeclared.join(', ')}`);

// 字面量扫不到的两处动态查表：交易时段 T(SESSION_LABEL[...])、五档两侧 T(side)
const dynSession = [...(SRC.match(/const SESSION_LABEL = \{([^}]*)\}/)?.[1] ?? '')
  .matchAll(/:\s*"([a-zA-Z0-9_]+)"/g)].map((m) => m[1]);
const dynLevels = [...SRC.matchAll(/levels\("([a-zA-Z0-9_]+)"\)/g)].map((m) => m[1]);
// DETAIL_GROUPS 的字段名与分组标题也都是动态查表（T(k) / T(g.title)），要整块捞出来
const detailBlock = SRC.split('const DETAIL_GROUPS = [')[1]?.split('\n    ];')[0] ?? '';
const dynDetail = [...detailBlock.matchAll(/"([a-zA-Z0-9_]+)"/g)].map((m) => m[1]);
// positionRows 返回的也是 [字段名, 文本] 对，同样要捞
const posBlock = SRC.split('function positionRows(q) {')[1]?.split('\n    }')[0] ?? '';
const dynPos = [...posBlock.matchAll(/\["([a-zA-Z0-9_]+)"/g)].map((m) => m[1]);
const dynamic = [...new Set([...dynSession, ...dynLevels, ...dynDetail, ...dynPos])];
check('收集到 4 个动态时段词条', dynSession.length === 4, `实际 ${dynSession.length}`);
check('收集到五档两侧的词条', dynLevels.includes('bids') && dynLevels.includes('asks'),
  dynLevels.join(', '));
check(`收集到明细的 ${dynDetail.length} 个动态字段`, dynDetail.length >= 22, `实际 ${dynDetail.length}`);
check(`收集到位置组的 ${dynPos.length} 个动态字段`, dynPos.length === 5, dynPos.join(', '));

// 同一个键在对象字面量里写两遍是合法 JS：不报错，后者静默覆盖前者。
// 这个坑踩过一次（替换本该删除的行，结果插了一个已存在的键），所以直接扫源码。
for (const lang of ['zh', 'en']) {
  const body = SRC.split(`const ${lang} = {`)[1]?.split('\n    };')[0] ?? '';
  const keys = [...body.matchAll(/^ {6}([a-zA-Z0-9_]+):/gm)].map((m) => m[1]);
  check(`${lang} 块解析出 ${Object.keys(lang === 'zh' ? zh : en).length} 个键`,
    keys.length === Object.keys(lang === 'zh' ? zh : en).length,
    `扫描到 ${keys.length}`);
  const dupes = [...new Set(keys.filter((k, i) => keys.indexOf(k) !== i))];
  check(`${lang} 没有重复键`, dupes.length === 0, dupes.join(', '));
}

const unused = Object.keys(zh).filter((k) => !used.includes(k) && !dynamic.includes(k));
check('没有声明了却用不上的词条', unused.length === 0, `多 ${unused.join(', ')}`);

// fill() 只认 {n}：写成 {0} 不会被替换，会把「已等 {0} 秒」原样显示给用户（漏过一次）
const badPh = Object.entries(zh).filter(([, v]) => typeof v === 'string' && /\{\d+\}/.test(v)).map(([k]) => k);
check('词条占位符只用 {n}，不用 {0}', badPh.length === 0, badPh.join(', '));

// 另一半：词条里写了 {n}，渲染时忘了套 fill()，用户就会看到「（扣 {n} 次额度）」
const needFill = Object.entries(zh)
  .filter(([, v]) => typeof v === 'string' && v.includes('{n}')).map(([k]) => k);
const unfilled = needFill.filter((k) => !new RegExp(`fill\\(T\\("${k}"\\)`).test(SRC));
check('带 {n} 的词条渲染时都套了 fill()', unfilled.length === 0, unfilled.join(', '));

// ---- 展示元数据（locale/*.json，与代码内字典是两回事）-----------------------
for (const lang of ['zh', 'en']) {
  let meta = null;
  try { meta = JSON.parse(readFileSync(join(ROOT, 'locale', `${lang}.json`), 'utf8')); } catch { /* 下面按 fail 处理 */ }
  check(`locale/${lang}.json 可解析`, meta !== null);
  check(`locale/${lang}.json 有 meta.title`, typeof meta?.meta?.title === 'string' && meta.meta.title.length > 0);
  check(`locale/${lang}.json 有 meta.description`,
    typeof meta?.meta?.description === 'string' && meta.meta.description.length > 0);
}

// ---- package.json 声明的导出必须真的存在 -------------------------------------
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
check('dsh.bundle.patch 指向的文件存在',
  readFileSync(join(ROOT, pkg.dsh?.bundle?.patch ?? '__none__'), 'utf8').includes('dsh-stock-desk'));
check('main 指向的文件存在', readFileSync(join(ROOT, pkg.main), 'utf8').length > 0);
check('dsh.client.platform 是 web', pkg.dsh?.client?.platform === 'web');
check('代码池文件存在', readFileSync(join(ROOT, 'data', 'universe.json'), 'utf8').length > 0);

// ---- 明细视图：把 §8 的验尸标准变成机器判定 ------------------------------------
const { quoteDate, todayKey, nextRefreshSec, RefreshMeter, applyDraftEdit, QuoteDetail, QuoteTable, IndexStrip, fieldText, positionRows, rangeRatio, orderRatio, cashText, money, Holdings, MonitorBar, DeskBoundary,
  rowEditDraft, mergeEditDraft,
  pnlOf, sortQuotes, PAGE_SIZE, dir,
  alertHit, alertsAllowed,
  alertWatch,
  BreadthBar, LimitGrid, BoardGrid, BoardDrill, Kline, klineChart, minuteChart, chartPick, chartYTicks, CH,
  DEFAULT_BARS, MIN_BARS, ZOOM_STEP, zoomWindow, panWindow,
  desk, DeskPage, DeskButton, Pill, SettingsTab, Settings, pillFlag, clampPillPos, sectorHint,
  PillView, isPillClick, nextIndexCode, heldRows, pillAnchor, swipeStep, narrStore, groupOf, nextGroupName, renamedGroups, nextRowCode, narrHistory, narrEntry, narrStamp, splitView, AnalysisPane, scenarioChart, optTable, screenList } = mod.__test ?? {};
check('导出了自检入口 __test',
  Boolean(QuoteDetail && QuoteTable && IndexStrip && fieldText && positionRows
    && BreadthBar && LimitGrid && BoardGrid && BoardDrill && desk && DeskPage && DeskButton && Pill));
check('导出了逐行编辑的两个纯函数（草稿只装一行 / 按行合并）',
  Boolean(rowEditDraft && mergeEditDraft));

// 单位写错不报错，只会安静地差几个数量级。下面两个数是真实接口取的：
//   贵州茅台 amount=450006（万元）→ 45.00 亿
//   贵州茅台 totalCap=16604.33（亿元）→ 1.66 万亿
// 本插件第一版对两个字段都用了同一个函数，成交额差 10000 倍
check('成交额按万元换算', fieldText?.('amount', 450006, null) === '45.00 亿',
  `实际 ${fieldText?.('amount', 450006, null)}`);
check('市值按亿元换算', fieldText?.('totalCap', 16604.33, null) === '1.66 万亿',
  `实际 ${fieldText?.('totalCap', 16604.33, null)}`);
check('字段缺失返回 null 而不是 0', fieldText?.('turnover', undefined, null) === null);
check('涨跌幅带百分号', fieldText?.('changePct', -0.06, null) === '-0.06%');

/** 把 React 元素树摊平成文本，用来断言界面上到底会不会出现某个词 */
const texts = (node) => {
  if (node === null || node === undefined || node === false || node === true) return [];
  if (typeof node === 'string' || typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return node.flatMap(texts);
  if (typeof node === 'function') return [];
  return [...texts(node.children), ...texts(node.props?.children), ...texts(node.props?.title)];
};

/**
 * 把元素树里所有字符串值都收起来，props 也算。
 *
 * texts 只沿 children / title 往下走，而降级文案挂在 Msg 的 text 这个 prop 上，
 * 因为它是个函数组件 —— texts 不展开函数组件，于是「拿不到」三个字一个字都看不到，
 * 断言会误判成「渲染是空的」。
 */
const strings = (node, out = [], onErr = null, seen = new WeakSet()) => {
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
  if (Array.isArray(node)) { node.forEach((x) => strings(x, out, onErr, seen)); return out; }
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (typeof node === 'function') return out;
  // mountLive 的 attachRefs 会把元素的 props.ref.current 指回元素自己，
  // 下面按 Object.values 全量下钻就会无限递归，以 Maximum call stack size exceeded 收场。
  // 这种崩法会把整个自检文件的后续用例一起埋掉，所以挡在这，不要留给调用方。
  if (seen.has(node)) return out;
  seen.add(node);
  // 函数组件必须展开：文字在组件自己的 render 里，不在元素上。
  //
  // 不展开的后果是整页文字里只剩 props 上那几个字符串（分组名、代码、股票名），
  // 所有真正渲染出来的数字一个都看不到 —— 「整页里有指数点位」会红，
  // 而我看不出问题在哪：早先这个文件的 check 通过时不打印，
  // 一片空白既可能是没渲染，也可能只是没打印。这两件事必须能分开。
  //
  // 展开时抛错一律上报，不许静默吞掉：吞掉的是一整棵子树，
  // 表现是「这一段没渲染」，而真实原因是某个组件崩了 —— 两者必须能分开。
  if (node.type && typeof node.type === 'function') {
    // 桩件的 createElement 把子节点放在元素自己的字段上（{type, props, children}），
    // 而真实 React 是塞进 props.children 的。展开组件时必须把两者合并 ——
    // 不合并就丢掉全部子节点：组件照常返回、也不抛错，只是里面空了，
    // 表现和「这一段真的没渲染」一模一样，分不出来。
    const merged = Object.assign({}, node.props, { children: node.children });
    let sub;
    try { sub = node.type(merged); }
    catch (e) { if (onErr) onErr(node.type.name || '(匿名组件)', e); return out; }
    return strings(sub, out, onErr, seen);
  }
  for (const v of Object.values(node)) strings(v, out, onErr, seen);
  return out;
};

// ---- 降级渲染：拿不到数据时不能崩，也不能整块空着 --------------------------------
// 真实状态是整段缺失（不是给一个半截对象），这是实测到的服务降级形态。
// 契约测试只能验「响应形状对不对」，验不了「客户端遇到这个形状会不会白屏」。
// 板块格子（BoardGrid）带 hook，不能在这里直接当纯函数调，它的降级与交互
// 放到下面 【板块格子】 那一组用 mountLive 跑。
console.log('\n【降级渲染】\n');
const DEGRADED = [
  ['涨跌家数整段缺失', () => BreadthBar({ breadth: undefined })],
];
for (const [label, run] of DEGRADED) {
  let node = null;
  let err = null;
  try { node = run(); } catch (e) { err = e; }
  check(`${label}：不抛错`, err === null, err?.message);
  const got = err ? [] : strings(node);
  check(`${label}：渲染出了内容，而不是空白`, got.length > 0, got.join(' / ').slice(0, 72));
}

// 全市场成交额：A 股动辄上万亿，直接打印 1437336430000 没人读得下去。
// 分档写错过一次的单位问题（成交额差 10000 倍）就在本项目发生过，所以逐档断死。
check('金额格式化：上万亿按「万亿」', cashText(1437336430000) === '1.44 万亿', cashText(1437336430000));
check('金额格式化：上亿按「亿」', cashText(4500060000) === '45 亿', cashText(4500060000));
check('金额格式化：上万按「万」', cashText(45600000) === '4560 万', cashText(45600000));
check('金额格式化：空值给「—」而不是 0', cashText(null) === '—', cashText(null));

// 卡片真的把成交额与三个家数都渲染出来了（不只是数据里有）
const bb = strings(BreadthBar({ breadth: { up: 2202, down: 2861, flat: 510, amount: 1437336430000 } })).join(' ');
check('涨跌家数卡里出现了全市场成交额', bb.includes('全市场成交额') && bb.includes('1.44 万亿'), bb.slice(0, 100));
check('涨跌家数卡里三个家数都在', bb.includes('2202') && bb.includes('2861') && bb.includes('510'), bb.slice(0, 100));
check('涨跌家数卡不再渲染百分比图例（条本身已经表达了比例）', !/（\d+\.\d+%）/.test(bb), bb.slice(0, 100));

// 「有数据时到底渲染出了什么」——上面那组只测了缺失路径，结果漏掉一个真 bug：
// 涨停那张卡曾经读 overview.limitUp.num，而宿主给的是 limitUp.today.num，
// 少读一层 → 四个数字全取到 undefined → 界面上「涨停 / 炸板 / 跌停」齐刷刷显示「—」。
// 数据明明在。测试全绿，用户却看到空的 —— 因为没有任何一条断言在验「数字出来了」。
// 夹具的形状也得跟宿主一致，否则这类错误永远测不出来。
console.log('\n【有数据时的渲染：数字必须真的出来】\n');

/** 把组件树展开成元素数组，用于统计可点元素、找 svg 等。后面 K 线那组也在用它 */
const collectEls = (node, out = []) => {
  if (Array.isArray(node)) { node.forEach((x) => collectEls(x, out)); return out; }
  if (!node || typeof node !== 'object') return out;
  if (typeof node.type === 'function') {
    // class 组件不能当函数调（Class constructor cannot be invoked without 'new'）。
    // React 用 Component.prototype.isReactComponent 标记它们，这里照同一套判断跳过 ——
    // 边界组件本来也不需要被展开，它只在出错时才会渲染别的东西。
    // 用源码判断是不是 class：自检里的假 React 不给 Component 打 isReactComponent 标记，
    // 只能看函数文本开头 —— 'class X extends ...' 与 'function X(' 的区别是确定的
    const isClass = /^\s*class[\s{]/.test(Function.prototype.toString.call(node.type));
    if (!isClass) collectEls(node.type(Object.assign({}, node.props, { children: node.children })), out);
    return out;
  }
  if (node.type) out.push(node);
  collectEls(node.children, out);
  collectEls(node.props?.children, out);
  return out;
};

const OVERVIEW_REAL = {
  source: '同花顺',
  date: '20261019',
  tradeStatus: { id: 'closed', name: '已收盘' },
  limitUp: { today: { num: 47, openNum: 19, historyNum: 66, rate: 0.7121 },
             yesterday: { num: 59, openNum: 49, historyNum: 108, rate: 0.5463 } },
  limitDown: { today: { num: 22, openNum: 9, historyNum: 31, rate: 0.7097 },
               yesterday: { num: 9, openNum: 5, historyNum: 14, rate: 0.6429 } },
};
const LADDER_REAL = [
  { height: 3, number: 2, stocks: [{ code: 'sz002889', name: '东方嘉盛' }] },
  { height: 2, number: 9, stocks: [{ code: 'sz000576', name: '甘化科工' }] },
];
// LimitGrid 带 hook，不能当纯函数直接调 —— 它的渲染与下钻断言
// 放到后面【涨停格子】那一组用 mountLive 跑（那时桩件运行时已经搭好了）。

// K 线：图最容易崩的地方不是「画得好不好看」，而是喂进去的数据不合预期时会不会抛。
// 所以按状态空间测：正常 120 根、只有 1 根、close 全缺、volume 全缺、空数组。
console.log('\n【K 线：喂各种形状都不许抛】\n');
const bar = (i, o, c, h, l, v) => ({ date: `2026-10-${String((i % 28) + 1).padStart(2, '0')}`, open: o, close: c, high: h, low: l, volume: v });
const mk = (n) => Array.from({ length: n }, (_, i) => bar(i, 100 + i, 101 + i, 103 + i, 99 + i, 1000 + i * 10));
const KLINE_CASES = [
  ['正常 120 根', mk(120), 120],
  ['只有 1 根（均线全部不足期）', mk(1), 1],
  ['只有 2 根', mk(2), 2],
  ['空数组', [], 0],
];
for (const [label, cs, n] of KLINE_CASES) {
  let r = null, err = null;
  try { r = klineChart(cs, 'sh600519'); } catch (e) { err = e; }
  check(`K线 ${label}：不抛错`, err === null, err?.message);
  if (!r) continue;
  const segs = strings(r.svg);
  check(`K线 ${label}：画出了内容而不是空白`, segs.length > 0, `${segs.length} 段`);
  if (n > 0) check(`K线 ${label}：每根都有蜡烛`, segs.filter((s) => s === 'g').length === n, `${segs.filter((s) => s === 'g').length} 根 / 期望 ${n}`);
  // NaN 会静默画成空白（SVG 忽略非法坐标），断言必须显式查
  const nan = segs.filter((s) => typeof s === 'string' && s.includes('NaN')).length;
  check(`K线 ${label}：坐标里没有 NaN`, nan === 0, `${nan} 处 NaN`);
  check(`K线 ${label}：三条均线都在`, r.mas.length === 3, `${r.mas.length} 条`);
}
// 缺字段：腾讯的成交额/换手率就是 null，东财的分钟线又没有 date 之外的补齐
const sparse = mk(30).map((c) => ({ ...c, volume: null }));
let sparseErr = null;
try { klineChart(sparse, 'x'); } catch (e) { sparseErr = e; }
check('K线 volume 整列为 null 时不抛（腾讯不给成交额，成交量偶尔也缺）', sparseErr === null, sparseErr?.message);
const noClose = mk(30).map((c) => ({ ...c, close: null }));
let ncErr = null;
try { klineChart(noClose, 'x'); } catch (e) { ncErr = e; }
check('K线 close 整列为 null 时不抛', ncErr === null, ncErr?.message);
// 均线不足期时必须是 null 而不是拿前几根硬凑
check('K线 不足 20 根时 MA20 前几项是 null，不是硬凑的假值',
  klineChart(mk(10), 'x').mas[2].vals.every((v) => v === null), JSON.stringify(klineChart(mk(10), 'x').mas[2].vals));
check('K线 20 根时 MA20 最后一项有值',
  typeof klineChart(mk(20), 'x').lastMa(klineChart(mk(20), 'x').mas[2]) === 'number', '');

// 分时：同样按状态空间测。但分时有一条 K 线没有的性质必须单独锁住 ——
// 纵轴以昨收为中心上下对称。若照 K 线那样按最高最低铺满，涨 1% 和跌 1% 会被画成一样高，
// 「今天到底涨了还是跌了」这个最该一眼看出的信息就丢了。而且这种错不会抛异常，只会画歪。
console.log('\n【分时图】\n');
const mkMin = (n) => ({
  prevClose: 100,
  points: Array.from({ length: n }, (_, i) => ({
    time: String(930 + i).padStart(4, '0'),
    price: 100 + ((i % 11) - 5), volume: 10 + i, avg: 100 + ((i % 7) - 3),
  })),
});
for (const [label, mi] of [
  ['正常 242 点', mkMin(242)],
  ['只有 1 点', mkMin(1)],
  ['零点', { prevClose: 100, points: [] }],
  ['没有 prevClose', { points: mkMin(10).points }],
  ['points 不是数组', { prevClose: 100, points: null }],
]) {
  let r = null, err = null;
  try { r = minuteChart(mi, 'sh600519'); } catch (e) { err = e; }
  check(`分时 ${label}：不抛错`, err === null, err?.message);
  if (!r) continue;
  const segs = strings(r.svg);
  check(`分时 ${label}：画出了内容而不是空白`, segs.length > 0, `${segs.length} 段`);
  const nan = segs.filter((s) => typeof s === 'string' && s.includes('NaN')).length;
  check(`分时 ${label}：坐标里没有 NaN`, nan === 0, `${nan} 处 NaN`);
  check(`分时 ${label}：图例三条（价 / 均 / 昨收）齐`, r.legend.length === 3, String(r.legend.length));
}
{
  const r = minuteChart(mkMin(242), 'sh600519');
  const els = collectEls(r.svg, []);
  const baseEl = els.find((e) => e?.props?.className === 'skd-k-base');
  const baseY = Number(baseEl?.props?.y1);
  check('分时：昨收基准线画在纵轴正中',
    Number.isFinite(baseY) && Math.abs(baseY - (CH.MT + CH.PH / 2)) < 1.5,
    `y=${baseY} vs ${CH.MT + CH.PH / 2}`);
  // 顶部那条刻度原来是骑在 y=0 上的，11px 的文字有约 8px 伸到画布外被切掉半个字 ——
  // 用户说的「有一些被遮挡了」就是这个。MT 是给它留的头。
  check('图表：画布上方留了边距，顶部刻度不会被切掉', CH.MT >= 9, `MT=${CH.MT}`);
  const priceEl = els.find((e) => String(e?.props?.className ?? '').includes('mprice'));
  const ys = String(priceEl?.props?.points ?? '').split(' ').filter(Boolean).map((p) => Number(p.split(',')[1]));
  check('分时：价格线的点都解析出来了', ys.length === 242, `${ys.length} 个`);
  check('分时：价格线的上下幅度关于基准对称（涨跌不会被画成一样高）',
    Math.abs((Math.min(...ys) + Math.max(...ys)) / 2 - baseY) < 2,
    `中位 ${((Math.min(...ys) + Math.max(...ys)) / 2).toFixed(1)} vs 基准 ${baseY}`);
  const avgEl = els.find((e) => String(e?.props?.className ?? '').includes('mavg'));
  check('分时：均价线也画出来了', String(avgEl?.props?.points ?? '').length > 0, '');
  const vbars = els.filter((e) => /skd-k-vbar-(up|dn)/.test(String(e?.props?.className ?? '')));
  check('分时：每分钟一根量能柱', vbars.length === 242, `${vbars.length} 根`);
  check('分时：量能柱有涨有跌两种颜色，不是全一色',
    new Set(vbars.map((e) => e.props.className)).size === 2,
    [...new Set(vbars.map((e) => e.props.className))].join('/'));

  // ---- 这一轮加的东西：刻度 / 网格 / 面积 / 光标 ----
  // 上一版整张图上一个数字都没有，用户的原话是「看不懂」。刻度就是那次的修复，
  // 所以要锁住「刻度确实画出来了」，而不只是「没抛错」。
  const axis = els.filter((e) => e?.props?.className === 'skd-k-axis');
  // 桩件的 createElement 把子节点挂在 node.children 上，不是 props.children ——
  // 与真实 React 不同，取值要按桩件的来
  const txt = (e) => (Array.isArray(e?.children) ? e.children.join('') : String(e?.children ?? ''));
  const axisVals = axis.map(txt);
  check('分时：左右刻度都画了（5 行 × 2 列）', axis.length === 10, `${axis.length} 个`);
  check('分时：左刻度是价位，带两位小数', axisVals.filter((v) => /^\d+\.\d{2}$/.test(v)).length === 5,
    axisVals.slice(0, 6).join(' '));
  check('分时：右刻度是涨跌幅且带正负号', axisVals.filter((v) => /^[+-]\d+\.\d{2}%$/.test(v)).length === 5,
    axisVals.filter((v) => v.includes('%')).join(' '));
  // 昨收那一条右刻度必须是 0.00% —— 它同时校验了对称性和刻度换算
  check('分时：基准线那一行的右刻度是 +0.00%（纵轴对称的直接证据）',
    axisVals.includes('+0.00%'), axisVals.join(' '));
  check('分时：画了网格线', els.filter((e) => e?.props?.className === 'skd-k-grid').length === 5,
    String(els.filter((e) => e?.props?.className === 'skd-k-grid').length));
  check('分时：面积画了两块（基准线以上涨色、以下跌色）',
    els.filter((e) => /skd-k-area-(up|dn)/.test(String(e?.props?.className ?? ''))).length === 2, '');
  check('分时：两块面积各自挂了裁剪区，否则会互相盖住',
    new Set(els.filter((e) => /skd-k-area-/.test(String(e?.props?.className ?? '')))
      .map((e) => e.props.clipPath)).size === 2, '');
  check('分时：没悬停时有最新价的圆点', els.some((e) => e?.props?.className === 'skd-k-dot'), '');

  // 光标：hover 传下标就该出现十字线，不传就不该有
  const noHover = collectEls(minuteChart(mkMin(50), 'x', null).svg, []);
  const withHover = collectEls(minuteChart(mkMin(50), 'x', 10).svg, []);
  check('分时：没悬停时没有十字线', !noHover.some((e) => e?.props?.className === 'skd-k-cross'), '');
  check('分时：悬停时出现十字线', withHover.some((e) => e?.props?.className === 'skd-k-cross'), '');
  check('分时：悬停时圆点换成光标点，不会两个点同时出现',
    withHover.some((e) => e?.props?.className === 'skd-k-crossdot')
    && !withHover.some((e) => e?.props?.className === 'skd-k-dot'), '');
  // 图例要跟着光标走，否则光标移了读数还是最后一根的，等于白加
  const legText = (i) => strings(minuteChart(mkMin(50), 'x', i).legend).join(' ');
  check('分时：图例读数跟着光标走（首点与末点不同）', legText(0) !== legText(49), `${legText(0)} vs ${legText(49)}`);
  check('分时：光标在首点时读的是首点的价', legText(0).includes('95.00'), legText(0));
}

// ---- 能跑 hook 的运行时 ----------------------------------------------------
// 上面的桩件里 useState / useEffect 都是空实现，于是「交互层」在自检里完全不可见：
// 点了没反应、拖了没反应、滚了没反应，这类 bug 一个都测不出来。
// 而最近四个 bug（移除没反应、详情被遮挡、没滚动条、缩放没反应）全在这一层。
//
// 这里补一个最小可用的 hook 运行时：setState 会触发重渲染、effect 会真跑、
// ref 会挂到元素上、addEventListener 装得上。代价是它只支持函数组件和无 key 的
// 静态子树，够用就行。
{
  const tick = () => new Promise((r) => setTimeout(r, 0));

  /** 造一个带事件系统的元素。真实 DOM 有 addEventListener，桩件必须也有，否则测不到滚轮 */
  const createLive = (type, props, ...children) => {
    const el = { type, props: props ?? {}, children };
    el.listeners = {};
    // 记下 opts：passive:false 是滚轮能拦截页面的前提，不记就锁不住
    el.addEventListener = (n, fn, opts) => { (el.listeners[n] = el.listeners[n] ?? []).push({ fn, opts }); };
    el.removeEventListener = (n, fn) => {
      el.listeners[n] = (el.listeners[n] ?? []).filter((x) => x.fn !== fn);
    };
    // 固定 720 宽：与 viewBox 同宽，屏幕坐标等于 SVG 坐标，换算结果好断言
    el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 720, height: 268 });
    return el;
  };

  /**
   * 挂载一个组件并跑到静止：渲染 → 跑 effect → 等 setState → 再渲染，最多 10 轮。
   *
   * @param {object} entry __ModuleLoader__ 收到的 entry
   * @param {string} name __test 里的组件名
   * @param {object} props 组件属性
   */
  async function mountLive(entry, name, props) {
    const rt = { hooks: [], cursor: 0, queue: [], dirty: false };
    let tree = null;

    const ReactLive = {
      createElement: createLive,
      Fragment: Symbol('Fragment'),
      Component,
      useState(init) {
        const i = rt.cursor++;
        if (!(i in rt.hooks)) rt.hooks[i] = typeof init === 'function' ? init() : init;
        return [rt.hooks[i], (v) => {
          const next = typeof v === 'function' ? v(rt.hooks[i]) : v;
          if (Object.is(next, rt.hooks[i])) return;
          rt.hooks[i] = next;
          rt.dirty = true;
        }];
      },
      useEffect(fn, deps) {
        const i = rt.cursor++;
        const prev = rt.hooks[i];
        const same = prev && deps && prev.deps
          && deps.length === prev.deps.length
          && deps.every((d, k) => Object.is(d, prev.deps[k]));
        if (same) return;
        rt.queue.push(() => {
          if (prev && typeof prev.cleanup === 'function') prev.cleanup();
          rt.hooks[i] = { deps, cleanup: fn() };
        });
      },
      useRef(v) {
        const i = rt.cursor++;
        if (!(i in rt.hooks)) rt.hooks[i] = { current: v };
        return rt.hooks[i];
      },
      useCallback: (fn) => fn,
      useMemo: (fn) => fn(),
    };

    const Comp = entry.factory((s) => {
      if (s === 'react') return ReactLive;
      throw new Error(`未预期的 require("${s}")`);
    }).__test[name];

    // 词条是 apply 时注册进来的，不跑 apply 的话 T("kDay") 只会原样返回 "kDay"，
    // 于是「找不到日K页签」这种失败看起来像组件的问题，其实是测试环境没搭好
    let dicts = null;
    let mod2 = null;
    try {
      mod2 = entry.factory((s) => {
        if (s === 'react') return ReactLive;
        throw new Error(`未预期的 require("${s}")`);
      });
    } catch { /* 下面按 fail 处理 */ }
    const Comp2 = mod2?.__test?.[name] ?? Comp;
    try {
      mod2?.apply({
        effect: (fn) => { fn(); return () => {}; },
        locale: {
          register: (ns, d) => { dicts = d; return () => {}; },
          // 懒查表：bind 可能在 register 之前被调用，直接取值会拿到 null
          bind: () => (k) => dicts?.zh?.[k] ?? k,
        },
        slots: { inject: (s, fn) => { fn(); return () => {}; }, register: () => () => {} },
      });
    } catch { /* 词条缺失只影响文案断言，不该让整块挂掉 */ }

    /** React 在 effect 之前把 ref 挂上，这里照做，否则滚轮 effect 拿不到元素 */
    const attachRefs = (node) => {
      if (!node || typeof node !== 'object') return;
      if (node.props && node.props.ref && typeof node.props.ref === 'object') node.props.ref.current = node;
      for (const c of node.children ?? []) attachRefs(c);
      attachRefs(node.props?.children);
    };

    const paint = () => {
      rt.cursor = 0;
      rt.dirty = false;
      tree = Comp2(props);
      attachRefs(tree);
    };

    paint();
    for (let i = 0; i < 10; i += 1) {
      for (const job of rt.queue.splice(0)) job();
      await tick();
      if (rt.dirty) paint();
      else if (rt.queue.length === 0) break;
    }

    /**
     * 往树上找第一个满足条件的元素；函数组件会被展开。
     * 带 seen 集合：树里一旦出现回边（元素把自己挂进自己的 props）会无限递归，
     * 那会以 Maximum call stack size exceeded 的形式炸掉整个自检文件，
     * 把后面所有用例一起埋掉 —— 比断言失败难查得多。
     */
    let cycles = 0;
    const walk = (node, visit, seen) => {
      if (!node || typeof node !== 'object') return false;
      if (seen.has(node)) { cycles++; return false; }
      seen.add(node);
      if (visit(node)) return true;
      for (const c of node.children ?? []) if (walk(c, visit, seen)) return true;
      if (node.props && walk(node.props.children, visit, seen)) return true;
      return false;
    };
    const find = (pred, node = tree) => {
      const hit = { v: null };
      walk(node, (n) => { if (n.type && pred(n)) { hit.v = n; return true; } return false; }, new WeakSet());
      return hit.v;
    };
    const all = (pred, node = tree, out = []) => {
      walk(node, (n) => { if (n.type && pred(n)) out.push(n); return false; }, new WeakSet());
      return out;
    };
    const cycleCount = () => cycles;
    /**
     * 把 setState 之后的重渲染跑完。
     *
     * fire / click 内部用它；直接调 props.onChange 的用例也必须用它 ——
     * rt.dirty 只在这几个 helper 的循环里被消费，自己 await 一个 setTimeout 是不会重渲染的
     * （排查记录：取消勾选后按钮上的数字不变，一开始被当成 setPick 没生效）。
     */
    const flush = async () => {
      for (let i = 0; i < 6; i += 1) {
        for (const job of rt.queue.splice(0)) job();
        await tick();
        if (rt.dirty) paint();
        else break;
      }
    };
    /** 派发事件后把重渲染跑完 */
    const fire = async (el, name, ev) => {
      for (const x of el.listeners[name] ?? []) x.fn(ev);
      await flush();
    };
    const click = async (el) => {
      const fn = el.props.onClick ?? el.props['onClick'];
      if (fn) fn({ preventDefault() {}, stopPropagation() {} });
      await flush();
    };

    return { rt, find, all, fire, click, flush, cycleCount, get tree() { return tree; } };
  }
  globalThis.__mountLive = mountLive;

  // 真实数据形状：分时 242 点、K 线 250 根
  const SEQ = [];
  for (let i = 0; i < 250; i += 1) {
    const t = 100 + Math.sin(i / 9) * 8;
    SEQ.push({
      date: `2026-01-${String((i % 28) + 1).padStart(2, '0')}`,
      open: t, close: t + 1, high: t + 2, low: t - 2,
      volume: 1000 + i, changePct: i % 2 ? 0.5 : -0.5,
    });
  }
  const MIN_PTS = [];
  for (let i = 0; i < 242; i += 1) {
    const m = i < 120 ? 570 + i : 780 + (i - 120);
    MIN_PTS.push({
      time: `${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}`,
      price: 100 + Math.sin(i / 7) * 3, avg: 100 + Math.sin(i / 9) * 1.5, volume: 10 + i,
    });
  }
  // 板块下钻的假响应：20 只一页、共 3 页 —— 与宿主 /board 的真实形状一致
  const BOARD_ROWS = Array.from({ length: 20 }, (_, i) => ({
    code: `60${String(i).padStart(4, '0')}`, name: `成分股${i}`, price: 10 + i, changePct: 9 - i * 0.3,
  }));
  globalThis.fetch = async (url) => {
    const u = String(url);
    // code=999999 专门用来模拟「撞上同花顺免费上限」的那种响应
    const trunc = u.includes('code=999999');
    const body = u.includes('/kline')
      ? { ok: true, data: { code: 'sh600519', name: '测试', candles: SEQ } }
      : u.includes('/board')
        ? (() => {
            // 必须真的按 offset/size 切片：不切的话「一页渲染 10 只」永远失败不了，
            // 分页就成了摆设
            const sp = new URLSearchParams(u.split('?')[1] ?? '');
            const off = Number(sp.get('offset')) || 0;
            const sz = Number(sp.get('size')) || 20;
            return { ok: true, data: {
              items: BOARD_ROWS.slice(off, off + sz),
              page: Math.floor(off / sz) + 1,
              totalPages: Math.max(1, Math.ceil(BOARD_ROWS.length / sz)),
              offset: off, size: sz,
              ...(trunc ? { truncated: true, freeStocks: 100 } : {}) } };
          })()
        : u.includes('/quote')
          ? { ok: true, data: { items: [{ code: 'sh600519', name: '贵州茅台', kind: 'stock', board: '沪主板',
              fields: { price: 1328.26, changePct: -0.06, prevClose: 1329, open: 1322.5, high: 1348.6, low: 1321 },
              ladder: null, limit: null }], missing: [] } }
        : u.includes('/pool')
          ? { ok: true, data: { type: 'limitup', total: 12, source: '同花顺涨停池',
              // 12 条：正好能验「10 条一页、共 2 页」
              items: [
                { code: 'sz002889', name: '东方嘉盛', price: 12.5, changePct: 10.01, continueNum: 3, reason: '机器人' },
                { code: 'sz000576', name: '甘化科工', price: 8.8, changePct: 10.02, continueNum: 2, reason: '军工' },
                ...Array.from({ length: 10 }, (_, i) => ({
                  code: 'sh60' + String(1000 + i), name: '补位' + i, price: 10 + i, changePct: 10, continueNum: 1, reason: '测试',
                })),
              ] } }
          : { ok: true, data: { code: 'sh600519', name: '测试', prevClose: 100, points: MIN_PTS } };
    return { ok: true, json: async () => body };
  };

  const entry2 = globalThis.__entry;
  const bars = (hh) => hh.all((e) => e.type === 'rect'
    && /skd-k-vbar|skd-k-body/.test(String(e.props.className ?? ''))).length;
  const hint = (hh) => hh.all((e) => e.props?.className === 'skd-k-hint')
    .map((e) => (Array.isArray(e.children) ? e.children.join('') : ''))[0] ?? '';

  // ---- 默认页签（分时）必须能滚 ----
  // 这条就是用户踩的坑：默认落在分时，而缩放/平移当时只对 K 线生效，
  // 提示文字却无条件写着「Ctrl+滚轮缩放」—— 说得到、做不到。
  {
    const m = await mountLive(entry2, 'Kline', { code: 'sh600519' });
    const svg = m.find((e) => e.type === 'svg');
    check('交互：默认页签渲染出图（不是空壳）', svg !== null, String(!!svg));
    check('交互：svg 上装了滚轮监听', (svg?.listeners?.wheel ?? []).length === 1,
      String((svg?.listeners?.wheel ?? []).length));
    // passive 必须是 false：默认 passive 时 preventDefault 无效，图放大了整页也跟着滚
    check('交互：滚轮监听注册为 passive:false（否则拦不住页面滚动）',
      svg?.listeners?.wheel?.[0]?.opts?.passive === false,
      JSON.stringify(svg?.listeners?.wheel?.[0]?.opts));
    check('交互：svg 上装了按下与移动（拖动平移的入口）',
      typeof svg?.props?.onMouseDown === 'function' && typeof svg?.props?.onMouseMove === 'function',
      `${typeof svg?.props?.onMouseDown} / ${typeof svg?.props?.onMouseMove}`);
    check('交互：默认是分时，全天 242 点都画出来', bars(m) === 242, String(bars(m)));
    check('交互：分时也给出了缩放提示（提示与能力必须一致）',
      hint(m).includes('缩放'), JSON.stringify(hint(m)));

    // Ctrl + 向上滚 = 放大
    await m.fire(svg, 'wheel', { ctrlKey: true, deltaY: -1, clientX: 360, preventDefault() {} });
    const after = bars(m);
    check('交互：分时上 Ctrl+向上滚真的放大了（这就是用户说「没效果」的那一步）',
      after < 242 && after > 0, `242 → ${after}`);

    // 不按 Ctrl 时不能拦截滚轮，否则页面滚不动
    const pd = { called: false };
    await m.fire(svg, 'wheel', { ctrlKey: false, deltaY: -1, clientX: 360, preventDefault() { pd.called = true; } });
    check('交互：不按 Ctrl 时不拦截滚轮（页面该滚还得滚）', pd.called === false, String(pd.called));

    // 拖动平移：先按下滑动，视窗应该移动（根数不变，起止变了）
    const svg2 = m.find((e) => e.type === 'svg');
    await m.fire(svg2, 'mousedown', { clientX: 360, currentTarget: svg2 });
    const beforeDrag = bars(m);
    await m.fire(svg2, 'mousemove', { clientX: 60, currentTarget: svg2 });
    check('交互：按住拖动不改变根数（只有缩放才改根数）', bars(m) === beforeDrag,
      `${beforeDrag} → ${bars(m)}`);

    // 切到日K
    const tab = m.all((e) => e.props?.className === 'skd-tab'
      && String(e.children?.[0]) === '日K')[0];
    check('交互：能找到日K页签', tab !== undefined, String(!!tab));
    await m.click(tab);
    check('交互：切到日K后画的是 120 根（默认视窗）', bars(m) === 120, String(bars(m)));
    const svg3 = m.find((e) => e.type === 'svg');
    await m.fire(svg3, 'wheel', { ctrlKey: true, deltaY: -1, clientX: 360, preventDefault() {} });
    check('交互：日K 上 Ctrl+向上滚也能放大', bars(m) < 120, String(bars(m)));
  }
}
// ---- 板块格子：三个维度 + 可下钻 + 20 只/页 + 翻得动 ---------------------------
// 用户要的就是这三件事，所以断言必须落在「格子出来了 / 点得下去 / 翻得动」上，
// 而不是「组件返回了一个对象」。降级（rank 整段缺失）也在这里验，
// 因为 BoardGrid 带 hook，不能当纯函数直接调。
console.log('\n【板块格子】\n');
{
  const entry3 = globalThis.__entry;
  // mountLive 定义在上一块的块作用域里，靠 globalThis 暴露出来
  const mountLive = globalThis.__mountLive;
  const mk10 = (f) => Array.from({ length: 10 }, (_, i) => f(i));
  const RANK = {
    up: mk10((i) => ({
      code: `8811${String(i).padStart(2, '0')}`, name: `涨行业${i}`, changePct: 3 - i * 0.2,
      upCount: 10 + i, downCount: 5, leader: { name: `龙头${i}`, price: 10, changePct: 5 },
    })),
    down: mk10((i) => ({
      code: `8812${String(i).padStart(2, '0')}`, name: `跌行业${i}`, changePct: -3 + i * 0.2,
      upCount: 1, downCount: 20 + i, leader: { name: `抗跌${i}` },
    })),
    limit: mk10((i) => ({
      name: `概念${i}`, limitUpNum: 18 - i, continuousNum: 4, high: '3天3板',
      // 留最后一个没有 drillCode：映射不到同花顺代码时必须画成不可点，
      // 而不是让用户点下去看到一个空面板
      drillCode: i === 9 ? '' : `3015${String(i).padStart(2, '0')}`,
      drillKind: i === 9 ? '' : 'gn',
    })),
  };

  // 桩件的 walk 只遍历 children、不展开子组件，所以：
  // 找「子组件有没有被挂上」靠 type.name，「子组件渲染出了什么」要把子组件单独挂一遍。
  const comp = (m, name) => m.find((e) => typeof e.type === 'function' && e.type.name === name);

  // 降级：整段缺失不能白屏
  {
    const m = await mountLive(entry3, 'BoardGrid', { rank: undefined });
    const msg = comp(m, 'Msg');
    check('板块格子：rank 整段缺失时给出 Msg 提示而不是抛错',
      Boolean(msg) && String(msg.props?.text ?? '').length > 0, JSON.stringify(msg?.props?.text));
    check('板块格子：rank 整段缺失时不渲染格子',
      m.all((e) => String(e.props?.className ?? '').split(' ').includes('skd-bcell')).length === 0);
  }

  const m = await mountLive(entry3, 'BoardGrid', { rank: RANK, onPick: () => {} });
  const cells = () => m.all((e) => String(e.props?.className ?? '').split(' ').includes('skd-bcell'));
  const tabs = () => m.all((e) => e.props?.className === 'skd-btab');

  // 只有两个维度：涨最狠 / 跌最狠。
  // 「涨停最多」那个 tab 已经删掉 —— 它和上面那张涨停卡讲的是同一批股票，
  // 两个入口只会让人以为是两回事。
  check('板块格子：只有两个维度 tab（涨最狠 / 跌最狠）', tabs().length === 2, String(tabs().length));
  check('板块格子：不再有「涨停最多」tab',
    tabs().every((t) => String(t.children?.[0]) !== '涨停最多'),
    tabs().map((t) => String(t.children?.[0])).join(','));
  check('板块格子：默认维度渲染 10 个格子', cells().length === 10, String(cells().length));
  const cellText = (el) => (el?.children ?? []).map((c) => (c?.children ?? []).join?.('') ?? '').join('|');
  check('板块格子：格子里有板块名和涨跌幅',
    cellText(cells()[0]).includes('涨行业0') && cellText(cells()[0]).includes('3.00%'),
    cellText(cells()[0]).slice(0, 60));

  // data-d 的值域断言。这里曾经写成 dir(x.changePct)，而 dir() 返回的是 CSS 类名
  // "skd-up"，于是 data-d="skd-up" 与 [data-d="up"] 永不匹配 —— 格子一格底色都没有，
  // 浅色主题下一片白。用户报的现象是「点上去按钮变全白」。
  // 只断言「有 data-d 这个属性」是测不出来的，必须断言它取哪几个值。
  const dvals = () => cells().map((c) => String(c.props?.['data-d']));
  check('板块格子：data-d 只取 up/down/flat 三个纯值（不是 CSS 类名）',
    dvals().every((v) => ['up', 'down', 'flat'].includes(v)), dvals().slice(0, 4).join(','));
  check('板块格子：涨最狠维度第一个格子是 up（会画成红色底）',
    dvals()[0] === 'up', String(dvals()[0]));

  // 跌最狠维度必须是 down，不能也是 up —— 否则红绿反过来，用户会把跌看成涨
  const downTab = tabs().find((t) => String(t.children?.[0]) === '跌最狠');
  if (downTab) {
    await m.click(downTab);
    check('板块格子：跌最狠维度的格子是 down（会画成绿色底）',
      dvals()[0] === 'down', String(dvals()[0]));
  }

  // 回到涨最狠，点第一个格子下钻
  const upTab = tabs().find((t) => String(t.children?.[0]) === '涨最狠');
  if (upTab) await m.click(upTab);
  check('板块格子：点格子前没有挂上下钻面板', comp(m, 'BoardDrill') === null);
  await m.click(cells()[0]);
  const drilled = comp(m, 'BoardDrill');
  check('板块格子：点格子后把下钻面板挂上了', drilled !== null);
  check('板块格子：下钻的是被点的那个板块（不是第一个）',
    drilled?.props?.drill?.name === '涨行业0' && drilled?.props?.drill?.kind === 'thshy'
      && drilled?.props?.drill?.code === '881100',
    JSON.stringify(drilled?.props?.drill));

  // 再点一次同一个格子应收起
  await m.click(cells()[0]);
  check('板块格子：再点同一个格子会收起面板', comp(m, 'BoardDrill') === null);

  // ---- 下钻面板本身：单独挂载，验真的渲染出了什么 ----
  const d = await mountLive(entry3, 'BoardDrill', {
    drill: { code: '881100', kind: 'thshy', name: '涨行业0' },
    onPick: () => {},
    onClose: () => {},
  });

  const title = d.all((e) => e.props?.className === 'skd-bdrill-t')
    .map((e) => (Array.isArray(e.children) ? e.children.join('') : ''))[0] ?? '';
  check('板块下钻：标题写明是哪个板块的成分股', title.includes('涨行业0') && title.includes('成分股'),
    JSON.stringify(title).slice(0, 64));

  const trs = d.all((e) => e.type === 'tr').filter((r) => r.props?.key !== undefined);
  // 用户要求所有下钻明细统一 10 条一页
  check('板块下钻：一页渲染 10 只', trs.length === 10, String(trs.length));
  check('板块下钻：一页 10 行都带代码',
    d.all((e) => e.props?.className === 'skd-code').length === 10,
    String(d.all((e) => e.props?.className === 'skd-code').length));

  const pager = d.all((e) => e.props?.className === 'skd-pager')[0];
  const pbtns = pager ? d.all((e) => e.props?.className === 'skd-btn', pager) : [];
  check('板块下钻：有上一页/下一页两个按钮', pbtns.length === 2, String(pbtns.length));
  check('板块下钻：第 1 页时「上一页」不可点', pbtns[0]?.props?.disabled === true, String(pbtns[0]?.props?.disabled));
  check('板块下钻：第 1 页时「下一页」可点', pbtns[1]?.props?.disabled === false, String(pbtns[1]?.props?.disabled));

  // 页码标签必须带单位「页」：只写 `1 / 62` 会被误读成「62 只股票」——
  // 用户就是这么报的（「感觉总页数是股票数量」）。
  const pageLabel = () => d.all((e) => e.props?.className === 'skd-meta' && /\/ \d+/.test(String(e.children?.[0])))
    .map((e) => String(e.children?.[0])).find((s) => /^\d+ \/ \d+/.test(s)) ?? '';
  // 20 条数据、10 条一页 → 2 页
  check('板块下钻：页码显示 1 / 2 页（带单位，不会被读成只数）',
    pageLabel() === '1 / 2 页', JSON.stringify(pageLabel()));

  await d.click(pbtns[1]);
  check('板块下钻：点「下一页」后页码变成 2', pageLabel() === '2 / 2 页', JSON.stringify(pageLabel()));
  // 左右分栏：用户反馈「详情在下方出现，使用上还得滑动有点累」。
  // 断言点开股票后真的变成了两栏，而不是仍然堆在下面。
  check('板块下钻：没点开股票时是单栏（不凭空留一条空白列）',
    d.all((e) => e.props?.className === 'skd-split').length === 0);
  const nameBtn = d.all((e) => String(e.props?.className ?? '').includes('skd-name-btn'))[0];
  check('板块下钻：能点到股票名', Boolean(nameBtn));
  await d.click(nameBtn);
  check('板块下钻：点开股票后变成左右两栏',
    d.all((e) => e.props?.className === 'skd-split').length === 1,
    String(d.all((e) => e.props?.className === 'skd-split').length));
  check('板块下钻：左栏是名单、右栏是详情（两者同时存在）',
    d.all((e) => e.props?.className === 'skd-split-main').length === 1
    && d.all((e) => e.props?.className === 'skd-split-side').length === 1);
  // 右栏里必须真的挂着 StockPeek（明细 + K 线），而不是空栏。
  // 原来这条写的是 includes('skd-d') —— 那是假通过：skd-drill-body 里也含 'skd-d'。
  const side = d.all((e) => e.props?.className === 'skd-split-side')[0];
  check('板块下钻：右栏里挂的是 StockPeek（明细与 K 线），不是空栏',
    (side?.children ?? []).some((c) => typeof c?.type === 'function' && c.type.name === 'StockPeek'),
    (side?.children ?? []).map((c) => (typeof c?.type === 'function' ? c.type.name : String(c?.type))).join(','));

  check('板块下钻：翻到第 2 页后「上一页」变可点',
    d.all((e) => e.props?.className === 'skd-btn', d.all((e) => e.props?.className === 'skd-pager')[0])[0]
      ?.props?.disabled === false);

  // ---- 撞到同花顺免费上限时，必须明说「只开放前 5 页」----
  // 不说的话用户会一直点「下一页」，点到最后一片空白，以为插件坏了。
  const TRUNC = await mountLive(entry3, 'BoardDrill', {
    drill: { code: '999999', kind: 'thshy', name: '大板块' },
    onPick: () => {},
    onClose: () => {},
  });
  const metaText = TRUNC.all((e) => e.props?.className === 'skd-meta')
    .map((e) => String(e.children?.[0] ?? '')).join(' | ');
  check('板块下钻：上游还有更多页时明说「只开放前 5 页」',
    metaText.includes('前 5 页'), metaText.slice(0, 90));
}

// ---- 涨停格子：涨停/炸板/跌停/连板梯队 全部可点并下钻 -----------------------
// 用户的原话是「涨停、炸板、跌停、连板梯队搞成可以下钻的，也变成格子的形态」。
// 所以断言要落在「格子出来了 / 点得进去 / 点进去看到的是名单」上。
console.log('\n【涨停格子】\n');
{
  const entry4 = globalThis.__entry;
  const mountLive = globalThis.__mountLive;
  const comp = (m, name) => m.find((e) => typeof e.type === 'function' && e.type.name === name);

  // 降级：overview 整段缺失不能白屏
  {
    const m = await mountLive(entry4, 'LimitGrid', { overview: undefined, ladder: undefined, pools: undefined });
    check('涨停格子：overview 缺失时给 Msg 提示而不是抛错', Boolean(comp(m, 'Msg')));
    check('涨停格子：overview 缺失时不渲染格子',
      m.all((e) => String(e.props?.className ?? '').split(' ').includes('skd-bcell')).length === 0);
  }

  // pools 用本地扫描口径：跌停 27 家（同花顺口径是 22，两者必须分开用）
  const POOLS = { limitUp: 50, limitDown: 27, burst: 24, at: Date.now(), source: '本地全市场扫描（腾讯行情）' };
  const m = await mountLive(entry4, 'LimitGrid', {
    overview: OVERVIEW_REAL, ladder: LADDER_REAL, pools: POOLS, onPick: () => {},
  });
  const cells = () => m.all((e) => String(e.props?.className ?? '').split(' ').includes('skd-bcell'));
  const text = (el) => (el?.children ?? []).map((c) => (c?.children ?? []).join?.('') ?? '').join('|');
  const all = () => cells().map(text).join(' ‖ ');
  const panels = () => m.all((e) => e.props?.className === 'skd-bdrill');
  /** 递归取文本：面板是 table → tr → td 的嵌套结构，只取一层会得到一堆 [object Object] */
  const deepText = (node, out = []) => {
    if (node == null) return out;
    if (Array.isArray(node)) { node.forEach((x) => deepText(x, out)); return out; }
    if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
    if (typeof node === 'object') { deepText(node.children, out); deepText(node.props?.children, out); }
    return out;
  };
  const panelText = () => panels().map((x) => deepText(x).join(' ')).join(' ');

  // 数字必须真的出来 —— 这是当初「涨停/炸板/跌停 齐刷刷显示 —」那个 bug 的回归闸
  check('涨停格子：涨停家数 47 是真的数字', all().includes('47 家'), all().slice(0, 70));
  check('涨停格子：炸板家数 19 是真的数字', all().includes('19 家'), all().slice(0, 90));
  check('涨停格子：跌停取本地扫描的 27，不是同花顺的 22（数字必须等于列表条数）',
    all().includes('27 家') && !all().includes('22 家'), all().slice(0, 120));
  check('涨停格子：封板率与历史家数渲染出来了',
    all().includes('71.21') && all().includes('66'), all().slice(0, 140));
  check('涨停格子：连板高度也做成了格子',
    all().includes('3 最高板') && all().includes('2 最高板'), all().slice(-120));
  check('涨停格子：没有「— 家」漏出来', !/—\s*家/.test(all()), all().slice(0, 160));

  // 27 与行情软件的 22 不同，不标口径就会被当成算错
  check('涨停格子：跌停格子标了「本地扫描」口径', all().includes('本地扫描'), all().slice(0, 220));

  // 颜色必须由格子语义决定，不能从数量推。
  // 曾经写成 dirKey(count)，于是「跌停 27 家」因为 27 > 0 被判成「涨」涂成红色 ——
  // 用户一眼就看出来了（「但是他是红色的这个格子」）。
  // 断言每个格子的 data-d 取值，而不只是「格子存在」。
  const tileD = (label) => {
    const el = cells().find((c) => text(c).includes(label));
    return el ? String(el.props?.['data-d']) : '(找不到这个格子)';
  };
  check('涨停格子：涨停是 up（红）', tileD('涨停') === 'up', tileD('涨停'));
  check('涨停格子：跌停是 down（绿），不是红', tileD('跌停') === 'down', tileD('跌停'));
  check('涨停格子：炸板是 warn（警示色），不冒充涨跌',
    tileD('炸板') === 'warn', tileD('炸板'));
  check('涨停格子：首板是 flat（中性），推算值不该带方向',
    tileD('首板') === 'flat', tileD('首板'));

  // 首板是推算值，没有对应名单，所以不该做成可点按钮
  // 首板以前不可点（当时以为推算值没有名单）。实际可以：名单 = 涨停池 − 连板梯队，
  // 宿主 /pool?type=firstboard 算好了，实测 46 − 11 = 35 严丝合缝。
  const firstTile = cells().find((c) => text(c).includes('36 家'));
  check('涨停格子：首板也能点开（名单 = 涨停池 − 连板梯队）',
    firstTile?.type === 'button', String(firstTile?.type));

  // 术语后面的问号说明：用户问过「炸板是什么意思」，说明这些行话不是默认知识
  const hintEls = () => collectEls(m.tree).filter((n) => String(n.props?.className ?? '').includes('skd-hint'));
  check('涨停格子：每个格子都挂了问号', hintEls().length >= 5, String(hintEls().length));
  check('涨停格子：问号上的说明都不是空话（每条 > 10 字）',
    hintEls().every((n) => String(n.props?.title ?? '').length > 10),
    hintEls().map((n) => (n.props?.title ?? '').length).join(','));
  check('涨停格子：炸板的说明里解释了它是什么',
    hintEls().some((n) => /炸板/.test(String(n.props?.title ?? '')) && /没封住|未封住|打开/.test(String(n.props?.title ?? ''))),
    hintEls().map((n) => String(n.props?.title ?? '').slice(0, 18)).join(' | '));

  // 点连板高度 → 明细从 ladder 内存里取，不额外请求
  const h3 = cells().find((c) => text(c).includes('3 最高板'));
  check('涨停格子：连板高度格子是可点按钮', h3?.type === 'button', String(h3?.type));
  await m.click(h3);
  check('涨停格子：点连板高度后出现明细面板', panels().length === 1, String(panels().length));
  const ladderText = panelText();
  check('涨停格子：连板明细里是该高度的股票（东方嘉盛）',
    ladderText.includes('东方嘉盛'), ladderText.slice(0, 120));
  check('涨停格子：连板明细里没有别的板高的股票（甘化科工是 2 板）',
    !ladderText.includes('甘化科工'), ladderText.slice(0, 120));

  // 再点一次收起
  await m.click(h3);
  check('涨停格子：再点同一个格子会收起面板', panels().length === 0);

  // 点涨停 → 走 /pool 取名单
  const upTile = cells().find((c) => text(c).includes('47 家'));
  await m.click(upTile);
  check('涨停格子：点涨停后出现明细面板', panels().length === 1, String(panels().length));
  const poolText = panelText();
  check('涨停格子：涨停明细里拿到了股票（东方嘉盛 / 甘化科工）',
    poolText.includes('东方嘉盛') && poolText.includes('甘化科工'), poolText.slice(0, 140));
  // 池子明细也统一 10 条一页（mock 给了 12 条 → 2 页）
  const poolRows = panels()[0]
    ? collectEls(panels()[0]).filter((n) => n.type === 'tr' && n.props?.key !== undefined)
    : [];
  check('涨停格子：池子明细一页 10 条（12 条数据不该一次全铺出来）',
    poolRows.length === 10, String(poolRows.length));
  const poolPager = panels()[0]
    ? collectEls(panels()[0]).filter((n) => n.props?.className === 'skd-pager')
    : [];
  const poolPagerText = poolPager[0]
    ? collectEls(poolPager[0]).map((n) => (Array.isArray(n.children) ? n.children.join('') : '')).join(' ')
    : '';
  check('涨停格子：池子明细有分页，且显示 1 / 2 页',
    poolPagerText.includes('1 / 2'), poolPagerText.slice(0, 60));

  check('涨停格子：明细里标了数据来源（同花顺涨停池）',
    poolText.includes('同花顺涨停池'), poolText.slice(0, 140));
  // 用户明确说「连板这个列不需要展示」，所以列拿掉了；
  // 但连板高度是有用信息，挪到名称的 title 上，断言它还在。
  check('涨停格子：明细表回到三列（名称/现价/涨跌），不再有连板列',
    collectEls(panels()[0]).filter((n) => n.type === 'th').length === 3,
    String(collectEls(panels()[0]).filter((n) => n.type === 'th').length));
  check('涨停格子：连板高度保留在名称的 title 上（列没了但信息没丢）',
    collectEls(panels()[0]).some((n) => String(n.props?.title ?? '').includes('3 板')),
    collectEls(panels()[0]).map((n) => n.props?.title).filter(Boolean).slice(0, 3).join(' | '));
}

// ---- 点击坐标换算成下标 --------------------------------------------------------
{
  const n = 242;
  const pick = chartPick(n);
  const bw = CH.PW / n;
  const mid = (i) => CH.ML + i * bw + bw / 2;
  check('换算：第 0 格中心 → 下标 0', pick(mid(0)) === 0, String(pick(mid(0))));
  check('换算：第 100 格中心 → 下标 100', pick(mid(100)) === 100, String(pick(mid(100))));
  check('换算：最后一格中心 → 下标 241', pick(mid(241)) === 241, String(pick(mid(241))));
  check('换算：落在左边界外 → null（不能让光标卡在第 0 格）', pick(CH.ML - 1) === null, String(pick(CH.ML - 1)));
  check('换算：落在右边界外 → null', pick(CH.ML + CH.PW + 1) === null, String(pick(CH.ML + CH.PW + 1)));
  check('换算：负数坐标 → null', pick(-500) === null, String(pick(-500)));
  check('换算：0 个点时任何坐标都给 null（不能返回 0 或 NaN）',
    chartPick(0)(100) === null, String(chartPick(0)(100)));
}

// 缩放与平移。这两个是纯函数，所以「滚一格到底变几根」「拖出去会不会拖丢」
// 都能在这里锁死，不用等用户拿鼠标试。
{
  const N = 250;
  const w = (size, end) => ({ size, end });
  // 实际显示根数：起点是 max(0, end - size)，所以是 min(size, end)，不是 end - size
  const span = (v) => Math.min(v.size, v.end);

  // 方向：向上滚 = 放大 = 根数变少。第一版写成向上滚根数变多（缩小），
  // 而测试跟着这个错误假设一起写并 PASS —— 测试成了代码的镜像，什么都没锁住。
  const up = zoomWindow(w(120, N), -1, 0.5, N);
  check('缩放：向上滚一格是放大，根数变少到 96（120 ÷ 1.25）', up.size === 96, String(up.size));
  const dn = zoomWindow(w(120, N), 1, 0.5, N);
  check('缩放：向下滚一格是缩小，根数变多到 150（120 × 1.25）', dn.size === 150, String(dn.size));
  check('缩放：向下滚回去能回到原样（放大再缩小不漂移）',
    zoomWindow(up, 1, 0.5, N).size === 120, String(zoomWindow(up, 1, 0.5, N).size));

  // 到下限要向上滚（放大）才会撞上：20 ÷ 1.25 = 16，夹回 20
  check('缩放：放大到顶不会少于最少根数', zoomWindow(w(MIN_BARS, N), -1, 0.5, N).size === MIN_BARS,
    String(zoomWindow(w(MIN_BARS, N), -1, 0.5, N).size));
  const maxed = zoomWindow(w(240, N), 1, 0.5, N);
  check('缩放：缩小到顶不超过总根数', maxed.size === N && maxed.end === N, JSON.stringify(maxed));
  check('缩放：视窗永远落在 [0, nAll] 内，不会切出负数起点',
    [zoomWindow(w(120, N), -1, 0, N), zoomWindow(w(120, N), 1, 1, N)]
      .every((v) => v.end - v.size >= 0 && v.end <= N), '');

  // 「默认已经全天后还能不能放大」——这就是用户遇到的场景：分时默认 242 点，
  // 若方向写反，向上滚被上限夹住，表现就是「滚了没反应」
  const full0 = zoomWindow(w(N, N), -1, 0.5, N);
  check('缩放：视窗已经全天时，向上滚仍能放大（这是分时的默认状态）',
    full0.size < N, `${N} → ${full0.size}`);

  // 锚点：光标停在最右边时放大，右端应该贴住最新一根不动
  const rightUp = zoomWindow(w(120, N), -1, 1, N);
  check('缩放：锚在最右时放大，右端仍贴住最新一根',
    rightUp.end === N && rightUp.size < 120, JSON.stringify(rightUp));
  const leftUp = zoomWindow(w(120, N), -1, 0, N);
  check('缩放：锚在最左时放大，看的是更早的行情（右端往前走）',
    leftUp.end < N && leftUp.size < 120, JSON.stringify(leftUp));

  // 平移
  const per = CH.PW / 120;
  const right = panWindow(w(120, N), per * 10, N);
  check('平移：向右拖 10 根，窗口往回走 10 根', right.end === N - 10 && span(right) === 120,
    JSON.stringify(right));
  check('平移：拖动不改变窗口大小（只有缩放才改）', span(panWindow(w(120, N), 999, N)) === 120,
    JSON.stringify(panWindow(w(120, N), 999, N)));
  check('平移：拖到最右端不会越过最新一根', panWindow(w(120, N), -99999, N).end === N,
    JSON.stringify(panWindow(w(120, N), -99999, N)));
  check('平移：拖到最左端不会把起点拖成负数', panWindow(w(120, N), 99999, N).end === 120,
    JSON.stringify(panWindow(w(120, N), 99999, N)));
  check('平移：向左拖是看更新的行情（方向不能反）',
    panWindow(w(120, 150), -per * 5, N).end === 155, String(panWindow(w(120, 150), -per * 5, N).end));
}

// ---- 整页与药丸的渲染：先喂一份数据，再渲染 --------------------------------------
// useDesk 读的是 desk.get()，所以只要先让 desk 真拉一次，桩件里就能渲染出「有数据」的样子。
// 这是方案 §8 第 4 条（药丸显示上证点位 + 涨跌幅 + 自选涨跌家数）唯一能自己验的路径 ——
// 否则那条验收只能靠肉眼在浏览器右下角看。
//
// 固定装置按真实 /dashboard 响应的形状写（不是按记忆），字段路径与 lib/routes.js 一致。
const DASH_FIXTURE = {
  at: 1792392256809,
  session: { id: 'afternoon', label: '午后交易', trading: true, origin: 'server', serverLabel: '交易中', local: 'afternoon' },
  pollMs: 3000,
  indexCatalog: [{ code: 'sh000001', name: '上证指数' }],
  parts: {
    watchlist: {
      items: [
        { code: 'sh600519', name: '贵州茅台', kind: 'stock', kindFlag: 'GP-A', time: '20261019142003',
          fields: { price: 1324.52, changePct: 1.23, amount: 450006, totalCap: 16604.33 }, ladder: null, limit: null },
        { code: 'sz300750', name: '宁德时代', kind: 'stock', kindFlag: 'GP-A', time: '20261019142003',
          fields: { price: 233.1, changePct: -0.85 }, ladder: null, limit: null },
      ],
      missing: [], at: 1792392256806,
    },
    indices: {
      items: [{ code: 'sh000001', name: '上证指数', kind: 'index', kindFlag: 'ZS', time: '20261019142003',
        fields: { price: 3734.33, changePct: 0.49 }, ladder: null, limit: null }],
      missing: [], at: 1792392256806,
    },
    breadth: { up: 2327, down: 2745, flat: 501, limitUp: 48, limitDown: 23, burst: 24, counted: 5573, total: 5575, missing: 2 },
    overview: { source: '同花顺', limitUp: { today: { num: 48 } }, limitDown: { today: { num: 23 } }, tradeStatus: { name: '交易中' } },
    ladder: [{ height: 3, number: 2, stocks: [] }],
    sectorHeat: [],
    sectorsUp: { board: 'industry', direction: 'up', total: 496, items: [] },
    sectorsDown: { board: 'industry', direction: 'down', total: 496, items: [] },
  },
  sources: [{ name: '腾讯行情', healthy: true, failures: 0, retryInMs: 0 }],
  cache: { keys: 8 },
  errors: {},
  config: {
    pill: { indexCode: 'sh000001', enabled: true },
    // groups 必须有：自选表「显示哪几只」是以配置为准的（parts.watchlist 只是数字来源）。
    // 原来这份夹具没写 groups，watchGroup 一直是 null，自选表压根没被测到。
    groups: [
      { id: 'index', name: '大盘指数', items: ['sh000001'] },
      { id: 'watch', name: '自选', items: ['sh600519', 'sz300750'] },
    ],
  },
};

console.log('\n【整页与药丸渲染】\n');
globalThis.fetch = async (url) => ({
  ok: true,
  json: async () => (String(url).includes('/dashboard')
    ? { ok: true, data: DASH_FIXTURE }
    : { ok: true, data: {} }),
});
const stopPoll = desk?.start?.();
await new Promise((r) => setTimeout(r, 60));
stopPoll?.();
const snap = desk?.get?.();
check('desk 真的拉到了数据（桩件的 fetch 喂得进去）', snap?.phase === 'ready', String(snap?.phase));
check('快照用的是那份固定装置', snap?.data?.parts?.indices?.items?.[0]?.name === '上证指数');

const renderErrors = [];
const pageText = strings(DeskPage?.() ?? null, [], (name, e) => renderErrors.push(`${name}: ${e.message}`));
check('整页渲染时没有任何组件抛错', renderErrors.length === 0, renderErrors.join(' / '));
check('整页渲染出非空内容', pageText.length > 0, `${pageText.length} 段文字`);
check('整页里有指数名', pageText.includes('上证指数'), pageText.slice(0, 8).join(' / '));
check('整页里有自选股名', pageText.includes('贵州茅台'), '');
check('整页里有指数点位', pageText.includes('3734.33'), '');
check('整页里有连板梯队那一段', pageText.some((t) => t.includes('3')), '');

// 布局：大盘指数与涨跌家数并排在同一行（用户要求「把涨跌家数往上提」）。
// 断言两者的 Card 是同一个 .skd-row2 的两个直接子元素，而不是散在页面里。
const pageEls = collectEls(DeskPage?.() ?? null, []);
const row2 = pageEls.find((e) => e.props?.className === 'skd-row2');
check('大盘指数与涨跌家数在同一行（.skd-row2）', Boolean(row2));
if (row2) {
  const titles = (row2.children ?? []).map((c) => String(c?.props?.title ?? ''));
  check('这一行里正好是「大盘指数」和「涨跌家数」两张卡',
    titles.length === 2 && titles[0] === '大盘指数' && titles[1] === '涨跌家数',
    JSON.stringify(titles));
  check('这一行默认是左右两栏（data-peek=0）',
    row2.props?.['data-peek'] === '0', String(row2.props?.['data-peek']));
}

// 分组切换：配置里的每一组都要在界面上有入口（原先只渲染 watch 一组）
{
  const gtabTexts = pageEls.filter((e) => e.props?.className === 'skd-gtab')
    .map((e) => String(e.props?.['data-group'] ?? '') + ':' + (e.children ?? []).map((c) => String(c)).join(''));
  check('每个分组都有一个切换按钮', gtabTexts.some((t) => t.startsWith('watch:')) && gtabTexts.some((t) => t.startsWith('index:')),
    JSON.stringify(gtabTexts));
  check('分组按钮上带只数', gtabTexts.every((t) => /\s\d+$/.test(t)), JSON.stringify(gtabTexts));
  check('界面上有「新建分组」入口',
    pageEls.some((e) => e.props?.['data-newgroup'] === '1'), '');
  check('自选分组不显示「删除分组」（药丸与持仓合计都按它找）',
    !pageEls.some((e) => e.props?.['data-delgroup'] === 'watch'), '');
}

// 「移除没反应」的回归测试。
// 关键是造出错位：配置里已经删掉了，但轮询快照里还留着 —— 这正是用户点完移除后那一瞬间的真实状态。
// 表必须以配置为准。原先它直接渲染 parts.watchlist，于是点完看起来毫无反应，
// 得等下一轮轮询（盘后 60 秒）才变，用户就以为按钮坏了。
DASH_FIXTURE.config.groups = [
  { id: 'index', name: '大盘指数', items: ['sh000001'] },
  { id: 'watch', name: '自选', items: ['sz300750'] },
];
const afterRemove = strings(DeskPage?.() ?? null, [], (n, e) => renderErrors.push(`移除后/${n}: ${e.message}`));
check('配置里删掉一只后，表格立刻不再显示它（快照里其实还留着）',
  !afterRemove.includes('贵州茅台'),
  afterRemove.filter((t) => t.includes('茅台')).join('/') || '茅台已从表里消失');
check('同一轮里保留下来的那只仍在', afterRemove.includes('宁德时代'), '');
check('快照里那两只确实还在（否则上一条就是空过的，测不出东西）',
  DASH_FIXTURE.parts.watchlist.items.length === 2,
  String(DASH_FIXTURE.parts.watchlist.items.length));
// 还原，免得影响后面的用例
DASH_FIXTURE.config.groups = [
  { id: 'index', name: '大盘指数', items: ['sh000001'] },
  { id: 'watch', name: '自选', items: ['sh600519', 'sz300750'] },
];

const pillText = strings(Pill?.() ?? null);
check('药丸渲染出非空内容', pillText.length > 0, pillText.join(' / ').slice(0, 60));
check('药丸显示指数名', pillText.includes('上证指数'), pillText.join(' / '));
check('药丸显示点位', pillText.some((t) => t.includes('3734.33')), '');
check('药丸显示涨跌幅', pillText.some((t) => t.includes('0.49')), '');
// 自选两只：茅台 +1.23%、宁德 -0.85% —— 一涨一跌，家数应当是 ↑1 ↓1
check('药丸显示自选涨跌家数 ↑1 ↓1',
  pillText.some((t) => /↑\s*1/.test(t) && /↓\s*1/.test(t)), pillText.join(' / '));
check('药丸默认是显示的（没有被隐藏标记吃掉）', pillText.length > 0);

const btnText = strings(DeskButton?.({ active: false }) ?? null);
check('侧边栏按钮能渲染且带标题', btnText.includes('行情台'), btnText.join(' / '));

// 配置页（settings.plugins.tab）走的是另一条取数路径：它自己拉 /state，
// 不依赖整页那边已经把 dashboard 取好 —— 用户完全可能从没打开过行情台就先进设置。
// 所以整页绿了不代表它绿，必须单独渲染一次。
// 导出到 __test 却不验渲染等于没验，上面 DeskPage 那一课就是这么来的。
const setText = strings(SettingsTab?.() ?? null, [], (name, e) => renderErrors.push(`SettingsTab/${name}: ${e.message}`));
check('配置页能渲染出非空内容，不是白屏', setText.length > 0, `${setText.length} 段文字`);
check('配置页把当前分组名显示出来了（改配置时得看得见现状）',
  setText.some((s) => typeof s === 'string' && (s.includes('自选') || s.includes('大盘指数'))),
  setText.slice(0, 14).join(' / '));

// 两个真实响应片段（2026-10-19 14:20 实测）
const QUOTE_INDEX = {
  code: 'sh000001', name: '上证指数', kind: 'index', kindFlag: 'ZS', currency: 'CNY', time: '20261019142006',
  fields: { price: 3737.23, prevClose: 3716.28, open: 3694.12, high: 3743.8, low: 3692.29,
    change: 20.95, changePct: 0.56, amplitude: 1.39, amount: 59827381, totalCap: 652512.58, floatCap: 584597.78 },
  ladder: null, limit: null,
};
const QUOTE_STOCK = {
  code: 'sh600519', name: '贵州茅台', kind: 'stock', kindFlag: 'GP-A', currency: 'CNY', time: '20261019142003',
  fields: { price: 1328.26, prevClose: 1329, open: 1322.5, high: 1348.6, low: 1321, change: -0.74,
    changePct: -0.06, amplitude: 2.08, amount: 450006, totalCap: 16604.33, floatCap: 16604.33,
    volume: 33625, avgPrice: 1338.31, volRatio: 1.13, turnover: 0.27, limitUp: 1461.9, limitDown: 1196.1,
    orderDiff: -19, pe: 20.39, peDyn: 18.65, peStatic: 20.17, pb: 6.61, outer: 19680, inner: 13934 },
  ladder: { bids: [{ price: 1328.25, volume: 1 }, { price: 1328.24, volume: 2 }],
    asks: [{ price: 1328.27, volume: 11 }, { price: 1328.29, volume: 2 }] },
  limit: { atLimitUp: false, atLimitDown: false, burst: false },
};

// 方案 §8 的硬性验收项：指数的 fields 里根本没有这些字段，明细里就不该出现这些词
const idxText = texts(QuoteDetail({ q: QUOTE_INDEX })).join('|');
for (const forbidden of ['换手', '市盈率', '市净率', '涨停', '跌停', '委差', '盘口', '买五档']) {
  check(`指数明细不得出现「${forbidden}」`, !idxText.includes(forbidden), idxText.slice(0, 160));
}
check('指数明细确实渲染了内容', idxText.includes('上证指数') && idxText.includes('3737.23'));
check('指数明细带了时间戳', idxText.includes('2026-10-19 14:20:06'));

const stkText = texts(QuoteDetail({ q: QUOTE_STOCK })).join('|');
for (const required of ['换手', '市盈率(动)', '市净率', '涨停', '跌停', '委差', '买五档', '卖五档', '成交量', '量比']) {
  check(`个股明细出现「${required}」`, stkText.includes(required), stkText.slice(0, 160));
}
// 字段名必须真的翻译过。用户贴过来的明细里出现了裸键名 `change` / `changePct` ——
// 因为 DETAIL_GROUPS 用了这两个字段，而 zh 词条里没有它们，T() 就把键原样返回了。
check('个股明细里「涨跌额 / 涨跌幅」是译好的，不是裸键名',
  stkText.includes('涨跌额') && stkText.includes('涨跌幅')
  && !/\bchange\b/.test(stkText) && !stkText.includes('changePct'),
  stkText.slice(0, 200));

// 明细字段也挂问号（用户要求「这些明细的字段也应该有描述」）
{
  const hintOf = (q) => collectEls(QuoteDetail({ q }), [])
    .filter((n) => String(n.props?.className ?? '').includes('skd-hint'))
    .map((n) => String(n.props?.title ?? ''));
  const sh = hintOf(QUOTE_STOCK);
  check('个股明细的字段挂了问号（至少 20 条）', sh.length >= 20, String(sh.length));
  check('每条说明都不是空话（> 8 字）', sh.every((x) => x.length > 8), sh.map((x) => x.length).join(','));
  check('换手率的说明解释了它是什么（含「成交量」或「流通股本」）',
    sh.some((x) => /换手率/.test(x) && /流通股本|成交量/.test(x)),
    sh.filter((x) => /换手/.test(x)).join(' | ').slice(0, 80));
  check('量比的说明解释了它是什么（含「5 日」或「每分钟」）',
    sh.some((x) => /量比/.test(x) && /5 日|每分钟/.test(x)),
    sh.filter((x) => /量比/.test(x)).join(' | ').slice(0, 80));
}

check('明细 q 为空时不渲染', QuoteDetail({ q: null }) === null);

// 持仓与监控已并入自选表（用户：这应该是自选股票的一行吧）。
{
  const ROWS = [{ code: 'sh600519', name: '贵州茅台', kind: 'stock',
    fields: { price: 1328.26, prevClose: 1329, changePct: -0.06, turnover: 0.27, amount: 450006 } }];
  const CFG = { positions: { sh600519: { cost: 1200, shares: 100 } },
    alerts: { sh600519: { low: 1200, high: 1400 } } };
  const base = { list: ROWS, watch: true, onRemove: () => {}, onPick: () => {}, config: CFG };

  const ro = QuoteTable({ ...base, editingCode: null, draft: null });
  const rot = texts(ro).join('|');
  check('自选表里带出了成本与份额', rot.includes('1200') && rot.includes('100'), rot.slice(0, 240));
  check('自选表算出今日盈亏 −74.00', rot.includes('-74.00'), rot.slice(0, 240));
  check('自选表算出持仓盈亏 +12,826.00', rot.includes('+12,826.00'), rot.slice(0, 260));
  check('只读态没有输入框（要先点「编辑」）',
    collectEls(ro, []).filter((n) => n.type === 'input').length === 0);

  const DRAFT = { positions: { sh600519: { cost: 1200, shares: 100 } },
    alerts: { sh600519: { low: 1200, high: 1400 } } };
  const ed = QuoteTable({ ...base, editingCode: 'sh600519', draft: DRAFT, onChange: () => {} });
  const allIns = collectEls(ed, []).filter((n) => n.type === 'input');
  const ins = allIns.filter((n) => n.props?.type === 'number');
  // 提醒从表格列挪进了行尾操作栏：编辑态这一行只剩成本 / 份额两个输入框，
  // 提醒的五个项在「提醒」按钮展开的面板里（下面用 mountLive 验）
  check('编辑态只剩两个数字输入框（成本 / 份额），提醒不在这一行里', ins.length === 2, String(ins.length));
  check('输入框带出草稿的值（成本,份额）',
    ins.map((x) => x.props?.value).join(',') === '1200,100',
    ins.map((x) => x.props?.value).join(','));

  // 提醒已从表格列挪到行尾操作栏：表头不该再有提醒这一列，
  // 它的行为（按钮 / 面板 / 保存）在下面用 mountLive 验。
  check("表头不再有提醒列", !/h\("th", null, T\("alertCol"\)\)/.test(SRC), "");

  // ---- 旧行情不能冒充今天的盈亏 ----
  // 用户实测：2026-10-20 早 9:09 未开盘时，腾讯仍返回 10-19 的快照，
  // 于是 (8.27−8.14)×200=+26 被当成「今天的盈亏」继续显示，看起来就是没清零。
  {
    check('quoteDate 解析腾讯的 time 字段', quoteDate({ time: '20261019161439' }) === '2026-10-19',
      String(quoteDate({ time: '20261019161439' })));
    check('quoteDate 对缺失/脏值返回 null 而不是瞎猜',
      quoteDate({}) === null && quoteDate({ time: 'abc' }) === null && quoteDate(null) === null);
    check('todayKey 是 YYYY-MM-DD 且按北京时区', /^\d{4}-\d{2}-\d{2}$/.test(todayKey()), todayKey());

    // time 在行情外层，不在 fields 里 —— 这是实测的腾讯返回形状（dashboard 快照
    // 里 fields 只有 25 个指标，日期在件外层）。先前装置把 time 塞进 fields，
    // 于是「昨收」和按日期生效的「今买」两条断言全靠装置的形状才绿。
    const yRows = [{ code: 'sz159558', name: '半导体设备ETF', kind: 'fund',
      time: '20261019161439',
      fields: { price: 0.89, prevClose: 0.936, changePct: -4.92, turnover: 7.75, amount: 133700 } }];
    const yCfg = { positions: { sz159558: { cost: 0.905, shares: 1000 } }, alerts: {} };
    const ytxt = texts(QuoteTable({ list: yRows, watch: true, onPick: () => {}, config: yCfg,
      editingCode: null, draft: null })).join('|');
    check('昨天的行情：今日盈亏显示「—」，不冒充今天的', !ytxt.includes('-46.00'), ytxt.slice(0, 240));
    check('昨天的行情：名称旁标出「昨收」', ytxt.includes('昨收'), ytxt.slice(0, 200));
    check('昨天的行情：持仓盈亏照常算（-15.00 是真实盈亏）', ytxt.includes('-15.00'), ytxt.slice(0, 240));

    // 今天的行情（time 是今天）→ 今日盈亏正常算
    const tKey = todayKey().replace(/-/g, '');
    const tRows = [{ code: 'sz159558', name: '半导体设备ETF', kind: 'fund',
      time: tKey + '101500',
      fields: { price: 0.89, prevClose: 0.936, changePct: -4.92, turnover: 7.75, amount: 133700 } }];
    const ttxt = texts(QuoteTable({ list: tRows, watch: true, onPick: () => {}, config: yCfg,
      editingCode: null, draft: null })).join('|');
    check('今天的行情：今日盈亏按昨收算出来（-46.00）', ttxt.includes('-46.00'), ttxt.slice(0, 240));
    check('今天的行情：不再标「昨收」', !ttxt.includes('昨收'), ttxt.slice(0, 200));

    // 今买带日期 → 只有等于行情所属日期才改基准，昨天勾的今天自动失效
    const yesCfg = { positions: { sz159558: { cost: 0.905, shares: 1000, todayBuy: tKey.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3') } }, alerts: {} };
    const ytxt2 = texts(QuoteTable({ list: yRows, watch: true, onPick: () => {}, config: yesCfg,
      editingCode: null, draft: null })).join('|');
    check('今买是昨天勾的 → 对昨天的行情不生效（今日盈亏仍是「—」）', !ytxt2.includes('-15.00') || ytxt2.includes('—'), ytxt2.slice(0, 240));
    const ttxt2 = texts(QuoteTable({ list: tRows, watch: true, onPick: () => {}, config: yesCfg,
      editingCode: null, draft: null })).join('|');
    check('今买是今天勾的 → 对今天的行情生效（今日盈亏 = 持仓盈亏 = -15.00）',
      ttxt2.includes('-15.00'), ttxt2.slice(0, 240));
  }

  // ---- 刷新倒计时 ----
  {
    check('倒计时：刚取完数据 = 完整间隔', nextRefreshSec(1000, 10, 1000) === 10, String(nextRefreshSec(1000, 10, 1000)));
    check('倒计时：过了 4 秒 = 还剩 6 秒', nextRefreshSec(1000, 10, 5000) === 6, String(nextRefreshSec(1000, 10, 5000)));
    check('倒计时：超时后是 0，不是负数（界面上出现 -3s 会让人以为坏了）',
      nextRefreshSec(1000, 10, 999999) === 0, String(nextRefreshSec(1000, 10, 999999)));
    check('倒计时：还没取过数据返回 null', nextRefreshSec(0, 10, 1000) === null);
    check('倒计时：间隔非法时退回 10 秒', nextRefreshSec(1000, 0, 1000) === 10 && nextRefreshSec(1000, undefined, 1000) === 10);
    const mt = texts(RefreshMeter({ remainSec: 7, updatedAt: '09:09:31' })).join('|');
    check('倒计时显示秒数与上次取数时间', mt.includes('7s') && mt.includes('09:09:31'), mt);
    check('倒计时没有数据时显示「—」而不是 NaN',
      texts(RefreshMeter({ remainSec: null, updatedAt: '' })).join('|').includes('—'));
  }

  // 「点不了今买」的回归闸：勾选框传的是布尔值，不能走数字那条路。
  // 之前它埋在 DeskPage 的闭包里测不到，用户点了一遍才发现勾永远打不上。
  {
    const d0 = { positions: { sh600519: { cost: 1320, shares: 100 } }, alerts: {} };
    const on = applyDraftEdit(d0, 'pos', 'sh600519', 'todayBuy', true);
    check('勾上今买：草稿里真的写进了 todayBuy=true',
      on.positions.sh600519.todayBuy === true, JSON.stringify(on.positions));
    check('勾上今买：原有的成本与份额没被弄丢',
      on.positions.sh600519.cost === 1320 && on.positions.sh600519.shares === 100,
      JSON.stringify(on.positions));
    const off = applyDraftEdit(on, 'pos', 'sh600519', 'todayBuy', false);
    check('取消勾选：todayBuy 被删掉而不是存成 false',
      off.positions.sh600519.todayBuy === undefined, JSON.stringify(off.positions));
    // 数字那条路仍然要正常
    const num = applyDraftEdit(d0, 'pos', 'sh600519', 'cost', '1500');
    check('数字输入仍然正常写入', num.positions.sh600519.cost === 1500, JSON.stringify(num.positions));
    const cleared = applyDraftEdit(num, 'pos', 'sh600519', 'cost', '');
    check('清空数字会删掉该字段而不是存 0', cleared.positions.sh600519.cost === undefined, JSON.stringify(cleared.positions));
    const bad = applyDraftEdit(d0, 'pos', 'sh600519', 'shares', 'abc');
    check('非法数字被忽略（保留原值）', bad.positions.sh600519.shares === 100, JSON.stringify(bad.positions));
  }

  // 今天买的仓位：今日盈亏必须用成本价当基准，而不是昨收 ——
  // 否则今天刚买的票会显示一笔按昨收算、其实没发生的亏损
  // （实测：昨收 0.936 / 成本 0.905 / 现价 0.89 / 1000 份 → 按昨收 −46，实际 −15）
  const TODAY = { positions: { sh600519: { cost: 1320, shares: 100, todayBuy: true } }, alerts: {} };
  const tdays = texts(QuoteTable({ list: ROWS, watch: true, onPick: () => {}, config: TODAY, editingCode: null, draft: null })).join('|');
  // (1328.26 − 1320) × 100 = +826.00
  check('今买的仓位：今日盈亏按成本价算（+826.00），不是按昨收（−74.00）',
    tdays.includes('+826.00') && !tdays.includes('-74.00'), tdays.slice(0, 260));
  const tdaysTag = tdays.includes('今买');
  check('今买的仓位在成本价旁标「今买」', tdaysTag, tdays.slice(0, 200));

  const calls = [];
  const ed2 = QuoteTable({ ...base, editingCode: 'sh600519', draft: DRAFT, onChange: (...a) => calls.push(a) });
  // 按类型找成本价那个输入框，不要用 inputs[0]：持有勾选框插在成本之前，
  // 按下标取会拿到勾选框，断言就会变成「改成本价传了 held」这种假失败。
  const costInput = collectEls(ed2, []).find((n) => n.type === 'input' && n.props?.type === 'number');
  costInput.props.onChange({ target: { value: '1500' } });
  check('改成本价只是把新值交给上层改草稿，不直接保存',
    calls[0]?.[0] === 'pos' && calls[0]?.[1] === 'sh600519' && calls[0]?.[2] === 'cost' && calls[0]?.[3] === '1500',
    JSON.stringify(calls[0]));

  const none = texts(QuoteTable({ ...base, config: {}, editingCode: null, draft: null })).join('|');
  check('没填持仓时那几列显示「—」', none.includes('—'), none.slice(0, 200));

  const noWatch = texts(QuoteTable({ list: ROWS, watch: false, onPick: () => {}, config: CFG, editingCode: null, draft: null })).join('|');
  check('非自选表（watch=false）不渲染持仓列', !/成本价/.test(noWatch), noWatch.slice(0, 160));

  // 编辑入口已经完全移到行尾（用户：编辑按钮放到每一行后）。
  // 卡片头上再留一个「编辑」会让两处各有一个入口，且卡片头那个是整表生效的。
  const bar = texts(MonitorBar({
    pollSec: 10, onPoll: () => {}, notify: 'granted', onEnableNotify: () => {},
  })).join('|');
  check('卡片头上不再有「编辑 / 保存 / 取消」',
    !bar.includes('编辑') && !bar.includes('保存') && !bar.includes('取消'), bar);
  check('卡片头仍然保留刷新间隔', bar.includes('刷新间隔') || /秒/.test(bar), bar);

  // 卡头里「倒计时 / 刷新间隔 / 通知」必须在一行。原来的 MonitorBar 自己套了一层
  // .skd-tools，嵌套的 flex 容器会作为整体换行，把倒计时单独留在上一行。
  {
    const barTree = MonitorBar({ pollSec: 10, onPoll: () => {}, notify: 'granted', onEnableNotify: () => {} });
    const nested = collectEls(barTree, [])
      .filter((n) => String(n.props?.className ?? '').includes('skd-tools'));
    check('MonitorBar 不再自己套一层 .skd-tools（嵌套 flex 会把整组推到下一行）',
      nested.length === 0, String(nested.length));
    check('MonitorBar 把刷新间隔与通知平铺出来，交给外层同一个 flex 行',
      texts(barTree).join('|').includes('刷新间隔') && texts(barTree).join('|').includes('电脑通知已开启'),
      texts(barTree).join('|'));

    // 卡头要一行：光把组锁成 nowrap 不够，还得让搜索框让位。
    // 卡头里的 .skd-tools 若是 wrap、或 .skd-sr 的 min-width 太大，这一行照样会拆成两行。
    const cssRule = (sel) => new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{([^}]*)\\}')
      .exec(css)?.[1] ?? '';
    const headTools = cssRule('.skd-card-h>.skd-tools');
    const srRule = cssRule('.skd-sr');
    check('自选卡头右半区永不换行', /flex-wrap:\s*nowrap/.test(headTools), headTools);
    // 搜索框要「短」：不许涨（flex-grow:0）且有明确的基准宽度，同时仍可收缩以防溢出
    check('搜索框宽度有上限，不再撑满整行',
      /flex:\s*0 1 (\d+)px/.test(srRule)
        && Number(/flex:\s*0 1 (\d+)px/.exec(srRule)[1]) <= 300,
      srRule);
    check('搜索框仍可收缩，窄屏下不会顶出卡片',
      Number((/min-width:\s*([0-9]+)px/.exec(srRule) ?? [])[1] ?? 999) <= 120, srRule);
    // 通用 .skd-tools 仍保留 wrap，设置页那排按钮的行为不能被改头换面
    check('通用 .skd-tools 仍是 wrap（设置页那排按钮不受影响）',
      /flex-wrap:\s*wrap/.test(cssRule('.skd-tools')), cssRule('.skd-tools'));
  }

  // 表头叫「名称」不叫「自选」：卡片标题已经是自选，表头再写一遍是重复。
  check('自选表第一列表头是「名称」，不是「自选」',
    texts(QuoteTable({ ...base, editingCode: null, draft: null }))[0] === '名称',
    texts(QuoteTable({ ...base, editingCode: null, draft: null }))[0]);

  // ---- 持有标记（用户：自选能不能再加一个持有标记） ----
  {
    const HELD = { positions: { sh600519: { cost: 1200, shares: 100, held: true } }, alerts: {} };
    const heldTree = QuoteTable({ ...base, config: HELD, editingCode: null, draft: null });
    const heldTxt = texts(heldTree).join('|');
    check('持有标记：表头有「持有」列', heldTxt.includes('持有'), heldTxt.slice(0, 200));
    // 用类名找标签而不是找「持」字 —— 表头的「持有」也含「持」，用字面判断会永远为真
    const heldTags = collectEls(heldTree, []).filter((n) => String(n.props?.className ?? '').includes('skd-tag-held'));
    check('持有标记：标记过的行渲染出一个「持」标签', heldTags.length === 1, String(heldTags.length));

    const notHeldTree = QuoteTable({ ...base, config: { positions: { sh600519: { cost: 1200, shares: 100 } }, alerts: {} },
      editingCode: null, draft: null });
    check('持有标记：没标记的行不渲染「持」标签',
      collectEls(notHeldTree, []).filter((n) => String(n.props?.className ?? '').includes('skd-tag-held')).length === 0);

    // 只读态不能有勾选框（避免误触）
    check('持有标记在只读态是纯文本，不是勾选框',
      collectEls(heldTree, []).filter((n) => n.type === 'input').length === 0);

    // held 与 cost / shares 互不依赖：只标持有、不填成本也要能存下来
    const onlyHeld = rowEditDraft({ positions: { sh600519: { held: true } }, alerts: {} }, 'sh600519');
    check('可以只标持有而不填成本', onlyHeld.positions.sh600519.held === true
      && onlyHeld.positions.sh600519.cost === undefined, JSON.stringify(onlyHeld.positions));

    // 勾选框走布尔分支，不能被当成非法数字删掉（今买踩过这个坑）
    const onHeld = applyDraftEdit(rowEditDraft(CFG, 'sh600519'), 'pos', 'sh600519', 'held', true);
    check('勾持有：草稿里写进 held=true', onHeld.positions.sh600519.held === true, JSON.stringify(onHeld.positions));
    check('勾持有：成本与份额没被弄丢',
      onHeld.positions.sh600519.cost === 1200 && onHeld.positions.sh600519.shares === 100,
      JSON.stringify(onHeld.positions));
    const offHeld = applyDraftEdit(onHeld, 'pos', 'sh600519', 'held', false);
    check('取消持有：held 被删掉而不是存成 false',
      offHeld.positions.sh600519.held === undefined, JSON.stringify(offHeld.positions));
  }

  // ---- 逐行编辑：草稿只装一行，保存按行合并 ----
  {
    const CFG2 = { positions: { sh600519: { cost: 1200, shares: 100 }, sz000001: { cost: 10, shares: 500 } },
      alerts: { sh600519: { low: 1200, high: 1400 } } };
    const D = rowEditDraft(CFG2, 'sz000001');
    check('草稿只装当前这一行',
      Object.keys(D.positions).length === 1 && D.positions.sz000001.cost === 10, JSON.stringify(D.positions));
    check('草稿里不会带上别的行', D.positions.sh600519 === undefined, JSON.stringify(D.positions));
    check('草稿里不会带上别的行的提醒', D.alerts.sh600519 === undefined, JSON.stringify(D.alerts));

    const merged = mergeEditDraft(CFG2, 'sz000001',
      { positions: { sz000001: { cost: 11, shares: 500, held: true } }, alerts: {} });
    check('按行合并：改的是这一行',
      merged.positions.sz000001.cost === 11 && merged.positions.sz000001.held === true,
      JSON.stringify(merged.positions));
    check('按行合并：别的行的持仓原样保留', merged.positions.sh600519?.cost === 1200, JSON.stringify(merged.positions));
    check('按行合并：别的行的提醒原样保留', merged.alerts.sh600519?.low === 1200, JSON.stringify(merged.alerts));
    check('按行合并：本来没有提醒的行不会凭空多出空对象',
      merged.alerts.sz000001 === undefined, JSON.stringify(merged.alerts));

    // 整行清空 → 该行从配置里删除，而不是留一个 {}
    const emptied = mergeEditDraft(CFG2, 'sz000001', { positions: {}, alerts: {} });
    check('清空整行后该行被删除，不留空壳',
      emptied.positions.sz000001 === undefined, JSON.stringify(emptied.positions));
    check('清空整行后别的行不受影响',
      emptied.positions.sh600519?.shares === 100, JSON.stringify(emptied.positions));
  }

  // ---- 行尾按钮与只编辑一行 ----
  {
    const rowTxt = texts(QuoteTable({ ...base, editingCode: null, draft: null })).join('|');
    check('只读态每行行尾有「编辑」按钮', rowTxt.includes('编辑'), rowTxt.slice(0, 240));
    check('只读态行尾仍然有「移除」', rowTxt.includes('移除'), rowTxt.slice(0, 240));
    check('只读态行尾没有「保存」', !rowTxt.includes('保存'), rowTxt.slice(0, 240));

    const TWO = [
      { code: 'sh600519', name: '贵州茅台', kind: 'stock',
        fields: { price: 1328.26, prevClose: 1329, changePct: -0.06, turnover: 0.27, amount: 450006 } },
      { code: 'sz000001', name: '平安银行', kind: 'stock',
        fields: { price: 11.2, prevClose: 11.1, changePct: 0.9, turnover: 0.5, amount: 1000 } }];
    const CFG3 = { positions: { sh600519: { cost: 1200, shares: 100 }, sz000001: { cost: 10, shares: 500 } }, alerts: {} };
    const oneEditing = QuoteTable({ list: TWO, watch: true, onPick: () => {}, config: CFG3,
      editingCode: 'sz000001', draft: rowEditDraft(CFG3, 'sz000001'), onChange: () => {},
      onEdit: () => {}, onSave: () => {}, onCancel: () => {} });
    const numIns = collectEls(oneEditing, []).filter((n) => n.type === 'input' && n.props?.type === 'number');
    // 提醒挪到操作栏后，这一行只剩成本 / 份额两个输入框（提醒的五个项在展开的面板里）
    check('逐行编辑：只有当前行变成输入框（成本/份额 2 个）', numIns.length === 2, String(numIns.length));
    check('逐行编辑：输入框带的是当前这一行的值',
      numIns.map((x) => x.props?.value).join(',') === '10,500',
      numIns.map((x) => x.props?.value).join(','));
    const editTxt = texts(oneEditing).join('|');
    check('逐行编辑：当前行显示「保存 / 取消」',
      editTxt.includes('保存') && editTxt.includes('取消'), editTxt.slice(0, 240));
    check('逐行编辑：另一行仍是只读文本，成本照常显示', editTxt.includes('1200'), editTxt.slice(0, 300));
  }

  // ---- 今买勾选状态的回归闸 ----
  // store.js 把 todayBuy 落成日期字符串，勾选框原来写的是 === true，
  // 于是刷新后勾是空的、今日盈亏却按成本算 —— 界面自相矛盾。
  {
    const tKey2 = todayKey().replace(/-/g, '');
    const dateCfg = { positions: { sz159558: { cost: 0.905, shares: 1000,
      todayBuy: todayKey() } }, alerts: {} };
    const dateRows = [{ code: 'sz159558', name: '半导体设备ETF', kind: 'fund',
      fields: { price: 0.89, prevClose: 0.936, changePct: -4.92, turnover: 7.75, amount: 133700,
        time: tKey2 + '101500' } }];
    const dEd = QuoteTable({ list: dateRows, watch: true, onPick: () => {}, config: dateCfg,
      editingCode: 'sz159558', draft: rowEditDraft(dateCfg, 'sz159558'), onChange: () => {} });
    const boxes = collectEls(dEd, []).filter((n) => n.type === 'input' && n.props?.type === 'checkbox');
    check('今买存的是日期字符串时，勾选框仍显示为已勾',
      boxes.some((x) => x.props?.checked === true), JSON.stringify(boxes.map((x) => x.props?.checked)));
  }
}


// 自选表的均价列：日均价来自实时报价的 avgPrice（就在 fields 里），
// 周/月是 /avg 后补的，没到之前必须是「—」而不是 0 —— 0 会让人以为均价是 0 元
const tblText = texts(QuoteTable({ list: [QUOTE_STOCK], watch: false })).join('|');
check('自选表日均价用的是实时均价，不是现价', tblText.includes('1338.31'), tblText.slice(0, 260));
check('表头是日均价 / 周均价 / 月均价',
  tblText.includes('日均价') && tblText.includes('周均价') && tblText.includes('月均价'),
  tblText.slice(0, 260));
// 只看表头的 data-key：标题里那句「成交额加权」是均价口径的解释，不算残留一列
const thKeys = collectEls(QuoteTable({ list: [QUOTE_STOCK], watch: false }))
  .filter((n) => n.type === 'button' && n.props?.['data-key']).map((n) => n.props['data-key']);
check('表头不再有换手 / 成交额两列',
  !thKeys.includes('turnover') && !thKeys.includes('amount'), thKeys.join(','));
check('均价三列都能点表头排序',
  ['avgDay', 'avgWeek', 'avgMonth'].every((k) => thKeys.includes(k)), thKeys.join(','));

const stripText = texts(IndexStrip({ catalog: [{ code: 'sh000001', name: '上证指数' }], quotes: [QUOTE_INDEX] })).join('|');
check('指数条渲染点位与涨跌幅',
  stripText.includes('3737.23') && stripText.includes('+0.56%'), stripText.slice(0, 200));

// 指数条能不能点 —— 用户问「指数我能点进去看 k 线吗」。
// IndexStrip 保持纯函数（不带 hook），所以这里可以直接调它验回调与选中态。
{
  const CATALOG = [{ code: 'sh000001', name: '上证指数' }, { code: 'sz399006', name: '创业板指' }];
  const QUOTES = [
    { code: 'sh000001', kind: 'index', fields: { price: 3737.23, change: 20.95, changePct: 0.56 } },
    { code: 'sz399006', kind: 'index', fields: { price: 2411.5, change: -13.2, changePct: -0.54 } },
  ];
  const got = [];
  const node = IndexStrip({ catalog: CATALOG, quotes: QUOTES, onPick: (c) => got.push(c), active: null });
  const btns = collectEls(node).filter((n) => n.type === 'button');
  check('指数条每一项都是可点的按钮（以前是纯文本 div）', btns.length === 2, String(btns.length));
  for (const b of btns) b.props.onClick();
  check('点指数交出去的是指数代码，不是名字', got.join(',') === 'sh000001,sz399006', got.join(','));

  const onNode = IndexStrip({ catalog: CATALOG, quotes: QUOTES, onPick: () => {}, active: 'sh000001' });
  const onBtns = collectEls(onNode).filter((n) => n.type === 'button');
  check('选中那只指数带 data-active=1（点了知道自己在看哪个）',
    onBtns[0]?.props?.['data-active'] === '1' && onBtns[1]?.props?.['data-active'] === '0',
    JSON.stringify(onBtns.map((b) => b.props?.['data-active'])));

  // 再点一次同一只要能收起（传 null）
  const got2 = [];
  const again = IndexStrip({ catalog: CATALOG, quotes: QUOTES, onPick: (c) => got2.push(c), active: 'sh000001' });
  collectEls(again).filter((n) => n.type === 'button')[0].props.onClick();
  check('再点同一只指数传 null（据此收起面板）', got2[0] === null, JSON.stringify(got2));
}

// 方案 §8 第 2 条要求「展示 §5.2 中可得性 ✅ 的全部字段」，其中一组是「位置」
// （区间位置条、距涨停/距跌停空间、相对均价强弱）—— 这些都是算出来的，逐个钉死
const posStk = positionRows(QUOTE_STOCK);
const posIdx = positionRows(QUOTE_INDEX);
check('个股位置组有 5 行', posStk.length === 5, JSON.stringify(posStk));
// 指数的 fields 里本来就没有 avgPrice，所以「较均价」这一行整行不出现（真实响应已证实）
check('指数位置组只有 2 行（没有涨跌停价也没有均价）', posIdx.length === 2, JSON.stringify(posIdx));
check('个股算出了距涨停 +10.06%', posStk.some(([k, v]) => k === 'toLimitUp' && v === '+10.06%'),
  JSON.stringify(posStk));
// 「距跌停」是「离跌停还有多少空间」，必须是正数 —— 复用距涨停的公式会得出 -9.95%
check('个股算出了距跌停 +9.95%（不是负数）', posStk.some(([k, v]) => k === 'toLimitDown' && v === '+9.95%'),
  JSON.stringify(posStk));
check('个股算出了较均价 -0.75%', posStk.some(([k, v]) => k === 'vsAvg' && v === '-0.75%'),
  JSON.stringify(posStk));
check('指数不出现涨跌停相关行',
  !posIdx.some(([k]) => k === 'toLimitUp' || k === 'toLimitDown'), JSON.stringify(posIdx));

// 区间位置：0 = 贴着当日最低，1 = 贴着当日最高
check('个股区间位置约 0.263', Math.abs(rangeRatio(QUOTE_STOCK) - 0.263) < 0.002,
  String(rangeRatio(QUOTE_STOCK)));
check('指数区间位置约 0.872', Math.abs(rangeRatio(QUOTE_INDEX) - 0.872) < 0.002,
  String(rangeRatio(QUOTE_INDEX)));
check('最高等于最低时位置条不画',
  rangeRatio({ fields: { price: 10, high: 10, low: 10 } }) === null);

// 委比是算出来的，不是取上游那个从没被证实过的字段位
check('个股委比 = (3-13)/16 = -62.50%', orderRatio(QUOTE_STOCK) === '-62.50%',
  String(orderRatio(QUOTE_STOCK)));
check('指数没有盘口所以没有委比', orderRatio(QUOTE_INDEX) === null);

// 上面两点必须在真的渲染里体现出来，不然只是「函数算对了、界面没接上」
check('个股明细接上了位置组', stkText.includes('位置') && stkText.includes('距涨停'));
check('个股明细接上了委比', stkText.includes('委比') && stkText.includes('-62.50%'));
check('个股明细接上了市盈率(TTM)', stkText.includes('市盈率(TTM)'));
check('指数明细也接了位置组', idxText.includes('位置') && idxText.includes('距最高'));
check('指数明细不出现委比', !idxText.includes('委比'));

// 槽位目录对 id / key 的 required 标记必须逐条满足。
//
// 桩件不做 schema 校验，所以漏字段在本地永远不会报错；而真实运行时槽位注册会失败，
// 表现是那块 UI 永远不出现、且没有任何提示。shell.overlay 那条一开始就漏了 id。
// 这类「桩件比真实环境宽松」的漏洞没法靠跑测试发现，只能对着目录逐条核。
const slotByName = new Map(slotRegs.map((r) => [r.name, r]));
const filled = (v) => typeof v === 'string' && v.length > 0;
for (const name of ['sidebar.panellist', 'main', 'shell.overlay', 'settings.plugins.tab']) {
  check(`注册了 ${name}`, slotByName.has(name), [...slotByName.keys()].join(', '));
}
check('settings.plugins.tab 带 id（方案 §8 客户端第 ④ 条点名的槽位）',
  filled(slotByName.get('settings.plugins.tab')?.id), String(slotByName.get('settings.plugins.tab')?.id));
check('settings.plugins.tab 的 label 是 thunk，切语言后页签名要跟着变',
  typeof slotByName.get('settings.plugins.tab')?.label === 'function',
  typeof slotByName.get('settings.plugins.tab')?.label);
check('sidebar.panellist 带 id（目录里标成 required）',
  filled(slotByName.get('sidebar.panellist')?.id), String(slotByName.get('sidebar.panellist')?.id));
check('main 带 key（目录里标成 required）',
  filled(slotByName.get('main')?.key), String(slotByName.get('main')?.key));
check('shell.overlay 带 id（目录里标成 required，漏了药丸就不出现）',
  filled(slotByName.get('shell.overlay')?.id), String(slotByName.get('shell.overlay')?.id));
check('侧边栏 id 与 main key 一致，点按钮才打得开自己那一页',
  slotByName.get('sidebar.panellist')?.id === slotByName.get('main')?.key,
  `${slotByName.get('sidebar.panellist')?.id} vs ${slotByName.get('main')?.key}`);

// ---- 主题令牌白名单 ---------------------------------------------------------
// 白名单来自 cordis_inspect_query(client / Theme / listTokens) 的实测输出：
// 共 14 个令牌，全部 requiresLightAndDark —— 用它们就等于自动跟随明暗主题，
// 这正是方案 §6「删掉明暗开关」能成立的前提。
//
// 要命的地方在于：写一个不存在的令牌不会报错。浏览器只是把那条属性丢弃、
// 回落到继承色，控制台一声不吭。实测踩到过 15 处 --dsw-alias-label-tertiary
// （设计系统里根本没有这个令牌），表现是所有次要文字跟主数据一样重、层级被压平。
// 这条断言是给那一类错误设的闸。
const THEME_TOKENS = new Set([
  '--dsw-alias-bg-base', '--dsw-alias-bg-layer-1', '--dsw-alias-bg-layer-2', '--dsw-alias-bg-overlay',
  '--dsw-alias-border-l1', '--dsw-alias-border-l2', '--dsw-alias-brand-primary',
  '--dsw-alias-label-primary', '--dsw-alias-label-secondary',
  '--dsw-alias-state-error-primary', '--dsw-alias-state-idle-primary',
  '--dsw-alias-state-success-primary', '--dsw-alias-state-warn-primary',
  '--dsw-specific-sidebar-fill',
]);
const clientSrc = (await import('node:fs')).readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const usedTokens = [...new Set([...clientSrc.matchAll(/var\((--dsw-[a-z0-9-]+)/g)].map((m) => m[1]))].sort();
const bogus = usedTokens.filter((t) => !THEME_TOKENS.has(t));
check('确实用到了主题令牌（否则下一条会空过）', usedTokens.length >= 8, `${usedTokens.length} 个`);
check('用到的 --dsw-* 令牌都真实存在，没有写错名字静默失效',
  bogus.length === 0, bogus.join(', ') || `${usedTokens.length} 个全部在白名单内`);

// 对比度回归：这个主题没有 on-brand 前景色令牌（只有 14 个），所以
// 「brand-primary 填底 + #fff 文字」在浅色主题下就是白底白字。
// 用户报的原话是「涨最狠、跌最狠这几个按钮，选谁谁白」。
// 下面三条把整类写法堵死：不许硬编码 #fff，主按钮必须靠反色而不是靠品牌色。
// 浏览器 fetch 默认没有超时：连接被挂住时界面会永远停在「正在取数…」。
// 后端对同一个请求实测 1~3ms 就返回，所以挂住一定是连接层面的问题 ——
// 至少要把它变成一条能读的报错，并且给得出重试。
check('api() 带 AbortController 超时（否则挂住就永远转圈）',
  /const ctl = new AbortController\(\);/.test(clientSrc) && /REQUEST_TIMEOUT_MS/.test(clientSrc));
check('超时错误用词条而不是硬编码文案', /T\("timeout"\)/.test(clientSrc));
check('取数失败时给了重试按钮', /T\("retry"\)/.test(clientSrc));
check('重试会真的重跑 effect（tries 进依赖数组）',
  /\[drill\.code, drill\.kind, page, tries\]/.test(clientSrc) && /\[poolKind, tries\]/.test(clientSrc));

const cssOnly = clientSrc.split('/*').map((s) => s.split('*/').slice(1).join('')).join('');
check('样式里不硬编码 #fff / #ffffff（缺 on-brand 令牌，硬编码必在某一主题下白底白字）',
  !/#fff(?:fff)?\b/i.test(cssOnly),
  (cssOnly.match(/[^\n]*#fff[^\n]*/g) ?? []).join(' | ').slice(0, 100) || '无');
const tabOnRule = clientSrc.match(/\.skd-btab\[data-on="1"\]\{([^}]*)\}/)?.[1] ?? '';
check('选中的维度 tab 存在，且文字色取 label-primary（任何主题下都读得清）',
  tabOnRule.length > 0 && tabOnRule.includes('--dsw-alias-label-primary'), tabOnRule.slice(0, 90));
check('选中的维度 tab 不拿 brand-primary 填底（它只该用于描边）',
  !/background:[^;]*brand-primary/.test(tabOnRule), tabOnRule.slice(0, 90));
const primaryBtn = clientSrc.match(/\.skd-btn\[data-primary="1"\]\{([^}]*)\}/)?.[1] ?? '';
check('主按钮靠 label-primary/bg-base 反色取对比度，不靠品牌色填底',
  primaryBtn.includes('--dsw-alias-label-primary') && primaryBtn.includes('--dsw-alias-bg-base'),
  primaryBtn.slice(0, 110));

// 用户反馈的两条布局问题，各留一条回归闸。这类问题在 Node 里测不了「画出来什么样」，
// 但至少能锁住「那个修复有没有被谁删掉」——删掉时这两条会红。
// 涨跌家数单独占一行、涨停卡拿整行宽度（用户要求「这样子涨停就宽一点了」）。
// 一旦有人把它们又塞回并排网格，这条会红。
check('涨跌家数与涨停卡不再并排挤在网格里（涨停要整行宽度）',
  !/className: "skd-grid2"/.test(clientSrc) && !/\.skd-grid2\{/.test(clientSrc),
  '');

check('整页容器自己可滚：外层 main 不给滚动条，超出视口的内容全靠它才够得着',
  /\.skd-page\{[^}]*overflow-y:auto/.test(clientSrc), '');
check('详情面板与卡片边框之间留了横向间距（.skd-card-b 横向 padding 是 0）',
  /\.skd-d\{[^}]*margin:10px 10px/.test(clientSrc), '');

// ---- 图片识别面板 ------------------------------------------------------------
// 用户要求「加一个功能，可以图片分析股票，就不用我手动输入了」。
// 这里锁四件事：入口在位、本机没有 OCR 时说得清、候选能勾、勾完按选择加入。
{
  const { ImageImport, fill } = mod.__test ?? {};
  check('导出了图片识别面板', typeof ImageImport === 'function');

  check('{n} 占位能被替换', fill?.('加入自选（{n}）', 3) === '加入自选（3）', fill?.('加入自选（{n}）', 3));
  check('占位缺失时不抛错', fill?.(undefined, 1) === '', JSON.stringify(fill?.(undefined, 1)));

  // 占位符只有 {n} / {a} / {b} 三种，别的写法 fill 不会替换，会原样出现在界面上。
  // 实测踩过一次：scNeed 写的是 {p}，那一行 hover 文案直接显示「这个赔率要 {p} 的胜率才不亏」。
  // 另一条：narrMeta 曾经自己手写 replace("{s}")，导致「哪些键走 fill、哪些键自己换」成了要记的知识。
  {
    const entries = [...SRC.matchAll(/^\s+([A-Za-z][A-Za-z0-9]*):\s*"((?:[^"\\]|\\.)*)",\s*$/gm)];
    const bad = entries
      .filter((m) => /\{(?!n\}|a\}|b\})[a-zA-Z0-9]+\}/.test(m[2]))
      .map((m) => `${m[1]}: ${m[2]}`);
    check('文案里的占位符只用 {n} / {a} / {b}', bad.length === 0, bad.slice(0, 3).join(' | '));
    check('这条检查确实扫到了文案（不是空跑）', entries.length > 200, `扫到 ${entries.length} 条`);
  }

  // ---- 持有标记的合并：只加 held，不许碰用户已经填好的成本价与份额 ----
  {
    const { withHeld } = mod.__test ?? {};
    check('导出了持有标记合并', typeof withHeld === 'function');
    check('空 positions 也能标', JSON.stringify(withHeld?.({}, ['sh600519'])) === '{"sh600519":{"held":true}}',
      JSON.stringify(withHeld?.({}, ['sh600519'])));
    check('已有的成本价与份额原样保留',
      JSON.stringify(withHeld?.({ sh600519: { cost: 1320, shares: 100 } }, ['sh600519']))
        === '{"sh600519":{"cost":1320,"shares":100,"held":true}}',
      JSON.stringify(withHeld?.({ sh600519: { cost: 1320, shares: 100 } }, ['sh600519'])));
    check('没点名的代码一个不动',
      JSON.stringify(withHeld?.({ sz000001: { held: true } }, ['sh600519']))
        === '{"sz000001":{"held":true},"sh600519":{"held":true}}',
      JSON.stringify(withHeld?.({ sz000001: { held: true } }, ['sh600519'])));
    check('重复标同一只不会长出第二份', Object.keys(withHeld?.({ sh600519: { held: true } }, ['sh600519']) ?? {}).length === 1);
    check('空代码列表等于没改', JSON.stringify(withHeld?.({ sh600519: { held: true } }, [])) === '{"sh600519":{"held":true}}');
    check('原来的 positions 不被就地改写', (() => {
      const src = { sh600519: { held: true } };
      withHeld?.(src, ['sz000001']);
      return Object.keys(src).length === 1;
    })(), '');
  }

  // 按钮与面板都必须有样式，否则「贴完图之后面板看不见」会以布局问题的形式出现
  check('图片面板有样式（.skd-imgbox）', /\.skd-imgbox\{/.test(clientSrc), '');
  check('拖拽区有虚线边框（.skd-imgdrop）', /\.skd-imgdrop\{[^}]*dashed/.test(clientSrc), '');
  check('选中的候选行有可点区域（.skd-imgrow）', /\.skd-imgrow\{/.test(clientSrc), '');
  // 一行两个勾选框，外层不能是 label：label 会把点击转给第一个 input，
  // 点「持有」会连带把「要不要加」也翻掉
  check('候选行本身不再整行可点（不然点持有会连带改动加入）',
    !/\.skd-imgrow\{[^}]*cursor:pointer/.test(clientSrc), '');
  check('「加入」那半区自己可点（.skd-imgpick）', /\.skd-imgpick\{[^}]*cursor:pointer/.test(clientSrc), '');
  check('「持有」勾选框有自己的一列（.skd-imgheld）', /\.skd-imgheld\{/.test(clientSrc), '');
  check('「图片」按钮有按下态（.skd-btn[data-on="1"]）', /\.skd-btn\[data-on="1"\]\{/.test(clientSrc), '');

  // 入口的位置与名字是用户明确指定的：「图片按钮应该在搜索框后，叫图片解析股票」。
  // 用 DOM 顺序断言，而不是拿源码里的先后顺序 —— 后者换个写法就失效。
  {
    const els = collectEls(DeskPage?.() ?? null, []);
    const srIdx = els.findIndex((e) => e.props?.className === 'skd-sr');
    const imgBtn = els.find((e) => e.props?.['data-img'] === '1');
    const btnIdx = imgBtn ? els.indexOf(imgBtn) : -1;
    check('卡头里有搜索框', srIdx >= 0, String(srIdx));
    check('卡头里有图片按钮（data-img=1 唯一标记）', Boolean(imgBtn), String(btnIdx));
    check('图片按钮排在搜索框之后', srIdx >= 0 && btnIdx > srIdx, `搜索框 ${srIdx} / 按钮 ${btnIdx}`);
    // 只取子节点文字：texts 连 props.title 一起收，标题里那句说明会混进来
    const label = [...texts(imgBtn?.children), ...texts(imgBtn?.props?.children)].join('');
    check('按钮写的是「图片解析股票」', label === '图片解析股票', label);
  }
  // 卡头那排必须不换行：图片按钮是第三个定宽小件，多一个就可能把这一行挤成两行
  check('卡头工具条仍然锁定不换行', /\.skd-card-h>\.skd-tools\{[^}]*nowrap/.test(clientSrc), '');
  check('通用 .skd-tools 仍然允许换行（设置页那排按钮靠它）',
    /\.skd-tools\{[^}]*flex-wrap:wrap/.test(clientSrc), '');

  if (typeof ImageImport === 'function' && globalThis.__mountLive) {
    // 分支一：本机没有 OCR。这时必须直接说清楚，而不是让用户贴完图才失败
    {
      const oldFetch = globalThis.fetch;
      globalThis.fetch = async () => ({
        ok: true,
        json: async () => ({ ok: true, data: { probe: { ok: false, langs: [], error: 'NO_OCR_ENGINE' } } }),
      });
      const m = await globalThis.__mountLive(entry, 'ImageImport', { onAdd: async () => 0, onClose: () => {} });
      // 用 strings 而不是 texts：提示文本走的是 Msg 这个函数组件，texts 不会展开它
      const t = strings(m.tree).join('|');
      check('没有 OCR 时给出可读的说明', t.includes('中文 OCR') || t.includes('语言包'), t);
      check('没有 OCR 时不再显示拖拽区', m.find((n) => String(n.props?.className ?? '').includes('skd-imgdrop')) === null);
      check('没有 OCR 时不抛错', m.cycleCount() === 0, String(m.cycleCount()));
      globalThis.fetch = oldFetch;
    }

    // 分支二：认出候选。默认全勾，取消一只后按钮上的数字要跟着变
    {
      const picked = [];
      const m = await globalThis.__mountLive(entry, 'ImageImport', {
        onAdd: async (codes, heldCodes) => {
          picked.push({ codes, held: heldCodes });
          return { added: codes.length, held: heldCodes.length };
        },
        onClose: () => {},
        initial: {
          lang: 'zh-Hans-CN',
          lines: ['贵 州 茅 台', '平 安 银 行', '我 的 自 选'],
          candidates: [
            { code: 'sh600519', name: '贵州茅台', kind: 'stock', matchedBy: 'code' },
            { code: 'sz000001', name: '平安银行', kind: 'stock', matchedBy: 'name' },
          ],
          unmatched: ['我 的 自 选'],
        },
      });
      const t = texts(m.tree).join('|');
      check('候选里两只股票都列出来了', t.includes('贵州茅台') && t.includes('平安银行'), t);
      check('候选带代码，用户能核对', t.includes('sh600519') && t.includes('sz000001'), t);
      check('默认全勾，加入按钮写的是 2 只', t.includes('加入自选（2）'), t);
      check('没对上的行数如实报出来', t.includes('1'), t);

      const boxes = m.all((n) => n.props?.type === 'checkbox');
      const pick_of = () => boxes_all().filter((b) => b.props?.['data-pick'] === '1');
      const held_of = () => boxes_all().filter((b) => b.props?.['data-held'] === '1');
      // 每次重渲染元素都是新的，不能拿着上一轮的引用断言
      const boxes_all = () => m.all((n) => n.props?.type === 'checkbox');

      check('每只候选一个「加入」勾选框', pick_of().length === 2, String(pick_of().length));
      // 一行两个勾选框：左边「要不要加」，右边「是否持有」。
      // 持仓截图里几乎全是已持有的，缺这一列就得加进自选后再回表格逐行勾一遍
      check('每只候选还有一个「持有」勾选框', held_of().length === 2, String(held_of().length));
      check('持有勾选框带「持有」二字，不是个秃勾选框', t.includes('持有'), t);
      check('持有默认都不勾', held_of().every((b) => b.props.checked === false), '');

      // 勾一只持有：加入按钮上的数字不该变，两件事正交
      held_of()[0]?.props?.onChange({ target: { checked: true } });
      await m.flush();
      check('勾持有不影响「加入」的数字', texts(m.tree).join('|').includes('加入自选（2）'),
        texts(m.tree).join('|'));
      check('持有能勾上', held_of()[0]?.props?.checked === true, '');

      // 取消「贵州茅台」那一只
      const first = pick_of().find((b) => b.props?.checked === true);
      if (first) {
        first.props.onChange({ target: { checked: false } });
        await m.flush();
      }
      const t2 = texts(m.tree).join('|');
      check('取消勾选后按钮数字跟着变', t2.includes('加入自选（1）'), t2);
      // 不选中却留着持有标记，等于把一只没加进来的股票写进 positions
      check('取消勾选会连持有标记一起撤掉', held_of()[0]?.props?.checked === false, '');
      pick_of()[0]?.props?.onChange({ target: { checked: true } });
      await m.flush();
      check('重新勾回「加入」不会偷偷把持有恢复', held_of()[0]?.props?.checked === false, '');

      // 只给平安银行勾持有，然后提交
      held_of()[1]?.props?.onChange({ target: { checked: true } });
      await m.flush();
      const addBtn = m.all((n) => n.props?.type === 'button')
        .find((n) => texts(n).join('').includes('加入自选（'));
      if (addBtn) await m.click(addBtn);
      check('点了加入按钮', Boolean(addBtn));
      const sent = picked[0] ?? {};
      check('只加入勾选的候选', JSON.stringify((sent.codes ?? []).slice().sort()) === JSON.stringify(['sh600519', 'sz000001']),
        JSON.stringify(sent.codes));
      check('勾了持有的那只一并交给上层', JSON.stringify(sent.held ?? null) === JSON.stringify(['sz000001']),
        JSON.stringify(sent.held));
    }

    // 分支三：一张图里什么都没认出来。不能留白，得说清「没认出」并给出下一步
    {
      const m = await globalThis.__mountLive(entry, 'ImageImport', {
        onAdd: async () => 0,
        onClose: () => {},
        initial: { lang: 'zh-Hans-CN', lines: ['1328 ． 26'], candidates: [], unmatched: [] },
      });
      const t = strings(m.tree).join('|');
      check('没认出股票时给出提示', t.includes('没认出'), t);
      // 只认按钮本身：抬头那句说明里也含「加入自选」四个字，整体搜索会误判
      check('没认出时没有「加入自选」按钮',
        m.all((n) => n.props?.type === 'button').every((n) => !texts(n).join('').includes('加入自选（')), t);
    }
  } else {
    console.log('  SKIP  交互层用例（没有 mountLive 运行时）');
  }
}

// ---- 自选表的排序与翻页 -----------------------------------------------------
// 用户要求「一页展示 10 条」并「支持按表头排序」。三条都是可判定的行为：
// 一页几条、点完表头第一行是谁、没数据的行排在哪。
{
  const T = todayKey();
  const tdKey = `${T.replace(/-/g, '')}101500`;
  const yKey = '20260101101500';
  const mkQ = (price, prev, time) => ({ code: 'sz000001', name: '试', time, fields: { price, prevClose: prev } });
  const pos = { cost: 10.5, shares: 100 };

  // 盈亏拆解。今日盈亏的基准价分三种情况，错一种就是账算错了
  const a1 = pnlOf(mkQ(11, 10, tdKey), pos, T);
  check('没勾今买：今日盈亏按昨收算（(11-10)*100）', a1.todayPnl === 100, String(a1.todayPnl));
  check('持仓盈亏始终按成本价算（(11-10.5)*100）', a1.holdPnl === 50, String(a1.holdPnl));
  check('今买是日期字符串且等于今天：基准换成成本价',
    pnlOf(mkQ(11, 10, tdKey), { ...pos, todayBuy: T }, T).todayPnl === 50,
    String(pnlOf(mkQ(11, 10, tdKey), { ...pos, todayBuy: T }, T).todayPnl));
  check('今买是旧数据的 true：同样算今买',
    pnlOf(mkQ(11, 10, tdKey), { ...pos, todayBuy: true }, T).todayPnl === 50);
  check('今买是更早的日子：不生效，回到昨收基准',
    pnlOf(mkQ(11, 10, tdKey), { ...pos, todayBuy: '2025-01-01' }, T).todayPnl === 100);
  const st = pnlOf(mkQ(11, 10, yKey), pos, T);
  check('行情不是今天：今日盈亏无从谈起，返回 null', st.todayPnl === null && st.stale === true,
    JSON.stringify({ todayPnl: st.todayPnl, stale: st.stale }));
  check('行情不是今天：持仓盈亏照算（那是真实盈亏）', st.holdPnl === 50, String(st.holdPnl));
  const noShares = pnlOf(mkQ(11, 10, tdKey), { cost: 10.5 }, T);
  check('没填份额：两个盈亏都是 null，不是 0',
    noShares.todayPnl === null && noShares.holdPnl === null,
    JSON.stringify({ t: noShares.todayPnl, h: noShares.holdPnl }));

  // 排序。名字用拉丁字母，免得断言依赖运行环境的 ICU 中文排序表
  const R = (name, pct, pnl, held) => ({
    q: { code: name, name }, f: { changePct: pct }, one: { held },
    todayPnl: pnl, holdPnl: null, price: pct, cost: null, shares: null,
  });
  const list = [R('B', 3, 10, true), R('A', -2, null, false), R('C', 1, 0, false)];
  const names = (arr) => arr.map((x) => x.q.name).join('');
  check('按涨幅降序', names(sortQuotes(list, 'changePct', 'desc')) === 'BCA', names(sortQuotes(list, 'changePct', 'desc')));
  check('按涨幅升序', names(sortQuotes(list, 'changePct', 'asc')) === 'ACB', names(sortQuotes(list, 'changePct', 'asc')));
  // 没数据的行永远垫底：翻面时如果跟着翻，「没数据」会挤到涨得最多的前面
  check('按今日盈亏降序：没数据的垫底',
    names(sortQuotes(list, 'todayPnl', 'desc')) === 'BCA', names(sortQuotes(list, 'todayPnl', 'desc')));
  check('按今日盈亏升序：没数据的仍然垫底',
    names(sortQuotes(list, 'todayPnl', 'asc')) === 'CBA', names(sortQuotes(list, 'todayPnl', 'asc')));
  check('按名称升序', names(sortQuotes(list, 'name', 'asc')) === 'ABC', names(sortQuotes(list, 'name', 'asc')));
  check('按持有排序：持有的在前', names(sortQuotes(list, 'held', 'desc')) === 'BAC', names(sortQuotes(list, 'held', 'desc')));
  check('不认识的排序键：原样返回，不重排', sortQuotes(list, 'nope', 'desc') === list);
  check('排序不改动传进来的数组', list.map((x) => x.q.name).join('') === 'BAC', names(list));

  // 翻页与点表头：靠 mountLive 才点得到真元素
  if (globalThis.__mountLive) {
    // 名字补零：股票1 / 股票10 用前缀判断会混，断言就变成靠不住的
    const mkRow = (i) => ({
      code: `sz${String(i).padStart(6, '0')}`, name: `股票${String(i).padStart(2, '0')}`,
      kind: 'stock', time: tdKey,
      fields: { price: 10 + i, changePct: i, prevClose: 10, turnover: 1, amount: 1000 },
    });
    const twelve = Array.from({ length: 12 }, (_, k) => mkRow(k + 1));
    const m = await globalThis.__mountLive(entry, 'QuoteTable', {
      list: twelve, watch: true, onPick: () => {},
      config: { positions: {}, alerts: {} }, editingCode: null, draft: null,
    });
    const rowNames = () => m.all((n) => n.props?.className === 'skd-name skd-name-btn')
      .map((n) => (n.children ?? []).find((c) => typeof c === 'string') ?? '')
      .map((c) => (typeof c === 'object' ? '' : c));
    // children 里第一个 span 才是名字，退一步直接取整棵子树的文字
    const rowText = () => m.all((n) => n.props?.className === 'skd-name skd-name-btn')
      .map((n) => texts(n).join(''));
    // 用户原话：「自选翻页是不是不应该做成左右翻页？能不能做成上下滑动的？给一个固定的窗口大小」
    // 所以判据从「一页几行」变成三件事：整表渲染、没有分页器、外层是固定高度的滚动窗口。
    check('12 只全部渲染，不再按 10 条切页', rowText().length === 12, String(rowText().length));
    check('自选表里没有分页器了', m.all((n) => n.props?.className === 'skd-pager').length === 0,
      String(m.all((n) => n.props?.className === 'skd-pager').length));
    const wrap = m.all((n) => String(n.props?.className ?? '').includes('skd-htblwrap'))[0];
    check('外层是固定高度的滚动窗口（skd-htblwrap）', Boolean(wrap), String(wrap?.props?.className));
    check('窗口上挂了 ref，点表头排序后能滚回顶部', Boolean(wrap?.props?.ref), String(wrap?.props?.ref));

    // 点表头排序：第一次点按常识给方向（数字列降序）
    const thOf = (key) => m.all((n) => n.props?.['data-key'] === key)[0];
    check('表头是可点的按钮（data-key=changePct）', Boolean(thOf('changePct')));
    await m.click(thOf('changePct'));
    check('点涨幅：降序，第一行是涨得最多的',
      (rowText()[0] ?? '').includes('股票12'), rowText()[0]);
    check('排序列的表头标出方向（▼）', texts(thOf('changePct')).join('').includes('▼'),
      texts(thOf('changePct')).join(''));
    await m.click(thOf('changePct'));
    check('再点一次同一个表头：翻成升序',
      (rowText()[0] ?? '').includes('股票01'), rowText()[0]);
    check('升序时箭头是 ▲', texts(thOf('changePct')).join('').includes('▲'),
      texts(thOf('changePct')).join(''));
    // 名称列的初次方向是升序：字符串列默认从 A 排到 Z 才符合直觉
    await m.click(thOf('name'));
    check('名称列第一次点按升序（股票01 在前）', (rowText()[0] ?? '').includes('股票01'), rowText()[0]);
    check('排序后仍是 12 行（滚动窗口不切页）', rowText().length === 12, String(rowText().length));
    check('遍历没踩回边（attachRefs 的 ref.current 不会把 walk 带死）', m.cycleCount() === 0,
      String(m.cycleCount()));

    // 编辑态：那一行必须在窗口里，因为「保存 / 取消」挂在它上面
    const m2 = await globalThis.__mountLive(entry, 'QuoteTable', {
      list: twelve, watch: true, onPick: () => {},
      config: { positions: {}, alerts: {} },
      editingCode: 'sz000011',
      draft: { positions: { sz000011: { cost: 12, shares: 100 } }, alerts: {} },
    });
    const rows2 = () => m2.all((n) => n.props?.className === 'skd-name skd-name-btn')
      .map((n) => texts(n).join(''));
    const p2 = () => texts(m2.tree).join('|');
    check('编辑中的那一行整表里就有（不再被翻页藏起来）', rows2().join('|').includes('股票11'), rows2().join('|'));
    check('编辑态下没有「上一页 / 下一页」这种假按钮',
      m2.all((n) => n.props?.type === 'button'
        && ['上一页', '下一页'].includes(texts(n).join(''))).length === 0, '');
    check('编辑态下「保存 / 取消」就在视野里', p2().includes('保存') && p2().includes('取消'), '');
    // ---- 提醒：行尾操作栏里的按钮 + 行下方展开的面板 --------------------------
    // 用户的要求：「提醒放到操作栏」。所以它不再是表格里的一列，
    // 而是一个动作：点开在那一行下面展开五项面板，填完保存。
    const saved = [];
    const m3 = await globalThis.__mountLive(entry, "QuoteTable", {
      list: twelve, watch: true, onPick: () => {},
      config: { positions: {}, alerts: { sz000001: { low: 9, high: 12, pctDown: 3 } } },
      editingCode: null, draft: null, onChange: () => {},
      onAlertSave: (code, a) => { saved.push({ code, a }); },
    });
    const alertBtn = m3.all((n) => n.props?.["data-alerts"] === "sz000001")[0];
    check("行尾操作栏有「提醒」按钮", Boolean(alertBtn), String(alertBtn?.props?.["data-alerts"]));
    check("设过提醒的行，按钮上带个数（3 项）", texts(alertBtn ?? {}).join("").includes("3"),
      texts(alertBtn ?? {}).join(""));
    check("没设提醒的行按钮上不带数",
      !texts(m3.all((n) => n.props?.["data-alerts"] === "sz000002")[0] ?? {}).join("").match(/\d/),
      texts(m3.all((n) => n.props?.["data-alerts"] === "sz000002")[0] ?? {}).join(""));
    check("提醒面板默认不展开（不点不占地方）",
      m3.all((n) => n.props?.["data-alert-save"] === "1").length === 0, "");

    await m3.click(alertBtn);
    const panelInputs = m3.all((n) => n.props?.["data-af"] && n.props?.type !== "checkbox");
    check("点开后行下方展开五个项（低价/跌幅/高价/涨幅/回本）",
      panelInputs.map((n) => n.props["data-af"]).join(",") === "low,pctDown,high,pctUp"
      && m3.all((n) => n.props?.["data-af"] === "back").length === 1,
      panelInputs.map((n) => n.props["data-af"]).join(","));
    check("面板带出已存的值",
      panelInputs[0]?.props?.value === 9 && panelInputs[2]?.props?.value === 12,
      `${panelInputs[0]?.props?.value}/${panelInputs[2]?.props?.value}`);
    check("面板里有「AI 填」", m3.all((n) => n.props?.["data-ai-fill"] === "1").length === 1, "");
    check("面板里有「保存 / 取消」",
      m3.all((n) => n.props?.["data-alert-save"] === "1").length === 1
      && m3.all((n) => n.props?.["data-alert-cancel"] === "1").length === 1, "");

    // 清空一个输入框再保存：空串不能原样写进配置（那会变成「设了但永远不响」）
    panelInputs[0].props.onChange({ target: { value: "" } });
    await m3.flush();
    const afterClear = m3.all((n) => n.props?.["data-af"] === "low")[0];
    await m3.click(m3.all((n) => n.props?.["data-alert-save"] === "1")[0]);
    check("保存只写这一个 code 的提醒", saved.length === 1 && saved[0].code === "sz000001",
      JSON.stringify(saved.map((x) => x.code)));
    check("清空的项不会被写成空串（只留 high 与 pctDown）",
      JSON.stringify(saved[0]?.a) === JSON.stringify({ high: 12, pctDown: 3 }),
      JSON.stringify(saved[0]?.a));
    check("保存后面板收起", m3.all((n) => n.props?.["data-alert-save"] === "1").length === 0,
      String(Boolean(afterClear)));

  } else {

    console.log('  SKIP  排序与翻页的交互用例（没有 mountLive 运行时）');
  }
}

// 搜索框压住右边按钮的回归闸。
// 根因是 .skd-input 只写了 width:100% 而没有 box-sizing:border-box：
// 默认 content-box 下宽度还要加上 9px×2 内边距与 1px×2 边框，实际宽出 20px，
// 那 20px 正好压在选题按钮上。两个条件缺一不可，所以两条都断言。
{
  check('输入框是 border-box（width:100% 才等于容器宽度）',
    /\.skd-input,\.skd-select\{[^}]*box-sizing:border-box/.test(clientSrc), '');
  check('搜索框仍按容器宽度铺满（width:100%）',
    /className: "skd-input", style: \{ width: "100%" \}/.test(clientSrc), '');
}

// 涨跌配色：跌的指数必须是绿色。
//
// 主题令牌是实测的：state-success-primary → rgb(34,197,94) 绿，
// state-error-primary → rgb(239,68,68) 红；.skd-down 取前者。
// 所以「跌的显示红色」只可能是渲染代码没走 dir()。药丸里的指数价格曾经写死 skd-up，
// 于是跌的指数在药丸里是个红数字、旁边的百分比却是绿的 —— 一眼看过去就是自相矛盾。
{
  check('药丸里的指数价格跟着涨跌上色，没有写死 skd-up',
    /className: `skd-num \$\{dir\(F\(q\)\.changePct\)\}`/.test(clientSrc), '');
  check('指数条的价格与涨跌幅共用同一个方向判断',
    /skd-idx-v skd-num \$\{dir\(f\.changePct\)\}/.test(clientSrc), '');
  check('方向判断本身：负数给 skd-down、正数给 skd-up、0 与空值给 skd-flat',
    dir(-0.06) === 'skd-down' && dir(0.41) === 'skd-up' && dir(0) === 'skd-flat' && dir(null) === 'skd-flat',
    [dir(-0.06), dir(0.41), dir(0), dir(null)].join(','));
}

// 药丸的 × 只是「隐藏」，不是「删掉」。改前它只往 localStorage 写一个 1，
// 代码里没有任何地方会清掉这个 1 —— 叉掉之后药丸再也回不来了（用户实测卡在这里）。
{
  const boxes = collectEls(Settings?.({ config: { ui: {}, pill: {} }, info: { indexCatalog: [] },
    save: async () => {}, onMigrate: () => {} }) ?? null)
    .filter((n) => n.props?.['data-pill'] === '1');
  check('设置页有一个「显示药丸」勾选框', boxes.length === 1, String(boxes.length));

  memStore.delete('stock-desk.pill.hidden');
  pillFlag.set(false);
  check('药丸可见时，勾选框是勾上的',
    collectEls(Settings?.({ config: { ui: {}, pill: {} }, info: { indexCatalog: [] },
      save: async () => {}, onMigrate: () => {} }) ?? null)
      .find((n) => n.props?.['data-pill'] === '1')?.props?.checked === true, '');

  // 勾掉 → 写进 localStorage；药丸那边订阅同一个 store，当场消失
  pillFlag.set(true);
  check('关掉药丸会写进 localStorage', String(memStore.get('stock-desk.pill.hidden')) === '1',
    String(memStore.get('stock-desk.pill.hidden')));
  check('药丸关掉后确实渲染成空', Pill?.() === null);
  check('勾选框跟着变成没勾',
    collectEls(Settings?.({ config: { ui: {}, pill: {} }, info: { indexCatalog: [] },
      save: async () => {}, onMigrate: () => {} }) ?? null)
      .find((n) => n.props?.['data-pill'] === '1')?.props?.checked === false, '');

  // 再打开 → 标记被删掉，药丸回来
  pillFlag.set(false);
  check('重新打开会把 localStorage 里的标记删掉，不是写 0',
    memStore.has('stock-desk.pill.hidden') === false, String(memStore.get('stock-desk.pill.hidden')));
  check('打开后药丸又能渲染出来', (strings(Pill?.() ?? null)).length > 0);
  check('设置页说明了关掉后回哪里打开', /重新打开/.test(strings(Settings?.({ config: { ui: {}, pill: {} },
    info: { indexCatalog: [] }, save: async () => {}, onMigrate: () => {} }) ?? null).join('|')), '');
}

// ---- 药丸被拖到屏幕外：必须能拉回来 ------------------------------------------
{
  const clamped = clampPillPos({ x: 5000, y: 5000 }, 1200, 800);
  check('屏幕外的坐标会被夹回可视区', Boolean(clamped) && clamped.x <= 1140 && clamped.y <= 760,
    JSON.stringify(clamped));
  const neg = clampPillPos({ x: -50, y: -50 }, 1200, 800);
  check('负坐标夹到 0', Boolean(neg) && neg.x === 0 && neg.y === 0, JSON.stringify(neg));
  check('没有存过位置时返回 null（用默认右下角）', clampPillPos(null, 1200, 800) === null);
  check('坐标不是数字时返回 null', clampPillPos({ x: 'abc', y: 1 }, 1200, 800) === null);
  const resetBtn = collectEls(Settings?.({ config: { ui: {}, pill: {} }, info: { indexCatalog: [] },
    save: async () => {}, onMigrate: () => {} }) ?? null)
    .find((n) => n.props?.['data-pill-reset'] === '1');
  check('设置页有一个「药丸回到默认位置」按钮', Boolean(resetBtn));
}

// ---- 自选表的默认排序：持有的在前 -------------------------------------------
// 打开表的时候用户第一眼要的是自己买了的那几只，不是「加进自选的先后顺序」。
// 可判定的三条：持有行在不在最前、未持有的行是否还按原来的自选顺序、
// 表头有没有如实标出「当前正按持有排序」。
{
  if (globalThis.__mountLive) {
    const tKey = `${todayKey().replace(/-/g, '')}101500`;
    const mkRow = (i, held) => ({
      code: `sz${String(i).padStart(6, '0')}`, name: `默认${String(i).padStart(2, '0')}`,
      kind: 'stock', time: tKey,
      fields: { price: 10, prevClose: 10, changePct: 0 },
    });
    const rows = [mkRow(1), mkRow(2), mkRow(3), mkRow(4)];
    const m = await globalThis.__mountLive(entry, 'QuoteTable', {
      list: rows, watch: true, onPick: () => {},
      // 只有第 3 只是持有的
      config: { positions: { sz000003: { held: true } }, alerts: {} },
      editingCode: null, draft: null,
    });
    const names = () => m.all((n) => n.props?.className === 'skd-name skd-name-btn')
      .map((n) => texts(n).join(''));
    check('默认把持有的那只排到第一行', (names()[0] ?? '').includes('默认03'), names().join('|'));
    check('未持有的行保持原来的自选顺序，没有被打乱',
      names().map((s) => s.slice(0, 4)).join('|') === '默认03|默认01|默认02|默认04', names().join('|'));
    const thHeld = m.all((n) => n.props?.['data-key'] === 'held')[0];
    check('持有列表头默认就标着 ▼（表的顺序确实是由它决定的）',
      Boolean(thHeld) && texts(thHeld).join('').includes('▼'), texts(thHeld ?? {}).join(''));
    await m.click(thHeld);
    check('点一下持有表头：翻成未持有的在前', (names()[0] ?? '').includes('默认01'), names().join('|'));
    check('翻面后持有的那只排在最后', (names()[3] ?? '').includes('默认03'), names().join('|'));
  } else {
    console.log('  SKIP  默认按持有排序的用例（没有 mountLive 运行时）');
  }
}

// ---- 自选表的均价三列 -------------------------------------------------------
// 日均价来自实时报价（avgPrice），周/月要按日 K 聚合后再补进来。可判定的四条：
// 值取对了没有、ETF 保不保留 3 位小数、没数据时是不是「—」、能不能按它排序。
{
  if (globalThis.__mountLive) {
    const tdKey0 = `${todayKey().replace(/-/g, '')}101500`;
    const mk = (i, avgPrice, kind = 'stock') => ({
      code: `sh60000${i}`, name: `均价0${i}`, kind, time: tdKey0,
      fields: { price: 10, prevClose: 10, changePct: 0, avgPrice },
    });
    const four = [mk(1, 9.5), mk(2, 10.5), mk(3, null), mk(4, 0.891, 'ETF')];
    const oldFetch = globalThis.fetch;
    const seenUrls = [];
    globalThis.fetch = async (url) => {
      seenUrls.push(String(url));
      return {
        ok: true,
        json: async () => ({
          ok: true,
          data: String(url).includes('/avg')
            ? {
              avgs: {
                sh600001: { week: 9.8, month: 9.9 },
                sh600002: { week: 10.2, month: 10.4 },
                sh600004: { week: 0.893, month: 0.887 },
              },
            }
            : {},
        }),
      };
    };
    const m = await globalThis.__mountLive(entry, 'QuoteTable', {
      list: four, watch: true, onPick: () => {},
      config: { positions: {}, alerts: {} }, editingCode: null, draft: null,
    });
    globalThis.fetch = oldFetch;

    // 只取字符串子节点：texts() 会把 props.title 也算进来，而这三个格子的 title 正好是口径说明
    const cellText = (n) => (Array.isArray(n) ? n.map(cellText).join('')
      : (typeof n === 'string' ? n : (n?.children ?? []).map(cellText).join('')));
    const tds = (name) => {
      const tr = m.all((n) => n.type === 'tr').find((r) => texts(r).join('').includes(name));
      return tr ? (tr.children ?? []).filter((c) => c && c.type === 'td').map(cellText) : [];
    };
    // 列序：名称 / 持有 / 现价 / 涨跌 / 日均价 / 周均价 / 月均价 / …
    check('日均价取的是实时报价的 avgPrice', tds('均价01')[4] === '9.50', JSON.stringify(tds('均价01')));
    check('周/月均价来自 /avg', tds('均价01')[5] === '9.80' && tds('均价01')[6] === '9.90',
      JSON.stringify(tds('均价01')));
    check('/avg 一次把整张表的代码都带上（翻页不用重取）',
      seenUrls.some((u) => decodeURIComponent(u).includes('/avg?codes=sh600001,sh600002,sh600003,sh600004')),
      seenUrls.filter((u) => u.includes('/avg')).join(' | '));
    check('ETF 的均价保留 3 位小数，不被四舍五入成 0.89',
      tds('均价04')[4] === '0.891' && tds('均价04')[5] === '0.893', JSON.stringify(tds('均价04')));
    check('没有均价的股票：日列为空（CSS 补「—」）、周/月直接写「—」',
      tds('均价03')[4] === '' && tds('均价03')[5] === '—' && tds('均价03')[6] === '—',
      JSON.stringify(tds('均价03')));
    check('补完均价的那次定时刷新是 60 秒', intervals.some((t) => t.ms === 60000),
      intervals.map((t) => t.ms).join(','));

    // 点周均价表头：降序，10.20 在前；没有数据的那只垫底
    const thWeek = m.all((n) => n.props?.['data-key'] === 'avgWeek')[0];
    check('周均价表头是个能点的按钮', Boolean(thWeek));
    await m.click(thWeek);
    const order = m.all((n) => n.props?.className === 'skd-name skd-name-btn').map((n) => texts(n).join(''));
    check('按周均价降序：10.20 的在最前', (order[0] ?? '').includes('均价02'), order.join('|'));
    check('按周均价降序：没有均价的那只排在最后',
      (order[order.length - 1] ?? '').includes('均价03'), order.join('|'));
  } else {
    console.log('  SKIP  均价三列的交互用例（没有 mountLive 运行时）');
  }
}

// ---- 自选表的所属板块 -------------------------------------------------------
// 标签只写行业名（宽度有限），地域与概念进 title。可判定的四条：
// 行业有没有画出来、title 里有没有地域和概念、ETF 会不会凭空长出一个板块、
// 以及整张表的代码是不是一次带齐（不是逐只发请求）。
{
  if (globalThis.__mountLive) {
    const tKey = `${todayKey().replace(/-/g, '')}101500`;
    const mk = (code, name, kind = 'stock') => ({
      code, name, kind, time: tKey,
      fields: { price: 10, prevClose: 10, changePct: 0 },
    });
    const three = [mk('sh600001', '板块01'), mk('sz000002', '板块02'), mk('sh510500', '板块03', 'ETF')];
    const oldFetch = globalThis.fetch;
    const seenUrls = [];
    globalThis.fetch = async (url) => {
      seenUrls.push(String(url));
      return {
        ok: true,
        json: async () => ({
          ok: true,
          data: String(url).includes('/sectors')
            ? {
              sectors: {
                sh600001: { industry: '乘用车', area: '重庆板块', concepts: ['华为汽车', '汽车整车'] },
                sz000002: { industry: '影视院线', area: '北京板块', concepts: [] },
                sh510500: { industry: null, area: null, concepts: [] },
              },
            }
            : {},
        }),
      };
    };
    const m = await globalThis.__mountLive(entry, 'QuoteTable', {
      list: three, watch: true, onPick: () => {},
      config: { positions: {}, alerts: {} }, editingCode: null, draft: null,
    });
    globalThis.fetch = oldFetch;

    // .skd-sector 在树里按行出现，顺序与列表一致；ETF 那只根本不产生节点
    // 只数子节点里的字符串：texts() 会把 props.title 也算进来，而 title 正是口径说明
    const onlyText = (n) => (typeof n === 'string' ? n : (Array.isArray(n) ? n.map(onlyText).join('')
      : (n?.children ?? []).map(onlyText).join('')));
    const tags = m.all((n) => n.props?.className === 'skd-sector');
    check('只有填了行业的两只画了板块标签（ETF 不占位）', tags.length === 2,
      `${tags.length} 个：${tags.map(onlyText).join(',')}`);
    const tag01 = tags[0];
    const tag02 = tags[1];
    check('名称后面标出了所属板块（行业名）', onlyText(tag01) === '乘用车', onlyText(tag01));
    check('板块标签的悬停说明里有地域和概念',
      /重庆板块/.test(tag01?.props?.title ?? '') && /华为汽车/.test(tag01?.props?.title ?? ''),
      tag01?.props?.title ?? '(无 title)');
    check('只有行业没有概念时，title 里不出现空的「概念：」',
      !/概念/.test(tag02?.props?.title ?? ''), tag02?.props?.title ?? '(无 title)');
    check('/sectors 一次把整张表的代码都带上',
      seenUrls.some((u) => decodeURIComponent(u).includes('/sectors?codes=sh600001,sz000002,sh510500')),
      seenUrls.filter((u) => u.includes('/sectors')).join(' | '));

    // 纯函数：三样都缺时不返回空串，而是回落到「这是什么」的说明
    check('sectorHint 对空数据回落到说明文字，不返回空串',
      typeof sectorHint({}) === 'string' && sectorHint({}).length > 0, sectorHint({}));
  } else {
    console.log('  SKIP  所属板块的用例（没有 mountLive 运行时）');
  }
}

// ---- 药丸展开成操作栏：持有股 + 换指数 ------------------------------------------
// 药丸原来只有「拖到哪」这一个动作。加了点击展开之后，两个手势共用同一条 pointer 序列，
// 最容易错的地方是「拖完顺手弹出面板」和「面板里的合计多算/少算一只」——
// 这两样在浏览器里都要点好几次才看得出来，所以逻辑抽成纯函数先钉死。
{
  // 按下 → 抬起：位移小算点击，位移大算拖动，按久了算长按（长按松手不该弹面板）
  check('药丸：原地按一下算点击', isPillClick({ x: 100, y: 100, t: 1000 }, { x: 102, y: 99, t: 1200 }) === true, '');
  check('药丸：挪了 30px 算拖动，不弹面板',
    isPillClick({ x: 100, y: 100, t: 1000 }, { x: 130, y: 100, t: 1200 }) === false, '');
  check('药丸：按住 2 秒再松手算长按，不弹面板',
    isPillClick({ x: 100, y: 100, t: 1000 }, { x: 100, y: 100, t: 3000 }) === false, '');
  check('药丸：没有按下记录时不算点击', isPillClick(null, { x: 1, y: 1, t: 1 }) === false, '');

  const CAT = [{ code: 'sh000001' }, { code: 'sz399001' }, { code: 'sz399006' }];
  check('药丸：› 切到下一个指数', nextIndexCode(CAT, 'sh000001', 1) === 'sz399001', nextIndexCode(CAT, 'sh000001', 1));
  check('药丸：‹ 切到上一个指数', nextIndexCode(CAT, 'sz399001', -1) === 'sh000001', nextIndexCode(CAT, 'sz399001', -1));
  // 两头循环：在最后一个上继续往后要回到第一个，不能卡住
  check('药丸：最后一个往后循环回第一个', nextIndexCode(CAT, 'sz399006', 1) === 'sh000001', nextIndexCode(CAT, 'sz399006', 1));
  check('药丸：第一个往前循环到最后一个', nextIndexCode(CAT, 'sh000001', -1) === 'sz399006', nextIndexCode(CAT, 'sh000001', -1));
  check('药丸：当前指数不在目录里就落到第一个（不是第二个）',
    nextIndexCode(CAT, 'sh999999', 1) === 'sh000001', nextIndexCode(CAT, 'sh999999', 1));
  check('药丸：目录为空时返回 null，不抛错', nextIndexCode([], 'sh000001', 1) === null, '');

  // 持仓：贵州茅台 + 半导体 ETF 勾了持有；儒意电影没勾；
  // sz002600 勾了持有但不在自选表里 —— 没有行情可取，只能计数提示
  const POS = {
    sh600519: { held: true, cost: 1300, shares: 100 },
    sz159558: { held: true, cost: 0.9, shares: 1000 },
    sz002739: { held: false },
    sz002600: { held: true },
  };
  const ITEMS = [
    { code: 'sh600519', name: '贵州茅台', kind: 'stock', fields: { price: 1324.52, prevClose: 1300, changePct: 1.89 } },
    { code: 'sz159558', name: '半导体设备ETF易方达', kind: 'ETF', fields: { price: 0.891, prevClose: 0.88, changePct: 1.25 } },
    { code: 'sz002739', name: '儒意电影', kind: 'stock', fields: { price: 8.3, prevClose: 8.39, changePct: -1.07 } },
  ];
  const held = heldRows(ITEMS, POS, '2026-10-20');
  check('药丸：只把勾了「持有」的票列出来', held.rows.length === 2, held.rows.map((r) => r.q.name).join(','));
  check('药丸：没勾持有的票不列（儒意电影）',
    !held.rows.some((r) => r.q.code === 'sz002739'), held.rows.map((r) => r.q.code).join(','));
  check('药丸：当日盈亏按昨收算', Math.abs(held.rows[0].todayPnl - 2452) < 1e-9, String(held.rows[0].todayPnl));
  check('药丸：持有但不在自选的票单独计数', held.missing === 1, String(held.missing));
  check('药丸：没有持仓配置时既不列行也不报错',
    heldRows(ITEMS, undefined, '2026-10-20').rows.length === 0 && heldRows(ITEMS, undefined, '2026-10-20').missing === 0, '');

  // 面板朝哪边弹：拖到屏幕上方要往下弹，否则被切掉一截
  check('药丸：在屏幕上半区时面板往下弹', pillAnchor({ top: 100, left: 100, width: 200 }, 1400).vertical === 'down', '');
  check('药丸：在屏幕下半区时面板往上弹', pillAnchor({ top: 700, left: 100, width: 200 }, 1400).vertical === 'up', '');
  check('药丸：在左半边时面板左对齐', pillAnchor({ top: 700, left: 100, width: 200 }, 1400).align === 'left', '');
  check('药丸：在右半边时面板右对齐', pillAnchor({ top: 700, left: 1000, width: 200 }, 1400).align === 'right', '');
  check('药丸：没量到位置时给默认的「上 + 右」', JSON.stringify(pillAnchor(null, 1400)) === '{"vertical":"up","align":"right"}', '');

  // 滑动换指数：往左滑 = 下一个。竖着划要当没发生，否则想滚页面会被换掉指数
  check('药丸：往左滑是下一个指数', swipeStep(-60, 4) === 1, String(swipeStep(-60, 4)));
  check('药丸：往右滑是上一个指数', swipeStep(60, -4) === -1, String(swipeStep(60, -4)));
  check('药丸：竖着划不算滑动', swipeStep(10, -80) === 0, String(swipeStep(10, -80)));
  check('药丸：斜着划但横向不占主导也不算', swipeStep(-40, 50) === 0, String(swipeStep(-40, 50)));
  check('药丸：位移太小的轻点不算滑动', swipeStep(-8, 2) === 0, String(swipeStep(-8, 2)));
  check('药丸：取到非数字位移时按没发生处理', swipeStep(undefined, 0) === 0, String(swipeStep(undefined, 0)));
}

const mountPill = globalThis.__mountLive;
if (mountPill && PillView) {
  // 行情时间必须是「今天」：pnlOf 把非今日的行情判为 stale，当日盈亏一律算不出来，
  // 而这个用例正是在验当日盈亏与合计。写死日期的话到了第二天就会整组成对失败（原本就踩过）
  const PILL_TD = `${todayKey().replace(/-/g, '')}140000`;
  const PILL_DATA = {
    at: 1792392256809,
    indexCatalog: [
      { code: 'sh000001', name: '上证指数' },
      { code: 'sz399001', name: '深证成指' },
      { code: 'sz399006', name: '创业板指' },
    ],
    parts: {
      indices: {
        items: [
          { code: 'sh000001', name: '上证指数', fields: { price: 3734.33, changePct: 0.49 } },
          { code: 'sz399001', name: '深证成指', fields: { price: 11805.2, changePct: -0.31 } },
        ],
      },
      watchlist: {
        items: [
          { code: 'sh600519', name: '贵州茅台', kind: 'stock', time: PILL_TD,
            fields: { price: 1324.52, prevClose: 1300, changePct: 1.89 } },
          { code: 'sz159558', name: '半导体设备ETF易方达', kind: 'ETF', time: PILL_TD,
            fields: { price: 0.891, prevClose: 0.88, changePct: 1.25 } },
          { code: 'sz002739', name: '儒意电影', kind: 'stock', time: PILL_TD,
            fields: { price: 8.3, prevClose: 8.39, changePct: -1.07 } },
        ],
      },
    },
    config: {
      pill: { indexCode: 'sh000001' },
      positions: {
        sh600519: { held: true, cost: 1300, shares: 100 },
        sz159558: { held: true, cost: 0.9, shares: 1000 },
        sz002739: { held: false },
        sz002600: { held: true },
      },
    },
  };

  // 收起时不画面板：否则药丸会一直占着一整块地方，挡住页面
  const shut = await mountPill(entry, 'PillView', { data: PILL_DATA, code: 'sh000001', open: false, onStep() {}, onHide() {} });
  check('药丸收起时不画面板', shut.all((n) => n.props?.className === 'skd-pillcard').length === 0, '');
  check('药丸收起时仍然显示指数名与点位',
    strings(shut.tree).includes('上证指数') && strings(shut.tree).some((t) => t.includes('3734.33')), '');

  const steps = [];
  const m = await mountPill(entry, 'PillView', {
    data: PILL_DATA, code: 'sh000001', open: true, anchor: { vertical: 'down', align: 'left' },
    onStep: (d) => steps.push(d), onHide() {},
  });
  const card = m.all((n) => String(n.props?.className ?? '').startsWith('skd-pillcard'));
  check('药丸展开后画出面板', card.length === 1, String(card.length));
  check('药丸面板的位置由 pillAnchor 决定（往下、左对齐）',
    String(card[0]?.props?.className).includes('skd-pillcard-down')
    && String(card[0].props.className).includes('skd-pillcard-left'),
    String(card[0]?.props?.className));
  const rowEls = m.all((n) => n.props?.className === 'skd-pc-row');
  check('面板里只列两只持有的票', rowEls.length === 2, String(rowEls.length));
  // 列名：四个数字不标列名的话，最后一个（今日盈亏）会被当成涨跌额或市值。
  // 它和明细行共用同一套 grid，所以单元格类名必须一致，否则四列对不齐。
  const thEl = m.all((n) => n.props?.className === 'skd-pc-row skd-pc-th');
  check('面板里有列名行', thEl.length === 1, String(thEl.length));
  const thCells = thEl[0]?.children ?? [];
  const thText = thCells.map((c) => String(c?.children?.[0] ?? ''));
  check('列名是「名称 / 现价 / 涨跌 / 今日盈亏」',
    JSON.stringify(thText) === '["名称","现价","涨跌","今日盈亏"]', JSON.stringify(thText));
  check('列名的四列类名和明细行完全一致（否则网格对不齐）',
    JSON.stringify(thCells.map((c) => c?.props?.className))
      === JSON.stringify(['skd-pc-rn', 'skd-pc-rp', 'skd-pc-rc', 'skd-pc-rt']),
    JSON.stringify(thCells.map((c) => c?.props?.className)));
  const cardText = strings(card[0] ?? {}).join('|');
  check('面板里有持有的票名', cardText.includes('贵州茅台') && cardText.includes('半导体设备ETF'), cardText.slice(0, 80));
  // 左右切换：默认落在「持有」，自选要切换才出现 —— 上下两段堆着会被自选顶出屏幕
  const tabs = m.all((n) => String(n.props?.className ?? '') === 'skd-pc-tab');
  check('面板里有「持有 / 自选」两个切换页签', tabs.length === 2,
    JSON.stringify(tabs.map((t) => String(t.children?.[0] ?? ''))));
  check('页签上带只数', tabs.map((t) => String(t.children?.[0] ?? '')).some((x) => /持有\s*2/.test(x))
    && tabs.map((t) => String(t.children?.[0] ?? '')).some((x) => /自选\s*1/.test(x)),
    JSON.stringify(tabs.map((t) => String(t.children?.[0] ?? ''))));
  check('默认停在「持有」，未持有的自选票不出现在这一页',
    !cardText.includes('儒意电影'), cardText.slice(0, 100));

  // 切到「自选」：只剩没持有的票，持有票不重复出现
  const watchTab = tabs.find((t) => t.props?.['data-tab'] === 'watch');
  await m.click(watchTab);
  const afterSwitch = strings(m.tree).join('|');
  check('切到「自选」后列出未持有的票', afterSwitch.includes('儒意电影'), afterSwitch.slice(0, 100));
  check('切到「自选」后不再显示持有票（同票两处=看着像两笔仓位）',
    !afterSwitch.includes('贵州茅台'), afterSwitch.slice(0, 100));
  check('切到「自选」后是三次列，没有今日盈亏列',
    m.all((n) => String(n.props?.className ?? '') === 'skd-pc-row skd-pc-wrow').length >= 1,
    '');

  // 自选可能几十只：全铺开会把面板顶到屏幕外，所以只列前 12 只，其余用一句话收口
  {
    const items = [
      { code: 'sh600519', name: '贵州茅台', kind: 'stock', time: PILL_TD, fields: { price: 1324.52, changePct: 1.89 } },
      ...Array.from({ length: 15 }, (_, i) => ({
        code: `sz00000${i}`, name: `观察${i}`, kind: 'stock', time: PILL_TD,
        fields: { price: 10 + i, changePct: i % 2 ? 1 : -1 },
      })),
    ];
    const many = {
      ...PILL_DATA,
      parts: { ...PILL_DATA.parts, watchlist: { items } },
      config: { pill: {}, positions: { sh600519: { held: true, cost: 1300, shares: 100 } } },
    };
    const m3 = await mountPill(entry, 'PillView', { data: many, code: 'sh000001', open: true, onStep() {}, onHide() {} });
    // 先切到自选页签：默认在「持有」
    const wtab = m3.all((n) => n.props?.['data-tab'] === 'watch')[0];
    await m3.click(wtab);
    const wrows = m3.all((n) => n.props?.className === 'skd-pc-row skd-pc-wrow')
      .filter((n) => String(n.props?.className).indexOf('skd-pc-th') < 0).length;
    const txt3 = strings(m3.tree).join('|');
    check('自选页签最多列 12 只，其余用一句话收口', wrows === 12 && txt3.includes('还有 3 只'),
      `${wrows} 行 / ${txt3.includes('还有 3 只')}`);
  }
  check('面板里的 ETF 价格保留 3 位小数', cardText.includes('0.891'), '');
  check('面板里每只票给了当日盈亏', cardText.includes('+2,452.00') && cardText.includes('+11.00'), '');
  check('面板给了持有合计', cardText.includes('+2,463.00'), '');
  check('面板说明了还有几只持有不在自选', /1\s*只不在自选/.test(cardText), cardText.slice(-40));
  check('面板里的大盘和药丸是同一个指数（上证指数）',
    cardText.includes('上证指数') && strings(m.tree).filter((t) => t === '上证指数').length >= 2, '');

  // 箭头：点 ‹ 传 -1、点 › 传 +1。传错方向的话用户会觉得「左右反了」
  const prevBtn = m.all((n) => n.props?.['data-role'] === 'prev')[0];
  const nextBtn = m.all((n) => n.props?.['data-role'] === 'next')[0];
  await m.click(prevBtn);
  await m.click(nextBtn);
  check('面板的两个箭头各自把方向传出去', JSON.stringify(steps) === '[-1,1]', JSON.stringify(steps));

  // 滑动：面板头部右滑 60px 切到上一个。桩件不走 React 的事件系统，
  // 所以直接调那两个 props —— 但它验的正是「位移算出来的方向对不对」
  const idx = m.all((n) => n.props?.className === 'skd-pc-idx')[0];
  const fakeTarget = { dataset: {} };
  idx.props.onPointerDown({ currentTarget: fakeTarget, clientX: 200, clientY: 50 });
  idx.props.onPointerUp({ currentTarget: fakeTarget, clientX: 260, clientY: 52 });
  check('面板头部滑动也能换指数（右滑 = 上一个）',
    JSON.stringify(steps) === '[-1,1,-1]', JSON.stringify(steps));

  // 换到深证成指：面板与药丸要一起跟着变，不能只变一半
  const m2 = await mountPill(entry, 'PillView', {
    data: PILL_DATA, code: 'sz399001', open: true, anchor: { vertical: 'up', align: 'right' },
    onStep() {}, onHide() {},
  });
  const t2 = strings(m2.tree);
  check('换指数后药丸和面板都显示新指数', t2.filter((s) => s === '深证成指').length >= 2, t2.join('|').slice(0, 60));
  check('换指数后点位与涨跌幅也换成新指数的',
    t2.some((s) => s.includes('11805.20')) && t2.some((s) => s.includes('-0.31')), t2.join('|').slice(0, 80));

  // 一只都没勾持有：要给一句话说清怎么让它有内容，而不是一个空白面板
  const empty = await mountPill(entry, 'PillView', {
    data: { ...PILL_DATA, config: { ...PILL_DATA.config, positions: {} } },
    code: 'sh000001', open: true, onStep() {}, onHide() {},
  });
  const emptyText = strings(empty.tree).join('|');
  check('一只持有都没有时给出提示而不是空面板',
    empty.all((n) => n.props?.className === 'skd-pc-empty').length === 1 && /勾/.test(emptyText), emptyText.slice(0, 60));
  check('一只持有都没有时不画合计行', empty.all((n) => n.props?.className === 'skd-pc-sum').length === 0, '');
} else {
  console.log('  SKIP  药丸操作栏的用例（没有 mountLive 运行时）');
}

// ---- 「能不能加仓」块：三层信息，逐层断言 -------------------------------------
// 第一版把两张表直接摊给用户，反馈是「这我看不懂」。现在分三层：
//   1 结论 + 一句理由（默认）
//   2 四条门槛（展开）
//   3 原始表（再展开）
// 这三层都要能被机器判定，否则「默认太啰嗦」和「展开后还是看不懂」都会反复出现。
if (globalThis.__mountLive) {
  const ANA = {
    plan: {
      ok: false,
      addZone: null,
      stop: null,
      target: null,
      addWhy: ['edge'],
      four: { edge: false, pos: true, trigger: true, ratio: true },
      detail: {
        pos: { id: 'S.lo20', price: 7.95, distAtr: -1.4, distPct: -4.33, note: 'S.lo20 7.95' },
        trigger: { ok: true, note: '今天的触发条件成立' },
        ratio: { value: 2.53, need: 2, note: '达到门槛' },
      },
    },
    hold: { state: 'hold', close: 8.31, stop: 7.69, stopId: 'S.lo20', ma10: 8.3, ma20: 8.38, cost: 8.545, floatPct: -2.75, inProfit: false },
    partialDay: false,
    settings: { trailMode: 'profit', stopBase: 'cost' },
    unlock: [{ gate: 'edge', need: 'day', candidates: ['C1'], note: '日线口径下历史上是正边缘的形态：C1' }],
    primary: 'C2',
    primaryPeriod: 'day',
    edgeRow: { id: 'C2.1d', cond: 'C2', horizon: 1, n: 83, up: 39, upPct: 39, ci: [29, 49], base: 47, judge: 'none' },
    rows: [
      { id: 'C1.1d', cond: 'C1', horizon: 1, period: 'day', era: null, upPct: 64, n: 42, ci: [49, 77], base: 47, judge: 'pos' },
      { id: 'C2.1d', cond: 'C2', horizon: 1, period: 'day', era: null, upPct: 39, n: 83, ci: [29, 49], base: 47, judge: 'none' },
      { id: 'C3.10d', cond: 'C3', horizon: 10, period: 'day', era: null, upPct: 31, n: 29, ci: [17, 49], base: 43, judge: 'neg' },
      { id: 'C2.3d', cond: 'C2', horizon: 3, period: 'day', era: null, upPct: 40, n: 48, median: -0.78, ci: [27, 54], base: 45, judge: 'none' },
      { id: 'C2.5d', cond: 'C2', horizon: 5, period: 'day', era: null, upPct: 51, n: 39, median: 0.72, ci: [36, 66], base: 45, judge: 'none' },
    ],
    levels: {
      items: [
        { id: 'S.lo20', price: 7.95, side: 'support', distPct: -4.33 },
        { id: 'S.lo60', price: 7.95, side: 'support', distPct: -4.33 },
        { id: 'R.ma20', price: 8.38, side: 'resistance', distPct: 0.84 },
        { id: 'P.cost', price: 8.55, side: 'resistance', distPct: 2.89, personal: true },
      ],
    },
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: ANA }) });
  const txt = (m) => JSON.stringify(m.tree);
  const btnByText = (m, label) => m.all((n) => n.type === 'button'
    && JSON.stringify(n.children ?? n.props?.children ?? '').includes(label))[0];
  try {
    // 盘中提醒：同一份 payload 把 partialDay 打开，必须多出一条提醒，且不改变结论
    {
      const realFetch2 = globalThis.fetch;
      globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: { ...ANA, partialDay: true } }) });
      try {
        const mi = await globalThis.__mountLive(entry, 'CanAdd', { code: 'sz002739', autoOpen: false });
        const ti = JSON.stringify(mi.tree);
        check('盘中：给出「今天这根还没走完」的提醒', ti.includes('还没走完'));
        check('盘中：说清量比会偏低、结论以收盘为准', ti.includes('量比按已成交量算') && ti.includes('收盘后为准'));
        // 卡片标题从「能不能加仓」改成「今天该做什么」，徽标也改成动作 + 份量
    check('盘中：提醒不改变「今天先不加」的结论', ti.includes('今天：先不加'));
      } finally { globalThis.fetch = realFetch2; }
    }

    const m1 = await globalThis.__mountLive(entry, 'CanAdd', { code: 'sz002739', autoOpen: false });
    const t1 = txt(m1);
    check('今天该做什么：默认给动作（先不加）', t1.includes('今天：先不加'));
    check('能不能加仓：默认把「今天命中什么」翻成人话', t1.includes('缩量回踩') && t1.includes('贴着 20 日均线'));
    check('能不能加仓：默认给一句「为什么」，带样本数与对比',
      t1.includes('出现过') && t1.includes('83') && t1.includes('47%'));
    check('能不能加仓：默认不出表、也不出四条门槛', !t1.includes('历史形态频率') && !t1.includes('四条门槛'));
    check('收盘后不显示盘中提醒', !t1.includes('还没走完'));
    check('面板写明当前用的是哪套口径', t1.includes('当前口径') && t1.includes('移动止盈只管浮盈'));
    check('拿着还是走：默认就给出结论（拿着不动）', t1.includes('拿着还是走') && t1.includes('拿着不动'));
    check('拿着还是走：给出触发条件（跌破 7.69 才走）', t1.includes('7.69'));
    check('拿着还是走：带上你的成本与浮亏', t1.includes('8.5') && t1.includes('浮亏') && t1.includes('2.75'));

    const m2 = await globalThis.__mountLive(entry, 'CanAdd', { code: 'sz002739', autoOpen: true });
    const t2 = txt(m2);
    check('能不能加仓：展开后有四条门槛', t2.includes('四条门槛') && t2.includes('形态有优势') && t2.includes('价位够低'));
    check('能不能加仓：门槛逐条给 ✓/✗', (t2.match(/✓|✗/g) ?? []).length >= 4);
    check('能不能加仓：门槛给的是人话而不是代号', !t2.includes('S.lo20') || t2.includes('比现价低'));
    check('能不能加仓：展开时仍不出原始表', !t2.includes('历史形态频率'));
    check('能不能加仓：展开后说清「什么条件下才能加」', t2.includes('什么条件下才能加') && t2.includes('C1'));
    check('能不能加仓：解锁条件附带「其余三条要重算」的警告', t2.includes('重新算'));
    check('能不能加仓：给历史路径而不是「再拿几天」的建议',
      t2.includes('中位涨跌幅') && t2.includes('不是') );

    const m3 = m2;
    const rawBtn = btnByText(m3, '看全部数据');
    check('能不能加仓：有「看全部数据」这一层入口', Boolean(rawBtn));
    if (rawBtn) {
      await m3.click(rawBtn);
      const t3 = txt(m3);
      check('能不能加仓：再展开才出历史形态频率表', t3.includes('历史形态频率'));
      // 柱状图：图回答「比基准高多少」，表回答「样本多少、区间多宽」
      const barRows = m3.all((n) => String(n.props?.className ?? '') === 'skd-bar-row');
      check('频率图：每条命中形态一根柱', barRows.length >= 1, String(barRows.length));
      check('频率图：每根柱都画了基准竖线',
        barRows.every((r) => collectEls(r, []).some((c) => String(c.props?.className ?? '') === 'skd-bar-base')),
        String(barRows.length));
      check('频率图：优势形态的柱子有 data-judge 标记',
        barRows.some((r) => r.props?.['data-judge'] === 'pos' || r.props?.['data-judge'] === 'neg'),
        JSON.stringify(barRows.map((r) => r.props?.['data-judge'])));
      check('频率图：注明柱与竖线各代表什么', t3.includes('柱长') && t3.includes('基准'), '');
      check('能不能加仓：表头用「形态」而不是 id', t3.includes('形态') && t3.includes('结论'));
      check('能不能加仓：表里带区间与样本量', t3.includes('49~77%') && t3.includes('83'));
      check('能不能加仓：位置表按「现价下方 / 上方」分组',
        t3.includes('现价下方') && t3.includes('现价上方'));
      check('能不能加仓：位置表只说大白话，不出现 S./R./P. 代号',
        !/S\.(lo|ma|atr|vp)/.test(t3) && !/R\.(hi|ma|vp)/.test(t3) && !t3.includes('P.cost'));
      check('能不能加仓：成本价写成「你的成本价」',
        t3.includes('你的成本价') && t3.includes('8.55'));
      check('能不能加仓：成本价单独一行，写明「买入价，不是市场位置」',
        t3.includes('买入价，不是市场位置'));
      check('能不能加仓：成本价没有被塞进支撑/压力（那一列已取消）',
        !t3.includes('压力'));
      check('能不能加仓：同一价位的两条依据合并成一行',
        t3.includes('20 交易日最低、60 交易日最低'));
      check('能不能加仓：表头用「样本次数 / 涨的概率 / 随便哪天买」这类白词',
        t3.includes('样本次数') && t3.includes('涨的概率') && t3.includes('随便哪天买'));
      check('能不能加仓：原始表最后才给免责句', t3.includes('历史频率不等于未来概率'));
    }
  } finally {
    globalThis.fetch = realFetch;
  }
}
// ---- 静态规则：hook 必须在组件内第一个 return 之前 ---------------------------
// 这条规则以前只写在注释里，于是 LimitGrid 把它违反了很久没人发现：
// 「数据没回来」时调 6 个 hook、「数据回来」后调 7 个，React 抛 #310。
// 症状是「第一次点行情台必崩、切走再点回来正常」，六轮排查都以为是环境问题。
//
// 关键点：组件级 return 有两种写法 —— 行首 `return`，以及 `if (...) return ...` 一行式。
// 只按行首 return 扫会漏掉后者，这正是当时漏网的原因。
{
  const src = readFileSync(join(ROOT, 'client.js'), 'utf8');
  const lines = src.split('\n');
  const comps = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^ {4}function\s+([A-Za-z0-9_]+)\s*\(/);
    if (m) comps.push({ name: m[1], start: i, end: lines.length });
  }
  for (let k = 0; k < comps.length - 1; k++) comps[k].end = comps[k + 1].start;
  const RH = /^\s{6}(?:if\s*\(.*\)\s*|else\s+)?return\b/;
  const HOOK = /^\s{6}.*React\.use[A-Z]/;
  const bad = [];
  for (const c of comps) {
    const hooks = [];
    const rets = [];
    for (let i = c.start; i < c.end; i++) {
      if (HOOK.test(lines[i])) hooks.push(i);
      if (RH.test(lines[i])) rets.push(i);
    }
    if (hooks.length === 0) continue;
    const lastHook = hooks[hooks.length - 1];
    if (rets.some((r) => r < lastHook)) bad.push(`${c.name}@L${c.start + 1}`);
  }
  check('每个组件内所有 hook 都在第一个 return 之前（含 if(...) return 写法）',
    bad.length === 0, bad.join(', '));
}

// ---- 面板离开再回来：视图状态要接上 -----------------------------------------
// 用户的原话：「从行情台点到我们的会话后，再回到行情台，他感觉就刷新了，
// 没有保持我离开时的样子」。行情台是 main 槽位里的一个面板，点进会话时宿主把
// DeskPage 整个卸载重建（不是 display:none 藏起来），凡是放在 useState 里的
// 视图状态都会复位。所以这些状态必须活在模块作用域，滚动位置必须逐帧还原 ——
// 内容是自选表/详情/K 线一段段异步长出来的，挂载第一帧页面还很短，设一次留不住。
{
  check('离开时的视图状态放在模块作用域（放回 useState 就会被卸载重建复位）',
    /const viewMemo = \{[\s\S]{0,180}?\};/.test(SRC) && /scrollTop: 0/.test(SRC),
    `viewMemo=${/const viewMemo = \{/.test(SRC)}`);
  const seeded = ['tab', 'sel', 'focusAna', 'idxPeek', 'sort', 'watchPage', 'klinePeriod']
    .filter((k) => new RegExp(`React\\.useState\\(viewMemo\\.${k}\\)`).test(SRC));
  check('标签页/选中的票/分析展开/指数展开/排序/K线周期 六项都从 viewMemo 起步',
    seeded.length === 6, `起步项：${seeded.join(',') || '无'}`);
  check('滚动位置在 onScroll 里实时记（.skd-page 自己就是滚动容器，卸载时已经读不到它）',
    /onScroll: \(e\) => \{ viewMemo\.scrollTop = e\.currentTarget\.scrollTop; \}/.test(SRC));
  check('滚动还原连试几帧（只设一次会停在顶部）',
    /const wantScroll = React\.useRef\(viewMemo\.scrollTop\)/.test(SRC)
      && /requestAnimationFrame\(tick\)/.test(SRC));
  check('还原的票不在自选里时按代码重取一次报价（picked 不进模块，存了就是一份冻结的旧价）',
    /if \(!sel \|\| picked\) return undefined;/.test(SRC) && /encodeURIComponent\(sel\)/.test(SRC));
}

// ---- 价格提醒：只在交易时段弹 ------------------------------------------------
// 用户的原话是「低价提醒，收盘后应该就别提醒了」。收盘后价格不再变，
// 但记忆是空的（刚打开页面 / 刚加进自选）时，收盘价相对阈值会被判成一次刚发生的穿越，
// 弹出几小时前的旧提醒。这两条纯函数就是那个判断，必须能机器验。
console.log('\n【价格提醒】命中判定与交易时段门禁\n');
{
  check('低于低价算命中', alertHit({ low: 8 }, 7.99) === 'low', String(alertHit({ low: 8 }, 7.99)));
  check('正好等于低价也算命中（用的是 <=，不是 <）', alertHit({ low: 8 }, 8) === 'low');
  check('高于高价算命中', alertHit({ high: 9 }, 9.01) === 'high');
  check('两侧都成立时低价优先（与原来的判定顺序一致）', alertHit({ low: 10, high: 9 }, 8) === 'low');
  check('在两个阈值之间不命中', alertHit({ low: 8, high: 9 }, 8.5) === null);
  check('没有配置这个提醒时返回 null', alertHit(null, 8) === null && alertHit(undefined, 8) === null);
  check('价格缺失时返回 null（不许把 0 当成价格去比）',
    alertHit({ low: 8 }, null) === null && alertHit({ low: 8 }, undefined) === null);
  check('阈值是 0 也认（0 是合法价格，不能被当成「没设置」）', alertHit({ low: 0 }, 0) === 'low');

  // 涨跌幅与回本：都要额外参数，缺了就不能凭空命中
  check('涨幅达到阈值算命中（10 元昨收，涨到 10.7 = +7%）',
    alertHit({ pctUp: 7 }, 10.7, 10) === 'pctUp', String(alertHit({ pctUp: 7 }, 10.7, 10)));
  check('涨幅没到阈值不命中', alertHit({ pctUp: 7 }, 10.6, 10) === null);
  check('跌幅达到阈值算命中', alertHit({ pctDown: 3.5 }, 9.6, 10) === 'pctDown');
  check('没有昨收时涨跌幅不判定（不拿 0 当昨收）',
    alertHit({ pctUp: 1 }, 100, null) === null, String(alertHit({ pctUp: 1 }, 100, null)));
  check('回到成本价之上算回本', alertHit({ back: true }, 10.1, 10, 10) === 'back');
  check('还没回到成本价不算回本', alertHit({ back: true }, 9.9, 10, 10) === null);
  check('没填成本价时回本不判定',
    alertHit({ back: true }, 100, 10, null) === null, String(alertHit({ back: true }, 100, 10, null)));
  check('价格线优先于幅度线（先比阈值再比百分比）',
    alertHit({ low: 9, pctDown: 3 }, 8.5, 10) === 'low');

  check('交易中允许弹', alertsAllowed({ id: 'morning', trading: true }) === true);
  check('收盘后不弹', alertsAllowed({ id: 'closed', trading: false }) === false);
  check('午间休市不弹', alertsAllowed({ id: 'noon', trading: false }) === false);
  check('周末 / 节假日（服务器自报收盘）不弹', alertsAllowed({ id: 'closed', trading: false, origin: 'server' }) === false);
  check('session 缺失时按允许处理（宁可多提醒，也不静默关掉用户开着的功能）',
    alertsAllowed(undefined) === true && alertsAllowed(null) === true);

  // 判定器本身：面板没打开也要判定。
  // 用户的原话是「提醒只有我进入行情台才提醒吗？」—— 原来是，因为判定写在 DeskPage 的
  // effect 里，那一页只有被打开时才挂载。现在判定在模块层，这里喂快照就够，不用挂组件。
  {
    const fired = [];
    const had = globalThis.Notification;
    const Fake = function (title, opts) { fired.push({ title, opts }); };
    Fake.permission = "granted";
    globalThis.Notification = Fake;
    // 一份最小的 dashboard 快照
    const snap = (at, price, trading = true) => ({
      data: {
        at,
        session: { id: trading ? "morning" : "closed", trading },
        config: { alerts: { sz000001: { low: 10 } }, positions: {} },
        parts: { watchlist: { items: [
          { code: "sz000001", name: "试样", fields: { price, prevClose: 10 } },
        ] } },
      },
    });

    alertWatch.reset();
    alertWatch.feed(snap(1, 11));
    check("没有穿越阈值时不弹", fired.length === 0, String(fired.length));
    alertWatch.feed(snap(2, 9));
    check("跌破低价时弹一条", fired.length === 1, String(fired.length));
    check("通知标题带票名与「跌破低价」",
      String(fired[0]?.title ?? "").includes("试样") && String(fired[0]?.title ?? "").includes("跌破低价"),
      String(fired[0]?.title ?? ""));
    check("通知带 tag，同一只票同一类穿越不会堆一屏",
      String(fired[0]?.opts?.tag ?? "").includes("sz000001"), String(fired[0]?.opts?.tag ?? ""));
    alertWatch.feed(snap(3, 9));
    check("停在阈值下方不重复弹", fired.length === 1, String(fired.length));
    alertWatch.feed(snap(3, 9));
    check("同一份快照只判一次（at 没变就不再判）", fired.length === 1, String(fired.length));
    alertWatch.reset();
    alertWatch.feed(snap(4, 9, false));
    check("收盘后不弹", fired.length === 1, String(fired.length));
    alertWatch.feed(snap(5, 8));
    check("收盘后跳过时也不写记忆：开盘第一次仍会弹", fired.length === 2, String(fired.length));

    // 权限没给就一条都不弹
    alertWatch.reset();
    Fake.permission = "default";
    alertWatch.feed(snap(6, 7));
    check("通知权限没给时不弹", fired.length === 2, String(fired.length));

    globalThis.Notification = had;
    if (had === undefined) delete globalThis.Notification;
    alertWatch.reset();
  }

  // 结构上的三条：判定不再住在行情台那一页里
  check("判定器不在 DeskPage 里（没有 alertMemo 那个 ref）", !/alertMemo/.test(SRC), "");
  check("药丸也挂了提醒 hook（面板关着也判定）",
    /function Pill\(\) \{[\s\S]{0,300}?useAlertWatch\(\);/.test(SRC), "");
  check("整页也挂同一个 hook，两个都挂时引用计数只订阅一次",
    (SRC.match(/useAlertWatch\(\);/g) ?? []).length === 2
    && /if \(refs === 1\) unsub = desk\.subscribe\(evaluate\)/.test(SRC), "");

  // 卡头上那句提示：用户得能在界面上看到「只在交易时段」，不然会以为提醒坏了
  const barText = texts(MonitorBar({ pollSec: 10, onPoll: () => {}, notify: 'granted', onEnableNotify: () => {} })).join('|');
  check('通知已开启时写明「仅交易时段」', barText.includes('仅交易时段'), barText);
}

// ---- 卖点脚注：买点与公司层面各说各的 -------------------------------------
// 两条脚注回答的不是同一件事：报表层说「该不该用买这个动作」，公司层面说
// 「这家公司还在不在变坏」。混成一条会让「贵到不该买」被读成「公司烂了」。
{
  check('五问下有「报表层」与「公司层面」两条脚注',
    /T\("narrGateHead"\)/.test(SRC) && /T\("narrSellGateHead"\)/.test(SRC));
  check('公司层面那条只在有持仓（applicable）时渲染', /sellGate\?\.applicable/.test(SRC));
  check('买点脚注用「总数 − 卖点被压数」，不把卖点的下调算到买点头上',
    /downgradedSell \?\? 0\) > 0/.test(SRC) && !/st\.data\.downgraded \? h\("span"/.test(SRC));
}

// ---- 重新取数：与「重新生成」分开 -----------------------------------------
// 「重新生成」走缓存、不花额度；「重新取数」明确绕过缓存、再花一次钱。
// 两者必须两个按钮，否则用户没法在「数据看着不对」时自救。
{
  check('有「重新取数」按钮', /T\("narrRefetch"\)/.test(SRC) && /narrRefetchHint/.test(SRC));
  check('重新取数请求带 nocache=1', /if \(noCache\) qs\.push\("nocache=1"\)/.test(SRC));
  // onClick 直接传 make 会把事件对象当 noCache（真值），等于每次点击都绕过缓存
  check('两个按钮都不会把点击事件当参数传进 make', /onClick: \(\) => make\(\)/.test(SRC)
    && /onClick: \(\) => make\(true\)/.test(SRC));
  // 付费档才给「重新取数」：免费档本来就不取数，留着这个按钮会让人以为点了在花钱
  check('免费档不渲染「重新取数」', /paid \? refetchBtn : null/.test(SRC));
}

// ---- 免费分析 / 付费分析：两个入口 -----------------------------------------
// 以前只有一个「分析」按钮，它默认就走付费数据 —— 用户点下去才知道花了钱。
{
  // 分析入口从行尾搬到「表格下面那一栏」：一屏只有一条分析，按钮挂在每一行会让人
  // 以为点过的那几只各有一份结论（用户要求「分析从自选股票的操作栏移除」）
  check('行尾不再有分析按钮（只剩提醒 / 编辑 / 清仓）',
    !/"data-ana": q\.code/.test(SRC) && /T\("alertCol"\)/.test(SRC) && /T\("edit"\)/.test(SRC));
  check('分析栏自带两个档位键（免费 / 付费），样式与表格按钮同一套',
    /"data-ana-paid": "0"/.test(SRC) && /"data-ana-paid": "1"/.test(SRC));
  check('分析请求按档位带 paid=0/1', /paid=\$\{paid \? 1 : 0\}/.test(SRC));
  check('免费档的解读请求带 paid=0', /if \(!paid\) qs\.push\("paid=0"\)/.test(SRC));
  // 换档位/换票时必须按 code+paid 重新取缓存：取不到就清空，绝不能把上一档的解读留着。
  // 缓存键带 paid，免费档与付费档内容不同，不能互相顶替
  check('换档位时作废旧解读',
    /[code, paid, hz]/.test(SRC)
    && /const hit = narrStore\.get\(code, paid, hz\)/.test(SRC)
    && /setSt\(hit \? \{ phase: "ok", data: hit, err: null \} : \{ phase: "idle"/.test(SRC),
    '');
  check('分析面板标出当前档位', /anaModePaid/.test(SRC) && /anaModeFree/.test(SRC));
}

// ---- 付费之前先问价：命中缓存直接跑，没命中要二次确认 ----------------------
{
  check('付费档先查 /iv-cost', /api\(`\/iv-cost\?code=\$\{encodeURIComponent\(code\)\}`\)/.test(SRC));
  check('没命中缓存时停在确认条，不直接取数', /needConfirm/.test(SRC) && /anaConfirmYes/.test(SRC)
    && /st\.needConfirm\s*\? confirmBar/.test(SRC));
  check('确认条能一键切回免费档', /anaConfirmFree/.test(SRC) && /onSwitchFree/.test(SRC));
  check('命中缓存时标签写「命中缓存」', /anaModePaidCached/.test(SRC));
}

// ---- 点一次「分析」：模型回来后整块才展示 ------------------------------------
{
  // 行为约定（用户原话）：点一下 → 进入模型分析 → 模型完成后再以表格形式展示。
  // 两个可机器判定的点：①带回解读时不用再点第二次；②等待模型期间只显示进度，不先甩表格
  check('点过分析才算一次（用 key 而不是 focusAna 布尔值）',
    /narrKey/.test(SRC) && /narrReq/.test(SRC) && /onNarrConsumed/.test(SRC));
  check('模型没回来时只显示进度，不先出结论',
    /waitingModel/.test(SRC) && /anaNarrating/.test(SRC));
  check('解读块排在这一屏最前面', /h\(NarrBlock, \{ code, paid, hz: scHz, seed: narr\.data, onPaths: setNPath \}\)[\s\S]{0,200}intraday, holdBlock/
    .test(SRC));
  // 回归：曾经用闭包 alive 判定回包，key 被消费后 effect 重跑会先执行 cleanup，
  // 在途请求的回包被丢掉，界面永远停在「正在让模型解读」
  check('在途请求不会被 key 消费后的重跑作废',
    /narrReqRef\.current === id/.test(SRC) && !/if \(alive\) setNarr/.test(SRC));
  check('等待时显示已等秒数', /anaNarratingWait/.test(SRC) && /setInterval/.test(SRC));
  check('等超过 8 秒给「先看数字」的逃生口', /showEarly/.test(SRC) && /anaShowNumbersEarly/.test(SRC));

  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (url) => ({
    ok: true,
    json: async () => ({ ok: true, data: String(url).includes('/narrate') ? { available: true } : {} }),
  });
  const m = await globalThis.__mountLive(globalThis.__entry, 'NarrBlock', {
    code: 'sh600519', paid: false,
    seed: {
      narration: {
        summary: '先看结论：现在不是加仓的时候',
        advice: [{ q: 'buy', verdict: '等一下', text: '要等收盘站上十日线再谈' }],
        why: [], observations: [], glossary: {}, caveat: '',
      },
    },
  });
  globalThis.fetch = oldFetch;
  const txt = strings(m.tree).join('|');
  check('带回的解读直接显示，不用再点第二次', txt.includes('先看结论：现在不是加仓的时候')
    && txt.includes('要等收盘站上十日线再谈'), txt.slice(0, 120));
  check('已经带回解读时不再显示「生成解读」按钮', !txt.includes('生成解读'), '');
}

// ---- 解读里的结论段与三种走法必须真的显示出来 ---------------------------------
// 模型这两段的唯一去处就是界面。不渲染的话它写得再好也等于没写，
// 而且校验层还会照常通过，属于最难发现的一类「功能静默失效」。
{
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (url) => ({
    ok: true,
    json: async () => ({ ok: true, data: String(url).includes('/narrate') ? { available: true } : {} }),
  });
  const m = await globalThis.__mountLive(globalThis.__entry, 'NarrBlock', {
    code: 'sh600519', paid: false,
    seed: {
      narration: {
        summary: '先别动手',
        decision: { text: '代价是这段时间资金被锁住，等它站回二十日线这条结论就不成立了' },
        paths: [
          { sc: 'up', text: '先到上沿就减一半' },
          { sc: 'down', text: '先去下沿就止损离场' },
          { sc: 'flat', text: '都没碰就拿着不动' },
        ],
        advice: [], why: [], observations: [], glossary: {}, caveat: '',
      },
    },
  });
  globalThis.fetch = oldFetch;
  const all = strings(m.tree).join('|');
  check('结论的代价那一段显示出来了', all.includes('代价是这段时间资金被锁住'), all.slice(0, 160));
  check('三种走法各怎么办逐条显示', all.includes('先到上沿就减一半') && all.includes('先去下沿就止损离场')
    && all.includes('都没碰就拿着不动'), '');
  check('三条走法带 data-sc，能跟上面那张概率图对上',
    m.all((n) => n.props?.['data-sc']).map((n) => n.props['data-sc']).join(',') === 'up,down,flat',
    m.all((n) => n.props?.['data-sc']).map((n) => n.props['data-sc']).join(','));
  // 自检里 T() 原样返回 key，所以这一步验的是「用的是词条而不是 sc 值本身」：
  // 真界面上 scUp 会被替换成「先到上方」
  const scLabels = m.all((n) => String(n.props?.className ?? '').includes('skd-path-sc'))
    .map((n) => (n.children ?? []).filter((x) => typeof x === 'string').join('')).join(',');
  check('走法前面用的是「先到上方 / 先到下方 / 两边都没碰」，不是 up/down 这种键',
    scLabels === '先到上方,先到下方,两边都没碰', scLabels);
}
{
  // 老格式（模型没写这两段）时不能多出空壳
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, data: { available: true } }) });
  const m = await globalThis.__mountLive(globalThis.__entry, 'NarrBlock', {
    code: 'sh600519', paid: false,
    seed: {
      narration: { summary: '只有摘要', advice: [], why: [], observations: [], glossary: {}, caveat: '' },
    },
  });
  globalThis.fetch = oldFetch;
  check('没有结论段时不画空的结论块', m.all((n) => n.props?.['data-dec-text']).length === 0, '');
  check('没有走法时不画空的走法块', m.all((n) => n.props?.['data-paths']).length === 0, '');
}

// ---- 切页回来解读不能丢 ------------------------------------------------------
{
  // 用户原话：「我重新回到行情台我的解读怎么没了」。DeskPage 卸载会把组件 state 清掉，
  // 一次解读要一两分钟，重来一遍代价太大，所以结果要存 sessionStorage。
  const payload = {
    narration: {
      summary: '缓存过的解读', advice: [{ q: 'buy', verdict: '等一下', text: '等等看' }],
      why: [], observations: [], glossary: {}, caveat: '',
    },
    route: { provider: 'gy', model: 'm' },
  };
  narrStore.set('sh600519', false, payload);
  check('解读写进 sessionStorage 后能取回', narrStore.get('sh600519', false)?.narration?.summary === '缓存过的解读');
  check('免费档与付费档分开存（内容不同）', narrStore.get('sh600519', true) === null);
  check('缓存键带当天日期，昨天的解读不会贴到今天',
    [...sessStore.keys()].some((k) => new RegExp(`^stock-desk\\.narr\\.${todayKey()}\\.`).test(k)),
    [...sessStore.keys()].join(','));
  check('没存过的票返回 null，不会伪造一份',
    narrStore.get('sz000001', false) === null);

  // 过期就不复用：解读是对着那一刻的价格写的，隔太久数字会对不上
  const staleKey = [...sessStore.keys()].find((k) => k.includes('sz000002.0'));
  sessStore.set(`stock-desk.narr.${todayKey()}.sz000002.0`, JSON.stringify({
    at: Date.now() - 31 * 60 * 1000, data: { narration: { summary: '旧话' } },
  }));
  check('超过 30 分钟的旧解读不再复用', narrStore.get('sz000002', false) === null, String(staleKey));

  // 挂载时应当直接看到缓存内容，不需要再点「生成解读」
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (url) => ({
    ok: true,
    json: async () => ({ ok: true, data: String(url).includes('/narrate') ? { available: true } : {} }),
  });
  const m = await globalThis.__mountLive(globalThis.__entry, 'NarrBlock', { code: 'sh600519', paid: false });
  globalThis.fetch = oldFetch;
  const txt = strings(m.tree).join('|');
  check('切页回来后解读直接显示出来', txt.includes('缓存过的解读'), txt.slice(0, 120));
}

// ---- 已清仓：一次点击清掉持仓与提醒，但股票留在自选里 ------------------------
{
  const mkQ = (code) => ({
    code, name: code, kind: 'stock', time: `${todayKey().replace(/-/g, '')}101500`,
    fields: { price: 10, prevClose: 10, changePct: 0 },
  });
  const calls = [];
  const m = await globalThis.__mountLive(globalThis.__entry, 'QuoteTable', {
    list: [mkQ('sh600001'), mkQ('sh600002')], watch: true, onPick: () => {},
    config: {
      positions: { sh600001: { cost: 9, shares: 100 } },
      alerts: { sh600001: { low: 8, high: 12 } },
    },
    editingCode: null, draft: null, onClearPos: (c) => calls.push(c),
  });
  const btn = m.find((n) => n.props?.['data-clear'] === 'sh600001');
  check('有持仓的行出现「已清仓」按钮', Boolean(btn));
  check('没有持仓也没有提醒的行不显示该按钮',
    m.all((n) => n.props?.['data-clear'] === 'sh600002').length === 0);

  await m.click(btn);
  check('第一次点击只进入确认态，不立刻清空', calls.length === 0, String(calls.length));
  const again = m.find((n) => n.props?.['data-clear'] === 'sh600001');
  check('按钮变成「确认清仓？」', strings(again).join('').includes('确认清仓'), strings(again).join(''));
  await m.click(again);
  check('第二次点击才真的清仓', calls.length === 1 && calls[0] === 'sh600001', JSON.stringify(calls));

  // 只清持仓与提醒，不动自选名单：源码层面确认两个对象都被删掉
  check('清仓同时删掉持仓与低价/高价提醒',
    /delete positions\[code\];\s*\n\s*delete alerts\[code\];/.test(SRC));
  check('清仓不删自选名单（不调用 removeCode）',
    /const clearPosition = async \(code\) =>[\s\S]{0,400}?await save\(\{ \.\.\.cur, positions, alerts \}\)/.test(SRC));
}

// ---- 自选表：市值 / 占比 / 合计行 -------------------------------------------
{
  const TD = `${todayKey().replace(/-/g, '')}140000`;
  const mk = (code, price, prevClose) => ({
    code, name: code, kind: 'stock', time: TD, fields: { price, prevClose, changePct: 0 },
  });
  const list = [mk('sh600011', 10, 9), mk('sh600012', 20, 20), mk('sh600013', 5, 5)];
  const config = {
    positions: {
      sh600011: { held: true, cost: 9, shares: 1000 },
      sh600012: { held: true, cost: 21, shares: 500 },
      sh600013: { held: false },
    },
    alerts: {},
  };
  const m = await globalThis.__mountLive(globalThis.__entry, 'QuoteTable', {
    list, watch: true, config, editingCode: null, draft: null,
    onPick: () => {}, onRemove: () => {}, onClearPos: () => {},
  });
  const heads = m.all((n) => String(n.props?.className ?? '').includes('skd-th-sort'))
    .map((n) => String(n.children?.[0] ?? ''));
  check('表头有「市值」与「占比」两列', heads.includes('市值') && heads.includes('占比'), JSON.stringify(heads));

  const foot = m.all((n) => String(n.props?.className ?? '') === 'skd-tfoot');
  check('自选表有合计行', foot.length === 1, String(foot.length));
  const footTxt = foot.length ? strings(foot[0]).join('|') : '';
  check('合计行写明按持有只数统计', footTxt.includes('合计 2 只'), footTxt);
  // 市值 = 1000×10 + 500×20 = 20,000；今日 = 1000×(10-9) + 500×(20-20) = 1,000；
  // 持仓 = 1000×(10-9) + 500×(20-21) = 500
  check('合计行给出市值 / 今日盈亏 / 持仓盈亏',
    footTxt.includes('20,000.00') && footTxt.includes('+1,000.00') && footTxt.includes('+500.00'), footTxt);
  check('合计行的占比是 100%（分母就是全部持有）', footTxt.includes('100.0%'), footTxt);

  const nums = m.all((n) => String(n.props?.className ?? '') === 'skd-num')
    .map((n) => String(n.children?.[0] ?? ''));
  check('单行市值是「份额 × 现价」且不带正号（带了会被读成赚了）',
    nums.includes('10,000.00') && !nums.some((x) => x === '+10,000.00'), JSON.stringify(nums));
  const dims = m.all((n) => String(n.props?.className ?? '') === 'skd-num skd-dim')
    .map((n) => String(n.children?.[0] ?? ''));
  check('两只各占一半', dims.filter((x) => x === '50.0%').length === 2, JSON.stringify(dims));
  check('没持有的行占比显示「—」', dims.includes('—'), JSON.stringify(dims));

  // 有一只缺份额 → 市值算不出来 → 合计整列「—」，不拿部分和冒充合计
  const partial = {
    positions: { sh600011: { held: true, cost: 9, shares: 1000 }, sh600012: { held: true, cost: 21 } },
    alerts: {},
  };
  const m2 = await globalThis.__mountLive(globalThis.__entry, 'QuoteTable', {
    list, watch: true, config: partial, editingCode: null, draft: null,
    onPick: () => {}, onRemove: () => {}, onClearPos: () => {},
  });
  const foot2 = m2.all((n) => String(n.props?.className ?? '') === 'skd-tfoot')[0];
  const foot2Txt = strings(foot2 ?? {}).join('|');
  check('有一只算不出来时合计整列显示「—」', foot2Txt.includes('—') && !foot2Txt.includes('10,000.00'), foot2Txt);
}

// ---- 设置页：数据源状态 ------------------------------------------------
{
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (url) => ({
    ok: true,
    json: async () => ({
      ok: true,
      data: String(url).includes('/diag') ? { available: true, wired: true, clientPath: 'x' } : {},
    }),
  });
  const m = await globalThis.__mountLive(globalThis.__entry, 'Settings', {
    config: { ui: {}, analysis: {}, pill: {} },
    info: { store: { path: 'C:/x/config.json' } },
    save: async () => {},
    onMigrate: () => {},
    at: Date.now(),
    sources: [
      { name: '腾讯行情', healthy: true, failures: 0, retryInMs: 0, lastSuccessAt: Date.now() },
      { name: '东方财富', healthy: false, failures: 3, retryInMs: 45_000, lastSuccessAt: null },
    ],
  });
  globalThis.fetch = oldFetch;
  const txt = strings(m.tree).join('|');
  check('设置页有「数据源状态」一栏', txt.includes('数据源状态'), txt.slice(0, 120));
  check('设置页列出每个数据源的名字', txt.includes('腾讯行情') && txt.includes('东方财富'), '');
  check('正常的源写「正常」', txt.includes('正常'), '');
  check('挂掉的源写「不可用」并带失败次数与重试秒数',
    txt.includes('不可用') && txt.includes('3 次失败') && txt.includes('45 秒后重试'), txt.slice(-160));
  check('设置页写明客户端是否在启动图里', txt.includes('已在启动图里'), txt.slice(-120));
}

// ---- 多分组：切换与新建 ------------------------------------------------
{
  const groups = [
    { id: 'watch', name: '自选', items: ['sh600519', 'sz000001'] },
    { id: 'g1', name: '观察', items: ['sh601127'] },
    { id: 'g2', name: '长期', items: [] },
  ];
  check('按 id 选中分组', groupOf(groups, 'g1')?.name === '观察', '');
  check('id 不存在时退回自选分组（watch）', groupOf(groups, 'nope')?.id === 'watch', '');
  check('没有 watch 分组时退回第一组',
    groupOf([{ id: 'a', name: 'A', items: [] }], 'nope')?.id === 'a', '');
  check('配置被清空时不抛错，返回 null', groupOf([], 'watch') === null && groupOf(null, 'x') === null, '');
  check('新建分组名跳过已用的：分组 2 已存在就给分组 3',
    nextGroupName([{ name: '自选' }, { name: '分组 2' }, { name: '分组 3' }]) === '分组 4',
    nextGroupName([{ name: '自选' }, { name: '分组 2' }, { name: '分组 3' }]));
  check('没有任何分组时给「分组 2」（自选算分组 1）',
    nextGroupName([{ name: '自选' }]) === '分组 2', nextGroupName([{ name: '自选' }]));
  check('分组名带上只数，切组按钮可定位',
    /"data-group": g\.id/.test(SRC) && /"data-newgroup"/.test(SRC) && /"data-delgroup"/.test(SRC));
  check('自选分组不给删', /watchGroup\.id !== "watch"/.test(SRC) && /delGroupWatch/.test(SRC));

  // 改名：只动名字，id 和组里的票都不许跟着变
  const renamed = renamedGroups(groups, 'g1', '  短线观察  ');
  check('改名只改目标那一组，名字去掉首尾空格',
    renamed?.[1]?.name === '短线观察' && renamed?.[1]?.id === 'g1', JSON.stringify(renamed?.[1]));
  check('改名不动组里的票', JSON.stringify(renamed?.[1]?.items) === JSON.stringify(['sh601127']), '');
  check('改名不动别的组（引用都保持原样）',
    renamed?.[0] === groups[0] && renamed?.[2] === groups[2], '');
  check('空名字不生效（返回 null，界面给提示而不是存空串）',
    renamedGroups(groups, 'g1', '   ') === null, String(renamedGroups(groups, 'g1', '   ')));
  check('名字过长截到 16 字',
    renamedGroups(groups, 'g2', '一二三四五六七八九十一二三四五六七八')?.[2]?.name.length === 16, '');
  check('改名走双击，不再单独给按钮',
    /onDoubleClick: \(\) => \{/.test(SRC) && /setRenaming\(g\.id\); setRenameDraft\(g\.name\);/.test(SRC) && !/data-renamegroup/.test(SRC), '');
  // 「全部」是汇总视图：名字与位置由配置层固定，界面只负责锁住
  check('「全部」双击不进编辑态，只提示不能改名',
    /if \(g\.id === "watch"\) \{ setMsg\(T\("watchLocked"\)\); return; \}/.test(SRC), '');
  check('「全部」标签带 data-locked 且显示汇总后的只数',
    /"data-locked": g\.id === "watch" \? "1" : "0"/.test(SRC) && /unionCodes\(cur\?\.groups\)\.length/.test(SRC), '');
  check('在「全部」里删一只等于从所有分组删掉',
    /watchGroup\?\.id === "watch"/.test(SRC) && /items: \(g\.items \?\? \[\]\)\.filter\(\(x\) => x !== code\)/.test(SRC), '');
  check('回车保存、Esc 放弃写在输入框里', /e\.key === "Enter"\) renameGroup/.test(SRC)
    && /e\.key === "Escape"\) setRenaming\(null\)/.test(SRC), '');
}

// ---- 键盘导航：方向键在行间移动 ------------------------------------------
{
  const codes = ['sh600001', 'sh600002', 'sh600003'];
  check('↓ 从第一只走到第二只', nextRowCode(codes, 'sh600001', 'ArrowDown') === 'sh600002', '');
  check('↓ 到最后一只就停在最后', nextRowCode(codes, 'sh600003', 'ArrowDown') === 'sh600003', '');
  check('↑ 从第二只回到第一只', nextRowCode(codes, 'sh600002', 'ArrowUp') === 'sh600001', '');
  check('↑ 在第一只就停住，不绕回末尾', nextRowCode(codes, 'sh600001', 'ArrowUp') === 'sh600001', '');
  check('焦点不在表里时按 ↓ 落到第一只', nextRowCode(codes, null, 'ArrowDown') === 'sh600001', '');
  check('Home / End 跳到本页首尾',
    nextRowCode(codes, 'sh600002', 'Home') === 'sh600001'
    && nextRowCode(codes, 'sh600002', 'End') === 'sh600003', '');
  check('空表返回 null，不会抛错', nextRowCode([], 'x', 'ArrowDown') === null, '');

  check('表格接了方向键处理', /onKeyDown: onTableKeyDown/.test(SRC) && /"data-kbd": "1"/.test(SRC));
  check('行是 roving tabindex：整表只有一个 Tab 停靠点',
    /tabIndex: q\.code === view\[0\]\?\.q\.code \? 0 : -1/.test(SRC), '');
  // 改成滚动窗口之后，方向键到边界不再翻页：接着在整表里移动，并把它滚进视野
  check('方向键移到边界时不翻页，改为滚进窗口',
    !/viewPage \+ 1 < pageCount/.test(SRC) && /if \(next\) revealRow\(next\);/.test(SRC));
  // 真机上「点编辑后看不到左侧」的根因：scrollIntoView 会把横向也滚过去。
  // 现在只改容器自己的 scrollTop，并且让出吸顶表头与贴底合计行。
  // 行尾操作列要钉在右边：表格比左栏宽时，横向滚到别处也得点得到「保存 / 取消」
  check('行尾操作列 sticky 在右边（横向滚动时也不跑掉）',
    /\.skd-htbl thead th:last-child,\.skd-htbl tbody td:last-child,\.skd-htbl tfoot td:last-child\{[^}]*right:0/.test(css), '');
  check('滚行只动竖向，不调用 scrollIntoView',
    !/scrollIntoView\(/.test(SRC) && /box\.scrollTop \+= top - head/.test(SRC)
    && /box\.scrollTop \+= bottom - \(br\.height - foot\)/.test(SRC));
}

// ---- 提醒扩展：涨跌幅 / 回本 / 行内触发标记 --------------------------------
{
  const TD = `${todayKey().replace(/-/g, '')}140000`;
  const mk = (code, price, prevClose) => ({
    code, name: code, kind: 'stock', time: TD, fields: { price, prevClose, changePct: 0 },
  });
  const m = await globalThis.__mountLive(globalThis.__entry, 'QuoteTable', {
    list: [mk('sh600021', 9.6, 10), mk('sh600022', 10.2, 10), mk('sh600023', 10, 10)],
    watch: true, editingCode: null, draft: null,
    config: {
      positions: { sh600022: { held: true, cost: 10 } },
      alerts: {
        sh600021: { pctDown: 3 },   // -4% → 命中跌幅
        sh600022: { back: true },   // 10.2 ≥ 成本 10 → 命中回本
        sh600023: {},               // 空配置 → 不该命中任何东西
      },
    },
    onPick: () => {}, onRemove: () => {}, onClearPos: () => {},
  });
  const tags = m.all((n) => String(n.props?.className ?? '') === 'skd-tag skd-tag-alert');
  const kinds = tags.map((t) => String(t.props?.['data-alert'] ?? ''));
  check('跌幅到线时行上出现「跌幅提醒」标记', kinds.includes('pctDown'), JSON.stringify(kinds));
  check('回到成本价之上时行上出现「回本提醒」标记', kinds.includes('back'), JSON.stringify(kinds));
  check('没配提醒的行不带标记', kinds.length === 2, JSON.stringify(kinds));
  const tagText = tags.map((t) => (t.children ?? []).map(String).join(''));
  check('标记写的是人话不是内部代号',
    tagText.includes('跌幅提醒') && tagText.includes('回本提醒'), JSON.stringify(tagText));
}

// ---- 解读留档 ------------------------------------------------------------
{
  memStore.delete('stock-desk.narrHistory');
  const data = (summary, verdict) => ({
    narration: { summary, advice: [{ q: 'buy', verdict, text: '…' }], why: [], observations: [], glossary: {}, caveat: '' },
    route: { model: 'm' },
  });
  const e1 = narrEntry('sh600519', false, data('第一天的判断', '等一下'));
  check('摘要条目带日期 / 档位 / 一句话结论',
    e1?.code === 'sh600519' && e1?.day === todayKey() && e1?.paid === false && e1?.summary === '第一天的判断',
    JSON.stringify(e1));
  check('摘要只留五问的判定，不留整段正文',
    JSON.stringify(e1?.advice) === JSON.stringify([{ q: 'buy', verdict: '等一下' }]), JSON.stringify(e1?.advice));
  check('没有摘要也没有五问时返回 null（不写空记录）',
    narrEntry('sh600519', false, { narration: {} }) === null, '');

  narrHistory.push({ ...e1, day: '2026-08-01', at: Date.now() - 86400000 * 3 });
  narrHistory.push({ ...e1, day: '2026-08-02', at: Date.now() - 86400000 * 2 });
  narrHistory.push(e1);
  const list = narrHistory.of('sh600519', false);
  check('历史按时间倒序，最新在前', list[0].day === todayKey(), JSON.stringify(list.map((x) => x.day)));
  check('同一天同档只留一条（点五次重新生成不会堆五行）',
    list.filter((x) => x.day === todayKey()).length === 1, JSON.stringify(list.map((x) => x.day)));
  check('付费档与免费档分开查', narrHistory.of('sh600519', true).length === 0, '');
  check('时间戳写成「8-22 14:05」这种短格式', /^\d{1,2}-\d{2} \d{2}:\d{2}$/.test(narrStamp(Date.now())), narrStamp(Date.now()));

  // 渲染：有历史时在解读块底部列出
  memStore.set('stock-desk.narrHistory', JSON.stringify([
    { at: Date.now() - 86400000 * 2, day: '2026-08-01', code: 'sh600519', paid: true, summary: '两天前说：等回到 45', advice: [] },
  ]));
  const m = await globalThis.__mountLive(globalThis.__entry, 'NarrBlock', {
    code: 'sh600519', paid: true,
    seed: { narration: { summary: '今天的判断', advice: [], why: [], observations: [], glossary: {}, caveat: '' } },
  });
  const txt = strings(m.tree).join('|');
  check('解读块底部列出历史留档', txt.includes('历史解读') && txt.includes('两天前说：等回到 45'), txt.slice(-160));
  memStore.delete('stock-desk.narrHistory');
}

// ---- 分析栏与详情拆开：左右分栏，而不是堆在详情底下 ------------------------
{
  const map = (el) => (el?.children ?? []).filter(Boolean);
  const clsOf = (el) => String(el?.props?.className ?? '');

  const two = splitView('DETAIL', ['MAIN']);
  check('两栏：只有详情时是 .skd-split（两列）', clsOf(two) === 'skd-split', clsOf(two));
  check('两栏：主列、侧列各一个', map(two).map(clsOf).join('|') === 'skd-split-main|skd-split-side',
    map(two).map(clsOf).join('|'));

  const three = splitView('DETAIL', ['MAIN'], 'ANALYSIS');
  check('三栏：分析打开时是 .skd-split.skd-split-3', clsOf(three) === 'skd-split skd-split-3', clsOf(three));
  check('三栏：表格 / 详情 / 分析各占一列',
    map(three).map(clsOf).join('|') === 'skd-split-main|skd-split-side|skd-split-side skd-split-side2',
    map(three).map(clsOf).join('|'));
  check('三栏：第三列装的是分析，不是详情',
    JSON.stringify(map(three)[2]) === JSON.stringify({
      type: 'div', props: { className: 'skd-split-side skd-split-side2' }, children: ['ANALYSIS'],
    }),
    JSON.stringify(map(three)[2]).slice(0, 120));
  check('没有详情时只有主列（不套空的分栏壳）',
    clsOf(splitView(null, ['MAIN'])) === '', String(clsOf(splitView(null, ['MAIN']))));

  // 详情卡片里不该再长出分析：单看数字时不该被「现在不该加」催
  const detailEl = QuoteDetail({ q: QUOTE_STOCK });
  const dTxt = texts(detailEl).join('|');
  check('详情里不再嵌整块分析（没有分析栏、没有「看全部数据」）',
    !collectEls(detailEl, []).some((n) => String(n.props?.className ?? '').includes('skd-ana-pane'))
    && !dTxt.includes('看全部数据'), dTxt.slice(0, 120));
  // 详情头也不留分析入口：三处入口会让「分析的是哪一只」说不清，
  // 而分析栏就在表格下面，选票与档位都在那里
  check('详情头没有分析入口（分析只在表格下面那一栏）',
    !dTxt.includes('免费分析') && !dTxt.includes('付费分析'), dTxt.slice(0, 160));
  const detailAnaBtns = collectEls(QuoteDetail({ q: QUOTE_STOCK }), [])
    .filter((n) => n.props?.['data-ana'] !== undefined);
  check('详情里没有任何 data-ana 按钮', detailAnaBtns.length === 0, String(detailAnaBtns.length));
  check('详情头不再有单独的「能不能加仓」按钮',
    !detailAnaBtns.some((b) => b.props?.['data-analyze']), '');

  // 分析自己是一张卡片：标题是「能不能加仓」，里面装的才是 CanAdd
  const pane = AnalysisPane({ q: QUOTE_STOCK, onClose: () => {} });
  check('分析栏是独立卡片，带 data-ana-pane', clsOf(pane).includes('skd-ana-pane')
    && pane.props?.['data-ana-pane'] === QUOTE_STOCK.code, clsOf(pane));
  const paneTxt = texts(pane).join('|');
  check('分析栏标题写「今天该做什么」，并带上这只票的名字',
    paneTxt.includes('今天该做什么') && paneTxt.includes('贵州茅台'), paneTxt.slice(0, 80));
  // BlockBoundary 是 class 组件，自检的 walk 不展开组件，这里直接看元素结构
  const paneJson = JSON.stringify(pane);
  check('分析栏里挂的是按票的分析块（带 code，且单独包了错误边界）',
    paneJson.includes('"label":"今天该做什么"') && paneJson.includes('"autoOpen":true')
    && paneJson.includes(QUOTE_STOCK.code), paneJson.slice(0, 160));

  // 分析从「模态框」改成表格下面独立一栏：模态框盖住整屏，别的操作全断了
  // （用户原话「影响我进行其他操作」）；行尾那两个分析按钮也搬进这一栏
  check('分析是表格下面独立一栏，不是模态框',
    /className: "skd-ana-bar"/.test(SRC) && !/function AnalysisModal/.test(SRC), '');
  check('这一栏自带选票下拉，选的是自选股',
    /"data-ana-select": "1"/.test(SRC) && /items\.map\(\(x\) => h\("option"/.test(SRC), '');
  check('行尾不再挂分析按钮（分析哪一只只在这一栏决定）',
    !/"data-ana": q\.code/.test(SRC), '');
  check('这一栏插在表格之后、数据源之前',
    /\]\)\)\),\n          \/\/ 分析栏：表格下面独立一栏/.test(SRC.replace(/\r\n/g, '\n')), '');
  // 在下拉框里选票只该换分析，不该顺手把右侧详情卡打开（用户报的就是这个：
  // 「他怎么把股票的详情打开了」）
  check('分析栏换票不碰 setSel（详情卡不跟着弹出来）',
    /刻意不动 setSel/.test(SRC) && !/openAnalysis = \(code, paid\) => \{[\s\S]{0,120}setSel\(code\)/.test(SRC), '');
  check('选票或换票会把这一栏滚进视野（表格长时会落在屏幕外）',
    /scrollIntoView/.test(SRC), '');
  check('关掉这一栏只是收起，不影响别的操作',
    /"data-ana-close": "1"/.test(SRC), '');
}

// ---- 今日决策与三种走法 ---------------------------------------------------
// 这一块是这一版新加的核心：结论由程序给、概率可点击。断言分三层 ——
// 决策块的数字有没有落到界面上、概率图的三行与平衡线在不在、点开的那一行内容对不对。
{
  check('__test 暴露了三种走法的图', typeof (mod.__test ?? {}).scenarioChart === 'function');

  const mkTree = (horizon, n, pUp, pDown, pFlat) => ({
    horizon, ok: true, n, pUp, pDown, pFlat, both: 0,
    ciUp: [Math.max(0, pUp - 12), Math.min(100, pUp + 12)],
    ciDown: [Math.max(0, pDown - 11), Math.min(100, pDown + 11)],
    ciR: [-0.2, 0.22], upHoldPct: 74, downHoldPct: 89,
    downWorseMedian: -2.9, downWorseWorst: -9.5,
    medianUpDays: 2, medianDownDays: 5, medianFlatRet: -0.86,
    winShare: 56,
    byRegime: {
      weak: { n: 16, pUp: 43.8, pDown: 50, pFlat: 6.2, ciUp: [23, 67], meanR: -0.24 },
      calm: { n: 56, pUp: 51.8, pDown: 33, pFlat: 15.2, ciUp: [39, 64], meanR: 0.05 },
    },
  });
  const DEC = {
    ok: true, close: 8.06, atr: 0.26, primaryHorizon: 10, horizons: [5, 10, 20],
    up: { id: 'R.ma20', price: 8.35, pct: 3.6, atrMult: 1.13 },
    down: { id: 'S.lo20', price: 7.69, pct: -4.59, atrMult: 1.48 },
    ratio: 0.78,
    ev: { point: -0.01, low: -0.18, high: 0.2, beWin: 56.1 },
    regime: { usable: true, now: 'weak', label: '大盘弱档', pos: 30, veto: true, n: 16, pUp: 43.8, pDown: 50, pFlat: 6.2, meanR: -0.24 },
    stance: { side: 'wait', key: 'wait-regime', note: '这套赔率在历史上是正的，但当前这个大盘档位下它变成负的' },
    watch: [{ id: 'S.lo20', role: 'stop', price: 7.69 }, { id: 'R.ma20', role: 'target', price: 8.35 }],
    sizing: { riskBudgetPct: 1, riskPct: 4.59, maxPositionPct: 21.8 },
    trees: [mkTree(5, 155, 34.2, 29.7, 36.1), mkTree(10, 77, 49.4, 36.4, 14.3), mkTree(20, 38, 55.3, 42.1, 2.6)],
  };
  const draw = (over = {}) => scenarioChart({
    d: { decision: DEC }, held: false, hz: null, onHz: null, sel: 'up', onSel: null, ...over,
  });
  const rowsOf = (el) => collectEls(el).filter((x) => x.props?.className === 'skd-sc-row');
  const rowJson = (el, sc) => JSON.stringify(rowsOf(el).find((x) => x.props?.['data-sc'] === sc) ?? {});

  const g = draw();
  check('三行按「先到上方 / 两边都没碰 / 先到下方」排', rowsOf(g).map((x) => x.props['data-sc']).join(',')
    === 'up,flat,down', rowsOf(g).map((x) => x.props['data-sc']).join(','));
  check('每行都带机会百分比', rowJson(g, 'up').includes('49.4%') && rowJson(g, 'down').includes('36.4%')
    && rowJson(g, 'flat').includes('14.3%'));
  check('概率条宽度就是机会本身', rowJson(g, 'up').includes('"width":"49.4%"'), rowJson(g, 'up').slice(0, 200));
  check('先到上方那一行画了盈亏平衡线', (() => {
    const be = collectEls(g).find((x) => x.props?.className === 'skd-sc-be');
    return Boolean(be) && be.props.style.left === '56.1%';
  })());
  check('盈亏平衡线只画在上方那一行', rowsOf(g).filter((r) => JSON.stringify(r).includes('skd-sc-be')).length === 1);
  check('默认点开的是「先到上方」', collectEls(g).some((x) => x.props?.['data-sc-detail'] === 'up'));
  check('点开的详情里有「该做什么」的动作而不是只有数字',
    JSON.stringify(collectEls(g).find((x) => x.props?.['data-sc-detail'] === 'up') ?? {}).includes('追进去是另一笔交易'));
  check('空仓与持仓的动作不一样', JSON.stringify(draw({ held: true })).includes('按止盈处理')
    && !JSON.stringify(draw({ held: true })).includes('追进去是另一笔交易'));
  check('三个持有期都能切，按钮带 data-hz',
    collectEls(g).filter((x) => x.type === 'button' && x.props?.['data-hz']).map((x) => x.props['data-hz']).join(',')
    === '5,10,20');
  check('切到 20 日就用 20 日那棵树的样本量', JSON.stringify(draw({ hz: 20 })).includes('样本 38 次'));

  // 换档不只是换概率：每一档有自己的结论（实测 8 只票 6 只不一致）。
  // 不显示的话，那排按钮看起来只是「换张图」。
  {
    const HZ = [
      { horizon: 5, ok: true, n: 155, isPrimary: false, ev: { point: -0.06, beWin: 52 }, stance: { side: 'wait' } },
      { horizon: 10, ok: true, n: 77, isPrimary: true, ev: { point: 0.01, beWin: 56 }, stance: { side: 'wait' } },
      { horizon: 20, ok: true, n: 38, isPrimary: false, ev: { point: 0.04, beWin: 55 }, stance: { side: 'build-trial' } },
    ];
    const withHz = { decision: { ...DEC, byHorizon: HZ } };
    const hzRow = (el) => collectEls(el).find((x) => x.props?.['data-hzcall'] === '1') ?? null;
    const h10 = hzRow(draw({ d: withHz }));
    check('默认那一档画了「这一档的结论」', Boolean(h10), String(Boolean(h10)));
    check('默认档与默认一致时就这么写', JSON.stringify(h10 ?? {}).includes('与默认一致')
      && JSON.stringify(h10 ?? {}).includes('这一档（10 日）的结论'), '');
    const h20 = hzRow(draw({ hz: 20, d: withHz }));
    const j20 = JSON.stringify(h20 ?? {});
    check('切到 20 日：结论词换成那一档的', j20.includes('只用小仓位试'), j20.slice(0, 120));
    check('切到 20 日：标出与默认不同', j20.includes('与默认的 10 日不同') && h20?.props?.['data-hzsame'] === '0', j20.slice(0, 120));
    check('切到 20 日：给出那一档的期望与样本', j20.includes('+0.04') && j20.includes('38'), '');
    check('老快照没有 byHorizon 时不画这一行', hzRow(draw()) === null, '');
  }
  check('点「先到下方」时详情换成下沿的动作', (() => {
    const s = draw({ sel: 'down' });
    const el = collectEls(s).find((x) => x.props?.['data-sc-detail'] === 'down');
    return Boolean(el) && JSON.stringify(el).includes('等到更低再看');
  })());
  check('持仓时点「先到下方」说的是止损离场', (() => {
    const s = draw({ sel: 'down', held: true });
    const el = collectEls(s).find((x) => x.props?.['data-sc-detail'] === 'down');
    return Boolean(el) && JSON.stringify(el).includes('止损离场');
  })());
  // 「如果这么操作会有什么情况」：点开「先到下方」，除了概率还要看到止损买到的东西
  check('点开「先到下方」给出止损之后还会低多少', (() => {
    const el = collectEls(draw({ sel: 'down' })).find((x) => x.props?.['data-sc-detail'] === 'down');
    return Boolean(el) && JSON.stringify(el).includes('止损之后还会低多少') && JSON.stringify(el).includes('2.9%');
  })());
  check('同一行给出「砍在地板上」的比例（纪律的成本）', (() => {
    const el = collectEls(draw({ sel: 'down' })).find((x) => x.props?.['data-sc-detail'] === 'down');
    return Boolean(el) && JSON.stringify(el).includes('11%') && JSON.stringify(el).includes('收回了起点之上');
  })());
  check('「先到上方」不画止损那一段（只有下沿才有）', (() => {
    const s = JSON.stringify(draw({ sel: 'up' }));
    return !s.includes('止损之后还会低多少');
  })());
  check('大盘分档那一行写出当前档位与它的机会',
    JSON.stringify(g).includes('大盘弱档') && JSON.stringify(g).includes('43.8%'));
  check('分档被用于否决时明说降了一档', JSON.stringify(g).includes('降了一档'));
  check('样本不够时整块换成一句说明', JSON.stringify(draw({ hz: 5, d: { decision: { ...DEC, trees: [{ ...mkTree(5, 9, 0, 0, 0), ok: false }] } } }))
    .includes('样本不够'));
  check('没有决策数据时整块不渲染', draw({ d: {} }) === null);

  // 决策引擎自己造的边界（没有更近的压力 / 止损被收窄）会给出 U.atr3、K.stopCap 这类编号，
  // 界面上一个字都不许露 —— 与位置表那条「只说大白话」是同一个要求
  {
    const synth = {
      ...DEC,
      up: { id: 'U.atr3', price: 8.84, pct: 9.7, atrMult: 3, synthetic: true },
      down: { id: 'K.stopCap', price: 7.41, pct: -8.1, atrMult: 2.5, capped: true },
    };
    const s = draw({ d: { decision: synth } });
    const upName = JSON.stringify(collectEls(s).find((x) => x.props?.['data-sc-detail'] === 'up') ?? {});
    const downName = JSON.stringify(draw({ d: { decision: synth }, sel: 'down' })
      .children?.find?.((c) => c?.props?.['data-sc-detail'] === 'down') ?? {});
    check('合成的上方边界不给代号，给「3 个 ATR 上方」', !upName.includes('U.atr3') && upName.includes('ATR'), upName.slice(0, 200));
    check('被收窄的止损不给代号，给「止损（已收窄）」',
      !downName.includes('K.stopCap') && downName.includes('收窄'), downName.slice(0, 200));
  }

  // 决策块本身：动作、依据、四组数必须都落到界面上，且动作带规则名供追溯
  const MIN_ANA = {
    plan: {
      ok: false, addWhy: [], addZone: null, stop: null, target: null,
      four: { edge: false, pos: false, trigger: false, ratio: false },
      detail: { pos: { id: 'S.lo20', price: 7.95 }, trigger: { ok: false, note: '' }, ratio: { value: null } },
    },
    hold: { state: 'hold' },
    rows: [], baselines: [], keys: [], hits: { day: [], week: [] },
    levels: {
      items: [
        { id: 'S.lo20', price: 7.95, side: 'support', distPct: -4.33 },
        { id: 'R.ma20', price: 8.38, side: 'resistance', distPct: 0.84 },
      ],
      support: [], resistance: [],
    },
    position: { held: false },
    exit: { stop: 7.69, stopId: 'S.lo20', stopNote: '' },
    settings: {}, meta: {}, primary: null, primaryPeriod: 'day', edgeRow: null,
  };
  if (globalThis.__mountLive) {
    const oldFetch = globalThis.fetch;
    try {
      // narrate 也要能返回：这一屏是「表格 + 解读」一起出的
      globalThis.fetch = async (url) => {
        const payload = String(url).includes('/narrate')
          ? { narration: { summary: '测试摘要' } }
          : { ...MIN_ANA, decision: DEC };
        return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
      };
      const m = await globalThis.__mountLive(entry, 'CanAdd', { code: 'sz002739', autoOpen: true });
      const body = JSON.stringify(m.tree);
      const decEl = m.all((n) => n.props?.['data-dec'] !== undefined)[0];
      check('决策块渲染出来，并带触发它的规则名', Boolean(decEl) && decEl.props['data-dec'] === 'wait-regime',
        decEl ? decEl.props['data-dec'] : '没找到 data-dec');
      check('决策块把动作写成中文，不是 build / wait 这种键', body.includes('暂时不动手'), '');
      // 版面对齐原型：头条（动作大字 + T+1 + 一句话）→ 价位尺 → 五个数 → 折叠的算式
      {
        const hero = m.all((n) => n.props?.['data-hero'] !== undefined)[0];
        check('头条渲染出来，带动作键', Boolean(hero) && hero.props['data-hero'] === 'wait', hero ? hero.props['data-hero'] : '没找到 data-hero');
        const act = m.all((n) => n.props?.['data-act-word'] !== undefined)[0];
        check('动作是头条里最大的一行，且写着人话', Boolean(act) && JSON.stringify(act).includes('暂时不动手'), '');
        check('一句话理由也在头条里（不进折叠）', body.includes('这套赔率在历史上是正的') && m.all((n) => n.props?.['data-hero-note']).length === 1, '');
        const ruler = m.all((n) => n.props?.['data-ruler'] !== undefined)[0];
        check('价位尺画出来，且是 svg', Boolean(ruler) && JSON.stringify(ruler).includes('skd-ruler-svg'), '');
        // 没填过持仓时不该有一条凭空的成本虚线：图例只有三条
        check('没填成本时价位尺只有三个价（止损/现价/上沿）',
          m.all((n) => n.props?.className === 'skd-ruler-k').length === 3,
          String(m.all((n) => n.props?.className === 'skd-ruler-k').length));
        const stats = m.all((n) => n.props?.['data-stats'] !== undefined)[0];
        check('五个数并排成格子（五格都渲染出来）', Boolean(stats)
          && m.all((n) => /^skd-stat(\s|$)/.test(String(n.props?.className ?? ''))).length === 5,
          String(m.all((n) => /^skd-stat(\s|$)/.test(String(n.props?.className ?? ''))).length));
        const more = m.all((n) => n.props?.['data-ana-more'] !== undefined)[0];
        check('算式折进 details，默认收起', Boolean(more) && more.type === 'details', more ? more.type : '没找到');
        check('折叠区的标题说明里面是什么', JSON.stringify(more ?? {}).includes('怎么来的'), '');
      }
      check('决策块给出五个数：风险单位、赔率、盈亏平衡、期望值、仓位上限',
        body.includes('7.69') && body.includes('0.78') && body.includes('56.1') && body.includes('21.8'), '');
      // 「一个风险单位」原来写成「7.97 → 8.85（9.94%）」，用户问这是什么意思。
      // 现在必须是算式，而且要把「1R 是每股亏多少钱」说出来
      check('风险单位写成算式（现价 − 止损 = 每股风险）',
        body.includes('8.06 − 7.69 = 0.37 元/股'), '');
      check('风险单位下面有一句解释（1R 是什么）', body.includes('一个风险单位（1R）'), '');
      check('没填份额时不编「按 100 股」', !body.includes('100 股约'), '');
      // 赔率与期望原来都是孤零零一个比数：现在必须是算式 + 一句解释
      check('赔率写成算式（上方空间 ÷ 下方空间）', body.includes('0.29 ÷ 0.37 = 0.78 : 1'), '');
      check('赔率后面说清赚得多还是少', /赚得比亏得(多|少)/.test(body), '');
      check('平衡胜率说清是「赢的比例要过这条线」', body.includes('要过这条线才不亏'), '');
      check('期望说清是平均，且区间有解释', body.includes('平均每笔') && body.includes('95% 的可能范围'), '');
      check('仓位上限说清是按 1% 风险预算倒算的', body.includes('单笔只肯亏总资金的 1%'), '');
      check('决策块说清这条动作是对谁说的（空仓）', body.includes('要不要建仓'), '');
      check('分档否决时决策块里点了一句', body.includes('降了一档'), '');
      // 概率图上面多一根 100% 的堆叠条：三条各自从 0 起画，读者要自己相加才看出六成是白等
      {
        const stack = m.all((n) => n.props?.['data-sc-stack'] !== undefined)[0];
        check('概率图有一根合计条', Boolean(stack), '');
  // 支持与反对：七条判据的比例要画出来，不能只有一句「支持 1 条、反对 2 条」。
  // 这一块是 CanAdd 里的内联 IIFE，没导出成组件，所以按源码结构断言；
  // 比例之和 100% 由 style 的宽度算式保证（count ÷ 条数）
  {
    check('支持与反对有一根彩条，条数上限取自 items',
      /"data-bb-bar": bb\.items\.length/.test(SRC), '');
    check('彩条按成立/反对/中性/判不了四段，宽度是 count ÷ 总数',
      /n: bb\.bull/.test(SRC) && /n: bb\.bear/.test(SRC) && /n: bb\.unknown/.test(SRC)
      && new RegExp('x\\.n / total').test(SRC), '');
    check('彩条段里不写字（实心色块上写字会白底白字）',
      !/skd-bb-seg[\s\S]{0,220}#fff/.test(SRC), '');
  }

        const segs = m.all((n) => n.props?.['data-seg'] !== undefined);
        check('合计条分三段（上方 / 都没碰 / 下方）', segs.length === 3, String(segs.length));
        const sum = segs.reduce((a, n) => a + parseFloat(String(n.props.style?.width ?? '0')), 0);
        check('三段加起来是 100%', Math.abs(sum - 100) < 0.5, sum.toFixed(1));
        check('堆叠条是纯比例条，段里不写字（实心色块上写字会白底白字）',
          JSON.stringify(segs).indexOf('#fff') === -1, '');
      }
      check('概率图跟着决策块一起出来（三行概率条）',
        m.all((n) => n.props?.className === 'skd-sc-row').length === 3,
        String(m.all((n) => n.props?.className === 'skd-sc-row').length));
      // 财务否决那一行：付费档判「不行」时，决策块里要看见它，并与「这一步先不动」放在一起
      {
        const old2 = globalThis.fetch;
        try {
          globalThis.fetch = async (url) => {
            const payload = String(url).includes('/narrate')
              ? { narration: { summary: '测试摘要' } }
              : { ...MIN_ANA, decision: { ...DEC, finance: { verdict: '不行', hard: 2, hits: [{ code: 'z', id: 'BUY.z', text: '破产风险分数 0.74' }] } } };
            return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
          };
          const m2 = await globalThis.__mountLive(entry, 'CanAdd', { code: 'sz002739', autoOpen: true });
          const body2 = JSON.stringify(m2.tree);
          check('财务否决时决策块多出一行', m2.all((n) => n.props?.className === 'skd-meta skd-finance').length === 1,
            String(m2.all((n) => n.props?.className === 'skd-meta skd-finance').length));
          check('那一行写清几处硬伤与具体那条', body2.includes('2 处硬伤') && body2.includes('破产风险分数 0.74'), '');
          // 付费台账：改了动作要点名哪一项；没改要明说「结论与免费档相同」。
          // 这两句是「付费值不值」的全部答案，页面上不能只有一堆数据
          {
            const old3 = globalThis.fetch;
            try {
              globalThis.fetch = async (url) => {
                const payload = String(url).includes('/narrate')
                  ? { narration: { summary: '测试摘要' } }
                  : { ...MIN_ANA, decision: DEC, ledger: {
                    changed: [{ key: 'finance', label: '财务体检', effect: 'veto', text: '2 条报表硬伤 → 不买、不加仓' }],
                    observe: ['资金流', '估值分位'], absent: [],
                  } };
                return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
              };
              const m3 = await globalThis.__mountLive(entry, 'CanAdd', { code: 'sz002739', autoOpen: true });
              const body3 = JSON.stringify(m3.tree);
              check('台账块渲染出来并带改动条数', m3.all((n) => n.props?.['data-ledger'] !== undefined).length === 1,
                String(m3.all((n) => n.props?.['data-ledger'] !== undefined).length));
              check('改了动作时点名哪一项、怎么改的',
                body3.includes('财务体检') && body3.includes('不买、不加仓'), '');
              check('只做参照的项折成一行', body3.includes('只做参照'), '');
          // 改口条件：一个价 + 一个方向 + 改成什么，界面不许自己重算
          {
            const old4 = globalThis.fetch;
            try {
              globalThis.fetch = async (url) => {
                const payload = String(url).includes('/narrate')
                  ? { narration: { summary: '测试摘要' } }
                  : { ...MIN_ANA, decision: DEC, invalidation: {
                    kind: 'price', price: 7.69, id: 'K.stop', dir: '下', becomes: '不建仓', why: '收盘跌破 7.69 元，这套赔率的前提就不成立',
                  } };
                return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
              };
              const m4 = await globalThis.__mountLive(entry, 'CanAdd', { code: 'sz002739', autoOpen: true });
              const body4 = JSON.stringify(m4.tree);
              check('改口条件块渲染出来并带类型', m4.all((n) => n.props?.['data-inv'] !== undefined).length === 1,
                String(m4.all((n) => n.props?.['data-inv'] !== undefined).length));
              check('那一行写清方向、价位与改成什么', body4.includes('跌破 7.69 元') && body4.includes('不建仓'), '');
              check('同时把「为什么它能改动作」写在下面', body4.includes('前提就不成立'), '');
            } finally { globalThis.fetch = old4; }

          // 十次结果：次数、合计、连亏三行都在，数字来自程序
          {
            const old5 = globalThis.fetch;
            try {
              globalThis.fetch = async (url) => {
                const payload = String(url).includes('/narrate')
                  ? { narration: { summary: '测试摘要' } }
                  : { ...MIN_ANA, decision: DEC, outcome: {
                    trials: 10, nWin: 5, nLose: 3, nFlat: 2, winR: 0.78, loseR: 1,
                    evR: 0.03, totalR: 0.3, planTotalR: 0.55, riskPct: 1, totalPct: 0.3,
                    maxLoseStreak: 4, streakPct: 6.4,
                  } };
                return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
              };
              const m5 = await globalThis.__mountLive(entry, 'CanAdd', { code: 'sz002739', autoOpen: true });
              const body5 = JSON.stringify(m5.tree);
              const n5 = m5.all((n) => n.props?.['data-oc'] !== undefined).length;
              check('十次结果块渲染出来并带 5-3-2', n5 === 1 && body5.includes('5-3-2'), String(n5));
  // 四种做法与止损对照也照原型补了两张图（用户要求「照原型干」）
  // 五问照原型改成五格：答案一行大字，理由折进 details
  // 付费档的 Key 在设置页里能填（以前只能手改 config.json）
  check('设置页有「今日投资 API Key」一栏，且只写不回显',
    /"data-iv-input": "1"/.test(SRC) && /type: "password"/.test(SRC)
    && /value: ivDraft/.test(SRC), '');
  check('保存时把草稿里的 key 并进 investoday（空即不变由宿主保证）',
    /investoday: \{ \.\.\.\(draft\.investoday \?\? \{\}\), apiKey: String\(ivDraft\)\.trim\(\) \}/.test(SRC), '');
  check('界面上的注册入口不带邀请码（邀请码只在 README，且有披露）',
    /const IV_REG_URL = "https:\/\/data-api\.investoday\.net";/.test(SRC), '');
  check('五问是格子，每格一问、答案与折叠理由分开',
    /"data-adv-grid"/.test(SRC) && /skd-adv-cell/.test(SRC) && /skd-adv-why/.test(SRC), '');
  check('五格是 auto-fit，窄了自动落一列',
    /skd-adv-grid\{display:grid;grid-template-columns:repeat\(auto-fit/.test(SRC), '');
  check('旧的竖排三段（skd-adv-row / skd-adv-t）已不再渲染',
    !/className: "skd-adv-row"/.test(SRC) && !/className: "skd-adv-t"/.test(SRC), '');
  check('四种做法有双向柱：中线 + 左亏右赚 + 期望列',
    /"data-opt-x": t\.rows\.length/.test(SRC) && /skd-opt-x-zero/.test(SRC)
    && /skd-opt-x-up/.test(SRC) && /skd-opt-x-down/.test(SRC), '');
  check('双向柱宽度按最大金额归一，且取整到两位（不长小数）',
    /Math\.abs\(Number\(r\.ifUp\)/.test(SRC) && /\.toFixed\(2\)\}%/.test(SRC), '');
  check('止损对照每行带迷你条，最优行标「最接近现在」',
    /skd-ss-mini/.test(SRC) && /data-ss-nearest/.test(SRC), '');
                // 次数不再是文字，改成十个小方块：块上的字只有「赚 / 亏 / 平」，次数在 aria-label 与合计里
  const dots5 = (function () { const hit = []; const walk = (n) => { if (!n || typeof n !== 'object') return;
    if (n.props && n.props['data-oc-dots']) hit.push(n); for (const c of n.children ?? []) walk(c);
    if (n.props && n.props.children) walk(n.props.children); }; walk(m5.tree); return hit; })();
  check('十次画成十个小方块（顺序：赚在前、亏其次、平在后）',
    dots5.length === 1 && dots5[0].props['data-oc-dots'] === '5-3-2',
    dots5.length ? String(dots5[0].props['data-oc-dots']) : '没找到');
  check('块上的字只有赚 / 亏 / 平，赔率写在 title 里', (function () {
    const kids = dots5[0]?.children ?? [];
    const words = kids.map((k) => (typeof k === 'string' ? k : k?.children?.[0])).join(',');
    return kids.length === 10 && words === '赚,赚,赚,赚,赚,亏,亏,亏,平,平'
      && String(kids[0]?.props?.title ?? '').includes('0.78'); })());
              check('写出合计与连亏', body5.includes('0.3 R') && body5.includes('连亏 4 次'), '');
              check('带上「不是十只票」的假设', body5.includes('不是十只票'), '');
            } finally { globalThis.fetch = old5; }
          // 四种做法并排：四行、带 key、能看到「先到上方/下方/期望」三个数
          {
            const old6 = globalThis.fetch;
            try {
              const table = compareOptions({
                close: 8.05, shares: 1000, up: 8.35, down: 7.69,
                tree: { pUp: 50.2, pDown: 33.7, pFlat: 16.1 },
              });
              globalThis.fetch = async (url) => {
                const payload = String(url).includes('/narrate')
                  ? { narration: { summary: '测试摘要' } }
                  : { ...MIN_ANA, decision: DEC, options: table };
                return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
              };
              const m6 = await globalThis.__mountLive(entry, 'CanAdd', { code: 'sz002739', autoOpen: true });
              const rows6 = m6.all((n) => n.props?.['data-op-row'] !== undefined).map((n) => n.props['data-op-row']);
              check('四种做法一行一种', rows6.length === 4 && ['hold', 'add', 'trim', 'exit'].every((k2) => rows6.includes(k2)), rows6.join(','));
              const body6 = JSON.stringify(m6.tree);
              check('表头三列都在', body6.includes('先到上方') && body6.includes('先到下方') && body6.includes('期望'), '');
              check('不动那一行写出了它的代价（不再是「没有代价的默认选项」）', body6.includes('"不动"'), '');
            } finally { globalThis.fetch = old6; }
          // 总起句：四句都在，顺序是「做什么 → 改口 → 十次 → 四种做法」
          {
            const old7 = globalThis.fetch;
            try {
              const table = compareOptions({ close: 8.05, shares: 1000, up: 8.35, down: 7.69, tree: { pUp: 50.2, pDown: 33.7, pFlat: 16.1 } });
              const brief = briefing({
                code: "sz002739", name: "测试股", position: { held: true, shares: 1000 },
                decision: { ...DEC, stance: { side: "hold", key: "hold" }, ev: { point: 0.03 }, ratio: 1.2 },
                invalidation: { kind: "price", price: 7.69, dir: "下", becomes: "离场", why: "收盘跌破就走" },
                outcome: null, options: table,
              });
              globalThis.fetch = async (url) => {
                const payload = String(url).includes("/narrate")
                  ? { narration: { summary: "测试摘要" } }
                  : { ...MIN_ANA, decision: DEC, options: table, brief };
                return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
              };
              const m7 = await globalThis.__mountLive(entry, "CanAdd", { code: "sz002739", autoOpen: true });
              const ids7 = m7.all((n) => n.props?.["data-br"] !== undefined).map((n) => n.props["data-br"]);
              // 总起多了一句「下单」：它排在最前 —— 复盘里唯一稳定的效应是「挂在价上」，
// 所以第一句必须是单子挂在哪，而不是「今天该不该动手」
  check("总起四句都渲染出来（下单在最前）", ids7.join(",") === "BR.order,BR.do,BR.flip,BR.opts", ids7.join(","));
              const body7 = JSON.stringify(m7.tree);
              check("第一句含「今天：」与动作", body7.includes("今天：") && body7.includes("持有"), "");
              check("改口那句带价位", body7.includes("7.69"), "");
            } finally { globalThis.fetch = old7; }
          // 支持与反对：七行都在，标记分支持/反对/判不了
          {
            const old8 = globalThis.fetch;
            try {
              const bb = {
                items: [
                  { key: "BB.edge", side: "bull", state: "ok", text: "形态有正边缘" },
                  { key: "BB.ev", side: "bear", state: "ok", text: "期望 -0.01 R，不是正的" },
                  { key: "BB.risk", side: "none", state: "unk", text: "没查公告，不等于没有" },
                ],
                bull: 1, bear: 1, unknown: 1,
              };
              globalThis.fetch = async (url) => {
                const payload = String(url).includes("/narrate")
                  ? { narration: { summary: "测试摘要" } }
                  : { ...MIN_ANA, decision: DEC, balance: bb };
                return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
              };
              const m8 = await globalThis.__mountLive(entry, "CanAdd", { code: "sz002739", autoOpen: true });
              const rows8 = m8.all((n) => n.props?.["data-bb"] !== undefined).map((n) => n.props["data-bb"]);
              check("账本三行都渲染", rows8.join(",") === "BB.edge,BB.ev,BB.risk", rows8.join(","));
              const body8 = JSON.stringify(m8.tree);
              // 「判不了」拆成两种说法：样本不够 / 这次没查
  check("三种标记都出现（支持 / 反对 / 样本不够）",
    body8.includes("支持") && body8.includes("反对") && body8.includes("样本不够"), body8.slice(0, 200));
              check("汇总句点破条数不代表结论", body8.includes("条数不代表结论") || body8.includes("分量不同"), "");
            } finally { globalThis.fetch = old8; }
          // 持有体验：三行都在
          {
            const old9 = globalThis.fetch;
            try {
              const pain = { items: [
                { key: "PN.stop", text: "按纪律走的那一天：每股亏 0.36 元", money: 359.84 },
                { key: "PN.worse", text: "不止损的话：最深到 -13.55%", money: 1090.77 },
                { key: "PN.time", text: "到上方中位 2 天；先到不等于落袋", money: null },
              ] };
              globalThis.fetch = async (url) => {
                const payload = String(url).includes("/narrate")
                  ? { narration: { summary: "测试摘要" } }
                  : { ...MIN_ANA, decision: DEC, pain };
                return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
              };
              const m9 = await globalThis.__mountLive(entry, "CanAdd", { code: "sz002739", autoOpen: true });
              const rows9 = m9.all((n) => n.props?.["data-pn"] !== undefined).map((n) => n.props["data-pn"]);
              check("持有体验三行都渲染", rows9.join(",") === "PN.stop,PN.worse,PN.time", rows9.join(","));
              const body9 = JSON.stringify(m9.tree);
              check("带上「不止损」那段最深跌幅", body9.includes("-13.55%"), "");
            } finally { globalThis.fetch = old9; }
          // 等的代价：三行都在，且不再把「等」画成免费
          {
            const old10 = globalThis.fetch;
            try {
              const waiting = { items: [
                { key: "WT.dear", text: "等到 8.35 才买，等于比今天贵 3.86%" },
                { key: "WT.miss", text: "有 50.2% 的样本先往上走" },
                { key: "WT.flat", text: "还有 16.1% 的样本到期末两边都没碰" },
              ] };
              globalThis.fetch = async (url) => {
                const payload = String(url).includes("/narrate")
                  ? { narration: { summary: "测试摘要" } }
                  : { ...MIN_ANA, decision: DEC, waiting };
                return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
              };
              const m10 = await globalThis.__mountLive(entry, "CanAdd", { code: "sz002739", autoOpen: true });
              const rows10 = m10.all((n) => n.props?.["data-wt-key"] !== undefined).map((n) => n.props["data-wt-key"]);
              check("等的代价三行都渲染", rows10.join(",") === "WT.dear,WT.miss,WT.flat", rows10.join(","));
              check("写出「买贵」那个数", JSON.stringify(m10.tree).includes("3.86%"), "");
            } finally { globalThis.fetch = old10; }
          // 四种做法：点一行换明细，三条走法的概率与金额都在
          {
            const old11 = globalThis.fetch;
            try {
              const options = {
                rows: [
                  { key: "hold", label: "不动", sharesAfter: 1000, ifUp: 300, ifDown: -360, ifFlat: -30.59, ev: 24.36, pUp: 50.2, pDown: 33.7, pFlat: 16.1, maePct: -6.7, maeYuan: -541.52 },
                  { key: "add", label: "加一半（+500 股）", sharesAfter: 1500, ifUp: 450, ifDown: -540, ifFlat: -45.89, ev: 36.53, pUp: 50.2, pDown: 33.7, pFlat: 16.1, maePct: -6.7, maeYuan: -812.28 },
                  { key: "exit", label: "清仓", sharesAfter: 0, ifUp: 0, ifDown: -0, ifFlat: -0, ev: 0, pUp: 50.2, pDown: 33.7, pFlat: 16.1, maePct: null, maeYuan: null },
                ],
                best: "add", note: "加仓不提高胜率，只放大同一次下注", pUp: 50.2, pDown: 33.7, pFlat: 16.1, flatPct: -0.38, flatKnown: true,
              };
              globalThis.fetch = async (url) => {
                const payload = String(url).includes("/narrate")
                  ? { narration: { summary: "测试摘要" } }
                  : { ...MIN_ANA, decision: DEC, options, hist: { day: { years: 3.3, pct: 16.5, fromHigh: -24.38 } }, liq: { avgLots: 374515, ratioPct: 0.53 }, prevView: { date: "2026-10-21", diff: { changed: true, from: "build-thin", to: "wait-ev", fromSide: "build-trial", toSide: "wait", diffs: [{ key: "ev", text: "期望 0.05R → -0.11R（跨过 0，方向变了）" }] } } };
                return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
              };
              const m11 = await globalThis.__mountLive(entry, "CanAdd", { code: "sz002739", autoOpen: true });
              // 默认跟「期望最高」那一行走
              const sel0 = m11.all((n) => n.props?.["data-op-detail"] !== undefined).map((n) => n.props["data-op-detail"]);
              check("默认点开期望最高的那一行", sel0.join(",") === "add", sel0.join(","));
              const bars0 = m11.all((n) => n.props?.["data-op-bar"] !== undefined).map((n) => n.props["data-op-bar"]);
              check("三条走法各一根条", bars0.join(",") === "up,flat,down", bars0.join(","));
              const body0 = JSON.stringify(m11.tree);
              check("点开的面板里有概率与金额", body0.includes("50.2%") && body0.includes("+450"), "");
              // 改口行：有 prevView 才印，改了口要给「从哪到哪」，没改口也要说「没改」
              {
                const withWc = await globalThis.__mountLive(entry, "CanAdd", { code: "sz002739", autoOpen: true });
                const wc = withWc.all((n) => n.props?.["data-wc"] !== undefined);
                check("有 prevView 时渲染一行改口对比", wc.length === 1 && wc[0].props["data-wc"] === "1", JSON.stringify(wc.map((x) => x.props["data-wc"])));
                const txt = JSON.stringify(wc[0]?.children ?? "");
  
              // 长期位置与可执行性：这两条必须与事实表同源，且没数据时不要印空行
              {
                const withCtx = await globalThis.__mountLive(entry, "CanAdd", { code: "sz002739", autoOpen: true });
                const hist = withCtx.all((n) => n.props?.["data-hist"] !== undefined);
                const liq = withCtx.all((n) => n.props?.["data-liq"] !== undefined);
                check("卡片给了长期位置一行", hist.length === 1, String(hist.length));
                check("卡片给了可执行性一行", liq.length === 1, String(liq.length));
                const htxt = JSON.stringify(hist[0]?.children ?? "");
                check("长期位置写明了「近几年」与分位", /年/.test(htxt) && /%/.test(htxt), htxt.slice(0, 80));
                const ltxt = JSON.stringify(liq[0]?.children ?? "");
                check("可执行性写明了日均与占比", /手/.test(ltxt) && /%/.test(ltxt), ltxt.slice(0, 80));
              }
              check("改口行写出中文从哪到哪（不印英文 key）", /改口/.test(txt) && /（2026-10-21）/.test(txt) && /→/.test(txt) && !/build-thin/.test(txt), txt.slice(0, 90));
              }
              // 途中：终点金额会把回撤藏起来，所以点开的行还要给「过程中位最深浮亏」
              const mae0 = m11.all((n) => n.props?.["data-op-mae"] !== undefined).map((n) => ({ k: n.props["data-op-mae"], t: JSON.stringify(n.children ?? n.props?.children ?? "") }));
              check("点开的行给了途中最深浮亏（清仓那行不给）", mae0.length === 1 && mae0[0].k === "add", JSON.stringify(mae0.map((x) => x.k)));
              check("浮亏既有百分比也有金额", /-?\d+\.\d%/.test(mae0[0]?.t ?? "") && /元/.test(mae0[0]?.t ?? ""), (mae0[0]?.t ?? "").slice(0, 80));
              const holdRow = m11.find((n) => n.props?.["data-op-row"] === "hold");
              check("表格行可点", Boolean(holdRow?.props?.onClick), String(Boolean(holdRow?.props?.onClick)));
              // 上面那条只证明「挂了 onClick」，不证明点下去有用。这里真的点一次：
              // 明细标题、金额、每根条都要换成那一行的，而且「期望最高」那一行的标记不能丢。
              holdRow.props.onClick();
              const after = await m11.flush?.() ?? m11;
              const sel1 = after.all((n) => n.props?.["data-op-detail"] !== undefined).map((n) => n.props["data-op-detail"]);
              check("点「不动」之后明细换成不动", sel1.join(",") === "hold", sel1.join(","));
              const body1 = JSON.stringify(after.tree);
              check("明细里的金额跟着换（+300 / -360）", body1.includes("+300") && body1.includes("-360"), "");
              check("概率不因选择而变（这是「概率不动、金额变」那条设计）",
                body1.includes("50.2%") && body1.includes("33.7%") && body1.includes("16.1%"), "");
              const bestMark = after.all((n) => String(n.props?.className ?? "").includes("skd-op-best")).length;
              check("换选之后「期望最高」的标记还在", bestMark >= 1, String(bestMark));
              const curMark = after.all((n) => n.props?.["data-op-on"] === "1").map((n) => n.props?.["data-op-row"]);
              check("当前选中的行只有一个", curMark.join(",") === "hold", curMark.join(","));
            } finally { globalThis.fetch = old11; }
          }
          }
          }
          }
          }
          }
          }
          }
            } finally { globalThis.fetch = old3; }
          }
        } finally { globalThis.fetch = old2; }
      }
    } finally { globalThis.fetch = oldFetch; }
  }

  // 指数那一屏：不能出现加仓门槛、持仓提示、决策块，只留一句说明
  if (globalThis.__mountLive) {
    const oldFetch = globalThis.fetch;
    try {
      globalThis.fetch = async (url) => {
        const payload = String(url).includes('/narrate')
          ? { narration: { summary: '测试摘要' } }
          : { ...MIN_ANA, isIndex: true, decision: null, hold: null, exit: null };
        return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
      };
      const m = await globalThis.__mountLive(entry, 'CanAdd', { code: 'sh000001', autoOpen: true });
      const idx = m.all((n) => n.props?.['data-idx'] === '1');
      check('指数时最前面有一句「指数不能买卖」', idx.length === 1, String(idx.length));
      check('指数时没有决策块', m.all((n) => n.props?.['data-dec'] !== undefined).length === 0, '');
      check('指数时没有概率图', m.all((n) => n.props?.className === 'skd-sc-row').length === 0, '');
      check('指数时不画加仓四条门槛（源码闸门）',
        /const gates = d && open && !d\.isIndex/.test(SRC) && /d\?\.isIndex\) return null/.test(SRC), '');
    } finally { globalThis.fetch = oldFetch; }
  }

  // ---- 四种做法 × 三种走法：点开一个做法，要同时看到「多大可能」和「真发生了怎么办」
  //
  // 用户的诉求是「点开每种情况看概率」，而概率在四种做法那块、做法在解读那块，
  // 中间隔着一屏。把两边并排放进同一个点开动作里，才算回答了他的问题。
  if (globalThis.__mountLive) {
    const oldFetch = globalThis.fetch;
    try {
      const options = {
        rows: [
          { key: "hold", label: "不动", sharesAfter: 1000, ifUp: 300, ifDown: -360, ifFlat: -30.59, ev: 24.36, pUp: 50.2, pDown: 33.7, pFlat: 16.1 },
          { key: "add", label: "加一半", sharesAfter: 1500, ifUp: 450, ifDown: -540, ifFlat: -45.89, ev: 36.53, pUp: 50.2, pDown: 33.7, pFlat: 16.1 },
        ],
        best: "add", note: "换做法只改金额，不改概率", pUp: 50.2, pDown: 33.7, pFlat: 16.1, flatPct: -0.38, flatKnown: true,
      };
      const mountWith = async (narration, code = "sz002739") => {
        globalThis.fetch = async (url) => {
          const payload = String(url).includes("/narrate")
            ? { narration }
            : { ...MIN_ANA, decision: DEC, options };
          return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
        };
        return globalThis.__mountLive(entry, "CanAdd", { code, autoOpen: true });
      };
      // 先灌缓存：面板与 NarrBlock 的初始状态都从 narrStore 里取，
      // 这样测的才是「解读已经在屏幕上」的真实情形，而不是「等它自己取」。
      narrStore.set("sz002739", true, { narration: {
        summary: "测试摘要",
        paths: [
          { sc: "up", text: "先到上方就别追，那段是它在消化压力" },
          { sc: "down", text: "先去下方就等它到止损附近再看" },
          { sc: "flat", text: "两边都没碰就继续等" },
        ],
      } }, null);
      const withPaths = await mountWith({
        summary: "测试摘要",
        paths: [
          { sc: "up", text: "先到上方就别追，那段是它在消化压力" },
          { sc: "down", text: "先去下方就等它到止损附近再看" },
          { sc: "flat", text: "两边都没碰就继续等" },
        ],
      });
      const dos = withPaths.all((n) => n.props?.["data-op-do"] !== undefined).map((n) => n.props["data-op-do"]);
      check("每种走法下面都写了「该做什么」", dos.join(",") === "up,flat,down", dos.join(","));
      const body = JSON.stringify(withPaths.tree);
      check("点开的面板里能同时看到概率与做法",
        body.includes("50.2%") && body.includes("先到上方就别追"), "");
      const noPaths = await mountWith({ summary: "测试摘要" }, "sh600519");
      const dos2 = noPaths.all((n) => n.props?.["data-op-do"] !== undefined);
      check("解读还没回来时只画概率，不画一条空的做法", dos2.length === 0, String(dos2.length));
      const probRows = noPaths.all((n) => n.props?.["data-op-bar"] !== undefined).map((n) => n.props["data-op-bar"]);
      check("没有解读时三根概率条照旧在", probRows.join(",") === "up,flat,down", probRows.join(","));
    } finally { globalThis.fetch = oldFetch; }
  }

  // ---- 个股诊断：付费档独有的四维得分对照条
  if (globalThis.__mountLive) {
    const oldFetch = globalThis.fetch;
    try {
      const DG = {
        total: 61.6703, totalRef: 63.5289,
        items: [
          { key: 'fin', label: '财务面', score: 67.2487, ref: 59.7682, delta: 7.4805 },
          { key: 'tech', label: '技术面', score: 57.0862, ref: 68.6865, delta: -11.6003 },
          { key: 'emotion', label: '情绪面', score: 54.1032, ref: 70.558, delta: -16.4548 },
          { key: 'ind', label: '赛道', score: 37.7902, ref: 53.0644, delta: -15.2742 },
        ],
        best: { label: '财务面', delta: 7.4805 },
        worst: { label: '情绪面', delta: -16.4548 },
        industry: { lv1: '传媒', lv2: '影视院线', lv3: '院线' },
      };
      const mountWith = async (extra) => {
        globalThis.fetch = async (url) => {
          const payload = String(url).includes('/narrate')
            ? { narration: { summary: '测试摘要' } }
            : { ...MIN_ANA, decision: DEC, ...extra };
          return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
        };
        return globalThis.__mountLive(entry, 'CanAdd', { code: 'sz002739', autoOpen: true });
      };
      const withDg = await mountWith({ iv: { diagnosis: DG, errors: {} } });
      const rows = withDg.all((n) => n.props?.['data-dg'] === 'row');
      check('个股诊断画出四行，键是 fin/tech/emotion/ind',
        rows.map((r) => r.props['data-k']).join(',') === 'fin,tech,emotion,ind',
        rows.map((r) => r.props['data-k']).join(','));
      check('条宽就是得分本身，参照线画在参照值的位置', (() => {
        const fin = rows.find((r) => r.props['data-k'] === 'fin');
        const s = JSON.stringify(fin);
        return s.includes('"width":"67.2487%"') && s.includes('"left":"59.7682%"');
      })(), JSON.stringify(rows.find((r) => r.props['data-k'] === 'fin') ?? {}).slice(0, 260));
      const dgText = JSON.stringify(withDg.tree);
      check('块头写明这是外部评分，不是本站判定', dgText.includes('不是本站判定'));
      check('给出综合分与参照', dgText.includes('61.7') && dgText.includes('63.5'));
      check('差额写成「高/低多少分」，不写成「强于/弱于同行」',
        dgText.includes('高 7.5 分') && dgText.includes('低 16.5 分') && !dgText.includes('强于同行'), '');
      check('最靠上/最靠下那一句用中文名而不是键', dgText.includes('最靠上的是财务面'), (dgText.match(/最靠上[^"]{0,40}/) ?? ['没找到'])[0]);
      check('注明参照值不是同行平均值', dgText.includes('参照值不是同行平均值'), '');
      check('带上所属行业（申万三级）', dgText.includes('传媒/影视院线/院线'), '');
      // 免费档与空数据：整块不出现，不许留一个空壳
      const noDg = await mountWith({});
      check('没有诊断数据时整块不出现', noDg.all((n) => n.props?.['data-dg'] !== undefined).length === 0,
        String(noDg.all((n) => n.props?.['data-dg'] !== undefined).length));
      check('诊断块有源码闸门（没 diagnosis 就 return null）', /if \(!dg \|\| !Array\.isArray\(dg\.items\)/.test(SRC), '');
    } finally { globalThis.fetch = oldFetch; }
  }

  // ---- 被套回本：套住了才有的那一行，紧挨着浮亏
  if (globalThis.__mountLive) {
    const oldFetch = globalThis.fetch;
    try {
      const RC = {
        dropPct: 9.6629,
        rows: [
          { id: 'REC.5d', horizon: 5, n: 155, rate: 4.5161, ci: [2.2045, 9.0278], medianDays: 3, ddMedian: -11.68, ddWorstDecile: -15.43 },
          { id: 'REC.10d', horizon: 10, n: 77, rate: 11.6883, ci: [6.2725, 20.7453], medianDays: 6, ddMedian: -12.78, ddWorstDecile: -18.38 },
          { id: 'REC.20d', horizon: 20, n: 38, rate: 23.6842, ci: [12.9936, 39.2071], medianDays: 10, ddMedian: -13.84, ddWorstDecile: -22.37 },
          { id: 'REC.60d', horizon: 60, n: 12, rate: 50, ci: [25.3778, 74.6222], medianDays: 29.5, ddMedian: -20.63, ddWorstDecile: -28.06 },
        ],
      };
      const HELD = {
        ...MIN_ANA, decision: DEC,
        hold: { state: 'hold', cost: 8.9, floatPct: -9.66, stop: 7.69, ma10: 8.2, close: 8.05 },
        position: { held: true, cost: 8.9, shares: 1000 },
        recovery: RC,
      };
      globalThis.fetch = async (url) => {
        const payload = String(url).includes('/narrate')
          ? { narration: { summary: '测试摘要' } }
          : HELD;
        return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
      };
      const m = await globalThis.__mountLive(entry, 'CanAdd', { code: 'sz002739', autoOpen: true });
      const row = m.all((n) => n.props?.['data-rec'] === '1');
      check('套住时画出「多久能回到成本之上」一行', row.length === 1, String(row.length));
      const t = JSON.stringify(m.tree);
      check('10 日与 20 日两个回本比例都露出来了', t.includes('11.7%') && t.includes('23.7%'), '');
      check('同时给样本量（23.7% 后面是 38 次）', t.includes('38'), '');
      check('样本不足 15 次时标「样本偏少」（这一份 20 日档是 38 次，不该标）', !/样本偏少[^"]*38/.test(t), '');

      // 空仓：整行不出现
      globalThis.fetch = async (url) => {
        const payload = String(url).includes('/narrate')
          ? { narration: { summary: '测试摘要' } }
          : { ...MIN_ANA, decision: DEC, recovery: null, position: { held: false } };
        return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
      };
      const m2 = await globalThis.__mountLive(entry, 'CanAdd', { code: 'sz002739', autoOpen: true });
      check('空仓时那一行不出现', m2.all((n) => n.props?.['data-rec'] !== undefined).length === 0,
        String(m2.all((n) => n.props?.['data-rec'] !== undefined).length));
      check('回本行有源码闸门（没 rows 就不画）', /if \(!rc\?\.rows\?\.length\) return null/.test(SRC), '');
    } finally { globalThis.fetch = oldFetch; }
  }

  // ---- 止损已跌破：概率图里那个更低的价必须标明是临时尺度
  if (globalThis.__mountLive) {
    const oldFetch = globalThis.fetch;
    try {
      const D2 = { ...DEC, down: { ...DEC.down, id: 'D.atr', price: 7.65, synthetic: true, pct: 4.85, distPct: -4.85 } };
      globalThis.fetch = async (url) => {
        const payload = String(url).includes('/narrate')
          ? { narration: { summary: '测试摘要' } }
          : { ...MIN_ANA, decision: D2 };
        return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
      };
      const m = await globalThis.__mountLive(entry, 'CanAdd', { code: 'sz002739', autoOpen: true });
      const syn = m.all((n) => n.props?.['data-syn'] === '1');
      // 默认选中的是「先到上方」，所以要切到 down 才看得到这一行 —— 这里只验证：存在闸门、
      // 且切到 down 时会出现。直接用源码闸门 + 静态断言，避免依赖点击状态
      check('临时尺度说明有源码闸门（down 且 synthetic 才画）',
        /cur\.sc === "down" && dec\.down\.synthetic/.test(SRC), String(syn.length));
      check('文案里说清「不是你原本的止损位」', /不是你原本的止损位/.test(SRC), '');
    } finally { globalThis.fetch = oldFetch; }
  }

  // ---- 照结论做，钱会变成多少：界面压成两行
  if (globalThis.__mountLive) {
    const oldFetch = globalThis.fetch;
    try {
      const HELD2 = {
        ...MIN_ANA, decision: { ...DEC, stance: { side: 'exit', key: 'exit-stop' } },
        hold: { state: 'stop', cost: 8.9, floatPct: -9.66, stop: 8.46, stopId: 'cost×0.95', ma10: 8.31, close: 8.04 },
        position: { held: true, cost: 8.9, shares: 1000 },
        acts: {
          out: { shares: 1000, realized: -860, forgoUp: 310, savedDown: 390 },
          addBlocked: true,
          add: null,
          trim: { trimShares: 500, left: 500, realized: -430, leftLoss: -625, totalIfStopped: -1055, forgoUp: 155, savedDown: 195 },
        },
      };
      globalThis.fetch = async (url) => {
        const payload = String(url).includes('/narrate')
          ? { narration: { summary: '测试摘要' } }
          : HELD2;
        return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
      };
      const m = await globalThis.__mountLive(entry, 'CanAdd', { code: 'sz002739', autoOpen: true });
      const out = m.all((n) => n.props?.['data-act'] === 'out');
      const trim = m.all((n) => n.props?.['data-act'] === 'trim');
      const addno = m.all((n) => n.props?.['data-act'] === 'addno');
      check('清仓结论下画出「全卖」那一行', out.length === 1, String(out.length));
      check('同时画出「只减一半」那一行', trim.length === 1, String(trim.length));
      check('加仓被门槛挡住时画出说明行，而不是一个空位', addno.length === 1, String(addno.length));
      const t = JSON.stringify(m.tree);
      check('全卖那行给出兑现与少赚少亏三个数', t.includes('-860.00') && t.includes('390.00') && t.includes('310.00'), '');
      check('减半那行给出总账', t.includes('-1055.00'), '');
      // 界面上兑现/亏损是带符号的金额；事实表里「少亏/少赚」不带符号，两处口径不同但都自洽
      check('金额按正负号渲染（源码里有 v < 0 ? "-" : "+"）', /v < 0 \? "-" : "\+"/.test(SRC), '');
      check('钱数块有源码闸门（没 acts 就整块不画）', /const ac = d\?\.acts;/.test(SRC) && /if \(!ac\) return null;/.test(SRC), '');

      // 空仓：整块不出现
      globalThis.fetch = async (url) => {
        const payload = String(url).includes('/narrate')
          ? { narration: { summary: '测试摘要' } }
          : { ...MIN_ANA, decision: DEC, acts: null, position: { held: false } };
        return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
      };
      const m2 = await globalThis.__mountLive(entry, 'CanAdd', { code: 'sz002739', autoOpen: true });
      check('没有 acts 时一行都不出现',
        m2.all((n) => n.props?.['data-act'] !== undefined).length === 0,
        String(m2.all((n) => n.props?.['data-act'] !== undefined).length));

      // 仓位上限：有折扣时数字后面标出折扣倍数，且与事实表的折后值一致
      globalThis.fetch = async (url) => {
        const payload = String(url).includes('/narrate')
          ? { narration: { summary: '测试摘要' } }
          : { ...MIN_ANA, decision: { ...DEC, sizing: { riskBudgetPct: 1, riskPct: 4.85, maxPositionPct: 15.5, basePositionPct: 20.6, regimeScale: 0.75, regimeRatio: 0.75, regimeCapped: false, regimeN: 17, regimeLabel: '大盘弱档' } } };
        return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
      };
      const m3 = await globalThis.__mountLive(entry, 'CanAdd', { code: 'sz002739', autoOpen: true });
      const t3 = JSON.stringify(m3.tree);
      check('仓位行用的是折后数字（不是折前）', t3.includes('15.5%') && !t3.includes('20.6%'), '');
      check('仓位行标出「已按大盘缩」', t3.includes('已按大盘缩') && t3.includes('0.75'), '');
      // 换持有期会不会整屏白一下：用户问过「切换这个会导致全白重新计算吗」。
      // 服务端确实要按新档重算，但界面不该把已经看过的内容先撕掉 —— 保留旧数 + 一条提示
      {
        const realFetch = globalThis.fetch;
        let release = null;
        const gate = new Promise((r) => { release = r; });
        let seen = 0; // 只数 /analysis 的调用次数：/iv-cost 也走 fetch，把它算进来会让第一次取数就挂住
        globalThis.fetch = async (url) => {
          if (String(url).includes('/analysis')) seen += 1;
          if (seen > 1) await gate;
          const payload = String(url).includes('/narrate')
            ? { narration: { summary: '测试摘要' } }
            : { ...MIN_ANA, decision: { ...DEC, sizing: { riskBudgetPct: 1, riskPct: 4.85, maxPositionPct: 15.5 } } };
          return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
        };
        const mH = await globalThis.__mountLive(entry, 'CanAdd', { code: 'sz002739', autoOpen: true });
        const hasDec = () => mH.all((n) => n.props?.['data-dec'] !== undefined).length;
        check('换档前决策块在', hasDec() === 1, String(hasDec()));
        await mH.click(mH.all((n) => n.props?.['data-hz'] === '20')[0]);
        check('换档重算时不清屏（决策块还在）', hasDec() === 1, String(hasDec()));
        check('换档时挂一条「正在重算」提示',
          mH.all((n) => n.props?.['data-recalc'] === '1').length === 1, '');
        check('提示里点名是哪一档', texts(mH.tree).join('|').includes('20 日这一档'), '');
        release();
        await new Promise((r) => setTimeout(r, 10));
        await mH.flush();
        check('重算回来后提示消失',
          mH.all((n) => n.props?.['data-recalc'] === '1').length === 0, '');
        globalThis.fetch = realFetch;
      }

      // 三档持有期结论不一致时点出来；一致时不画（三个一样的词只是噪音）
      const HZ = [
        { horizon: 5, ok: true, n: 155, isPrimary: false, ev: { point: -0.06, beWin: 52 }, stance: { side: 'wait' } },
        { horizon: 10, ok: true, n: 77, isPrimary: true, ev: { point: 0.01, beWin: 56 }, stance: { side: 'wait' } },
        { horizon: 20, ok: true, n: 38, isPrimary: false, ev: { point: 0.04, beWin: 55 }, stance: { side: 'build-trial' } },
      ];
      globalThis.fetch = async (url) => {
        const payload = String(url).includes('/narrate')
          ? { narration: { summary: '测试摘要' } }
          : { ...MIN_ANA, decision: { ...DEC, byHorizon: HZ } };
        return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
      };
      const m4 = await globalThis.__mountLive(entry, 'CanAdd', { code: 'sz002739', autoOpen: true });
      const diffRow = m4.all((n) => n.props?.['data-hzdiff'] === '1');
      check('三档结论不一致时画一行', diffRow.length === 1, String(diffRow.length));
      const t4 = JSON.stringify(m4.tree);
      check('这一行把三档的结论词都写出来', t4.includes('换持有期结论会变') && /5日/.test(t4) && /20日/.test(t4), '');
      // 一致时那一行不该出现
      globalThis.fetch = async (url) => {
        const payload = String(url).includes('/narrate')
          ? { narration: { summary: '测试摘要' } }
          : { ...MIN_ANA, decision: { ...DEC, byHorizon: HZ.map((h) => ({ ...h, stance: { side: 'wait' } })) } };
        return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) };
      };
      const m5 = await globalThis.__mountLive(entry, 'CanAdd', { code: 'sz002739', autoOpen: true });
      check('三档结论一致时不画', m5.all((n) => n.props?.['data-hzdiff'] === '1').length === 0, '');
    } finally { globalThis.fetch = oldFetch; }
  }
}

// ---- 五问判定词 ↔ 颜色：宿主侧词表与客户端颜色表必须对得上 ---------------------
// 词表在 lib/narrate.js，颜色在 client.js 的 ADV_TONE。漏一个的后果是「词能显示但颜色是灰的」，
// 界面不报错，只是最重的结论看起来最不显眼 —— 以前「不行」就是这样。
{
  const toneOf = (word) => {
    const m = new RegExp(`${word}\\s*:\\s*"([^"]+)"`).exec(SRC);
    return m ? m[1] : null;
  };
  const all = Object.values(ADVICE_VERDICT).flat();
  const missing = all.filter((w) => !toneOf(w));
  check('词表里的每个判定词都有颜色（漏一个就会掉进默认的淡灰）',
    missing.length === 0, `缺：${missing.join('、')}`);
  check('「不行」是最重的一档，用 error 色而不是默认灰',
    toneOf('不行') === 'skd-adv-v-no', String(toneOf('不行')));
  check('「清仓」同属最重一档', toneOf('清仓') === 'skd-adv-v-no', String(toneOf('清仓')));
  check('最重那一档的样式真的定义了',
    /\.skd-adv-v-no\s*\{[^}]*state-error/.test(SRC), '');
  check('「数据不够」显式用淡色，不是靠默认兜底',
    toneOf('数据不够') === 'skd-adv-v-muted', String(toneOf('数据不够')));
  check('同档里有两个以上说法时颜色一致（换个说法不该换颜色）',
    toneOf('等回踩') === toneOf('等放量确认') && toneOf('分批减') === toneOf('先减一半'),
    `${toneOf('等回踩')}/${toneOf('等放量确认')} · ${toneOf('分批减')}/${toneOf('先减一半')}`);
}

// ---- 结论 -----------------------------------------------------------------
// 付费数据值不值：这一块的价值全在「把没测过写出来」，所以逐项验文案来源与降级
{
  const dict = localeRegs[0]?.dicts?.zh ?? {};
  check("付费值不值：标题词条在语言包里", dict.pvTitle === "付费数据值不值", dict.pvTitle);
  check("付费值不值：三种状态各有词条",
    Boolean(dict.pvNull && dict.pvLogic && dict.pvUnmeasured),
    [dict.pvNull, dict.pvLogic, dict.pvUnmeasured].join(" / "));
  check("付费值不值：三种角色各有词条",
    Boolean(dict.pvGate && dict.pvDown && dict.pvObserve), "", "");
  check("付费值不值：脚注两句话都在", Boolean(dict.pvFoot && dict.pvFoot2), "", "");
  check("付费值不值：没数据时整块不画（不能让付费没开的人也看到一张空表）",
    /const pv = d\?\.paidValue;\s*\n\s*if \(!pv\?\.rows\?\.length\) return null;/.test(SRC), "", "");
  check("付费值不值：每行带上可断言的 data 属性",
    SRC.includes('"data-pv-key": r.key') && SRC.includes('"data-pv-status": r.status'), "", "");
  check("付费值不值：改了动作的那一行加 class",
    /skd-pv-changed/.test(SRC), "", "");
  check("付费值不值：挂在渲染树里", /\n\s*pvBlock,\n/.test(SRC), "", "");
}

// 语气检查注记：只提示、不改判
{
  const dict = localeRegs[0]?.dicts?.zh ?? {};
  check("语气：词条在语言包里", /语气检查/.test(dict.narrVoice ?? ""), dict.narrVoice);
  check("语气：按 n.voice.issues 渲染，且带 data 属性",
    SRC.includes('"data-voice-issues"') && /n\.voice\?\.issues\?\.length/.test(SRC), "", "");
  check("语气：注记是淡色（不改判，不抢注意力）", /skd-narr-voice skd-dim/.test(SRC), "", "");
  check("语气：最多列三处，不刷屏", /slice\(0, 3\)/.test(SRC), "", "");
}

// 四种做法的「路上是什么样」：只有终点金额会把途中的难受全藏起来
{
  const dict = localeRegs[0]?.dicts?.zh ?? {};
  check("路上：到达天数与最深回撤的文案在语言包里", Boolean(dict.opJourney && dict.opJourneyFlat),
    `${dict.opJourney} / ${dict.opJourneyFlat}`);
  check("路上：数从决策层那棵树上取，不在界面里重算",
    /d\?\.decision\?\.trees\?\.find/.test(SRC) && !/maeUpMedian\s*\*/.test(SRC), "", "");
  check("路上：三条路径各有 data 属性", /"data-op-journey": tag/.test(SRC), "", "");
  check("路上：没有回撤数据时整句不画（不写 undefined）",
    /if \(!Number\.isFinite\(mae\)\) return null;/.test(SRC), "", "");
}

// 情况卡片：点一条路径，概率 / 金额 / 路上 / 怎么办 四件事在同一处
{
  const dict = localeRegs[0]?.dicts?.zh ?? {};
  check("卡片：四行文案都在语言包里",
    Boolean(dict.opCardP && dict.opCardMoney && dict.opCardDo && dict.opCardNoText),
    Object.keys(dict).filter((k) => k.startsWith("opCard")).join(","));
  check("卡片：三条路径的条本身可点", /onClick: \(\) => onSelPath\(tag\)/.test(SRC), "", "");
  check("卡片：选中的那条加 class（否则点了看不出选中）", /skd-op-bar-on/.test(SRC), "", "");
  check("卡片：与「三种走法」那张图共用一个选中态",
    /selPath: scSel, onSelPath: setScSel/.test(SRC), "", "");
  check("卡片：带 data 属性便于断言（做法/路径）",
    /"data-op-card": `\$\{cur\.key\}\/\$\{selPath\}`/.test(SRC), "", "");
  check("卡片：没解读文本时给一句兜底，而不是留空", /opCardNoText/.test(SRC), "", "");
}

// 情况卡片真渲染：直接把四种做法那张表画出来，看卡片里到底有什么
{
  const tree = {
    horizon: 10, n: 204, pUp: 45.1, pDown: 47.1, pFlat: 7.8, medianUpDays: 3, medianDownDays: 3,
    maeUpMedian: -0.88, maeDownMedian: -6.5, maeFlatMedian: -1.76, upDaysP75: 4, downDaysP75: 5,
  };
  const d = {
    decision: { primaryHorizon: 10, trees: [tree] },
    options: {
      best: "hold", flatKnown: true, note: "四种做法问的不是同一个问题",
      rows: [
        { key: "hold", label: "不动", ifUp: 930, ifDown: -960, ifFlat: -173.89, ev: -30.66,
          odds: { def: "先碰上方（首达）", pct: 45.1, n: 204 }, pUp: 45.1, pDown: 47.1, pFlat: 7.8 },
        { key: "add", label: "加一半", ifUp: 1395, ifDown: -1440, ifFlat: -260.8, ev: -45.99,
          odds: { def: "追加的那一半到期浮盈", pct: 44.1, n: 204 }, pUp: 45.1, pDown: 47.1, pFlat: 7.8 },
      ],
    },
  };
  const paths = [{ sc: "up", text: "先按止盈处理，减一部分" }];
  const drawCard = (over = {}) => optTable({ d, sel: "hold", onSel: () => {}, selPath: "up", onSelPath: () => {}, paths, ...over });
  const txt = (el) => JSON.stringify(el);

  const card = (el) => collectEls(el).find((x) => x.props?.className === "skd-op-card");
  const c1 = card(drawCard());
  if (process.env.DBG) console.log(JSON.stringify(c1, null, 1).slice(0, 1600));
  check("卡片：默认就画出来（up 那条）", Boolean(c1), "");
  check("卡片：data 属性写明是哪一行的哪条路径", c1?.props?.["data-op-card"] === "hold/up", c1?.props?.["data-op-card"]);
  check("卡片：第一行给概率与样本量", txt(c1).includes("45.1%") && txt(c1).includes("204 次样本"), "");
  check("卡片：第二行给这一行的金额", txt(c1).includes("+930"), "");
  check("卡片：第三行给路上（天数 + 最深回撤）", txt(c1).includes("中位第 3 天到") && txt(c1).includes("-0.9%"), "");
  check("卡片：第四行给「真发生了怎么办」", txt(c1).includes("先按止盈处理"), "");

  const c2 = card(drawCard({ selPath: "down" }));
  check("换一条路径，卡片跟着换（47.1% 与 −960）", txt(c2).includes("47.1%") && txt(c2).includes("-960"), "");
  check("换路径后回撤那一行也是那一条的（-6.5%）", txt(c2).includes("-6.5%"), "");
  check("没有解读文本时给兜底句，不留空", txt(card(drawCard({ selPath: "flat" }))).includes("按事实表里这几条的规则执行"), "");

  // 三条路径的条：选中的那条带 data-op-bar-on=1，其余为 0
  const bars = (el) => collectEls(el).filter((x) => x.props?.["data-op-bar"]);
  check("三条路径的条都在", bars(drawCard()).length === 3, String(bars(drawCard()).length));
  check("只有一条是选中态", bars(drawCard()).filter((x) => x.props["data-op-bar-on"] === "1").length === 1, "");
  check("选中的就是传进来的那条", bars(drawCard({ selPath: "flat" })).find((x) => x.props["data-op-bar-on"] === "1")?.props["data-op-bar"] === "flat", "");
}

process.exitCode = fail === 0 ? 0 : 1;

// 什么情况做什么：三条「如果……就……」直接来自 A.playbook
{
  const dict = localeRegs[0]?.dicts?.zh ?? {};
  check("情况表：标题词条在语言包里", dict.pbTitle === "什么情况做什么", dict.pbTitle);
  check("情况表：读的是 A.playbook，不在界面里重算", /const pb = d\?\.playbook;/.test(SRC), "", "");
  check("情况表：每行带 data 属性（三条可分别断言）", /"data-pb-row": r\.id/.test(SRC), "", "");
  check("情况表：有股数才印金额（没股数不许读成要亏钱）", /r\.shares > 0 && Number\.isFinite\(r\.money\)/.test(SRC), "", "");
  check("情况表：没有这张表时整块不画", /if \(!pb\?\.rows\?\.length\) return null;/.test(SRC), "", "");
  check("情况表：挂在渲染树里", /\n\s+pbBlock,\n/.test(SRC), "", "");
}

// 类似的过去：案例上屏，且必须带「不是概率」那一行
{
  const dict = localeRegs[0]?.dicts?.zh ?? {};
  check("相似：标题与脚注在语言包里", dict.anTitle === "类似的过去" && /不是概率/.test(dict.anNote ?? ""), dict.anNote);
  check("相似：按 A.analog 画，不在界面里重算", /const an = d\?\.analog;/.test(SRC), "", "");
  check("相似：每行带 data 属性", /"data-an-row": c\.id/.test(SRC), "", "");
  check("相似：涨跌用同一套颜色类", /skd-an-ret ".*skd-up"/.test(SRC) || /c\.ret > 0 \? "skd-up"/.test(SRC), "", "");
  check("相似：没有案例时整块不画", /if \(!an\?\.cases\?\.length\) return null;/.test(SRC), "", "");
  check("相似：脚注是必画的（不是装饰）", /skd-an-note"/.test(SRC), "", "");
  check("相似：挂在渲染树里", /\n\s+anBlock,\n/.test(SRC), "", "");
}

// 边缘结论提示：紧贴结论、读的是程序给的 edge
{
  const dict = localeRegs[0]?.dicts?.zh ?? {};
  check("边缘：词条在语言包里", dict.edgeNote === "结论站在边缘：", dict.edgeNote);
  check("边缘：读 A.decision.edge，不在界面里重算", /d\?\.decision\?\.edge/.test(SRC), "", "");
  check("边缘：带 data-edge 便于断言", /"data-edge":/.test(SRC), "", "");
  check("边缘：没有 edge 时不画", /\?\s*h\("div", \{ className: "skd-meta skd-edge"/.test(SRC), "", "");
  check("边缘：挂在渲染树里", /\n\s+edgeNote,\n/.test(SRC), "", "");
}

// 情况表带概率、可点击、与走法图共用一个选中态
{
  const dict = localeRegs[0]?.dicts?.zh ?? {};
  check("情况表：点击提示在语言包里", /上面那张条图/.test(dict.pbClick ?? ""), dict.pbClick);
  check("情况表：每行把概率画出来", /"data-pb-odds": r\.odds/.test(SRC), "", "");
  check("情况表：概率来自 A.playbook，不在界面里重算", /r\.odds && Number\.isFinite\(r\.odds\.p\)/.test(SRC), "", "");
  check("情况表：整行可点（role=button）", /"data-pb-row": r\.id/.test(SRC) && /skd-pb-click/.test(SRC), "", "");
  check("情况表：点它切的是组件自己那份选中态（与走法图共用）", /setScSel\(pathKey\)/.test(SRC), "", "");
  check("情况表：选中的那一行有高亮（同一屏只有一个选中）", /pathKey === scSel/.test(SRC) && /skd-pb-on/.test(SRC), "", "");
}

// 止损对照：四档上屏，期望最高那档标出来
{
  const dict = localeRegs[0]?.dicts?.zh ?? {};
  check("止损对照：标题在语言包里", dict.ssTitle === "止损放多远更划算", dict.ssTitle);
  check("止损对照：读的是 A.stopSens", /const ss = d\?\.stopSens;/.test(SRC), "", "");
  check("止损对照：每行带 data 属性", /"data-ss-row": r\.id/.test(SRC), "", "");
  check("止损对照：期望为负时用跌色", /r\.ev > 0 \? "skd-up" : "skd-down"/.test(SRC), "", "");
  check("止损对照：最优那档有高亮", /ss\.best && r\.id === ss\.best\.id/.test(SRC), "", "");
  check("止损对照：脚注写明换的是胜率与赔率", /换胜率与赔率/.test(dict.ssNote ?? ""), dict.ssNote);
  check("止损对照：挂在渲染树里", /\n\s+ssBlock,\n/.test(SRC), "", "");
}

// 自选一屏：按钮在卡头、结果在表格上方、点一行直接开分析
{
  const dict = localeRegs[0]?.dicts?.zh ?? {};
  check("扫一眼：按钮词条在语言包里", dict.scrBtn === "扫一眼今天", dict.scrBtn);
  check("扫一眼：说明里写明只用本站数据、0 额度", /0 额度/.test(dict.scrHint ?? ""), dict.scrHint);
  check("扫一眼：按钮带 data-screen 便于自检定位", /"data-screen": "1"/.test(SRC), "", "");
  check("扫一眼：走 /screen 接口且默认免费档", /await api\(`\/screen\?limit=12`, undefined, SCREEN_TIMEOUT_MS\)/.test(SRC), "", "");
  // 慢接口各有各的上限：付费分析实测 19.5~23.5 秒，用 15 秒等它必然报超时
  check("分析接口用 60 秒上限（不是默认的 15 秒）", /ANALYSIS_TIMEOUT_MS = 60000/.test(SRC)
    && /undefined, ANALYSIS_TIMEOUT_MS\)/.test(SRC), "", "");
  check("超时那一屏要解释慢在哪（付费档 19.5~23.5 秒）",
    /anaTimeoutHint/.test(SRC) && /19\.5~23\.5 秒/.test(SRC), "", "");
  check("扫一眼：结果块带 data-scr-row", /"data-scr-row": r\.code/.test(SRC), "", "");
  check("扫一眼：点一行按免费档打开（扫描本身 0 额度）", /onPick: \(code\) => openAnalysis\(code, false\)/.test(SRC), "", "");
  check("扫一眼：每行带「为什么」（理由来自 stance.note，不是模型现编）",
    /data-scr-why/.test(SRC) && /why: d\.stance\.note/.test(readFileSync(new URL("../lib/screen.js", import.meta.url), "utf8")), "", "");
  check("扫一眼：边缘的票有标记", /r\.edge \? h\("span", \{ className: "skd-scr-edge" \}/.test(SRC), "", "");
  check("扫一眼：动作词用已有的 stanceWord（不是临时造词条）", /stanceWord\(r\.side\)/.test(SRC), "", "");
  check("扫一眼：失败时说清没扫成", /scrFailed/.test(SRC) && dict.scrFailed === "这次没扫成：", dict.scrFailed);
  // 结果块必须排在表格之前：先告诉「今天有没有值得动手的」，再给表
  const scrAt = SRC.indexOf('className: "skd-ana-sec skd-scr"');
  const tblAt = SRC.indexOf('className: "skd-drill-body", style: { paddingTop: 0 }');
  check("扫一眼：结果块排在自选表之前", scrAt > 0 && tblAt > 0 && scrAt < tblAt, `${scrAt} < ${tblAt}`);
}

// 自选一屏的列表：喂 rows 直接渲染，按结构断言（不靠匹配源码）
{
  check("扫一眼：screenList 挂上了自检出口", typeof screenList === "function", typeof screenList);
  const rows = [
    { code: "sh600206", name: "有研新材", ok: true, side: "build-trial", pUp: 26.9, ev: 0.02, edge: true },
    { code: "sz002739", name: "儒意电影", ok: true, side: "wait", pUp: 47.1, ev: -0.03, edge: true },
    { code: "bad", name: null, ok: false, error: "取不到", side: null },
  ];
  const picked = [];
  const tree = screenList({ rows, text: "3 只算出结论", onPick: (c) => picked.push(c) });
  const all = collectEls(tree);
  // 文字节点在 children 数组里，collectEls 只收元素，所以另写一个取文字的
  const textsOf = (n, out = []) => {
    if (typeof n === "string") { out.push(n); return out; }
    if (Array.isArray(n)) { n.forEach((x) => textsOf(x, out)); return out; }
    if (n && typeof n === "object") textsOf(n.children ?? [], out);
    return out;
  };
  const byAttr = (k, v) => all.find((n) => n.props?.[k] === v);
  check("扫一眼：整体块带 data-scr = 行数", tree?.props?.["data-scr"] === 3, String(tree?.props?.["data-scr"]));
  check("扫一眼：汇总句在最上面", tree?.children?.[0]?.props?.["data-scr-text"] === "1", "");
  check("扫一眼：三行都渲染出来", byAttr("data-scr-row", "sh600206") && byAttr("data-scr-row", "sz002739") && byAttr("data-scr-row", "bad"), "");
  const built = byAttr("data-scr-row", "sh600206");
  check("扫一眼：能算的行可点（role=button）", built?.props?.role === "button", String(built?.props?.role));
  check("扫一眼：行上带结论与边缘标记", built?.props?.["data-scr-side"] === "build-trial" && built?.props?.["data-scr-edge"] === "1", "");
  check("扫一眼：点一下把代码交给上层", (built?.props?.onClick?.(), picked[0] === "sh600206"), picked.join(","));
  const failed = byAttr("data-scr-row", "bad");
  check("扫一眼：算不出来的行不可点", failed?.props?.role === undefined, String(failed?.props?.role));
  check("扫一眼：算不出来的行点了也不回调", (failed?.props?.onClick?.(), picked.length === 1), String(picked.length));
  // 边缘才出现「边缘」两个字：该出的要出，不该出的不许出
  const texts = textsOf(tree);
  check("扫一眼：边缘标记只出现在边缘的行上", texts.filter((t) => t === "边缘").length === 2, String(texts.filter((t) => t === "边缘").length));
  const evCls = (code) => {
    const row = byAttr("data-scr-row", code);
    const num = collectEls(row).find((n) => typeof n.children?.[0] === "string" && /R$/.test(n.children[0]));
    return num?.props?.className ?? "";
  };
  check("扫一眼：期望为正用涨色、为负用跌色", /skd-up/.test(evCls("sh600206")) && /skd-down/.test(evCls("sz002739")), `${evCls("sh600206")} / ${evCls("sz002739")}`);
  check("扫一眼：期望数值带 R", texts.filter((t) => t === "0.02R").length === 1, JSON.stringify(texts.filter((t) => /R$/.test(t))));
  check("扫一眼：加载中只说正在扫，不画空表", screenList({ loading: true })?.props?.["data-scr-loading"] === "1", "");
  check("扫一眼：失败时说清没扫成", /这次没扫成：取不到/.test(JSON.stringify(screenList({ rows: [], error: "取不到" }))), "");
  check("扫一眼：没有结果也没有错误时不画整块", screenList({}) === null, String(screenList({})));
  // 顺序：建仓在前、等在后 —— 这是 screenSort 排好的，界面不许再排一遍
  const flat = (tree?.children ?? []).flat(3);
  const seq = flat.filter((n) => n?.props?.["data-scr-row"]).map((n) => n.props["data-scr-row"]);
  check("扫一眼：界面上就是后端给的顺序，不重排", seq.join(",") === "sh600206,sz002739,bad", `实际 ${seq.join(",")}`);
}

// 概率的取整只在显示层做：库里保留原值，否则「同一屏两个数」
{
  check("四种做法：表格里的概率按一位小数印", /r\.odds\.pct\.toFixed\(1\)/.test(SRC), "", "");
  check("四种做法：data 属性也按一位小数（不把长尾塞进属性）", /Math\.round\(r\.odds\.pct \* 10\) \/ 10/.test(SRC), "", "");
  check("自选一屏：行内概率一位小数", /r\.pUp \?\? "—"|r\.pUp === null/.test(SRC) || /\$\{r\.pUp \?\? "—"\}%/.test(SRC), "", "");
}

// 三种走法合成一根 100% 的条：三段可点，宽度就是概率
{
  check("三种走法有一根合成条", /className: "skd-op-stack"/.test(SRC), "", "");
  check("合成条分三段，各带 data-op-seg", (SRC.match(/data-op-seg": tag/g) ?? []).length === 1 && /\[\"up\", T\(\"opBarUp\"\), cur\.pUp/.test(SRC), "", "");
  // 段宽必须取自概率、夹在 0~100、且只留一位小数（第一版把 45.45454545% 原样写进了 style）
    check("段宽取自概率（不写死，且一位小数）", /style: \{ width: `\$\{Math\.max\(0, Math\.min\(100, p \?\? 0\)\)\.toFixed\(1\)\}%` \}/.test(SRC), "", "");
  check("点段切到那一段（同一处状态）", /onClick: \(\) => onSelPath\(tag\)/.test(SRC), "", "");
  check("窄段不印百分比（放不下就留白）", /Number\.isFinite\(p\) && p >= 10/.test(SRC), "", "");
}

// 付费档里那句「模型解读不扣额度」：只能说在付费档，免费档另有一句
{
  check('付费档有一句「这段不扣额度」的词条', /narrPaidNote/.test(SRC) && /不扣/.test(SRC), '');
  check('那句只在付费档出现（免费档有它自己的一句）',
    /paid \? h\("div", \{ className: "skd-meta skd-narr-paid"/.test(SRC)
    && /!paid \? h\("div", \{ className: "skd-meta skd-narr-free"/.test(SRC), '');
}
console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
process.exitCode = fail === 0 ? 0 : 1;
