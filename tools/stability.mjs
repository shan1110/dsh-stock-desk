/**
 * 结论稳定性：这套方法在过去 N 个交易日里换过几次结论。
 * 用法：node tools/stability.mjs [--code=sz002739] [--days=60] [--offline]
 *
 * 为什么要有这个工具。用户问「今天该买还是该卖」，隐含的前提是「这个答案能撑几天」。
 * 如果同一套规则在过去两个月里换了十次结论，那它给的不是指导，是每天一个新建议。
 * 换手率是这类方法最该被检验、却最容易不被看见的一项 —— 因为它不在任何一屏上。
 *
 * 做法：把日线截断到第 t 天，重跑整条分析链路，记下那一天的结论。
 * 这样「结论」与真实使用时是同一份代码算出来的，不是另写一套近似规则。
 *
 * 代价：每个交易日约 0.1 秒（60 天约 7 秒），所以它不进线上链路，只做离线核查。
 */

import { readFileSync } from 'node:fs';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';

const args = process.argv.slice(2);
const arg = (name, def) => {
  const hit = args.find((x) => x.startsWith(`--${name}=`));
  return hit ? hit.split('=')[1] : def;
};
const code = arg('code', 'sz002739');
const days = Math.max(5, Math.min(250, Number(arg('days', '60')) || 60));
const fixture = arg('fixture', `tools/fixtures/${code}.json`);

const fx = JSON.parse(readFileSync(fixture, 'utf8'));
const day = fx.day.candles;

const marketFor = (slice, idxSlice) => ({
  async kline(c, o = {}) {
    if (c === INDEX_CODE) return { ok: true, candles: idxSlice, deepOk: true, name: '上证指数' };
    if (o.period === 'week') return { ok: true, candles: fx.week?.candles ?? [] };
    return { ok: true, candles: slice, deepOk: true };
  },
  async session() { return fx.session ?? { open: true }; },
  async overview() { return null; },
});
// 离线核查只用免费档：付费快照是「今天」的，用它重放历史会把未来信息带回去
const store = {
  async load() { return { investoday: { apiKey: 'k', enabled: true }, positions: {} }; },
  async save() {},
};
const ivSnapshot = async () => ({ ok: false, code: 'FREE', error: '稳定性核查只用免费档' });

const rows = [];
const from = Math.max(60, day.length - days);
for (let end = from; end < day.length; end++) {
  // 周线也要截断：用全量周线重放历史，最后几周的信息会漏回当天
  const slice = day.slice(0, end + 1);
  const idxSlice = (fx.index?.candles ?? []).slice(0, end + 1);
  // eslint-disable-next-line no-await-in-loop
  const r = await collectAnalysis({ market: marketFor(slice, idxSlice), store, ivSnapshot }, code, { paid: false });
  rows.push({
    date: slice[slice.length - 1]?.date ?? null,
    side: r.ok ? (r.data?.decision?.stance?.side ?? null) : null,
    key: r.ok ? (r.data?.decision?.stance?.key ?? null) : null,
    close: r.ok ? (r.data?.decision?.close ?? null) : null,
    err: r.ok ? null : String(r.error ?? '失败').slice(0, 60),
  });
}

/** 结论变化：side 变了才算换结论；同一 side 换了规则名不算 */
const flips = [];
for (let i = 1; i < rows.length; i++) {
  if (rows[i].side && rows[i - 1].side && rows[i].side !== rows[i - 1].side) {
    flips.push({ date: rows[i].date, from: rows[i - 1].side, to: rows[i].side, key: rows[i].key });
  }
}

/** 每一段结论持续多少个交易日 */
const runs = [];
for (const r of rows) {
  const last = runs[runs.length - 1];
  if (last && last.side === r.side) last.n += 1;
  else runs.push({ side: r.side, from: r.date, n: 1 });
}

const bad = rows.filter((r) => r.err);
const sides = [...new Set(rows.map((r) => r.side).filter(Boolean))];
const dur = runs.map((x) => x.n);
const avg = dur.length ? Math.round((dur.reduce((a, b) => a + b, 0) / dur.length) * 10) / 10 : null;
const med = dur.length ? [...dur].sort((a, b) => a - b)[Math.floor(dur.length / 2)] : null;

console.log(`\n${code} 最近 ${rows.length} 个交易日的结论稳定性（只用免费档，日期 ${rows[0]?.date} → ${rows[rows.length - 1]?.date}）`);
if (bad.length) console.log(`  ${bad.length} 天算不出来：${bad[0].date} ${bad[0].err}`);
console.log(`  换结论 ${flips.length} 次，出现 ${sides.length} 种结论：[${sides.join(', ')}]`);
console.log(`  同一结论平均持续 ${avg} 个交易日，中位 ${med} 天，最长 ${Math.max(...dur, 0)} 天`);
for (const f of flips.slice(-6)) console.log(`  改口 ${f.date}：${f.from} → ${f.to}（${f.key}）`);
console.log('  最近的几段：');
for (const r of runs.slice(-5)) console.log(`    ${r.from} 起 ${r.side}，持续 ${r.n} 个交易日`);

// 判定用中位而不是均值。一段长达两个月的结论就能把均值拉到十天以上，
// 而使用者的体感是「一半的结论活不过几天」—— 中位说的才是体感。
const verdict = med === null ? '算不出来'
  : med < 3 ? '换得太勤：一半的结论活不过三天，这种结论不能当周计划用'
    : med < 8 ? '偏勤：大约几天一换，只适合按纪律执行，不适合当作持仓理由'
      : '相对稳定：可以按它安排一周以上的操作';
console.log(`\n判定：${verdict}`);
console.log('');
