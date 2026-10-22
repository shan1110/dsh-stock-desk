/**
 * 自选一屏（开发用）
 * 用法：node tools/test-screen.mjs
 *
 * 盯四件事：只读已有结论、算不出来的不静默消失、排序按「今天该看谁」、汇总句不夸大。
 */
import { screenOne, screenSort, screenLine } from '../lib/screen.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

const mkA = (over = {}) => ({
  code: over.code ?? 'sz000001',
  name: over.name ?? '测试股',
  decision: {
    close: 10,
    primaryHorizon: 10,
    up: { price: 10.4, pct: 4 },
    down: { price: 9.6, pct: 4 },
    ev: { point: 0.05, low: -0.1, high: 0.2 },
    // key 跟着 side 走：判断「结论与规则名」的那条用例要的是 trim + trim-ev
    stance: { side: over.side ?? 'wait', key: over.key ?? (over.side ? `${over.side}-ev` : 'wait-ev') },
    edge: over.edge ?? { edge: false, why: null },
    trees: [{ horizon: 10, n: 80, pUp: 45, pDown: 40 }],
  },
  position: over.held ? { held: true, shares: 1000, cost: 10 } : {},
});

console.log('\n── 抽一行：只读已有字段');
{
  const r = screenOne(mkA({ code: 'sz002739', name: '儒意电影', side: 'trim' }));
  check('带代码与名称', r.code === 'sz002739' && r.name === '儒意电影', `${r.code}/${r.name}`);
  check('带结论与规则名', r.side === 'trim' && r.key === 'trim-ev', `${r.side}/${r.key}`);
  check('带上方下方与胜率', r.upPct === 4 && r.downPct === 4 && r.pUp === 45, `${r.upPct}/${r.downPct}/${r.pUp}`);
  check('期望原样取决策层那个数（不重算）', r.ev === 0.05, String(r.ev));
  check('带持有期与样本数', r.horizon === 10 && r.n === 80, `${r.horizon}/${r.n}`);
  check('持仓状态带出来', screenOne(mkA({ held: true })).held === true, '');
}

console.log('\n── 算不出来也要留一行');
{
  const r = screenOne(null, { code: 'sh600000', error: '腾讯取不到' });
  check('ok:false', r.ok === false, String(r.ok));
  check('带原因', r.error === '腾讯取不到', r.error);
  check('带代码（不能静默消失）', r.code === 'sh600000', String(r.code));
}

console.log('\n── 排序：今天该看谁');
{
  const rows = [
    screenOne(mkA({ code: 'a', side: 'wait' })),
    screenOne(mkA({ code: 'b', side: 'build' })),
    screenOne(mkA({ code: 'c', side: 'exit' })),
    screenOne(mkA({ code: 'd', side: 'trim' })),
    screenOne(null, { code: 'e', error: 'x' }),
    screenOne(mkA({ code: 'f', side: 'build', edge: { edge: true, why: '跨 0' } })),
  ];
  const s = screenSort(rows);
  check('建仓排最前，且在边缘的建仓更靠前', s[0].code === 'f' && s[1].code === 'b', s.map((x) => x.code).join(','));
  check('减仓在离场之前', s.findIndex((x) => x.side === 'trim') < s.findIndex((x) => x.side === 'exit'), '');
  check('「等」排在动作之后', s.findIndex((x) => x.side === 'wait') > s.findIndex((x) => x.side === 'exit'), '');
  check('算不出来的排最后', s[s.length - 1].code === 'e', s[s.length - 1].code);
}

console.log('\n── 汇总句：不夸大也不隐瞒');
{
  const one = screenLine([screenOne(mkA({ code: 'a', side: 'build' }))]);
  check('只有一只时也说得清', /1 只算出结论/.test(one) && /1 只要动手/.test(one), one);
  const allEdge = screenLine([
    screenOne(mkA({ code: 'a', edge: { edge: true, why: '跨 0' } })),
    screenOne(mkA({ code: 'b', edge: { edge: true, why: '跨 0' } })),
  ]);
  check('全都跨过 0 时直说「分不出方向」', /区间都跨过 0/.test(allEdge) && /分不出方向/.test(allEdge), allEdge);
  const mix = screenLine([screenOne(mkA({ code: 'a', edge: { edge: true, why: 'x' } })), screenOne(mkA({ code: 'b' }))]);
  check('有能区分的时候报数量', /1 只能把期望和 0 区分开/.test(mix), mix);
  const bad = screenLine([screenOne(null, { code: 'x', error: 'y' })]);
  check('全都没算出来时明说', /没有一只算出结论/.test(bad), bad);
  const withBad = screenLine([screenOne(mkA({ code: 'a' })), screenOne(null, { code: 'x', error: 'y' })]);
  check('有算不出来的要报数量', /1 只没算出来/.test(withBad), withBad);
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
