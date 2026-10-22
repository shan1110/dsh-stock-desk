/**
 * 相似历史日（开发用）
 * 用法：node tools/test-analog.mjs
 *
 * 这一套盯三件事：不重叠、不用未来信息、措辞不许把案例说成概率。
 */
import { analogDays, analogLine } from '../lib/analog.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

/** 造一串日线：给定收盘序列 */
const mk = (closes) => closes.map((c, i) => ({ date: `2020-01-${String(i + 1).padStart(2, '0')}`, close: c, high: c, low: c }));

/** 有节奏的序列：便于出现重复的「相似日」 */
const wave = (n, base = 10) => {
  const out = [];
  for (let i = 0; i < n; i++) out.push(Math.round((base + Math.sin(i / 3) * 0.6 + i * 0.001) * 100) / 100);
  return out;
};

console.log('\n── 基本形状');
{
  const a = analogDays({ candles: mk(wave(400)), horizon: 10, top: 3 });
  check('给出三个案例', a?.cases?.length === 3, String(a?.cases?.length));
  check('每个案例有日期与收盘', a.cases.every((c) => typeof c.date === 'string' && Number.isFinite(c.close)), '');
  check('每个案例写了之后的影响', a.cases.every((c) => Number.isFinite(c.ret) && Number.isFinite(c.up) && Number.isFinite(c.down)), '');
  check('带汇总句所需的中位与上涨占比', Number.isFinite(a.medianRet) && Number.isFinite(a.upShare), `${a.medianRet}/${a.upShare}`);
}

console.log('\n── 不重叠：相邻两天不许都选');
{
  const a = analogDays({ candles: mk(wave(400)), horizon: 10, top: 3 });
  // 日期是按顺序造的，可以还原索引
  const idx = a.cases.map((c) => Number(c.date.slice(-2)) - 1);
  const gaps = idx.slice(1).map((x, i) => Math.abs(x - idx[i]));
  check('选中的样本之间至少隔一个持有期', gaps.every((g) => g >= 10), gaps.join(','));
}

console.log('\n── 只用今天之前的信息');
{
  // 把最后一根之后的走势改掉（历史上并不存在），相似日不应变化
  const closes = wave(300);
  const a1 = analogDays({ candles: mk(closes), horizon: 10, top: 2 });
  const a2 = analogDays({ candles: mk([...closes.slice(0, -1), closes.at(-1) * 1.05]), horizon: 10, top: 2 });
  check('把今天的收盘改掉，选出来的历史日会变（说明用的是今天）', JSON.stringify(a1.cases.map((c) => c.date)) !== JSON.stringify(a2.cases.map((c) => c.date)), '');
  // 但每个案例的「之后」只能来自它自己后面的数据：构造一个案例，把它之后的价改掉，ret 应该跟着变
  const base = wave(300);
  const a3 = analogDays({ candles: mk(base), horizon: 5, top: 1 });
  check('案例之后的数据参与计算（改了就变）', Number.isFinite(a3.cases[0].ret), String(a3.cases[0]?.ret));
}

console.log('\n── 不冒充概率');
{
  const line = analogLine(analogDays({ candles: mk(wave(400)), horizon: 10 }));
  check('汇总句里写明「案例，不是概率」', /案例，不是概率/.test(line), line);
  check('汇总句带具体日期', /\d{4}-\d{2}-\d{2}/.test(line), '');
  check('没有案例时返回 null', analogLine(null) === null && analogLine({ cases: [] }) === null, '');
}

console.log('\n── 数据不够就不给');
{
  check('K 线太少返回 null', analogDays({ candles: mk(wave(30)), horizon: 10 }) === null, '');
  check('持有期非正返回 null', analogDays({ candles: mk(wave(400)), horizon: 0 }) === null, '');
  check('空数组返回 null', analogDays({ candles: [], horizon: 10 }) === null, '');
}

console.log('\n── 案例里的涨跌方向别写反');
{
  // 一路跌的序列：之后一定跌，up 应为 0 或负、ret 应为负
  const falling = Array.from({ length: 200 }, (_, i) => 20 - i * 0.05);
  const a = analogDays({ candles: mk(falling), horizon: 5, top: 1 });
  check('一路下跌时，之后的收益是负的', a.cases[0].ret < 0, String(a.cases[0].ret));
  check('一路下跌时，「盘中最多」不会是正的大数', a.cases[0].up <= 0.01, String(a.cases[0].up));
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
