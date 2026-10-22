/**
 * 相似历史日：今天这个局面以前出现过吗，那次之后发生了什么。
 *
 * 为什么另起一层。现有的历史证据都是**统计量**（先到上方的比例、期望 R），
 * 它们回答「平均会怎样」，却答不了用户最自然的那句「以前有没有过、那次怎么样」。
 * 统计量看起来像结论，但没有画面；一个具体日期 + 之后三根 K 线，比十个百分比更像证据。
 *
 * 三条规矩：
 *
 * ① **相似度只用今天就能算出来的特征**，不用未来信息：五日涨幅、二十日涨幅、
 *    离二十日均线的距离（按 ATR 归一）、二十日振幅。这样「相似」不会被后视镜污染。
 * ② **不重叠**。相邻两个交易日几乎一模一样，全都选出来等于同一个样本算五遍。
 *    选出的样本之间至少隔一个持有期。
 * ③ **样本数诚实**：只给前若干个（默认 3），并明确写「这是案例，不是概率」——
 *    三个案例的说服力来自具体，而不是来自代表性。概率仍由三条走法那条路回答。
 */

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** 某一天的四个特征；算不出来就返回 null（不填 0，0 是一个有效的特征值） */
function featuresAt(candles, i, atrPct) {
  const c = candles[i]?.close;
  const c5 = candles[i - 5]?.close;
  const c20 = candles[i - 20]?.close;
  if (!isNum(c) || !isNum(c5) || !isNum(c20) || c <= 0) return null;
  let hi = -Infinity;
  let lo = Infinity;
  for (let k = i - 19; k <= i; k++) {
    const x = candles[k]?.close;
    if (!isNum(x)) continue;
    if (x > hi) hi = x;
    if (x < lo) lo = x;
  }
  if (!Number.isFinite(hi) || !Number.isFinite(lo) || hi <= 0) return null;
  const ma20 = candles.slice(i - 19, i + 1).reduce((a, x) => a + (isNum(x?.close) ? x.close : 0), 0) / 20;
  return {
    ret5: ((c - c5) / c5) * 100,
    ret20: ((c - c20) / c20) * 100,
    // 离均线多远：用 ATR 归一。用百分比归一的话，高波动股永远「更远」
    ma20Atr: isNum(atrPct) && atrPct > 0 ? ((c - ma20) / c) * 100 / atrPct : ((c - ma20) / c) * 100,
    range20: ((hi - lo) / lo) * 100,
  };
}

const dist = (a, b) => Math.sqrt(
  ((a.ret5 - b.ret5) / 5) ** 2
  + ((a.ret20 - b.ret20) / 10) ** 2
  + ((a.ma20Atr - b.ma20Atr) / 2) ** 2
  + ((a.range20 - b.range20) / 10) ** 2,
);

/**
 * @param {object} input
 * @param {Array<object>} input.candles 日线
 * @param {number} input.horizon 之后看几个交易日
 * @param {number} [input.atrPct] ATR 占现价的百分比（用来归一「离均线多远」）
 * @param {number} [input.top] 给几个案例
 * @param {number} [input.from] 最早从第几根开始找
 * @returns {{cases: object[], medianRet: number|null, upShare: number|null, n:number}|null}
 */
export function analogDays({ candles, horizon = 10, atrPct = null, top = 3, from = 40 } = {}) {
  const n = Array.isArray(candles) ? candles.length : 0;
  // 持有期必须为正：horizon=0 时「之后看几天」没有定义，还会把今天自己选出来
  if (!(horizon > 0)) return null;
  if (n < from + horizon + 1) return null;
  const now = featuresAt(candles, n - 1, atrPct);
  if (!now) return null;

  const pool = [];
  for (let i = from; i + horizon < n - 1; i++) {
    const f = featuresAt(candles, i, atrPct);
    if (!f) continue;
    pool.push({ i, f, d: dist(now, f) });
  }
  if (!pool.length) return null;
  pool.sort((a, b) => a.d - b.d);

  // 不重叠：选中的样本之间至少隔一个持有期，否则同一个行情会被数很多遍
  const picked = [];
  for (const x of pool) {
    if (picked.some((y) => Math.abs(y.i - x.i) < horizon)) continue;
    picked.push(x);
    if (picked.length >= top) break;
  }

  const cases = [];
  const rets = [];
  for (const { i, d } of picked) {
    const c0 = candles[i].close;
    let hi = c0;
    let lo = c0;
    for (let k = i + 1; k <= i + horizon; k++) {
      const ck = candles[k]?.close;
      if (!isNum(ck)) continue;
      if (ck > hi) hi = ck;
      if (ck < lo) lo = ck;
    }
    const end = candles[i + horizon]?.close;
    if (!isNum(end)) continue;
    const ret = ((end - c0) / c0) * 100;
    rets.push(ret);
    cases.push({
      id: 'AN.d' + cases.length,
      date: candles[i].date ?? null,
      close: Math.round(c0 * 100) / 100,
      gap: Math.round(d * 10) / 10,
      ret: Math.round(ret * 10) / 10,
      up: Math.round(((hi - c0) / c0) * 1000) / 10,
      down: Math.round(((lo - c0) / c0) * 1000) / 10,
    });
  }
  if (!cases.length) return null;
  const sorted = [...rets].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  return {
    cases,
    n: cases.length,
    horizon,
    medianRet: Math.round(median * 10) / 10,
    upShare: Math.round((rets.filter((x) => x > 0).length / rets.length) * 100),
  };
}

/**
 * 一句话：最像的那天是哪天、之后怎么样。
 *
 * 措辞刻意区分「案例」与「概率」：三个样本不够支撑任何比例，写成「概率」就是在骗人。
 *
 * @param {object|null} a analogDays 的返回
 * @returns {string|null}
 */
export function analogLine(a) {
  if (!a?.cases?.length) return null;
  const c = a.cases[0];
  return `最像的一天是 ${c.date}（${c.close} 元）：之后 ${a.horizon} 个交易日收在 ${c.ret > 0 ? '+' : ''}${c.ret}%，`
    + `盘中最多 ${c.up > 0 ? '+' : ''}${c.up}%、最深 ${c.down}%。这是案例，不是概率。`;
}
