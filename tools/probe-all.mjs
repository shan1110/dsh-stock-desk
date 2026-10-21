/**
 * 今日投资接口全量探针（开发用）
 *
 * 与 `probe-investoday.mjs` 的分工：那个只打一只票、每个接口只打前 14 个字段，用来判断
 * 「接口通不通」。这个要回答的是写解析代码之前必须钉死的三件事：
 *
 * 1. **量纲**：`marketCap` 是元还是亿？`roe` 是 0.15 还是 15？
 * 2. **方向**：文档里那些「排名【0-100】」，100 是最好还是最差？
 * 3. **单位是否统一**：`holder-cnt` 同一行里 `holderCount` 是「户」、`legalPersonHolder` 标注是「股」，
 *    到底是文档错还是数据错？
 *
 * 第 2 条靠一只票看不出来，所以**同一批接口打三只差异极大的票**：
 * 巨亏新能源 vs 高 ROE 白酒 vs 银行。三只票的排名一对比，方向立刻定死。
 *
 * 用法：
 *   node tools/probe-all.mjs                    # 干跑：只列清单和预算
 *   node tools/probe-all.mjs --yes              # 真打，扣额度
 *   node tools/probe-all.mjs --yes --only=finance   # 只跑路径里含 finance 的
 *
 * 产出：`.probe/report.md`（人读）+ `.probe/raw/*.json`（原样落盘，后面写解析时对照）。
 *
 * @author cai shan
 * @date 2026-10-21 17:36
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from '../lib/store.js';

const YES = process.argv.includes('--yes');
const onlyArg = process.argv.find((a) => a.startsWith('--only='));
const ONLY = onlyArg ? onlyArg.slice('--only='.length) : null;

const BASE = 'https://data-api.investoday.net/data';
const OUT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.probe');
const RAW_DIR = path.join(OUT_DIR, 'raw');

/**
 * 三只对比票。选它们的唯一标准是「指标空间上离得越远越好」：
 * 601127 扣非 PE 269、净利大幅下滑；600519 ROE 常年在 30% 以上、净利率 50%；
 * 000001 是银行，杠杆与 ROE 口径和其他行业完全不同，正好用来验「排名是行业内还是全市场」。
 */
const STOCKS = [
  { code: '601127', tag: '亏损·新能源车' },
  { code: '600519', tag: '高ROE·白酒' },
  { code: '000001', tag: '银行' },
];

/** 对比组：每只票都打，用来定方向与量纲 */
const CONTRAST = [
  { path: '/stock/basic-info', method: 'POST', quota: 1, body: (c) => ({ stockCode: c }) },
  { path: '/stock/special-notices', method: 'POST', quota: 1, body: (c) => ({ stockCode: c, pageNum: 1, pageSize: 5 }) },
  { path: '/stock/val-indicators', method: 'POST', quota: 2, body: (c) => ({ stockCode: c, pageNum: 1, pageSize: 3 }) },
  { path: '/stock/holder-cnt', method: 'POST', quota: 1, body: (c) => ({ stockCode: c, pageNum: 1, pageSize: 3 }) },
  { path: '/stock/daily-fund-flows', method: 'POST', quota: 2, body: (c) => ({ stockCode: c, pageNum: 1, pageSize: 3 }) },
  { path: '/stock/margin-trades', method: 'POST', quota: 2, body: (c) => ({ stockCode: c, pageNum: 1, pageSize: 3 }) },
  { path: '/stock/dt-details', method: 'POST', quota: 2, body: (c) => ({ stockCode: c, pageNum: 1, pageSize: 3 }) },
  { path: '/stock/dt-broker-det', method: 'POST', quota: 2, body: (c) => ({ stockCode: c, pageNum: 1, pageSize: 3 }) },
  { path: '/stock/finance/valuation', method: 'GET', quota: 2, query: (c) => ({ stockCode: c }) },
  { path: '/stock/finance/profit-ability', method: 'GET', quota: 2, query: (c) => ({ stockCode: c }) },
  { path: '/stock/finance/growth-ability', method: 'GET', quota: 2, query: (c) => ({ stockCode: c }) },
  { path: '/stock/finance/financial-strength', method: 'GET', quota: 2, query: (c) => ({ stockCode: c }) },
];

/** 只对 601127 打的：贵、或者和方向无关 */
const EXTRAS = [
  { path: '/stock/finance/valuation-hist', method: 'GET', quota: 2, query: () => ({ stockCode: '601127', type: 1 }), note: 'type=1' },
  { path: '/stock/finance/valuation-hist', method: 'GET', quota: 2, query: () => ({ stockCode: '601127', type: 2 }), note: 'type=2' },
  { path: '/stock/finance/valuation-hist', method: 'GET', quota: 2, query: () => ({ stockCode: '601127', type: 3 }), note: 'type=3' },
  { path: '/stock/finance/industry-compare', method: 'GET', quota: 2, query: () => ({ stockCode: '601127', type: 1, key: 1 }), note: 'type=1 key=1' },
  { path: '/stock/finance/industry-compare', method: 'GET', quota: 2, query: () => ({ stockCode: '601127', type: 1, key: 2 }), note: 'type=1 key=2' },
  { path: '/stock/finance/industry-compare', method: 'GET', quota: 2, query: () => ({ stockCode: '601127', type: 2, key: 1 }), note: 'type=2 key=1' },
  { path: '/stock/finance/industry-compare', method: 'GET', quota: 2, query: () => ({ stockCode: '601127', type: 2, key: 2 }), note: 'type=2 key=2' },
  { path: '/stock/income-statements', method: 'POST', quota: 2, body: () => ({ stockCode: '601127', pageNum: 1, pageSize: 3 }) },
  { path: '/stock/cash-flows', method: 'POST', quota: 2, body: () => ({ stockCode: '601127', pageNum: 1, pageSize: 3 }) },
  { path: '/stock/balance-sheets', method: 'POST', quota: 2, body: () => ({ stockCode: '601127', pageNum: 1, pageSize: 3 }) },
  { path: '/report/stock-forecast-ratings', method: 'GET', quota: 10, query: () => ({ stockCode: '601127', pageNum: 1, pageSize: 3 }) },
  { path: '/announcements', method: 'GET', quota: 10, query: () => ({ stockCode: '601127', pageNum: 1, pageSize: 3 }) },
  { path: '/research/sentiment', method: 'POST', quota: 10, body: () => ({ stockCode: '601127', pageNum: 1, pageSize: 3 }) },
  { path: '/report/vector-search', method: 'POST', quota: 10, query: () => ({ stockCode: '601127', topK: 3 }), body: () => ({ query: '毛利率下滑的原因' }) },
  { path: '/news/entity-related', method: 'POST', quota: 10, body: () => ({ stockCode: '601127', pageNum: 1, pageSize: 3 }) },
  // 两个 ×5 实时接口本站已有、当初决定不接，但既然要「最费额度地验一遍」，就把量纲也一起看清
  { path: '/stock-quote/realtime-merge', method: 'POST', quota: 5, body: () => ({ stockCodes: ['601127', '600519'] }) },
  { path: '/index-quote/realtime', method: 'POST', quota: 5, body: () => ({ indexCodes: ['000001', '399001'] }) },
];

function buildTasks() {
  const tasks = [];
  for (const s of STOCKS) {
    for (const t of CONTRAST) {
      tasks.push({
        ...t,
        stock: s,
        body: t.body ? t.body(s.code) : undefined,
        query: t.query ? t.query(s.code) : undefined,
        note: t.note ?? '',
        group: '对比',
      });
    }
  }
  for (const t of EXTRAS) {
    tasks.push({
      ...t,
      stock: STOCKS[0],
      body: t.body ? t.body() : undefined,
      query: t.query ? t.query() : undefined,
      note: t.note ?? '',
      group: '单只',
    });
  }
  return tasks;
}

/** 单次请求。网关永远回 200，成败只看 body.code */
async function callApi(t, apiKey) {
  const url = new URL(BASE + t.path);
  for (const [k, v] of Object.entries(t.query ?? {})) url.searchParams.set(k, String(v));
  const started = Date.now();
  const res = await fetch(url, {
    method: t.method,
    headers: { apiKey, Accept: 'application/json', ...(t.body ? { 'Content-Type': 'application/json; charset=utf-8' } : {}) },
    ...(t.body ? { body: JSON.stringify(t.body) } : {}),
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 下面按原文报错 */ }
  return { status: res.status, json, text, ms: Date.now() - started };
}

/** 值怎么显示：字符串带长度（量纲线索常藏在长度里），数字直接给，数组只给形状 */
function fmt(v) {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (typeof v === 'string') return `"${v.slice(0, 70)}"${v.length > 70 ? `…(${v.length})` : ''}`;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return `[${v.length} 项] ${JSON.stringify(v.slice(0, 2)).slice(0, 90)}`;
  return `${JSON.stringify(v).slice(0, 110)}`;
}

/** 把一次返回压成「字段名 = 值」一块，数组取前 2 行，键取并集 */
function dumpFields(json) {
  const d = json?.data;
  const rows = Array.isArray(d) ? d : (d && typeof d === 'object' ? [d] : []);
  if (!rows.length) return ['  (data 为空)'];
  const keys = [];
  for (const r of rows.slice(0, 2)) {
    for (const k of Object.keys(r ?? {})) if (!keys.includes(k)) keys.push(k);
  }
  const out = [];
  for (const k of keys) {
    const v0 = rows[0]?.[k];
    const v1 = rows[1]?.[k];
    out.push(`  ${k.padEnd(26)} ${fmt(v0)}${rows.length > 1 && String(v1) !== String(v0) ? `   (次行 ${fmt(v1)})` : ''}`);
  }
  return out;
}

const cfg = await createStore().load();
const apiKey = String(process.env.IV_KEY ?? cfg?.investoday?.apiKey ?? '').trim();

const tasks = buildTasks().filter((t) => !ONLY || t.path.includes(ONLY));
const total = tasks.reduce((a, t) => a + t.quota, 0);

console.log(`探针股票：${STOCKS.map((s) => `${s.code}(${s.tag})`).join('  ')}`);
console.log(`任务数：${tasks.length} 个接口调用，预计消耗 ${total} 次额度`);
if (!apiKey) console.log('注意：没有配置 apiKey（跑 --yes 会被拒）');

if (!YES) {
  console.log('\n这是干跑。确认要花额度时加 --yes。清单：');
  const byPath = new Map();
  for (const t of tasks) {
    const k = `${t.method} ${t.path}${t.note ? ` [${t.note}]` : ''}`;
    byPath.set(k, (byPath.get(k) ?? 0) + t.quota);
  }
  for (const [k, q] of byPath) console.log(`  ${String(q).padStart(3)}× ${k}`);
  process.exit(0);
}

fs.mkdirSync(RAW_DIR, { recursive: true });
const md = [];
md.push('# 今日投资接口全量探针报告', '');
md.push(`生成时间：${new Date().toISOString()}`);
md.push(`股票：${STOCKS.map((s) => `${s.code} ${s.tag}`).join(' / ')}`);
md.push(`预算：${tasks.length} 个调用 / ${total} 次额度`, '');

let spent = 0;
const stat = { ok: 0, fail: 0 };
let i = 0;
for (const t of tasks) {
  i += 1;
  const label = `${t.method} ${t.path}${t.note ? ` [${t.note}]` : ''}`;
  const head = `### ${i}. ${label} · ${t.stock.code} ${t.stock.tag} · ×${t.quota}`;
  let r;
  try {
    r = await callApi(t, apiKey);
  } catch (e) {
    stat.fail += 1;
    md.push(head, '', `- 请求异常：${e?.message ?? e}`, '');
    console.log(`ERR  ${label} ${t.stock.code}`);
    continue;
  }
  const code = r.json?.code;
  const ok = code === 0;
  if (ok) { spent += t.quota; stat.ok += 1; } else { stat.fail += 1; }

  const slug = `${String(i).padStart(2, '0')}-${t.path.replace(/[/]/g, '_').replace(/^_/, '')}${t.note ? `-${t.note.replace(/[^\w]/g, '')}` : ''}-${t.stock.code}`;
  fs.writeFileSync(path.join(RAW_DIR, `${slug}.json`), JSON.stringify(r.json ?? { raw: r.text }, null, 2), 'utf8');

  md.push(head, '');
  md.push(`- HTTP ${r.status} · body.code=${code ?? '-'} · ${r.ms}ms`);
  if (!ok) {
    md.push(`- 失败：${String(r.json?.message ?? r.text).slice(0, 300)}`, '');
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label} ${t.stock.code}`);
    if (/资源包|额度/.test(String(r.json?.message ?? ''))) { md.push('- 额度用尽，后续跳过'); break; }
    continue;
  }
  const d = r.json?.data;
  const rows = Array.isArray(d) ? d.length : (d ? 1 : 0);
  md.push(`- data 形状：${Array.isArray(d) ? 'array' : typeof d} · ${rows} 行 · totalCount=${r.json?.totalCount ?? '-'}`);
  md.push('```');
  md.push(...dumpFields(r.json));
  md.push('```', '');
  console.log(`PASS ${label} ${t.stock.code}  ${rows} 行`);
}

md.push('---', '', `合计：${stat.ok} 成功 / ${stat.fail} 失败，消耗约 ${spent} 次额度。`);
fs.writeFileSync(path.join(OUT_DIR, 'report.md'), md.join('\n'), 'utf8');

console.log(`\n合计：${stat.ok} 成功 / ${stat.fail} 失败，消耗约 ${spent} 次额度`);
console.log(`报告：${path.join(OUT_DIR, 'report.md')}`);
console.log(`原始：${RAW_DIR}`);
