/**
 * 照着做十次会怎样：把概率换成「赚几次、亏几次、最坏连亏几次」。
 *
 * 为什么要有这一层。概率图已经给了「先碰到上方 49.4%、先碰到下方 36.4%、两边都没碰 14.3%」，
 * 期望值也给了「+0.01 R」。但这两个数都不回答用户真正问的那句「每种情况的概率是多少，
 * 我照它做会怎样」—— 因为 R 与百分比对没做过几百笔的人是没有体感的。
 * 「十次里大概五次赚、四次亏、一次白跑，最坏可能连亏三次」才是体感。
 *
 * 三条纪律：
 * ① 口径必须与事实表里那个 EV 一致：赢 = 上方距离 / 下方距离（就是赔率 ratio），
 *    输 = 1 R，两边都没碰按 0 算。三者相加就是期望值，不能另造一套更乐观的假设。
 * ② 必须写出假设：碰到上边界就走、碰到下边界就认错、都没碰按到期平仓。
 *    不写假设的「十次赚几次」是算命。
 * ③ 必须说清「这十次不是十只票」：同一只票反复做，事件之间高度相关，
 *    真实的连亏会比独立假设更集中。不说这句，用户会把 54% 当成保证。
 */

/** 十次：凑整好读，也是人能数得过来的次数。二十次没有更准，只会更难对账 */
export const TRIALS = 10;

/** 概率转成「十次里几次」，四舍五入到整数；返回的整数可能加起来是 9 或 11，故同时给百分比 */
const hits = (p) => Math.round((Number(p) / 100) * TRIALS);

/**
 * 在 n 次独立试验里，「至少出现一次 k 连亏」的概率。
 *
 * 为什么不直接给 p^k：那是「某指定的 k 次都亏」的概率，用户关心的是「这十次里会不会遇到」。
 * 用标准递推算「一次 k 连亏都不出现」的概率，再用 1 减：
 *   g[i] = Σ_{j=0}^{k-1} p^j (1-p) g[i-j-1]
 * 含义是「最后一段恰好是 j 次亏损后接一次不亏，之前也没有出现过 k 连亏」。
 * 不用近似公式 —— 小 n 上近似偏差不小，而这个数会被用户拿去决定「要不要留出现金」。
 *
 * @param {number} p 单次亏的概率（0~1）
 * @param {number} k 连亏次数
 * @param {number} n 总次数
 * @returns {number} 0~1
 */
export function streakProb(p, k, n = TRIALS) {
  if (!(p > 0) || !(k > 0) || !(n > 0)) return 0;
  if (p >= 1) return n >= k ? 1 : 0;
  if (k > n) return 0;
  // g[i]：前 i 次里**没有**出现过 k 连亏的概率。
  // 按「最后一次不亏之后，尾巴上有 j 次亏损」分类（j 只能取 0..k-1），
  // 再单独加上「从头到尾全是亏损」这一种（只在 i < k 时可能）。
  const g = new Array(n + 1).fill(1);
  for (let i = 1; i <= n; i += 1) {
    let sum = i < k ? p ** i : 0;
    for (let j = 0; j <= Math.min(k - 1, i - 1); j += 1) {
      sum += (1 - p) * (p ** j) * g[i - 1 - j];
    }
    g[i] = sum;
  }
  return Math.min(1, Math.max(0, 1 - g[n]));
}

/**
 * 算「照着做十次」的结果。
 *
 * @param {object} input
 * @param {object} input.tree 当前档的频率统计（pUp / pDown / pFlat）
 * @param {object} [input.sizing] 仓位层（riskBudgetPct：单笔肯亏总资金的百分比）
 * @param {number} [input.ratio] 赔率（上方距离 / 下方距离）
 * @param {number} [input.evPoint] 事实表里那个期望值（R，按真实路径统计）；不传时退回计划口径
 * @param {string} [input.side] 动作那一侧；`wait` 时没有可执行的交易，返回 null
 * @returns {{trials:number, pWin:number, pLose:number, pFlat:number,
 *   nWin:number, nLose:number, nFlat:number, winR:number, loseR:number,
 *   evR:number, planEvR:number, totalR:number, planTotalR:number,
 *   riskPct:number|null, totalPct:number|null,
 *   maxLoseStreak:number, streakPct:number, worstR:number, bestR:number}|null}
 */
export function outcomeStats(input = {}) {
  const { tree, sizing, ratio, side } = input;
  const pWin = Number(tree?.pUp);
  const pLose = Number(tree?.pDown);
  const pFlat = Number.isFinite(Number(tree?.pFlat))
    ? Number(tree.pFlat)
    : Math.max(0, 100 - (Number.isFinite(pWin) ? pWin : 0) - (Number.isFinite(pLose) ? pLose : 0));
  if (!Number.isFinite(pWin) || !Number.isFinite(pLose)) return null;
  // 空仓「等」的时候没有交易可模拟：给一个「照它做十次」的数等于鼓励他去做
  if (side === 'wait') return null;
  const r = Number(ratio);
  const winR = Number.isFinite(r) && r > 0 ? r : 1;
  /*
   * 两套口径同时算，因为它们的差本身就是一条信息。
   *
   * 计划口径（planEvR）：赢 +赔率 R、输 −1 R、白跑 0 —— 这是「你严格照计划在边界上成交」的算法。
   * 历史口径（evR）：事实表里那个期望值，按真实路径统计 —— 没碰边界时到期平仓通常略亏，
   *   破位时也可能亏过 1 R，所以它比计划口径悲观。
   *
   * 合计**必须用历史口径**：否则同一屏上会出现「期望 +0.03 R」与「十次合计 +0.55 R」两个 R，
   * 而后者是前者的三倍多 —— 用户会以为其中一个是错的。
   */
  const planEvR = (pWin / 100) * winR - pLose / 100;
  const evR = Number.isFinite(Number(input.evPoint)) ? Number(input.evPoint) : planEvR;
  const totalR = evR * TRIALS;
  const riskPct = Number.isFinite(Number(sizing?.riskBudgetPct)) ? Number(sizing.riskBudgetPct) : null;

  /*
   * 连亏：报「十次里有机会碰到」的那一档，而不是理论最长。
   *
   * 取「概率 ≥ 5%」的最大 k：十次里碰到它的机会超过二十分之一，属于要提前把钱留好的范围。
   * 理论上「连亏 10 次」也有概率（0.36^10 ≈ 0.00005%），但那个数对决策没有意义 ——
   * 没有人会因为万分之零点五去改变仓位，而「连亏 4 次 8.4%」会。
   */
  let maxLoseStreak = 2;
  let streakPct = Math.round(streakProb(pLose / 100, 2, TRIALS) * 1000) / 10;
  for (let k = 3; k <= TRIALS; k += 1) {
    const pr = streakProb(pLose / 100, k, TRIALS) * 100;
    if (pr < 5) break;
    maxLoseStreak = k;
    streakPct = Math.round(pr * 10) / 10;
  }

  return {
    trials: TRIALS,
    pWin,
    pLose,
    pFlat: Math.round(pFlat * 10) / 10,
    nWin: hits(pWin),
    nLose: hits(pLose),
    nFlat: hits(pFlat),
    winR: Math.round(winR * 100) / 100,
    loseR: 1,
    evR: Math.round(evR * 1000) / 1000,
    planEvR: Math.round(planEvR * 1000) / 1000,
    totalR: Math.round(totalR * 100) / 100,
    planTotalR: Math.round(planEvR * TRIALS * 100) / 100,
    riskPct,
    totalPct: riskPct === null ? null : Math.round(totalR * riskPct * 100) / 100,
    maxLoseStreak,
    streakPct,
    worstR: -TRIALS,
    bestR: Math.round(TRIALS * winR * 100) / 100,
  };
}

/**
 * 一句话总结，事实表、界面、文案三处共用。
 *
 * @param {object|null} o `outcomeStats` 的返回
 * @returns {string|null}
 */
export function outcomeLine(o) {
  if (!o) return null;
  const money = Number.isFinite(o.totalPct)
    ? `；按单笔亏 ${o.riskPct}% 总资金算，十次合起来约 ${o.totalPct > 0 ? '+' : ''}${o.totalPct}%`
    : '';
  const streak = o.maxLoseStreak
    ? `；最坏要能扛住连亏 ${o.maxLoseStreak} 次（概率 ${o.streakPct}%）`
    : '';
  return `十次里大约 ${o.nWin} 次赚 ${o.winR} R、${o.nLose} 次亏 1 R、${o.nFlat} 次白跑；`
    + `合计按每次 ${o.evR > 0 ? '+' : ''}${o.evR} R 算约 ${o.totalR > 0 ? '+' : ''}${o.totalR} R${money}${streak}`;
}
