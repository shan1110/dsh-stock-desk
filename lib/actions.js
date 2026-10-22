/**
 * 加仓与减仓的**后果**：不是「该不该」，而是「照这么做，钱会发生什么变化」。
 *
 * 问题的来源是用户那句「如果这么操作会有什么情况？每种情况的概率？」。
 * 之前这一屏只回答了「加仓要过四条门槛」（§47）与「跌破 MA10 减半」（§49），
 * 但从头到尾没有一个数字说明：加了之后成本摊到哪、那一天止损会亏多少、
 * 减掉的那部分放弃了多少期望收益。决策层说「先减一半」，用户手上却没有这一句的代价。
 *
 * 四条口径上的选择，每条都写清为什么：
 *
 * 1. **金额一律按用户自己填的股数算**，不假设总资金。持仓份额是唯一已知的仓位信息；
 *    用「总资金的 X%」推出来的股数会引入一个用户没填过的数，读者无从核对我怎么算的。
 * 2. **加仓固定加「现有股数的一半」，并向下取到 100 股整手**。理由是常见做法就那么几档，
 *    与其让用户自己想「加多少」，不如给一个具体数并说明这是哪一档。
 * 3. **减仓固定减「现有股数的一半」**（同样取整手）。这正是决策层「先减一半」那句话的量，
 *    两者必须是同一个数，否则正文说减半、数字按四分之一算，等于没算。
 * 4. **期望值沿用上面三支树的每股期望（R 计）**，不重新采样。同一屏两次采样会得出
 *    两个不同的期望值 —— 那是本项目反复修过的自相矛盾（§48）。
 */

/** 向下取到 100 股整手；不足一手返回 0 */
const toLot = (n) => (Number.isFinite(n) && n > 0 ? Math.floor(n / 100) * 100 : 0);

/** 钱保留两位，正负号由调用方决定怎么念 */
const yuan = (x) => Math.round(x * 100) / 100;

/**
 * 算出加仓与减仓两个动作的后果。
 *
 * @param {object} p
 * @param {number} p.close 现价
 * @param {number} p.cost 持仓成本价
 * @param {number} p.shares 持有股数
 * @param {number} p.addPx 加仓价（通常是加仓触发价 K.entry）
 * @param {number} p.stop 止损价
 * @param {number} p.target 上方目标价
 * @param {object} p.tree 主持有期那一棵树（要用 pUp / pDown / pFlat）
 * @param {number} p.R 一个风险单位的金额（每股，= 现价 − 止损价）
 * @param {number} p.evR 上面算出的每股期望收益，单位为 R（与 DEC.ev 同一个数）
 * @returns {{add: object|null, trim: object|null}} 缺什么算什么，算不出的那半给 null
 */
export function actionConsequences(p = {}) {
  const { close, cost, shares, addPx, stop, target, tree, R, evR, planOk } = p;
  const out = { add: null, addBlocked: false, trim: null, out: null };
  const held = Number.isFinite(shares) && shares > 0;
  if (!held || !Number.isFinite(close) || close <= 0) return out;

  // 全卖：决策层判「清仓 / 跌破止损」时，这一条才是「照结论做」的那个动作。
  // 先算它，因为另外两条在清仓结论下都是矛盾的（清了还谈什么加）。
  if (Number.isFinite(cost) && cost > 0) {
    out.out = {
      shares,
      realized: yuan((close - cost) * shares),
      // 卖了之后若先到上方，这部分少赚多少；若先到下方，这部分少亏多少
      forgoUp: Number.isFinite(target) ? yuan((target - close) * shares) : null,
      savedDown: Number.isFinite(stop) ? yuan((close - stop) * shares) : null,
      evCost: Number.isFinite(evR) && Number.isFinite(R) ? yuan(-shares * evR * R) : null,
      pUp: Number.isFinite(tree?.pUp) ? tree.pUp : null,
      pDown: Number.isFinite(tree?.pDown) ? tree.pDown : null,
    };
  }

  // ---- 加仓：摊薄成本，同时放大止损那一天的亏损
  // 门槛没凑齐时不算：一边说「清仓」一边给出「加 500 股会怎样」，那是自相矛盾
  if (planOk === false) {
    out.addBlocked = true;
  } else if (Number.isFinite(addPx) && addPx > 0 && Number.isFinite(cost) && cost > 0 && Number.isFinite(stop)) {
    const addShares = Math.max(100, toLot(shares / 2));
    const newShares = shares + addShares;
    // 摊薄后的成本：加权平均。注意加仓价高于成本时它不是「摊薄」而是「抬高」，
    // 所以字段名用 newCost 而不是「摊薄后成本」，由调用方按方向决定怎么念
    const newCost = (cost * shares + addPx * addShares) / newShares;
    const lossBefore = (stop - cost) * shares;
    const lossAfter = (stop - cost) * shares + (stop - addPx) * addShares;
    out.add = {
      addPx,
      addShares,
      newShares,
      newCost: yuan(newCost),
      // 成本往下走为正（摊薄），往上走为负（抬高）
      costMove: yuan(cost - newCost),
      lossBefore: yuan(lossBefore),
      lossAfter: yuan(lossAfter),
      // 加仓那一部分在止损价上的亏损，就是「多亏」的部分
      extraLoss: yuan((stop - addPx) * addShares),
      // 概率不会因为加仓而变：这一段是提醒别把「加仓」当成提高胜率的手段
      pDown: Number.isFinite(tree?.pDown) ? tree.pDown : null,
      pUp: Number.isFinite(tree?.pUp) ? tree.pUp : null,
    };
  }

  // ---- 减仓：立刻兑现一部分，剩下那部分继续承担
  const trimShares = toLot(shares / 2);
  if (trimShares >= 100 && Number.isFinite(cost) && cost > 0) {
    const left = shares - trimShares;
    const realized = (close - cost) * trimShares;
    const leftLoss = Number.isFinite(stop) ? (stop - cost) * left : null;
    const forgoUp = Number.isFinite(target) ? (target - close) * trimShares : null;
    const savedDown = Number.isFinite(stop) ? (close - stop) * trimShares : null;
    // 减掉的股数放弃了「每股 evR×R 元」的期望收益 —— 与上面的 DEC.ev 同一个数，不重算
    const evCost = Number.isFinite(evR) && Number.isFinite(R) ? -trimShares * evR * R : null;
    out.trim = {
      trimShares,
      left,
      realized: yuan(realized),
      // 剩余仓位如果也按纪律在止损走掉，还要再亏多少（0 表示已经清空）
      leftLoss: Number.isFinite(leftLoss) ? yuan(leftLoss) : null,
      totalIfStopped: Number.isFinite(leftLoss) ? yuan(realized + leftLoss) : null,
      // 先到上方：这部分少赚多少；先到下方：这部分少亏多少
      forgoUp: Number.isFinite(forgoUp) ? yuan(forgoUp) : null,
      savedDown: Number.isFinite(savedDown) ? yuan(savedDown) : null,
      // 期望代价：正数=放弃了这么多期望收益，负数=躲掉了这么多期望亏损
      evCost: Number.isFinite(evCost) ? yuan(evCost) : null,
      pUp: Number.isFinite(tree?.pUp) ? tree.pUp : null,
      pDown: Number.isFinite(tree?.pDown) ? tree.pDown : null,
    };
  }
  return out;
}

