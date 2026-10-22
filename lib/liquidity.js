/**
 * 可执行性：这笔钱进得去、出得来吗。
 *
 * 为什么单独一层。整份分析里有概率、有赔率、有止损位，却没有一处回答
 * 「我这个股数，市场吃不吃得下」。这不是预测，是算术：拿最近 20 个交易日的成交量
 * 对比一下就知道。可它恰恰是最容易把一套「看起来能执行」的结论变成废纸的地方 ——
 * 一只日均成交 3000 万的票，你要买 500 万，滑点会把上面所有概率都改掉。
 *
 * 三条纪律：
 * ① 只用成交量，不猜盘口：夹具有 volume（手），没有逐笔与委托队列，不编造滑点。
 * ② 比例按「股数 / 日均成交股数」算。A 股 1 手 = 100 股，换算写在这里，不在别处重复。
 * ③ 阈值写成分档而不是一个数：<1% 正常挂单、1%~10% 分两批、>10% 必须限价且分批。
 *    这三档是交易常识（占比越小冲击越小），不是从回测里拟合出来的；
 *    出处写在这行注释里，免得以后被当成「有实证支持的阈值」。
 */

/** 1 手 = 100 股 */
const SHARES_PER_LOT = 100;

/** 分档阈值（占日均成交量） */
export const SIZE_BANDS = { smooth: 1, batch: 10 };

/**
 * 算一笔仓位相对日均成交量的比例。
 *
 * @param {object} input
 * @param {number} [input.shares] 这笔的股数；没有持仓时可为空
 * @param {number} [input.close] 现价（算日均成交额用）
 * @param {{volume:number}[]} [input.day] 日线（末根为最新），volume 单位是手
 * @param {number} [input.avgN] 取几日均量，默认 20
 * @returns {object|null} 算不出来时返回 null，由调用方说「算不出」，不要填 0
 */
export function sizeCheck({ shares, close, day, avgN = 20 } = {}) {
  const bars = Array.isArray(day) ? day : [];
  const n = Math.max(1, Math.min(avgN, bars.length));
  if (n < 5) return null;
  const tail = bars.slice(-n);
  const vols = tail.map((b) => Number(b?.volume)).filter((x) => Number.isFinite(x) && x > 0);
  if (vols.length < Math.max(5, Math.floor(n * 0.6))) return null;
  const avgLots = vols.reduce((a, b) => a + b, 0) / vols.length;
  const avgShares = avgLots * SHARES_PER_LOT;
  const px = Number(close);
  const avgAmount = Number.isFinite(px) && px > 0 ? avgShares * px : null;

  // 最近一日相对均量的倍数：与「站上 MA20 且量比 1.5」那个触发条件同一套口径
  const lastVol = Number(bars[bars.length - 1]?.volume);
  const lastRatio = Number.isFinite(lastVol) && avgLots > 0 ? lastVol / avgLots : null;

  const sh = Number(shares);
  const hasPos = Number.isFinite(sh) && sh > 0;
  const ratioPct = hasPos ? (sh / avgShares) * 100 : null;
  const band = ratioPct === null ? null
    : ratioPct < SIZE_BANDS.smooth ? 'smooth'
      : ratioPct < SIZE_BANDS.batch ? 'batch' : 'heavy';

  return {
    n, avgLots, avgShares, avgAmount, lastRatio,
    shares: hasPos ? sh : null,
    ratioPct,
    band,
    verdict: band === null ? null
      : band === 'smooth' ? '直接挂单就行，你这笔占日均成交不到 1%'
        : band === 'batch' ? '分两批挂，一次挂完会自己推高成本'
          : '必须限价、分多批，而且先想清楚出不出的来',
  };
}

/**
 * 一句话说清（界面、事实表、文案共用）。
 *
 * @param {object|null} s `sizeCheck` 的返回
 * @param {(v:number)=>string} fmtMoney 金额格式化（万元/亿元由调用方决定）
 * @returns {string|null}
 */
export function sizeLine(s, fmtMoney = (v) => `${Math.round(v / 1e4)} 万元`) {
  if (!s) return null;
  const yi = (v) => (Number.isFinite(v) ? fmtMoney(v) : '—');
  const parts = [`最近 ${s.n} 日均量 ${Math.round(s.avgLots).toLocaleString('en-US')} 手（日均成交额 ${yi(s.avgAmount)}）`];
  if (Number.isFinite(s.lastRatio)) {
    parts.push(`最近一天是均量的 ${s.lastRatio.toFixed(2)} 倍${s.lastRatio >= 1.5 ? '（放量）' : s.lastRatio <= 0.7 ? '（缩量）' : ''}`);
  }
  if (Number.isFinite(s.ratioPct)) {
    parts.push(`你这笔 ${s.shares.toLocaleString('en-US')} 股占日均成交的 ${s.ratioPct.toFixed(2)}% —— ${s.verdict}`);
  } else {
    parts.push('没有持仓数量，算不出你这笔占多大比例（填上股数才有这一句）');
  }
  return parts.join('；');
}
