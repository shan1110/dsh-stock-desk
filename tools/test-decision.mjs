/**
 * 今日决策引擎自检（开发用）
 * 用法：node tools/test-decision.mjs
 *
 * 重点有三块，都是「错了就整节结论失效」的地方：
 * 1. 先达概率的计数口径 —— 非重叠、同日双触怎么算、三种走法的样本对不对得上；
 * 2. 期望值的算法 —— 每样本一个 R 结果求均值，而不是拿两个比例相乘；
 * 3. 结论规则的顺序 —— 破止损必须压过一切，大盘分档只能降档不能升档。
 */
import {
  firstPassage, rates, expectedValue, barriers, treeAt, stanceOf, buildDecision, regimeSizeScale,
  DECISION_HORIZONS, PRIMARY_HORIZON, MIN_REGIME_N, MIN_TREE_N, MAX_RISK_ATR, MAX_UP_ATR,
  relativeStrengthAt, edgeOf,
} from '../lib/decision.js';
import { riskEvent, RISK_ANN_DAYS, HARD_RISK_KINDS } from '../lib/risk.js';
import { entryLadder, ladderLine } from '../lib/ladder.js';
import { horizonView, horizonLine } from '../lib/hzview.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};
const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

const series = (n, fn) => Array.from({ length: n }, (_, i) => {
  const v = fn(i);
  return {
    date: `d${String(i).padStart(3, '0')}`,
    open: v.close, close: v.close,
    high: v.high ?? v.close * 1.005,
    low: v.low ?? v.close * 0.995,
    volume: v.volume ?? 1000,
  };
});
/** 每天固定涨跌 pct% 的序列；高低点各放宽 0.5%，避免恰好等于边界 */
const trend = (n, pct, base = 10) => series(n, (i) => ({ close: base * (1 + pct / 100) ** i }));

console.log('【1】先达概率：一直涨的序列先碰到上沿');
{
  const cs = trend(100, 2);
  const c = firstPassage(cs, { horizon: 5, upPct: 3, downPct: 3, ratio: 1, from: 0 });
  check('每个样本都判成先到上沿', c.up === c.n && c.down === 0 && c.flat === 0, `${c.up}/${c.n}`);
  check('没有同日双触', c.both === 0);
  check('非重叠取样：100 根、5 日窗 → 19 个样本', c.n === 19, String(c.n));
  check('先达天数中位是第 2 天', near(c.upDays[0], 2), String(c.upDays[0]));
  const r = rates(c);
  check('胜率 100%', near(r.pUp, 100), String(r.pUp));
  check('三种走法加起来是 100%', near(r.pUp + r.pDown + r.pFlat, 100), String(r.pUp + r.pDown + r.pFlat));
  check('每样本 R 记成 +赔率', r.meanR === 1, String(r.meanR));
  check('标准差为 0 时区间退化成一个点', r.ciR[0] === 1 && r.ciR[1] === 1, JSON.stringify(r.ciR));
}

console.log('\n【2】先达概率：一直跌的序列先碰到下沿，记 −1R');
{
  const cs = trend(100, -2);
  const c = firstPassage(cs, { horizon: 5, upPct: 3, downPct: 3, ratio: 2, from: 0 });
  check('全部判成先到下方', c.down === c.n, `${c.down}/${c.n}`);
  const r = rates(c);
  check('败率 100%', near(r.pDown, 100), String(r.pDown));
  check('每样本 R 记成 −1，与赔率无关', r.meanR === -1, String(r.meanR));
  check('正收益占比为 0', r.winShare === 0, String(r.winShare));
  // 一路跌：止损之后当然还在跌，所以「止损后最低点」必然低于止损价（负数）
  check('止损之后还会低多少：记录为负数', c.downWorse.length === c.down && c.downWorse.every((x) => x < 0),
    JSON.stringify(c.downWorse.slice(0, 3)));
}

console.log('\n【2b】止损之后又收回去：这一步要能数出「砍在地板上」的那些');
{
  // 先破下沿，再一路涨回起点之上 —— 这类样本就是「止损砍在地板上」
  const cs = series(40, (i) => (i < 10
    ? { close: 10 - i * 0.4, high: 10 - i * 0.4 + 0.05, low: 10 - i * 0.4 - 0.05 }
    : { close: 10 + (i - 10) * 0.5, high: 10 + (i - 10) * 0.5 + 0.05, low: 10 + (i - 10) * 0.5 - 0.05 }));
  const t = treeAt({ candles: cs, from: 0, upPct: 3, downPct: 3, ratio: 1, regimeAt: null, barriers: { up: null, down: null } }, 5);
  check('止损之后最低点中位是负数（纪律省下的那一段）', t.downWorseMedian < 0, String(t.downWorseMedian));
  check('最差一成比中位更深', t.downWorseWorst <= t.downWorseMedian, `${t.downWorseWorst} vs ${t.downWorseMedian}`);
  check('先到下方的那部分里，有一部分期末收回了起点之上（100 − downHoldPct > 0）',
    t.downHoldPct !== null && t.downHoldPct < 100, String(t.downHoldPct));
}

console.log('\n【3】先达概率：横盘不动 → 两边都没碰，结果是期末变化折成 R');
{
  const cs = series(100, () => ({ close: 10, high: 10.1, low: 9.9 }));
  const c = firstPassage(cs, { horizon: 10, upPct: 3, downPct: 3, ratio: 1, from: 0 });
  check('全部是「都没碰」', c.flat === c.n, `${c.flat}/${c.n}`);
  const r = rates(c);
  check('第三种走法不是零结果，而是期末收益 ÷ 下方距离', r.meanR === 0 && r.n > 0, String(r.meanR));
}

console.log('\n【4】先达概率：同一天两条线都碰到 → 算亏损，并单独计数');
{
  const cs = series(60, () => ({ close: 10, high: 10.5, low: 9.5 }));
  const c = firstPassage(cs, { horizon: 5, upPct: 3, downPct: 3, ratio: 2, from: 0 });
  check('每个样本都双触', c.both === c.n, `${c.both}/${c.n}`);
  check('双触不计入「先到上方」', c.up === 0, String(c.up));
  check('双触计入「先到下方」', c.down === c.n, String(c.down));
  const r = rates(c);
  check('双触的样本 R 是 −1', r.meanR === -1, String(r.meanR));
}

console.log('\n【5】先达概率：样本不足与区间切片');
{
  const cs = trend(30, 1);
  const c = firstPassage(cs, { horizon: 20, upPct: 3, downPct: 3, ratio: 1, from: 20 });
  check('30 根跑 20 日窗几乎没样本', c.n <= 1, String(c.n));
  const regimeAt = cs.map((_, i) => (i % 2 ? 'weak' : 'calm'));
  const big = trend(100, 2);
  const c2 = firstPassage(big, { horizon: 5, upPct: 3, downPct: 3, ratio: 1, from: 0, regimeAt: big.map((_, i) => (i % 2 ? 'weak' : 'calm')) });
  check('大盘分档的两组样本加起来等于总数', c2.byRegime.weak.n + c2.byRegime.calm.n === c2.n,
    `${c2.byRegime.weak.n}+${c2.byRegime.calm.n}=${c2.n}`);
  check('没有分档数据时两组都是空的', firstPassage(big, { horizon: 5, upPct: 3, downPct: 3, ratio: 1 }).byRegime.weak.n === 0);
}

console.log('\n【6】期望值：点估计取每样本均值，盈亏平衡胜率按三档算');
{
  const ev = expectedValue({ meanR: 0.3, ciR: [0.1, 0.5] }, 2);
  check('点估计直接用均值', ev.point === 0.3, String(ev.point));
  check('区间跟着传下去', ev.low === 0.1 && ev.high === 0.5, JSON.stringify([ev.low, ev.high]));
  check('赔率 2:1 需要 33.3% 的胜率', near(ev.beWin, 100 / 3, 0.01), ev.beWin.toFixed(2));
  check('赔率 0.5:1 需要 66.7% 的胜率', near(expectedValue({ meanR: 0 }, 0.5).beWin, 200 / 3, 0.01));
  const no = expectedValue({ meanR: null }, 2);
  check('没有样本时点估计为 null，但阈值仍然给', no.point === null && no.beWin > 33, JSON.stringify(no));
  // 三档：中间那一档「两个边界都没碰」不是 0，平衡线要比两档式子低
  const three = expectedValue({ meanR: 0.01, pFlat: 13, flatR: -0.09 }, 0.89);
  check('第三档存在时平衡胜率低于 1÷(1+赔率)',
    three.beWin < 100 / 1.89 - 1, `${three.beWin.toFixed(2)} vs ${(100 / 1.89).toFixed(2)}`);
  check('按 p=(1−f(1+x))÷(1+r) 算（sz002739 实盘 46.6%）',
    near(three.beWin, (100 * (1 - 0.13 * (1 - 0.09))) / 1.89, 0.01), three.beWin.toFixed(2));
  check('第三档为 0 时退化成两档式子', near(expectedValue({ meanR: 0, pFlat: 0, flatR: 0 }, 2).beWin, 100 / 3, 0.01));
  check('第三档正收益时平衡线更低', expectedValue({ meanR: 0, pFlat: 20, flatR: 0.5 }, 2).beWin < 100 / 3);
}

console.log('\n【7】边界：上沿取够远的最近压力，太远就退 ATR 通道');
{
  const close = 10;
  const atr = 0.4;
  const mk = (id, price) => ({ id, price, personal: false });
  const lv = (items) => ({ items, resistance: items.filter((x) => x.price > close), support: [] });
  // 0.2 元的压力太近（不到 0.5 个 ATR），跳过它取下一个
  const b1 = barriers({ close, atr, levels: lv([mk('R.near', 10.2), mk('R.ok', 10.6)]), exit: { stop: 9.5 } });
  check('太近的压力不当目标', b1.up.id === 'R.ok', b1.up.id);
  check('上沿距离按百分比给出来', near(b1.up.distPct, 6, 0.01), b1.up.distPct.toFixed(2));
  // 最近的压力在 3 个 ATR 之外 → 退回 ATR 通道并标出来
  const b2 = barriers({ close, atr, levels: lv([mk('R.far', 12)]), exit: { stop: 9.5 } });
  check('超过 3 个 ATR 的压力不当目标', b2.up.id === 'U.atr3' && b2.up.synthetic === true, b2.up.id);
  check('退到 3 个 ATR 处', near(b2.up.price, close + atr * MAX_UP_ATR, 0.01), String(b2.up.price));
  // 支撑太远：止损要封在 2.5 个 ATR
  const b3 = barriers({ close, atr, levels: lv([mk('R.ok', 10.6)]), exit: { stop: 8, stopId: 'S.lo20' } });
  check('荒唐远的止损被封在 2.5 个 ATR', near(b3.down.price, close - atr * MAX_RISK_ATR, 0.01), String(b3.down.price));
  check('封住时编号换成 K.stopCap', b3.down.id === 'K.stopCap' && b3.down.capped === true, b3.down.id);
  const b4 = barriers({ close, atr, levels: lv([mk('R.ok', 10.6)]), exit: { stop: 9.5, stopId: 'S.lo20' } });
  check('止损本身够近时用 K.stop（这个价在关键价位表里就是 K.stop），依据单独记',
    b4.down.id === 'K.stop' && b4.down.price === 9.5 && b4.down.basis === 'S.lo20',
    `${b4.down.id}@${b4.down.price}@${b4.down.basis}`);
}

console.log('\n【8】结论规则：破止损压过一切');
{
  const tree = { ok: true, downPrice: 9 };
  const ev = { point: 1, low: 0.5, beWin: 33 };
  const s1 = stanceOf({ held: true, close: 8.9, exit: { stop: 9 }, hold: { state: 'trim' }, plan: { ok: true }, ev, tree });
  check('持仓 + 收盘破止损 → 离场，不看形态', s1.side === 'exit' && s1.key === 'exit-stop', `${s1.side}/${s1.key}`);
  const s2 = stanceOf({ held: true, close: 10, exit: { stop: 9 }, hold: { state: 'trim' }, plan: { ok: true }, ev, tree });
  check('持仓 + 浮盈破十天线 → 减半', s2.side === 'trim' && s2.key === 'trim-trail', `${s2.side}/${s2.key}`);
  const s3 = stanceOf({ held: true, close: 10, exit: { stop: 9 }, hold: { state: 'hold' }, plan: { ok: true }, ev, tree });
  check('没破止损、期望值为正、四门成立 → 加仓', s3.side === 'add' && s3.key === 'add-ok', `${s3.side}/${s3.key}`);
  const s4 = stanceOf({ held: true, close: 10, exit: { stop: 9 }, hold: { state: 'hold' }, plan: { ok: false }, ev: { point: 0.1, low: 0.01, beWin: 33 }, tree });
  check('四门不成立 → 只拿着，不补仓', s4.side === 'hold' && s4.key === 'hold', `${s4.side}/${s4.key}`);
  const s4b = stanceOf({ held: true, close: 10, exit: { stop: 9 }, hold: { state: 'hold' }, plan: { ok: true }, ev: { point: 0.1, low: -0.05, beWin: 33 }, tree });
  check('四门成立但区间下沿为负 → 拿着等确认', s4b.side === 'hold' && s4b.key === 'hold-add-thin', `${s4b.side}/${s4b.key}`);
  const s5 = stanceOf({ held: true, close: 10, exit: { stop: 9 }, hold: { state: 'hold' }, plan: { ok: true }, ev, tree, regimeVeto: true });
  check('大盘那一档是负的 → 不加仓，降为拿着', s5.side === 'hold' && s5.key === 'hold-regime', `${s5.side}/${s5.key}`);
}

console.log('\n【9】结论规则：空仓的五条路径');
{
  const tree = { ok: true, downPrice: 9 };
  const base = { held: false, close: 10, tree };
  const evOk = { point: 0.3, low: 0.1, beWin: 33 };
  check('跌停收盘 → 等', stanceOf({ ...base, ev: evOk, limit: { closedAtDown: true } }).key === 'wait-limit');
  check('止损离现价不到 1% → 等', stanceOf({ ...base, close: 9.05, ev: evOk, tree: { ok: true, downPrice: 9 } }).key === 'wait-risk');
  check('期望值为负 → 不买', stanceOf({ ...base, ev: { point: -0.1, low: -0.3, beWin: 33 } }).key === 'wait-ev');
  check('点估计正、下沿负 → 只能试仓', stanceOf({ ...base, ev: { point: 0.2, low: -0.05, beWin: 33 } }).key === 'build-thin');
  check('点估计与下沿都正 → 可以建仓', stanceOf({ ...base, ev: evOk }).key === 'build');

  // ------------------------------------------------ 全市场情绪：只降一档，不否决
  //
  // 跌停家数远超涨停（见 lib/mood.js）时，价格上的赔率照样成立，但这一天不适合建标准仓。
  // 它和「财务不行」不是一回事：情绪是一天的状态，财务是一年的判断 —— 所以只降一档。
  check("空仓 + 情绪极端偏空 → 只降成试仓（不是「不买」）",
    stanceOf({ ...base, ev: evOk, moodWeak: true }).key === "build-mood");
  check("情绪偏空时的动作是「小仓试」，不是「等」",
    stanceOf({ ...base, ev: evOk, moodWeak: true }).side === "build-trial");
  check("情绪正常时不影响结论", stanceOf({ ...base, ev: evOk, moodWeak: false }).key === "build");
  check("情绪那一条的理由要说清是「全市场」，不是这只票自己",
    /全市场跌停家数/.test(stanceOf({ ...base, ev: evOk, moodWeak: true }).note));
  // 顺序：先把这只票自己的问题说完（赔率、事件、财务），再谈今天的市场温度
  check("赔率算不过账排在情绪之前",
    stanceOf({ ...base, ev: { point: -0.1, low: -0.3, beWin: 33 }, moodWeak: true }).key === "wait-ev");
  check("事件否决排在情绪之前",
    stanceOf({ ...base, ev: evOk, riskVeto: true, moodWeak: true }).key === "wait-risk-event");
  check("财务否决排在情绪之前",
    stanceOf({ ...base, ev: evOk, financeBlock: true, moodWeak: true }).key === "wait-finance");
  // 持有侧：情绪只压「加」，不压「减」
  check("持有 + 情绪偏空 → 不加仓",
    stanceOf({ held: true, close: 10, exit: { stop: 9 }, hold: { state: "hold" }, plan: { ok: true }, tree, ev: evOk, moodWeak: true }).key === "hold-mood");
  check("持有 + 情绪偏空 + 已破止损 → 仍然先减仓（情绪不改卖）",
    stanceOf({ held: true, close: 8, exit: { stop: 9 }, hold: { state: "hold" }, plan: { ok: true }, tree, ev: evOk, moodWeak: true }).key === "exit-stop");

  // ------------------------------------------------ 财务层否决：只压「买」与「加」
{
  // 财务判「不行」= 报表两处以上硬伤。它与「价格算不过账」是两件事：
  // 前者说这门生意不该用「买」这个动作，后者说这个位置不值得动手
  check('空仓 + 财务不行 → 等（不是「可以买」）',
    stanceOf({ ...base, ev: evOk, financeBlock: true }).key === 'wait-finance');
  check('财务不行的理由与赔率无关',
    /报表有两处以上硬伤/.test(stanceOf({ ...base, ev: evOk, financeBlock: true }).note));
  check('财务放行时照旧可以建仓',
    stanceOf({ ...base, ev: evOk, financeBlock: false }).key === 'build');
  // 顺序：更急的那条先说 —— 事件在财务之前，止损与赔率又在它们之前
  check('事件否决排在财务之前',
    stanceOf({ ...base, ev: evOk, riskVeto: true, financeBlock: true }).key === 'wait-risk-event');
  check('赔率算不过账排在财务之前',
    stanceOf({ ...base, ev: { point: -0.1, low: -0.3, beWin: 33 }, financeBlock: true }).key === 'wait-ev');
  // 持有：财务不行只压「加」，不压「减」
  const heldBase = { held: true, close: 10, exit: { stop: 9 }, hold: { state: 'hold' }, plan: { ok: true }, tree };
  check('持有 + 财务不行 → 不加仓',
    stanceOf({ ...heldBase, ev: evOk, financeBlock: true }).key === 'hold-finance');
  check('持有 + 财务不行，但已破止损 → 仍然先减仓（财务不改卖）',
    stanceOf({ ...heldBase, close: 8.9, ev: evOk, financeBlock: true }).key === 'exit-stop');
  check('持有 + 财务不行，浮盈跌破十天成本 → 仍然先止盈',
    stanceOf({ ...heldBase, hold: { state: 'trim' }, ev: evOk, financeBlock: true }).key === 'trim-trail');
  check('持有 + 财务不行，但要减仓的赔率条件命中 → 仍然先减',
    stanceOf({ ...heldBase, ev: { point: -0.1, low: -0.3, beWin: 33 }, financeBlock: true }).key === 'trim-ev');
}



  check('大盘那一档是负的 → 不建仓', stanceOf({ ...base, ev: evOk, regimeVeto: true }).key === 'wait-regime');
  check('样本不足 → 等，且说明是样本问题', stanceOf({ ...base, ev: evOk, tree: { ok: false } }).key === 'wait-sample');
  check('算不出赔率 → 等，且说明是距离问题', stanceOf({ ...base, ev: { point: null, beWin: null }, tree }).key === 'wait-barrier');
  // 事件否决：公告里的硬风险挡在建仓这一侧，赔率再正也不动
  check('有硬风险事件 → 不建仓', stanceOf({ ...base, ev: evOk, riskVeto: true }).key === 'wait-risk-event');
  check('大盘否决先于事件否决（先命中的理由更该说）',
    stanceOf({ ...base, ev: evOk, regimeVeto: true, riskVeto: true }).key === 'wait-regime');
  // 只压「加」不压「减」：破止损 + 有硬风险，仍然离场
  const s6 = stanceOf({ held: true, close: 8.9, exit: { stop: 9 }, hold: { state: 'trim' }, plan: { ok: true }, ev: { point: 1, low: 0.5, beWin: 33 }, tree: { ok: true, downPrice: 9 }, riskVeto: true });
  check('破止损仍然离场，事件风险不拦减仓', s6.side === 'exit' && s6.key === 'exit-stop', `${s6.side}/${s6.key}`);
  const s7 = stanceOf({ held: true, close: 10, exit: { stop: 9 }, hold: { state: 'hold' }, plan: { ok: true }, ev: { point: 1, low: 0.5, beWin: 33 }, tree: { ok: true, downPrice: 9 }, riskVeto: true });
  check('四门成立但有事 → 不加仓，降为拿着', s7.side === 'hold' && s7.key === 'hold-risk-event', `${s7.side}/${s7.key}`);
  const s8 = stanceOf({ held: true, close: 10, exit: { stop: 9 }, hold: { state: 'hold' }, plan: { ok: true }, ev: { point: -0.2, low: -0.3, beWin: 33 }, tree: { ok: true, downPrice: 9 }, riskVeto: true });
  check('赔率为负时仍然减仓，不被事件否决盖住', s8.side === 'trim' && s8.key === 'trim-ev', `${s8.side}/${s8.key}`);
}

console.log('\n【10】事件否决：公告里的硬风险怎么变成一条规则');
{
  const base = '2026-10-22';
  const ann = (risks) => ({ risks });
  const r = (date, risk) => ({ date, risk, title: 't' });

  const hard = riskEvent({ announcements: ann([r('2026-10-08', '监管处罚-立案调查')]), baseDate: base });
  check('立案调查在 30 天内 → 否决', hard?.veto === true && hard.items.length === 1, JSON.stringify(hard?.items?.[0]));
  check('给出距今天数（按最后交易日算，不是按今天）', hard?.items?.[0]?.ageDays === 14, String(hard?.items?.[0]?.ageDays));

  const soft = riskEvent({ announcements: ann([r('2026-10-08', '限售解禁'), r('2026-10-01', '减持预披露'), r('2026-09-30', '业绩预告')]), baseDate: base });
  check('解禁/减持/业绩预告不进否决（否则否决变成常态）', soft === null, JSON.stringify(soft));

  const old = riskEvent({ announcements: ann([r('2026-08-01', '监管处罚-立案调查')]), baseDate: base });
  check('超过 30 天的立案调查不再否决', old === null, JSON.stringify(old?.items?.[0]));

  const edge = riskEvent({ announcements: ann([r('2026-09-22', '监管处罚-立案调查')]), baseDate: base });
  check(`正好第 ${RISK_ANN_DAYS} 天仍然算（边界含等号）`, edge?.veto === true, String(edge?.items?.[0]?.ageDays));

  const future = riskEvent({ announcements: ann([r('2026-11-01', '监管处罚-立案调查')]), baseDate: base });
  check('未来日期不算（数据写错不该当「刚刚发生」）', future === null, JSON.stringify(future?.items?.[0]));

  const noDate = riskEvent({ announcements: ann([{ risk: '监管处罚-立案调查', title: 't' }]), baseDate: base });
  check('没有日期的风险不算（解析失败不能把人挡在门外）', noDate === null);

  check('没有公告段时返回 null（免费档）', riskEvent({ announcements: null, baseDate: base }) === null);
  check('公告段里没有风险条目时返回 null', riskEvent({ announcements: ann([]), baseDate: base }) === null);
  check('最后一根 K 线日期缺失时返回 null', riskEvent({ announcements: ann([r('2026-10-08', '监管处罚-立案调查')]), baseDate: null }) === null);

  // 用「接口真的会产出的标签」做样本：退市语义在接口里是「ST风险」/「上市终止」，
  // 没有「退市风险」这个词（这条以前写的就是那个词，规则写着、门却永远开不了）
  const two = riskEvent({ announcements: ann([r('2026-10-01', '平仓风险'), r('2026-10-15', '上市终止')]), baseDate: base });
  check('多条命中时按「最近优先」排序', two?.items?.[0]?.risk === '上市终止', two?.items?.map((x) => x.risk).join(','));
  check('规则文案写明窗口与类别', /30 天/.test(two?.rule ?? '') && /立案调查/.test(two?.rule ?? '') && /退市风险/.test(two?.rule ?? ''), two?.rule);
  check('硬风险名单是这四类，且每类都能被接口标签命中',
    HARD_RISK_KINDS.join(',') === '立案调查,平仓风险,ST风险,上市终止', HARD_RISK_KINDS.join(','));
}

console.log('\n【11】总装：规则顺序与大盘分档只降不升');
{
  const candles = trend(300, 0.3);
  const close = candles.at(-1).close;
  const levels = {
    close,
    items: [{ id: 'R.ma20', price: close * 1.04, personal: false }],
    resistance: [{ id: 'R.ma20', price: close * 1.04, personal: false }],
    support: [],
  };
  const d = buildDecision({
    candles, close, atr: close * 0.01, levels,
    exit: { stop: close * 0.96, stopId: 'S.lo20', breached: false, stopNote: '' },
    hold: { state: 'hold' }, plan: { ok: false }, position: { held: false }, limit: {},
  });
  check('算得出结论', Boolean(d?.ok));
  check('三个持有期都算了', d.trees.length === DECISION_HORIZONS.length && d.trees.map((t) => t.horizon).join(',') === DECISION_HORIZONS.join(','));
  check('样本够时主口径就是 10 日', d.primaryHorizon === PRIMARY_HORIZON, String(d.primaryHorizon));
  check('赔率 = 上方距离 ÷ 下方距离', near(d.ratio, d.up.pct / d.down.pct, 0.02), `${d.ratio} vs ${d.up.pct}/${d.down.pct}`);
  check('结论里带规则名，能被界面与文本引用', typeof d.stance.key === 'string' && d.stance.key.length > 0, d.stance.key);
  check('盯盘价里一定有止损与目标', d.watch.some((w) => w.role === 'stop') && d.watch.some((w) => w.role === 'target'));
  check('仓位口径 = 风险预算 ÷ 风险百分比', near(d.sizing.maxPositionPct, 100 / d.sizing.riskPct, 0.2), String(d.sizing.maxPositionPct));
  check('K 线太少时直接返回 null', buildDecision({ candles: trend(10, 1), close: 10, atr: 0.1, levels, exit: {}, hold: {}, plan: {} }) === null);
}


console.log('\n【10.5】T+1：今天买的今天卖不了，结论里必须写出来');
{
  const candles = trend(300, 0.3);
  const close = candles.at(-1).close;
  const levels = {
    close, items: [{ id: "R.ma20", price: close * 1.04, personal: false }],
    resistance: [{ id: "R.ma20", price: close * 1.04, personal: false }], support: [],
  };
  /** 造一份「持有 + 该减」的输入：hold.state=trim 直接命中移动止盈那条规则 */
  const mk = (position, today) => buildDecision({
    candles, close, atr: close * 0.01, levels,
    exit: { stop: close * 0.96, stopId: "S.lo20" },
    hold: { state: "trim" }, plan: { ok: false }, position, limit: {}, today,
  });
  const notToday = mk({ held: true, todayBuy: "2020-01-02" }, "2026-10-22");
  check("不是今天买的：t1 为 null（不拦）", notToday.stance.side === "trim" && notToday.t1 === null,
    `${notToday.stance.side}/${notToday.t1?.blocked}`);
  const today = mk({ held: true, todayBuy: "2026-10-22" }, "2026-10-22");
  check("今天买的：t1.blocked 标出来", today.t1?.blocked === true && today.t1.boughtAt === "2026-10-22",
    JSON.stringify(today.t1));
  check("动作不变：该减还是减（不是改成持有）", today.stance.side === "trim" && today.stance.key === "trim-trail",
    `${today.stance.side}/${today.stance.key}`);
  check("备注里写清今天卖不了、明天做", /T\+1/.test(today.stance.note) && /明天/.test(today.stance.note),
    today.stance.note);
  const legacy = mk({ held: true, todayBuy: true }, "2026-10-22");
  check("老数据里 todayBuy=true 也认（否则老配置的今天就漏掉了）", legacy.t1?.blocked === true,
    JSON.stringify(legacy.t1));
  const noBuy = mk({ held: true }, "2026-10-22");
  check("没标今天买：t1 为 null", noBuy.t1 === null, String(noBuy.t1));
  const buyingToday = buildDecision({
    candles, close, atr: close * 0.01, levels,
    exit: { stop: close * 0.96, stopId: "S.lo20" }, hold: { state: "hold" }, plan: { ok: false },
    position: { held: false }, limit: {}, today: "2026-10-22",
  });
  check("空仓时 T+1 不参与（没有可卖的东西）", buyingToday.t1 === null, String(buyingToday.t1));
}
console.log('\n【11】总装：大盘分档不足 MIN_REGIME_N 时不参与结论');
{
  const candles = trend(300, 0.3);
  const close = candles.at(-1).close;
  const levels = {
    close, items: [{ id: 'R.ma20', price: close * 1.04, personal: false }],
    resistance: [{ id: 'R.ma20', price: close * 1.04, personal: false }], support: [],
  };
  const idx = trend(candles.length, 0.1);
  const d = buildDecision({
    candles, indexCandles: idx, close, atr: close * 0.01, levels,
    exit: { stop: close * 0.96, stopId: 'S.lo20' }, hold: { state: 'hold' }, plan: { ok: false },
    position: { held: false }, limit: {},
  });
  const main = d.trees.find((t) => t.horizon === d.primaryHorizon);
  const bucket = d.regime.now ? main.byRegime[d.regime.now] : { n: 0 };
  check('分档样本数与真实切分一致', bucket.n <= main.n, `${bucket.n} ≤ ${main.n}`);
  check('分档样本不够时 regime.usable 为 false', d.regime.usable === (bucket.n >= MIN_REGIME_N),
    `n=${bucket.n} usable=${d.regime.usable}`);
  check('分档只能降档：没有否决时结论不受影响', d.regime.veto === false || d.stance.key.endsWith('regime'),
    `${d.regime.veto}/${d.stance.key}`);
  check('MIN_TREE_N 是整棵树的门槛', d.trees.every((t) => t.ok === (t.n >= MIN_TREE_N)));
  // 三档持有期各一条结论：顶层结论必须等于默认那一档，否则界面与文字会各说一套
  const byHz = d.byHorizon ?? [];
  check('每档都有一条结论', byHz.length === d.horizons.length && byHz.every((x) => x.stance?.key), String(byHz.length));
  const hp = byHz.find((x) => x.isPrimary) ?? null;
  check('默认那一档的结论与顶层一致', Boolean(hp) && hp.stance.key === d.stance.key, `${hp?.stance?.key} vs ${d.stance.key}`);
  check('默认那一档的期望与顶层一致', Boolean(hp) && hp.ev.point === d.ev.point, `${hp?.ev?.point} vs ${d.ev.point}`);
  check('每档都带自己的样本量与平衡胜率', byHz.every((x) => Number.isFinite(x.n) && Number.isFinite(x.ev.beWin)),
    byHz.map((x) => `${x.horizon}:${x.n}/${x.ev.beWin}`).join(' '));
  // 大盘折扣：只在「建仓 + 分档够用 + 两边期望都为正」时才算，算出来必须是「只缩不放、下限一半」
  check('建仓且分档够用时期望比换算成折扣', d.sizing.regimeScale === null
    || (d.sizing.regimeScale >= 0.5 && d.sizing.regimeScale <= 1), String(d.sizing.regimeScale));
  check('折后仓位 = 折前 × 折扣（一位小数）',
    d.sizing.regimeScale === null
      ? d.sizing.maxPositionPct === d.sizing.basePositionPct
      : near(d.sizing.maxPositionPct, Math.round(d.sizing.basePositionPct * d.sizing.regimeScale * 10) / 10, 0.001),
    `${d.sizing.basePositionPct} × ${d.sizing.regimeScale} = ${d.sizing.maxPositionPct}`);
}

console.log('\n【12】大盘折扣的算式本身（纯函数，四个闸门逐条钉住）');
{
  check('持有那一侧不算折扣（加仓有自己的四条门槛）',
    regimeSizeScale({ held: true, usable: true, evPoint: 0.3, evRegimePoint: 0.15 }) === null);
  check('分档样本不够时不算折扣',
    regimeSizeScale({ held: false, usable: false, evPoint: 0.3, evRegimePoint: 0.15 }) === null);
  check('全样本期望不为正时不算折扣',
    regimeSizeScale({ held: false, usable: true, evPoint: -0.1, evRegimePoint: 0.15 }) === null);
  check('这一档期望不为正时不算折扣（那时结论已经降档了）',
    regimeSizeScale({ held: false, usable: true, evPoint: 0.3, evRegimePoint: -0.05 }) === null);
  check('期望减半 → 仓位减半', regimeSizeScale({ held: false, usable: true, evPoint: 0.4, evRegimePoint: 0.2 }) === 0.5);
  check('期望是 0.62 倍 → 0.62', regimeSizeScale({ held: false, usable: true, evPoint: 0.4, evRegimePoint: 0.248 }) === 0.62);
  check('只缩不放：这一档更好也按 1 算',
    regimeSizeScale({ held: false, usable: true, evPoint: 0.2, evRegimePoint: 0.5 }) === 1);
  check('下限一半：这一档几乎没期望也只缩到 0.5',
    regimeSizeScale({ held: false, usable: true, evPoint: 1.0, evRegimePoint: 0.05 }) === 0.5);
}









console.log('\n【弱档里再切一刀】相对大盘强度');
{
  const mk = (n, drift, tag = '') => Array.from({ length: n }, (_, i) => {
    const day = new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10);
    const close = 10 * (1 + drift) ** i;
    return { date: tag + day, open: close, high: close, low: close, close };
  });
  const stock = mk(40, 0.01);
  const rsStrong = relativeStrengthAt(stock, mk(40, 0.001));
  check("跑赢大盘的每一天都记为强", rsStrong.slice(20).every((x) => x === "strong"), String(rsStrong[30]));
  check("前二十根没有足够窗口，记 null 而不是猜", rsStrong.slice(0, 20).every((x) => x === null));
  check("跑输大盘记为弱", relativeStrengthAt(stock, mk(40, 0.02)).slice(20).every((x) => x === "weak"));
  check("缺指数就全空，不填前后值", relativeStrengthAt(stock, []).every((x) => x === null));
  check("日期对不上全空", relativeStrengthAt(stock, mk(40, 0.01, "x")).every((x) => x === null));

  // 分桶：12 个弱档样本，奇偶交替切成两半
  const candles = mk(60, 0.002);
  const regimeAt = candles.map((_, i) => (i < 21 ? null : "weak"));
  const rsAt = candles.map((_, i) => (i < 21 ? null : (i % 2 ? "strong" : "weak")));
  const c = firstPassage(candles, { horizon: 3, upPct: 5, downPct: 3, ratio: 1.67, from: 20, regimeAt, rsAt });
  check("弱档总样本 = 两组之和", c.byRegime.weak.n === c.byWeakRs.strong.n + c.byWeakRs.weak.n,
    `${c.byRegime.weak.n} = ${c.byWeakRs.strong.n} + ${c.byWeakRs.weak.n}`);
  check("两组各一半", c.byWeakRs.strong.n === 6 && c.byWeakRs.weak.n === 6,
    `${c.byWeakRs.strong.n}/${c.byWeakRs.weak.n}`);
  const t = treeAt({ candles, from: 20, upPct: 5, downPct: 3, ratio: 1.67, regimeAt, rsAt, barriers: { up: { price: 10.5 }, down: { price: 9.7 } } }, 3);
  check("样本不足八个时 ok 为 false，界面不印", t.byWeakRs.strong.ok === false && t.byWeakRs.weak.ok === false);
  check("没有相对强度序列时两组都是空桶", firstPassage(candles, { horizon: 3, upPct: 5, downPct: 3, ratio: 1.67, from: 20, regimeAt }).byWeakRs.strong.n === 0);
}

// ------------------------------------------------ 入场价阶梯
//
// 这一块存在的理由：结论说「等」的时候，用户要的不是「再等等」，是「等到哪个价」。
{
  // 造一段能算出样本的日线：往返振荡，好让「先碰哪一边」有分布
  const candles = [];
  let px = 10;
  for (let i = 0; i < 400; i += 1) {
    px = px * (1 + (i % 7 === 0 ? 0.012 : i % 5 === 0 ? -0.011 : (i % 2 ? 0.002 : -0.0018)));
    const hi = px * 1.006;
    const lo = px * 0.994;
    candles.push({ date: `2020-01-${String((i % 28) + 1).padStart(2, "0")}`, open: px, high: hi, low: lo, close: px });
  }
  const close = candles.at(-1).close;
  const stop = close * 0.95;
  const target = close * 1.06;
  const L = entryLadder({
    candles, close, stop, target, from: 20,
    candidates: [
      { id: "now", price: close },
      { id: "lower", price: close * 0.97 },
      { id: "near-stop", price: stop * 1.001 },
      { id: "above-target", price: target * 1.02 },
    ],
  });
  const ids = L.rows.map((x) => x.id);
  check("阶梯：现价那一档在表里", ids.includes("now"), ids.join(","));
  check("阶梯：比现价低的候选也在表里", ids.includes("lower"), ids.join(","));
  check("阶梯：贴着止损的价位不算一个可选价位",
    L.rows.find((x) => x.id === "near-stop")?.skipped === "risk-too-close",
    JSON.stringify(L.rows.find((x) => x.id === "near-stop")));
  check("阶梯：高于目标的价位不进表（买了等于立刻达标）", !ids.includes("above-target"), ids.join(","));
  check("阶梯：按价格从高到低排", L.rows.every((x, i) => i === 0 || L.rows[i - 1].price >= x.price), ids.join(","));
  check("阶梯：越低的入场价，上方空间越大、下方空间越小",
    (() => { const a = L.rows.find((x) => x.id === "now"); const b = L.rows.find((x) => x.id === "lower"); return b.upPct > a.upPct && b.downPct < a.downPct; })());
  check("阶梯：「划算」要求区间下沿为正，不只是点估计为正",
    L.best === null || (L.best.evLow > 0 && L.best.ev > 0), JSON.stringify(L.best));
  const line = ladderLine(L, close);
  check("阶梯：给出一句话结论", typeof line === "string" && line.length > 10, String(line));
  check("阶梯：「等」必须落到一个价上，或者明说没有价",
    /跌到 [\d.]+ 附近再买/.test(line) || /没有一个能让期望/.test(line), String(line));
  // 「真有划算的那一档」这一支：用构造好的结果直接验句子，不靠行情凑
  const passing = {
    rows: [{ id: "now", price: 8.04, ev: -0.03, evLow: -0.15, ratio: 0.89, n: 204, enough: true }],
    best: { id: "S.lo20", price: 7.7, ev: 0.22, evLow: 0.05, ratio: 1.5, n: 40 },
    stop: 7.69, target: 8.35, horizon: 10,
  };
  const passLine = ladderLine(passing, 8.04);
  check("阶梯：有划算的价位时，句子落到那个价上", /跌到 7\.7 附近再买/.test(passLine), passLine);
  check("阶梯：句子带上区间下沿，不只给点估计", /区间下沿 0\.05 R/.test(passLine), passLine);
  const nowOk = { rows: [{ id: "now", price: 8.04, ev: 0.12, evLow: 0.03, ratio: 1.4, n: 100, enough: true }], best: null, stop: 7.7, target: 9, horizon: 10 };
  check("阶梯：现价本身划算时，不说「等更低」", /这个价本身是划算的/.test(ladderLine(nowOk, 8.04)), ladderLine(nowOk, 8.04));
  const notEnough = { rows: [{ id: "now", price: 8.04, ev: 0.3, evLow: 0.1, ratio: 2, n: 5, enough: false }], best: null, stop: 7.7, target: 9, horizon: 10 };
  check("阶梯：样本不够的一档不能自称划算", !/这个价本身是划算的/.test(ladderLine(notEnough, 8.04)), ladderLine(notEnough, 8.04));
  const empty = ladderLine({ rows: [] }, close);
  check("阶梯：没有候选价位时不给结论", empty === null, String(empty));
}

// ------------------------------------------------ 换个持有期
//
// 三档在决策层内部一直都有结论，但屏幕上只按一档说。这一块的职责是：主口径不能做时，
// 找出「换一档就能做」的那一档 —— 并且说清这是三档都试过之后挑出来的。
{
  const row = (horizon, side, ev, low, n, isPrimary = false) => ({
    horizon, ok: n >= 12, n, isPrimary, stance: { side, key: side }, ev: { point: ev, low, high: null, beWin: null },
  });
  // 十天不划算、五天区间下沿为正 → 这只票只值得做短的
  const short = horizonView({ byHorizon: [row(5, "build", 0.12, 0.03, 408), row(10, "wait", -0.03, -0.15, 204, true), row(20, "wait", -0.06, -0.24, 102)] });
  check("持有期：主口径是「等」时，去找能做的那一档", short.alt?.horizon === 5, JSON.stringify(short.alt));
  check("持有期：下沿为正的那一档判为「可上标准仓」", short.alt?.grade === "build", String(short.alt?.grade));
  check("持有期：主口径不能做这件事被标出来", short.primaryWait === true, String(short.primaryWait));
  check("持有期：挑出的是更短的一档", short.alt.horizon < 10, String(short.alt.horizon));
  check("持有期：句子说清「只值得做短的」，并带上代价",
    /只值得做短的/.test(horizonLine(short)) && /进出更多次/.test(horizonLine(short)), horizonLine(short));
  check("持有期：句子先交代「三档都算过」", /三档都算过/.test(horizonLine(short)), horizonLine(short));

  // 只有点估计为正、区间下沿为负 → 仍然算「能做」，但只能小仓试（与决策层的 build-trial 同一档）
  const thin = horizonView({ byHorizon: [row(5, "build", 0.19, -0.16, 408), row(10, "wait", -0.03, -0.15, 204, true)] });
  check("持有期：只有点估计为正的一档判为「只能小仓试」", thin.alt?.grade === "trial", String(thin.alt?.grade));
  check("持有期：这一支的句子明说「只配小仓试」", /只配小仓试/.test(horizonLine(thin)), horizonLine(thin));
  check("持有期：句子不会把「小仓试」说成「有优势」", !/有优势/.test(horizonLine(thin)), horizonLine(thin));
  // 三档点估计都为负 → 换档位救不了
  const dead = horizonView({ byHorizon: [row(5, "wait", -0.11, -0.2, 408), row(10, "wait", -0.03, -0.15, 204, true), row(20, "wait", -0.06, -0.24, 102)] });
  check("持有期：三档都为负时没有能做的一档", dead.alt === null, JSON.stringify(dead.alt));
  check("持有期：三档都为负时说「换档位救不了」", /换档位救不了/.test(horizonLine(dead)), horizonLine(dead));

  // 主口径本身就能做 → 不去挑别的档（否则就是在鼓励挑好看的数）
  const ok = horizonView({ byHorizon: [row(5, "build", 0.3, 0.2, 408), row(10, "build", 0.12, 0.04, 204, true)] });
  check("持有期：主口径能做时不去挑别的档", ok.alt === null, JSON.stringify(ok.alt));
  check("持有期：主口径能做时句子明说不需要换档", /不需要靠换档位去找理由/.test(horizonLine(ok)), horizonLine(ok));
  check("持有期：主口径能做时也交代是标准仓还是小仓", /配得上标准仓|只配小仓试/.test(horizonLine(ok)), horizonLine(ok));

  // 反过来：更长的一档能做
  const longer = horizonView({ byHorizon: [row(5, "wait", -0.2, -0.3, 408), row(10, "wait", -0.03, -0.15, 204, true), row(20, "build", 0.25, 0.08, 102)] });
  check("持有期：更长的一档能做时也能指出来", longer.alt?.horizon === 20, String(longer.alt?.horizon));
  check("持有期：这一支的代价写的是资金占用", /占用的资金/.test(horizonLine(longer)), horizonLine(longer));

  // 持有侧：加仓也属于「买方向」
  const held = horizonView({ byHorizon: [row(5, "add", 0.2, 0.05, 408), row(10, "hold", -0.01, -0.1, 204, true)] });
  check("持有期：加仓也算能做的一档", held.alt?.horizon === 5, String(held.alt?.horizon));

  // 样本不足的一档不能自称能做
  const few = horizonView({ byHorizon: [row(5, "build", 0.4, 0.2, 5), row(10, "wait", -0.03, -0.15, 204, true)] });
  check("持有期：样本不足的一档判为「样本不足」", few.rows[0].grade === "thin", String(few.rows[0].grade));
  check("持有期：样本不足的一档不算能做", few.alt === null, JSON.stringify(few.alt));
  check("持有期：空输入返回空", horizonView({}) === null && horizonView(null) === null, "");
}

// ------------------------------------------------ 供应面：解禁／减持／看空评级
//
// 方向明确（筹码要变多）但强度不定，所以只降一档、不否决 —— 与「立案调查」那条门分开。
{
  // 本地夹具：这一块独立于上面那些块的作用域
  const tree0 = { ok: true, downPrice: 9 };
  const base = { held: false, close: 10, tree: tree0 };
  const evOk = { point: 0.3, low: 0.1, beWin: 33 };
  check("空仓 + 有解禁减持 → 只降成试仓",
    stanceOf({ ...base, ev: evOk, supplyHit: true }).key === "build-supply");
  check("解禁减持这一条的动作是「小仓试」，不是「等」",
    stanceOf({ ...base, ev: evOk, supplyHit: true }).side === "build-trial");
  check("理由里要说清「供给要变多」，不是「公司出事」",
    /供给要变多/.test(stanceOf({ ...base, ev: evOk, supplyHit: true }).note));
  check("空仓 + 有看空评级 → 只降成试仓",
    stanceOf({ ...base, ev: evOk, ratingHit: true }).key === "build-rating");
  check("没有供应面压力时不影响结论",
    stanceOf({ ...base, ev: evOk, supplyHit: false, ratingHit: false }).key === "build");
  // 顺序：赔率 → 事件 → 财务 → 供应面 → 情绪
  check("赔率算不过账排在供应面之前",
    stanceOf({ ...base, ev: { point: -0.1, low: -0.3, beWin: 33 }, supplyHit: true }).key === "wait-ev");
  check("事件否决排在供应面之前",
    stanceOf({ ...base, ev: evOk, riskVeto: true, supplyHit: true }).key === "wait-risk-event");
  check("供应面排在情绪之前（这只票自己的事更贴身）",
    stanceOf({ ...base, ev: evOk, supplyHit: true, moodWeak: true }).key === "build-supply");
  check("解禁比看空评级更硬（同时命中时先说解禁）",
    stanceOf({ ...base, ev: evOk, supplyHit: true, ratingHit: true }).key === "build-supply");
  // 持有侧：只压「加」，不压「减」
  const heldBase2 = { held: true, close: 10, exit: { stop: 9 }, hold: { state: "hold" }, plan: { ok: true }, tree: tree0 };
  check("持有 + 有解禁减持 → 不加仓",
    stanceOf({ ...heldBase2, ev: evOk, supplyHit: true }).key === "hold-supply");
  check("持有 + 有看空评级 → 不加仓",
    stanceOf({ ...heldBase2, ev: evOk, ratingHit: true }).key === "hold-rating");
  check("持有 + 有解禁减持 + 已破止损 → 仍然先减仓",
    stanceOf({ ...heldBase2, close: 8, ev: evOk, supplyHit: true }).key === "exit-stop");
}

// 路上最深回撤：这一类数最容易算成「正数看起来更好」，所以逐条钉住符号与口径
{
  // 造一段已知的：起点 10，第 2 天跌到 9（−10%），第 5 天涨到 11.2（+12%）
  const mk = (closes) => closes.map((c, i) => ({ date: `d${i}`, close: c, high: c, low: c }));
  const candles = mk([10, 10, 9, 9.5, 10.5, 11.2, 11.2]);
  const c = firstPassage(candles, { horizon: 5, upPct: 10, downPct: 12, ratio: 1, from: 0 });
  check("回撤：这一窗先到上方（11 在第 5 天被碰到）", c.up === 1 && c.down === 0, `up=${c.up} down=${c.down}`);
  check("回撤：最深那一跌记成负数", c.maeUp[0] === -10, String(c.maeUp[0]));
  check("回撤：三类样本各存各的，不混在一起", c.maeUp.length + c.maeDown.length + c.maeFlat.length === c.n,
    `${c.maeUp.length}+${c.maeDown.length}+${c.maeFlat.length} vs ${c.n}`);
  const t = treeAt({ candles, from: 0, upPct: 10, downPct: 12, ratio: 1, regimeAt: null, rsAt: null, barriers: {} }, 5);
  check("回撤：中位数进了树里", t.maeUpMedian === -10, String(t.maeUpMedian));
  check("回撤：四分之三天数也进了树里", t.upDaysP75 === 5, String(t.upDaysP75));
  // 一路只涨的窗口：最深回撤必须是 0，不能是正数（那是「浮盈」不是「回撤」）
  const rise = firstPassage(mk([10, 10.2, 10.4, 10.6, 10.8, 11, 11.2]), { horizon: 5, upPct: 10, downPct: 12, ratio: 1, from: 0 });
  check("回撤：一路上涨的窗口最深回撤是 0", rise.maeUp[0] === 0, String(rise.maeUp[0]));
}

// 结论站在边缘：三条边缘线各自能触发，且不误判
{
  // 第一版按「期望绝对值 < 0.1」判，结果自选六只里五只都被标红 —— 这个口径没有区分度。
  // 现在看区间是否跨过 0：跨过就是「正负都说得通」，这才是边缘。
  check("边缘：区间跨过 0 算边缘", edgeOf({ ev: { point: 0.05, low: -0.18, high: 0.2 } }).edge === true, "");
  check("边缘：区间不跨 0 不算边缘（哪怕点估计很小）", edgeOf({ ev: { point: 0.02, low: 0.001, high: 0.04 } }).edge === false, "");
  check("边缘：没有区间时才退回绝对值口径", edgeOf({ ev: { point: -0.03 } }).edge === true, "");
  check("边缘：期望够远且区间不跨 0 不算边缘", edgeOf({ ev: { point: 0.6, low: 0.2, high: 1.0 } }).edge === false, "");
  check("边缘：赔率贴着 1 倍算边缘", edgeOf({ ev: { point: 0.8 }, ratio: 0.95 }).edge === true, "");
  check("边缘：样本只比门槛多一点算边缘", edgeOf({ ev: { point: 0.8 }, n: 14 }).edge === true, "");
  check("边缘：三条都不沾就不算", edgeOf({ ev: { point: 0.8 }, ratio: 1.6, n: 60 }).edge === false, "");
  const why = edgeOf({ ev: { point: 0.0, low: -0.1, high: 0.1 }, ratio: 1.0, n: 13 }).why;
  check("边缘：说清是哪几个数贴着改判线", /期望/.test(why) && /赔率/.test(why) && /样本/.test(why), why);
  check("边缘：数据缺失时不误报", edgeOf({}).edge === false, "");
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
process.exitCode = fail === 0 ? 0 : 1;
