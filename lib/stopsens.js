/**
 * 止损放多远更划算：同一段历史、同一个目标，只挪止损，胜率与期望怎么变。
 *
 * 为什么另起一层。现在的止损位是「最近一道支撑，兜底 1.5 ATR」，只有一个答案。
 * 但用户真正会问的是「我止损放近一点是不是更好」「放远了会不会更划算」——
 * 这个问题没法用一句「按纪律止损」回答，它需要一个对照表。
 *
 * 三条规矩：
 *
 * ① **目标不动**。上方那道压力是市场给的，不随止损挪动；只改下方距离。
 *    两边一起挪就成了「换一笔交易」，那不是在回答同一个问题。
 * ② **同一段历史、同一套非重叠取样**。所有档位用同一个 `firstPassage`，
 *    否则档与档之间比的是两段样本，不是两个止损。
 * ③ **算不出来就说算不出来**。样本不够、ATR 缺失、目标太近，一律返回空，
 *    不用「差不多」糊过去。
 */

import { firstPassage, rates, expectedValue } from './decision.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** 默认四档：0.7 / 1.0 / 1.3 / 1.6 倍 ATR 的止损距离 */
export const STOP_MULTS = [0.7, 1, 1.3, 1.6];

/**
 * @param {object} input
 * @param {Array<object>} input.candles 日线
 * @param {number} input.close 现价
 * @param {number} input.up 上方目标价（不动）
 * @param {number} input.atr 一天通常波动多少钱
 * @param {number} input.horizon 持有期
 * @param {number} [input.upPct] 上方幅度（用决策层那个数，别在这里重算）
 * @param {number} [input.from] 采样起点
 * @param {number[]} [input.mults] 止损距离倍数
 * @returns {{rows: object[], best: object|null, upPct: number}|null}
 */
export function stopSensitivity({ candles, close, up, atr, horizon, upPct = null, from = 0, mults = STOP_MULTS } = {}) {
  if (!Array.isArray(candles) || !isNum(close) || close <= 0) return null;
  if (!isNum(up) || up <= close) return null;
  if (!isNum(atr) || atr <= 0) return null;
  if (!(horizon > 0)) return null;

  // K 线不够时不成表：四档都是 0 样本的表比空表更容易被误读
  if (candles.length < horizon + 30) return null;
  // 优先用调用方给的幅度（决策层已算好并四舍五入）；没有才自己算
  const upPctNum = isNum(upPct) && upPct > 0 ? upPct : ((up - close) / close) * 100;
  const rows = [];
  for (const m of mults) {
    if (!(m > 0)) continue;
    const stop = close - atr * m;
    if (!(stop > 0)) continue;
    const downPct = ((close - stop) / close) * 100;
    const fp = firstPassage(candles, { horizon, upPct: upPctNum, downPct, ratio: upPctNum / downPct, from });
    const r = rates(fp);
    const ev = expectedValue(r, upPctNum / downPct);
    rows.push({
      id: `SS.${String(m).replace('.', '')}`,
      mult: m,
      stop: Math.round(stop * 100) / 100,
      downPct: Math.round(downPct * 100) / 100,
      pUp: isNum(r?.pUp) ? Math.round(r.pUp * 10) / 10 : null,
      pDown: isNum(r?.pDown) ? Math.round(r.pDown * 10) / 10 : null,
      pFlat: isNum(r?.pFlat) ? Math.round(r.pFlat * 10) / 10 : null,
      ratio: Math.round((upPctNum / downPct) * 100) / 100,
      ev: isNum(ev?.point) ? Math.round(ev.point * 100) / 100 : null,
      n: r?.n ?? 0,
    });
  }
  const usable = rows.filter((x) => x.n >= 8 && isNum(x.ev));
  if (!usable.length) return { rows, best: null, upPct: Math.round(upPctNum * 10) / 10 };
  const best = usable.reduce((a, b) => (b.ev > a.ev ? b : a));
  // 原样带回去（不做二次四舍五入）：调用方给的已是决策层那个数
  return { rows, best, upPct: upPctNum };
}

/**
 * 一句话：止损放哪一档期望最高，以及「放近一点」的代价是什么。
 *
 * @param {object|null} s stopSensitivity 的返回
 * @returns {string|null}
 */
export function stopLine(s) {
  if (!s?.rows?.length) return null;
  if (!s.best) return '止损放远放近都算不出可比的样本，这一节只能空着';
  const fmt = (v) => (isNum(v) ? `${v > 0 ? '+' : ''}${v}` : '—');
  const tight = s.rows[0];
  const loose = s.rows[s.rows.length - 1];
  const evs = s.rows.map((x) => x.ev).filter(isNum);
  const spread = evs.length ? Math.round((Math.max(...evs) - Math.min(...evs)) * 100) / 100 : null;
  return `目标不动、只挪止损：收到 ${tight.stop} 元时胜率 ${tight.pUp}%、赔率 ${tight.ratio} 倍、期望 ${fmt(tight.ev)} R；`
    + `放到 ${loose.stop} 元时胜率 ${loose.pUp}%、赔率 ${loose.ratio} 倍、期望 ${fmt(loose.ev)} R。`
    + `四档之间期望最大只差 ${isNum(spread) ? spread : '—'} R —— 挪止损主要是把胜率与赔率互相换，不是在提高期望。`;
}
