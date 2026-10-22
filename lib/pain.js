/**
 * 持有体验：不是「概率多少」，而是「中间那一段有多难受」。
 *
 * 为什么单独算。三种走法那一节给的是「先到下方 37.7%、亏 1R」，它回答「结局」；
 * 但人扛不住的是**过程**：那 1R 是第一天就亏到的，还是先赚 5% 再回头亏掉的？
 * 不止损的话最坏会掉到哪？摸到止盈了会不会又跌回来？
 *
 * 这些数引擎其实都算了（`upHoldPct` / `downWorseWorst` / `medianUpDays` / `medianFlatRet`），
 * 但它们原先分散在三种走法的长句里，读者得自己翻译成「我会是什么感受」。
 * 这一段只做翻译：把同一批数换成「最难受的时候亏多少、要等多久、摸到目标也可能白干」。
 *
 * 一条纪律：**不新采一次样、不加新假设**。所有数都来自当前这一档的统计，
 * 唯一的新运算是把「止损之后还往下 X%」换算成「从今天算起最深约 -Y%」（乘法，因为两段跌幅是叠乘的），
 * 以及按股数折成金额。
 */

/** 把「止损后再跌 w%」与「现价到止损 d%」合成「从今天算起最深约多少」 */
const deepestPct = (downPct, worsePct) => {
  const d = Math.abs(Number(downPct));
  const w = Math.abs(Number(worsePct));
  if (!Number.isFinite(d) || !Number.isFinite(w)) return null;
  return Math.round((1 - (1 - d / 100) * (1 - w / 100)) * 10000) / 100;
};

const yuan = (v) => Math.round(v * 100) / 100;

/**
 * 算「持有体验」的三段。
 *
 * @param {object} input
 * @param {number} input.close 现价
 * @param {number} input.upPct 现价到上方的百分比（正数）
 * @param {number} input.downPct 现价到下方的百分比（正数）
 * @param {number} [input.shares] 持有股数：没有就只给百分比，不给金额
 * @param {object} input.tree 当前这一档的统计
 * @returns {{items: object[], worstPct: number|null}|null}
 */
export function painExperience(input = {}) {
  const { close, upPct, downPct, shares, tree } = input;
  const px = Number(close);
  if (!Number.isFinite(px) || px <= 0) return null;
  if (!tree) return null;
  const n = Number(shares);
  const hasShares = Number.isFinite(n) && n > 0;
  const items = [];

  /*
   * ① 按纪律止损那一天：亏掉的是「一个风险单位」，金额由股数折出来。
   * 这是所有「如果这么操作会有什么情况」里最该先给的一条 —— 它是一次决策的最坏结果。
   */
  const stopLoss = Number.isFinite(Number(downPct)) ? (px * Math.abs(Number(downPct))) / 100 : null;
  if (Number.isFinite(stopLoss)) {
    items.push({
      key: 'PN.stop',
      text: `按纪律走的那一天：每股亏 ${stopLoss.toFixed(2)} 元（${Math.abs(Number(downPct)).toFixed(2)}%）`
        + `${hasShares ? `，${n} 股合计 ${yuan(stopLoss * n).toFixed(2)} 元` : ''}`,
      money: hasShares ? yuan(stopLoss * n) : null,
    });
  }

  /*
   * ② 不肯认错的代价：历史上「先碰到下方」的那些样本里，最差一成在止损价之下还要再跌一截。
   * 两段跌幅是叠乘的，不能相加 —— 相加会高估，而这一条的作用恰恰是让人别赌。
   */
  const worst = deepestPct(downPct, tree.downWorseWorst);
  if (Number.isFinite(worst)) {
    const deepestPx = px * (1 - worst / 100);
    items.push({
      key: 'PN.worse',
      text: `不止损的话：历史上最差那一成的样本，从今天算起最深到 -${worst}%（约 ${deepestPx.toFixed(2)} 元）`
        + `${hasShares ? `，从今天算账面回撤 ${yuan((px - deepestPx) * n).toFixed(2)} 元（不是相对成本）` : ''}`
        + `${Number.isFinite(tree.downWorseMedian) ? `；中位那一档是 -${Math.round(Math.abs(tree.downWorseMedian))}% 到止损价下方` : ''}`,
      money: hasShares ? yuan((px - deepestPx) * n) : null,
    });
  }

  /*
   * ③ 时间与「摸到目标也可能白干」。
   * 后者最反直觉：先到上方不等于落袋，到期末还有三成回到起点下方 —— 这就是「要不要止盈」的全部理由。
   */
  const t = [];
  if (Number.isFinite(tree.medianUpDays)) t.push(`到上方中位 ${tree.medianUpDays} 天`);
  if (Number.isFinite(tree.medianDownDays)) t.push(`到下方中位 ${tree.medianDownDays} 天`);
  const backPct = Number.isFinite(tree.upHoldPct) ? Math.round(100 - tree.upHoldPct) : null;
  const tail = [];
  if (t.length) tail.push(t.join('、'));
  if (Number.isFinite(backPct) && backPct > 0 && backPct < 100) {
    tail.push(`摸到上方之后，到期末仍有 ${backPct}% 的样本回到起点下方 —— 先到不等于落袋`);
  }
  if (Number.isFinite(tree.medianFlatRet)) {
    tail.push(`两边都没碰的那一档，到期末涨跌中位 ${tree.medianFlatRet > 0 ? '+' : ''}${Number(tree.medianFlatRet).toFixed(2)}%`);
  }
  if (tail.length) items.push({ key: 'PN.time', text: tail.join('；'), money: null });

  return { items, worstPct: Number.isFinite(worst) ? worst : null };
}
