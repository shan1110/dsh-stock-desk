/**
 * 总起句（一句话）自检：它必须是「不用解释就能照做」的中文。
 *
 * 为什么单独立一套：这一段是一屏里唯一由程序拼的成段文字，用户读它的时间最长。
 * 他给过的原话是「下单是什么意思？」「改口条件这什么意思？我理解就是除非吧？」
 * 「这一档的期望值不是正的。这个话也很模糊」「这里面的 R 就是元吧？」
 * 「+85 元？有这么多？」——五句话，五个具体毛病。每一条都能用字符串断言锁住。
 */

import { briefing } from '../lib/briefing.js';

let pass = 0;
let fail = 0;
function check(name, ok, got) {
  if (ok) { pass += 1; console.log(`  PASS ${name}${got === undefined ? '' : `  → ${got}`}`); }
  else { fail += 1; console.log(`  FAIL ${name}${got === undefined ? '' : `  → ${got}`}`); }
}

/** 一份「持仓 + 该减」的结论：真实字段名与 lib/decision.js 的返回一致 */
const decide = (over) => ({
  ok: true,
  close: 8.85,
  primaryHorizon: 10,
  up: { id: 'R.ma20', price: 9.7, pct: 9.6 },
  down: { id: 'K.stop', price: 7.97, pct: -9.94 },
  ratio: 0.97,
  ev: { point: -0.02, low: -0.1, high: 0.07, beWin: 23.3 },
  stance: { side: 'trim', key: 'trim-trail', note: '这笔是浮盈，但收盘跌破了十天平均成本，按移动止盈先减一半' },
  t1: null,
  regime: { label: '大盘弱档', veto: false, usable: true, meanR: -0.06, n: 66 },
  ...over,
});

const A = (over) => ({
  code: 'sz002041', name: '登海种业',
  position: { held: true, shares: 100, cost: 8.661 },
  decision: decide(),
  entry: { ma20: 9.7, distPct: -8.8 },
  invalidation: { kind: 'price', price: 9.7, id: 'R.ma20', dir: '上', becomes: '可以再买回来', why: '收盘站上 9.7 元' },
  ...over,
});

console.log('\n【1】挂单那句：不许只丢一个行话');
{
  const b = briefing(A());
  const order = b.lines.find((x) => x.id === 'BR.order');
  check('有挂单那一句', Boolean(order), order?.text);
  check('不用「下单」这个词（用户问过「下单是什么意思」）', !/下单/.test(order.text), order.text);
  check('改说「怎么挂单」', /怎么挂单/.test(order.text), order.text);
  check('把两个价写进句子里，不用「下面那张表」指代', /9\.70/.test(order.text) && /7\.97/.test(order.text), order.text);
  check('说清为什么不按市价砸', /市价/.test(order.text), order.text);
}

console.log('\n【2】理由那句：不许写「期望值不是正的」这种空话');
{
  const b = briefing(A());
  const doLine = b.lines.find((x) => x.id === 'BR.do');
  check('有「今天做什么」那一句', Boolean(doLine), doLine?.text);
  check('带上动作词（减 / 清仓 / 持有）', /减|清仓|持有/.test(doLine.text), doLine.text);
  check('不再出现「这一档的期望值不是正的」', !/期望值不是正/.test(doLine.text), doLine.text);
  check('改成带数字的说法（-0.02 个 R）', /0\.02 个 R/.test(doLine.text), doLine.text);
  check('把 R 折成钱（1R 约 88 元）', /1R 约 88 元/.test(doLine.text), doLine.text);
  check('再折成每笔金额（约 2 元）', /约 2 元/.test(doLine.text), doLine.text);
}

console.log('\n【3】改口那句：按「除非」来写');
{
  const b = briefing(A());
  const flip = b.lines.find((x) => x.id === 'BR.flip');
  check('有改口那一句', Boolean(flip), flip?.text);
  check('标题不再是「改口只有一个条件」', !/^改口/.test(flip.text), flip.text);
  check('写成「什么情况下会改主意」', /什么情况下会改主意/.test(flip.text), flip.text);
  check('带「只有这一种」的限定', /只有这一种/.test(flip.text), flip.text);
  check('给出改成什么（可以再买回来）', /再买回来/.test(flip.text), flip.text);
  const none = briefing(A({ invalidation: { kind: 'none' } }));
  const flipNone = none.lines.find((x) => x.id === 'BR.flip');
  check('没有触发价时说「没有这种情况」，不硬编一个', /没有这种情况/.test(flipNone.text), flipNone.text);
}

console.log('\n【4】十次那句：R 要先换算成元');
{
  const b = briefing(A({
    outcome: { trials: 10, nWin: 2, nLose: 2, nFlat: 6, winR: 0.97, evR: -0.02, totalR: -0.2, riskPct: 1, totalPct: -0.2, maxLoseStreak: 2, streakPct: 23.3 },
  }));
  const ten = b.lines.find((x) => x.id === 'BR.ten');
  check('有十次那一句', Boolean(ten), ten?.text);
  check('解释 R 不是元', /不是元/.test(ten.text), ten.text);
  check('给出这只票的 1R 金额', /1R 约 88 元/.test(ten.text), ten.text);
  check('把 0.97R 折成约 85 元（与上面那个「+85 元」对得上）', /约 85 元/.test(ten.text), ten.text);
}

console.log('\n【5】四种做法：金额按几股算的必须写出来');
{
  const b = briefing(A({
    options: {
      best: 'hold',
      rows: [
        { key: 'hold', label: '不动', ifUp: 85, ifDown: -88, ev: -1.25, pct: 22.3 },
        { key: 'add', label: '加一半', ifUp: 170, ifDown: -176, ev: -2.5, pct: 47.3 },
      ],
    },
  }));
  const opts = b.lines.find((x) => x.id === 'BR.opts');
  check('有四种做法那一句', Boolean(opts), opts?.text);
  check('写清按几股算（100 股）', /100 股/.test(opts.text), opts.text);
  check('带「按赔率选」而不是「期望最高」', /按赔率选/.test(opts.text), opts.text);
  check('给出上下两个金额', /\+85/.test(opts.text) && /-88/.test(opts.text), opts.text);
}

console.log('\n【6】T+1：今天买的今天卖不了');
{
  const bought = briefing(A({ decision: decide({ t1: { blocked: true, boughtAt: '2026-10-22' } }) }));
  const t1 = bought.lines.find((x) => x.id === 'BR.t1');
  check('有 T+1 那一句', Boolean(t1), t1?.text);
  check('排在第一位（先读到它，再读做什么）', bought.lines[0]?.id === 'BR.t1', bought.lines[0]?.id);
  check('说清是今天买的', /今天买/.test(t1.text), t1.text);
  check('说清今天做不了、明天做', /今天做不了/.test(t1.text) && /明天/.test(t1.text), t1.text);
  check('说清不是取消这个动作', /不是取消/.test(t1.text), t1.text);
  const notBlocked = briefing(A({ decision: decide({ t1: { blocked: false } }) }));
  check('不需要拦时不出现这一句', !notBlocked.lines.some((x) => x.id === 'BR.t1'), '');
}

console.log('\n【7】每句都能单独读：没有一句以「见上文」这类指代开头');
{
  const b = briefing(A({
    outcome: { trials: 10, nWin: 2, nLose: 2, nFlat: 6, winR: 0.97, evR: -0.02, totalR: -0.2, riskPct: 1, totalPct: -0.2, maxLoseStreak: 2, streakPct: 23.3 },
    options: { best: 'hold', rows: [{ key: 'hold', label: '不动', ifUp: 85, ifDown: -88, ev: -1.25 }] },
  }));
  check('每句都不是空的', b.lines.every((x) => typeof x.text === 'string' && x.text.length > 8), String(b.lines.length));
  check('每句都有稳定编号（供事实表引用）', b.lines.every((x) => /^BR\./.test(x.id)), b.lines.map((x) => x.id).join(','));
  check('句子里没有「上文 / 见上」这种指代', b.lines.every((x) => !/上文|见上|前述/.test(x.text)), '');
  check('拼起来的整段约等于逐句相加', b.text === b.lines.map((x) => x.text).join(''), '');
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
process.exitCode = fail === 0 ? 0 : 1;
