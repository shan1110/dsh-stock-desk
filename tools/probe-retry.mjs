/**
 * 接口探针第二轮：把第一轮失败的四个调用改对参数后重打。
 *
 * 第一轮（`probe-all.mjs`，2026-10-21 17:35）的失败与猜错的参数：
 *   - `stock/finance/industry-compare` 的 `type` 是 `indu1/indu2/indu3` 字符串、`key` 是字段代码
 *     （`f2030` 这种），我按整数 1/2 传 → 「无效的[key] 类型」
 *   - `report/vector-search` 返回 0 行：`query` 在 body 里没错，但 `topK` 也可能要在 body
 *   - `/news/entity-related` 与 `/stock-quote/realtime-merge` 在 openapi 里存在，网关却回
 *     「无效的接口」→ 这两个端点本账号不可用，得换 `/news`
 *
 * @author cai shan
 * @date 2026-10-21 17:48
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from '../lib/store.js';

const YES = process.argv.includes('--yes');
const BASE = 'https://data-api.investoday.net/data';
const OUT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.probe');
const RAW_DIR = path.join(OUT_DIR, 'raw');
const CODE = '601127';

const TASKS = [
  // 第三轮：向量检索还差一步 —— 带上 categoryCode（000200=公司研究）再看
  { tag: 'vec-category', method: 'POST', path: '/report/vector-search', quota: 10, query: { stockCode: CODE, categoryCode: '000200', topK: 3 }, body: { query: '减值', topK: 3 } },
  { tag: 'vec-noquery', method: 'POST', path: '/report/vector-search', quota: 10, query: { stockCode: CODE, categoryCode: '000200', topK: 3, query: '减值' }, body: {} },
  { tag: 'ann-vec', method: 'POST', path: '/announcement/vector-search', quota: 10, query: { stockCode: CODE, topK: 3, query: '回购' }, body: {} },
];

async function callApi(t, apiKey) {
  const url = new URL(BASE + t.path);
  for (const [k, v] of Object.entries(t.query ?? {})) url.searchParams.set(k, String(v));
  const started = Date.now();
  const res = await fetch(url, {
    method: t.method,
    headers: { apiKey, Accept: 'application/json', ...(t.body ? { 'Content-Type': 'application/json; charset=utf-8' } : {}) },
    ...(t.body ? { body: JSON.stringify(t.body) } : {}),
    signal: AbortSignal.timeout(25000),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 按原文报错 */ }
  return { status: res.status, json, text, ms: Date.now() - started };
}

function fmt(v) {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (typeof v === 'string') return `"${v.slice(0, 90)}"${v.length > 90 ? `…(${v.length})` : ''}`;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return `[${v.length} 项] ${JSON.stringify(v.slice(0, 2)).slice(0, 90)}`;
  return `${JSON.stringify(v).slice(0, 120)}`;
}

function dumpFields(json) {
  const d = json?.data;
  const rows = Array.isArray(d) ? d : (d && typeof d === 'object' ? [d] : []);
  if (!rows.length) return ['  (data 为空)'];
  const keys = [];
  for (const r of rows.slice(0, 2)) for (const k of Object.keys(r ?? {})) if (!keys.includes(k)) keys.push(k);
  return keys.map((k) => `  ${k.padEnd(26)} ${fmt(rows[0]?.[k])}${rows.length > 1 && String(rows[1]?.[k]) !== String(rows[0]?.[k]) ? `   (次行 ${fmt(rows[1]?.[k])})` : ''}`);
}

const cfg = await createStore().load();
const apiKey = String(process.env.IV_KEY ?? cfg?.investoday?.apiKey ?? '').trim();
const total = TASKS.reduce((a, t) => a + t.quota, 0);
console.log(`第二轮：${TASKS.length} 个调用 / ${total} 次额度`);
if (!YES) {
  for (const t of TASKS) console.log(`  ${String(t.quota).padStart(2)}× ${t.method.padEnd(4)} ${t.path} [${t.tag}]`);
  process.exit(0);
}

fs.mkdirSync(RAW_DIR, { recursive: true });
const md = ['# 接口探针第二轮：参数修正后重打', '', `时间：${new Date().toISOString()}`, ''];
let spent = 0;
for (const t of TASKS) {
  const head = `### ${t.tag} · ${t.method} ${t.path} · ×${t.quota}`;
  let r;
  try {
    r = await callApi(t, apiKey);
  } catch (e) {
    md.push(head, '', `- 请求异常：${e?.message ?? e}`, '');
    continue;
  }
  const code = r.json?.code;
  const ok = code === 0;
  if (ok) spent += t.quota;
  fs.writeFileSync(path.join(RAW_DIR, `retry-${t.tag}.json`), JSON.stringify(r.json ?? { raw: r.text }, null, 2), 'utf8');
  md.push(head, '', `- HTTP ${r.status} · body.code=${code ?? '-'} · ${r.ms}ms`);
  if (!ok) {
    md.push(`- 失败：${String(r.json?.message ?? r.text).slice(0, 300)}`, '');
    console.log(`FAIL ${t.tag}  code=${code}`);
    if (/资源包|额度/.test(String(r.json?.message ?? ''))) { md.push('- 额度用尽'); break; }
    continue;
  }
  const d = r.json?.data;
  md.push(`- data 形状：${Array.isArray(d) ? 'array' : typeof d} · ${Array.isArray(d) ? d.length : (d ? 1 : 0)} 行 · totalCount=${r.json?.totalCount ?? '-'}`);
  md.push('```', ...dumpFields(r.json), '```', '');
  console.log(`PASS ${t.tag}  ${Array.isArray(d) ? d.length : 1} 行`);
}

md.push('---', '', `消耗约 ${spent} 次额度。`);
fs.writeFileSync(path.join(OUT_DIR, 'report3.md'), md.join('\n'), 'utf8');
console.log(`\n消耗约 ${spent} 次额度 → ${path.join(OUT_DIR, 'report3.md')}`);
