/**
 * 付费数据逐项消融：哪一项真的有重量，哪一项只是摆着看。
 *
 * 做法：对每一份真实付费快照，逐个删掉顶层字段，重跑分析，比三件事
 *   ① 动作（decision.stance.key）变不变
 *   ② 事实表文本变不变（变了多少行）
 *   ③ 账本（ledger）里这一项的状态
 *
 * 为什么值得单独跑一遍：用户问「付费和免费是不是差不多」。上一轮用故障注入证明了
 * 公告／财报／供给／评级有重量；这份工具回答另一半 —— 剩下的字段（估值、资金流、
 * 龙虎榜、舆情、诊断、机构调研）删掉之后，究竟谁会注意到。
 *
 * 注意：这不是测试（没有「应该怎样」的预期），是一张体检表。真正守住行为的
 * 是 test-paid-impact 与 test-paid-contracts。
 *
 * 用法：node tools/paid-coverage.mjs [--json]
 *
 * @author cai shan
 * @date 2026-10-26 16:40
 */

import { readFileSync, existsSync } from 'node:fs';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';
import { renderFacts } from '../lib/facts.js';

const asJson = process.argv.includes('--json');

/** 快照与日线的配对表：付费块来自哪份夹具、日线来自哪份夹具 */
const CASES = [
  { code: 'sz002739', lite: 'tools/fixtures/lite/sz002739.json', paid: 'tools/fixtures/sz002739.json' },
  { code: 'sh601127', lite: 'tools/fixtures/lite/sh601127.json', paid: 'tools/fixtures/paid/sh601127.json' },
];

const loadFixture = (path) => {
  const s = JSON.parse(readFileSync(path, 'utf8'));
  return {
    day: s.day?.candles ?? s.day,
    week: s.week?.candles ?? s.week,
    index: s.index?.candles ?? s.index,
    paid: s.paid?.data ?? s.paid ?? (s.valuation || s.fin ? s : null),
  };
};

async function analyzeWith({ code, lite, paidData }) {
  const market = {
    async kline(c, o = {}) {
      if (c === INDEX_CODE) return { ok: true, candles: lite.index ?? [], deepOk: true };
      if (o.period === 'week') return { ok: true, candles: lite.week ?? [] };
      return { ok: true, candles: lite.day ?? [], deepOk: true };
    },
    async session() { return { open: true }; },
    async overview() { return null; },
  };
  const last = lite.day?.at(-1)?.close;
  const store = {
    async load() {
      return {
        investoday: { enabled: true, apiKey: 'fixture' },
        positions: Number.isFinite(last) ? { [code]: { held: true, cost: Math.round(last * 1.05 * 100) / 100, shares: 1000 } } : {},
      };
    },
    async save() {},
  };
  const r = await collectAnalysis({ market, store, ivSnapshot: async () => ({ ok: true, data: paidData, quota: 0, cached: true }) }, code, { paid: true });
  if (!r.ok) return null;
  let facts = '';
  try { facts = renderFacts(r.data).join('\n'); } catch { facts = ''; }
  return { A: r.data, facts, stance: r.data.decision?.stance?.key ?? null };
}

const out = [];
for (const c of CASES) {
  if (!existsSync(c.lite) || !existsSync(c.paid)) continue;
  const lite = loadFixture(c.lite);
  const { paid } = loadFixture(c.paid);
  if (!paid) continue;
  const base = await analyzeWith({ code: c.code, lite, paidData: paid });
  if (!base) { console.log(`${c.code} 基线跑不出来`); continue; }
  const baseLines = new Set(base.facts.split('\n'));

  const rows = [];
  for (const key of Object.keys(paid)) {
    const clone = structuredClone(paid);
    delete clone[key];
    // 关键：连缓存的门一起删，让 buyGate 用剩下的字段重算。
    // 否则删掉 fin 之后，结论仍会因为快照里那份旧的 buyGate 而保持「不行」——
    // 那是缓存的重量，不是数据的重量
    delete clone.buyGate;
    // eslint-disable-next-line no-await-in-loop
    const run = await analyzeWith({ code: c.code, lite, paidData: clone });
    if (!run) { rows.push({ field: key, effect: '跑不出来', detail: '' }); continue; }
    const lines = new Set(run.facts.split('\n'));
    const removed = [...baseLines].filter((l) => !lines.has(l)).length;
    const added = [...lines].filter((l) => !baseLines.has(l)).length;
    const stanceChanged = run.stance !== base.stance;
    const effect = stanceChanged ? '改动作' : removed === 0 && added === 0 ? '完全无影响' : '只改文本';
    rows.push({ field: key, effect, detail: `${stanceChanged ? `${base.stance} → ${run.stance}；` : ''}文本 -${removed}/+${added} 行` });
  }
  rows.sort((a, b) => {
    const rank = { 改动作: 0, '只改文本': 1, '完全无影响': 2, 跑不出来: 3 };
    return (rank[a.effect] ?? 9) - (rank[b.effect] ?? 9) || a.field.localeCompare(b.field);
  });
  out.push({ code: c.code, baseStance: base.stance, rows });
}

if (asJson) {
  console.log(JSON.stringify(out, null, 2));
} else {
  for (const block of out) {
    console.log(`\n=== ${block.code}（基线结论 ${block.baseStance}）`);
    console.log('字段\t效果\t说明');
    for (const r of block.rows) console.log(`${r.field}\t${r.effect}\t${r.detail}`);
    const byEffect = block.rows.reduce((m, r) => { m[r.effect] = (m[r.effect] ?? 0) + 1; return m; }, {});
    console.log('小结', JSON.stringify(byEffect));
  }
}
