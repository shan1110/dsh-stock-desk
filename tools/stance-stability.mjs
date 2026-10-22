/**
 * 结论的稳定性：同一条纪律，今天说明天改，用户就没法照做。
 *
 * 做法：对每只票，沿着最后 N 个交易日逐日「把日线截断到那一天」重算一次结论，
 * 看结论（decision.stance.key）在这些天里翻了几次。
 *
 * 为什么值得量。用户的原话是「无法形成指导意见」。指导要能落地，前提是它**不天天变**：
 * 一只票如果今天「建仓」、明天「等」、后天又「建仓」，那不是纪律，是噪声，
 * 而「按纪律执行」这件事在噪声上没有任何意义。
 *
 * 这不是测试（没有「应该少于几次」的先验阈值），是一张体检表。
 * 判读方式写在输出里：翻转率 = 换结论的天数 ÷ 采样天数。
 *
 * 用法：
 *   node tools/stance-stability.mjs                 # 41 只票、最近 60 个交易日、空仓视角
 *   node tools/stance-stability.mjs --days=120 --limit=8
 *   node tools/stance-stability.mjs --json
 *
 * @author cai shan
 * @date 2026-10-26 19:30
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';

const args = process.argv.slice(2);
const num = (name, def) => {
  const a = args.find((x) => x.startsWith(`--${name}=`));
  const v = a ? Number(a.split('=')[1]) : NaN;
  return Number.isFinite(v) && v > 0 ? v : def;
};
const DAYS = num('days', 60);
const LIMIT = num('limit', 0);
const AS_JSON = args.includes('--json');

const DIR = 'tools/fixtures/lite';
if (!existsSync(DIR)) { console.log('没有 lite 夹具'); process.exit(2); }
let files = readdirSync(DIR).filter((f) => f.endsWith('.json') && !f.startsWith('_')).sort();
if (LIMIT) files = files.slice(0, LIMIT);

const marketFor = (d, w, i) => ({
  async kline(c, o = {}) {
    if (c === INDEX_CODE) return { ok: true, candles: i, deepOk: true };
    if (o.period === 'week') return { ok: true, candles: w };
    return { ok: true, candles: d, deepOk: true };
  },
  async session() { return { open: true }; },
  async overview() { return null; },
});
const store = { async load() { return { investoday: {}, positions: {} }; }, async save() {} };

const rows = [];
for (const f of files) {
  const code = f.replace('.json', '');
  const fx = JSON.parse(readFileSync(`${DIR}/${f}`, 'utf8'));
  const day = fx.day ?? [];
  const week = fx.week ?? [];
  const index = fx.index ?? [];
  if (day.length < 80) continue;
  const start = Math.max(60, day.length - DAYS);
  const seq = [];
  for (let cut = start; cut < day.length; cut += 1) {
    const d = day.slice(0, cut + 1);
    const lastDate = d.at(-1)?.date;
    if (!lastDate) continue;
    const w = week.filter((x) => x.date <= lastDate);
    const i = index.filter((x) => x.date <= lastDate);
    // eslint-disable-next-line no-await-in-loop
    const r = await collectAnalysis({ market: marketFor(d, w, i), store, ivSnapshot: async () => ({ ok: false, code: 'FREE' }) }, code, { paid: false });
    seq.push(r.ok ? (r.data.decision?.stance?.key ?? 'NONE') : 'ERR');
  }
  if (seq.length < 2) continue;
  let flips = 0;
  let longest = 1;
  let run = 1;
  for (let k = 1; k < seq.length; k += 1) {
    if (seq[k] !== seq[k - 1]) { flips += 1; longest = Math.max(longest, run); run = 1; } else run += 1;
  }
  longest = Math.max(longest, run);
  const counts = seq.reduce((m, k) => { m[k] = (m[k] ?? 0) + 1; return m; }, {});
  rows.push({
    code,
    days: seq.length,
    flips,
    flipPct: Math.round((flips / Math.max(1, seq.length - 1)) * 1000) / 10,
    longest,
    keys: Object.keys(counts).length,
    top: Object.entries(counts).sort((a, b) => b[1] - a[1])[0],
  });
}

if (!rows.length) { console.log('没有可算的票'); process.exit(1); }

const avg = (xs) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : 0);
const summary = {
  stocks: rows.length,
  days: DAYS,
  avgFlipPct: avg(rows.map((r) => r.flipPct)),
  medianFlipPct: (() => { const s = rows.map((r) => r.flipPct).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; })(),
  avgLongest: avg(rows.map((r) => r.longest)),
  avgDistinctKeys: avg(rows.map((r) => r.keys)),
};

if (AS_JSON) {
  console.log(JSON.stringify({ summary, rows }, null, 2));
} else {
  console.log(`\n结论稳定性：${summary.stocks} 只票，每只最近 ${DAYS} 个交易日，逐日重算（空仓视角）\n`);
  console.log('代码\t\t翻转率\t翻转次数/天数\t最长一段\t不同结论数\t最常见的结论');
  const sorted = [...rows].sort((a, b) => b.flipPct - a.flipPct);
  for (const r of sorted) {
    console.log(`${r.code}\t${r.flipPct}%\t${r.flips}/${r.days - 1}\t\t${r.longest} 天\t${r.keys}\t\t${r.top?.[0]}（${r.top?.[1]} 天）`);
  }
  console.log(`\n平均翻转率 ${summary.avgFlipPct}%，中位 ${summary.medianFlipPct}%，最长一段平均 ${summary.avgLongest} 天，平均出现 ${summary.avgDistinctKeys} 种结论`);
  console.log('读法：翻转率 30% 意味着每三个交易日就换一次说法；纪律要能执行，这个数越低越好，但过低也可能只是「一直说等」。');
}
