/**
 * 改口对比：昨天说什么、今天说什么、为什么变。
 *
 * 这套件只验两件事：① 纯函数 `whatChanged` 的判定边界（容差、布尔门、跨 0）
 * ② 事实表确实把这一段印出来、编号也确实放行。
 *
 * 不验「变的方向对不对」—— 那是决策层的事，`test-decision` 与样本审计在管。
 *
 * 用法：node tools/test-whatchanged.mjs
 *
 * @author cai shan
 * @date 2026-10-26 22:00
 */

import { readFileSync } from 'node:fs';
import { driversOf, whatChanged } from '../lib/whatchanged.js';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';
import { renderFacts } from '../lib/facts.js';
import { idsInText, auditAnalysis } from '../lib/audit.js';
import { allowedIds } from '../lib/narrate.js';

let pass = 0;
let fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  PASS  ${name}${extra ? `  → ${extra}` : ''}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? `  → ${extra}` : ''}`); }
};

/** 造一份最小的驱动快照 */
const drv = (o = {}) => ({
  date: '2026-10-21', close: 10, key: 'wait-ev', side: 'wait',
  ev: 0.01, evLow: -0.1, upPx: 10.4, upPct: 4, downPx: 9.6, downPct: -4,
  pos60: 50, regime: 'mid', regimeVeto: false,
  riskVeto: false, financeBlock: false, supply: false, rating: false, consensusCut: null,
  ...o,
});

console.log('\n── 没变');
{
  const r = whatChanged(drv(), drv());
  check('结论没变时 changed=false', r.changed === false, r.note);
  check('没有差异时不硬凑原因', r.diffs.length === 0, r.diffs.map((x) => x.text).join('；'));
}

console.log('\n── 容差：小动静不算差异');
{
  const r = whatChanged(drv({ ev: 0.02 }), drv({ ev: 0.01 }));
  check('期望差 0.01R（容差 0.02）不算差异', r.diffs.length === 0, r.diffs.map((x) => x.text).join('；'));
  const r2 = whatChanged(drv({ close: 10.04 }), drv({ close: 10 }));
  check('现价差 0.4%（容差 0.5%）不算差异', r2.diffs.length === 0, r2.diffs.map((x) => x.text).join('；'));
  const r3 = whatChanged(drv({ pos60: 50.5 }), drv({ pos60: 50 }));
  check('位置差 0.5 个百分点（容差 1）不算差异', r3.diffs.length === 0);
}

console.log('\n── 期望跨 0：最关键的一条');
{
  const r = whatChanged(drv({ key: 'build-thin', ev: 0.06 }), drv({ key: 'wait-ev', ev: -0.03 }));
  check('判定为改口', r.changed === true, `${r.from} → ${r.to}`);
  check('指出「跨过 0」', r.diffs.some((x) => x.key === 'ev' && /跨过 0/.test(x.text)), r.diffs.map((x) => x.text).join('；'));
  check('一句话里写了从哪到哪', /build-thin/.test(r.note) && /wait-ev/.test(r.note), r.note.slice(0, 60));
}

console.log('\n── 布尔门：打开/关闭都要说');
{
  const r = whatChanged(drv({ key: 'hold-finance', financeBlock: true }), drv());
  check('财报门打开被指出', r.diffs.some((x) => x.key === 'financeBlock'), r.diffs.map((x) => x.text).join('；'));
  const r2 = whatChanged(drv({ key: 'hold-risk-event', riskVeto: true }), drv({ riskVeto: true }));
  check('门没变时不报', !r2.diffs.some((x) => x.key === 'riskVeto'), '');
}

console.log('\n── 算不出上一交易日时要说算不出');
{
  const r = whatChanged(drv(), null);
  check('没有昨天时 changed=false 且有说明', r.changed === false && /没有上一交易日/.test(r.note), r.note);
}

console.log('\n── 真夹具：事实表里印出来，编号也放行');
{
  const fx = JSON.parse(readFileSync('tools/fixtures/lite/sh600030.json', 'utf8'));
  const market = {
    async kline(c, o = {}) {
      if (c === INDEX_CODE) return { ok: true, candles: fx.index ?? [], deepOk: true };
      if (o.period === 'week') return { ok: true, candles: fx.week ?? [] };
      return { ok: true, candles: fx.day ?? [], deepOk: true };
    },
    async session() { return { open: true }; },
    async overview() { return null; },
  };
  const store = { async load() { return { investoday: {}, positions: {} }; }, async save() {} };
  const r = await collectAnalysis({ market, store, ivSnapshot: async () => ({ ok: false, code: 'FREE' }) }, 'sh600030', { paid: false });
  check('分析跑得出来', r.ok === true, r.error ?? '');
  const pv = r.data.prevView;
  check('算了上一交易日', Boolean(pv?.diff), JSON.stringify(pv?.error ?? 'ok'));
  check('上一交易日有日期', /^\d{4}-\d{2}-\d{2}$/.test(String(pv?.date)), String(pv?.date));
  const txt = renderFacts(r.data).join('\n');
  check('事实表印了这一段', /【和上一交易日比】/.test(txt), '');
  check('印了两行编号', /WC\.line/.test(txt) && /WC\.diff/.test(txt), '');
  const allowed = allowedIds(r.data);
  const leaked = idsInText(txt).filter((x) => !allowed.has(x));
  check('没有未放行的编号', leaked.length === 0, leaked.join(','));
  const bad = auditAnalysis(r.data);
  check('自洽检查没有违反项', bad.length === 0, JSON.stringify(bad).slice(0, 120));
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
