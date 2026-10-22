/**
 * 把「分析卡片」渲染成一张静态 HTML，用来人眼看版式。
 *
 * 为什么需要它。宿主根路径要鉴权、`/client.js` 在浏览器外取不到，会话里没有浏览器 ——
 * 于是「可点击的概率条到底长什么样」只能靠断言证明结构，证明不了观感。
 * 这个脚本用真组件（`client.js` 的 `__test.CanAdd`）配真数据（`lib/analysis.js` 跑夹具）
 * 生成一张自包含 HTML，双击就能看。
 *
 * 它**不是** mock：组件是客户端那一份，数据是分析模块那一份，CSS 是从 client.js 里抽出来的原样。
 * 它**不保证**交互（onClick 只落成 data 属性），也不保证主题色（宿主没注入时用兜底变量）。
 *
 * 用法：
 *   node tools/preview-card.mjs                 # 默认 sz002739、空仓
 *   node tools/preview-card.mjs --code=sh600519 --held
 *   node tools/preview-card.mjs --out=D:\tmp\card.html
 *
 * @author cai shan
 * @date 2026-10-27 15:20
 */

import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argOf = (name, def) => {
  const a = args.find((x) => x.startsWith(`--${name}=`));
  return a ? a.split('=')[1] : def;
};
const CODE = argOf('code', 'sz002739');
const HELD = args.includes('--held');
const OUT = argOf('out', join(ROOT, 'docs', `预览-分析卡片-${CODE}.html`));

// ---- 数据：跑真夹具，拿真 payload ----------------------------------------
const findFixture = (code) => {
  const cands = [
    `tools/fixtures/lite/${code}.json`,
    `tools/fixtures/${code}.json`,
    `tools/fixtures/paid/${code}.json`,
  ];
  for (const c of cands) {
    try { return JSON.parse(readFileSync(join(ROOT, c), 'utf8')); } catch { /* 试下一个 */ }
  }
  return null;
};
const raw = findFixture(CODE);
if (!raw) {
  const list = readdirSync(join(ROOT, 'tools/fixtures/lite')).filter((f) => f.endsWith('.json')).map((f) => f.replace('.json', ''));
  console.log(`没有 ${CODE} 的夹具。可选：${list.slice(0, 12).join('、')} …`);
  process.exit(2);
}
const day = raw.day?.candles ?? raw.day ?? [];
const week = raw.week?.candles ?? raw.week ?? [];
const index = raw.index?.candles ?? raw.index ?? [];
const paid = raw.paid?.data ?? raw.paid ?? null;
const last = day.at(-1)?.close;
const market = {
  async kline(c, o = {}) {
    if (c === INDEX_CODE) return { ok: true, candles: index, deepOk: true };
    if (o.period === 'week') return { ok: true, candles: week };
    return { ok: true, candles: day, deepOk: true };
  },
  async session() { return { open: true }; },
  async overview() { return null; },
};
const store = {
  async load() {
    return {
      investoday: paid ? { enabled: true, apiKey: 'fixture' } : {},
      positions: HELD && Number.isFinite(last)
        ? { [CODE]: { held: true, cost: Math.round(last * 1.05 * 100) / 100, shares: 2000 } }
        : {},
    };
  },
  async save() {},
};
const run = await collectAnalysis({
  market, store,
  ivSnapshot: async () => (paid ? { ok: true, data: paid, quota: 0, cached: true } : { ok: false, code: 'FREE' }),
}, CODE, { paid: Boolean(paid) });
if (!run.ok) { console.log('分析跑不出来：', run.error); process.exit(1); }
const A = run.data;

// ---- 客户端：真组件跑一遍 --------------------------------------------------
class Component {
  constructor(props) { this.props = props ?? {}; this.state = {}; }
  setState(partial) { this.state = { ...this.state, ...(typeof partial === 'function' ? partial(this.state) : partial) }; }
}
const mk = (type, props, ...children) => ({ type, props, children });
const mem = new Map();
globalThis.window = {
  __ModuleLoader__: { load: (e) => { globalThis.__entry = e; } },
  localStorage: { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) },
  sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
};
globalThis.document = { querySelector: () => null, createElement: () => ({ dataset: {}, textContent: '', remove() {} }), head: { appendChild() {} } };
globalThis.setInterval = () => 0;
globalThis.clearInterval = () => {};
globalThis.fetch = async (url) => {
  const u = String(url);
  const body = u.includes('/narrate')
    ? { narration: { summary: '（预览：这里显示的是模型解读，本页不请求模型）' } }
    : { ok: true, data: A };
  return { ok: true, status: 200, json: async () => ({ ok: true, data: body }) };
};
await import(`file:///${join(ROOT, 'client.js').replace(/\\/g, '/')}`);
const entry = globalThis.__entry;
if (!entry) { console.log('client.js 没有调用 __ModuleLoader__.load'); process.exit(1); }

// 真组件 + 真词条：词条是 apply 时注册进来的，不跑 apply 的话 T("x") 会原样返回 "x"
let dict = null;
const react = {
  createElement: mk,
  Fragment: Symbol('Fragment'),
  Component,
  useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
  useEffect: () => {},
  useRef: (v) => ({ current: v }),
  useCallback: (fn) => fn,
  useMemo: (fn) => fn(),
  useSyncExternalStore: (_s, get) => get(),
};
const mod = entry.factory((s) => {
  if (s === 'react') return react;
  throw new Error(`未预期的 require("${s}")`);
});
mod.apply({
  effect: (fn) => { fn(); return () => {}; },
  locale: { register: (_ns, d) => { dict = d; return () => {}; }, bind: () => (k) => dict?.zh?.[k] ?? k },
  slots: { inject: (_s, fn) => { fn(); return () => {}; }, register: () => () => {} },
});
const T = mod.__test?.fieldText ? null : null; // 占位，避免 lint 抱怨
const optTable = mod.__test?.optTable;
const scenarioChart = mod.__test?.scenarioChart;
if (!optTable || !scenarioChart) { console.log('拿不到 __test.optTable / scenarioChart'); process.exit(1); }

// 三段全部是纯函数：吃 analysis 的 payload，不 fetch、不依赖状态
// —— 静态页里最怕「组件自己还要再请求一次」，那样生成的只是一张文案骨架
const dec = A.decision ?? null;
const table = optTable({
  d: A,
  sel: A.options?.best ?? A.options?.rows?.[0]?.key,
  onSel: () => {},
  selPath: 'up',
  onSelPath: () => {},
  paths: dec?.paths ?? [],
});
const chart = scenarioChart({
  d: A,
  held: HELD,
  hz: dec?.primaryHorizon ?? 10,
  onHz: () => {},
  sel: 'up',
  onSel: () => {},
});
const header = mk('div', { className: 'skd-ana-sec' },
  mk('div', { className: 'skd-d-gt' }, `${CODE} · ${HELD ? '持仓视角' : '空仓视角'} · 结论 ${dec?.stance?.key ?? '—'}`),
  mk('div', { className: 'skd-meta' }, dec?.stance?.note ?? ''));

// ---- 序列化：VNode → HTML --------------------------------------------------
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const styleText = (st) => (st && typeof st === 'object'
  ? Object.entries(st).map(([k, v]) => `${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}:${v}`).join(';') : '');
function toHtml(node) {
  if (node === null || node === undefined || node === false || node === true) return '';
  if (Array.isArray(node)) return node.map(toHtml).join('');
  if (typeof node === 'string' || typeof node === 'number') return esc(node);
  if (typeof node !== 'object') return '';
  if (typeof node.type === 'symbol') return (node.children ?? []).map(toHtml).join('');
  // 函数组件：静态序列化没有 React 运行时，就地调一次拿它的返回。
  // 用了 hook 的组件在这里会抛（没有调度器），catch 掉退化成「只渲染 children」——
  // 页面少一块，总好过把函数源码印到页面上
  if (typeof node.type === 'function') {
    try {
      const p = node.props ?? {};
      const rendered = node.type({ ...p, children: (node.children ?? []).concat(p.children ?? []) });
      return toHtml(rendered);
    } catch {
      return (node.children ?? []).map(toHtml).join('');
    }
  }
  const p = node.props ?? {};
  const attrs = [];
  const cls = [p.className, typeof p.onClick === 'function' ? '__clickable' : null].filter(Boolean).join(' ');
  if (cls) attrs.push(`class="${esc(cls)}"`);
  if (p.id) attrs.push(`id="${esc(p.id)}"`);
  if (p.style) attrs.push(`style="${esc(styleText(p.style))}"`);
  for (const [k, v] of Object.entries(p)) {
    if (!k.startsWith('data-')) continue;
    attrs.push(`${k}="${esc(v)}"`);
  }
  const inner = (node.children ?? []).map(toHtml).join('') + (p.children !== undefined ? toHtml(p.children) : '');
  return `<${node.type}${attrs.length ? ` ${attrs.join(' ')}` : ''}>${inner}</${node.type}>`;
}

const SRC = readFileSync(join(ROOT, 'client.js'), 'utf8');
const cssStart = SRC.indexOf('const CSS = `');
const cssEnd = cssStart >= 0 ? SRC.indexOf('`;', cssStart) : -1;
const css = cssStart >= 0 && cssEnd > cssStart ? SRC.slice(cssStart + 'const CSS = `'.length, cssEnd) : '';

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>分析卡片预览 · ${esc(CODE)}${HELD ? '（持仓）' : '（空仓）'}</title>
<style>
/* 宿主主题变量的兜底：没有宿主注入时也要能看清字 */
:root{--dsw-alias-label-primary:#1f2329;--dsw-alias-label-secondary:#5c6370;--dsw-alias-bg-l1:#fff;--dsw-alias-bg-l2:#f6f7f9;--dsw-alias-line:#e5e6eb;--dsw-alias-brand:#2563eb}
body{margin:0;padding:16px;background:var(--dsw-alias-bg-l2);font:13px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;color:var(--dsw-alias-label-primary)}
.wrap{max-width:860px;margin:0 auto;background:var(--dsw-alias-bg-l1);border:1px solid var(--dsw-alias-line);border-radius:10px;padding:14px}
.__clickable{outline:1px dashed rgba(37,99,235,.45);outline-offset:1px}
.note{margin:0 0 12px;color:var(--dsw-alias-label-secondary);font-size:12px}
${css}
</style></head>
<body><div class="wrap">
<p class="note">静态快照：组件与数据都是真的（${esc(CODE)}，${HELD ? '持仓 2000 股、成本 = 现价 × 1.05' : '空仓'}），
交互不会真的发生，主题色用兜底值，虚线框标出的是可点元素（宿主里点它换明细）。</p>
${toHtml(header)}
${toHtml(chart)}
${toHtml(table)}
</div></body></html>`;

writeFileSync(OUT, html, 'utf8');
console.log(`已生成 ${OUT}`);
console.log(`  数据：${CODE} ${HELD ? '持仓' : '空仓'}，日线 ${day.length} 根，付费 ${paid ? '有' : '无'}`);
console.log(`  结论 ${dec?.stance?.key ?? '—'}；四种做法 ${A.options?.rows?.length ?? 0} 行；页面 ${html.length} 字符`);
