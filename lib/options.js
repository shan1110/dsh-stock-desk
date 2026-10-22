/**
 * 四种做法的对比：不动、加一半、减一半、清仓 —— 同一张表，同一套概率。
 *
 * 为什么需要这一张表。用户的原话是「持有能不能加仓？能不能减仓？都应该在什么情况下做什么操作？
 * 如果这么操作会有什么情况？」。旧版把这三件事拆在三段散文里（加仓的摊薄成本、减仓的放弃收益、
 * 清仓的少亏多少），每段都只讲自己那一种，用户没法比较 —— 而「能不能加」本质上是比较题：
 * 加了以后，先到上方的收益与先到下文的亏损各变成多少，与不加差多少。
 *
 * 四条口径，每条都写清为什么：
 *
 * 1. **一律相对「今天的账户」算差额**，不报绝对市值。绝对市值里混着历史成本，
 *    与「今天这个决定」无关，混进来会让「清仓」看起来永远是最好的选择（因为它把浮盈落袋）。
 * 2. **三条路径都给：先到上方、先到下方、两边都没碰**。
 *    以前第三档按 0 算（到期平仓不赚不亏），那是错的：同一屏上【三种走法】与【照着做十次】都用
 *    这一档的中位涨跌幅（实测 −0.38%），只有这张表把它当 0 —— 于是「不动的期望」比别处高出一截，
 *    同一件事在一屏上有两个数。现在三条路径用同一套数，`ifFlat` 就是那一档的中位金额。
 * 3. **加仓按现价、加一半股数**，减仓按现价、减一半股数。与 lib\actions.js 的档位一致，
 *    不另设一套 —— 同一屏上两个「加一半」必须是同一个数。
 * 4. **概率不因做法而变**。四种做法用的是同一档的 pUp/pDown；这正是要传达的东西：
 *    加仓不会提高胜率，只是把同一次赔率放大。
 */

/** 向下取到 100 股整手 */
const toLot = (n) => (Number.isFinite(n) && n > 0 ? Math.floor(n / 100) * 100 : 0);
const yuan = (x) => Math.round(x * 100) / 100;

/**
 * 算四种做法在同一档概率下的结果。
 *
 * @param {object} input
 * @param {number} input.close 现价
 * @param {number} input.shares 持有股数（必须 > 0，否则这是「建不建仓」的问题，不是这张表）
 * @param {number} input.up 上方边界价
 * @param {number} input.down 下方边界价
 * @param {object} input.tree 主持有期那一棵树（pUp / pDown / pFlat / medianFlatRet）
 * @returns {{rows: object[], best: string|null, note: string, pUp, pDown, pFlat}|null}
 *   每行：`{key, label, sharesAfter, ifUp, ifDown, ifFlat, ev, risk}`；
 *   `ev` 是「一次这样的路径走完」的期望金额（相对今天），三条路径都计入，不是年化。
 */
export function compareOptions(input = {}) {
  const { close, shares, up, down, tree } = input;
  const px = Number(close);
  const n = Number(shares);
  const u = Number(up);
  const d = Number(down);
  if (!Number.isFinite(px) || px <= 0) return null;
  if (!Number.isFinite(n) || n <= 0) return null;
  if (!Number.isFinite(u) || !Number.isFinite(d) || u <= px || d >= px) return null;
  const pUp = Number(tree?.pUp);
  const pDown = Number(tree?.pDown);
  const pFlat = Number.isFinite(Number(tree?.pFlat))
    ? Number(tree.pFlat)
    : Math.max(0, 100 - (Number.isFinite(pUp) ? pUp : 0) - (Number.isFinite(pDown) ? pDown : 0));
  // 「两边都没碰」那一档的到期中位涨跌幅（%）：缺失时退回 0，并让 `flatKnown` 说明这个 0 是猜的还是算的
  const flatPct = Number.isFinite(Number(tree?.medianFlatRet)) ? Number(tree.medianFlatRet) : null;
  if (!Number.isFinite(pUp) || !Number.isFinite(pDown)) return null;

  const half = Math.max(100, toLot(n / 2));
  const trim = Math.min(n, toLot(n / 2));

  /**
   * 一种做法的两条路径。股数变化只影响金额，不影响概率 ——
   * 所以这里一个乘数就够了，不做「加仓后胜率提高」的假设。
   */
  const row = (key, label, after) => {
    const ifUp = yuan((u - px) * after);
    const ifDown = yuan((d - px) * after);
    // 第三档：到期时既没碰上方也没碰下方，按这一档的历史中位涨跌幅算金额
    const ifFlat = flatPct === null ? 0 : yuan(((flatPct / 100) * px) * after);
    const ev = yuan((pUp / 100) * ifUp + (pDown / 100) * ifDown + (pFlat / 100) * ifFlat);
    // 风险：先到下沿时相对「现在清仓」多出来（或少掉）的亏损
    return {
      key, label, sharesAfter: after, ifUp, ifDown, ifFlat, ev, risk: yuan(-ifDown),
      // 三条路径的概率挂在行上：界面点开某一行时要就地给出「这种情况几成、多少钱」，
      // 不让界面自己去别处找概率（那正是同一屏两个数的来源）
      pUp: Math.round(pUp * 10) / 10, pDown: Math.round(pDown * 10) / 10, pFlat: Math.round(pFlat * 10) / 10,
    };
  };

  const rows = [
    row('hold', '不动', n),
    row('add', `加一半（+${half} 股）`, n + half),
  ];
  if (trim >= 100) rows.push(row('trim', `减一半（−${trim} 股）`, n - trim));
  rows.push(row('exit', '清仓', 0));

  /*
   * 哪个最好：按期望值挑，但只在**同一风险档**之间比。
   * 加一半的期望几乎是减一半的两倍，那是因为它承担的风险也是两倍 ——
   * 直接说「加一半最好」等于在比「谁下注多」，所以 note 里必须点破。
   */
  let best = null;
  let bestEv = -Infinity;
  for (const r of rows) {
    if (r.ev > bestEv) { bestEv = r.ev; best = r.key; }
  }
  const addRow = rows.find((r) => r.key === 'add');
  const holdRow = rows.find((r) => r.key === 'hold');
  const flatKnown = flatPct !== null;
  const note = addRow && holdRow && holdRow.ev !== 0
    ? `加一半的期望是「不动」的 ${Math.round((addRow.ev / holdRow.ev) * 100) / 100} 倍，`
      + `但它先到下沿时亏的也是 ${Math.round((addRow.risk / holdRow.risk) * 100) / 100} 倍 —— `
      + '四种做法用的是同一组概率，加仓不提高胜率，只放大同一次下注'
    : '四种做法用的是同一组概率，做法只改变下注的量，不改变胜率';

  return { rows, best, note, pUp, pDown, pFlat: Math.round(pFlat * 10) / 10, flatPct, flatKnown };
}

/**
 * 一句话说清某一种做法，事实表与界面共用。
 *
 * @param {object|null} table `compareOptions` 的返回
 * @param {string} key 'hold' | 'add' | 'trim' | 'exit'
 * @returns {string|null}
 */
export function optionLine(table, key) {
  const r = table?.rows?.find((x) => x.key === key);
  if (!r) return null;
  const sgn = (v) => `${v > 0 ? '+' : ''}${v}`;
  // 三条路径都写进这一句：只写两条时，读者会拿两条去对期望，永远对不上
  const flatYuan = sgn(Number.isFinite(r.ifFlat) ? r.ifFlat : 0);
  return `${r.label}：先到上方 ${sgn(r.ifUp)} 元、先到下方 ${sgn(r.ifDown)} 元、两边都没碰 ${flatYuan} 元，期望 ${sgn(r.ev)} 元`;
}
