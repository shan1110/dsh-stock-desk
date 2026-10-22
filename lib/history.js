/**
 * 长期位置：现在的价，放在最近三年、最近七年里算贵还是便宜。
 *
 * 为什么单独一层。`位置历史` 只看 60/120/250 日 —— 那回答的是「这个月它在什么位置」，
 * 回答不了「这几年它一直在高位还是刚从坑里爬出来」。用户说「历史感觉不是很全」，
 * 缺的正是这一层。
 *
 * 数据不用多取：日线 800 根 ≈ 3.2 年、周线 400 根 ≈ 7.7 年，本来就在手上
 * （见 `lib/analysis.js` 的两次 kline）。这里只做分位与极值，不做判断。
 *
 * 三条纪律：
 * ① 分位用「收盘价 ≤ 现价的比例」，与位置表（60/120/250 日）同一口径，读者不用换脑子；
 * ② 周线分位用**周收盘**，与日线分位略差 —— 必须在文字里说明，不假装两个数一样；
 * ③ 样本不足就不给（少于 100 根日线 / 50 根周线），不给 0 也不给 50。
 *
 * @author cai shan
 * @date 2026-10-27 09:15
 */

const MIN_DAY = 100;
const MIN_WEEK = 50;

/** 分位：收盘价里有多少不超过现价 */
const pctOf = (closes, price) => {
  const xs = closes.filter((v) => Number.isFinite(v));
  if (!xs.length) return null;
  const below = xs.filter((v) => v <= price).length;
  return Math.round((below / xs.length) * 1000) / 10;
};

const spanYears = (bars) => {
  const a = bars[0]?.date;
  const b = bars.at(-1)?.date;
  if (!a || !b) return null;
  const ms = new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime();
  return Number.isFinite(ms) && ms > 0 ? Math.round((ms / 86400000 / 365.25) * 10) / 10 : null;
};

/**
 * 算长期位置。
 *
 * @param {object} input
 * @param {{date:string,close:number}[]} [input.day] 日线（末尾是最新）
 * @param {{date:string,close:number}[]} [input.week] 周线
 * @param {number} [input.close] 现价；不给就用日线末根收盘
 * @returns {object|null} 样本不够时返回 null
 */
export function longTermPosition({ day, week, close } = {}) {
  const d = Array.isArray(day) ? day : [];
  const w = Array.isArray(week) ? week : [];
  if (d.length < MIN_DAY) return null;
  const price = Number.isFinite(close) ? close : Number(d.at(-1)?.close);
  if (!Number.isFinite(price) || price <= 0) return null;

  const dayCloses = d.map((x) => Number(x?.close));
  const dHigh = Math.max(...dayCloses.filter((v) => Number.isFinite(v)));
  const dLow = Math.min(...dayCloses.filter((v) => Number.isFinite(v)));

  const out = {
    close: price,
    day: {
      n: d.length,
      years: spanYears(d),
      pct: pctOf(dayCloses, price),
      high: dHigh,
      low: dLow,
      fromHigh: Number.isFinite(dHigh) && dHigh > 0 ? ((price - dHigh) / dHigh) * 100 : null,
      fromLow: Number.isFinite(dLow) && dLow > 0 ? ((price - dLow) / dLow) * 100 : null,
      highDate: d[dayCloses.indexOf(dHigh)]?.date ?? null,
      lowDate: d[dayCloses.indexOf(dLow)]?.date ?? null,
    },
    week: null,
  };

  if (w.length >= MIN_WEEK) {
    const wCloses = w.map((x) => Number(x?.close)).filter((v) => Number.isFinite(v));
    if (wCloses.length >= MIN_WEEK) {
      const wHigh = Math.max(...wCloses);
      const wLow = Math.min(...wCloses);
      out.week = {
        n: wCloses.length,
        years: spanYears(w),
        pct: pctOf(wCloses, price),
        high: wHigh,
        low: wLow,
        fromHigh: wHigh > 0 ? ((price - wHigh) / wHigh) * 100 : null,
        fromLow: wLow > 0 ? ((price - wLow) / wLow) * 100 : null,
      };
    }
  }
  return out;
}

/**
 * 一句话（事实表、界面、解读层共用）。
 *
 * 分位两句话必须带上「哪一段」：只写「分位 23%」读者不知道是三年的还是七年的。
 *
 * @param {object|null} t `longTermPosition` 的返回
 * @param {(v:number)=>string} f2 两位小数格式化
 * @param {(v:number)=>string} signedPct 带符号百分比
 * @returns {string|null}
 */
export function longTermLine(t, f2 = (v) => String(v), signedPct = (v) => `${v}%`) {
  if (!t) return null;
  const parts = [];
  const d = t.day;
  parts.push(`近 ${d.years ?? '—'} 年（${d.n} 个交易日）里，现在的价高于 ${d.pct}% 的收盘价；`
    + `最高 ${f2(d.high)}（${d.highDate ?? '—'}），最低 ${f2(d.low)}（${d.lowDate ?? '—'}）`);
  if (Number.isFinite(d.fromHigh) && Number.isFinite(d.fromLow)) {
    parts.push(`距那段最高 ${signedPct(d.fromHigh)}、距最低 ${signedPct(d.fromLow)}`);
  }
  if (t.week) {
    parts.push(`按周线看 ${t.week.years ?? '—'} 年（${t.week.n} 根周线），现在的价高于 ${t.week.pct}% 的周收盘`
      + `（周线口径，与上面的日线数略有差别）`);
  } else {
    parts.push('周线样本不够，这一层只给日线的三年窗口');
  }
  return parts.join('；');
}
