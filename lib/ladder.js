/**
 * 入场价阶梯：同一个止损、同一个目标，换个价格买，赔率与期望各是多少。
 *
 * 为什么要有这一块。用户的第一个抱怨是「分析内容片面，无法形成指导意见」，而实测八只票里
 * 有六只的结论是「等」。问题不在于「等」这个结论错了 —— 它常常是对的 ——
 * 而在于它只说「现在别买」，没说「那什么价才值得买」。
 *
 * 这一块回答的就是后半句：把止损（纪律，不动）与上方目标（最近的压力位）固定，
 * 只改入场价，重算一遍「先碰哪一边」的历史频率与期望，看哪一档开始变成正期望。
 *
 * 三条规矩：
 * ① **止损不跟着入场价走**。改止损去凑一个好看的赔率，就是自欺；纪律位的定义是结构，
 *    不是为了让算式的正负号变过来。
 * ② 步长与样本口径与决策层完全一致（`firstPassage`，非重叠取样，步长 = 持有期），
 *    不另算一套，否则同一屏上会出现两个「期望」。
 * ③ 样本不足的档位直接标出来，不给数 —— 一个用八次样本算出来的 +0.4 R 比没有更糟。
 */

import { firstPassage, rates, expectedValue, PRIMARY_HORIZON, MIN_TREE_N, MIN_RISK_PCT } from './decision.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);

/** 只有在「入场价高于止损、低于目标」时，这个价位才有意义 */
const usable = (entry, stop, target) => isNum(entry) && isNum(stop) && isNum(target)
  && entry > stop && entry < target;

/**
 * @param {object} input
 * @param {Array<object>} input.candles 日线
 * @param {number} input.close 现价
 * @param {number} input.stop 止损位（纪律位，固定不动）
 * @param {number} input.target 上方目标（先到就算赢）
 * @param {Array<{id:string, price:number, note?:string}>} input.candidates 候选入场价（含现价）
 * @param {number} [input.horizon] 持有期，默认与决策层同档
 * @param {number} [input.from] 从第几根开始扫
 * @param {number} [input.minN] 样本下限，低于这个数不给判定
 * @returns {{rows: Array<object>, best: object|null, horizon: number}}
 */
export function entryLadder(input = {}) {
  const { candles = [], close, stop, target, candidates = [], horizon = PRIMARY_HORIZON, from = 0, minN = MIN_TREE_N } = input;
  const rows = [];
  const seen = new Set();
  for (const c of candidates) {
    const entry = Number(c?.price);
    if (!usable(entry, stop, target)) continue;
    const key = entry.toFixed(2);
    if (seen.has(key)) continue;
    seen.add(key);
    const upPct = ((target - entry) / entry) * 100;
    const downPct = ((entry - stop) / entry) * 100;
    const ratio = upPct / downPct;
    /**
     * 止损离入场价太近的档位必须剔除。
     *
     * 实测：把入场价压到 7.70、止损 7.69 时，下方距离只有 0.13%，赔率算出 65:1、
     * 期望 +1.05 R —— 看上去「太划算了」。那是口径的产物：R 是相对止损距离定义的，
     * 止损贴到脚底时，R 本身缩成一个点，同样的波动就变成几十个 R，期望自然漂亮。
     * 而这样的止损在真实盘口里根本放不下（一跳就打到），所以它不算一个可选价位。
     * 用与决策层同一条线（MIN_RISK_PCT）：离现价不到这个百分比就不值得动手。
     */
    if (!(downPct >= MIN_RISK_PCT)) {
      rows.push({ id: c.id, note: c.note ?? null, price: r2(entry), upPct: r2(upPct), downPct: r2(downPct), ratio: r2(ratio),
        n: 0, pUp: null, pDown: null, rawn: 0, enough: false, ev: null, evLow: null, beWin: null, skipped: 'risk-too-close' });
      continue;
    }
    // 与决策层同一口径：先算「先碰哪一边」的频率，再把赢的样本折成 R
    const raw = firstPassage(candles, { horizon, upPct, downPct, ratio, from });
    const r = rates(raw, { downPct });
    const ev = expectedValue(r, ratio);
    rows.push({
      id: c.id,
      note: c.note ?? null,
      price: r2(entry),
      upPct: r2(upPct),
      downPct: r2(downPct),
      ratio: r2(ratio),
      n: r.n,
      pUp: isNum(r.pUp) ? Math.round(r.pUp * 10) / 10 : null,
      pDown: isNum(r.pDown) ? Math.round(r.pDown * 10) / 10 : null,
      rawn: r.n,
      enough: r.n >= minN && Boolean(raw?.ok !== false && raw?.n >= minN),
      ev: isNum(ev.point) ? Math.round(ev.point * 100) / 100 : null,
      evLow: isNum(ev.low) ? Math.round(ev.low * 100) / 100 : null,
      beWin: isNum(ev.beWin) ? Math.round(ev.beWin * 10) / 10 : null,
    });
  }
  rows.sort((a, b) => b.price - a.price);
  // 「划算的那一档」= 点估计为正、且 95% 区间下沿也为正（与决策层判 build 的条件同一条），
  // 价格最高的那一档优先 —— 越接近现价，越容易真的等到
  const pass = rows.filter((x) => x.enough && isNum(x.ev) && x.ev > 0 && isNum(x.evLow) && x.evLow > 0);
  const best = pass.length ? pass[0] : null;
  return { rows, best, horizon, stop: r2(stop), target: r2(target) };
}

/**
 * 一句话结论：现在这个价能买吗；不能的话，等到哪个价才值得。
 *
 * @param {object} L entryLadder 的返回
 * @param {number} close 现价
 * @returns {string|null}
 */
export function ladderLine(L, close) {
  if (!L?.rows?.length) return null;
  const cur = L.rows.find((x) => isNum(x.price) && isNum(close) && Math.abs(x.price - close) < 0.01) ?? null;
  const nowOk = cur?.enough && isNum(cur.ev) && cur.ev > 0 && isNum(cur.evLow) && cur.evLow > 0;
  if (nowOk) return `按现价 ${cur.price} 买，赔率 ${cur.ratio}:1、期望 ${cur.ev > 0 ? '+' : ''}${cur.ev} R —— 这个价本身是划算的`;
  if (!L.best) {
    const tried = L.rows.filter((x) => x.enough).length;
    const seen = L.rows.filter((x) => x.skipped !== 'risk-too-close').length;
    if (!seen) return '没有可用的候选价位（都贴在止损上或已经在目标上方），这一块给不出结论';
    if (!tried) return `试过的 ${seen} 个价位样本都不够，这一块给不出结论 —— 不给数比给一个假数好`;
    return `试过的 ${tried} 个价位里没有一个能让期望的区间下沿转正：问题不在「等一个更低的价」，在这套「上方空间 ÷ 下方空间」本身——要等它重新选方向`;
  }
  const cheap = L.best.price;
  return `现价这个价不划算；跌到 ${cheap} 附近再买，同样的止损、同样的目标，期望的区间下沿才转正（${L.best.ev > 0 ? '+' : ''}${L.best.ev} R，区间下沿 ${L.best.evLow} R，赔率 ${L.best.ratio}:1，样本 ${L.best.n} 次）`;
}
