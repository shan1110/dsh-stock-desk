/**
 * 一致预期：把卖方给的目标价，变成一个能「降档」的独立证据。
 *
 * 为什么需要它：今天这套结论里的概率、期望、胜率，全都来自**价格自己的历史**。
 * 这类证据只有一个来源，于是「赔率够不够」这个问题永远由同一份数据回答 ——
 * 用户的原话「方法论有问题」，一部分指的就是这个：缺一个不同来源的证人。
 * 机构目标价恰好是另一种来源：它不看 K 线，看的是生意与盈利。
 *
 * 为什么只让它「降档」不「升档」：目标价是 12 个月的、可能过时、可能带立场，
 * 拿它去抬结论（「机构看到 50% 空间所以可以买」）是把软证据当硬证据。
 * 但它说「我算下来比你现在的价还低」时，这个方向的信息很硬 —— 那说明
 * 连最愿意讲故事的卖方都讲不出空间。所以它只做一件事：把标准仓降成试仓。
 *
 * 三条限制（都是刻意的）：
 * ① 只看「看不到上行空间」（gap ≤ 0）。看到 50% 空间不加仓、不升级 —— 那不在规则里。
 * ② 只压建仓那一步，不碰已持仓的加减仓：12 个月的目标价和这几天的赔率不是同一个问题。
 * ③ 样本少于 MIN_N 家、或最近一份报告超过 MAX_AGE_DAYS 天，一律不参与判断：
 *    一家券商的过期目标价不能改变结论。
 */

/** 至少几家机构给过目标价才算「一致预期」 */
export const MIN_N = 3;

/** 最近一份研究报告超过这么多天，就当作过期 */
export const MAX_AGE_DAYS = 120;

const isNum = (v) => Number.isFinite(v) && v !== null;

/**
 * 算共识目标价与现价的差距。
 *
 * 优先用「最近一次预期」（targetMedianRecent）：所有历史目标价的中位数会被
 * 一年前的乐观报告拖着，而最近一次更新才代表现在还在覆盖它的那些人的看法。
 *
 * @param {object} input
 * @param {object|null} input.reports 投研接口的研报段（没取到就是 null）
 * @param {number|null} input.close 现价
 * @param {string|null} input.baseDate 最后一根 K 线的日期（算「过期」用）
 * @returns {{gapPct:number, basis:string, target:number, n:number, latestDate:string|null,
 *   ageDays:number|null, stale:boolean, usable:boolean}|null} 拿不到目标价时返回 null
 */
export function consensusGap({ reports, close, baseDate } = {}) {
  if (!reports || !isNum(close) || close <= 0) return null;
  const recent = isNum(reports.targetMedianRecent) ? reports.targetMedianRecent : null;
  const median = isNum(reports.targetMedian) ? reports.targetMedian : null;
  const target = recent ?? median;
  if (!isNum(target) || target <= 0) return null;

  const n = isNum(reports.targetN) ? reports.targetN : (isNum(reports.n) ? reports.n : 0);
  const latestDate = reports.latest?.date ?? null;
  const baseMs = baseDate ? new Date(`${baseDate}T00:00:00Z`).getTime() : NaN;
  const tMs = latestDate ? new Date(`${latestDate}T00:00:00Z`).getTime() : NaN;
  const ageDays = Number.isFinite(baseMs) && Number.isFinite(tMs)
    ? Math.round((baseMs - tMs) / 86400000)
    : null;

  // 过期判断：算不出日期时按「过期」处理 —— 拿一份不知道多久以前的预期改变结论，
  // 比不改变结论更糟
  const stale = !Number.isFinite(ageDays) || ageDays > MAX_AGE_DAYS;
  const usable = !stale && n >= MIN_N;

  return {
    gapPct: Math.round(((target - close) / close) * 1000) / 10,
    basis: recent !== null ? 'recent' : 'median',
    target,
    n,
    latestDate,
    ageDays,
    stale,
    usable,
  };
}
