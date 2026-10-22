/**
 * 历史条件频率（宿主侧，纯函数，不发请求）
 *
 * 这一层回答的是「这只票上，某个形态命中之后 h 期涨跌的历史分布」。
 * 它不预测未来，只把过去同样形状的那些时点找出来数一遍。
 *
 * 四条纪律写进了代码，不靠调用方自觉：
 * 1. 样本必须非重叠（§2.5 第 1 条）。连续 15 个交易日贴在 MA20 附近，事件只有 1 个，
 *    按天算会数出 11 个 5 日样本 —— 结论会从「没信号」翻成「33% 必跌」。
 *    所以命中点之间必须间隔 ≥ h 期，用一个贪心前扫实现。
 * 2. 必须给基准，而且基准与条件用同一段样本。两者样本不同时，比的不是同一批日子，
 *    差出来的 pp 就掺了窗口差异，不能算边缘。
 * 3. 条件事先定死（C1..C4），运行时不搜索、不挑最好看的。
 * 4. 样本量分三档：n ≥ 30 给百分比 + 区间；15 ≤ n < 30 给百分比但标小样本；
 *    n < 15 只说样本不足，不给百分比。
 *
 * 关于「上一段窗口」：周线 514 根覆盖 11.8 年，但这家公司 2023 年换过控股股东（推测）。
 * 所以同一套算法在「全历史」和「近 N 年」各跑一遍，两份并列，不做二选一 ——
 * 两边矛盾时由调用方按 §2.6 显示「口径相反」，不许挑一个支持自己的说法。
 *
 * @author cai shan
 * @date 2026-10-20 16:10
 */

// 位置序列与事实表的「区间位置」必须用同一个定义，否则界面说在最低、统计说不在一处
import { positionSeries } from './indicators.js';

/** 四个事先定死的条件。改这里等于改实验设计，必须同步改文档 §2.2 */
export const CONDITIONS = [
  {
    id: 'C1',
    name: '放量突破',
    rule: '收盘 > MA20，量 > 1.5×前 5 期均量，当期涨幅 > 2%',
    verify: (bar, ctx) => bar.close > ctx.ma20 && ctx.volRatio > 1.5 && ctx.chgPct > 2,
  },
  {
    id: 'C2',
    name: '缩量回踩',
    rule: '收盘在 MA20 ±2% 内，量 < 0.8×前 5 期均量',
    verify: (bar, ctx) => Math.abs((bar.close - ctx.ma20) / ctx.ma20) <= 0.02 && ctx.volRatio < 0.8,
  },
  {
    id: 'C3',
    name: '跌破 MA20',
    rule: '前一期收盘还在 MA20 上方，当期跌破',
    verify: (bar, ctx) => ctx.prevClose > ctx.prevMa20 && bar.close < ctx.ma20,
  },
  {
    id: 'C4',
    name: '超跌',
    rule: '日线：20 日跌幅 > 15%；周线：20 周跌幅 > 20%',
    verify: (bar, ctx) => ctx.chg20 < (ctx.period === 'week' ? -20 : -15),
  },
];

/** 每个周期看几个持有期。与文档 §2.2 的两张表一致 */
export const HORIZONS = { day: [1, 3, 5, 10], week: [1, 4, 8], month: [] };

/** MA20 预热：条件要 MA20，基准要用同一批起点，所以两边都从第 21 根（下标 20）开始 */
const MA_WARMUP = 20;

/** 位置统计的窗口、分位边界、持有期：都事先定死，运行时不搜索 */
export const POS_WINDOW = 60;
export const POS_EDGE = 10;
export const POS_HORIZONS = [1, 5, 10, 15, 20];
/** 持有期画像的持有长度：前四档与位置历史对齐，多一个 60 日回答「拿一个季度会怎样」 */
export const HOLD_HORIZONS = [5, 10, 20, 60];

/** 「当时大盘什么情况」的分档：指数在近 60 日区间 ≤30% 记为大盘也弱；只看周与四周两档，避免表格膨胀 */
export const REG_INDEX_POS = 30;
export const REG_HORIZONS = [5, 20];

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Wilson 比例置信区间。
 *
 * 为什么不用正态近似：n=8 时正态近似会算出负数下界，而二项比例不可能小于 0。
 * 小样本恰恰是最需要区间的场合（本仓库大量 n 在 8~30），所以这里必须用 score interval。
 *
 * @returns {[number, number]} 百分比下界与上界
 */
export function wilson(up, n, z = 1.96) {
  if (!(n > 0)) return null;
  const p = up / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, (center - half) * 100), Math.min(100, (center + half) * 100)];
}

/** 分位数（线性插值）。空数组返回 null */
export function quantile(arr, q) {
  const v = arr.filter(isNum).slice().sort((a, b) => a - b);
  if (v.length === 0) return null;
  if (v.length === 1) return v[0];
  const pos = ((v.length - 1) * q) / 100;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return v[lo];
  return v[lo] + (v[hi] - v[lo]) * (pos - lo);
}

/** 样本量三档，写成可判定的函数，界面与提示词都读它 */
export function tier(n) {
  if (!(n > 0)) return 'none';
  if (n >= 30) return 'full';
  if (n >= 15) return 'small';
  return 'insufficient';
}

/**
 * 逐根算出条件判定要用的上下文（MA20、量比、当期涨幅、20 期涨跌幅）。
 * 一次算完，避免每个条件各扫一遍。
 */
export function buildContext(candles, period = 'day') {
  const n = candles.length;
  const ma20 = new Array(n).fill(null);
  const volRatio = new Array(n).fill(null);
  const chgPct = new Array(n).fill(null);
  const chg20 = new Array(n).fill(null);

  let maSum = 0;
  let maBad = 0;
  for (let i = 0; i < n; i++) {
    const c = candles[i].close;
    if (isNum(c)) maSum += c; else maBad++;
    if (i >= 20) {
      const dropped = candles[i - 20].close;
      if (isNum(dropped)) maSum -= dropped; else maBad--;
    }
    if (i >= 19) ma20[i] = maBad === 0 ? maSum / 20 : null;
  }

  for (let i = 0; i < n; i++) {
    // 量比：当期量 ÷ 前 5 期均量。i<5 时无定义
    if (i >= 5) {
      let s = 0;
      let bad = false;
      for (let k = i - 5; k < i; k++) {
        if (!isNum(candles[k].volume)) { bad = true; break; }
        s += candles[k].volume;
      }
      const avg = bad ? null : s / 5;
      if (isNum(avg) && avg > 0 && isNum(candles[i].volume)) volRatio[i] = candles[i].volume / avg;
    }
    const prev = i > 0 ? candles[i - 1].close : null;
    if (isNum(prev) && prev > 0 && isNum(candles[i].close)) {
      chgPct[i] = ((candles[i].close - prev) / prev) * 100;
    }
    if (i >= 20) {
      const base = candles[i - 20].close;
      if (isNum(base) && base > 0 && isNum(candles[i].close)) {
        chg20[i] = ((candles[i].close - base) / base) * 100;
      }
    }
  }

  return { period, ma20, volRatio, chgPct, chg20 };
}

/** 某一根是否命中某条件；上下文缺失（未预热/停牌）一律算不命中，不猜 */
export function hitsAt(candles, ctx, condId, i) {
  const cond = CONDITIONS.find((c) => c.id === condId);
  if (!cond || i < 1 || i >= candles.length) return false;
  const bar = candles[i];
  const c = {
    period: ctx.period,
    ma20: ctx.ma20[i],
    prevMa20: ctx.ma20[i - 1],
    prevClose: candles[i - 1].close,
    volRatio: ctx.volRatio[i],
    chgPct: ctx.chgPct[i],
    chg20: ctx.chg20[i],
  };
  if (!isNum(c.ma20) || !isNum(bar.close)) return false;
  // 量比与 20 期涨跌幅缺失时，对应条件判不命中（而不是把缺失当 0 通过）
  if (condId === 'C1' && (!isNum(c.volRatio) || !isNum(c.chgPct))) return false;
  if (condId === 'C2' && !isNum(c.volRatio)) return false;
  if (condId === 'C3' && (!isNum(c.prevMa20) || !isNum(c.prevClose))) return false;
  if (condId === 'C4' && !isNum(c.chg20)) return false;
  return cond.verify(bar, c);
}

/**
 * 非重叠抽样：从前往后扫，接受了第 i 个点之后，下个候选必须 ≥ i+h。
 *
 * 为什么是贪心而不是「按 h 分块取第一个命中」：分块会把恰好跨块边界的命中丢掉，
 * 结果随起点平移而变。贪心是确定性的，且与「真实独立事件数」的直觉一致。
 *
 * @param {Array<boolean>} hits 逐根命中标记
 * @param {number} h 持有期
 * @param {number} from 从哪根开始
 * @returns {number[]} 被接受的命中下标
 */
export function nonOverlap(hits, h, from = 0) {
  const out = [];
  let last = -Infinity;
  for (let i = from; i < hits.length; i++) {
    if (!hits[i]) continue;
    if (i - last < h) continue;
    out.push(i);
    last = i;
  }
  return out;
}

/** 单期涨跌幅（百分比），i+h 越界返回 null */
export function forwardReturn(candles, i, h) {
  const a = candles[i]?.close;
  const b = candles[i + h]?.close;
  if (!isNum(a) || !isNum(b) || a <= 0) return null;
  return ((b - a) / a) * 100;
}

/**
 * 给定一批下标，统计持有 h 期的表现。
 *
 * 返回 up / n / 百分比 / 区间 / 中位 / p10~p90 / 明细。n 是被接受样本数，
 * 「候补次数」是命中但被重叠规则挡掉的次数 —— 两者一起才能说明重叠有多严重。
 */
export function summarize(candles, idxs, h) {
  const rets = [];
  for (const i of idxs) {
    const r = forwardReturn(candles, i, h);
    if (isNum(r)) rets.push(r);
  }
  const n = rets.length;
  if (n === 0) {
    return { n: 0, up: 0, upPct: null, ci: null, median: null, p10: null, p90: null, returns: [] };
  }
  const up = rets.filter((r) => r > 0).length;
  return {
    n,
    up,
    upPct: (up / n) * 100,
    ci: wilson(up, n),
    median: quantile(rets, 50),
    p10: quantile(rets, 10),
    p90: quantile(rets, 90),
    returns: rets,
  };
}

/**
 * 基准：任意一根都算样本，同样按 h 非重叠抽样。
 *
 * **这里有一个必须说清的口径问题：非重叠抽样是「系统抽样」，它挑中哪一天取决于起点。**
 * 实测 sz002739 日线 10 日口径：起点取第 1 根时上涨占比 38%，起点往后挪一根就变成 45% ——
 * 同一段数据、同一个公式，差 7 个百分点。原因是 10 日窗口彼此高度自相关，
 * 换一组抽样格子等于换了一批日子。
 *
 * 所以基准不能只报一个数：从 MA_WARMUP 起，把 h 个相位各跑一遍，报**均值**与**相位区间**。
 * 相位区间的宽度就是这套统计的噪声地板 —— 比它小的 pp 差值不值得拿来说事。
 *
 * 起点仍与条件对齐（都从 MA20 预热之后），否则两者比的不是同一段日子。
 */
export function baselineStat(candles, h, period = 'day') {
  const flags = new Array(candles.length).fill(true);
  const phases = [];
  for (let p = 0; p < h; p++) {
    const idxs = nonOverlap(flags, h, MA_WARMUP + p);
    const s = summarize(candles, idxs, h);
    if (s.n > 0) phases.push(s);
  }
  if (phases.length === 0) {
    return { n: 0, up: 0, upPct: null, ci: null, median: null, p10: null, p90: null, returns: [], phaseRange: null, phaseSpread: null };
  }
  const mean = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
  const upPct = mean(phases.map((s) => s.upPct));
  const n = Math.round(mean(phases.map((s) => s.n)));
  const lo = Math.round(Math.min(...phases.map((s) => s.upPct)));
  const hi = Math.round(Math.max(...phases.map((s) => s.upPct)));
  return {
    n,
    up: Math.round((upPct * n) / 100),
    upPct,
    // 区间按均值比例算：相位之间不是独立样本，不能把它们合并起来加大 n
    ci: wilson(Math.round((upPct * n) / 100), n),
    median: phases[0].median,
    p10: phases[0].p10,
    p90: phases[0].p90,
    returns: phases[0].returns,
    phaseRange: [lo, hi],
    phaseSpread: hi - lo,
    phases: phases.length,
  };
}

/**
 * 位置统计：把「收盘在最近 N 根区间里的位置」当条件，问之后 1/5/10/15/20 个交易日的表现。
 *
 * 为什么要有这一组：C1~C4 是形态，回答的是「出现这种形状之后」。用户真正在问的是
 * 「现在就在近 60 日最低价，历史上同样在最低价之后，第二天 / 一周 / 两周 / 三周 / 四周
 * 各是什么行情」—— 位置不是形态，用「超跌」去代表它并不等价：
 * 实测赛力斯今天日线没命中任何形态，只有周线「超跌」，而它确实处在 60 日区间的 0.05%，
 * 于是解读只能说「没有形态」——回答不了用户真正关心的问题。
 *
 * 口径与事实表「区间位置」完全一致（同一套 high/low 窗口、同一个 0~100 刻度）：
 * 低位 = 位置 ≤ edge，高位 = 位置 ≥ 100-edge。分界线事先定死，不按结果挑。
 *
 * @param {Array<object>} candles 日线，按时间升序
 * @param {object} [opts] { window, edge, horizons }
 * @returns {{window:number, edge:number, horizons:number[], rows:object[]}}
 */
export function positionStats(candles, opts = {}) {
  const window = opts.window ?? POS_WINDOW;
  const edge = opts.edge ?? POS_EDGE;
  const horizons = opts.horizons ?? POS_HORIZONS;
  const pos = positionSeries(candles, window);
  const rows = [];
  // 起点：位置序列有值之后（window-1），且不早于基准的 MA 预热起点，两边比同一批日子
  const from = Math.max(MA_WARMUP, window - 1);
  for (const kind of ['low', 'high']) {
    const hits = pos.map((p) => p !== null && (kind === 'low' ? p <= edge : p >= 100 - edge));
    const hitBars = hits.filter(Boolean).length;
    for (const h of horizons) {
      const idxs = nonOverlap(hits, h, from);
      const s = summarize(candles, idxs, h);
      const base = baselineStat(candles, h);
      const avg = s.returns.length
        ? s.returns.reduce((a, b) => a + b, 0) / s.returns.length : null;
      rows.push({
        id: `POS.${kind}.${h}d`,
        kind,
        window,
        edge,
        horizon: h,
        ...s,
        avg,
        candidates: idxs.length,
        hitBars,
        base: {
          upPct: base.upPct,
          phaseRange: base.phaseRange,
          n: base.n,
        },
        judge: judge(s, base),
      });
    }
  }
  return { window, edge, horizons, rows };
}

/**
 * 持有期画像：以「现在处在哪一档位置」为条件，回答两个问题 ——
 * 「历史上这类位置，持有多久才见效」与「持有期间要先扛多深的回撤」。
 *
 * 为什么单独算而不扩 positionStats：那一组答的是「涨不涨」，答不了「中途会不会先跌到受不了」。
 * 而用户问「该持有多久」时，真正难的不是终点，是**途中那一段**：终点中位为正、
 * 途中中位回撤 -12% 时，说「持一个月」等于不说。
 *
 * 口径与 positionStats 完全一致（同一个窗口、同一个 0~100 刻度、同一批 MA 预热起点），
 * 所以两张表的 n 可以对着看；回撤按收盘价算（不含盘中插针），因为纪律用的是收盘。
 *
 * @param {Array<object>} candles 日线，按时间升序
 * @param {object} [opts] { kind:'low'|'high', window, edge, horizons }
 * @returns {{kind:string, window:number, edge:number, rows:object[]}|null}
 *   当前不落在低/高位（或没有这一档的样本）时返回 null —— 中间档没有对应的现实处境
 */
export function holdingProfile(candles, opts = {}) {
  const kind = opts.kind === 'high' ? 'high' : 'low';
  const window = opts.window ?? POS_WINDOW;
  const edge = opts.edge ?? POS_EDGE;
  const horizons = opts.horizons ?? HOLD_HORIZONS;
  const pos = positionSeries(candles, window);
  const from = Math.max(MA_WARMUP, window - 1);
  const hits = pos.map((p) => p !== null && (kind === 'low' ? p <= edge : p >= 100 - edge));
  if (!hits.some(Boolean)) return null;

  const rows = [];
  for (const h of horizons) {
    const idxs = nonOverlap(hits, h, from);
    const s = summarize(candles, idxs, h);
    if (!s.n) continue;
    // 逐样本算「期间最差」：以入场收盘为 0，持有期内最低收盘相对入场跌了多少
    const dds = [];
    for (const i of idxs) {
      const entry = candles[i]?.close;
      if (!isNum(entry) || entry <= 0) continue;
      let worst = 0;
      for (let k = 1; k <= h; k += 1) {
        const c = candles[i + k]?.close;
        if (!isNum(c)) break;
        const r = ((c - entry) / entry) * 100;
        if (r < worst) worst = r;
      }
      dds.push(worst);
    }
    const base = baselineStat(candles, h);
    rows.push({
      id: `HOLD.${kind}.${h}d`,
      kind,
      horizon: h,
      n: s.n,
      upPct: s.upPct,
      ci: s.ci,
      median: s.median,
      p25: quantile(s.returns, 25),
      p75: quantile(s.returns, 75),
      // 途中回撤：中位数是「大多数时候要扛多深」，p10 是「最难受的那一成」
      ddMedian: dds.length ? quantile(dds, 50) : null,
      ddWorstDecile: dds.length ? quantile(dds, 10) : null,
      base: { upPct: base.upPct, phaseRange: base.phaseRange, n: base.n },
      judge: judge(s, base),
    });
  }
  return rows.length ? { kind, window, edge, rows } : null;
}

/**
 * 被套回本：现在是浮亏 dropPct，历史上同一只票在同样的处境下多久能回到成本之上。
 *
 * 为什么样本这么造：真实的买入日只发生一次，没有样本量。所以把历史上每一天都当成
 * 「你在这天买在浮亏 dropPct 的位置」—— 成本价取 `close ÷ (1 − dropPct)`，
 * 再看未来 h 个交易日内有没有哪一天的收盘价 ≥ 那个成本。这样每一根 K 线都是一个样本，
 * 而「浮亏 dropPct」这个处境与你今天的情况完全一样。
 *
 * 三个口径上的选择：
 * 1. 用**收盘价**判回本，不用盘中最高价：盘中摸到成本不算解套，你得能在这个价卖掉；
 * 2. 各档持有期各自做非重叠取样（步长 = h），与 `holdingProfile` 一致 —— 同一段行情
 *    被切成 h 个互相重叠的样本，会让区间假性变窄；
 * 3. 分母只算「有完整 h 天可观察」的样本，末尾不足 h 天的直接丢掉，不当作「没回本」。
 *
 * @param {Array<object>} candles 日线，按时间升序
 * @param {object} [opts] { dropPct, horizons, from }
 * @returns {{dropPct:number, rows:object[]}|null} dropPct ≤ 0（浮盈或平）时返回 null
 */
export function recoveryStats(candles, opts = {}) {
  const dropPct = opts.dropPct;
  if (!isNum(dropPct) || dropPct <= 0) return null;
  // ≥ 100% 的浮亏不可能存在（除权/脏数据），直接不答，别算出无穷大的成本价
  if (dropPct >= 100) return null;
  const horizons = opts.horizons ?? HOLD_HORIZONS;
  const from = opts.from ?? Math.max(MA_WARMUP, 1);
  const n0 = candles.length;
  const rows = [];
  for (const h of horizons) {
    // 候选点：后面还有完整 h 天可看
    const canIdx = [];
    for (let i = from; i + h < n0; i += 1) {
      if (isNum(candles[i]?.close) && candles[i].close > 0) canIdx.push(i);
    }
    if (!canIdx.length) continue;
    const hits = new Array(n0).fill(false);
    for (const i of canIdx) hits[i] = true;
    const idxs = nonOverlap(hits, h, from);
    const days = [];
    const dds = [];
    let recovered = 0;
    for (const i of idxs) {
      const close = candles[i].close;
      const cost = close / (1 - dropPct / 100);
      let hitDay = null;
      let low = close;
      for (let k = 1; k <= h; k += 1) {
        const c = candles[i + k]?.close;
        if (!isNum(c)) break;
        if (c < low) low = c;
        if (hitDay === null && c >= cost) hitDay = k;
      }
      // 相对成本的最深浮亏：0 表示期间没再跌破你的成本，负数表示还得再扛这么多
      dds.push(((low - cost) / cost) * 100);
      if (hitDay !== null) {
        recovered += 1;
        days.push(hitDay);
      }
    }
    const n = idxs.length;
    if (!n) continue;
    rows.push({
      id: `REC.${h}d`,
      horizon: h,
      n,
      rate: (recovered / n) * 100,
      // 回本率的区间用 Wilson（它已经返回百分比）：小样本下比正态近似稳，和别处同一套
      ci: wilson(recovered, n),
      medianDays: days.length ? quantile(days, 50) : null,
      // 还要再扛多深：中位是「大多数时候」，p10 是「最难受的那一成」
      ddMedian: quantile(dds, 50),
      ddWorstDecile: quantile(dds, 10),
    });
  }
  return rows.length ? { dropPct, rows } : null;
}

/**
 * 把指数按日期对齐到个股 K 线上，供「当时大盘什么情况」使用。
 *
 * 为什么按日期对齐而不是按序号：个股会停牌、会有上市前的空档，指数天天有数据。
 * 按下标对齐会让「个股第 300 根」与「指数第 300 根」根本不是同一天，
 * 复盘出来的「当时大盘」全是错的，而且错得看不出来。
 *
 * 指数的当日涨跌用收盘价自己算，不读上游的 chg 字段 —— 两个通道（东财/腾讯）对
 * 这个字段的口径不完全一致，自己算的口径永远一致。
 *
 * @param {Array<object>} stockCandles 个股日线
 * @param {Array<object>} indexCandles 指数日线
 * @param {number} window 指数的区间位置窗口（与位置统计同口径）
 * @returns {Array<{chg:number|null, pos:number|null}|null>} 与个股 K 线等长
 */
export function alignIndex(stockCandles, indexCandles, window = POS_WINDOW) {
  const empty = new Array(Array.isArray(stockCandles) ? stockCandles.length : 0).fill(null);
  if (!Array.isArray(indexCandles) || indexCandles.length < window) return empty;
  const posSeries = positionSeries(indexCandles, window);
  const byDate = new Map();
  for (let i = 0; i < indexCandles.length; i++) {
    const prev = i > 0 ? indexCandles[i - 1].close : null;
    const close = indexCandles[i].close;
    const chg = isNum(prev) && prev > 0 && isNum(close) ? ((close - prev) / prev) * 100 : null;
    byDate.set(indexCandles[i].date, { chg, pos: posSeries[i] });
  }
  return empty.map((_, i) => byDate.get(stockCandles[i]?.date) ?? null);
}

/**
 * 「当时大盘什么情况」：把低位（或高位）样本再按大盘当时的位置切一刀。
 *
 * 为什么需要：位置统计只说「历史上同样在低位之后涨了多少」，没说是**什么市场环境下的低位**。
 * 指数自己在低位时的低位，与指数在高位时的低位，是两种完全不同的处境 ——
 * 把这两种混在一个 49% 里，用户没法判断今天这一次像哪一类。
 *
 * 分档事先定死：指数当时在近 60 日区间 ≤30% 记为「大盘也弱」，>30% 记为「大盘不弱」。
 * 用位置而不是单日涨跌：单日方向是噪声，位置是状态。
 *
 * @param {Array<object>} candles 个股日线
 * @param {Array<object>} indexCandles 指数日线
 * @param {object} [opts] { kind: 'low'|'high', window, edge, horizons }
 * @returns {{window,edge,kind,regimePos,horizons,context,rows}|null}
 */
export function regimeStats(candles, indexCandles, opts = {}) {
  const kind = opts.kind ?? 'low';
  const window = opts.window ?? POS_WINDOW;
  const edge = opts.edge ?? POS_EDGE;
  const horizons = opts.horizons ?? REG_HORIZONS;
  if (!Array.isArray(candles) || candles.length < window + 2) return null;
  const idx = alignIndex(candles, indexCandles, window);
  if (idx.every((x) => x === null)) return null;

  const pos = positionSeries(candles, window);
  const hits = pos.map((p) => p !== null && (kind === 'low' ? p <= edge : p >= 100 - edge));
  const from = Math.max(MA_WARMUP, window - 1);

  // 命中日的大盘画像：中位数比均值稳，弱档占比说明「这次到底像不像历史上的那批」
  const hitIdx = [];
  for (let i = from; i < candles.length; i++) if (hits[i]) hitIdx.push(i);
  const withIdx = hitIdx.filter((i) => idx[i]);
  const med = (arr) => (arr.length ? quantile([...arr].sort((a, b) => a - b), 50) : null);
  const ctxPos = med(withIdx.map((i) => idx[i].pos).filter(isNum));
  const ctxChg = med(withIdx.map((i) => idx[i].chg).filter(isNum));
  const weakBars = withIdx.filter((i) => isNum(idx[i].pos) && idx[i].pos <= REG_INDEX_POS).length;

  const rows = [];
  for (const weak of [true, false]) {
    const sub = hits.map((h, i) => h && Boolean(idx[i])
      && isNum(idx[i].pos) && (weak ? idx[i].pos <= REG_INDEX_POS : idx[i].pos > REG_INDEX_POS));
    for (const h of horizons) {
      const idxs = nonOverlap(sub, h, from);
      const s = summarize(candles, idxs, h);
      const base = baselineStat(candles, h);
      const avg = s.returns.length ? s.returns.reduce((a, b) => a + b, 0) / s.returns.length : null;
      rows.push({
        id: `REG.${kind}.${weak ? 'weak' : 'calm'}.${h}d`,
        kind,
        weak,
        horizon: h,
        ...s,
        avg,
        candidates: idxs.length,
        base: { upPct: base.upPct, phaseRange: base.phaseRange, n: base.n },
        judge: judge(s, base),
      });
    }
  }

  return {
    window,
    edge,
    kind,
    regimePos: REG_INDEX_POS,
    horizons,
    context: {
      // 命中日的总数 = 有指数数据的那些（缺数据的单独报，不当作「大盘不弱」）
      n: hitIdx.length,
      matched: withIdx.length,
      missing: hitIdx.length - withIdx.length,
      idxPosMedian: ctxPos,
      idxChgMedian: ctxChg,
      weakBars,
      weakShare: withIdx.length ? (weakBars / withIdx.length) * 100 : null,
    },
    rows,
  };
}

/** 单个条件在某周期上的统计。
 *
 * @returns {{n, up, upPct, ci, median, p10, p90, candidates, hitBars}}
 */
export function conditionStat(candles, ctx, condId, h) {
  const hits = new Array(candles.length).fill(false);
  let hitBars = 0;
  for (let i = MA_WARMUP; i < candles.length; i++) {
    if (hitsAt(candles, ctx, condId, i)) { hits[i] = true; hitBars++; }
  }
  const idxs = nonOverlap(hits, h, MA_WARMUP);
  const s = summarize(candles, idxs, h);
  s.candidates = idxs.length;
  s.hitBars = hitBars;
  return s;
}

/**
 * 边缘判定：区间与基准比。
 *
 * **基准本身有不确定性**（§baselineStat 的相位漂移），所以不能只跟一个均值比 ——
 * 那只比了「基准的运气好一点的那种切法」。这里的口径是：条件的区间必须整个落在
 * 基准的**相位区间之外**才算边缘：
 * - 'pos'（正）：区间下沿 > 基准相位区间的上沿
 * - 'neg'（负）：区间上沿 < 基准相位区间的下沿
 * - 'none'（无信号）：两者有重叠，统计上分不开
 *
 * 这个口径比「跟均值比」严，也更诚实：实测 C4 4 周那个 +23pp，区间下沿 47% 只比
 * 基准最不利相位（46%）高 1pp —— 所以文档里写「有迹象」，不写「确定」。
 *
 * n < 15 或区间算不出来时返回 'unknown'，调用方只能说「样本不足」。
 */
export function judge(stat, base) {
  if (!stat || !base || !stat.ci) return 'unknown';
  if (stat.n < 15) return 'unknown';
  const range = base.phaseRange;
  const lo = Array.isArray(range) ? range[0] : base.upPct;
  const hi = Array.isArray(range) ? range[1] : base.upPct;
  if (!isNum(lo) || !isNum(hi)) return 'unknown';
  if (stat.ci[0] > hi) return 'pos';
  if (stat.ci[1] < lo) return 'neg';
  return 'none';
}

/**
 * 完整的一张表：两个周期、每个条件、每个持有期，外加基准。
 *
 * @param {object} input { day, week } 两个周期的 K 线数组
 * @param {object} [opts] { eraBars = 172 }「近 N 年」按周线根数算，172 周 ≈ 3.3 年
 * @returns {object} { rows, base, meta }
 */
export function buildTable(input, opts = {}) {
  const eraBars = opts.eraBars ?? 172;
  const rows = [];
  const base = {};

  const push = (period, era, label, condId, h, stat, baseStat) => {
    const unit = period === 'week' ? 'w' : 'd';
    const id = era ? `${condId}.${h}${unit}.${era}` : `${condId}.${h}${unit}`;
    const t = tier(stat.n);
    rows.push({
      id,
      period,
      era: era ?? null,
      eraLabel: label,
      cond: condId,
      horizon: h,
      ...stat,
      base: baseStat ? baseStat.upPct : null,
      deltaPp: baseStat && isNum(stat.upPct) && isNum(baseStat.upPct)
        ? stat.upPct - baseStat.upPct : null,
      tier: t,
      judge: judge(stat, baseStat),
      baseN: baseStat ? baseStat.n : null,
      // 噪声地板：基准自己在不同抽样相位下的漂移幅度。
      // marginPp 是「条件区间下沿 - 基准最不利相位」，为正才算真的越过噪声
      noisePp: baseStat ? baseStat.phaseSpread : null,
      marginPp: stat.ci && baseStat && baseStat.phaseRange
        ? stat.ci[0] - baseStat.phaseRange[1] : null,
    });
  };

  for (const period of ['day', 'week']) {
    const candles = input[period];
    if (!Array.isArray(candles) || candles.length < MA_WARMUP + 2) continue;
    const horizons = HORIZONS[period] ?? [];
    const ctx = buildContext(candles, period);

    // 周线做口径切分（11.8 年里跨过一次易主）；日线本身只有 3.3 年，切了也是同一段
    const eras = [];
    const all = { id: null, label: '全历史', candles };
    if (period === 'week' && candles.length > eraBars * 1.3) {
      eras.push({ id: 'A', label: `全历史 ${(candles.length / 52).toFixed(1)} 年`, candles });
      eras.push({ id: 'B', label: `近 ${(eraBars / 52).toFixed(1)} 年`, candles: candles.slice(-eraBars) });
    } else {
      eras.push(all);
    }

    for (const era of eras) {
      const cs = era.candles;
      const ec = buildContext(cs, period);
      for (const h of horizons) {
        const b = baselineStat(cs, h, period);
        const bid = era.id ? `BASE.${h}${period === 'week' ? 'w' : 'd'}.${era.id}` : `BASE.${h}${period === 'week' ? 'w' : 'd'}`;
        base[bid] = {
          id: bid, period, era: era.id, eraLabel: era.label, horizon: h, ...b,
          tier: tier(b.n), judge: 'base',
        };
        for (const cond of CONDITIONS) {
          const stat = conditionStat(cs, ec, cond.id, h);
          push(period, era.id, era.label, cond.id, h, stat, b);
        }
      }
    }
  }

  return {
    rows,
    base,
    meta: {
      eraBars,
      maWarmup: MA_WARMUP,
      conditions: CONDITIONS.map((c) => ({ id: c.id, name: c.name, rule: c.rule })),
      // 4 个条件 × 3 个持有期（周线）+ 日线，是多重检验的基数；调用方要据此给「有迹象」而不是「确定」
      tests: rows.length,
    },
  };
}

/** 最后一根命中了哪些条件（今天的信号） */
export function todayHits(candles, period = 'day') {
  if (!Array.isArray(candles) || candles.length < MA_WARMUP + 2) return [];
  const ctx = buildContext(candles, period);
  const i = candles.length - 1;
  return CONDITIONS.filter((c) => hitsAt(candles, ctx, c.id, i)).map((c) => c.id);
}

/** 条件的中文名 */
export function condName(id) {
  return CONDITIONS.find((c) => c.id === id)?.name ?? id;
}

/**
 * 口径是否矛盾：同一个条件在两个口径下都判定成立，但方向相反。
 *
 * 这是 §2.6 那条「不许挑好看的」的实现。调用方看到矛盾必须显示「两口径相反」，
 * 不得自己挑一个 —— 所以判定放在这里，不放在渲染层。
 */
export function isContradictory(rows) {
  const byCond = new Map();
  for (const r of rows) {
    if (!r.era) continue;
    const key = `${r.cond}.${r.horizon}`;
    if (!byCond.has(key)) byCond.set(key, {});
    byCond.get(key)[r.era] = r.judge;
  }
  const out = [];
  for (const [key, v] of byCond) {
    if (v.A && v.B && v.A !== v.B && (v.A === 'pos' || v.A === 'neg') && (v.B === 'pos' || v.B === 'neg')) {
      out.push({ key, A: v.A, B: v.B });
    }
  }
  return out;
}
