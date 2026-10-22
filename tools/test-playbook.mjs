/**
 * 什么情况做什么（开发用）
 * 用法：node tools/test-playbook.mjs
 *
 * 这一套盯的是「动作有没有越过纪律」与「有没有编数」：
 * 每条动作都要能在 decision / options 里找到出处，找不到就是新算的。
 */
import { playbook, playbookLine } from '../lib/playbook.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

/** 一份最小可用的决策 + 持仓 */
const base = (over = {}) => ({
  decision: {
    close: 8.05,
    up: { price: 8.35, id: 'R.ma20' },
    down: { price: 7.72, id: 'K.stop' },
    stance: { side: 'hold', key: 'hold' },
    ...over.decision,
  },
  position: over.position ?? { held: true, shares: 2000 },
  options: over.options ?? {
    rows: [
      { key: 'hold', label: '不动', sharesAfter: 2000, ifUp: 600, ifDown: -660, ifFlat: -120, ev: -30 },
      { key: 'add', label: '加一半', sharesAfter: 3000, ifUp: 900, ifDown: -990, ifFlat: -180, ev: -45 },
      { key: 'trim', label: '减一半', sharesAfter: 1000, ifUp: 300, ifDown: -330, ifFlat: -60, ev: -15 },
      { key: 'exit', label: '清仓', sharesAfter: 0, ifUp: 0, ifDown: 0, ifFlat: 0, ev: 0 },
    ],
  },
});

console.log('\n── 三条情况，一条不少');
{
  const p = playbook(base());
  check('三行都在', p?.rows?.length === 3, String(p?.rows?.length));
  check('顺序是先上、先下、都没碰', p.rows.map((r) => r.id).join(',') === 'PB.up,PB.down,PB.flat', p.rows.map((r) => r.id).join(','));
  for (const r of p.rows) {
    check(`${r.id}：有「什么时候」`, typeof r.when === 'string' && r.when.length > 0, r.when);
    check(`${r.id}：有动作`, typeof r.act === 'string' && r.act.length > 10, r.act.slice(0, 40));
  }
}

console.log('\n── 持仓：到下方一律全出，不挪止损');
{
  const p = playbook(base());
  const down = p.rows.find((r) => r.id === 'PB.down');
  check('写的是全出，股数就是持仓股数', down.shares === 2000, String(down.shares));
  check('明确不许挪止损', /不挪止损/.test(down.act), down.act.slice(0, 40));
  check('金额取「不动」那一行的向下金额（同一个数）', down.money === -660, String(down.money));
  check('走掉之后要重新满足条件才算新的一笔', /重新满足建仓条件/.test(down.then), down.then.slice(0, 40));
}

console.log('\n── 持仓：到上方按纪律减，且用「减一半」那一行的数');
{
  const p = playbook(base());
  const up = p.rows.find((r) => r.id === 'PB.up');
  check('减 1000 股（减一半那一行给出的）', up.shares === 1000, String(up.shares));
  check('金额 = 减一半那一行的向上金额（不自己乘）', up.money === 300, String(up.money));
  check('不加仓：上方到了不是加仓理由', /不是加仓的理由|不再加/.test(up.then) || up.shares < 2000, up.then);
  check('剩下的仓位用同一个止损', /同一个止损/.test(up.then), up.then);
}

console.log('\n── 空仓：不追、不摊薄、不假装等到了便宜');
{
  const p = playbook(base({ position: { held: false, shares: 0 } }));
  check('空仓也照样三行（该说的都得说）', p.rows.length === 3, String(p.rows.length));
  const up = p.rows.find((r) => r.id === 'PB.up');
  const down = p.rows.find((r) => r.id === 'PB.down');
  check('到上方：明确不追', /不追/.test(up.act), up.act.slice(0, 30));
  check('到下方：这一笔作废', /作废/.test(down.act), down.act.slice(0, 30));
  check('空仓时没有股数', up.shares === 0 && down.shares === 0, `${up.shares}/${down.shares}`);
}

console.log('\n── 结论是离仓/减仓时，上方不打折');
{
  const p = playbook(base({ decision: { stance: { side: 'exit', key: 'exit-stop' } } }));
  const up = p.rows.find((r) => r.id === 'PB.up');
  check('判离仓时，到上方也不改主意', /不改主意|不等它到上方/.test(up.act), up.act.slice(0, 40));
  check('判离仓不给出「减一部分」这种中间动作', up.shares === 0, String(up.shares));
}

console.log('\n── 没有边界就不编价');
{
  const p = playbook(base({ decision: { up: null } }));
  const up = p.rows.find((r) => r.id === 'PB.up');
  check('上方算不出来时直说', /算不出来/.test(up.when), up.when);
  check('价格留空，不编一个数', up.price === null, String(up.price));
  check('并且说明只看下方那一条', /只看下方/.test(up.act), up.act.slice(0, 30));
  const p2 = playbook(base({ decision: { down: null } }));
  check('下方算不出来时说「没有止损位就不能下单」', /没有止损位/.test(p2.rows.find((r) => r.id === 'PB.down').act), '');
}

console.log('\n── 一个字：两边都没碰要说明它不是「什么都不发生」');
{
  const p = playbook(base());
  const flat = p.rows.find((r) => r.id === 'PB.flat');
  check('写明钱照样在变', /钱照样在变/.test(flat.then), flat.then.slice(0, 30));
  check('中间不加不减', /不加、不减/.test(flat.act), flat.act);
}

console.log('\n── 汇总句');
{
  const line = playbookLine(playbook(base()));
  check('带结论词', /^持有这一天/.test(line), line.slice(0, 20));
  check('三条情况都提到', /先到 8.35/.test(line) && /先到 7.72/.test(line) && /两边都没碰/.test(line), '');
  check('空输入返回 null', playbookLine(null) === null, '');
  check('没有结论就没有这张表', playbook({ decision: { close: 8 } }) === null, '');
  check('没有现价也没有', playbook({ decision: { stance: { side: 'hold' } } }) === null, '');
}

console.log("\n── 三条情况各自配一个概率（先碰哪一边，不是到期涨跌）");
{
  const base2 = {
    decision: {
      close: 8.05, primaryHorizon: 10,
      up: { price: 8.35, id: "R.ma20" }, down: { price: 7.72, id: "K.stop" },
      stance: { side: "hold" },
      trees: [{ horizon: 5, n: 155, pUp: 34.2, pDown: 29.7, pFlat: 36.1 }, { horizon: 10, n: 77, pUp: 49.4, pDown: 36.4, pFlat: 14.3 }],
    },
    position: { held: true, shares: 2000 },
  };
  const p = playbook(base2);
  const up = p.rows.find((r) => r.id === "PB.up");
  const down = p.rows.find((r) => r.id === "PB.down");
  const flat = p.rows.find((r) => r.id === "PB.flat");
  check("概率取主档（10 日），不取第一档", up.odds.p === 49.4 && down.odds.p === 36.4 && flat.odds.p === 14.3, `${up.odds.p}/${down.odds.p}/${flat.odds.p}`);
  check("三条情况的概率加起来是 100", Math.round(up.odds.p + down.odds.p + flat.odds.p) === 100, "");
  check("样本数取主档的 n", up.odds.n === 77, String(up.odds.n));
  check("没有树时不编概率", playbook({ decision: { ...base2.decision, trees: [] } }).rows.every((r) => !r.odds), "");
  check("外层也带上主档的样本数与持有期（便于汇总句说明）", p.treeN === 77 && p.horizon === 10, `${p.treeN}/${p.horizon}`);
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
