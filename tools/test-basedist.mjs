/**
 * 到期收益分布 + 四种做法各自的概率口径（开发用）
 * 用法：node tools/test-basedist.mjs
 *
 * 这一套盯的是「同一屏两个数」这类错：四种做法的概率必须各有各的口径，
 * 而且每一个数都能按定义复算出来。
 */
import { readFileSync } from 'node:fs';
import { endReturnDist, endDistLine } from '../lib/basedist.js';
import { compareOptions, optionLine } from '../lib/options.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

/** 造一串收盘价：涨跌幅序列给定，用来验「已知答案」 */
const fromRets = (start, rets) => {
  const out = [{ close: start }];
  let p = start;
  for (const r of rets) { p *= 1 + r / 100; out.push({ close: Math.round(p * 100) / 100 }); }
  return out;
};

console.log('\n── 到期分布：拿已知答案验');
{
  // 步长 = 持有期 2：从第 0 根起取 (0,2)、(2,4)、(4,6)…… 三次，涨跌涨
  const candles = fromRets(10, [+10, 0, -10, 0, +10, 0]);
  const d = endReturnDist({ candles, horizon: 2, from: 0, minN: 2 });
  check('样本量按步长取（6 根、持有期 2 → 3 个窗口）', d.n === 3, String(d.n));
  check('涨的占三分之二（窗口是 +10、−10、+10）', d.pPositive === 66.7, String(d.pPositive));
  check('跌的占三分之一', d.pNegative === 33.3, String(d.pNegative));
  check('中位是 +10（排序后中间那档）', d.median === 10, String(d.median));
  check('最差的一成是 −10 附近', d.p10 === -10, String(d.p10));
}

console.log('\n── 非重叠：步长不许退化成 1');
{
  // 20 根、持有期 5 → 只有 4 个不重叠窗口；滑动取样会给 15 个
  const candles = fromRets(10, Array.from({ length: 19 }, (_, i) => (i % 2 ? 1 : -1)));
  const d = endReturnDist({ candles, horizon: 5, from: 0, minN: 2 });
  check('20 根、持有期 5 → 3 个窗口（0/5/10），不是滑动的 15 个', d.n === 3, String(d.n));
}

console.log('\n── 样本不够时 ok 为假，但数照给');
{
  const candles = fromRets(10, [+5, +5, +5, +5]);
  const d = endReturnDist({ candles, horizon: 2, from: 0, minN: 12 });
  check('样本 2 < 12 → ok=false', d.ok === false, String(d.ok));
  check('但百分比仍然算出来（可以显示，只是要标明样本）', d.pPositive === 100, String(d.pPositive));
}

console.log('\n── 坏输入不炸');
{
  check('没有 K 线返回 null', endReturnDist({ candles: [], horizon: 10 }) === null, '');
  check('持有期 0 返回 null', endReturnDist({ candles: fromRets(10, [1, 2]), horizon: 0 }) === null, '');
  check('收盘价缺失的窗口被跳过', endReturnDist({ candles: [{ close: 10 }, { close: null }, { close: 11 }], horizon: 1 }) === null, '');
}

console.log('\n── 一句话要带齐四件事');
{
  const line = endDistLine(endReturnDist({ candles: fromRets(10, [+5, -5, +5, -5]), horizon: 1, minN: 2 }));
  check('写明持有期', /1 日到期/.test(line), line.slice(0, 20));
  check('写明涨的比例', /涨的 50%/.test(line), line);
  check('写明跌的比例', /跌的 50%/.test(line), line);
  check('写明样本量', /4 次非重叠样本/.test(line), line);
  check('null 输入返回 null', endDistLine(null) === null, '');
}

console.log('\n── 四种做法：每行一个口径，四个口径互不相同');
{
  const t = compareOptions({
    close: 10, shares: 2000, up: 10.4, down: 9.6,
    tree: { pUp: 45, pDown: 40, pFlat: 15, n: 100, medianFlatRet: -0.5 },
    dist: { n: 100, pPositive: 52, pNegative: 44, median: 0.3 },
  });
  const keys = t.rows.map((r) => r.key);
  check('四行都在', keys.join(',') === 'hold,add,trim,exit', keys.join(','));
  check('每行都有自己的概率口径说明', t.rows.every((r) => typeof r.odds?.def === 'string' && r.odds.def), '');
  const defs = t.rows.map((r) => r.odds.def);
  check('四个口径互不相同（这正是这次改的东西）', new Set(defs).size === 4, defs.join(' / '));
  const pcts = t.rows.map((r) => r.odds.pct);
  check('概率也不全一样', new Set(pcts).size > 1, pcts.join(' / '));
  // 逐个按定义复算
  check('不动：用首达概率 pUp', t.rows[0].odds.pct === 45, String(t.rows[0].odds.pct));
  check('加一半：用到期上涨比例 pPositive', t.rows[1].odds.pct === 52, String(t.rows[1].odds.pct));
  check('减一半：用到期下跌比例 pNegative', t.rows[2].odds.pct === 44, String(t.rows[2].odds.pct));
  check('清仓：不承担涨跌，概率是 100%', t.rows[3].odds.pct === 100, String(t.rows[3].odds.pct));
  check('样本量跟着各自的口径', t.rows[0].odds.n === 100 && t.rows[1].odds.n === 100, '');
}

console.log('\n── 缺分布的降级：不许拿首达概率冒名顶替');
{
  const t = compareOptions({
    close: 10, shares: 2000, up: 10.4, down: 9.6,
    tree: { pUp: 45, pDown: 40, pFlat: 15, n: 100 },
  });
  const add = t.rows.find((r) => r.key === 'add');
  const trim = t.rows.find((r) => r.key === 'trim');
  check('加一半没有分布时概率留空（不冒充 45%）', add.odds.pct === null, String(add.odds.pct));
  check('减一半同理', trim.odds.pct === null, String(trim.odds.pct));
  check('不动那一行仍然有概率（它本来就只需要首达）', t.rows[0].odds.pct === 45, String(t.rows[0].odds.pct));
  check('一句话里写明没概率，而不是编一个数', /没有可用概率/.test(optionLine(t, 'add')), optionLine(t, 'add'));
}

console.log('\n── 说明文字：不许再说「同一组概率」');
{
  const t = compareOptions({
    close: 10, shares: 2000, up: 10.4, down: 9.6,
    tree: { pUp: 45, pDown: 40, pFlat: 15, n: 100, medianFlatRet: -0.5 },
    dist: { n: 100, pPositive: 52, pNegative: 44 },
  });
  check('note 里不再有「同一组概率」这个说法', !/同一组概率/.test(t.note), t.note.slice(0, 40));
  check('note 里说明两行口径不同', /口径不同/.test(t.note), '');
  const src = readFileSync(new URL('../lib/options.js', import.meta.url), 'utf8');
  check('源码注释里也写了为什么改（留 why）', /到期收益/.test(src) && /首达/.test(src), '');
}

console.log('\n── 金额没变：这次只动概率口径');
{
  const t = compareOptions({
    close: 10, shares: 2000, up: 10.4, down: 9.6,
    tree: { pUp: 45, pDown: 40, pFlat: 15, n: 100, medianFlatRet: -0.5 },
    dist: { n: 100, pPositive: 52, pNegative: 44 },
  });
  const hold = t.rows[0];
  check('不动的向上金额 = (10.4−10)×2000', hold.ifUp === 800, String(hold.ifUp));
  check('不动的向下金额 = (9.6−10)×2000', hold.ifDown === -800, String(hold.ifDown));
  check('期望 = 三条路径加权', hold.ev === Math.round(0.45 * 800 + 0.4 * -800 + 0.15 * -100), String(hold.ev));
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
