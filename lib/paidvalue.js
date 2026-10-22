/**
 * 付费数据值不值：每一项付费数据到底走到哪一步了。
 *
 * 为什么要有这一层。用户的原话是「付费分析没有很好的利用付费接口的能力，感觉上和免费的分析差不多」。
 * 已经有 `lib/paidledger.js` 回答「今天这项改了动作没有」，但它回答不了另一个问题：
 * **这项数据凭什么改动作？它被验证过吗？**
 *
 * 这一层把每项付费数据摊成四列：角色 / 进了哪条规则 / 验证状态 / 今天用上了没有。
 * 验证状态只有四种取值，没有第五种，也没有空白：
 *
 * - `null`   测过，没有优势（附 t 值与样本数，出处 docs/分析方法论.md §4.1）
 * - `logic`  没有统计数据，靠的是一条说得清的道理（例如「诉讼期间不建仓」）
 * - `unmeasured` 还没测，也没打算靠它改动作（只做展示）
 * - `none`   免费档就有，不算付费能力
 *
 * 三条纪律：
 * ① **不许留白**。没测过就写「未测」，不写「有效」。用户要判断的是这笔钱值不值，
 *    一句含糊的「参考」对他没有用。
 * ② 角色与规则名必须与代码一致：`lib/paidledger.js` 的 LEDGER_ROWS 决定角色，
 *    规则名必须能在 `lib/decision.js` 里找到。`tools/test-paidvalue.mjs` 会把这两件事都断言一遍 ——
 *    这张表最可能出的错不是写错字，是过几轮之后与代码悄悄对不上。
 * ③ 不写金额、不写评分。多少钱值不值是用户的判断，不是本站的判断。
 */

/** 验证状态的取值与显示文案 */
export const STATUS_LABEL = {
  null: '测过：无优势',
  logic: '未测：靠逻辑',
  unmeasured: '未测：只做展示',
  none: '免费档已有',
};

/**
 * 每一项付费数据。
 *
 * `enters` 是它在 `lib/decision.js` 里对应的规则名（数组，可能有多条）。
 * `measured` 里的数字全部来自 docs/分析方法论.md §4.1 的实测表，不从这儿另起一套。
 */
export const PAID_VALUE = [
  {
    key: 'announcements',
    label: '公告风险',
    role: 'gate',
    enters: ['wait-risk-event', 'hold-risk-event'],
    status: 'logic',
    note: '立案调查／平仓风险／退市风险：最近三十天内出现就不建仓、不加仓。'
      + '没有统计数据（这类事件一年碰不到几次），依据是「事情没落定之前不往上加」这条道理',
  },
  {
    key: 'supply',
    label: '解禁与减持',
    role: 'downgrade',
    enters: ['build-supply', 'hold-supply'],
    status: 'logic',
    note: '最近九十天内有解禁或减持：标准仓降成试仓。'
      + '实测 400 条公告里 0 条命中，这条门在样本里从未触发 —— 罕见事件门',
  },
  {
    key: 'finance',
    label: '财务体检',
    role: 'gate',
    enters: ['wait-finance', 'hold-finance'],
    status: 'logic',
    note: '现金流、留存收益、杠杆里两条以上硬伤就不买。会计口径的硬指标，不依赖行情',
  },
  {
    key: 'reports',
    label: '一致预期',
    role: 'downgrade',
    enters: ['build-consensus', 'build-consensus-cut'],
    status: 'logic',
    note: '目标价低于现价、或最近一份研报下调一成以上：降成试仓。'
      + '研报事件太稀疏（每只票 0~6 次），做不出统计，只能当逻辑用',
  },
  {
    key: 'rating',
    label: '看空评级',
    role: 'downgrade',
    enters: ['build-rating', 'hold-rating'],
    status: 'logic',
    note: '最近一百二十天内有券商给减持／卖出评级：降成试仓',
  },
  {
    key: 'flow',
    label: '资金流',
    role: 'observe',
    enters: [],
    status: 'null',
    note: '连续净流出 ≥3 日：225 次事件，t = −0.51，差 −0.55 个百分点（§4.1）。'
      + '方向与预期相反，所以不进决策',
  },
  {
    key: 'valuation',
    label: '估值分位',
    role: 'observe',
    enters: [],
    status: 'null',
    note: '市盈率处近三年 20% 分位以下：376 次，t = −0.21；分两批跑符号会翻（−1.23 / +0.30），'
      + '说明这个口径不稳定（§4.1）',
  },
  {
    key: 'margin',
    label: '融资融券',
    role: 'observe',
    enters: [],
    status: 'null',
    note: '融资余额五日降幅 ≥3%：129 次，t = +0.49，差 +0.87 个百分点，落在噪声范围内（§4.1）',
  },
  {
    key: 'holders',
    label: '股东户数',
    role: 'observe',
    enters: [],
    status: 'unmeasured',
    note: '季度数据、一年只有四期，凑不出足够的事件样本 —— 没测过，只做展示',
  },
  {
    key: 'dtBoard',
    label: '龙虎榜',
    role: 'observe',
    enters: [],
    status: 'unmeasured',
    note: '上榜是结果不是原因，且只在上榜后一天有信息 —— 还没测',
  },
  {
    key: 'diagnosis',
    label: '个股诊断',
    role: 'observe',
    enters: [],
    status: 'unmeasured',
    note: '四维得分，接口自己给的相对强弱 —— 没测过，只做展示',
  },
  {
    key: 'sentiment',
    label: '舆情',
    role: 'observe',
    enters: [],
    status: 'unmeasured',
    note: '机构自己写的风险提示 —— 没测过，只做展示',
  },
  {
    key: 'inst',
    label: '机构调研',
    role: 'observe',
    enters: [],
    status: 'unmeasured',
    note: '调研次数与日期 —— 没测过，只做展示',
  },
];

/**
 * 把「凭什么改动作」与「今天有没有用上」合成一张表。
 *
 * @param {object} input
 * @param {object|null} input.ledger `paidLedger()` 的返回（付费没开时是 null）
 * @returns {{rows: Array<object>, counts: object}|null}
 */
export function paidValueTable({ ledger } = {}) {
  if (!ledger) return null;
  const changed = new Set((ledger.changed ?? []).map((x) => x.key));
  const rows = PAID_VALUE.map((r) => {
    // 今天有没有用上：以台账为准 —— 台账那一侧看的是真的动作，不是这张表的声明
    const today = changed.has(r.key) ? 'changed' : 'observe';
    return { ...r, today };
  });
  const counts = {
    total: rows.length,
    gate: rows.filter((r) => r.role === 'gate').length,
    downgrade: rows.filter((r) => r.role === 'downgrade').length,
    observe: rows.filter((r) => r.role === 'observe').length,
    measuredNull: rows.filter((r) => r.status === 'null').length,
    logic: rows.filter((r) => r.status === 'logic').length,
    unmeasured: rows.filter((r) => r.status === 'unmeasured').length,
    changedToday: rows.filter((r) => r.today === 'changed').length,
  };
  return { rows, counts };
}

/**
 * 一句话总结：这一屏上，付费数据里有多少真的在做事。
 *
 * @param {{rows: Array<object>, counts: object}|null} t paidValueTable 的返回
 * @returns {string|null}
 */
export function paidValueLine(t) {
  if (!t?.rows?.length) return null;
  const c = t.counts;
  const act = c.gate + c.downgrade;
  return `${c.total} 项付费数据里，${act} 项能改动作（${c.gate} 项否决、${c.downgrade} 项降档），`
    + `其余 ${c.observe} 项只做展示；其中 ${c.measuredNull} 项测过且没有优势、${c.logic} 项靠逻辑、`
    + `${c.unmeasured} 项还没测。今天真正改了动作的：${c.changedToday} 项`;
}
