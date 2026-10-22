/**
 * 拿几天更好：把持有期从 1 天拉到 20 天，先碰上沿的机会怎么变。
 *
 * 为什么另起一层。现在只算三档（5 / 10 / 20 日），用户看到的是一句
 * 「短做与长拿是两笔不同的交易」。但那句话没有刻度：3 天是多少？8 天是多少？
 * 时间本身是这笔交易里唯一由自己决定、又确实会改变结果的变量 ——
 * 它的作用是「多给几天」，而多给几天同时增加两边碰到的机会，净效果必须算出来。
 *
 * 三条规矩：
 *
 * ① 目标与止损**都不动**。只拉长观察窗口，否则等于换了一笔交易。
 * ② 相邻两档必须用同一个非重叠取样口径；档与档之间比的是「同一段历史、不同窗口」。
 * ③ 1 天那一档的样本最多、20 天最少，样本量要一起印出来 —— 20 天那档的样本只有
 *    1 天那档的二十分之一，不给样本量的曲线会让人以为两边一样可靠。
 */

import { firstPassage, rates, expectedValue } from './decision.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** 默认看 1 到 20 天 */
export const HC_MAX = 20;
/** 一档至少几个样本才算数 */
export const HC_MIN_N = 8;

/**
 * 各持有期下「先碰上沿」的概率。
 *
 * @param {object} input
 * @param {Array<object>} input.candles 日线
 * @param {number} input.upPct 上方幅度（%）
 * @param {number} input.downPct 下方幅度（%）
 * @param {number} [input.from] 采样起点
 * @param {number} [input.max] 最多看到第几天
 * @returns {{rows:object[], line:string, best:object|null}|null}
 */
export function horizonCurve({ candles, upPct, downPct, from = 0, max = HC_MAX } = {}) {
  if (!Array.isArray(candles) || !(upPct > 0) || !(downPct > 0)) return null;
  // 连一档的样本都凑不出来时不画曲线：20 行 0% 比空白更容易被当成「这只票不会涨」
  if (candles.length < HC_MIN_N + 2) return null;
  const ratio = upPct / downPct;
  const rows = [];
  for (let h = 1; h <= max; h++) {
    // eslint-disable-next-line no-await-in-loop
    const fp = firstPassage(candles, { horizon: h, upPct, downPct, ratio, from });
    const r = rates(fp);
    const ev = expectedValue(r, ratio);
    rows.push({
      id: `HC.h${h}`,
      h,
      n: r?.n ?? 0,
      // 原样保留：这一层要与三条走法逐位相等，取整留给显示层
      pUp: isNum(r?.pUp) ? r.pUp : null,
      pDown: isNum(r?.pDown) ? r.pDown : null,
      pFlat: isNum(r?.pFlat) ? r.pFlat : null,
      ev: isNum(ev?.point) ? ev.point : null,
    });
  }
  const usable = rows.filter((x) => x.n >= HC_MIN_N);
  if (!usable.length) return { rows, line: '样本不够，画不出持有期的曲线', best: null };
  // 「最好」按期望而不是按胜率：拉长时间通常提高胜率，但那不代表更划算
  const best = usable.reduce((a, b) => (b.ev > a.ev ? b : a));
  return { rows, best, line: curveLine({ rows, best, upPct, downPct }) };
}

/**
 * 一句话：时间带给这笔交易的是什么。
 *
 * @param {object} c horizonCurve 的返回
 * @returns {string|null}
 */
export function curveLine(c) {
  if (!c?.rows?.length) return null;
  const pick = (h) => c.rows.find((x) => x.h === h);
  const marks = [1, 3, 5, 10, 20].map(pick).filter((x) => x && x.n >= HC_MIN_N);
  if (marks.length < 2) return '样本不够，画不出持有期的曲线';
  const p1 = (v) => (isNum(v) ? v.toFixed(1) : '—');
  const shape = marks.map((x) => `拿 ${x.h} 天 ${p1(x.pUp)}%`).join('、');
  const first = marks[0];
  const last = marks[marks.length - 1];
  const upTrend = last.pUp - first.pUp;
  const evTrend = isNum(last.ev) && isNum(first.ev) ? Math.round((last.ev - first.ev) * 100) / 100 : null;
  // 胜率上升而期望不升，是这张表最容易被误读的地方，直接写出来
  const note = upTrend > 2 && isNum(evTrend) && evTrend <= 0.02
    ? '时间多给的是「碰到」的机会，不是「赚到」的机会：胜率往上走，期望几乎没动'
    : upTrend > 2 ? '拉长持有期既提高了胜率，期望也略有抬升，但幅度有限' : '拉长持有期没有明显改变先碰上沿的机会';
  return `${shape}；${note}`;
}

/** 曲线该怎么读：写进事实表，免得有人逐日读抖动 */
export const CURVE_CAVEAT = '每一档各自一套非重叠取样，相邻两天用的不是同一批日期，曲线会抖；趋势看 1 / 5 / 10 / 20 这几个点，不要逐日读';
