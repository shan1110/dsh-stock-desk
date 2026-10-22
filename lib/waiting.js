/**
 * 等的代价：把「等」这个动作也算成一种要付成本的选择。
 *
 * 为什么需要它。整屏分析的默认句式是「等」—— 空仓等回踩、等放量、等大盘转好。
 * 但「等」在这套方法论里一直是免费的：没有任何一处告诉你等要付什么。
 * 而它确实有成本，而且可以算：
 *
 * ① **买贵**：等到触发价再买，价格已经比今天高多少（触发价与现价的差）。
 * ② **等不到**：历史上这种形态有多少比例的样本「先往上走」—— 那意味着你等的那条线
 *    要么根本没回来，要么回来时形态已经变了。
 * ③ **白等**：两边都没碰的那一档，等到期末什么也没发生，中位涨跌幅是多少。
 *
 * 三条都不新采样：①②用的是现价、触发价与这一档的 pUp/pFlat，③用的是这一档的中位结果。
 * 语气上有一条纪律：**报成本不等于催你买**。这一块只负责把账算清，
 * 动不动手仍由结论那一侧决定 —— 否则它会变成「因为等待有成本所以赶紧买」的推销。
 */

const pct = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);

/**
 * 算「等」的三条代价。
 *
 * @param {object} input
 * @param {number} input.close 现价
 * @param {number} [input.entry] 等到什么价才动手（通常是 K.entry）
 * @param {object} input.tree 当前这一档的统计（pUp / pFlat / medianFlatRet）
 * @param {string} [input.side] 动作那一侧：只有 `wait` 与 `build-trial` 才谈「等」的成本
 * @returns {{items: object[]}|null} 算不出来时返回 null（宁缺勿假）
 */
export function waitCost(input = {}) {
  const { close, entry, tree, side } = input;
  const px = Number(close);
  if (!Number.isFinite(px) || px <= 0) return null;
  if (!tree) return null;
  // 已经在动手的（建仓 / 持有 / 减）没有「等」的成本可谈
  if (side !== 'wait' && side !== 'build-trial') return null;

  const items = [];
  const e = Number(entry);
  if (Number.isFinite(e) && e > px) {
    const dear = pct(((e - px) / px) * 100);
    items.push({
      key: 'WT.dear',
      text: `等到 ${e.toFixed(2)} 才买，等于比今天贵 ${dear}% —— 这是「等确认」的直接代价`,
    });
  }
  if (Number.isFinite(tree.pUp)) {
    items.push({
      key: 'WT.miss',
      text: `历史上这种形态有 ${tree.pUp.toFixed(1)}% 的样本先往上走：那些时候你要么没等到回踩，要么等到时形态已经换了一个`,
    });
  }
  if (Number.isFinite(tree.pFlat)) {
    const med = Number(tree.medianFlatRet);
    items.push({
      key: 'WT.flat',
      text: `还有 ${tree.pFlat.toFixed(1)}% 的样本到期末两边都没碰 —— 等到最后什么也没发生`
        + `${Number.isFinite(med) ? `，这一档的中位涨跌是 ${med > 0 ? '+' : ''}${med.toFixed(2)}%` : ''}`,
    });
  }
  if (!items.length) return null;
  return { items };
}
