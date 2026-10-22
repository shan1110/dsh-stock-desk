/**
 * 事实表自检（lib/facts.js）
 *
 * 为什么单独一套：事实表是**模型唯一能读到的文本**。界面渲染错了用户能看见并抱怨，
 * 事实表错了模型会照着说，用户看到的是「模型在胡说」。而它一直只有
 * tools/probe-analysis-smoke.mjs 那个人眼看的手工脚本，没有机器判定。
 *
 * 两个对象各跑一遍：个股（有决策、有止损、有涨停价）与指数（都不该有）。
 * 指数那几条是实盘抓到的错 —— 旧版给上证指数印出「涨停 4084.33 跌停 3341.73」
 * 和「止损 3598.78」，三句话没有一句成立。
 */
import { renderFacts, decisionLines, watchLines } from '../lib/facts.js';
import { compareOptions } from '../lib/options.js';
import { briefing } from '../lib/briefing.js';
import { bullBear, balanceLine } from '../lib/balance.js';
import { marketMood, moodLine } from '../lib/mood.js';
import { painExperience } from '../lib/pain.js';
import { waitCost } from '../lib/waiting.js';
import { auditAnalysis, auditLine, idsInText } from '../lib/audit.js';
import { allowedIds, idLabels } from '../lib/narrate.js';

let pass = 0;
let fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  PASS ${name}`); } else {
    fail++;
    console.log(`  FAIL ${name}${detail ? `  → ${String(detail).slice(0, 300)}` : ''}`);
  }
}

/** 基准表：一个够用的最小集合（1d / 5d / 10d） */
const BASELINES = [
  { id: 'BASE.1d', n: 700, upPct: 52, phaseRange: [51, 53] },
  { id: 'BASE.5d', n: 140, upPct: 51, phaseRange: [48, 54] },
  { id: 'BASE.10d', n: 70, upPct: 51, phaseRange: [48, 55] },
];

const ROWS = [
  {
    id: 'C2.5d', cond: 'C2', period: 'day', horizon: 5, era: null, n: 40,
    upPct: 63, ci: [48, 76], base: 51, judge: 'pos',
  },
  {
    id: 'C1.5d', cond: 'C1', period: 'day', horizon: 5, era: null, n: 30,
    upPct: 44, ci: [28, 61], base: 51, judge: 'none',
  },
];

const LEVELS = {
  close: 8.05,
  atr: 0.2,
  items: [
    { id: 'S.lo20', price: 7.69, side: 'support', distPct: -4.47, distAtr: -1.8, note: '近二十日最低' },
    { id: 'R.ma20', price: 8.35, side: 'resistance', distPct: 3.73, distAtr: 1.5, note: '二十日均线' },
  ],
  support: [{ id: 'S.lo20', price: 7.69 }],
  resistance: [{ id: 'R.ma20', price: 8.35 }],
};

/** 一份「有决策」的个股分析：字段与 collectAnalysis 的输出同形 */
function stockA() {
  return {
    code: 'sz002739', name: '测试股', bars: 800, from: '2023-06-26', to: '2026-10-22',
    close: 8.05, chgPct: -1.2, prevClose: 8.15, partialDay: false,
    isIndex: false,
    ind: {
      close: 8.05, atr: 0.2, atrPct: 2.48, volRatio5: 1.1,
      align: 'down',
      ma: { ma5: 8.1, ma10: 8.2, ma20: 8.35, ma60: 8.5, ma120: 8.6, ma250: 8.9 },
      distMa: { ma20: -3.6, ma60: -5.3, ma250: -9.6 },
      pos: { d60: 12, d120: 8, d250: 6 },
    },
    limit: { up: 8.97, down: 7.34, pct: 0.1, prevClose: 8.15, closedAtUp: false, closedAtDown: false, hitUp: false, hitDown: false },
    position: { held: false, cost: null, shares: null, todayBuy: null },
    primary: 'C2', primaryPeriod: 'day',
    hits: { day: ['C2'], week: [] },
    hitDetail: [{ cond: 'C2', period: 'day', ma20: 8.35, close: 8.05 }],
    entry: { ma20: 8.35, close: 8.05, distPct: -3.59, volRatio: 1.5 },
    baselines: BASELINES,
    rows: ROWS,
    meta: { tests: 40 },
    pos: { window: 60, edge: 10, rows: [] },
    holding: null,
    quant: null,
    quantError: { code: 'DISABLED' },
    iv: null,
    ivError: null,
    sellGate: null,
    levels: LEVELS,
    plan: {
      ok: false,
      addZone: null, addZoneId: null, stop: null, stopId: null, target: null, targetId: null,
      ratio: 0.83,
      four: { edge: true, pos: false, trigger: false, ratio: false },
      detail: {
        edge: { judge: 'pos', condId: 'C2', note: '五日内涨的比基准多' },
        pos: { id: 'S.lo20', price: 7.69, distAtr: -1.8, distPct: -4.47, note: 'S.lo20 7.69，距现价 -4.47%（-1.8 倍 ATR）' },
        trigger: { ok: false, note: '今天没有触发（只是到了一个价位）' },
        ratio: { value: 0.83, need: 2, targetId: 'R.ma20', stopId: 'S.lo20', note: '没到 2:1' },
      },
      addWhy: ['pos', 'trigger', 'ratio'],
    },
    exit: {
      stop: 7.69, stopId: 'S.lo20', stopNote: '近二十日最低', breached: false,
      target1: 8.35, target1Id: 'R.ma20', target2: 8.9, target2Id: 'S.hi60',
      trail: { ma10: 8.2, ma20: 8.35 },
    },
    keys: [
      { id: 'K.stop', price: 7.69, unit: '元', label: '止损', base: 8.05 },
    ],
    hold: { state: 'hold', close: 8.05, stop: 7.69, stopId: 'S.lo20', ma10: 8.2, ma20: 8.35, cost: null, floatPct: null, inProfit: null },
    mkt: {
      name: '上证指数', code: 'sh000001', close: 3658.03, chgPct: -1.48, date: '2026-10-22',
      pos60: 2.4, pos250: 1.3, alignLabel: '空头排列', ma20: 3813.14, ma60: 3874.67,
      ret20: -6, stockRet20: -3, rs20: 3, volRatio5: 1,
    },
    decision: {
      ok: true, close: 8.05, atr: 0.2, primaryHorizon: 10,
      up: { id: 'R.ma20', price: 8.35, synthetic: false, capped: false, distPct: 3.73, distAtr: 1.5, pct: 3.73, atrMult: 1.5 },
      down: { id: 'K.stop', basis: 'S.lo20', price: 7.69, synthetic: false, capped: false, breached: false, distPct: -4.47, distAtr: -1.8, pct: 4.47, atrMult: 1.8 },
      ratio: 0.83,
      ev: { point: -0.01, low: -0.2, high: 0.19, beWin: 54.5 },
      regime: { usable: true, now: 'weak', label: '大盘弱档', pos: 30, veto: true, n: 16, pUp: 43.8, pDown: 37.5, pFlat: 18.7, ciUp: [20, 68], meanR: -0.44, winShare: 43.8 },
      trees: [
        {
          horizon: 10, ok: true, n: 77, pUp: 46.8, pDown: 37.7, pFlat: 15.6, both: 0,
          ciUp: [36, 58], ciDown: [28, 49], meanR: -0.01, ciR: [-0.2, 0.19], winShare: 46.8,
          upHoldPct: 92, downHoldPct: 86, medianUpDays: 5, medianDownDays: 4, medianFlatRet: 0.3, downWorseMedian: -2.9, downWorseWorst: -9.5,
          byRegime: { weak: { n: 16, pUp: 43.8, pDown: 37.5, pFlat: 18.7, ciUp: [20, 68], meanR: -0.44 }, calm: { n: 61, pUp: 47.5, pDown: 37.7, pFlat: 14.8, ciUp: [35, 60], meanR: 0.09 } },
        },
      ],
      stance: { side: 'wait', key: 'wait-regime', note: '这套赔率在历史上是正的，但当前这个大盘档位下它变成负的' },
      watch: [
        { id: 'K.stop', role: 'stop', price: 7.69, note: '跌破就走，这条是这套结论的失效点' },
        { id: 'R.ma20', role: 'target', price: 8.35, note: '碰到先按止盈处理，不要在这里加' },
      ],
      sizing: { riskBudgetPct: 1, riskPct: 4.47, maxPositionPct: 22 },
    },
    unlock: [],
    floatPct: null,
    session: null,
    settings: { trailMode: 'profit', stopBase: 'cost' },
  };
}

/** 同一份数据换成指数：无决策、无涨跌停、无持仓 */
function indexA() {
  
console.log('\n【四种做法的对比】');
{
  console.log('\n【一句话】总起句');
{
  console.log('\n【一屏自洽】块与块之间不许互相矛盾');
{
  const base = () => stockA();
  const codes = (A) => auditAnalysis(A).map((x) => x.code);

  check("干净的一份分析通过自洽检查", codes(base()).length === 0, auditLine(auditAnalysis(base())));

  // ① 门与动作：本项目的头号回归
  const risk = base();
  risk.decision.stance = { side: "build", key: "build" };
  risk.decision.risk = { veto: true, days: 30, items: [{ date: "2026-08-26", risk: "业绩预告", ageDays: 57 }] };
  check("公告门判了却给建仓 → 报出来", codes(risk).includes("action-vs-risk"), codes(risk).join(","));

  const fin = base();
  fin.decision.stance = { side: "add", key: "add-ok" };
  fin.decision.finance = { verdict: "不行", hard: 2, hits: [{ id: "z" }, { id: "retained" }] };
  check("财务门判了却给加仓 → 报出来", codes(fin).includes("action-vs-finance"), codes(fin).join(","));

  const keyNo = base();
  keyNo.decision.stance = { side: "wait", key: "wait-finance" };
  check("结论说被财务挡着、门却没判 → 报出来", codes(keyNo).includes("finance-key-without-gate"), codes(keyNo).join(","));

  // ② 改口条件：价格必须在现价的正确一侧，否则挂单即刻成交
  const side1 = base();
  side1.invalidation = { kind: "price", price: 9.0, id: null, dir: "下", becomes: "可以建仓", why: "x" };
  check("「跌破」给了高于现价的数 → 报出来", codes(side1).includes("inv-price-side"), codes(side1).join(","));

  const side2 = base();
  side2.invalidation = { kind: "price", price: 7.0, id: null, dir: "上", becomes: "可以买回来", why: "x" };
  check("「站上」给了低于现价的数 → 报出来", codes(side2).includes("inv-price-side"), codes(side2).join(","));

  const inv2 = base();
  inv2.decision.stance = { side: "trim", key: "trim-ev" };
  inv2.invalidation = { kind: "price", price: 8.35, id: null, dir: "上", becomes: "可以建仓", why: "x" };
  check("判减仓、改口却说改成建仓 → 报出来", codes(inv2).includes("inv-vs-action"), codes(inv2).join(","));

  // ③ 十次结果与这一档的频率必须一致
  const oc = base();
  oc.decision.stance = { side: "build", key: "build" };
  oc.outcome = { trials: 10, nWin: 5, nLose: 3, nFlat: 2, winR: 1, loseR: 1, evR: -0.01, totalR: -0.1, riskPct: 1, totalPct: -0.1, maxLoseStreak: 3, streakPct: 6, pWin: 90, pLose: 37.7 };
  check("十次里用的上涨概率与该档不一致 → 报出来", codes(oc).includes("oc-vs-tree"), codes(oc).join(","));

  // ④ 四种做法：判减仓却说「加一半最好」，以及金额算错
  const op = base();
  op.decision.stance = { side: "trim", key: "trim-ev" };
  op.position = { held: true, shares: 1000, cost: 8.5 };
  op.close = 8.05;
  op.options = compareOptions({ close: 8.05, shares: 1000, up: 8.35, down: 7.69, tree: { pUp: 46.8, pDown: 37.7, pFlat: 15.6 } });
  op.options.best = "add";
  check("判减仓、却把「加一半」标成期望最高 → 报出来", codes(op).includes("op-best-vs-action"), codes(op).join(","));

  const math = base();
  math.position = { held: true, shares: 1000, cost: 8.5 };
  math.close = 8.05;
  math.options = compareOptions({ close: 8.05, shares: 1000, up: 8.35, down: 7.69, tree: { pUp: 46.8, pDown: 37.7, pFlat: 15.6 } });
  math.options.rows.find((r) => r.key === "hold").ifUp = 999;
  check("「不动」的上行金额与价位算不回来 → 报出来", codes(math).includes("op-math"), codes(math).join(","));

  // ④b 账本与结论：同一个判断写了两遍时，两处必须一致
  {
    console.log('\n【持有体验】过程，不是预测');
{
  console.log('\n【等的代价】等不是免费的');
{
  console.log('\n【弱档分层】只观察，不参与动作');
{
  console.log('\n【四种做法】第三档不能当 0');
{
  const tree = { pUp: 50.2, pDown: 33.7, pFlat: 16.1, medianFlatRet: -0.38 };
  const t = compareOptions({ close: 8.05, shares: 1000, up: 8.35, down: 7.69, tree });
  const hold = t.rows.find((r) => r.key === "hold");
  // 只算两条路径时是 29.28；把「都没碰」按 −0.38% 计入后是 24.36 —— 差 4.92 元
  check("期望里含「都没碰」那一档", Math.abs(hold.ev - 24.36) < 0.02, String(hold.ev));
  check("第三档金额 = 中位涨跌 × 现价 × 股数", Math.abs(hold.ifFlat - (-30.59)) < 0.02, String(hold.ifFlat));
  check("三条路径的概率挂在行上，界面不用去别处找", hold.pUp === 50.2 && hold.pDown === 33.7 && hold.pFlat === 16.1,
    `${hold.pUp}/${hold.pDown}/${hold.pFlat}`);
  check("期望 = 三条路径加权", Math.abs((0.502 * hold.ifUp + 0.337 * hold.ifDown + 0.161 * hold.ifFlat) - hold.ev) < 0.02);
  const noFlat = compareOptions({ close: 8.05, shares: 1000, up: 8.35, down: 7.69, tree: { pUp: 50.2, pDown: 33.7, pFlat: 16.1 } });
  check("没有中位涨跌时明说第三档按 0 计", noFlat.flatKnown === false && noFlat.rows[0].ifFlat === 0, String(noFlat.flatKnown));
  check("清仓这一行三条路径都是 0", t.rows.find((r) => r.key === "exit").ev === 0);
  check("加一半与不动的期望比 = 风险比（同一组概率）",
    Math.abs((t.rows.find((r) => r.key === "add").ev / hold.ev) - (t.rows.find((r) => r.key === "add").risk / hold.risk)) < 0.01);
}

const A = stockA();
  const tree = A.decision.trees[0];
  const withRs = { ...tree, byWeakRs: {
    strong: { n: 14, pUp: 61.5, pDown: 28.4, meanR: 0.42, ok: true },
    weak: { n: 11, pUp: 33.2, pDown: 41.1, meanR: -0.51, ok: true },
  } };
  const A2 = { ...A, decision: { ...A.decision, trees: [withRs] } };
  const text = renderFacts(A2).join("\n");
  check("两组都印出", /RG\.ws/.test(text) && /RG\.ww/.test(text));
  check("写明只观察不参与动作", /只观察、不参与动作/.test(text));
  check("差的 0.93 R 摆在同一屏上", text.includes("+0.42") && text.includes("-0.51"));
  const thin = { ...tree, byWeakRs: { strong: { n: 5, pUp: 60, pDown: 20, meanR: 0.3, ok: false }, weak: { n: 4, pUp: 30, pDown: 50, meanR: -0.4, ok: false } } };
  const text2 = renderFacts({ ...A, decision: { ...A.decision, trees: [thin] } }).join("\n");
  check("样本不足八次的两组都不印", !/RG\.ws/.test(text2) && !/RG\.ww/.test(text2));
}

const A = stockA();
  const tree = A.decision.trees[0];
  const w = waitCost({ close: 8.05, entry: 8.35, tree, side: "wait" });
  check("三条代价都在（买贵 / 等不到 / 白等）", ["WT.dear", "WT.miss", "WT.flat"].every((id) => w.items.some((x) => x.key === id)),
    w.items.map((x) => x.key).join(","));
  check("「买贵」按触发价与现价算", /3\.73%/.test(w.items[0].text) || /3\.7\d%/.test(w.items[0].text), w.items[0].text.slice(0, 30));
  check("「等不到」用这一档的 pUp", /46\.8%/.test(w.items[1].text), w.items[1].text.slice(0, 26));
  check("已经在动手的没有「等」的成本", waitCost({ close: 8.05, entry: 8.35, tree, side: "build" }) === null);
  check("小仓试也算等（它同样没到位）", waitCost({ close: 8.05, entry: 8.35, tree, side: "build-trial" }) !== null);
  check("没有触发价时不给「买贵」这一条", !waitCost({ close: 8.05, tree, side: "wait" }).items.some((x) => x.key === "WT.dear"));
  const text = renderFacts({ ...A, waiting: w }).join("\n");
  check("事实表印出这一段", /【等的代价】/.test(text) && /WT\.dear/.test(text));
}

const A = stockA();
  const tree = A.decision.trees[0];
  const p = painExperience({ close: 8.05, upPct: 3.73, downPct: 4.47, shares: 1000, tree });
  check("三段都在（止损那天 / 不止损 / 时间）", ["PN.stop", "PN.worse", "PN.time"].every((id) => p.items.some((x) => x.key === id)),
    p.items.map((x) => x.key).join(","));
  check("止损那天的金额 = 现价 × 跌幅 × 股数", Math.abs(p.items[0].money - 359.84) < 0.02, String(p.items[0].money));
  // 两段跌幅是叠乘的：4.47% 与 9.5% 相加是 13.97，叠乘是 13.55 —— 这条守的就是「不许相加」
  check("最深跌幅按叠乘算，不按相加", p.worstPct === 13.55, String(p.worstPct));
  check("最差那一成折成金额且注明从今天算", /从今天算/.test(p.items[1].text) && Math.abs(p.items[1].money - 1090.77) < 0.02, p.items[1].text.slice(0, 40));
  check("时间那句带「先到不等于落袋」", /先到不等于落袋/.test(p.items[2].text));
  const text = renderFacts({ ...A, pain: p }).join("\n");
  check("事实表印出这一段", /【持有体验】/.test(text) && /PN\.worse/.test(text));
  check("没有股数时不给金额（不假装知道本金）", painExperience({ close: 8.05, upPct: 3.73, downPct: 4.47, tree }).items[0].money === null);
  check("没有统计时不硬给", painExperience({ close: 8.05, upPct: 3.73, downPct: 4.47, tree: null }) === null);
}

const A = stockA();
    const plan = A.plan;
    const bb = bullBear({ decision: A.decision, plan, paid: true, hasFinance: true, riskDays: 30 });
    check("账本与结论一致时不报", !auditAnalysis({ ...A, balance: bb }).some((x) => x.code === "bb-vs-decision"),
      auditLine(auditAnalysis({ ...A, balance: bb })));
    const flipped = { ...bb, items: bb.items.map((x) => (x.key === "BB.ev" ? { ...x, side: "bull", state: "ok" } : x)) };
    check("结论说期望不为正、账本却列成支持 → 报出来",
      auditAnalysis({ ...A, balance: flipped }).some((x) => x.code === "bb-vs-decision"),
      auditAnalysis({ ...A, balance: flipped }).map((x) => x.code).join(","));
    const riskUp = { ...bb, items: bb.items.map((x) => (x.key === "BB.fin" ? { ...x, side: "bull", state: "ok", text: "无硬伤" } : x)) };
    check("财务门判了、账本却把它列成支持 → 报出来",
      auditAnalysis({ ...A, decision: { ...A.decision, finance: { verdict: "不行", hard: 2, hits: [] } }, balance: riskUp })
        .some((x) => x.code === "bb-vs-decision"));
  }

  // ④c 编号扫描：三段式与两段式都要完整匹配（假阳性会把这条检查废掉）
  {
    const ids = idsInText("DEC.down 20.57（K.stopCap）、POS.low.1d 55%、POS.high.20d 50%、S.lo20、8.05 元");
    check("三段式编号整段取出", ids.includes("POS.low.1d") && ids.includes("POS.high.20d"), ids.join(","));
    check("两段式编号也取出", ids.includes("K.stopCap") && ids.includes("S.lo20"), ids.join(","));
    check("不会把三段式截成两段", !ids.includes("POS.low") && !ids.includes("POS.high"));
    check("小数与中文不会被当成编号", !ids.some((x) => /^[0-9]/.test(x)), ids.join(","));
  }

  // ⑤ 事实表印了编号、解读层不放行（三次回归里最隐蔽的一次）
  // ⑤ 事实表印了编号、解读层不放行 —— 这条检查现在的负例构造不出来了：
  // 白名单与事实表用的是同一批来源（levels / keys / exit / pos / rows ...），所以只能验「不误报」，
  // 反向的情况由新增条目时的自觉 + idsInText 的单测守着。留这条注释是为了让下一个人知道为什么没有负例。
  const un = base();
  un.levels = { items: [] };
  un.keys = [];
  check("事实表与白名单同源时一条都不报", !codes(un).includes("facts-id-not-allowed"), codes(un).join(",").slice(0, 80));
}

console.log('\n【支持与反对】七条判据并排');
{
  const A = stockA();
  const plan = A.plan;
  const bbFree = bullBear({ decision: A.decision, plan, paid: false, hasFinance: false, riskDays: 30 });
  check("七条判据都在", bbFree.items.length === 7, String(bbFree.items.length));
  check("每条都有固定的编号", ["BB.edge", "BB.pos", "BB.ratio", "BB.ev", "BB.regime", "BB.risk", "BB.fin"]
    .every((id) => bbFree.items.some((x) => x.key === id)), bbFree.items.map((x) => x.key).join(","));
  check("没买付费时不把「没查」写成「没问题」",
    bbFree.items.find((x) => x.key === "BB.risk").state === "unk" && bbFree.items.find((x) => x.key === "BB.fin").state === "unk",
    bbFree.items.filter((x) => x.state === "unk").map((x) => x.key).join(","));
  const bbPaid = bullBear({ decision: A.decision, plan, paid: true, hasFinance: true, riskDays: 30 });
  check("买了付费才敢说「没有硬风险 / 没有硬伤」",
    bbPaid.items.find((x) => x.key === "BB.risk").state === "ok" && bbPaid.items.find((x) => x.key === "BB.fin").state === "ok");
  check("大盘否决落在反对那一栏", bbPaid.items.find((x) => x.key === "BB.regime").side === "bear");
  // 「大盘不否决」不是「支持」：同一行的括号里常常写着负的期望，记成支持就是自相矛盾。
  // 这一条以前记成 bull，屏幕上出现「支持 大盘不否决（同一档下期望 -0.04 R）」。
  const bbCalm = bullBear({
    decision: { ...A.decision, regime: { usable: true, veto: false, label: "大盘弱档", meanR: -0.04, n: 43 } },
    plan, paid: true, hasFinance: true, riskDays: 30,
  });
  check("大盘不否决记成中性而不是支持", bbCalm.items.find((x) => x.key === "BB.regime").side === "flat",
    bbCalm.items.find((x) => x.key === "BB.regime").side);
  check("汇总句里点了中性的条数", /1 条中性/.test(balanceLine(bbCalm)), balanceLine(bbCalm));
  check("判不了的那条不再把「样本不足」说两遍",
    !/判不了.*判不了/.test(renderFacts({ ...A, balance: bbCalm }).join("\n")));
  const text = renderFacts({ ...A, balance: bbPaid }).join("\n");
  check("事实表印出账本与汇总句", /【支持与反对】/.test(text) && /支持 \d+ 条成立/.test(text));
  check("判不了的条目写成「判不了」，不写成「没问题」", /判不了/.test(text) || bbPaid.unknown === 0);
  check("汇总句点破「条数不代表结论」", /条数多少不代表结论|分量不同/.test(text));
  check("指数不给账本", bullBear({ decision: A.decision, plan, isIndex: true }) === null);
}

const A = stockA();
  const base = { code: "sz002739", name: "测试股", position: { held: false }, decision: A.decision, isIndex: false };
  const b1 = briefing({
    ...base,
    invalidation: { kind: "price", price: 7.69, id: "K.stop", dir: "下", becomes: "不建仓", why: "收盘跌破 7.69 元，这套赔率的前提就不成立" },
    outcome: null, options: null,
  });
  const t1 = renderFacts({ ...A, brief: b1 }).join("\n");
  check("总起印在最前面（在今日结论之前）", t1.indexOf("【一句话】") >= 0 && t1.indexOf("【一句话】") < t1.indexOf("【今日结论】"));
  check("第一句说清做什么", /今天：/.test(t1));
  check("第二句给出改口条件（带价）", /BR\.flip/.test(t1) && /7\.69/.test(t1));
  check("空仓不带「做十次」那一句", !/BR\.ten/.test(t1) || !/十次里/.test(t1));
  check("持仓才给四种做法的比较句", !/BR\.opts/.test(t1));
  const b2 = briefing({
    ...base, position: { held: true, shares: 1000 },
    invalidation: { kind: "price", price: 7.69, id: "K.stop", dir: "下", becomes: "离场", why: "收盘跌破就走" },
    outcome: { trials: 10, nWin: 5, nLose: 3, nFlat: 2, winR: 1.2, evR: 0.03, totalR: 0.3, riskPct: 1, totalPct: 0.3, maxLoseStreak: 4, streakPct: 6.4 },
    options: compareOptions({ close: 8.05, shares: 1000, up: 8.35, down: 7.69, tree: { pUp: 50.2, pDown: 33.7, pFlat: 16.1 } }),
  });
  const t2 = renderFacts({ ...A, brief: b2 }).join("\n");
  check("持仓时补上十次与四种做法两句", /BR\.ten/.test(t2) && /BR\.opts/.test(t2));
  // 判据从「期望最高」换成「按赔率选」：期望与股数成正比，比期望等于比谁下注多
  check("总起句按赔率说", /按赔率选的是/.test(t2));
  // 赔率过 1 才推「加」，并且要把下注倍数一起说清
  {
    const optsAdd = compareOptions({ close: 8.05, shares: 1000, up: 9.2, down: 7.69, tree: { pUp: 90, pDown: 5, pFlat: 5 } });
    check("赔率过 1 时推「加」", optsAdd.best === "add", String(optsAdd.best) + " 赔率 " + optsAdd.oddsRatio);
    // 注意：b2 是 briefing 的输出（lines/text），不是输入 —— 拿它当输入再调一次等于什么都没换。
    const bAdd = briefing({
      ...base, position: { held: true, shares: 1000 },
      invalidation: { kind: "price", price: 7.69, id: "K.stop", dir: "下", becomes: "离场", why: "跌破就走" },
      outcome: null, options: optsAdd,
    });
    const tAdd = renderFacts({ ...A, brief: bAdd }).join("\n");
    check("推「加」时说清这是几倍下注", /倍下注/.test(tAdd));
  }
  check("指数不给总起（那一屏没有动作）", briefing({ isIndex: true, decision: A.decision }) === null);
  check("没有结论时不硬编一句", briefing({ code: "x" }) === null);
}

const A = stockA();
  // 持有 1000 股时的并排对比：四行，各有自己的编号
  const table = compareOptions({
    close: 8.05, shares: 1000, up: 8.35, down: 7.69,
    tree: { pUp: 50.2, pDown: 33.7, pFlat: 16.1 },
  });
  const text = renderFacts({ ...A, options: table }).join('\n');
  check('四种做法各一行', ['不动', '加一半', '减一半', '清仓'].every((w) => text.includes(w)));
  check('每行都带编号（OP.hold / OP.add / OP.trim / OP.exit）',
    ['OP.hold', 'OP.add', 'OP.trim', 'OP.exit'].every((id) => text.includes(id)));
  check('写了「先到上方 / 先到下方 / 期望」三个数', /先到上方 \+?\d/.test(text) && /先到下方 [-−]/.test(text) && /期望 /.test(text));
  check('点破「四种做法问的不是同一个问题」', /问的不是同一个问题/.test(text), text.slice(-80));
  check('每行各自的口径说明也进了事实表', /首达|到期浮盈|躲过下跌/.test(text));
  check('没有持仓时这一节整体不出现', !/【四种做法的对比】/.test(renderFacts(A).join('\n')));
  check('边界不合法时不硬算', compareOptions({ close: 8.05, shares: 1000, up: 8.0, down: 7.69, tree: { pUp: 50, pDown: 34 } }) === null);
  check('没有股数时返回 null（那是建仓问题）', compareOptions({ close: 8.05, shares: 0, up: 8.35, down: 7.69, tree: { pUp: 50, pDown: 34 } }) === null);
}

const A = stockA();
  return {
    ...A,
    code: 'sh000001', name: '上证指数', isIndex: true,
    close: 3658.03, chgPct: -1.48, prevClose: 3713.03,
    limit: null,
    decision: null,
    position: null,
    hold: { state: 'hold', close: 3658.03, stop: 3598.78, stopId: 'S.lo20', ma10: 3744.02, ma20: 3813.14, cost: null, floatPct: null, inProfit: null },
    exit: { stop: 3598.78, stopId: 'S.lo20', stopNote: '近二十日最低', breached: false, target1: 3813.14, target1Id: 'R.ma20', target2: null, target2Id: null, trail: null },
    mkt: { ...A.mkt, name: '上证指数', code: 'sh000001', stockRet20: -6, rs20: 0 },
  };
}

console.log('== 个股：有决策时');
{
  const A = stockA();
  const text = renderFacts(A).join('\n');
  check('开头印了涨停 / 跌停价（个股有涨跌停）', /涨停 8\.97（10%）/.test(text) && /跌停 7\.34/.test(text), text.split('\n')[6]);
  check('未持有时说明「下面只回答该不该建仓」', /未持有这只票/.test(text) && /该不该建仓/.test(text));
  check('印出今日结论那一节', /【今日结论】/.test(text));
  check('印出程序给的动作（DEC.action）', /DEC\.action/.test(text) && /暂时不动手/.test(text), text.match(/DEC\.action.*/)?.[0]);
  check('印出三种走法的概率（SC.up / SC.down / SC.flat）',
    /SC\.up/.test(text) && /SC\.down/.test(text) && /SC\.flat/.test(text));
  check('三种走法的样本量与区间都印出来（n 在 DEC.h，区间在每一行）',
    /非重叠取样 77 次/.test(text) && /SC\.up[\s\S]{0,80}36~58%/.test(text)
    && /SC\.down[\s\S]{0,80}28~49%/.test(text), text.match(/DEC\.h.*/)?.[0]);
  check('大盘分档只降不升那句话在', /只用来把结论降一档/.test(text));
  check('盈亏平衡那行说明已经扣掉「两边都没碰」那一档', /已经扣掉「两边都没碰」那一档/.test(text));
  check('赔率与平衡胜率同屏（只给概率读不出好坏）', /DEC\.ratio/.test(text) && /DEC\.beWin/.test(text) && /54\.5%/.test(text));
  check('止损与止盈各给出依据', /止损 7\.69（依据 S\.lo20/.test(text), text.match(/止损 7\.69.*/)?.[0]);
  check('四条门槛逐条给成立 / 不成立', /1\) 形态边缘\s+成立/.test(text) && /2\) 位置\s+不成立/.test(text));
  check('加仓位没凑齐时写清卡在哪几条', /卡在：/.test(text), text.match(/卡在：.*/)?.[0]);
  check('关键价位那行按编号给出', /K\.stop/.test(text));
  // 编号必须能查回同一个价：以前 DEC.down 挂 S.lo20 但价是 7.69（S.lo20 本身 7.95），
  // 用户在位置表看到 7.95、在结论里看到「7.69（S.lo20）」，结论就没法执行
  check('止损的编号与关键价位表里的价对得上',
    /DEC\.down[\s\S]{0,60}K\.stop/.test(text) && /K\.stop\s+7\.69/.test(text),
    text.match(/DEC\.down.*/)?.[0]);
  check('止损写明依据是 S.lo20 再减一个 ATR 缓冲', /由 S\.lo20 再减一个 ATR 缓冲算出/.test(text));
  // 「如果这么操作会有什么情况」：止损这一档要能看见它省下的与它的成本
  check('给出止损之后还会低多少（中位 + 最差一成）', /SC\.downWorse/.test(text)
    && /止损价下方 2\.9%（最差一成还在下方 9\.5%）/.test(text), text.match(/SC\.downWorse.*/)?.[0]);
  check('同时给出「砍在地板上」的比例，与 downHoldPct 互补', /砍掉的那些里有 14%/.test(text));
  check('没有出现 index 专用说法', !/指数不能买卖/.test(text) && !/指数没有涨跌停/.test(text));
}

console.log('\n== 个股：被套回本概率（持仓 + 浮亏才有）');
{
  const A = stockA();
  A.position = { held: true, cost: 8.9, shares: 1000, todayBuy: null, prevClose: 8.15, floatAmt: -860, todayPnl: -110 };
  A.floatPct = -9.66;
  A.hold = { ...A.hold, state: 'hold', cost: 8.9, floatPct: -9.66, inProfit: false };
  A.recovery = {
    dropPct: 9.6629,
    rows: [
      { id: 'REC.5d', horizon: 5, n: 155, rate: 4.5161, ci: [2.2045, 9.0278], medianDays: 3, ddMedian: -11.68, ddWorstDecile: -15.43 },
      { id: 'REC.10d', horizon: 10, n: 77, rate: 11.6883, ci: [6.2725, 20.7453], medianDays: 6, ddMedian: -12.78, ddWorstDecile: -18.38 },
      { id: 'REC.20d', horizon: 20, n: 38, rate: 23.6842, ci: [12.9936, 39.2071], medianDays: 10, ddMedian: -13.84, ddWorstDecile: -22.37 },
      { id: 'REC.60d', horizon: 60, n: 12, rate: 50, ci: [25.3778, 74.6222], medianDays: 29.5, ddMedian: -20.63, ddWorstDecile: -28.06 },
    ],
  };
  const text = renderFacts(A).join('\n');
  check('印出【被套回本概率】那一节', /【被套回本概率】/.test(text));
  check('节头写明现在浮亏多少', /现在浮亏 9\.66%/.test(text));
  check('四个持有期各一行、编号可引', ['REC.5d', 'REC.10d', 'REC.20d', 'REC.60d'].every((k) => text.includes(k)));
  check('每行都给比例 + 区间 + 样本量', /REC\.20d\s+20 个交易日内回到成本之上 23\.7%（区间 13~39%，样本 38 次）/.test(text),
    text.match(/REC\.20d.*/)?.[0]);
  check('样本不足 15 次的那档标注「偏少」', /REC\.60d.*样本 12 次，偏少/.test(text), text.match(/REC\.60d.*/)?.[0]);
  check('给「回本的那些里中位第几天」', /REC\.days\s+回本的那些里，中位第 10 天（按 20 日这一档算）/.test(text),
    text.match(/REC\.days.*/)?.[0]);
  check('给「没回本还要再扛多深」（中位 + 最差一成）', /REC\.dd.*中位再跌 13\.8%.*最差一成再跌 22\.4%/.test(text),
    text.match(/REC\.dd.*/)?.[0]);
  check('口径写清是「历史上每一天都当成同样浮亏」，不是按真实买入日', /把历史上每一天都当成/.test(text) && /不是按你真实的买入日/.test(text));
  check('口径写清各档样本量为何不同', /各档持有期各自做非重叠取样/.test(text));
}

console.log('\n== 个股：浮盈 / 空仓 / 指数都不该有这一节');
{
  const win = stockA();
  win.position = { held: true, cost: 7.0, shares: 1000, todayBuy: null, prevClose: 8.15, floatAmt: 1050, todayPnl: -110 };
  win.floatPct = 15;
  win.hold = { ...win.hold, cost: 7.0, floatPct: 15, inProfit: true };
  win.recovery = null;
  check('浮盈时没有【被套回本概率】', !/【被套回本概率】/.test(renderFacts(win).join('\n')));

  const empty = stockA();
  empty.recovery = null;
  check('空仓时没有【被套回本概率】', !/【被套回本概率】/.test(renderFacts(empty).join('\n')));

  const idx = stockA();
  idx.isIndex = true;
  idx.position = { held: false, cost: null, shares: null, todayBuy: null };
  idx.recovery = {
    dropPct: 9,
    rows: [{ id: 'REC.20d', horizon: 20, n: 38, rate: 23, ci: [13, 39], medianDays: 10, ddMedian: -13.8, ddWorstDecile: -22.4 }],
  };
  check('指数即使带着 recovery 数据也不印（指数没有持仓这回事）', !/【被套回本概率】/.test(renderFacts(idx).join('\n')));
}

console.log('\n== 个股：止损已跌破时，那两个「止损」不许打架');
// 实测踩到的：成本 8.90、stopBase=cost → 止损位 8.46 已被跌破（在现价上方），决策层改用
// 1.5 倍 ATR 兜一个 7.65 当风险单位。旧文案在这一行统一写「按纪律止损 7.65」，
// 与同一屏【我的持仓】的「已跌破止损位（8.46）」直接矛盾。
{
  const A = stockA();
  A.position = { held: true, cost: 8.9, shares: 1000, todayBuy: null, prevClose: 8.32, floatAmt: -860, todayPnl: -280 };
  A.floatPct = -9.66;
  A.hold = { state: 'stop', close: 8.04, stop: 8.46, stopId: 'cost×0.95', cost: 8.9, floatPct: -9.66, inProfit: false };
  A.exit = { ...A.exit, stop: 8.46, stopId: 'cost×0.95', stopNote: '已跌破，现价比它低 4.96%', breached: true };
  A.decision = {
    ...A.decision,
    close: 8.04,
    down: { id: 'D.atr', price: 7.65, synthetic: true, capped: false, breached: true, distPct: -4.85, distAtr: -1.51, pct: 4.85, atrMult: 1.51 },
    up: { ...A.decision.up, price: 8.35, pct: 3.86 },
  };
  const text = renderFacts(A).join('\n');
  const rLine = text.match(/DEC\.r\s+.*/)?.[0] ?? '';
  const downLine = text.match(/DEC\.down\s+.*/)?.[0] ?? '';
  check('DEC.down 写明这是临时尺度，不是他的止损位', /临时尺度/.test(downLine), downLine);
  check('DEC.down 点出原本的止损价与依据（8.46 / cost×0.95）', /8\.46（cost×0\.95）/.test(downLine), downLine);
  check('DEC.down 不再把临时尺度说成「按纪律止损」', !/按纪律止损/.test(downLine), downLine);
  check('DEC.r 也说明这个数是临时尺度', /临时尺度/.test(rLine), rLine);
  check('两个价位在同一屏都出现（8.46 是他真正的止损，7.65 是尺度）', /8\.46/.test(text) && /7\.65/.test(text));
}

console.log('\n== 个股：照结论做，钱会变成什么样');
{
  // 清仓结论：只有「全卖」是照结论做的动作，减半是弱一档的备选，加仓一律不给钱数
  const A = stockA();
  A.position = { held: true, cost: 8.9, shares: 1000, todayBuy: null, prevClose: 8.32, floatAmt: -860, todayPnl: -280 };
  A.floatPct = -9.66;
  A.hold = { state: 'stop', close: 8.04, stop: 8.46, stopId: 'cost×0.95', cost: 8.9, floatPct: -9.66, inProfit: false };
  A.decision = {
    ...A.decision,
    close: 8.04,
    stance: { side: 'exit', key: 'exit-stop', note: '收盘已经跌破止损位' },
    down: { id: 'D.atr', price: 7.65, synthetic: true, capped: false, breached: true, distPct: -4.85, distAtr: -1.51, pct: 4.85, atrMult: 1.51 },
  };
  A.acts = {
    out: { shares: 1000, realized: -860, forgoUp: 310, savedDown: 390, evCost: 0, pUp: 48.1, pDown: 36.4 },
    addBlocked: true,
    add: null,
    trim: { trimShares: 500, left: 500, realized: -430, leftLoss: -625, totalIfStopped: -1055, forgoUp: 155, savedDown: 195, evCost: 0, pUp: 48.1, pDown: 36.4 },
  };
  const text = renderFacts(A).join('\n');
  check('印出【照结论做，钱会变成什么样】', /【照结论做，钱会变成什么样】/.test(text));
  check('节头写明结论与「按你填的多少股」', /结论是「清仓（先离场）」/.test(text) && /按你填的 1000 股、成本 8\.90/.test(text),
    text.match(/【照结论做.*/)?.[0]);
  check('全卖那一条给金额，并把「少亏」与「少赚」都说出来',
    /ACT\.out\s+全卖 1000 股：立刻兑现 -860\.00 元；若之后先到下方 7\.65（36\.4%），这 1000 股少亏 390\.00 元；若先到上方 8\.35（48\.1%），少赚 310\.00 元/.test(text),
    text.match(/ACT\.out.*/)?.[0]);
  check('差额不带正号（「少亏 +390」会被读成收益）', !/少亏 \+/.test(text) && !/少赚 \+/.test(text));
  check('减半那一条标明「比结论弱一档」并给出总账', /只减一半（500 股，比结论弱一档）/.test(text) && /合计 -1055\.00 元/.test(text),
    text.match(/ACT\.trim\s+只减一半.*/)?.[0]);
  check('两条路的差额单独一行', /ACT\.trimCut\s+两条路的差别就在这 195\.00 元/.test(text), text.match(/ACT\.trimCut.*/)?.[0]);
  check('清仓结论下不给加仓金额，并说清原因', /ACT\.addNo\s+现在不给加仓的钱数/.test(text) && !/ACT\.add\s+/.test(text),
    text.match(/ACT\.addNo.*/)?.[0]);
  check('空仓时整节不出现', !/【照结论做，钱会变成什么样】/.test(renderFacts(stockA()).join('\n')));

  // 非清仓结论：减半 + （门槛过了的话）加仓，两条都给钱数
  const B = stockA();
  B.position = A.position;
  B.floatPct = -9.66;
  B.hold = A.hold;
  B.decision = { ...A.decision, stance: { side: 'wait', key: 'wait-pos', note: '位置不够低' } };
  B.acts = { ...A.acts, addBlocked: false, add: { addPx: 8.35, addShares: 500, newShares: 1500, newCost: 8.72, costMove: 0.18, lossBefore: -1250, lossAfter: -1600, extraLoss: -350, pDown: 36.4, pUp: 48.1 } };
  const tb = renderFacts(B).join('\n');
  check('结论不是清仓时不给「全卖」那一条', !/ACT\.out\s/.test(tb));
  check('门槛过了就给加仓的钱数（成本从 8.90 → 8.72）', /ACT\.add\s+在 8\.35 加 500 股：成本 8\.90 → 8\.72/.test(tb),
    tb.match(/ACT\.add\s.*/)?.[0]);
  check('加仓那一条给「总亏损从多少变成多少」', /总亏损从 -1250\.00 元 变成 -1600\.00 元（多亏 350\.00 元）/.test(tb),
    tb.match(/ACT\.add\s.*/)?.[0]);
  check('并明说加仓不改变先到止损的概率', /ACT\.addProb\s+加仓不改变「先到止损」的概率（36\.4%）/.test(tb),
    tb.match(/ACT\.addProb.*/)?.[0]);
}

console.log('\n== 编号闭环：事实表印出来的每一个编号，模型都必须能引用');
// 这是「编号可查回」（§54）的反方向：以前只保证「引到的编号有标签」，
// 没保证「印出来的编号都能引」。漏一个的后果是那一行事实白印 ——
// 模型照规矩只写编号，写不出来就只能绕开，等于这一节不存在。
// 实测靠这条抓到两个：D.atr（止损跌破时的临时尺度）与 ACT.trimCut（两条路的差额）。
{
  const A = stockA();
  A.position = { held: true, cost: 8.9, shares: 1000, todayBuy: null, prevClose: 8.32, floatAmt: -860, todayPnl: -280 };
  A.floatPct = -9.66;
  A.hold = { ...A.hold, state: 'stop', cost: 8.9, floatPct: -9.66, inProfit: false, stop: 8.46, stopId: 'cost×0.95' };
  A.decision = {
    ...A.decision,
    close: 8.04,
    stance: { side: 'wait', key: 'wait-pos', note: '位置不够低' },
    down: { id: 'D.atr', price: 7.65, synthetic: true, capped: false, breached: true, distPct: -4.85, distAtr: -1.51, pct: 4.85, atrMult: 1.51 },
  };
  A.recovery = {
    dropPct: 9.66,
    rows: [{ id: 'REC.20d', horizon: 20, n: 38, rate: 23.68, ci: [13, 39], medianDays: 10, ddMedian: -13.84, ddWorstDecile: -22.37 }],
  };
  A.acts = {
    out: { shares: 1000, realized: -860, forgoUp: 310, savedDown: 390 },
    trim: { trimShares: 500, left: 500, realized: -430, leftLoss: -625, totalIfStopped: -1055, forgoUp: 155, savedDown: 195, evCost: 0 },
    add: { addPx: 8.35, addShares: 500, newShares: 1500, newCost: 8.72, costMove: 0.18, lossBefore: -1250, lossAfter: -1600, extraLoss: -350, pDown: 36.4, pUp: 48.1 },
    addBlocked: false,
  };
  const text = renderFacts(A).join('\n');
  const printed = [...new Set([...text.matchAll(/([A-Z][A-Za-z0-9]{0,9}(?:\.[A-Za-z0-9]{1,12})+)/g)].map((m) => m[1]))];
  const allowed = allowedIds(A);
  const offenders = printed.filter((k) => !allowed.has(k)).sort();
  check('事实表里出现的每个编号都在白名单里', offenders.length === 0, offenders.join(' '));
  check('事实表确实印了不少编号（不是空跑一遍通过）', printed.length >= 25, `printed=${printed.length}`);
  // 反过来：白名单里每个编号都得有标签，否则替换环节会把它原样留在正文里
  const labels = idLabels(A);
  const noLabel = [...allowed].filter((k) => !labels.get(k)).sort();
  check('白名单里每个编号都有标签（没有只剩一个字母的编号）', noLabel.length === 0, noLabel.join(' '));

  // 空仓：position 对象仍在、字段为 null。白名单不能因此多出 6 个没标签的 P.*
  // （实测 600519 就是这么漏的：编号能引、标签是空的，模型一写就原样漏到正文）
  const A2 = { ...A, position: { held: false, cost: null, shares: null }, acts: null, recovery: null };
  const ids2 = allowedIds(A2);
  const lb2 = idLabels(A2);
  const nolab2 = [...ids2].filter((k) => !lb2.get(k));
  check('空仓时白名单里没有无标签的编号', nolab2.length === 0, nolab2.join(' '));
  check('空仓时不放行持仓编号', !ids2.has('P.cost') && !ids2.has('P.shares'), [...ids2].filter((k) => k.startsWith('P.')).join(' '));
}

console.log('\n== 大盘折扣：仓位那一行只说一个数，折扣单独一行解释');
{
  // 两个变体：普通折扣（0.75）与撞下限（实测 0.09、只缩到 0.5）
  const mk = (sz) => {
    const A = stockA();
    A.decision = { ...A.decision, sizing: { riskBudgetPct: 1, riskPct: 4.85, maxPositionPct: sz.max, basePositionPct: sz.base, ...sz } };
    return A;
  };
  const L1 = renderFacts(mk({ base: 20.6, max: 15.5, regimeScale: 0.75, regimeRatio: 0.75, regimeCapped: false, regimeN: 17, regimeLabel: '大盘弱档' }));
  const l1 = L1.find((x) => /DEC\.sizeWhy/.test(x)) ?? '';
  check('有折扣时单独一行解释来源', /大盘弱档/.test(l1) && /0\.75 倍/.test(l1) && /17 次样本/.test(l1), l1.slice(0, 60));
  check('解释里两个数都写清：折后与不折', /按 15\.5% 给/.test(l1) && /不按 20\.6% 给/.test(l1), l1.slice(0, 80));
  check('说清「只缩不放」', /只缩不放/.test(l1), '');
  const sizeLine = L1.find((x) => /^  DEC\.size\s/.test(x)) ?? '';
  check('仓位那行只给折后一个数（不出现折前）', /15\.5%/.test(sizeLine) && !/20\.6%/.test(sizeLine), sizeLine.slice(0, 60));

  const L2 = renderFacts(mk({ base: 16, max: 8, regimeScale: 0.5, regimeRatio: 0.09, regimeCapped: true, regimeN: 17, regimeLabel: '大盘弱档' }));
  const l2 = L2.find((x) => /DEC\.sizeWhy/.test(x)) ?? '';
  check('撞下限时报实测比例（0.09）而不是折扣（0.5）', /0\.09 倍/.test(l2) && /按 0\.5 倍缩/.test(l2), l2.slice(0, 80));
  check('撞下限时说清「最小可执行」而不是「便宜了一半」', /最小可执行/.test(l2), '');

  const L3 = renderFacts(mk({ base: 20.6, max: 20.6, regimeScale: null, regimeRatio: null, regimeCapped: false, regimeN: null, regimeLabel: null }));
  check('没有折扣时不出这一行', !L3.some((x) => /DEC\.sizeWhy/.test(x)), '');
  const L4 = renderFacts(mk({ base: 20.6, max: 20.6, regimeScale: 1, regimeRatio: 1.4, regimeCapped: false, regimeN: 17, regimeLabel: '大盘不弱档' }));
  check('折扣为 1（只缩不放）时也不出这一行', !L4.some((x) => /DEC\.sizeWhy/.test(x)), '');
}

console.log('\n== 事件否决：公告里的硬风险挡住建仓/加仓，理由要落到具体一条');
{
  const mk = (risk) => {
    const A = stockA();
    A.decision = { ...A.decision, risk };
    return A;
  };
  const one = mk({ veto: true, days: 30, items: [{ date: '2026-10-08', risk: '监管处罚-立案调查', title: '关于收到立案告知书的公告', ageDays: 14 }] });
  const l = renderFacts(one).find((x) => /DEC\.riskVeto/.test(x)) ?? '';
  check('写明是哪一条、几天前', /2026-10-08/.test(l) && /立案调查/.test(l) && /14 天前/.test(l), l.slice(0, 70));
  check('写明规则（多少天内、哪几类）', /30 天内/.test(l) && /退市风险/.test(l), '');
  check('说清只压「加」不压「减」', /要不要减，仍由上面的止损与赔率决定/.test(l), '');
  check('不许说成「基本面不好」这类推测', !/基本面/.test(l), '');

  const two = mk({ veto: true, days: 30, items: [
    { date: '2026-10-08', risk: '监管处罚-立案调查', title: 'a', ageDays: 14 },
    { date: '2026-10-15', risk: '平仓风险', title: 'b', ageDays: 7 },
  ] });
  const L2 = renderFacts(two);
  const more = L2.filter((x) => /还有 2026-10-15/.test(x));
  check('有多条时把第二条也列出来', more.length === 1, String(more.length));

  const none = mk(null);
  check('没有事件时不出这一行', !renderFacts(none).some((x) => /DEC\.riskVeto/.test(x)), '');
  // 免费档拿不到公告，risk 是 undefined：这一行同样不该出现
  const A3 = stockA();
  A3.decision = { ...A3.decision };
  delete A3.decision.risk;
  check('decision 上没有 risk 字段时也不出这一行', !renderFacts(A3).some((x) => /DEC\.riskVeto/.test(x)), '');
}

console.log('\n== 三档持有期各自的结论：不一致时必须点出来');
{
  const hz = (side, ev, n, isPrimary, horizon, extra = {}) => ({ horizon, ok: true, n, isPrimary, ev: { point: ev, low: ev, high: ev, beWin: 50 }, stance: { side, key: 'k' }, ...extra });
  const mk = (rows) => {
    const A = stockA();
    A.decision = { ...A.decision, byHorizon: rows };
    return A;
  };
  const diff = renderFacts(mk([hz('wait', -0.06, 155, false, 5), hz('wait', 0.01, 77, true, 10, { regimeVeto: true }), hz('build-trial', 0.04, 38, false, 20)]));
  const l = diff.find((x) => /DEC\.byHz/.test(x)) ?? '';
  check('三档不一致时明说不一致', /三档持有期结论不一致/.test(l), l.slice(0, 40));
  check('三档各给结论词、期望、样本数', /5 日档「等」/.test(l) && /20 日档「小仓试」/.test(l) && /155 次/.test(l) && /-0\.06 R/.test(l), '');
  check('默认那一档标出来', /默认按这一档说/.test(l), '');
  // 默认档被否决时不复读：紧接着的 DEC.veto 已经说了同一件事
  check('默认档被否决时不在这行复读', !/大盘弱档下被否决/.test(l), '');
  const diff2 = renderFacts(mk([hz('wait', -0.06, 155, false, 5, { regimeVeto: true }), hz('wait', 0.01, 77, true, 10), hz('wait', 0.04, 38, false, 20)]));
  const l3 = diff2.find((x) => /DEC\.byHz/.test(x)) ?? '';
  check('非默认档被否决时要说清原因（否则「期望为正却让等」很怪）', /5 日档「等」.*大盘弱档下被否决/.test(l3), l3.slice(0, 60));
  check('说清差别只来自频率、价位是同一组', /价位是同一组/.test(l) && /含金量/.test(l), '');

  const same = renderFacts(mk([hz('wait', -0.06, 155, false, 5), hz('wait', -0.06, 77, true, 10), hz('wait', -0.07, 38, false, 20)]));
  const l2 = same.find((x) => /DEC\.byHz/.test(x)) ?? '';
  check('三档一致时一句话带过', /三档持有期结论一致/.test(l2) && !/价位是同一组/.test(l2), l2.slice(0, 40));

  const one = renderFacts(mk([hz('wait', -0.06, 155, true, 5)]));
  check('只有一档算出来时不画这一行', !one.some((x) => /DEC\.byHz/.test(x)), '');
  const none = renderFacts(mk([]));
  check('老快照没有 byHorizon 时不画（兼容）', !none.some((x) => /DEC\.byHz/.test(x)), '');
}

console.log('\n== 个股：算不出决策时');
{
  const A = stockA();
  A.decision = null;
  const text = renderFacts(A).join('\n');
  check('决策缺失时说明只有事实没有建议', /没有算出结论/.test(text) && /只有事实，没有建议/.test(text));
  check('决策缺失时不再印盯盘价', !/【今天盯这几个价】/.test(text));
  check('决策缺失时不套用指数那套说法', !/指数不做买卖动作/.test(text) && !/指数不能买卖/.test(text));
}

// 个股诊断：付费档里唯一「免费拿不到」的一节 —— 四维得分与参照值的差。
// 它不参与任何判定，但必须能查到编号，且不许把「参照」说成「同行平均」
{
  const A = stockA();
  const DG = {
    total: 61.6703, totalRef: 63.5289,
    items: [
      { key: 'fin', label: '财务面', score: 67.2487, ref: 59.7682, delta: 7.4805 },
      { key: 'tech', label: '技术面', score: 57.0862, ref: 68.6865, delta: -11.6003 },
      { key: 'emotion', label: '情绪面', score: 54.1032, ref: 70.558, delta: -16.4548 },
      { key: 'ind', label: '赛道', score: 37.7902, ref: 53.0644, delta: -15.2742 },
    ],
    best: { label: '财务面', delta: 7.4805 },
    worst: { label: '情绪面', delta: -16.4548 },
    industry: { lv1: '传媒', lv2: '影视院线', lv3: '院线' },
  };
  const text = renderFacts({ ...A, iv: { diagnosis: DG, errors: {} } }).join('\n');
  check('印出四维各自的编号（IV.scoreFin / Tech / Emotion / Ind）',
    ['IV.scoreFin', 'IV.scoreTech', 'IV.scoreEmotion', 'IV.scoreInd'].every((k) => text.includes(k)));
  check('每一条都写出得分与参照，并给出方向', /财务面 67\.2（参照 59\.8，高于参照 7\.5 分）/.test(text),
    text.match(/IV\.scoreFin.*/)?.[0]);
  check('「低于参照」也写得出来', /情绪面 54\.1（参照 70\.6，低于参照 16\.5 分）/.test(text));
  check('最靠上/最靠下由代码给，不留给人猜', /最靠上的是财务面（高于参照 7\.5 分）/.test(text),
    text.match(/IV\.scoreDiag.*/)?.[0]);
  check('块头说明这是外部评分，不是本站判定', /外部评分/.test(text) && /不是本站判定/.test(text));
  check('带出申万三级行业（本站第一次知道它属于哪个行业）', /传媒\/影视院线\/院线/.test(text));
  // 参照值不是同行均值这条实测结论必须写在数据旁边，否则会被读成「强于同行」
  check('写明参照值不是同行平均值，并给出实测依据', /参照值只当刻度用/.test(text) && /四个行业/.test(text));
  check('没有诊断数据时整节不出现', !/【个股诊断】/.test(renderFacts(A).join('\n')));
  check('接口挂了时写清「这一节没拿到」', /这一节没拿到：TIMEOUT/.test(
    renderFacts({ ...A, iv: { errors: { score: 'TIMEOUT：请求超时' } } }).join('\n')));
}

console.log('\n== 指数：不该有任何买卖动作');
{
  const A = indexA();
  const text = renderFacts(A).join('\n');
  check('不印涨停 / 跌停价', !/涨停 4/.test(text) && !/跌停 3/.test(text), text.split('\n')[6]);
  check('明说指数没有涨跌停', /指数没有涨跌停/.test(text));
  check('持仓那节不再说「该不该建仓」', !/该不该建仓/.test(text) && /指数不能买卖/.test(text));
  check('今日结论写成「指数不做买卖动作」', /指数不做买卖动作/.test(text));
  check('不再出现「K 线不够」这种把指数当数据缺失的说法', !/K 线不够/.test(text));
  check('没有加仓位那一节', !/【能不能加仓】四条/.test(text) && !/加仓位 8\./.test(text));
  check('没有止损价（止损与止盈说明不适用）', !/止损 3[0-9]{3}\./.test(text) && /指数不设止损止盈/.test(text));
  check('没有今天盯这几个价', !/【今天盯这几个价】/.test(text) && !/W\.stop/.test(text));
  check('大盘环境那段写明「这一份就是大盘本身」', /这一份就是大盘本身/.test(text));
  check('不印相对强弱（自己跟自己比没有意义）', !/相对强弱/.test(text));
  check('技术面照常给（均线、位置、形态频率）', /MA20/.test(text) && /【历史形态频率】/.test(text) && /【位置表】/.test(text));
}

console.log('\n== 决策行与盯盘行的单元形状');
{
  const A = stockA();
  const dl = decisionLines(A);
  check('decisionLines 首行是【今日结论】', dl[0].startsWith('【今日结论】'), dl[0].slice(0, 40));
  check('decisionLines 末行是空行（段落之间留白）', dl[dl.length - 1] === '');
  check('decisionLines 含三种走法三行', dl.filter((l) => /SC\.(up|down|flat)\b/.test(l)).length >= 3,
    dl.filter((l) => /SC\./.test(l)).length);
  const wl = watchLines(A);
  // 结构：标题 + 每个价一行 + 「别的都不改变结论」一句 + 空行
  check('watchLines 每个价一行，头尾齐全', wl.length === 2 + 1 + 2, wl.length);
  const none = { ...A, decision: null };
  check('没有决策时 watchLines 返回空数组（不画空壳）', watchLines(none).length === 0);
  const idx = { ...A, isIndex: true, decision: null };
  check('指数时 decisionLines 只给一句「不做买卖动作」',
    decisionLines(idx).length === 2 && /指数不做买卖动作/.test(decisionLines(idx)[0]));
  check('指数时 watchLines 返回空数组', watchLines(idx).length === 0);
}

// 同一个距离只能有一个数。位置表、关键价位、结论三处都要说「离现价多少」，
// 分母必须都是现价，而且要用屏幕上印出来的两个数（两位小数）算 ——
// 早先位置表的 +3.89%、关键价位的「现价比它低 3.74%」与结论的 +3.86% 并存，
// 同一段距离一屏三个数，用户只能挑一个信。
function pctConsistency() {
  const base = stockA();
  const close = 8.04;
  const A = {
    ...base,
    decision: {
      ...base.decision,
      close,
      up: { ...base.decision.up, price: 8.3528, pct: 3.86 },
      down: { ...base.decision.down, price: 7.6905, pct: 4.35 },
    },
    hold: { ...base.hold, close },
    ind: { ...base.ind, close },
    levels: { ...base.levels, items: [{ id: "R.ma20", price: 8.35, side: "resistance", distPct: ((8.35 - close) / close) * 100, note: "MA20" }] },
    keys: [{ id: "K.ma20", price: 8.3528, unit: "元", label: "二十日均价（日线）", base: undefined }],
    exit: { ...base.exit, stop: 7.6905 },
  };
  const lines = renderFacts(A);
  const rowOf = (id) => lines.find((l) => l.trim().startsWith(id)) ?? "";
  const rowPct = rowOf("R.ma20");
  const keyPct = rowOf("K.ma20");
  check("位置表与关键价位对同一个价位给出同一个百分比",
    (rowPct.match(/-?\d+\.\d\d%/) ?? [])[0] === (keyPct.match(/\d+\.\d\d%/) ?? [])[0].replace("", ""),
    `${rowPct.trim()} | ${keyPct.trim()}`);
  check("关键价位按印出来的价算（8.35 对 8.04 是 3.86%，不是 3.74%）", /高于现价 3\.86%/.test(keyPct), keyPct.trim());
  check("位置表与结论说同一个上方距离", /\+3\.86%/.test(rowPct) && Math.abs(A.decision.up.pct - 3.86) < 0.01, `${rowPct.trim()} | 结论 ${A.decision.up.pct}%`);
}

pctConsistency();

// 市场情绪：全市场涨跌停家数。指数位置看不出「一刀切的日子」，这一条专门补那个缺口。
{
  const shock = marketMood({ overview: { date: "20261022", limitUp: { today: { num: 33, openNum: 22, rate: 0.6 }, yesterday: { num: 50 } }, limitDown: { today: { num: 49 } } } });
  check("情绪：涨停跌停都读得出来", shock.ok && shock.limitUp === 33 && shock.limitDown === 49, JSON.stringify([shock.limitUp, shock.limitDown]));
  check("情绪：封板率换算成百分数", shock.sealRate === 60, String(shock.sealRate));
  check("情绪：跌停不到涨停两倍时不判极端", shock.weak === false, String(shock.ratio));
  check("情绪：写出「跌停比涨停多几家」", /跌停比涨停多 16 家/.test(shock.items.map((x) => x.text).join(" ")), "");

  const crash = marketMood({ overview: { limitUp: { today: { num: 12 } }, limitDown: { today: { num: 40 } } } });
  check("情绪：跌停达到涨停两倍且过二十家时判极端", crash.weak === true, String(crash.ratio));
  check("情绪：极端时多一条说明，且只用来降档", crash.items.some((x) => x.id === "MK.weak"), crash.items.map((x) => x.id).join(","));

  const edge19 = marketMood({ overview: { limitUp: { today: { num: 9 } }, limitDown: { today: { num: 19 } } } });
  check("情绪：跌停只有十九家时不判极端（绝对下限挡住小样本）", edge19.weak === false, String(edge19.limitDown));
  const edge20 = marketMood({ overview: { limitUp: { today: { num: 10 } }, limitDown: { today: { num: 20 } } } });
  check("情绪：正好二十家、正好两倍时判极端", edge20.weak === true, String(edge20.ratio));

  const calm = marketMood({ overview: { limitUp: { today: { num: 80 } }, limitDown: { today: { num: 5 } } } });
  check("情绪：涨停远多于跌停时说「弱的是指数不是全市场」", /涨停比跌停多/.test(calm.items.map((x) => x.text).join(" ")), "");
  check("情绪：涨停远多于跌停时不判极端", calm.weak === false, "");

  const none = marketMood({ overview: null });
  check("情绪：取不到时明说取不到，不补零", none.ok === false && /不参与/.test(none.items[0].text), none.items[0].text);
  check("情绪：取不到时一句话也说「没取到」", /没取到/.test(moodLine(none)), moodLine(none));

  // 渲染：这一段要出现在【大盘环境】里，且带编号
  const withMood = { ...stockA(), mood: crash };
  const text = renderFacts(withMood).join("\n");
  check("事实表里印出涨跌停家数", text.includes("MK.mood") && text.includes("涨停 12 家"), "");
  check("事实表把极端偏空那一条也印出来", text.includes("MK.weak"), "");
}

// 入场价阶梯：结论说「等」时，这一节负责把它翻译成「等到哪个价」
{
  const A = stockA();
  A.ladder = {
    rows: [
      { id: "now", price: 8.04, upPct: 3.86, downPct: 4.35, ratio: 0.89, n: 204, pUp: 47.1, pDown: 42.6, rawn: 204, enough: true, ev: -0.03, evLow: -0.15, beWin: 48.5 },
      { id: "S.lo20", price: 7.95, upPct: 5.03, downPct: 3.27, ratio: 1.54, n: 204, pUp: 47.1, pDown: 42.6, rawn: 204, enough: true, ev: -0.02, evLow: -0.19, beWin: 40 },
      { id: "S.atr1", price: 7.78, upPct: 7.33, downPct: 1.16, ratio: 6.33, n: 0, pUp: null, pDown: null, rawn: 0, enough: false, ev: null, evLow: null, beWin: null, skipped: "risk-too-close" },
    ],
    best: null, horizon: 10, stop: 7.69, target: 8.35,
  };
  A.ladderText = "试过的 2 个价位里没有一个能让期望的区间下沿转正";
  const text = renderFacts(A).join("\n");
  check("阶梯：事实表里有这一节", text.includes("【在什么价位买才划算】"), "");
  check("阶梯：每一档都印出入场价、赔率、期望", text.includes("S.lo20") && text.includes("1.54:1") && text.includes("-0.02 R"), "");
  check("阶梯：贴着止损的那一档写明「不算价位」", /止损太近，不算价位/.test(text), "");
  check("阶梯：一句话结论在场", text.includes("LD.line"), "");
  check("阶梯：止损与目标写明固定不动", /止损与目标固定不动/.test(text), "");
}

// 换个持有期：三档都印出来，且结论那一列是人话
{
  const A = stockA();
  A.hz = {
    rows: [
      { horizon: 5, label: "五天", isPrimary: false, side: "build", key: "build", ev: 0.12, low: 0.03, n: 408, enough: true, grade: "build", actionable: true },
      { horizon: 10, label: "十天", isPrimary: true, side: "wait", key: "wait-ev", ev: -0.03, low: -0.15, n: 204, enough: true, grade: "none", actionable: false },
      { horizon: 20, label: "二十天", isPrimary: false, side: "wait", key: "wait-ev", ev: null, low: null, n: 4, enough: false, grade: "thin", actionable: false },
    ],
    alt: { horizon: 5 }, primaryWait: true, tried: 3, primary: { horizon: 10, label: "十天" },
  };
  A.hzText = "三档都算过：十天这一档不划算，五天这一档区间下沿是正的 —— 也就是说这只票只值得做短的";
  const text = renderFacts(A).join("\n");
  check("持有期：事实表里有这一节", text.includes("【换个持有期】"), "");
  check("持有期：三档各印一行", text.includes("HZ.5") && text.includes("HZ.10") && text.includes("HZ.20"), "");
  check("持有期：结论那一列写人话，不写 wait", !/HZ\.10\s+十天\s+wait/.test(text) && /HZ\.10\s+十天\s+等/.test(text), "");
  check("持有期：标出当前这一档", /当前这一档/.test(text), "");
  check("持有期：区间下沿为正的那一档被标成「可上标准仓」", /区间下沿为正（可上标准仓）/.test(text), "");
  check("持有期：样本不足的一档写明样本不足", /HZ\.20[^\n]*样本不足/.test(text), "");
  check("持有期：算不出来的数印「—」，不印 0", /HZ\.20\s+二十天\s+等\s+—/.test(text), "");
  check("持有期：一句话结论在场", text.includes("HZ.line"), "");
  check("持有期：写明三档都试过、挑档本身是一次选择", /三档都算过，挑哪一档本身就是一次选择/.test(text), "");
}

// 供应面与卖方：没有事件时也要说「查过了，没有」
{
  const A = stockA();
  A.decision = { ...(A.decision ?? {}), pressure: { supply: null, rating: null, support: null } };
  const text = renderFacts(A).join("\n");
  check("供应面：事实表里有这一节", text.includes("【供应面与卖方】"), "");
  check("供应面：没有解禁减持时说「没有」，而不是沉默", /SD\.supply\s+最近 90 天内的公告里没有解禁或减持/.test(text), "");
  check("供应面：没有看空评级时也说「没有」", /SD\.rating\s+最近 120 天内的研报里没有减持或卖出评级/.test(text), "");
  check("供应面：没有回购增持时不画那一行", !text.includes("SD.support"), "");
}
{
  const A = stockA();
  A.decision = {
    ...(A.decision ?? {}),
    pressure: {
      supply: { hit: true, days: 90, items: [{ date: "2026-09-30", risk: "解禁/减持", title: "关于限售股上市流通的公告", ageDays: 22 }], rule: "供给要变多" },
      rating: { hit: true, days: 120, items: [{ date: "2026-09-01", institution: "某券商", rating: "减持", ageDays: 51 }], rule: "卖方看空" },
      support: { hit: true, items: [{ date: "2026-10-10", title: "关于回购公司股份的进展公告", ageDays: 12 }], latest: { date: "2026-10-10", title: "关于回购公司股份的进展公告", ageDays: 12 } },
    },
  };
  const text = renderFacts(A).join("\n");
  check("供应面：解禁那一行带上日期与几天前", /SD\.supply\s+2026-09-30[^\n]*22 天前/.test(text), "");
  check("供应面：看空评级那一行带上机构与评级", /SD\.rating[^\n]*某券商[^\n]*51 天前/.test(text), "");
  check("供应面：回购那一行明说只做参照", /SD\.support[^\n]*只做参照/.test(text), "");
}

// 付费数据值不值：这张表的意义就是「把没测过写出来」，所以要测「写出来了」
{
  const A = stockA();
  A.paidValue = {
    rows: [
      { key: "announcements", label: "公告风险", role: "gate", enters: ["wait-risk-event"], status: "logic", note: "立案调查期间不建仓", today: "changed" },
      { key: "flow", label: "资金流", role: "observe", enters: [], status: "null", note: "225 次事件，t = −0.51", today: "observe" },
      { key: "holders", label: "股东户数", role: "observe", enters: [], status: "unmeasured", note: "季度数据，样本不够", today: "observe" },
    ],
    counts: { total: 3, gate: 1, downgrade: 0, observe: 2, measuredNull: 1, logic: 1, unmeasured: 1, changedToday: 1 },
  };
  const text = renderFacts(A).join("\n");
  check("付费值不值：事实表里有这一节", text.includes("【付费数据值不值】"), "");
  check("付费值不值：每项都印出编号", text.includes("PV.announcements") && text.includes("PV.flow") && text.includes("PV.holders"), "");
  check("付费值不值：角色写人话（否决／降档／只展示）", /PV\.announcements\s+否决/.test(text) && /PV\.flow\s+只展示/.test(text), "");
  check("付费值不值：测过无优势那一项写明「无优势」", /PV\.flow[^\n]*测过：无优势/.test(text), "");
  check("付费值不值：没测过的项写明「只做展示」", /PV\.holders[^\n]*未测：只做展示/.test(text), "");
  check("付费值不值：今天改了动作的项被标出来", /PV\.announcements[^\n]*改了动作/.test(text), "");
  check("付费值不值：一句话结论在场", text.includes("PV.line"), "");
  check("付费值不值：标题里就写明「未测就是未测」", /未测就是未测，不留白/.test(text), "");
}

// 路上最深回撤：三条走法各一句，缺一条就等于把某条路上的难受藏起来
{
  const A = { ...stockA(), decision: { ...stockA().decision } };
  const t = {
    horizon: 10, n: 100, pUp: 40, pDown: 45, pFlat: 15, both: 0, ciUp: [30, 50], ciDown: [35, 55],
    medianUpDays: 3, medianDownDays: 4, upDaysP75: 5, downDaysP75: 6,
    upHoldPct: 70, downHoldPct: 80, medianFlatRet: -0.4,
    maeUpMedian: -1.2, maeUpWorst: -6.5, maeDownMedian: -5.1, maeDownWorst: -9.9,
    maeFlatMedian: -1.8, maeFlatWorst: -3.4,
    byRegime: { weak: {}, calm: {} }, byWeakRs: {},
  };
  A.decision = { ...A.decision, primaryHorizon: 10, trees: [t], down: { price: 7.72, id: "K.stop", pct: 4 }, up: { price: 8.35, id: "R.ma20", pct: 3.9 } };
  const text = renderFacts(A).join("\n");
  check("回撤：先到上方那一行写着路上最深回撤", /路上最深回撤中位 -1.20%/.test(text), "");
  check("回撤：两边都没碰那一行也有", /路上最深回撤中位 -1.80%/.test(text), "");
  check("回撤：四分之三天数写出来", /四分之三在 5 天内/.test(text), "");
  check("回撤：没有回撤数时写「—」而不是 undefined", !/undefined/.test(text), "");
}

// 什么情况做什么：三行、句句可执行、不许编价
{
  const A = stockA();
  A.playbook = {
    held: true, stanceSide: "hold", word: "持有",
    rows: [
      { id: "PB.up", when: "先到 8.35（R.ma20）", act: "先减 1000 股，剩下的继续拿", price: 8.35, shares: 1000, money: 300, odds: { p: 49.4, n: 77 }, then: "剩下的用同一个止损" },
      { id: "PB.down", when: "先到 7.72（K.stop）", act: "按纪律走：2000 股全出", price: 7.72, shares: 2000, money: -660, odds: { p: 36.4, n: 77 }, then: "重新满足条件才算新的一笔" },
      { id: "PB.flat", when: "两边都没碰", act: "拿着不动", price: null, shares: 0, money: -120, then: "钱照样在变" },
    ],
  };
  A.playbookText = "持有这一天，三条情况分别怎么办：…";
  const text = renderFacts(A).join("\n");
  check("情况表：事实表里有这一节", /【什么情况做什么】/.test(text), "");
  check("情况表：三条各一行", ["PB.up", "PB.down", "PB.flat"].every((id) => text.includes(id)), "");
  check("情况表：带股数与金额", /1000 股/.test(text) && /约 \+300 元/.test(text), "");
  check("情况表：每行带概率与样本数", /历史上 49\.4%（77 次样本）/.test(text) && /历史上 36\.4%/.test(text), "");
  check("情况表：标题写明概率口径", /先碰到哪一边/.test(text), "");
  check("情况表：没有股数的那行不印金额（否则读成「这么做要亏 120 元」）",
    !/拿着不动、约 -120 元/.test(text), "");
  check("情况表：汇总句也印了", /PB\.line/.test(text), "");
  const noPb = renderFacts(stockA()).join("\n");
  check("情况表：没有这张表时整节不出现", !/【什么情况做什么】/.test(noPb), "");
}

// 相似的过去：案例、不许当成概率
{
  const A = stockA();
  A.analog = {
    n: 2, horizon: 10, medianRet: -2.9, upShare: 50,
    cases: [
      { id: "AN.d0", date: "2024-01-18", close: 12.23, gap: 0.1, ret: -11.6, up: 0.7, down: -11.6 },
      { id: "AN.d1", date: "2023-03-10", close: 13.09, gap: 0.2, ret: 8.5, up: 8.5, down: -2.2 },
    ],
  };
  A.analogText = "最像的一天是 2024-01-18（12.23 元）：之后 10 个交易日收在 -11.6%。这是案例，不是概率。";
  const text = renderFacts(A).join("\n");
  check("相似：事实表里有这一节", /【类似的过去】/.test(text), "");
  check("相似：两个案例各一行", text.includes("AN.d0") && text.includes("AN.d1"), "");
  check("相似：写明之后几日的收盘与最深", /收 -11.6%、盘中最多 \+0.7%、最深 -11.6%/.test(text), "");
  check("相似：明确写「案例，不是概率」", /案例，不是概率/.test(text), "");
  check("相似：没有案例时整节不出现", !/【类似的过去】/.test(renderFacts(stockA()).join("\n")), "");
}

// 结论站在边缘：这句话要比结论本身更容易被看到，且带得出是哪个数贴着改判线
{
  const A = stockA();
  A.decision = { ...(A.decision ?? {}), edge: { edge: true, why: "期望只有 -0.03 R，离改判线不到 0.1 R" } };
  const text = renderFacts(A).join("\n");
  check("边缘：事实表里有一行", /DEC\.edge/.test(text), "");
  check("边缘：写明是哪个数贴着改判线", /离改判线不到 0\.1 R/.test(text), "");
  check("边缘：写明会改口、别当成已决定", /可能改口/.test(text) && /别把它当成「已经决定」/.test(text), "");
  const noEdge = stockA();
  noEdge.decision = { ...(noEdge.decision ?? {}), edge: { edge: false, why: null } };
  check("边缘：不在边缘时这一行不出现", !/DEC\.edge/.test(renderFacts(noEdge).join("\n")), "");
}

// 止损对照：四档并列，且写明「换的是胜率与赔率」
{
  const A = stockA();
  A.stopSens = { upPct: 6.0, best: { id: "SS.07" }, rows: [
    { id: "SS.07", mult: 0.7, stop: 7.86, downPct: 2.25, pUp: 34.8, pDown: 44.1, pFlat: 21.1, ratio: 1.71, ev: -0.04, n: 204 },
    { id: "SS.1", mult: 1, stop: 7.78, downPct: 3.21, pUp: 41.2, pDown: 37.3, pFlat: 21.5, ratio: 1.2, ev: -0.06, n: 204 },
  ] };
  A.stopSensText = "目标不动、只挪止损：…四档之间期望最大只差 0.02 R —— 挪止损主要是把胜率与赔率互相换，不是在提高期望。";
  const text = renderFacts(A).join("\n");
  check("止损对照：有这一节", /【止损放多远更划算】/.test(text), "");
  check("止损对照：两档各一行，带止损价与倍数", /SS\.07/.test(text) && /0\.7 倍 ATR/.test(text) && /SS\.1\s/.test(text), "");
  check("止损对照：每行给出胜率、赔率、期望、样本", /胜率 34\.8%/.test(text) && /赔率 1\.71 倍/.test(text) && /期望 -0\.04 R/.test(text) && /样本 204 次/.test(text), "");
  check("止损对照：标出期望最高的那一档", /期望最高/.test(text), "");
  check("止损对照：读法写明「不是在提高期望」", /不是在提高期望/.test(text), "");
  check("止损对照：没有数据时整节不出现", !/【止损放多远更划算】/.test(renderFacts(stockA()).join("\n")), "");
}

// 大盘分档：三档并列、今天那档标出来、样本不够不给概率
{
  const A = stockA();
  A.decision = { ...(A.decision ?? {}), ratio: 0.9 };
  A.mstate = { now: "weak", nowPos: 2.4, rows: [
    { id: "MS.weak", state: "weak", n: 43, pUp: 44.2, pDown: 40.1, pFlat: 15.7, ev: -0.04, ok: true },
    { id: "MS.mid", state: "mid", n: 94, pUp: 46.8, pDown: 38.9, pFlat: 14.3, ev: -0.06, ok: true },
    { id: "MS.strong", state: "strong", n: 3, pUp: 66.7, pDown: 33.3, pFlat: 0, ev: 0.5, ok: false },
  ] };
  A.mstateText = "今天大盘弱（指数在近六十日区间 2.4%）；这一档历史上先碰上沿 44.2%（43 个样本），对照：大盘中性 46.8%";
  const text = renderFacts(A).join("\n");
  check("大盘分档：有这一节", /【大盘这样时，这只票怎么样】/.test(text), "");
  check("大盘分档：三档各一行", /MS\.weak/.test(text) && /MS\.mid/.test(text) && /MS\.strong/.test(text), "");
  check("大盘分档：今天那档标出来", /今天在这档/.test(text), "");
  check("大盘分档：样本够的给胜率与样本量", /胜率 44\.2%/.test(text) && /样本 43 个/.test(text), "");
  check("大盘分档：样本不够的不给概率", /不给概率/.test(text) && !/胜率 66\.7%/.test(text), "");
  check("大盘分档：读法说明这不是因果", /不是因果/.test(text), "");
  check("大盘分档：没有数据时整节不出现", !/【大盘这样时/.test(renderFacts(stockA()).join("\n")), "");
}

// 持有期曲线：只印五个点、标出期望最高那档、带读法
{
  const A = stockA();
  const mk = (h, pUp, pFlat, ev, n) => ({ id: `HC.h${h}`, h, n, pUp, pDown: 100 - pUp - pFlat, pFlat, ev });
  A.hcurve = { best: { id: "HC.h13", h: 13, ev: 0.09 }, rows: [
    mk(1, 11.4, 88.6, -0.02, 2040), mk(3, 29.7, 60, 0.0, 680), mk(5, 38, 45, -0.01, 408),
    mk(10, 47.1, 10.3, -0.03, 204), mk(13, 52.2, 8, 0.09, 157), mk(20, 50, 0, -0.06, 102),
  ] };
  A.hcurveText = "拿 1 天 11.4%、拿 3 天 29.7%、拿 5 天 38%、拿 10 天 47.1%、拿 20 天 50%；时间多给的是「碰到」的机会";
  A.hcurveCaveat = "每一档各自一套非重叠取样，曲线会抖";
  const text = renderFacts(A).join("\n");
  check("持有期曲线：有这一节", /【拿几天更好】/.test(text), "");
  check("持有期曲线：只印 1/3/5/10/20 五个点", /HC\.h1\s/.test(text) && /HC\.h20/.test(text) && !/HC\.h13/.test(text), "");
  check("持有期曲线：每行给胜率、不动的比例、期望、样本", /胜率 47\.1%/.test(text) && /不动的比例 10\.3%/.test(text) && /期望 -0\.03 R/.test(text) && /样本 204 个/.test(text), "");
  check("持有期曲线：说明期望最高是哪一档（即便那一档没印出来）", /期望最高的是第 13 天/.test(text), "");
  check("持有期曲线：带读法说明曲线会抖", /曲线会抖/.test(text), "");
  check("持有期曲线：没有数据时整节不出现", !/【拿几天更好】/.test(renderFacts(stockA()).join("\n")), "");
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);






