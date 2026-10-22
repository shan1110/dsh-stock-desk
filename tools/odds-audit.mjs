/**
 * 赔率阈值的复盘：判「赔率 ≥ 1 才加仓」这条线，历史站不站得住。
 *
 * 为什么要单独验。`lib/options.js` 现在按「每股期望 ÷ 每股风险」挑四种做法，
 * 分档阈值是 1 / 0 / −0.2 —— 这三个数是**判断**，不是从数据里拟合出来的。
 * 一个没验过的阈值写在界面上，比不写更危险：它看起来像结论。
 *
 * 验法。逐日走一遍历史：用那天为止的日线算出当天的赔率与推荐，再拿之后 h 个交易日的
 * **实际**每股涨跌对照。如果分档是有信息的，实际收益应当随赔率单调上升，
 * 且「赔率 ≥ 1」那一档的实际收益应当明显为正；如果各档一样，那这条线就是装饰。
 *
 * 口径说明（重要）：
 * ① 实际收益按「收盘到收盘」算，不按首达 —— 四种做法问的是到期结果，不是先碰哪边；
 * ② 每档的对照基准是「全部采样日的平均值」，避免牛市里各档一起变正而显得分档有效；
 * ③ 同一天的不同票不独立，但同一天的不同采样日也不独立 —— 显著性别当真，看方向与量级。
 *
 * 用法：
 *   node tools/odds-audit.mjs                 # 全部 lite 夹具，每 10 天采一次，h=10
 *   node tools/odds-audit.mjs --step=5 --h=20
 *   node tools/odds-audit.mjs --json          # 输出 JSON（前缀 ODDS_JSON）
 *
 * @author cai shan
 * @date 2026-10-25 14:05
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';

const args = process.argv.slice(2);
const num = (k, d) => {
  const a = args.find((x) => x.startsWith(`--${k}=`));
  return a ? Number(a.split('=')[1]) : d;
};
const STEP = num('step', 10);
const H = num('h', 10);
const MIN_BARS = num('min', 160);
const JSON_OUT = args.includes('--json');
const ONLY = (args.find((x) => x.startsWith('--only='))?.split('=')[1] ?? '').trim();

const DIR = 'tools/fixtures/lite';
if (!existsSync(DIR)) { console.log('没有 lite 夹具'); process.exit(2); }

const files = readdirSync(DIR)
  .filter((f) => f.endsWith('.json') && !f.startsWith('_') && (!ONLY || f.includes(ONLY)))
  .sort();

const buckets = [
  { key: 'ge1', label: '赔率 ≥ 1（加）', lo: 1, hi: Infinity },
  { key: 'ge0', label: '0 ~ 1（不动）', lo: 0, hi: 1 },
  { key: 'gem02', label: '−0.2 ~ 0（减半）', lo: -0.2, hi: 0 },
  { key: 'ltm02', label: '< −0.2（清仓）', lo: -Infinity, hi: -0.2 },
];
const bucketOf = (x) => buckets.find((b) => x > b.lo === false ? false : x >= b.lo && x < b.hi) ?? null;
const rows = [];
let skipped = 0;

for (const f of files) {
  const code = f.replace('.json', '');
  const fx = JSON.parse(readFileSync(`${DIR}/${f}`, 'utf8'));
  const day = fx.day ?? [];
  const index = fx.index ?? [];
  const week = fx.week ?? [];
  if (day.length < MIN_BARS + H + 1) { skipped++; continue; }

  for (let i = MIN_BARS; i + H < day.length; i += STEP) {
    const close = Number(day[i].close);
    if (!Number.isFinite(close) || close <= 0) continue;
    const dd = day.slice(0, i + 1);
    const ii = index.slice(0, Math.min(index.length, i + 1));
    const ww = week.slice(0, Math.max(1, Math.floor((i + 1) / 5)));
    const market = {
      async kline(c, o = {}) {
        if (c === INDEX_CODE) return { ok: true, candles: ii, deepOk: true };
        if (o.period === 'week') return { ok: true, candles: ww };
        return { ok: true, candles: dd, deepOk: true };
      },
      async session() { return { open: true }; },
      async overview() { return null; },
    };
    const store = {
      async load() { return { investoday: {}, positions: { [code]: { held: true, shares: 1000, cost: close } } }; },
      async save() {},
    };
    let r;
    try {
      // eslint-disable-next-line no-await-in-loop
      r = await collectAnalysis({ market, store, ivSnapshot: async () => ({ ok: false, code: 'FREE' }) }, code, { paid: false });
    } catch { continue; }
    const o = r?.data?.options;
    if (!o || !Number.isFinite(o.oddsRatio) || !Number.isFinite(o.perShareRisk) || o.perShareRisk <= 0) continue;

    const realized = Number(day[i + H].close) - close; // 每股实际涨跌（元）
    rows.push({
      code, date: day[i].date, ratio: o.oddsRatio, best: o.best,
      perShareEv: o.perShareEv, perShareRisk: o.perShareRisk,
      realized, realizedR: realized / o.perShareRisk,
    });
  }
}

if (!rows.length) { console.log('没有采到样本'); process.exit(1); }

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
const sd = (xs) => {
  if (xs.length < 2) return null;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};
const all = rows.map((r) => r.realizedR);

const line = (a, b, w) => String(a).padEnd(w) + b;
const out = [];
out.push(`样本：${files.length - skipped} 只票、${rows.length} 个采样日（每 ${STEP} 天采一次，结果看之后 ${H} 天）`);
out.push('');
out.push('【赔率分档 vs 实际】实际收益按收盘到收盘；基准是全部采样的平均');
out.push(line('分档', '次数      实际每股收益    实际R      胜率      相对基准      t', 26));
for (const b of buckets) {
  const xs = rows.filter((r) => r.ratio >= b.lo && r.ratio < b.hi);
  if (!xs.length) { out.push(line(b.label, '0          —              —         —          —', 26)); continue; }
  const rr = xs.map((x) => x.realizedR);
  const m = mean(rr);
  const s = sd(rr);
  const se = s === null ? null : s / Math.sqrt(rr.length);
  const base = mean(all);
  const diff = m - base;
  // 相对基准的 t：均值差 / 标准误（近似，不假设同方差）
  const t = se && se > 0 ? diff / se : null;
  const win = xs.filter((x) => x.realized > 0).length / xs.length * 100;
  out.push(line(
    b.label,
    `${String(xs.length).padEnd(9)}${(mean(xs.map((x) => x.realized))).toFixed(3).padStart(9)} 元`
    + `${m.toFixed(3).padStart(10)}R${win.toFixed(0).padStart(8)}%`
    + `${(diff >= 0 ? '+' : '') + diff.toFixed(3).padStart(9)}R`
    + `${t === null ? '' : (t >= 0 ? '  +' : '  ') + t.toFixed(2)}`,
    26,
  ));
}
out.push('');
out.push(`全部采样：实际 ${mean(all).toFixed(3)}R（每股 ${mean(rows.map((r) => r.realized)).toFixed(3)} 元）`);

// 单调性：从最差档到最好档，实际R应当一路向上
const byOrder = buckets.map((b) => {
  const xs = rows.filter((r) => r.ratio >= b.lo && r.ratio < b.hi).map((x) => x.realizedR);
  return xs.length ? mean(xs) : null;
}).reverse(); // 从「清仓」到「加」
let monotone = 0;
for (let i = 1; i < byOrder.length; i++) {
  if (byOrder[i] === null || byOrder[i - 1] === null) continue;
  if (byOrder[i] > byOrder[i - 1]) monotone++;
}
out.push(`单调性：${monotone} / ${byOrder.filter((x) => x !== null).length - 1} 个相邻档上升`);
out.push('');
out.push('【推荐行 vs 实际】（同一天同一票，只有推荐不同）');
const bestGroups = {};
for (const r of rows) (bestGroups[r.best] ??= []).push(r);
for (const [k, xs] of Object.entries(bestGroups)) {
  const rr = xs.map((x) => x.realizedR);
  out.push(`  ${String(k).padEnd(6)}${String(xs.length).padEnd(8)}实际 ${mean(rr).toFixed(3)}R`
    + `  胜率 ${(xs.filter((x) => x.realized > 0).length / xs.length * 100).toFixed(0)}%`);
}

if (JSON_OUT) console.log('ODDS_JSON ' + JSON.stringify({ step: STEP, h: H, n: rows.length, rows }));
for (const l of out) console.log(l);
