/**
 * 到期收益分布：持有期满时赚还是亏，各占多少。
 *
 * 为什么需要另一套数。四种做法里，只有「不动」问的是「先碰哪一边」（首达问题）；
 * 「加一半」问的是「从现价追加的这一半，拿到期满赚不赚」—— 那是**到期收益**问题，
 * 与首达不是同一件事：一只票可能先去碰了上沿再跌回来（首达赢了、到期是亏的）。
 *
 * 把这两个数混成一个，就会出现「加仓提高胜率」这种假结论。所以这里单独算一套，
 * 并且每一行都标明自己用的是哪一套口径。
 *
 * 口径：非重叠取样（步长 = 持有期），与决策层同一条规矩 —— 重叠窗口会把同一个价格
 * 数很多遍，样本量虚高、区间过窄。
 */

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
const pct = (v) => (isNum(v) ? Math.round(v * 10) / 10 : null);

/** 分位数（最近秩法）：样本少时比插值更保守，不会造出一个不存在的极值 */
function quantile(sorted, q) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * q)));
  return sorted[idx];
}

/**
 * @param {object} input
 * @param {Array<object>} input.candles 日线（要有 close）
 * @param {number} input.horizon 持有期（交易日）
 * @param {number} [input.from] 从第几根开始（MA 预热之后才有意义）
 * @param {number} [input.minN] 低于这个样本数就不给数
 * @returns {{ok:boolean, n:number, horizon:number, pPositive:number|null, pNegative:number|null,
 *   median:number|null, mean:number|null, p10:number|null, p90:number|null}|null}
 */
export function endReturnDist({ candles, horizon, from = 0, minN = 12 } = {}) {
  const rows = Array.isArray(candles) ? candles : null;
  if (!rows?.length || !(horizon > 0)) return null;
  const rets = [];
  for (let i = Math.max(0, from); i + horizon < rows.length; i += horizon) {
    const a = rows[i]?.close;
    const b = rows[i + horizon]?.close;
    if (!isNum(a) || !isNum(b) || a <= 0) continue;
    rets.push(((b - a) / a) * 100);
  }
  const n = rets.length;
  if (!n) return null;
  const sorted = [...rets].sort((x, y) => x - y);
  const pos = rets.filter((x) => x > 0).length;
  const neg = rets.filter((x) => x < 0).length;
  return {
    ok: n >= minN,
    n,
    horizon,
    pPositive: pct((pos / n) * 100),
    pNegative: pct((neg / n) * 100),
    median: r2(quantile(sorted, 0.5)),
    mean: r2(rets.reduce((a, b) => a + b, 0) / n),
    p10: r2(quantile(sorted, 0.1)),
    p90: r2(quantile(sorted, 0.9)),
  };
}

/**
 * 一句话：历史上的这一个持有期，到期赚的比例、中位涨跌、最差的一成。
 *
 * @param {object|null} d endReturnDist 的返回
 * @returns {string|null}
 */
export function endDistLine(d) {
  if (!d || !isNum(d.pPositive)) return null;
  return `${d.horizon} 日到期：涨的 ${d.pPositive}%、跌的 ${d.pNegative}%，`
    + `中位 ${d.median > 0 ? '+' : ''}${d.median}%，最差的一成在 ${d.p10}% 以下（${d.n} 次非重叠样本）`;
}
