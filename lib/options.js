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
 * 4. **每种做法有自己那个概率，而且口径不同**。这一点是后来才改的（见下一段）。
 *    旧版四种做法共用 pUp/pDown，理由是「加仓不提高胜率，只放大下注」。那句话本身没错，
 *    但它答的是另一个问题 —— 用户问的是「这么操作会有什么情况、每种情况的概率」。
 *    四种做法面对的根本不是同一个问题：
 *      · 不动：问的是「先碰哪一边」——首达概率；
 *      · 加一半：追加的那一半是在现价买的，问的是「拿到期满赚不赚」——到期收益，
 *        与首达不是一回事（可能先碰了上沿再跌回来：首达赢了、到期是亏的）；
 *      · 减一半：问的是「减掉的那一半躲过下跌了吗」——同样是到期收益，方向相反；
 *      · 清仓：不承担涨跌，这一点是确定的，所以它的「概率」是 100%，代价是放弃上行。
 *    每一行都自带 `odds.def`（这个百分比到底在说什么），界面上跟着数字一起显示 ——
 *    口径不同的两个数并排放在一起而不标口径，就是在制造误读。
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
 * @param {object} [input.dist] 到期收益分布（`lib/basedist.js`）。缺了就只有动那一行有概率 ——
 *   其余三行的 `odds.pct` 留空，不用首达概率冒名顶替。
 * @returns {{rows: object[], best: string|null, note: string, pUp, pDown, pFlat}|null}
 *   每行：`{key, label, sharesAfter, ifUp, ifDown, ifFlat, ev, risk}`；
 *   `ev` 是「一次这样的路径走完」的期望金额（相对今天），三条路径都计入，不是年化。
 */
export function compareOptions(input = {}) {
  const { close, shares, up, down, tree, dist } = input;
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
  const row = (key, label, after, odds) => {
    const ifUp = yuan((u - px) * after);
    const ifDown = yuan((d - px) * after);
    // 第三档：到期时既没碰上方也没碰下方，按这一档的历史中位涨跌幅算金额
    const ifFlat = flatPct === null ? 0 : yuan(((flatPct / 100) * px) * after);
    const ev = yuan((pUp / 100) * ifUp + (pDown / 100) * ifDown + (pFlat / 100) * ifFlat);
    // 过程中的难受程度：先到下沿那一路，历史上中位最深浮亏多少（%）。
    // 终点金额会把途中的回撤藏起来 —— 同样到期不赚不亏，一路阴跌和一路横盘是两种体验。
    // 数从决策层那棵树取（`maeDownMedian`），不在这里另算一套。
    const maePct = Number.isFinite(Number(tree?.maeDownMedian)) ? Number(tree.maeDownMedian) : null;
    const maeYuan = maePct === null || !after ? null : yuan((maePct / 100) * px * after);
    // 风险：先到下沿时相对「现在清仓」多出来（或少掉）的亏损
    return {
      key, label, sharesAfter: after, ifUp, ifDown, ifFlat, ev, risk: yuan(-ifDown),
      // 途中最深浮亏（% 与金额）；不动与加仓按股数放大，清仓为 0
      maePct, maeYuan,
      // 三条路径的概率挂在行上：界面点开某一行时要就地给出「这种情况几成、多少钱」，
      // 不让界面自己去别处找概率（那正是同一屏两个数的来源）
      // 原样保留：同一屏只能有一个「先到上方的机会」，取整由显示层做
      pUp, pDown, pFlat,
      // 这一行自己的那个概率：pct 是数，def 是「这个数在说什么」，n 是样本量
      odds,
    };
  };

  // 每行的概率各说各话，所以每行都带上自己的口径说明
  const rows = [
    row('hold', '不动', n, {
      def: '先碰上方（首达）',
      pct: pUp,
      n: Number(tree?.n) || null,
    }),
    row('add', `加一半（+${half} 股）`, n + half, {
      def: '追加的那一半到期浮盈',
      pct: Number.isFinite(Number(dist?.pPositive)) ? Number(dist.pPositive) : null,
      n: Number(dist?.n) || null,
    }),
  ];
  if (trim >= 100) {
    rows.push(row('trim', `减一半（−${trim} 股）`, n - trim, {
      def: '减掉的那一半躲过下跌',
      pct: Number.isFinite(Number(dist?.pNegative)) ? Number(dist.pNegative) : null,
      n: Number(dist?.n) || null,
    }));
  }
  rows.push(row('exit', '清仓', 0, {
    def: '不再承担涨跌（确定）',
    pct: 100,
    n: null,
  }));

  /*
   * 哪个最好：不能直接比期望。
   *
   * 四种做法的期望是**严格按股数成比例**的：ev = 股数 × 每股期望。
   * 所以「比期望」等于「比谁下注多」—— 加一半永远第一，清仓永远 0，
   * 中间的不动与减半除了恰好为 0 的情况，永远选不上。
   * 拿 41 只票 × 五种成本水平跑过：70 次里只有 add 与 exit 出过场，
   * 不动与减半一次都没有（docs 一百三十节）。四个按钮里两个永远亮不了，那不是选择。
   *
   * 改成按「每股期望 ÷ 每股风险」这一条赔率判：它不受股数影响，问的是
   * 「这一笔下注值不值」。四种做法于是各有一段：
   *   赔率 ≥ 1        → 加（赚的比下沿那一下亏的多，值得放大）
   *   0 ≤ 赔率 < 1    → 不动（方向对，但还不够抵消下沿的风险）
   *   −0.2 ≤ 赔率 < 0 → 减半（略负，先收一半，不必全砍）
   *   赔率 < −0.2     → 清仓（负得够多，留着不划算）
   * 阈值 0.2 是「每股期望亏到下沿风险的 20%」：再往下，留着等反弹的成本超过它的胜算。
   */
  const perShareEv = (u - px) * (pUp / 100) + (d - px) * (pDown / 100)
    + (flatPct === null ? 0 : (flatPct / 100) * px) * (pFlat / 100);
  const perShareRisk = px - d;
  const oddsRatio = perShareRisk > 0 ? perShareEv / perShareRisk : null;
  const TRIM_AT = -0.2;
  let best = null;
  if (oddsRatio === null) best = 'hold';
  else if (oddsRatio >= 1) best = 'add';
  else if (oddsRatio >= 0) best = 'hold';
  else if (oddsRatio >= TRIM_AT) best = rows.some((r) => r.key === 'trim') ? 'trim' : 'hold';
  else best = 'exit';
  const bestEv = rows.find((r) => r.key === best)?.ev ?? 0;
  const addRow = rows.find((r) => r.key === 'add');
  const holdRow = rows.find((r) => r.key === 'hold');
  const flatKnown = flatPct !== null;
  const note = `每股期望 ${(Math.round(perShareEv * 100) / 100)} 元、每股风险 ${Math.round(perShareRisk * 100) / 100} 元，`
    + `赔率 ${oddsRatio === null ? '算不出' : (Math.round(oddsRatio * 100) / 100)}：`
    + '四种做法的期望与股数严格成比例，所以比期望等于比谁下注多；'
    + '按「每股期望 ÷ 每股风险」判，才是在问这一笔下注值不值，而不是问谁买得多。'
    + '四种做法问的不是同一个问题，两行的概率口径不同，见各行说明。'
    + (addRow && holdRow && holdRow.ev !== 0
      ? `加一半的期望是不动的 ${Math.round((addRow.ev / holdRow.ev) * 100) / 100} 倍，`
        + `先到下沿时亏的也是 ${Math.round((addRow.risk / holdRow.risk) * 100) / 100} 倍。`
      : '');

  return {
    rows, best, note,
    // 赔率：每股期望 ÷ 每股风险。原值带出，取整交给显示层（同一屏只能有一个数）
    oddsRatio, perShareEv, perShareRisk,
    pUp, pDown, pFlat: Math.round(pFlat * 10) / 10, flatPct, flatKnown, dist: dist ?? null,
  };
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
  const odds = r.odds?.pct === null || r.odds?.pct === undefined
    ? '这一行没有可用概率'
    : `${r.odds.def} ${Math.round(r.odds.pct * 10) / 10}%`;
  // 途中：终点金额会把回撤藏起来。清仓那行没有过程，不硬编一个 0
  const journey = Number.isFinite(r.maePct) && Number.isFinite(r.maeYuan)
    ? `，过程中位最深浮亏 ${r.maePct.toFixed(1)}%（${sgn(Math.round(r.maeYuan))} 元）`
    : '';
  return `${r.label}：${odds}；先到上方 ${sgn(r.ifUp)} 元、先到下方 ${sgn(r.ifDown)} 元、两边都没碰 ${flatYuan} 元，期望 ${sgn(r.ev)} 元${journey}`;
}
