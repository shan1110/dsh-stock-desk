/**
 * 事件风险否决：把「最近有没有立案调查」这类公告，变成一条能压住结论的规则。
 *
 * 为什么单独一个文件：这段判断只依赖「公告列表 + 当前日期」，是可以脱离整份分析
 * 单独验证的纯函数。放在 analysis.js 里内联时，只能靠真花钱的付费探针去碰运气 ——
 * 而一只票最近 30 天里恰好有立案调查，概率很低，等于这段逻辑永远不被验证。
 *
 * 三条规则都是写死的，不做模糊判断：
 * ① 只看硬风险（见 HARD_RISK_KINDS）。减持、解禁、业绩预告不进否决 ——
 *    它们常见、方向不定，都当否决会让否决变成常态，用户很快学会无视它。
 * ② 只看最近 N 个自然日内（基准是最后一根 K 线的日期，不是今天）：
 *    两年前的一次立案调查不能永远挡住今天的机会；而周末看盘时基准该是最后交易日。
 * ③ 日期算不出来的不进否决：宁可放过，也不能因为字段解析失败就把人挡在门外。
 */

/** 硬风险：这些名字来自投研数据接口的风险分类（RISK_LABEL），包含匹配 */
// 只写「投研接口真的会产出的」标签：接口的风险类型里没有「退市风险」这个词，
// 它的退市语义落在「ST风险」与「上市终止」两个标签上。原来那一条 `退市风险`
// 永远匹配不到任何标签 —— 规则写着，门却开不了。契约测试会盯住这一条：
// 每个 HARD_RISK_KINDS 都必须能在 RISK_LABEL 里找到对应的标签
export const HARD_RISK_KINDS = ['立案调查', '平仓风险', 'ST风险', '上市终止'];

/** 默认回看窗口（自然日） */
export const RISK_ANN_DAYS = 30;

/**
 * @param {object} input
 * @param {{risks?: object[]}|null} input.announcements 投研接口的公告段（未取到就是 null）
 * @param {string|null} input.baseDate 最后一根 K 线的日期（YYYY-MM-DD）
 * @param {number} [input.days] 回看窗口，默认 RISK_ANN_DAYS
 * @returns {{veto:boolean, days:number, items:object[], rule:string}|null} 没有硬风险时返回 null
 */
export function riskEvent({ announcements, baseDate, days = RISK_ANN_DAYS } = {}) {
  const risks = announcements?.risks ?? null;
  if (!Array.isArray(risks) || risks.length === 0) return null;
  const baseMs = baseDate ? new Date(`${baseDate}T00:00:00Z`).getTime() : NaN;
  if (!Number.isFinite(baseMs)) return null;

  const items = risks
    .filter((r) => HARD_RISK_KINDS.some((k) => String(r?.risk ?? '').includes(k)))
    .map((r) => {
      const t = r?.date ? new Date(`${r.date}T00:00:00Z`).getTime() : NaN;
      const ageDays = Number.isFinite(t) ? Math.round((baseMs - t) / 86400000) : null;
      return { date: r.date, risk: r.risk, title: r.title, ageDays };
    })
    // 未来日期（数据里写错或时区差）也不算：ageDays < 0 说明这条对不上，不是「刚刚发生」
    .filter((r) => Number.isFinite(r.ageDays) && r.ageDays >= 0 && r.ageDays <= days);
  if (items.length === 0) return null;
  return {
    veto: true,
    days,
    items: items.sort((a, b) => (a.ageDays > b.ageDays ? 1 : -1)),
    rule: `最近 ${days} 天内的立案调查／平仓风险／退市风险按事件否决处理：这段时间不建仓、不加仓`,
  };
}
