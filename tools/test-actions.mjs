/**
 * 加仓与减仓的后果（lib/actions.js）单测。
 *
 * 这一组全是算术，但算错的方向很危险：摊薄成本算反了会让人以为加仓能降低风险，
 * 减半的「少赚 / 少亏」弄错符号会把一条中庸的建议说成稳赚。所以每个数字都用
 * 手算的期望值钉住，而不是「看起来差不多」。
 */
import { actionConsequences } from '../lib/actions.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

const TREE = { pUp: 48.1, pDown: 36.4, pFlat: 15.6 };
const base = {
  close: 8.04, cost: 8.9, shares: 1000, addPx: 8.35, stop: 7.65, target: 8.35,
  tree: TREE, R: 0.39, evR: -0.01, planOk: true,
};

console.log('\n== 加仓：摊薄 / 抬高，以及止损那天的亏损');
{
  const a = actionConsequences(base).add;
  // 加半仓并取整手：1000/2 = 500
  check('加仓量是现有股数的一半、取到整手', a.addShares === 500 && a.newShares === 1500, `${a.addShares}/${a.newShares}`);
  // (8.90×1000 + 8.35×500) / 1500 = 8.7167
  check('摊薄后的成本按加权平均算', Math.abs(a.newCost - 8.72) < 0.005, String(a.newCost));
  // 8.90 − 8.7167 = 0.1833
  check('成本往下走记为正的摊薄', Math.abs(a.costMove - 0.18) < 0.005, String(a.costMove));
  // (7.65−8.90)×1000 = −1250
  check('加仓前的止损亏损 = (止损−成本)×股数', a.lossBefore === -1250, String(a.lossBefore));
  // −1250 + (7.65−8.35)×500 = −1600
  check('加仓后的止损亏损把新仓也算进去', a.lossAfter === -1600, String(a.lossAfter));
  check('多亏的部分只算新加的那一半', a.extraLoss === -350, String(a.extraLoss));
  check('把三支树的概率原样带出（概率不因加仓而变）', a.pDown === 36.4 && a.pUp === 48.1, `${a.pUp}/${a.pDown}`);

  // 加仓价高于成本：这时不是摊薄而是抬高，成本必须往上走
  const b = actionConsequences({ ...base, addPx: 9.5 }).add;
  check('加仓价高于成本时成本被抬高（costMove 为负）', b.costMove < 0 && b.newCost > 8.9, `${b.newCost} / ${b.costMove}`);

  // 加仓价恰好等于成本：既不摊薄也不抬高
  const c = actionConsequences({ ...base, addPx: 8.9 }).add;
  check('加仓价等于成本时成本不变', Math.abs(c.costMove) < 0.005, String(c.costMove));
}

console.log('\n== 加仓：门槛没过就不给钱数');
{
  const r = actionConsequences({ ...base, planOk: false });
  check('planOk=false 时不产出加仓数字', r.add === null);
  check('但要说明是被门槛挡住的（不是缺数据）', r.addBlocked === true);
  const r2 = actionConsequences({ ...base, addPx: null });
  check('没有加仓价时也不产出，且不标成「被门槛挡住」', r2.add === null && r2.addBlocked === false);
}

console.log('\n== 减仓：立即兑现 / 剩余风险 / 少赚少亏');
{
  const t = actionConsequences(base).trim;
  check('减仓量是现有股数的一半、取到整手', t.trimShares === 500 && t.left === 500, `${t.trimShares}/${t.left}`);
  // (8.04−8.90)×500 = −430
  check('立刻兑现 = (现价−成本)×减掉的股数', t.realized === -430, String(t.realized));
  // (7.65−8.90)×500 = −625
  check('剩余仓位在止损价上还要再亏多少', t.leftLoss === -625, String(t.leftLoss));
  check('两者相加就是「减半后仍按纪律走」的总账', t.totalIfStopped === -1055, String(t.totalIfStopped));
  // (8.35−8.04)×500 = 155
  check('先到上方时这部分少赚多少', t.forgoUp === 155, String(t.forgoUp));
  // (8.04−7.65)×500 = 195
  check('先到下方时这部分少亏多少', t.savedDown === 195, String(t.savedDown));
  // 减掉 500 股，放弃 −0.01R × 0.39 元/股 × 500 = 放弃 −1.95 元 → 期望代价 +1.95
  check('期望代价 = 减掉的股数 × 每股期望（放弃为负期望时为「省下」的反号）',
    Math.abs(t.evCost - 1.95) < 0.005, String(t.evCost));
  const pos = actionConsequences({ ...base, evR: 0.02 }).trim;
  check('每股期望为正时，减仓的期望代价是负的（放弃了正的期望收益）', pos.evCost < 0, String(pos.evCost));
}

console.log('\n== 全卖：清仓结论下才是「照结论做」的那个动作');
{
  const o = actionConsequences(base).out;
  check('股数就是持仓全部', o.shares === 1000);
  check('立刻兑现 = (现价−成本)×全部股数', o.realized === -860, String(o.realized));
  check('先到上方时全部少赚', o.forgoUp === 310, String(o.forgoUp));
  check('先到下方时全部少亏', o.savedDown === 390, String(o.savedDown));
}

console.log('\n== 边界：缺数据 / 不足一手');
{
  const none = actionConsequences({ close: 8.04, cost: 8.9, shares: 0 });
  check('没有持仓份额时三段都不产出', none.add === null && none.trim === null && none.out === null);
  check('没有持仓时也不标「被门槛挡住」', none.addBlocked === false);

  const noCost = actionConsequences({ ...base, cost: null });
  check('没有成本价时算不出兑现与摊薄', noCost.out === null && noCost.add === null && noCost.trim === null);

  // 150 股：减一半是 75 股，不足一手 → 不给减仓方案（A 股只能整手卖）
  const small = actionConsequences({ ...base, shares: 150 });
  check('不足一手时不给减仓方案', small.trim === null);
  // 加仓至少一手
  check('加仓量至少一手', small.add && small.add.addShares === 100, small.add && String(small.add.addShares));

  const noPrice = actionConsequences({ close: null, cost: 8.9, shares: 1000 });
  check('没有现价时什么都不算', noPrice.add === null && noPrice.trim === null && noPrice.out === null);

  // 没有目标价：少赚一栏留空，其余照算
  const noTarget = actionConsequences({ ...base, target: null });
  check('没有目标价时「少赚」留空，但兑现照算', noTarget.out.forgoUp === null && noTarget.out.realized === -860);
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
process.exitCode = fail === 0 ? 0 : 1;
