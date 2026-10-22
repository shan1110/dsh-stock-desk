/**
 * 大盘这样的时候，这一笔的历史概率是多少。
 *
 * 为什么另起一层。现在大盘只干两件事：弱档时把结论降级（`BB.regime`），
 * 以及在事实表里报三个当下的数（指数位置、当日涨跌、相对强弱）。两件事都不回答
 * 用户最关心的那一问：**今天大盘是这个样子，我这笔先碰上沿的概率到底是多少。**
 *
 * 做法：按指数当时在近六十日区间的相对位置分三档（≤30 弱、≥70 强、中间中性），
 * 把这只票的历史样本按「当天大盘在哪一档」切开，各档分别算先到上沿的比例。
 *
 * 三条规矩：
 *
 * ① 分档阈值是事先定死的常数，不按结果调。用区间位置而不是单日涨跌：单日方向是噪声，
 *    位置是状态。这与 `regimeStats` 是同一套口径，两处不能各定一套。
 * ② 非重叠取样、与 `firstPassage` 同一套判定（同日双碰算下沿）。两条实现各写一遍是为了
 *    互不牵连，所以**必须有一条断言把两边的总数钉死**，否则日子一长就会分叉。
 * ③ 样本不够就明说样本不够（`n < MIN_STATE_N`），不拿 3 个样本给出一个百分比。
 */

import { firstPassage, rates } from './decision.js';
import { alignIndex, POS_WINDOW } from './baserates.js';

/** 弱档线：指数当时在近六十日区间的这个位置以下 */
export const WEAK_POS = 30;
/** 强档线：这个位置以上 */
export const STRONG_POS = 70;
/** 一档至少几个样本才拿出来讲 */
export const MIN_STATE_N = 8;

/** 三档的顺序：弱 → 中性 → 强 */
export const STATE_ORDER = ['weak', 'mid', 'strong'];

/** 档位的中文名：只在这里定义一次，事实表与提示词都用它 */
export const STATE_WORD = { weak: '大盘弱', mid: '大盘中性', strong: '大盘强' };

/**
 * 按指数位置给每一天分档。
 *
 * @param {Array<{pos:number}|null>} idx alignIndex 的结果
 * @returns {Array<'weak'|'mid'|'strong'|null>}
 */
export function stateSeries(idx) {
  return (idx ?? []).map((x) => {
    const p = x?.pos;
    if (typeof p !== 'number' || !Number.isFinite(p)) return null;
    if (p <= WEAK_POS) return 'weak';
    if (p >= STRONG_POS) return 'strong';
    return 'mid';
  });
}

/**
 * 各档下「先到上沿」的概率对照。
 *
 * @param {object} input
 * @param {Array<object>} input.candles 个股日线
 * @param {Array<object>} input.indexCandles 指数日线
 * @param {number} input.horizon 持有期
 * @param {number} input.upPct 上方幅度（%），用决策层那个数
 * @param {number} input.downPct 下方幅度（%）
 * @param {number} [input.from] 采样起点
 * @returns {{now:string|null, nowPos:number|null, rows:object[], line:string, missing:number}|null}
 */
export function stateTable({ candles, indexCandles, horizon, upPct, downPct, from = 0 } = {}) {
  if (!Array.isArray(candles) || !Array.isArray(indexCandles) || !indexCandles.length) return null;
  if (!(horizon > 0) || !(upPct > 0) || !(downPct > 0)) return null;
  const idx = alignIndex(candles, indexCandles, POS_WINDOW);
  if (idx.every((x) => x === null)) return null;

  const labels = stateSeries(idx);
  const ratio = upPct / downPct;

  // 一次全样本，按档位分桶：与 firstPassage 同一套判定（同日双碰算下沿）
  const buckets = { weak: [], mid: [], strong: [] };
  // samples：有 K 线、参与统计的采样点；noLabel：其中有 K 线但当天没有大盘分档的。
  // 这两个数必须显式数出来，否则「三档加起来」与「三条走法的样本」对不上，而差在哪看不出来。
  let samples = 0;
  let noLabel = 0;
  for (let i = Math.max(0, from); i + horizon < candles.length; i += horizon) {
    const c0 = candles[i]?.close;
    if (!(c0 > 0)) continue;
    samples += 1;
    const lab = labels[i];
    if (!lab) { noLabel += 1; continue; }
    const u = c0 * (1 + upPct / 100);
    const d = c0 * (1 - downPct / 100);
    let cls = 'flat';
    for (let j = i + 1; j <= i + horizon; j++) {
      const hi = candles[j]?.high;
      const lo = candles[j]?.low;
      if (!Number.isFinite(hi) || !Number.isFinite(lo)) continue;
      const hu = hi >= u;
      const hd = lo <= d;
      if (hu && hd) { cls = 'down'; break; }
      if (hu) { cls = 'up'; break; }
      if (hd) { cls = 'down'; break; }
    }
    const end = candles[i + horizon]?.close;
    const endRet = Number.isFinite(end) && end > 0 ? ((end - c0) / c0) * 100 : null;
    const r = cls === 'up' ? ratio : cls === 'down' ? -1 : (Number.isFinite(endRet) ? endRet / downPct : null);
    buckets[lab].push({ cls, r });
  }

  const rows = STATE_ORDER.map((st) => {
    const list = buckets[st];
    const n = list.length;
    const up = list.filter((x) => x.cls === 'up').length;
    const down = list.filter((x) => x.cls === 'down').length;
    const flat = n - up - down;
    const rs = list.map((x) => x.r).filter(Number.isFinite);
    const meanR = rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null;
    return {
      id: `MS.${st}`,
      state: st,
      n,
      pUp: n ? Math.round((up / n) * 1000) / 10 : null,
      pDown: n ? Math.round((down / n) * 1000) / 10 : null,
      pFlat: n ? Math.round((flat / n) * 1000) / 10 : null,
      ev: Number.isFinite(meanR) ? Math.round(meanR * 100) / 100 : null,
      ok: n >= MIN_STATE_N,
    };
  });

  const last = labels.length - 1;
  const nowPos = idx[last]?.pos;
  const now = labels[last] ?? null;
  return {
    now,
    nowPos: Number.isFinite(nowPos) ? Math.round(nowPos * 10) / 10 : null,
    rows,
    line: stateLine({ rows, now, nowPos }),
    // 两个不同的量：missingDays 是「这些天没有大盘分档」，missingSamples 是
    // 「采样点里没有分档的有几个」—— 只有后者能与三条走法的样本数对帐
    missingDays: labels.filter((x) => x === null).length,
    samples,
    missingSamples: noLabel,
  };
}

/**
 * 一句话：今天在哪一档、那一档历史上的概率是多少。
 *
 * @param {object} s stateTable 的返回（或 `{rows, now, nowPos}`）
 * @returns {string}
 */
export function stateLine(s) {
  if (!s?.rows?.length || !s.now) return '大盘分档算不出来，这一节空着';
  const row = s.rows.find((x) => x.state === s.now);
  const head = `今天${STATE_WORD[s.now]}（指数在近六十日区间 ${s.nowPos ?? '—'}%）`;
  if (!row || !row.ok) {
    return `${head}；这一档历史上只有 ${row?.n ?? 0} 个样本，不够 ${MIN_STATE_N} 个，不给概率 —— 只能说「没数据」，不能说「差不多」`;
  }
  const others = s.rows.filter((x) => x.state !== s.now && x.ok)
    .map((x) => `${STATE_WORD[x.state]} ${x.pUp}%`).join('、');
  return `${head}；这一档历史上先碰上沿 ${row.pUp}%（${row.n} 个样本），${others ? `对照：${others}` : '其余档样本不够，没法对照'}`;
}

/**
 * 与 `firstPassage` 对一次帐。
 *
 * 等式是 `三档样本 + 大盘数据缺的那几天 = 全样本`。漏掉后半段就会得出「两套实现对不上」的假警报 ——
 * 缺数据的日子既不属于任何一档，也不该被算进任何一档。
 *
 * @param {object} input 同 stateTable
 * @returns {{stateN:number, nullLabel:number, fpN:number, same:boolean}|null}
 */
export function crossCheck({ candles, indexCandles, horizon, upPct, downPct, from = 0 }) {
  const idx = alignIndex(candles, indexCandles, POS_WINDOW);
  const labels = stateSeries(idx);
  const fp = rates(firstPassage(candles, {
    horizon, upPct, downPct, ratio: upPct / downPct, from, regimeAt: labels,
  }));
  const t = stateTable({ candles, indexCandles, horizon, upPct, downPct, from });
  if (!t) return null;
  const stateN = t.rows.reduce((a, b) => a + b.n, 0);
  // 采样点里「当天没有大盘分档」的个数：不计入任何一档，但 firstPassage 会算进总数
  let nullLabel = 0;
  for (let i = Math.max(0, from); i + horizon < candles.length; i += horizon) if (!labels[i]) nullLabel += 1;
  return { stateN, nullLabel, fpN: fp.n, same: stateN + nullLabel === fp.n };
}
