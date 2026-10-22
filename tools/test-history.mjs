/**
 * 长期位置：三年日线窗口与七年周线窗口。
 *
 * 这套件验四件事：① 分位算得对（手工样本） ② 样本不够时给 null 而不是 0/50
 * ③ 两个窗口分开、不互相替代 ④ 事实表印出来且编号放行。
 *
 * 用法：node tools/test-history.mjs
 *
 * @author cai shan
 * @date 2026-10-27 10:05
 */

import { readFileSync } from 'node:fs';
import { longTermPosition, longTermLine } from '../lib/history.js';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';
import { renderFacts } from '../lib/facts.js';
import { idsInText } from '../lib/audit.js';
import { allowedIds } from '../lib/narrate.js';

let pass = 0;
let fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  PASS  ${name}${extra ? `  → ${extra}` : ''}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? `  → ${extra}` : ''}`); }
};

/** 造 n 根日线，收盘价从 1 递增到 n */
const ramp = (n, start = 1) => Array.from({ length: n }, (_, i) => ({
  date: `2024-${String(Math.floor(i / 28) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`,
  close: start + i,
}));

console.log('\n── 分位算得对');
{
  const day = ramp(200); // 收盘 1..200
  const t = longTermPosition({ day, close: 200 });
  check('最高价处的分位是 100%', t?.day?.pct === 100, String(t?.day?.pct));
  const t2 = longTermPosition({ day, close: 1 });
  check('最低价处的分位是 0.5%（1/200）', t2?.day?.pct === 0.5, String(t2?.day?.pct));
  const t3 = longTermPosition({ day, close: 100 });
  check('中间价的分位是 50%（含等于）', t3?.day?.pct === 50, String(t3?.day?.pct));
}

console.log('\n── 极值与日期');
{
  const day = ramp(150);
  day[10].close = 999; // 人为造一个高点
  const t = longTermPosition({ day, close: 100 });
  check('最高价取到 999', t?.day?.high === 999, String(t?.day?.high));
  check('最高价日期跟着那一根走', t?.day?.highDate === day[10].date, `${t?.day?.highDate} vs ${day[10].date}`);
  check('距最高的百分比是负的', t?.day?.fromHigh < 0, String(t?.day?.fromHigh));
  check('距最低的百分比是正的', t?.day?.fromLow > 0, String(t?.day?.fromLow));
}

console.log('\n── 样本不够要说不够');
{
  check('日线不足 100 根 → null', longTermPosition({ day: ramp(80), close: 50 }) === null);
  check('没有现价 → 用末根收盘', longTermPosition({ day: ramp(120) })?.close === 120);
  const t = longTermPosition({ day: ramp(120), week: ramp(30), close: 60 });
  check('周线不足 50 根 → week 为 null', t?.week === null, JSON.stringify(t?.week));
  const line = longTermLine(t);
  check('一句话里说明周线不够', /周线样本不够/.test(line ?? ''), (line ?? '').slice(-30));
}

console.log('\n── 两个窗口分开写');
{
  const day = ramp(300);
  const week = ramp(60, 100); // 周线收盘 100..159
  const t = longTermPosition({ day, week, close: 150 });
  check('日线分位与周线分位不是同一个数', t.day.pct !== t.week.pct, `${t.day.pct}% vs ${t.week.pct}%`);
  const line = longTermLine(t);
  check('一句话里两个窗口都点了名', /近 [\d.]+ 年/.test(line) && /按周线看/.test(line), (line ?? '').slice(0, 40));
  check('说明了周线是另一个口径', /周线口径/.test(line ?? ''), '');
}

console.log('\n── 真夹具：事实表印出来、编号放行');
{
  const fx = JSON.parse(readFileSync('tools/fixtures/lite/sh600519.json', 'utf8'));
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
  const r = await collectAnalysis({ market, store, ivSnapshot: async () => ({ ok: false, code: 'FREE' }) }, 'sh600519', { paid: false });
  check('分析跑得出来', r.ok === true, r.error ?? '');
  check('算出了长期位置', Boolean(r.data.hist?.day?.pct !== undefined), JSON.stringify(r.data.hist?.day?.pct));
  const txt = renderFacts(r.data).join('\n');
  check('事实表有这一节', /【这几年它在什么位置】/.test(txt), '');
  check('三个编号都印了', /HIST\.pct/.test(txt) && /HIST\.edge/.test(txt) && /HIST\.week/.test(txt), '');
  const allowed = allowedIds(r.data);
  const leaked = idsInText(txt).filter((x) => !allowed.has(x));
  check('没有未放行的编号', leaked.length === 0, leaked.join(','));
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
