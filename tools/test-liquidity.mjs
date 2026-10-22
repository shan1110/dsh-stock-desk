/**
 * 可执行性分档：拿成交量做除法，不猜盘口。
 *
 * 三档阈值（1% / 10%）是交易常识（占比越小冲击越小），不是回测拟合出来的；
 * 这里验的是「算得对、边界对、算不出时说算不出」，不验阈值本身是否最优。
 *
 * 用法：node tools/test-liquidity.mjs
 *
 * @author cai shan
 * @date 2026-10-25 21:05
 */

import { sizeCheck, sizeLine, SIZE_BANDS } from '../lib/liquidity.js';

let pass = 0;
let fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  PASS  ${name}${extra ? `  → ${extra}` : ''}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? `  → ${extra}` : ''}`); }
};

/** 造 n 根日线，成交量恒为 lots 手 */
const bars = (n, lots) => Array.from({ length: n }, (_, i) => ({ date: `d${i}`, close: 10, volume: lots }));

console.log(`\n── 阈值常量（${SIZE_BANDS.smooth}% / ${SIZE_BANDS.batch}%）`);
check('阈值是 1 与 10', SIZE_BANDS.smooth === 1 && SIZE_BANDS.batch === 10, JSON.stringify(SIZE_BANDS));

console.log('\n── 1 手 = 100 股');
{
  // 日均 1 万手 = 100 万股；买 5000 股 = 0.5%
  const s = sizeCheck({ shares: 5000, close: 10, day: bars(20, 10000) });
  check('日均成交股数按 100 股/手换算', Math.round(s.avgShares) === 1_000_000, String(Math.round(s.avgShares)));
  check('占比 0.5%', Math.abs(s.ratioPct - 0.5) < 1e-9, String(s.ratioPct));
  check('分档 smooth', s.band === 'smooth', s.band);
}

console.log('\n── 三档边界');
{
  const s1 = sizeCheck({ shares: 9_999, close: 10, day: bars(20, 10000) });   // 0.9999%
  const s2 = sizeCheck({ shares: 10_000, close: 10, day: bars(20, 10000) });  // 1.0%
  const s3 = sizeCheck({ shares: 99_999, close: 10, day: bars(20, 10000) });  // 9.9999%
  const s4 = sizeCheck({ shares: 100_000, close: 10, day: bars(20, 10000) }); // 10%
  check('不到 1% → 直接挂', s1.band === 'smooth', `${s1.ratioPct.toFixed(4)}% → ${s1.band}`);
  check('正好 1% → 分两批', s2.band === 'batch', `${s2.ratioPct.toFixed(4)}% → ${s2.band}`);
  check('不到 10% → 分两批', s3.band === 'batch', `${s3.ratioPct.toFixed(4)}% → ${s3.band}`);
  check('正好 10% → 限价分批', s4.band === 'heavy', `${s4.ratioPct.toFixed(4)}% → ${s4.band}`);
}

console.log('\n── 量比与均量');
{
  const d = bars(20, 10000);
  d[19].volume = 20000; // 最近一天翻倍
  const s = sizeCheck({ shares: 1000, close: 10, day: d });
  check('最近一天量比算得对（≈1.95）', Math.abs(s.lastRatio - 1.95) < 0.06, s.lastRatio.toFixed(3));
  check('均量按 20 日算', s.n === 20, String(s.n));
}

console.log('\n── 算不出的情况要说算不出');
{
  check('没有日线 → null', sizeCheck({ shares: 1000, close: 10, day: [] }) === null);
  check('只有 4 根 → null（少于 5 根不给）', sizeCheck({ shares: 1000, close: 10, day: bars(4, 10000) }) === null);
  const s = sizeCheck({ shares: null, close: 10, day: bars(20, 10000) });
  check('没有股数时仍给出日均量', s !== null && s.shares === null && Number.isFinite(s.avgLots), JSON.stringify({ shares: s?.shares, ratioPct: s?.ratioPct }));
  check('没有股数时不编一个占比', s.ratioPct === null && s.verdict === null, String(s.ratioPct));
}

console.log('\n── 一句话里三个数都在');
{
  const s = sizeCheck({ shares: 200000, close: 8.04, day: bars(20, 374515) });
  const line = sizeLine(s);
  check('有均量', /日均量 [\d,]+ 手/.test(line), line.slice(0, 40));
  check('有占比', /占日均成交的 [\d.]+%/.test(line), line.slice(0, 80));
  check('有结论', /直接挂单|分两批|限价/.test(line), line.slice(-30));
  check('不出现「流动性良好」这类形容词', !/流动[性]?良好/.test(line));
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
