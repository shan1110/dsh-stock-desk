/**
 * 大盘分档（开发用）
 * 用法：node tools/test-marketstate.mjs
 *
 * 盯四件事：分档阈值、非重叠取样与 firstPassage 对帐、样本不够不给概率、今天在哪一档。
 */
import { stateTable, stateSeries, stateLine, crossCheck, WEAK_POS, STRONG_POS, MIN_STATE_N } from '../lib/marketstate.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

/**
 * 造一段个股与指数：指数走三浪（低 → 高 → 低），个股跟着但幅度不同。
 * 这样三档都会出现，且两边的位置分档能对上。
 */
const mk = (n = 600) => {
  const stocks = [];
  const index = [];
  for (let i = 0; i < n; i++) {
    const wave = Math.sin((i / n) * Math.PI * 3);
    const iClose = 3000 + wave * 600 + Math.sin(i / 5) * 8;
    index.push({
      date: `2022-${String(1 + Math.floor(i / 30)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`,
      close: iClose, high: iClose + 10, low: iClose - 10, open: iClose,
    });
    const sClose = 10 + wave * 1.5 + Math.sin(i / 3) * 0.25;
    stocks.push({
      date: index[i].date,
      close: sClose, open: sClose, high: sClose + 0.25, low: sClose - 0.25, volume: 1e6,
    });
  }
  return { stocks, index };
};

const fx = mk();
const base = { candles: fx.stocks, indexCandles: fx.index, horizon: 10, upPct: 4, downPct: 4 };

console.log('\n── 分档阈值');
{
  const labels = stateSeries([{ pos: 0 }, { pos: WEAK_POS }, { pos: WEAK_POS + 1 }, { pos: 50 }, { pos: STRONG_POS - 1 }, { pos: STRONG_POS }, { pos: 100 }, null, { pos: null }]);
  check('≤30 记弱', labels[0] === 'weak' && labels[1] === 'weak', `${labels[0]},${labels[1]}`);
  check('30~70 记中性', labels[2] === 'mid' && labels[3] === 'mid' && labels[4] === 'mid', `${labels[2]},${labels[3]},${labels[4]}`);
  check('≥70 记强', labels[5] === 'strong' && labels[6] === 'strong', `${labels[5]},${labels[6]}`);
  check('没有位置数据记 null（不是「中性」）', labels[7] === null && labels[8] === null, `${labels[7]},${labels[8]}`);
}

console.log('\n── 三档都有样本，且与 firstPassage 对得上');
{
  const t = stateTable(base);
  check('三档各一行', t?.rows?.length === 3, String(t?.rows?.length));
  check('每档都有样本', t.rows.every((r) => r.n > 0), t.rows.map((r) => r.n).join(','));
  const cc = crossCheck(base);
  check('三档样本 + 大盘缺数据的天 = 全样本', cc?.same === true, JSON.stringify(cc));
  check('缺数据的天不会被硬塞进「中性」', cc.nullLabel > 0 && cc.stateN === cc.fpN - cc.nullLabel, JSON.stringify(cc));
  check('概率在 0~100 之间', t.rows.every((r) => r.pUp >= 0 && r.pUp <= 100), '');
  check('今天落在某一档', ['weak', 'mid', 'strong'].includes(t.now), String(t.now));
}

console.log('\n── 样本不够不给概率');
{
  // 只给 60 根：三档里必有一两档样本 < 8
  const small = { ...base, candles: fx.stocks.slice(0, 60), indexCandles: fx.index.slice(0, 60) };
  const t = stateTable(small);
  if (!t) check('太短时返回 null（不硬凑）', true, '');
  else {
    const thin = t.rows.filter((r) => r.n < MIN_STATE_N);
    check('样本不足的档 ok=false', thin.every((r) => r.ok === false), thin.map((r) => `${r.state}:${r.n}`).join(','));
    const line = stateLine(t);
    check('汇总句遇到不足的档就说「没数据」', !thin.length || /不够|没有数据|不给概率/.test(line), line);
  }
}

console.log('\n── 汇总句');
{
  const line = stateLine(stateTable(base));
  check('说清今天在哪一档', /今天/.test(line), line);
  check('给出比例与样本量', /%/.test(line) && /样本/.test(line), '');
  check('没有数据时返回一句实话', /算不出来/.test(stateLine(null)), stateLine(null));
}

console.log('\n── 输入不全就返回 null');
{
  check('没有指数 K 线', stateTable({ ...base, indexCandles: [] }) === null, '');
  check('持有期非正', stateTable({ ...base, horizon: 0 }) === null, '');
  check('上方幅度非正', stateTable({ ...base, upPct: 0 }) === null, '');
}

console.log('\n── 样本与缺数据分开数');
{
  const t = stateTable(base);
  const rowsN = t.rows.reduce((a, b) => a + b.n, 0);
  check("三档加起来 + 缺数据 = 参与统计的采样点", rowsN + t.missingSamples === t.samples, `${rowsN}+${t.missingSamples} vs ${t.samples}`);
  check("参与统计的采样点 = 三条走法的样本", t.samples === crossCheck(base).fpN, `${t.samples} vs ${crossCheck(base).fpN}`);
  check("缺数据单独计数，不塞进任何一档", t.missingSamples === 0 || rowsN < t.samples, `${t.missingSamples}`);
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
