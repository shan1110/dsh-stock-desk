/**
 * 缺数据时的降级（开发用）
 * 用法：node tools/test-missing.mjs
 *
 * 盯一件事：某一节算不出来时，事实表要说清「缺的是什么」，
 * 而不是安安静静地少一段 —— 少一段与「今天没信号」在界面上分不开。
 */
import { readFileSync } from 'node:fs';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';
import { renderFacts } from '../lib/facts.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

const fx = JSON.parse(readFileSync('tools/fixtures/sz002739.json', 'utf8'));
const store = {
  async load() { return { investoday: { apiKey: 'k', enabled: true }, positions: {} }; },
  async save() {},
};
const run = async (market) => collectAnalysis({
  market, store, ivSnapshot: async () => ({ ok: false, code: 'FREE' }),
}, fx.code, { paid: false });

// 正常情形
const good = {
  async kline(c, o = {}) {
    if (c === INDEX_CODE) return { ok: true, candles: fx.index.candles, deepOk: true };
    if (o.period === 'week') return { ok: true, candles: fx.week.candles };
    return { ok: true, candles: fx.day.candles, deepOk: true };
  },
  async session() { return { open: true }; },
  async overview() { return null; },
};

console.log('\n── 数据齐全时不该有「没能算的部分」');
{
  const r = await run(good);
  check('算得出来', r.ok, r.error ?? '');
  check('没有缺失小节', (r.data.missingSections ?? []).length === 0, JSON.stringify(r.data.missingSections ?? []));
  check('事实表里没有那一节', !renderFacts(r.data).some((x) => x.includes('【没能算的部分】')), '');
  check('大盘分档在', Boolean(r.data.mstate?.rows?.length), '');
  check('持有期曲线在', Boolean(r.data.hcurve?.rows?.length), '');
}

console.log('\n── 取不到指数：大盘那一节缺席，但要说明');
{
  const noIndex = {
    ...good,
    async kline(c, o = {}) {
      if (c === INDEX_CODE) return { ok: false, error: '取不到' };
      return good.kline(c, o);
    },
  };
  const r = await run(noIndex);
  check('仍然算得出来（缺一节不该拖垮整份）', r.ok, r.error ?? '');
  const miss = r.data.missingSections ?? [];
  check('记下 MS 缺席与原因', miss.some((m) => m.id === 'MS' && /指数/.test(m.why)), JSON.stringify(miss));
  check('大盘分档这一节确实是空的', !r.data.mstate, String(r.data.mstate));
  const text = renderFacts(r.data);
  const at = text.findIndex((x) => x.includes('【没能算的部分】'));
  check('事实表里有说明这一节', at >= 0, String(at));
  check('说明里点明缺的是数据不是结论', text.slice(at, at + 4).some((x) => /缺的是数据，不是结论/.test(x)), '');
  check('没有把别的节当替代（曲线仍在）', Boolean(r.data.hcurve?.rows?.length), '');
}

console.log('\n── 日线太短：曲线缺席，也要说明');
{
  const short = {
    ...good,
    async kline(c, o = {}) {
      if (c === INDEX_CODE) return { ok: true, candles: fx.index.candles.slice(-40), deepOk: true };
      if (o.period === 'week') return { ok: true, candles: fx.week.candles.slice(-10) };
      return { ok: true, candles: fx.day.candles.slice(-8), deepOk: true };
    },
  };
  const r = await run(short);
  // 太短时整份分析可能直接判失败：那种情况下也算「说清了」，不算静默
  if (!r.ok) {
    check('太短时明确失败（有错误文本）', typeof r.error === 'string' && r.error.length > 0, r.error);
  } else {
    const miss = r.data.missingSections ?? [];
    check('记下 HC 缺席与原因', miss.some((m) => m.id === 'HC'), JSON.stringify(miss));
  }
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
