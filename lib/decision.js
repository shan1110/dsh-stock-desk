/**
 * 今日决策：三种走法、经验概率、期望值，以及一个能执行的结论
 *
 * 为什么需要这一层：原来的分析只回答「四条门槛过没过」，那是一张体检表；
 * 用户要的是「今天买还是卖、什么情况下做什么、每种情况多大可能」。差别不在数据量，
 * 而在**把同一批数据组织成一个可执行的选择**。
 *
 * 四条方法论上的取舍，每一条都针对一种具体的错法：
 *
 * 1. 概率取「先碰哪一边」，不取「到期涨跌」。止损与止盈是路径依赖的：同样十天后涨 3%，
 *    先跌 5% 再涨回来会让人在止损位出局，先涨 5% 再回落却不会。到期收益把这个差别抹平了，
 *    先达概率不会。这是本文件与 baserates 的持有期统计最根本的区别。
 *
 * 2. 一切以 R 为单位（R = 现价到止损的距离）。概率与赔率必须乘起来才是一个可比较的数，
 *    否则「胜率六成」与「赔率一比三」各说各话，用户没法判断两个方案哪个更值。
 *
 * 3. 期望值按**每个样本的实际结果**求均值，不拿「胜率 × 赔率」去乘。原因：先破上沿与
 *    先破下方不是两个独立事件，把两个 Wilson 区间相乘得到的区间在数学上就是错的；
 *    而「每样本一个 R 结果」既能算均值，也能算标准误，区间是正经的。第三种走法
 *    （两边都没碰）也不是零结果 —— 到期末还拿着仓，收益按期末价折成 R。
 *
 * 4. 把当前的两个距离套到历史上**每一天**的收盘价上，非重叠取样。这样得到的不是
 *    一句「大盘不好要谨慎」，而是「大盘弱档时先破上沿 31%、不弱时 58%」。
 *
 * 已知的口径限制，写在这里以免被当成结论：距离固定意味着把「现在的位置」当成可比的
 * 起点重复使用；一只票在三年里从 8 元走到 41 元，8 元那段时间的同比例波动往往更大。
 * 所以结果只用于比较方案的优劣，不用来报「明天涨的概率」。
 *
 * @author cai shan
 * @date 2026-10-22 10:40
 */

import { wilson, quantile, alignIndex, REG_INDEX_POS } from './baserates.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const round2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);

/** 三档持有期，事先定死。5 日样本最多、20 日最接近一次波段操作 */
export const DECISION_HORIZONS = [5, 10, 20];

/** 主口径：界面上的默认结论按这一档说，它同时兼顾样本量与操作周期 */
export const PRIMARY_HORIZON = 10;

/** 大盘分档至少要这么多个非重叠样本才单独用；不够就退回全样本并注明 */
export const MIN_REGIME_N = 8;

/** 整棵树至少要这么多样本，否则整节标「样本不够」 */
export const MIN_TREE_N = 12;

/**
 * 止损离现价不足这个百分比时判「太近」。
 *
 * 为什么要有这一条：A 股主板一天能走 10%，一只日波动 4% 的票把止损放在 1% 处，
 * 正常波动就会把它打掉 —— 那不是止损，那是给市场送钱。1% 是下限，不是建议值。
 */
export const MIN_RISK_PCT = 1.0;

/** 上方空间至少要有这么多个 ATR，否则等于「没有空间」，赔率算出来是假的 */
export const MIN_UP_ATR = 0.5;

/**
 * 上方目标最多放到这么多个 ATR 之外。
 *
 * 为什么也要有上限：一只刚崩过的票，上方最近的压力可能在现价上面两成八（实测宁德时代
 * 282.74 对 220.78，五个多 ATR）。把它当「止盈目标」会算出一个四点四比一的赔率，
 * 听着漂亮，实际是「等到它回到一个月前的位置」，没人会那么拿。超过这个距离时改用
 * ATR 通道，并在界面上标出来它是按波动算的、不是历史上真有人在那儿卖。
 */
export const MAX_UP_ATR = 3;

/**
 * 单笔亏损的上限（多少个 ATR）。
 *
 * 为什么要有上限：止损按「20 日低点减一个 ATR」算，一只刚拉过一波的票，20 日低点
 * 可能在现价下面两成。那不是止损，是「希望它别跌到这里」。而风险单位一旦荒唐，
 * 后面所有以 R 计的期望值都跟着荒唐。超过这个上限时改用 ATR 通道，并标出来。
 */
export const MAX_RISK_ATR = 2.5;

/** 单笔风险占本金的比例。没有本金数据也能给出「最多买多少」的口径 */
export const RISK_BUDGET_PCT = 1;

/**
 * 先达概率：把「上方 x%、下方 y%」这两个距离套到历史上每一个非重叠起点上。
 *
 * 每个样本换算成一个 R 结果：先到上沿记 +赔率，先到下沿记 −1，两边都没碰记
 * 期末收益 ÷ 下方距离。这样均值就是这笔操作的经验期望，标准误也有了来源。
 *
 * 同一天同时碰到两条线时记为 `both`，并按「先到下方」计入亏损 —— 日线看不出
 * 日内先后，把它们算成赢等于用假设换一个好看的胜率。
 *
 * @param {Array<object>} candles 日线，升序
 * @param {object} opts
 * @param {number} opts.upPct 上方距离（百分比，正数）
 * @param {number} opts.downPct 下方距离（百分比，正数）
 * @param {number} opts.horizon 持有期（交易日）
 * @param {number} opts.ratio 赔率（上方距离 ÷ 下方距离），用于把赢的样本折成 R
 * @param {number} [opts.from] 从第几根开始扫（MA 预热之后的才有意义）
 * @param {Array<string|null>} [opts.regimeAt] 与 candles 等长的大盘分档，用于切片
 * @param {Array<'strong'|'weak'|null>} [opts.rsAt] 与 candles 等长的「相对大盘强度」分档
 * @returns {object} 各分支计数、先达天数、每样本 R 结果
 */
export function firstPassage(candles, opts = {}) {
  const { horizon, upPct, downPct, ratio, from = 0, regimeAt = null, rsAt = null } = opts;
  const n = Array.isArray(candles) ? candles.length : 0;
  const bucket = () => ({ n: 0, up: 0, down: 0, flat: 0, rs: [], flatRets: [] });
  const empty = {
    n: 0, up: 0, down: 0, flat: 0, both: 0, upDays: [], downDays: [], flatRets: [], downWorse: [],
    // 每一类样本「到期之前最深的那一跌」（相对起点，%）—— 用户问的是
    // 「这么操作会有什么情况」，只给终点金额等于把路上的难受全藏起来
    maeUp: [], maeDown: [], maeFlat: [],
    upHeld: 0, downHeld: 0, rs: [], byRegime: { weak: bucket(), calm: bucket() },
  };
  if (!(horizon > 0) || !(upPct > 0) || !(downPct > 0) || n < horizon + 2) return empty;

  const out = {
    n: 0, up: 0, down: 0, flat: 0, both: 0,
    upDays: [], downDays: [], flatRets: [],
    // 各类样本「到期前最深的那一跌」（相对起点，%）：见下方记录处的说明
    maeUp: [], maeDown: [], maeFlat: [],
    // 先破下沿之后，到期末之前收出的最低收盘价比止损价还低多少（%）：止损买到的东西
    downWorse: [],
    // 先破上沿之后，到期末收盘仍在起点之上（也就是「突破站住了」）的次数
    upHeld: 0,
    // 先破下沿之后，到期末仍在起点之下（「破位没有收回」）的次数
    downHeld: 0,
    rs: [],
    byRegime: { weak: bucket(), calm: bucket() },
    /**
     * 弱档里再切一层：相对大盘强的样本与相对弱的样本分开计数。
     *
     * 为什么只切弱档：结论里「大盘否决」是唯一会整体否掉一笔交易的门，而它有个可疑之处 ——
     * 弱档里所有个股被同样对待，但弱档里跑赢大盘的那一小组，历史上的赔率未必也变负。
     * 这一层只做统计、不参与动作：先看有没有差别，有差别再谈要不要改规则。
     */
    byWeakRs: { strong: bucket(), weak: bucket() },
  };

  for (let i = Math.max(0, from); i + horizon < n; i += horizon) {
    const c0 = candles[i]?.close;
    if (!isNum(c0) || c0 <= 0) continue;
    const u = c0 * (1 + upPct / 100);
    const d = c0 * (1 - downPct / 100);
    let cls = 'flat';
    let day = null;
    for (let j = i + 1; j <= i + horizon; j++) {
      const hi = candles[j]?.high;
      const lo = candles[j]?.low;
      if (!isNum(hi) || !isNum(lo)) continue;
      const hu = hi >= u;
      const hd = lo <= d;
      if (hu && hd) { cls = 'both'; day = j; break; }
      if (hu) { cls = 'up'; day = j; break; }
      if (hd) { cls = 'down'; day = j; break; }
    }
    const end = candles[i + horizon]?.close;
    const endRet = isNum(end) && end > 0 ? ((end - c0) / c0) * 100 : null;

    // both 计入 down：见函数头的说明
    const counted = cls === 'both' ? 'down' : cls;
    // 这一个样本「按纪律执行到底」会赚或亏几个 R
    const r = counted === 'up' && isNum(ratio) ? ratio
      : counted === 'down' ? -1
        : (isNum(endRet) ? endRet / downPct : null);

    /**
     * 路上最深回撤（MAE）：从买入那天起，到持有期满，收盘价相对起点最深跌了多少。
     *
     * 只用收盘价，与决策层其它口径一致（用最低价会把盘中的瞬时插针算进来，
     * 那是执行不了的价）。这一条只在「先到上方」与「两边都没碰」两路上有意义：
     * 先到下方的那些已经在止损价附近了，它们的「更深」由 downWorse 单独回答。
     */
    let mae = null;
    for (let k = i + 1; k <= i + horizon; k++) {
      const ck = candles[k]?.close;
      if (!isNum(ck)) continue;
      const dip = Math.min(0, ((ck - c0) / c0) * 100);
      if (mae === null || dip < mae) mae = dip;
    }
    if (isNum(mae)) {
      if (counted === 'up') out.maeUp.push(mae);
      else if (counted === 'down') out.maeDown.push(mae);
      else out.maeFlat.push(mae);
    }
    out.n += 1;
    out[counted] += 1;
    if (cls === 'both') out.both += 1;
    if (isNum(r)) out.rs.push(r);

    const reg = regimeAt?.[i] ?? null;
    const rb = reg === 'weak' || reg === 'calm' ? out.byRegime[reg] : null;
    if (rb) {
      rb.n += 1;
      rb[counted] += 1;
      if (isNum(r)) rb.rs.push(r);
      if (counted === 'flat' && isNum(endRet)) rb.flatRets.push(endRet);
    }
    // 弱档里再按「当时是否跑赢大盘」切一刀（只统计，不参与动作）
    const rsv = rsAt?.[i] ?? null;
    if (reg === 'weak' && (rsv === 'strong' || rsv === 'weak')) {
      const wb = out.byWeakRs[rsv];
      wb.n += 1;
      wb[counted] += 1;
      if (isNum(r)) wb.rs.push(r);
      if (counted === 'flat' && isNum(endRet)) wb.flatRets.push(endRet);
    }

    if (cls === 'up') {
      out.upDays.push(day - i);
      if (isNum(endRet) && endRet > 0) out.upHeld += 1;
    } else if (cls === 'down') {
      out.downDays.push(day - i);
      if (isNum(endRet) && endRet < 0) out.downHeld += 1;
      /**
       * 止损之后还会低多少。
       *
       * 用户问的是「如果这么操作会有什么情况」—— 止损这一个动作最需要回答的就是
       * 「止损买到的是什么」：砍掉之后它继续跌了多少。只给「87% 到期末仍在起点之下」
       * 是间接证据；直接给「止损之后到期末，中位最低点还在止损价下方几个百分点」，
       * 才让人看得见止损省下的钱，也才看得见「砍在地板上」的那一成。
       */
      if (isNum(d) && isNum(downPct) && downPct > 0) {
        let worst = null;
        for (let k = day + 1; k <= i + horizon; k++) {
          const ck = candles[k]?.close;
          if (isNum(ck) && (worst === null || ck < worst)) worst = ck;
        }
        if (isNum(worst)) out.downWorse.push(((worst - d) / d) * 100);
      }
    } else if (cls === 'flat' && isNum(endRet)) {
      out.flatRets.push(endRet);
    }
  }
  return out;
}

/**
 * 把一批计数折成「概率 + 区间 + 期望值 + 说明还能不能引用」。
 *
 * 期望值与区间由每样本的 R 结果直接算：均值、样本标准差、均值标准误。
 * 用 1.96 倍标准误（n 在三十上下时略偏窄，但它与其它区间的口径一致，
 * 且这里本来就不做显著性检验，只给「有没有方向」的量级感）。
 *
 * @param {{n:number, up:number, down:number, flat:number, both:number, rs:number[]}} c
 * @param {object} [extra] 额外并入结果的字段（如先达天数中位）
 * @returns {object}
 */
export function rates(c, extra = {}) {
  const n = c?.n ?? 0;
  const pctOf = (k) => (n > 0 ? (c[k] / n) * 100 : null);
  const rs = Array.isArray(c?.rs) ? c.rs.filter(isNum) : [];
  let meanR = null;
  let seR = null;
  if (rs.length) {
    meanR = rs.reduce((a, b) => a + b, 0) / rs.length;
    if (rs.length > 1) {
      const v = rs.reduce((a, b) => a + (b - meanR) ** 2, 0) / (rs.length - 1);
      seR = Math.sqrt(v / rs.length);
    }
  }
  // 「两边都没碰」那一档的平均收益（%）折成 R：它参与盈亏平衡胜率的计算，
  // 见 expectedValue 的注释 —— 之前它被当成 0，把平衡线抬高了六七个百分点
  const flatRets = Array.isArray(c?.flatRets) ? c.flatRets.filter(isNum) : [];
  const flatMean = flatRets.length ? flatRets.reduce((a, b) => a + b, 0) / flatRets.length : null;
  const dp = isNum(extra.downPct) ? extra.downPct : null;
  const { downPct: _drop, ...rest } = extra;
  return {
    n,
    pUp: pctOf('up'),
    pDown: pctOf('down'),
    pFlat: pctOf('flat'),
    both: c?.both ?? 0,
    ciUp: wilson(c?.up ?? 0, n),
    ciDown: wilson(c?.down ?? 0, n),
    meanR: isNum(meanR) ? round2(meanR) : null,
    seR: isNum(seR) ? Math.round(seR * 100) / 100 : null,
    ciR: isNum(meanR) && isNum(seR) ? [round2(meanR - 1.96 * seR), round2(meanR + 1.96 * seR)] : null,
    winShare: rs.length ? (rs.filter((x) => x > 0).length / rs.length) * 100 : null,
    flatR: isNum(flatMean) && isNum(dp) && dp > 0 ? round2(flatMean / dp) : null,
    ...rest,
  };
}

/**
 * 今天的两条边界：上方看哪个压力、下方看哪个止损。
 *
 * 上沿优先用位置表里真实存在的压力位（带编号，用户能核对）；没有够远的压力位时
 * 退到「现价 + 两个 ATR」，并标 `synthetic` —— 编出来的目标价必须能被认出来。
 *
 * 下沿先用纪律止损，但它可能荒唐地远（刚拉过一波的票，20 日低点在下面两成），
 * 于是加一条「不超过 2.5 个 ATR」的硬上限，触到上限就标 `capped`。
 *
 * @param {object} input { close, atr, levels, exit }
 * @returns {{up: object|null, down: object|null}}
 */
export function barriers({ close, atr, levels, exit } = {}) {
  if (!isNum(close) || close <= 0) return { up: null, down: null };
  const need = isNum(atr) && atr > 0 ? atr * MIN_UP_ATR : close * 0.005;
  const far = isNum(atr) && atr > 0 ? close + atr * MAX_UP_ATR : null;

  const res = (levels?.resistance ?? [])
    .filter((x) => !x.personal && isNum(x.price) && x.price > close + need
      && (!isNum(far) || x.price <= far))
    .sort((a, b) => a.price - b.price);
  const upHit = res[0] ?? null;
  const up = upHit
    ? { id: upHit.id, price: upHit.price, synthetic: false, capped: false }
    : (isNum(atr) && atr > 0
      ? { id: 'U.atr3', price: round2(close + atr * MAX_UP_ATR), synthetic: true, capped: true }
      : null);

  const stop = exit?.stop;
  const stopOk = isNum(stop) && stop < close;
  const cap = isNum(atr) && atr > 0 ? close - atr * MAX_RISK_ATR : null;
  let down = null;
  if (stopOk) {
    const capped = isNum(cap) && stop < cap;
    down = {
      // 编号必须能查回同一个价：止损 7.69 在【关键价位】里是 K.stop（7.69，注明由 S.lo20 减一个
      // ATR 缓冲算出），而 S.lo20 本身是 7.95。以前这里挂 S.lo20，于是用户在位置表看到 7.95、
      // 在结论里看到「7.69（S.lo20）」—— 两个数对不上，结论就没法执行。
      // 依据单独放 basis，不占用编号。
      id: capped ? 'K.stopCap' : 'K.stop',
      basis: exit?.stopId ?? null,
      price: capped ? round2(cap) : stop,
      synthetic: false,
      capped,
      breached: Boolean(exit?.breached),
    };
  } else if (isNum(atr) && atr > 0) {
    down = { id: 'D.atr', price: round2(close - atr * 1.5), synthetic: true, capped: false, breached: Boolean(exit?.breached) };
  }

  for (const b of [up, down]) {
    if (!b) continue;
    b.distPct = ((b.price - close) / close) * 100;
    b.distAtr = isNum(atr) && atr > 0 ? (b.price - close) / atr : null;
  }
  return { up, down };
}

/**
 * 每一天「相对大盘的强弱」：个股二十日涨幅减去同期指数涨幅，正为强、负为弱。
 *
 * 为什么用二十日超额而不是单日：单日方向是噪声，二十日超额是状态 ——
 * 与大盘分档用「位置」而不是「涨跌」是同一个理由。
 *
 * 判强弱的界取 0（跑赢就是强），不取中位数：取中位数会让「强」永远占一半，
 * 于是「弱档里的强」与「弱档里的弱」变成两个同规模的组，读者看不出差别是真实的还是切出来的。
 *
 * 任一边缺数据就返回 null，不用前后值填充 —— 填充出来的强度会污染分档。
 *
 * @param {Array<object>} candles 个股日线
 * @param {Array<object>} indexCandles 指数日线
 * @param {number} [window] 超额收益的窗口（交易日）
 * @returns {Array<'strong'|'weak'|null>} 与个股 K 线等长
 */
export function relativeStrengthAt(candles, indexCandles, window = 20) {
  const empty = new Array(Array.isArray(candles) ? candles.length : 0).fill(null);
  if (!Array.isArray(candles) || !Array.isArray(indexCandles)) return empty;
  const byDate = new Map();
  for (const c of indexCandles) {
    if (c?.date && isNum(c.close) && c.close > 0) byDate.set(c.date, c.close);
  }
  if (byDate.size < window + 1) return empty;
  const ret = (a, b) => (isNum(a) && isNum(b) && a > 0 ? (b / a) - 1 : null);
  return empty.map((_, i) => {
    if (i < window) return null;
    const c0 = candles[i - window]?.close;
    const c1 = candles[i]?.close;
    const i0 = byDate.get(candles[i - window]?.date) ?? null;
    const i1 = byDate.get(candles[i]?.date) ?? null;
    const rs = ret(c0, c1);
    const ri = ret(i0, i1);
    if (!isNum(rs) || !isNum(ri)) return null;
    return rs - ri > 0 ? 'strong' : 'weak';
  });
}

/**
 * 一个持有期的完整分支表。
 *
 * @param {object} ctx { candles, from, upPct, downPct, ratio, regimeAt, barriers }
 * @param {number} horizon
 * @returns {object}
 */
export function treeAt(ctx, horizon) {
  const { candles, from, upPct, downPct, ratio, regimeAt, rsAt, barriers: B } = ctx;
  const c = firstPassage(candles, { horizon, upPct, downPct, ratio, from, regimeAt, rsAt });
  const all = rates(c, {
    medianUpDays: quantile(c.upDays, 50),
    medianDownDays: quantile(c.downDays, 50),
    medianFlatRet: quantile(c.flatRets, 50),
    // 「两边都没碰」那一档的平均收益，换成 R 单位 —— 算盈亏平衡胜率要用它，
    // 因为那一档不是 0，不能当作「什么都没发生」
    downPct,
    // 突破之后站不站得住：先破上沿的那些里，期末收盘还在起点之上的占比
    upHoldPct: c.up > 0 ? (c.upHeld / c.up) * 100 : null,
    downHoldPct: c.down > 0 ? (c.downHeld / c.down) * 100 : null,
    // 止损之后还会低多少：中位与最差一成（都是负数，相对止损价）
    downWorseMedian: quantile(c.downWorse, 50),
    downWorseWorst: quantile(c.downWorse, 10),
    // 路上最深回撤：中位数与最差一成的深度（都是负数或零）
    maeUpMedian: quantile(c.maeUp, 50),
    maeUpWorst: quantile(c.maeUp, 10),
    maeDownMedian: quantile(c.maeDown, 50),
    maeDownWorst: quantile(c.maeDown, 10),
    maeFlatMedian: quantile(c.maeFlat, 50),
    maeFlatWorst: quantile(c.maeFlat, 10),
    // 「大概第几天到」：中位数之外再给四分之三那档 —— 只给中位会让一半的样本被当成例外
    upDaysP75: quantile(c.upDays, 75),
    downDaysP75: quantile(c.downDays, 75),
  });
  return {
    horizon,
    ...all,
    byRegime: { weak: rates(c.byRegime.weak), calm: rates(c.byRegime.calm) },
    // 弱档里的相对强度分层：样本不足 8 个时 ok 为 false，界面与事实表都不印
    byWeakRs: {
      strong: { ...rates(c.byWeakRs.strong), ok: (c.byWeakRs.strong?.n ?? 0) >= MIN_REGIME_N },
      weak: { ...rates(c.byWeakRs.weak), ok: (c.byWeakRs.weak?.n ?? 0) >= MIN_REGIME_N },
    },
    upPrice: B.up?.price ?? null,
    upId: B.up?.id ?? null,
    downPrice: B.down?.price ?? null,
    downId: B.down?.id ?? null,
    ok: all.n >= MIN_TREE_N,
  };
}

/**
 * 期望值与盈亏平衡胜率。
 *
 * 点估计直接取每样本 R 的均值；区间取均值 ± 1.96 倍标准误。三个数打架的时候
 * 才是真正需要停下来的时候：点估计为正、区间下沿为负，意思是「按这份数据算不出优势」，
 * 不是「有一点优势」。
 *
 * 平衡胜率不是 1 ÷ (1 + 赔率)。那个式子的前提是「不先碰上沿就一定先碰下沿」，
 * 也就是三档只剩两档。实际有一档是「两个边界都没碰」，到期末按收盘算收益，
 * 既不亏一个 R 也不赚一个赔率。把它当成 0 会把平衡线抬高：实测 sz002739
 * 「两边都没碰」占 13.0%、这一档平均 −0.39%（−0.09 R），
 * 二档式子给 53.0%，三档式子给 46.6% —— 差 6.4 个百分点，正好把一笔
 * 期望值微正的操作说成「不划算」。真正的平衡点是解 p·r − (1 − f − p) + f·x = 0：
 *
 *   p* = (1 − f·(1 + x)) ÷ (1 + r)
 *
 * p 是先碰上方的比例，r 是赔率，f 是「都没碰」那一档的占比，x 是那一档的收益（R）。
 *
 * @param {object} r rates() 的返回（要用 pFlat 与 flatR）
 * @param {number} ratio 赔率（上方空间 ÷ 下方空间）
 * @returns {{point:number|null, low:number|null, high:number|null, beWin:number|null}}
 */
export function expectedValue(r, ratio) {
  const f = isNum(r?.pFlat) ? r.pFlat / 100 : 0;
  const x = isNum(r?.flatR) ? r.flatR : 0;
  const beWin = isNum(ratio) && ratio > 0 ? (100 * (1 - f * (1 + x))) / (1 + ratio) : null;
  if (!r || !isNum(r.meanR)) return { point: null, low: null, high: null, beWin };
  return {
    point: r.meanR,
    low: r.ciR ? r.ciR[0] : null,
    high: r.ciR ? r.ciR[1] : null,
    beWin,
  };
}

/** 三档持有期里挑一档能用的：优先主口径，样本不够就退到样本更多的短档 */
/**
 * 选「本次采用」的那一档：默认是 PRIMARY_HORIZON，用户选了别的档就按他选的。
 *
 * 为什么要让用户改这一档而不是只多给几行：界面上的结论、仓位上限、加仓/减仓金额、
 * 以及模型那段解读，全都读这一个 primary。只把那几行并排摆出来、结论仍是 10 日的，
 * 做三天的人和做两个月的人读到的还是同一句话 —— 这正是「不灵活」的准确含义。
 *
 * 用户选的那一档样本不够（`ok === false`）时退回默认：给一个「样本不足」的档当结论，
 * 等于把一句「没有依据」当成依据。
 */
function pickPrimary(trees, want) {
  const by = new Map(trees.map((t) => [t.horizon, t]));
  const asked = want != null ? by.get(want) : null;
  const dflt = by.get(PRIMARY_HORIZON);
  if (asked?.ok) return asked;
  if (dflt?.ok) return dflt;
  const okOnes = trees.filter((t) => t.ok).sort((a, b) => b.n - a.n);
  return okOnes[0] ?? dflt ?? trees[0] ?? null;
}

/**
 * 结论：今天该做什么。
 *
 * 判定顺序不能换，每一步都对应一条具体的失败路径：
 * 1. 先看止损破没破 —— 破了就是破了，形态再好也得先走。反过来就是「先有结论再找理由」。
 * 2. 再看移动止盈，且它只对浮盈的仓位成立。同一句「收盘破十天线」，赚 10% 的人叫止盈、
 *    亏 3% 的人叫割肉，不能共用一条规则。
 * 3. 再看期望值。空间不足以补偿风险时，减仓是唯一自洽的动作。
 * 4. 最后才是「能不能加」与「能不能建」。
 *
 * @param {object} input { held, close, exit, hold, plan, ev, tree, limit, regimeVeto }
 * @returns {{side:string, key:string, note:string}} side 是动作，key 是触发的规则名
 */
/**
 * 结论处在边缘吗：决定它的那个数，正负两边都说得通。
 *
 * 第一版按「期望的绝对值不到 0.1 R」判定。用自选一屏跑过之后发现这个口径没用：
 * 六只票里五只都被标成「边缘」（+0.02、+0.04、+0.07、+0.08、-0.03 R）——
 * 因为这类赔率结构（赢 1.7 倍、赢率四成多）算出来的期望本来就在 0 附近，
 * 「期望接近 0」是常态，不是警告。全部标红的警告等于没有警告。
 *
 * 现在改成看**区间**：期望的置信区间跨过 0 时，正负都说得通，这才叫边缘。
 * 区间不跨 0 时，即使点估计很小，也不是边缘（方向是确定的，只是幅度小）。
 *
 * 另两条保留：赔率贴着 1 倍、样本只比门槛多几个 —— 这两条与区间是互补的，
 * 前者说明「赢的空间和亏的空间差不多」，后者说明「再多几次样本就会改判」。
 *
 * @param {object} input ev（含 point / low / high）/ ratio / n
 * @returns {{edge: boolean, why: string|null}}
 */
export function edgeOf({ ev, ratio, n } = {}) {
  const reasons = [];
  const p = ev?.point;
  const lo = ev?.low;
  const hi = ev?.high;
  const straddles = isNum(lo) && isNum(hi) && lo < 0 && hi > 0;
  if (straddles && isNum(p)) {
    reasons.push(`期望 ${Math.round(p * 100) / 100} R，但区间从 ${Math.round(lo * 100) / 100} 到 ${Math.round(hi * 100) / 100}，正负都说得通`);
  } else if (!isNum(lo) && isNum(p) && Math.abs(p) < 0.1) {
    // 没有区间时才退回绝对值口径：这是数据不全时的兜底，不是首选
    reasons.push(`期望只有 ${p > 0 ? '+' : ''}${Math.round(p * 100) / 100} R，离改判线不到 0.1 R`);
  }
  if (isNum(ratio) && Math.abs(ratio - 1) < 0.1) reasons.push(`赔率 ${Math.round(ratio * 100) / 100} 倍，离 1 倍不到 0.1`);
  if (isNum(n) && n >= MIN_TREE_N && n - MIN_TREE_N < 4) reasons.push(`样本 ${n} 次，只比门槛多 ${n - MIN_TREE_N} 个`);
  return { edge: reasons.length > 0, why: reasons.length ? reasons.join('；') : null };
}
export function stanceOf(input = {}) {
  const { held, close, exit, hold, plan, ev, tree, limit, regimeVeto, riskVeto, consensusGap, consensusCut, financeBlock, moodWeak, supplyHit, ratingHit, boughtToday } = input;
  /**
   * 结论工厂，顺手补上 T+1。
   *
   * 为什么必须在这里补：A 股 T+1，今天买的今天卖不了。原来的结论完全不看这件事，
   * 于是「今天买、今天该减半」会被写成一条执行不了的指令 —— 用户照着做也做不了，
   * 而界面上看不出这是不可能的。
   *
   * 处理方式：**不改动作，只补一句能不能执行**。该减还是减（那是明天开盘要做的事），
   * 但必须写清「今天动不了」。把动作直接改成「持有」是错的：那是把约束当成了结论，
   * 用户明天就会少做一次该做的减仓。
   */
  const make = (side, key, note) => (boughtToday && (side === 'trim' || side === 'exit')
    ? { side, key, note: `${note}。注意：这笔是今天买的，T+1 今天卖不了，明天开盘按同样条件处理`, t1: true }
    : { side, key, note });

  if (!tree?.ok) {
    return make('wait', 'wait-sample', '这只票的历史窗口里凑不出足够的非重叠样本，这一档给不出可靠的频率，先不动');
  }
  if (!isNum(ev?.beWin)) {
    return make('wait', 'wait-barrier', '算不出上方空间与下方风险的距离，赔率无从谈起，先不按这套结论操作');
  }

  if (held) {
    if (isNum(exit?.stop) && isNum(close) && close < exit.stop) {
      return make('exit', 'exit-stop', '收盘已经跌破止损位，按纪律先离场，等它重新站回来再谈');
    }
    if (hold?.state === 'trim') {
      return make('trim', 'trim-trail', '这笔是浮盈，但收盘跌破了十天平均成本，按移动止盈先减一半');
    }
    if (isNum(ev.point) && ev.point <= 0) {
      return make('trim', 'trim-ev', '上方的空间不足以补偿下方的风险，先把仓位降下来，把风险预算腾出来');
    }
    // 事件风险否决：只压「加」，不压「减」。公告里的立案调查这类事说明的是「事情」而不是
    // 「价格」—— 价格再好也不该在这种时候往上加；要不要减由上面的止损与赔率决定，这里不插手。
    if (riskVeto) {
      return make('hold', 'hold-risk-event', '最近公告里有立案调查这类硬风险，这种时候不加仓；已有仓位按原计划管，等事情落定');
    }
    // 财务层判「不行」（两条以上报表硬伤）：同样只压「加」。
    // 排在事件之后：事件是「眼前有件事」，财务是「这门生意本身有硬伤」——
    // 先说更急的那条；但两条都指向同一个动作，别往上加。已经持有的仓位要不要减，
    // 仍由止损与赔率决定：财务变坏不等于今天该卖。
    if (financeBlock) {
      return make('hold', 'hold-finance', '财务层判了「不行」：报表有两处以上硬伤，这种时候不加仓；要不要减仍按止损与赔率');
    }
    // 全市场跌停家数远超涨停：整片在跌的日子不加仓。
    // 只压「加」，不压「减」—— 已经持有的人该不该走由止损与赔率决定，情绪差不构成卖出的理由
    if (moodWeak) {
      return make('hold', 'hold-mood', '今天全市场跌停家数远超涨停家数（见【大盘环境】），这种日子不加仓；要减仍然按止损与赔率');
    }
    // 供应面：解禁与减持在即（见【供应面与卖方】）。只压「加」—— 供给变多不代表今天就该走，
    // 该不该走仍由止损与赔率决定
    if (supplyHit) {
      return make('hold', 'hold-supply', '最近有解禁或减持的公告（见【供应面与卖方】）：供给要变多，这个时候不加仓；要减仍然按止损与赔率');
    }
    if (ratingHit) {
      return make('hold', 'hold-rating', '最近有券商给出减持／卖出评级（见【供应面与卖方】）：卖方自己在看空，这个时候不加仓；要减仍然按止损与赔率');
    }
    if (plan?.ok && isNum(ev.point) && ev.point > 0 && isNum(ev.low) && ev.low > 0 && !regimeVeto) {
      return make('add', 'add-ok', '四条门槛都成立，而且按当前赔率算出来的优势连区间下沿都为正，可以补一档');
    }
    if (regimeVeto) {
      return make('hold', 'hold-regime', '这套赔率在历史上是正的，但当前这个大盘档位下它变成负的；大盘没转好之前不加，按原仓位拿着');
    }
    if (plan?.ok && isNum(ev.point) && ev.point > 0) {
      return make('hold', 'hold-add-thin', '四条门槛成立，但优势的区间下沿还是负的，先按原仓位拿着，等它再确认一步');
    }
    return make('hold', 'hold', '两边都不占优，拿着不动，让价格自己选方向，出手要有理由');
  }

  if (limit?.closedAtDown) {
    return make('wait', 'wait-limit', '今天封在跌停，想买也买不进，而且这种时候接刀的风险最大，等能正常成交再说');
  }
  const downPct = isNum(close) && isNum(tree.downPrice) && close > 0
    ? ((close - tree.downPrice) / close) * 100 : null;
  if (isNum(downPct) && downPct < MIN_RISK_PCT) {
    return make('wait', 'wait-risk', '止损位离现价太近，正常的一天波动就会把你打出去，这个位置不值得动手');
  }
  if (isNum(ev.point) && ev.point <= 0) {
    return make('wait', 'wait-ev', '按当前赔率，先破下方的损失大过先破上方的收益，算不过账，先不买');
  }
  if (regimeVeto) {
    return make('wait', 'wait-regime', '这套赔率在历史上是正的，但当前这个大盘档位下它变成负的；大盘没转好之前不动手');
  }
  // 建仓这一侧同理：硬风险事件压在最后一道门前。
  // 放在 regimeVeto 之后、build 之前：大盘那一条更早触发时，说的其实是同一件事「先别动」，
  // 但理由不同，先命中的那条就是更该说的那条。
  if (riskVeto) {
    return make('wait', 'wait-risk-event', '最近公告里有立案调查这类硬风险，赔率再好也先不动手，等事情落定');
  }
  // 财务层判「不行」：报表有两处以上硬伤。这条与「价格算不过账」完全不同 ——
  // 它说的是「这门生意本身不该用『买』这个动作」，所以即使赔率漂亮也先不动手。
  // 排在事件之后：事件是眼前的，财务是长期的；先说更急的那条。
  if (financeBlock) {
    return make('wait', 'wait-finance', '财务层判了「不行」：报表有两处以上硬伤（现金流、留存收益、杠杆里至少两条），赔率再好也不该用「买」这个动作');
  }
  if (isNum(ev.low) && ev.low <= 0) {
    return make('build-trial', 'build-thin', '优势的方向是正的，但区间下沿还没过盈亏平衡，只能用小仓位试，不能用标准仓');
  }
  // 一致预期看不到上行空间：标准仓降成试仓（不是否决）。
  // 只降这一档，不再往下压 —— 目标价是 12 个月的软证据，它没有资格把结论压成「不买」。
  if (isNum(consensusGap) && consensusGap <= 0) {
    return make('build-trial', 'build-consensus', '价格上的赔率够了，但机构一致目标价还在现价下面：买方的定价依据不支持现在这个位置，先小仓试');
  }
  // 供应面：解禁与减持在即。方向明确（筹码要变多）但强度不定，所以只降一档，不否决。
  if (supplyHit) {
    return make('build-trial', 'build-supply', '价格上的赔率够了，但最近有解禁或减持的公告（见【供应面与卖方】）：供给要变多，先小仓试，不要一次建到标准仓');
  }
  // 卖方看空：有券商给减持／卖出评级。与「目标价下修」同一档位 —— 都是情报不支持标准仓
  if (ratingHit) {
    return make('build-trial', 'build-rating', '价格上的赔率够了，但最近有券商给出减持／卖出评级（见【供应面与卖方】）：卖方自己在看空，先小仓试');
  }
  // 全市场跌停家数远超涨停：只把标准仓降成试仓，不压成「不买」。
  // 理由同上 —— 情绪是一天的状态，它可以让你小一点，但不该替你决定「不做这笔生意」
  if (moodWeak) {
    return make('build-trial', 'build-mood', '价格上的赔率够了，但今天全市场跌停家数远超涨停家数（见【大盘环境】）：这种日子只配小仓试，不要一次建到标准仓');
  }
  // 最新一份研报把目标价大幅下调：预期在下修，方向上不利于现在建仓。
  // 只降一档，与「共识低于现价」同一档位 —— 两者都是「赔率够了但情报不支持标准仓」
  if (isNum(consensusCut) && consensusCut <= 0) {
    return make('build-trial', 'build-consensus-cut', '价格上的赔率够了，但最近一份研报把目标价下调了一成以上：卖方在下修预期，先小仓试，不要一次建到标准仓');
  }
  return make('build', 'build', '赔率与频率合起来是正的，而且区间下沿也过了盈亏平衡，可以分批建仓');
}

/**
 * 大盘分档该给仓位打几折。
 *
 * 用「这一档的期望 ÷ 全样本期望」当缩放系数：期望是每做一次的平均 R，
 * 它减半就等于这套赔率在当下的含金量减半，仓位跟着减半是同一件事的两种说法。
 *
 * 三条限制都是刻意的：
 * ① 只缩不放（上限 1）。大盘好一点不等于可以超配 —— 那属于杠杆决策，不在这套方法里。
 * ② 下限 0.5。要缩到一半以下，说明这一档的期望已经接近零，那时该走 `wait-regime`
 *    那条路（结论本身降一档），而不是给一个「很小的仓位」让人去试。
 * ③ 只在建仓那一侧生效。已持仓的加仓有自己的四条门槛，再叠一层折扣，
 *    用户看到的就是「门槛说可以、仓位说不行」，两句话打架。
 *
 * @param {object} input { held, usable, evPoint, evRegimePoint }
 * @returns {number|null} 缩放系数；不该用时返回 null（调用方据此不写这一行）
 */
export function regimeSizeScale({ held, usable, evPoint, evRegimePoint } = {}) {
  if (held) return null;
  if (!usable) return null;
  if (!isNum(evPoint) || evPoint <= 0) return null;
  if (!isNum(evRegimePoint) || evRegimePoint <= 0) return null;
  const r = evRegimePoint / evPoint;
  return Math.round(Math.min(1, Math.max(0.5, r)) * 100) / 100;
}

/**
 * 今日决策的总装。
 *
 * @param {object} input
 *   candles       个股日线（升序）
 *   indexCandles  指数日线（升序），没有就不做大盘分档
 *   close/atr/levels/exit/hold/plan/position/limit  analysis.js 已经算好的零件
 * @returns {object|null} 数据不够算出边界时返回 null（界面显示「算不出来」）
 */
export function buildDecision(input = {}) {
  const { candles, indexCandles, close, atr, levels, exit, hold, plan, limit, position, riskVeto, horizon, consensusGap, consensusCut, financeBlock, moodWeak, supplyHit, ratingHit, today } = input;
  if (!Array.isArray(candles) || candles.length < MIN_TREE_N + 2 || !isNum(close) || close <= 0) return null;

  const B = barriers({ close, atr, levels, exit });
  if (!B.up || !B.down) return null;
  const upPct = ((B.up.price - close) / close) * 100;
  const downPct = ((close - B.down.price) / close) * 100;
  if (!(upPct > 0) || !(downPct > 0)) return null;
  const ratio = upPct / downPct;

  // 大盘分档：与 baserates 的 regimeStats 同一口径（指数在近 60 日区间 ≤30% 记为弱）
  const idx = Array.isArray(indexCandles) && indexCandles.length >= 61
    ? alignIndex(candles, indexCandles)
    : null;
  const regimeAt = idx
    ? idx.map((x) => (x && isNum(x.pos) ? (x.pos <= REG_INDEX_POS ? 'weak' : 'calm') : null))
    : null;
  const nowRegime = regimeAt ? regimeAt[candles.length - 1] ?? null : null;
  // 相对大盘强度（只用于弱档内的分层观察，不参与动作）
  const rsAt = Array.isArray(indexCandles) && indexCandles.length >= 21
    ? relativeStrengthAt(candles, indexCandles)
    : null;

  // 预热：MA20 与一个 60 日位置都要有，否则起点那几根的距离没有可比性
  const from = 20;
  const ctx = { candles, from, upPct, downPct, ratio, regimeAt, rsAt, barriers: B };
  const trees = DECISION_HORIZONS.map((h) => treeAt(ctx, h));
  // 用户选的档位（界面上的持有期切换）：只影响「用哪一档当结论」，不影响三档各自的算法
  const askedHorizon = DECISION_HORIZONS.includes(horizon) ? horizon : null;
  const primary = pickPrimary(trees, askedHorizon);

  // 结论用全样本算：大盘分档那一半的样本通常只有十几二十个，用它定结论等于让噪声定结论。
  // 分档的作用只保留一个方向 —— 它可以把结论**降一档**，不能把它抬高。
  // 这条不对称是刻意的：小样本没有资格说服你动手，但有资格劝你住手。
  const held = Boolean(position?.held);
  /**
   * 今天买的？
   *
   * todayBuy 在配置里既可能是 true（老数据），也可能是一个 YYYY-MM-DD（用户勾选时写入）。
   * 两种都要认，否则老配置里的「今天买」会被当成「不是今天」。
   */
  const boughtToday = Boolean(held) && (position?.todayBuy === true
    || (typeof position?.todayBuy === 'string' && typeof today === 'string' && position.todayBuy === today));

  /**
   * 每一档持有期各算一遍结论。
   *
   * 为什么要每档都算：用户原话「不灵活」。同一只票，5 日档算不过账、20 日档划算，
   * 是常事（短线被止损距离吃掉、波段被上方空间救回来）。只给 10 日一个结论，
   * 做短线的人看到的就是一个不对他说话的结论。
   *
   * 具体到规则：三档共用同一组边界（上沿/下沿都是价，不随持有期变），
   * 所以差别全在频率上 —— 期望、平衡胜率、以及大盘分档的否决，都按各自那一棵树算。
   */
  const byHorizon = trees.map((t) => {
    const evH = expectedValue(t, ratio);
    const bucketH = nowRegime ? t.byRegime?.[nowRegime] : null;
    const usableH = Boolean(bucketH && bucketH.n >= MIN_REGIME_N);
    const evRegimeH = usableH
      ? expectedValue(bucketH, ratio)
      : { point: null, low: null, high: null, beWin: ratio > 0 ? 100 / (1 + ratio) : null };
    const vetoH = Boolean(usableH && isNum(evRegimeH.point) && evRegimeH.point < 0
      && isNum(evH.point) && evH.point > 0);
    const stanceH = stanceOf({ held, close, exit, hold, plan, ev: evH, tree: t, limit, regimeVeto: vetoH, riskVeto, consensusGap, consensusCut, financeBlock, moodWeak, supplyHit, ratingHit, boughtToday });
    const scaleH = regimeSizeScale({ held, usable: usableH, evPoint: evH.point, evRegimePoint: evRegimeH.point });
    const ratioH = (!held && usableH && isNum(evH.point) && evH.point > 0 && isNum(evRegimeH.point) && evRegimeH.point > 0)
      ? Math.round((evRegimeH.point / evH.point) * 100) / 100
      : null;
    return {
      horizon: t.horizon,
      ok: t.ok,
      n: t.n,
      evH,
      evRegimeH,
      usableH,
      bucketH,
      vetoH,
      stanceH,
      scaleH,
      ratioH,
    };
  });

  const pmain = byHorizon.find((x) => x.horizon === primary?.horizon)
    ?? byHorizon.find((x) => x.ok) ?? byHorizon[0];
  const bucket = pmain.bucketH;
  const regimeUsable = pmain.usableH;
  const ev = pmain.evH;
  const evRegime = pmain.evRegimeH;
  const regimeVeto = pmain.vetoH;
  const stance = pmain.stanceH;

  /**
   * 今天要盯的价：三条线 + 一个入场条件。
   * 为什么必须是价而不是「信号」：用户原话「这信号是什么？能不能明示？」——
   * 一条没有数字的信号等于没给。
   */
  const watch = [
    { id: B.down.id, role: 'stop', price: B.down.price, note: '跌破就按纪律走完，这是纪律线（不是改口线）' },
    { id: B.up.id, role: 'target', price: B.up.price, note: '碰到先按止盈处理，不要在这里加' },
  ];
  if (plan?.addZone) {
    watch.push({ id: plan.addZoneId ?? 'K.entry', role: 'add', price: plan.addZone, note: '真的跌到这里再看四条门槛，不要提前挂单' });
  }
  // 二十天线只在上方目标不是它自己的时候才单列：上沿本来就是它时，多一行会让人以为
  // 「碰到 8.35 要止盈」和「收回 8.35 才算修回来」是两个价位
  const ma20 = (levels?.items ?? []).find((x) => /\.ma20$/.test(x.id));
  if (ma20 && ma20.id !== B.up.id && ma20.id !== B.down.id) {
    watch.push({ id: ma20.id, role: 'line', price: ma20.price, note: '收回这条线之上，才算把破位修回来' });
  }

  // 本金口径：单笔只肯亏 1% 时，这个风险百分比对应多少仓位。没有本金数据也能用
  // 本金口径：单笔只肯亏 1% 时，这个风险百分比对应多少仓位。没有本金数据也能用
  const maxPositionPct = downPct > 0 ? (RISK_BUDGET_PCT / downPct) * 100 : null;
  const basePositionPct = isNum(maxPositionPct) ? Math.round(maxPositionPct * 10) / 10 : null;
  // 大盘折扣：分档样本够用时，按「这一档的期望 ÷ 全样本期望」缩仓。
  // 界面上只给折后那一个数字，折扣的来源单独一行解释 —— 两个数字并排，用户不知道该听哪个。
  const regimeScale = regimeSizeScale({
    held,
    usable: regimeUsable,
    evPoint: ev.point,
    evRegimePoint: evRegime.point,
  });
  const maxPositionPct2 = isNum(regimeScale) && isNum(basePositionPct)
    ? Math.round(basePositionPct * regimeScale * 10) / 10
    : basePositionPct;
  // 真实期望比单独存：撞到 0.5 的下限时，折扣是 0.5，但真实比可能低到 0.31。
  // 把 0.5 当成「实测比例」写进文案就是一句假话 —— 那两个数必须分开。
  const regimeRatio = (!held && regimeUsable && isNum(ev.point) && ev.point > 0 && isNum(evRegime.point) && evRegime.point > 0)
    ? Math.round((evRegime.point / ev.point) * 100) / 100
    : null;

  return {
    ok: true,
    close,
    atr,
    from: candles[0]?.date ?? null,
    to: candles.at(-1)?.date ?? null,
    bars: candles.length,
    horizons: DECISION_HORIZONS,
    primaryHorizon: primary?.horizon ?? null,
    // 本次「采用」的那一档是用户选的还是默认的：文案据此说「你选的这一档」还是「默认这一档」
    horizonPicked: Boolean(askedHorizon && primary?.horizon === askedHorizon),
    // 这个结论是不是站在边缘上：边缘时措辞要更谨慎，不能说成「明显该买」
    edge: edgeOf({ ev, ratio, n: pmain?.n ?? tree?.n, stance }),
    // 每档各一条结论：界面切到哪一档，就该看哪一档的结论，而不是永远看 10 日那一档
    byHorizon: byHorizon.map((x) => ({
      horizon: x.horizon,
      ok: x.ok,
      n: x.n,
      isPrimary: x.horizon === primary?.horizon,
      stance: x.stanceH,
      ev: {
        point: isNum(x.evH.point) ? Math.round(x.evH.point * 100) / 100 : null,
        low: isNum(x.evH.low) ? Math.round(x.evH.low * 100) / 100 : null,
        high: isNum(x.evH.high) ? Math.round(x.evH.high * 100) / 100 : null,
        beWin: isNum(x.evH.beWin) ? Math.round(x.evH.beWin * 10) / 10 : null,
      },
      regimeScale: x.scaleH,
      regimeVeto: x.vetoH,
      regimeN: x.usableH ? x.bucketH.n : 0,
    })),
    up: { ...B.up, pct: round2(upPct), atrMult: isNum(atr) && atr > 0 ? Math.round((B.up.price - close) / atr * 100) / 100 : null },
    down: { ...B.down, pct: round2(downPct), atrMult: isNum(atr) && atr > 0 ? Math.round((close - B.down.price) / atr * 100) / 100 : null },
    ratio: round2(ratio),
    /**
     * T+1 约束。
     *
     * blocked=true 表示「结论要卖，但今天卖不了」。界面据此在结论旁边写一句，
     * 事实表据此单独印一行让模型必须提 —— 不印的话模型会照着 stance 写
     * 「今天减半」，而那是一条执行不了的指令。
     */
    t1: boughtToday
      ? { blocked: (stance?.side === 'trim' || stance?.side === 'exit'), boughtAt: typeof position?.todayBuy === 'string' ? position.todayBuy : today ?? null }
      : null,
    // 采样起点：入场价阶梯等下游要复用同一个起点，否则同一件事会出现两个数
    fromSample: from,
    ev: {
      ...ev,
      point: isNum(ev.point) ? Math.round(ev.point * 100) / 100 : null,
      low: isNum(ev.low) ? Math.round(ev.low * 100) / 100 : null,
      high: isNum(ev.high) ? Math.round(ev.high * 100) / 100 : null,
      beWin: isNum(ev.beWin) ? Math.round(ev.beWin * 10) / 10 : null,
    },
    regime: {
      usable: regimeUsable,
      now: nowRegime,
      label: nowRegime === 'weak' ? '大盘弱档' : nowRegime === 'calm' ? '大盘不弱档' : null,
      pos: REG_INDEX_POS,
      veto: regimeVeto,
      n: regimeUsable ? bucket.n : 0,
      pUp: regimeUsable ? bucket.pUp : null,
      pDown: regimeUsable ? bucket.pDown : null,
      pFlat: regimeUsable ? bucket.pFlat : null,
      ciUp: regimeUsable ? bucket.ciUp : null,
      meanR: regimeUsable ? bucket.meanR : null,
      winShare: regimeUsable ? bucket.winShare : null,
    },
    trees: trees.map((t) => ({
      horizon: t.horizon,
      ok: t.ok,
      n: t.n,
      pUp: t.pUp,
      pDown: t.pDown,
      pFlat: t.pFlat,
      both: t.both,
      ciUp: t.ciUp,
      ciDown: t.ciDown,
      meanR: t.meanR,
      ciR: t.ciR,
      winShare: t.winShare,
      upHoldPct: t.upHoldPct,
      downHoldPct: t.downHoldPct,
      downWorseMedian: t.downWorseMedian,
      downWorseWorst: t.downWorseWorst,
      medianUpDays: t.medianUpDays,
      medianDownDays: t.medianDownDays,
      medianFlatRet: t.medianFlatRet,
      // 路上最深回撤与「多数第几天到」：投影漏了它们，界面就只能显示「—」
      maeUpMedian: t.maeUpMedian,
      maeUpWorst: t.maeUpWorst,
      maeDownMedian: t.maeDownMedian,
      maeDownWorst: t.maeDownWorst,
      maeFlatMedian: t.maeFlatMedian,
      maeFlatWorst: t.maeFlatWorst,
      upDaysP75: t.upDaysP75,
      downDaysP75: t.downDaysP75,
      byRegime: {
        weak: { n: t.byRegime.weak.n, pUp: t.byRegime.weak.pUp, pDown: t.byRegime.weak.pDown, pFlat: t.byRegime.weak.pFlat, ciUp: t.byRegime.weak.ciUp, meanR: t.byRegime.weak.meanR },
        calm: { n: t.byRegime.calm.n, pUp: t.byRegime.calm.pUp, pDown: t.byRegime.calm.pDown, pFlat: t.byRegime.calm.pFlat, ciUp: t.byRegime.calm.ciUp, meanR: t.byRegime.calm.meanR },
      },
    })),
    stance,
    watch,
    sizing: {
      riskBudgetPct: RISK_BUDGET_PCT,
      riskPct: round2(downPct),
      // maxPositionPct 是「今天该按几成仓做」的那一个数字（已含大盘折扣）；
      // basePositionPct 是没折扣前的算式结果，只用于解释折扣，不用于指导操作
      maxPositionPct: maxPositionPct2,
      basePositionPct,
      regimeScale,
      regimeRatio,
      regimeCapped: isNum(regimeRatio) && isNum(regimeScale) && regimeRatio < regimeScale - 0.02,
      regimeN: regimeScale === null ? null : (bucket?.n ?? null),
      regimeLabel: regimeScale === null ? null : (nowRegime === 'weak' ? '大盘弱档' : '大盘不弱档'),
    },
  };
}





