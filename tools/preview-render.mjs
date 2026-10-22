/**
 * 静态预览的渲染内核：吃一个股票代码，吐一张自包含 HTML。
 *
 * 与 `tools/preview-card.mjs`（命令行壳）分开，是因为体检套件要一次渲几十只票 ——
 * 每只都起一个进程太慢，而 `client.js` 只能加载一次（它靠 `__ModuleLoader__` 自注册）。
 *
 * 三条边界：
 * ① 只用**吃 payload 的纯函数组件**（`optTable` / `scenarioChart`）。要 fetch 或要 state 的组件
 *    在静态页里跑不起来，强行挂上去只会得到一张文案骨架；
 * ② 函数组件就地调一次拿返回值；用了 hook 的会抛，抛了就退化成「只渲染 children」；
 * ③ 交互不模拟：`onClick` 只落成 `__clickable` 标记，让人知道哪里可点。
 *
 * @author cai shan
 * @date 2026-10-28 09:40
 */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let ready = null;
let currentA = null;
let dict = null;
let mod = null;

/** 造夹具读数：与 `test-invariants` 同一套口径（持仓成本 = 现价 ×1.05、2000 股） */
export function loadFixture(code) {
  const cands = [
    `tools/fixtures/lite/${code}.json`,
    `tools/fixtures/${code}.json`,
    `tools/fixtures/paid/${code}.json`,
  ];
  for (const c of cands) {
    try { return JSON.parse(readFileSync(join(ROOT, c), 'utf8')); } catch { /* 试下一个 */ }
  }
  return null;
}

/** 第一次调用时把 window/document/fetch 与 client.js 都装好，之后复用 */
async function boot() {
  if (ready) return ready;
  class Component {
    constructor(props) { this.props = props ?? {}; this.state = {}; }
    setState(partial) {
      this.state = { ...this.state, ...(typeof partial === 'function' ? partial(this.state) : partial) };
    }
  }
  const mk = (type, props, ...children) => ({ type, props, children });
  const mem = new Map();
  globalThis.window = {
    __ModuleLoader__: { load: (e) => { globalThis.__entry = e; } },
    localStorage: {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => mem.set(k, String(v)),
      removeItem: (k) => mem.delete(k),
    },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  };
  globalThis.document = {
    querySelector: () => null,
    createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
    head: { appendChild() {} },
  };
  globalThis.setInterval = () => 0;
  globalThis.clearInterval = () => {};
  globalThis.fetch = async (url) => {
    const u = String(url);
    const body = u.includes('/narrate')
      ? { narration: { summary: '（预览：这里显示的是模型解读，本页不请求模型）' } }
      : { ok: true, data: currentA };
    return { ok: true, status: 200, json: async () => ({ ok: true, data: body }) };
  };
  await import(`file:///${join(ROOT, 'client.js').replace(/\\/g, '/')}`);
  const entry = globalThis.__entry;
  if (!entry) throw new Error('client.js 没有调用 __ModuleLoader__.load');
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
  mod = entry.factory((s) => {
    if (s === 'react') return react;
    throw new Error(`未预期的 require("${s}")`);
  });
  // 词条是 apply 时注册进来的：不跑 apply，T("x") 会原样返回 "x"，页面全是键名
  mod.apply({
    effect: (fn) => { fn(); return () => {}; },
    locale: { register: (_ns, d) => { dict = d; return () => {}; }, bind: () => (k) => dict?.zh?.[k] ?? k },
    slots: { inject: (_s, fn) => { fn(); return () => {}; }, register: () => () => {} },
  });
  ready = { mk, mod };
  return ready;
}

/** 跑一次分析，拿真 payload */
export async function analyse(code, held) {
  const raw = loadFixture(code);
  if (!raw) return { ok: false, error: `没有 ${code} 的夹具` };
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
        positions: held && Number.isFinite(last)
          ? { [code]: { held: true, cost: Math.round(last * 1.05 * 100) / 100, shares: 2000 } }
          : {},
      };
    },
    async save() {},
  };
  const run = await collectAnalysis({
    market, store,
    ivSnapshot: async () => (paid ? { ok: true, data: paid, quota: 0, cached: true } : { ok: false, code: 'FREE' }),
  }, code, { paid: Boolean(paid) });
  if (!run.ok) return { ok: false, error: run.error ?? '分析跑不出来' };
  return { ok: true, A: run.data, bars: day.length, paid: Boolean(paid) };
}

// ---- 序列化：VNode → HTML ---------------------------------------------------
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const styleText = (st) => (st && typeof st === 'object'
  ? Object.entries(st).map(([k, v]) => `${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}:${v}`).join(';') : '');

function toHtml(node) {
  if (node === null || node === undefined || node === false || node === true) return '';
  if (Array.isArray(node)) return node.map(toHtml).join('');
  if (typeof node === 'string' || typeof node === 'number') return esc(node);
  if (typeof node !== 'object') return '';
  if (typeof node.type === 'symbol') return (node.children ?? []).map(toHtml).join('');
  // 函数组件：没有 React 运行时，就地调一次拿它的返回。
  // 用了 hook 的在这里会抛（没有调度器），catch 掉退化成「只渲染 children」——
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

let cssCache = null;
function extractCss() {
  if (cssCache !== null) return cssCache;
  const src = readFileSync(join(ROOT, 'client.js'), 'utf8');
  const a = src.indexOf('const CSS = `');
  const b = a >= 0 ? src.indexOf('`;', a) : -1;
  cssCache = a >= 0 && b > a ? src.slice(a + 'const CSS = `'.length, b) : '';
  return cssCache;
}

/**
 * 渲一张预览页。
 *
 * @param {{code?:string, held?:boolean}} opts 代码与视角
 * @returns {Promise<{ok:boolean, html?:string, info?:object, error?:string}>}
 */
export async function renderCard({ code = 'sz002739', held = false } = {}) {
  const { mk } = await boot();
  const r = await analyse(code, held);
  if (!r.ok) return { ok: false, error: r.error };
  const A = r.A;
  currentA = A;

  const dec = A.decision ?? null;
  const DecisionCard = mod.__test?.DecisionCard;
  const optTable = mod.__test?.optTable;
  const scenarioChart = mod.__test?.scenarioChart;
  if (!optTable || !scenarioChart) return { ok: false, error: '拿不到 __test.optTable / scenarioChart' };

  // 两段都是纯函数：吃 payload，不 fetch、不依赖状态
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
    held,
    hz: dec?.primaryHorizon ?? 10,
    onHz: () => {},
    sel: 'up',
    onSel: () => {},
  });
  // 决策卡：先渲它（与界面里的顺序一致：结论在下注细节之前）
  const kv = (label, value, cls, key) => mk('div', { className: 'skd-ana-kv', key: key ?? label },
    mk('span', { className: 'skd-ana-k' }, label),
    mk('span', { className: `skd-ana-v ${cls ?? ''}` }, value));
  const pxOf = (v) => (Number.isFinite(v) ? v.toFixed(2) : '—');
  const decCard = DecisionCard ? DecisionCard({ d: A, kv, px: pxOf }) : null;

  const header = mk('div', { className: 'skd-ana-sec' },
    mk('div', { className: 'skd-d-gt' }, `${code} · ${held ? '持仓视角' : '空仓视角'} · 结论 ${dec?.stance?.key ?? '—'}`),
    mk('div', { className: 'skd-meta' }, dec?.stance?.note ?? ''));

  const css = extractCss();
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>分析卡片预览 · ${esc(code)}${held ? '（持仓）' : '（空仓）'}</title>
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
<p class="note">静态快照：组件与数据都是真的（${esc(code)}，${held ? '持仓 2000 股、成本 = 现价 × 1.05' : '空仓'}），
交互不会真的发生，主题色用兜底值，虚线框标出的是可点元素（宿主里点它换明细）。
「该做什么」来自模型解读，本页不请求模型，所以显示的是没有解读时的兜底文案。</p>
${toHtml(header)}
${toHtml(decCard)}
${toHtml(chart)}
${toHtml(table)}
</div></body></html>`;

  return {
    ok: true,
    html,
    info: { code, held, bars: r.bars, paid: r.paid, stance: dec?.stance?.key ?? null, optionRows: A.options?.rows?.length ?? 0 },
  };
}
