/**
 * 支持与反对：把散在各块里的条件列成两张单子，成不成立的都列。
 *
 * 为什么要这一块。用户的原话是「分析的内容整体感觉还是很片面，无法形成指导意见」。
 * 前面的几轮补的都是「结论 → 动作 → 改口 → 后果」，逻辑链是完整的，
 * 但它只回答了「做什么」，没回答「凭什么」—— 凭什么这件事，散在形态、位置、赔率、期望、
 * 大盘、公告、财务七块里，每块只讲自己那一半。
 *
 * 于是出现一种典型的观感：结论说「等」，用户看到形态是正的、位置也不差，就觉得「是不是算错了」。
 * 其实挡住它的是期望或大盘。把七条并排放、成不成立的都标出来，这个疑问自己就消掉了。
 *
 * 两条规矩：
 * ① **成立与不成立的都列**。只列成立的那一张单子，就是在做印象管理：支持多的时候像推销，
 *    反对多的时候像劝退。用户要的是账本，不是立场。
 * ② 每一条都必须能由已有字段判定，不带「可能」「大概」。判不了的（缺数据）就标「判不了」，
 *    不硬塞进任何一边 —— 那会把「没数据」伪装成「没问题」。
 */

/**
 * 状态：成立（ok）/ 判不了（unk）。判不了不是「不成立」，它是「没数据，这一条不参与」。
 *
 * 另一边（side）有三种：支持、反对、中性。
 * 为什么要「中性」：大盘不否决时原来记成「支持」，可同一行的括号里写着「同一档下期望 -0.04 R」——
 * 一眼看上去自相矛盾。不否决就是「不构成反对」，它不是支持，硬记成支持等于替大盘加分。
 */
const OK = 'ok';
const NO = 'no';
const UNK = 'unk';
const FLAT = 'flat';
/**
 * 「判不了」其实有两件事，界面上必须分开说。
 *
 * ① 样本不够：数据是有的，但历史上这种情况太少，算不出方向 —— 这是「算不了」；
 * ② 这次没查：没买付费档 / 接口没取到 —— 这是「没数据」。
 *
 * 混成一个词，用户看到的就是一屏「判不了、判不了、判不了」，既不知道缺什么，
 * 也不知道该不该在意。这是用户原话「什么东西判不了？」的由来。
 */
const UNK_SAMPLE = 'sample';
const UNK_DATA = 'data';

/**
 * 第 ① 段：七条判据，逐条给状态与依据。
 *
 * 返回的每一条都带 `key`（稳定编号，供解读层引用）、`state`、`text`。
 * 编号固定不随局面变化：某条今天判不了，明天判得了，编号不变，正文才不会引用错。
 *
 * @param {object} A
 * @param {object} A.decision 决策层结果
 * @param {object} [A.plan] 四条门槛（与 decision 平级，不在 decision 里）
 * @param {boolean} [A.paid] 有没有买付费档：没有时「公告没硬风险」这类话不能写成结论
 * @param {boolean} [A.hasFinance] 财报取到了没有
 * @param {number} [A.riskDays] 公告回看窗口（天）
 * @param {boolean} [A.isIndex]
 * @returns {{items: object[], bull: number, bear: number, unknown: number}|null}
 */
export function bullBear(A = {}) {
  const d = A.decision;
  if (!d || A.isIndex) return null;
  const f2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : '—');
  const pct = (v) => (Number.isFinite(v) ? `${Math.abs(v).toFixed(2)}%` : '—');
  const rr = (v) => (Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(2)}` : '—');
  const items = [];
  /**
   * @param {string} key 固定编号
   * @param {string} side bull / bear / flat / none
   * @param {string} state ok / unk
   * @param {string} text 人话
   * @param {string} [unk] state 为 unk 时的细分：sample（样本不够）| data（这次没查）
   */
  const push = (key, side, state, text, unk) => items.push({ key, side, state, text, ...(unk ? { unk } : {}) });
  /** 「判不了」统一走这里：state 仍是 unk，细分写在 unk 上 */
  const pushUnk = (key, reason, text) => push(key, 'none', UNK, text, reason);

  // ① 形态有没有边缘：这是「这种图形历史上偏涨还是偏跌」
  const edge = A.plan?.detail?.edge ?? null;
  if (edge?.judge === 'pos') {
    push('BB.edge', 'bull', OK, `形态有正边缘（${edge.condId ?? '—'}${edge.note ? `：${edge.note}` : ''}）`);
  } else if (edge?.judge === 'neg') {
    push('BB.edge', 'bear', OK, `形态历史上偏跌${edge.note ? `（${edge.note}）` : ''}`);
  } else {
    // 不再写「形态判不了」，也不再把 note 套进括号：note 本身就是「样本不足，给不出方向」，
    // 早先套了一层括号，屏幕上变成「判不了 样本不足，给不出方向（样本不足，给不出方向）」
    // 把样本数带上：只说「样本不足」，用户没法判断是「差一点」还是「差很多」
    const nEdge = Number.isFinite(edge?.n) ? `（只有 ${edge.n} 次，至少要 ${edge?.minN ?? 15} 次）` : '';
    pushUnk('BB.edge', UNK_SAMPLE, `形态算不出方向：历史上这种情况太少${nEdge}`);
  }

  // ② 位置：离上方目标够不够远、有没有在支撑附近。追高与抄底是同一个位置问题的两面
  const posOk = A.plan?.four?.pos;
  const upPct = d.up?.pct;
  if (posOk === true) {
    // 「上方目标」「承接位」原来只是两个词，用户问「目标是什么？承接位是多少？」
    // —— 位置这一条本来就有价，不写出来等于让他自己去别的块里找
    const upPx = f2(d.up?.price);
    const downPx = f2(d.down?.price);
    push('BB.pos', 'bull', OK, `位置不算追高：上方目标 ${upPx} 元还差 ${pct(upPct)}，下方 ${downPx} 元是止损位（跌破就走）`);
  } else if (posOk === false) {
    const near = A.plan?.detail?.pos ?? null;
    push('BB.pos', 'bear', OK, `位置不好：${near?.note ?? `离上方目标只有 ${pct(upPct)}`}`);
  } else {
    pushUnk('BB.pos', UNK_SAMPLE, '位置算不了：上方压力位或下方支撑位取不到');
  }

  // ③ 赔率：上方空间 ÷ 下方空间。1 以下是「赚得比亏得少」，必须靠高胜率补
  if (Number.isFinite(d.ratio)) {
    if (d.ratio >= 1) push('BB.ratio', 'bull', OK, `赔率 ${d.ratio}:1，赚得比亏得多`);
    else push('BB.ratio', 'bear', OK, `赔率 ${d.ratio}:1，赚得比亏得少，得靠胜率补`);
  } else {
    pushUnk('BB.ratio', UNK_DATA, '赔率算不了：上方或下方的价位取不到');
  }

  // ④ 期望：这套价位在历史上做很多次，平均赚还是亏
  if (Number.isFinite(d.ev?.point)) {
    const ci = Number.isFinite(d.ev.low) && Number.isFinite(d.ev.high) ? `（区间 ${rr(d.ev.low)} ~ ${rr(d.ev.high)} R）` : '';
    if (d.ev.point > 0) push('BB.ev', 'bull', OK, `期望 ${rr(d.ev.point)} R${ci}，正收益`);
    else push('BB.ev', 'bear', OK, `期望 ${rr(d.ev.point)} R${ci}，不是正的`);
  } else {
    pushUnk('BB.ev', UNK_SAMPLE, '期望算不了：这一档的历史样本不够');
  }

  // ⑤ 大盘：同一个赔率在大盘弱档里常常是负的 —— 这一条独立于个股
  if (d.regime?.usable === false) {
    pushUnk('BB.regime', UNK_SAMPLE, '大盘这一档的历史样本不够（不到 8 次），这条不参与');
  } else if (d.regime?.veto) {
    const lab = d.regime.label ?? '弱势档';
    push('BB.regime', 'bear', OK, `${lab.includes('大盘') ? lab : `大盘在${lab}`}，这套赔率在这个档位下是负的（${d.regime.n ?? '—'} 次样本）`);
  } else if (d.regime) {
    push('BB.regime', 'flat', OK, `大盘不否决（${d.regime.label ?? '当前档'}，同一档下期望 ${rr(d.regime.meanR)} R）`);
  } else {
    pushUnk('BB.regime', UNK_DATA, '大盘数据没取到，这条不参与');
  }

  // ⑥⑦ 付费侧的两道门：有就列，没买付费就明说「没查」，不写成「没问题」
  if (d.risk) {
    const it = d.risk.items?.[0];
    push('BB.risk', 'bear', OK, `公告里有硬风险：${it ? `${it.date} 的【${it.risk}】（${it.ageDays} 天前）` : `${d.risk.days} 天内有一条`}`);
  } else if (A.paid === false) {
    pushUnk('BB.risk', UNK_DATA, '这次没查公告（免费档不含这项）：查了才知道有没有，不等于没有');
  } else {
    push('BB.risk', 'bull', OK, `近 ${A.riskDays ?? 30} 天没有硬风险公告`);
  }
  if (d.finance) {
    const hits = (d.finance.hits ?? []).map((h) => h.name ?? h.id ?? h).join('、');
    push('BB.fin', 'bear', OK, `财务报表有硬伤（${d.finance.hard} 条${hits ? `：${hits}` : ''}）`);
  } else if (A.hasFinance === false) {
    pushUnk('BB.fin', UNK_DATA, '这次没取到财报：这条不参与判断');
  } else {
    push('BB.fin', 'bull', OK, '财务报表没有硬伤');
  }

  const count = (s) => items.filter((x) => x.state === OK && x.side === s).length;
  return {
    items,
    bull: count('bull'),
    bear: count('bear'),
    flat: count(FLAT),
    unknown: items.filter((x) => x.state === UNK).length,
    // 两类分开数：界面上「2 条样本不够、1 条这次没查」比「3 条判不了」有用得多
    unkSample: items.filter((x) => x.unk === UNK_SAMPLE).length,
    unkData: items.filter((x) => x.unk === UNK_DATA).length,
  };
}

/**
 * 一句话说清这张账本的方向。
 *
 * 只说数量，不替用户加权：七条的分量本来就不同（公告否决比赔率重要得多），
 * 一旦按条数打分就成了「投票」，会把「三条小优点」算成「比一条硬伤更重要」。
 *
 * @param {object|null} bb `bullBear` 的返回
 * @returns {string|null}
 */
/** 两类「没参与」的稳定编号：界面据此给不同颜色的说明，不再统一叫「判不了」 */
export { UNK_SAMPLE, UNK_DATA };

export function balanceLine(bb) {
  if (!bb) return null;
  const flat = Number.isFinite(bb.flat) && bb.flat > 0 ? `、${bb.flat} 条中性` : '';
  // 「判不了」拆成两种说法：样本不够是「算不了」，没查是「没数据」。
  // 一句话里同时出现两种时，用「另有 N 条这次没参与」合并，避免句子太长读不完
  const unk = [
    bb.unkSample ? `${bb.unkSample} 条样本不够` : '',
    bb.unkData ? `${bb.unkData} 条这次没查` : '',
  ].filter(Boolean).join('、');
  return `支持 ${bb.bull} 条成立、反对 ${bb.bear} 条成立${flat}${unk ? `、${unk}` : ''}`
    + ' —— 条数多少不代表结论，分量不同（公告与财务是门，其余是参考）';
}
