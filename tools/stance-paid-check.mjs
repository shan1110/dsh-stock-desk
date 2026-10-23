/**
 * 三只票：免费 vs 付费，看结论会不会变。
 *
 * 目的很窄：**付费到底有没有可能改变动作**。此前只有 sz002739（wait）与 sh600519（wait/hold）
 * 两个真实样本，都是「门开了但动作没变」。这次特意挑结论不在等待一侧的票：
 *   sh601088 空仓 → build（标准仓），付费可能因为研报下调/解禁/看空评级降成试仓
 *   sh601166 浮盈 → hold，付费可能因为供应面改口
 *   sh601088 浮亏 → exit，付费只该在极端情况下改口（已是清仓，无处再降）
 *
 * 用法：node tools/stance-paid-check.mjs
 *
 * @author cai shan
 * @date 2026-10-29 17:40
 */

import { readFileSync, existsSync } from 'node:fs';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';
import { renderFacts } from '../lib/facts.js';

const CASES = [
  { code: 'sh601088', pos: null, why: '空仓 → build' },
  { code: 'sh601166', pos: 0.9, why: '浮盈 → hold' },
  { code: 'sh601088', pos: 1.2, why: '浮亏 → exit' },
];

const load = (code) => JSON.parse(readFileSync(`tools/fixtures/lite/${code}.json`, 'utf8'));
const marketOf = (fx) => ({
  async kline(c, o = {}) {
    if (c === INDEX_CODE) return { ok: true, candles: fx.index?.candles ?? fx.index, deepOk: true };
    if (o.period === 'week') return { ok: true, candles: fx.week?.candles ?? fx.week };
    return { ok: true, candles: fx.day?.candles ?? fx.day, deepOk: true };
  },
  async session() { return { open: true }; },
  async overview() { return null; },
});

const run = async (code, pos, paid) => {
  const fx = load(code);
  const last = (fx.day?.candles ?? fx.day).at(-1).close;
  const snap = paid
    ? JSON.parse(readFileSync(`tools/fixtures/paid/${code}.json`, 'utf8'))
    : null;
  const store = {
    async load() {
      return {
        investoday: snap ? { enabled: true, apiKey: 'k' } : {},
        positions: pos ? { [code]: { held: true, cost: Math.round(last * pos * 100) / 100, shares: 1000 } } : {},
      };
    },
    async save() {},
  };
  const r = await collectAnalysis({
    market: marketOf(fx), store,
    ivSnapshot: async () => (snap ? { ok: true, data: snap, quota: 0, cached: true } : { ok: false, code: 'FREE' }),
  }, code, { paid: Boolean(snap) });
  if (!r.ok) throw new Error(`${code} 分析失败：${r.error}`);
  return r.data;
};

const keyOf = (A) => A.decision?.stance?.key ?? '—';
const sideOf = (A) => A.decision?.stance?.side ?? '—';
const gates = (A) => [
  A.decision?.finance ? `财务 ${A.decision.finance.hard ?? 0} 条硬伤` : '',
  A.riskVeto ? '公告否决' : '',
  A.decision?.pressure?.supply?.hit ? '供应面命中' : '',
  A.decision?.pressure?.rating?.hit ? '看空评级' : '',
].filter(Boolean).join('、') || '无';

console.log('\n票       视角         免费结论          付费结论          动作变了吗  付费多开的门');
console.log('─'.repeat(96));
const rows = [];
for (const c of CASES) {
  const free = await run(c.code, c.pos, false);
  const paid = await run(c.code, c.pos, true);
  const changed = sideOf(free) !== sideOf(paid);
  const line = [
    c.code.padEnd(9),
    c.why.padEnd(14),
    `${sideOf(free)}(${keyOf(free)})`.padEnd(17),
    `${sideOf(paid)}(${keyOf(paid)})`.padEnd(17),
    (changed ? '变了' : '没变').padEnd(10),
    gates(paid),
  ].join(' ');
  console.log(line);
  rows.push({ case: c.why, code: c.code, free: sideOf(free), paid: sideOf(paid), changed, gates: gates(paid) });
}

// 台账：付费这一屏改了什么
console.log('\n付费台账（改动作的那几条）：');
for (const c of CASES.slice(0, 2)) {
  const paid = await run(c.code, c.pos, true);
  const ch = (paid.ledger?.changed ?? []);
  console.log(`  ${c.code} ${c.why}：${ch.length ? ch.map((x) => `${x.label ?? x.key} → ${x.text ?? ''}`).join('；') : '没有改动作的条目'}`);
}

const changedCount = rows.filter((r) => r.changed).length;
console.log(`\n三例里付费改变动作的有 ${changedCount} 例。`);
