/**
 * 一屏看全：自选里每只票今天是什么结论、结论稳不稳。
 *
 * 为什么要有这一层。现在要点开一只票才知道它今天该买该卖。自选有九只时，
 * 真实用法是「先扫一眼今天有没有值得动手的」，而不是逐只打开 —— 现在的界面
 * 恰恰只能逐只打开。
 *
 * 三条规矩：
 *
 * ① **只读已有结论，不新算数**。这里出现的每个数都来自 collectAnalysis 的返回，
 *    这一层不做任何计算（否则一屏两处会出现两个价）。
 * ② **缺口要说清**。算不出来的票要带原因，不能静默消失 —— 否则用户会以为它没事。
 * ③ **排序按「今天要不要看它」**，不按涨跌幅：结论在边缘、或结论是建仓/减仓/离场的排前面；
 *    涨得最多的那只不一定是今天最该看的。
 */

const ACTION_PRIORITY = { build: 0, 'build-trial': 1, trim: 2, exit: 3, add: 4, hold: 5, wait: 6 };

/**
 * 从一次分析结果里抽出一行。
 *
 * @param {object} A collectAnalysis 的 data（失败时可为 null）
 * @param {object} [meta] `{ code, name, error }`
 * @returns {object}
 */
/** 一位小数：一屏上的概率不必给到小数点后十四位，界面直接用这个数 */
const r1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
/** 两位小数：期望的单位是 R，两位够 */
const r2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);

export function screenOne(A, meta = {}) {
  const d = A?.decision ?? null;
  if (!d?.stance?.side) {
    return {
      code: meta.code ?? A?.code ?? null,
      name: meta.name ?? A?.name ?? null,
      ok: false,
      error: meta.error ?? '这次没算出结论',
      side: null,
      key: null,
      // 没结论就没有理由：界面上不许编一句「暂时没有理由」
    };
  }
  const tree = (d.trees ?? []).find((x) => x.horizon === d.primaryHorizon) ?? (d.trees ?? [])[0] ?? null;
  return {
    code: meta.code ?? A?.code ?? null,
    name: meta.name ?? A?.name ?? null,
    ok: true,
    side: d.stance.side,
    key: d.stance.key ?? null,
    close: d.close ?? null,
    // 统一在这里取整：界面与 agent 工具都直接印这几个数，两处各取一次会印出两种写法
    upPct: r2(d.up?.pct),
    downPct: r2(d.down?.pct),
    pUp: r1(tree?.pUp),
    pDown: r1(tree?.pDown),
    ev: r2(d.ev?.point),
    edge: Boolean(d.edge?.edge),
    edgeWhy: d.edge?.why ?? null,
    horizon: d.primaryHorizon ?? null,
    n: tree?.n ?? null,
    held: Boolean(A?.position?.held),
    /**
     * 为什么是这个结论。
     *
     * 用户原话「你得给我一个你做出这个判断的理由吧」：这一屏只给了动作 + 概率 + 期望，
     * 没有一句话说「凭什么」。理由本来就算好了 —— decision.stance.note 就是
     * 决策层写下的那一句（「上方的空间不足以补偿下方的风险，先把仓位降下来…」），
     * 这里只是把它带到行上，不新写、不重算。
     */
    why: d.stance.note ?? null,
    // 结论在边缘时，边缘的原因也要跟着走：只说「边缘」读者不知道是哪一项贴线
    edgeWhy: d.edge?.why ?? null,
  };
}

/**
 * 排序：今天最该看的排在前面。
 *
 * 先按动作优先级（建仓/减仓/离场在前，等在后），同动作内「结论在边缘」的提前 ——
 * 边缘的意思是「明天就会变」，那就更该今天看。
 *
 * @param {object[]} rows screenOne 的结果
 * @returns {object[]}
 */
export function screenSort(rows = []) {
  return [...rows].sort((a, b) => {
    // 算不出来的放最后：它们不是「没事」，是「不知道」，不该插在结论之间
    if (!a.ok !== !b.ok) return a.ok ? -1 : 1;
    const pa = ACTION_PRIORITY[a.side] ?? 9;
    const pb = ACTION_PRIORITY[b.side] ?? 9;
    if (pa !== pb) return pa - pb;
    if (Boolean(a.edge) !== Boolean(b.edge)) return a.edge ? -1 : 1;
    return String(a.code ?? '').localeCompare(String(b.code ?? ''));
  });
}

/**
 * 汇总一句话：今天有几次值得看的、几次在边缘。
 *
 * @param {object[]} rows
 * @returns {string}
 */
export function screenLine(rows = []) {
  const ok = rows.filter((r) => r.ok);
  if (!ok.length) return '今天的自选里没有一只算出结论';
  const act = ok.filter((r) => ['build', 'build-trial', 'trim', 'exit', 'add'].includes(r.side));
  const edge = ok.filter((r) => r.edge);
  const clear = ok.filter((r) => !r.edge);
  const wait = ok.filter((r) => !['build', 'build-trial', 'trim', 'exit', 'add'].includes(r.side));
  const parts = [`${ok.length} 只算出结论`];
  parts.push(act.length ? `${act.length} 只要动手（${act.map((r) => r.code).join('、')}）` : '没有一只需要动手');
  parts.push(wait.length ? `${wait.length} 只继续等` : '没有一只是在等');
  // 这一条是整屏最该被读到的一句：区间跨过 0 意味着「正负都说得通」，
  // 不是「差不多」。六只全跨 0 时，等于说这六只的期望都还分不出方向。
  if (clear.length) parts.push(`${clear.length} 只能把期望和 0 区分开`);
  else parts.push(`${edge.length} 只的期望区间都跨过 0 —— 这些结论分不出方向，靠的不是期望，是纪律与门槛`);
  const bad = rows.length - ok.length;
  if (bad) parts.push(`${bad} 只没算出来`);
  return parts.join('；');
}
