/**
 * 供应面压力：股东要卖、卖方在看空 —— 这两件事都只看付费数据。
 *
 * 为什么单列一个模块。`lib/risk.js` 的注释里写过：减持、解禁「常见、方向不定」，
 * 所以它们**不能进否决**（当否决会让否决变成常态，用户很快学会无视）。但「不进否决」
 * 不等于「不参与」：这两件事的方向其实很明确 —— 供给要变多了。所以它们进的是**降档**：
 * 标准仓降成试仓，而不是把人挡在门外。
 *
 * 与「一致预期」那两处降档同一档位、同一理由（`build-consensus` / `build-consensus-cut`）：
 * 都是「价格上的赔率够了，但情报不支持一次建到标准仓」。
 *
 * 三条纪律：
 * ① 只认方向明确的：减持预披露／减持进展／限售解禁 = 供给增加；
 *    **减持终止 = 供给解除，不算压力**，不算进来。
 * ② 只看最近 N 个自然日（基准是最后一根 K 线，不是今天）。一个两年前解禁过的票，
 *    今天不该因为这个降档。
 * ③ 日期算不出来的一律不进：宁可漏掉，也不能因为字段解析失败就把人劝退。
 *
 * 诚实说明：这一条**没有做过统计验证**（付费信号的实测见 docs/分析方法论.md §4.1，
 * 已测的三项资金/估值/两融都是零）。它站在那里靠的是「供给变多不利」这个逻辑，
 * 和「立案调查期间不建仓」同一类判断，不是统计结论。
 */

/** 供给增加类的公告名（来自投研接口的风险分类，包含匹配） */
export const SUPPLY_KINDS = ['限售解禁', '减持预披露', '减持进展'];

/** 卖方看空类评级（包含匹配；「增持」不含「减持」，不会误伤） */
export const BEAR_RATINGS = ['减持', '卖出'];

/** 公告回看窗口：解禁与减持的余波通常按季度算 */
export const SUPPLY_DAYS = 90;

/** 研报评级回看窗口 */
export const BEAR_RATING_DAYS = 120;

const dayMs = (s) => {
  const t = s ? new Date(`${s}T00:00:00Z`).getTime() : NaN;
  return Number.isFinite(t) ? t : null;
};

/**
 * 股东侧：解禁与减持。
 *
 * @param {object} input
 * @param {{risks?: object[]}|null} input.announcements 公告段
 * @param {string|null} input.baseDate 最后一根 K 线日期（YYYY-MM-DD）
 * @param {number} [input.days] 回看窗口
 * @returns {{hit:boolean, days:number, kind:string, items:object[], rule:string}|null}
 */
export function supplyPressure({ announcements, baseDate, days = SUPPLY_DAYS } = {}) {
  const risks = Array.isArray(announcements?.risks) ? announcements.risks : [];
  // 标题匹配的那一批：由 lib/investoday.js 从原始公告里挑出来（关键词够窄，见那边的注释）
  const titled = Array.isArray(announcements?.supply) ? announcements.supply : [];
  if (!risks.length && !titled.length) return null;
  const baseMs = dayMs(baseDate);
  if (baseMs === null) return null;

  // 两个来源：公告里的风险类型（少见）+ 标题（常见）。同一个日期同一个标题只留一条。
  const byLabel = risks
    .filter((r) => SUPPLY_KINDS.some((k) => String(r?.risk ?? '').includes(k)))
    .map((r) => ({ date: r?.date ?? null, risk: r?.risk ?? null, title: r?.title ?? null, via: 'risk' }));
  const byTitle = titled.map((r) => ({ date: r?.date ?? null, risk: '解禁/减持', title: r?.title ?? null, via: 'title' }));
  const seenKey = new Set();
  const items = [...byLabel, ...byTitle]
    .map((r) => {
      const t = dayMs(r?.date);
      return { ...r, ageDays: t === null ? null : Math.round((baseMs - t) / 86400000) };
    })
    .filter((r) => Number.isFinite(r.ageDays) && r.ageDays >= 0 && r.ageDays <= days)
    .filter((r) => {
      const k = `${r.date}|${r.title}`;
      if (seenKey.has(k)) return false;
      seenKey.add(k);
      return true;
    });

  if (!items.length) return null;
  items.sort((a, b) => a.ageDays - b.ageDays);
  const hasTitleOnly = items.some((x) => x.via === 'title');
  const names = hasTitleOnly ? '解禁或减持的公告' : [...new Set(items.map((x) => x.risk))].join('／');
  return {
    hit: true,
    days,
    kind: 'supply',
    items,
    rule: `最近 ${days} 天内出现了${names}：供给要变多，这种时候不建标准仓、不加仓；`
      + '它说的是「筹码会变多」，不是「公司出了事」，所以只降一档，不否决',
  };
}

/**
 * 反向的供给：公司在回购、大股东在增持。
 *
 * 只做展示，不改动作 —— 按不对称原则，弱证据只能往保守方向用。
 * 「公司在回购」是件具体的事（能查到日期与公告），但它是不是买点，本站没有测过，
 * 所以它只进事实表，不进决策。
 *
 * @param {object} input
 * @param {{support?: object[]}|null} input.announcements
 * @param {string|null} input.baseDate
 * @param {number} [input.days]
 * @returns {{hit:boolean, items:object[], latest:object|null}|null}
 */
export function supplySupport({ announcements, baseDate, days = SUPPLY_DAYS } = {}) {
  const rows = Array.isArray(announcements?.support) ? announcements.support : [];
  const baseMs = dayMs(baseDate);
  if (!rows.length || baseMs === null) return null;
  const items = rows
    .map((r) => {
      const t = dayMs(r?.date);
      return { date: r?.date ?? null, title: r?.title ?? null, ageDays: t === null ? null : Math.round((baseMs - t) / 86400000) };
    })
    .filter((r) => Number.isFinite(r.ageDays) && r.ageDays >= 0 && r.ageDays <= days)
    .sort((a, b) => a.ageDays - b.ageDays);
  if (!items.length) return null;
  return { hit: true, items, latest: items[0] };
}

/**
 * 卖方侧：有没有「减持／卖出」这类评级。
 *
 * 为什么不看评级均值：A 股卖方评级里九成是买入／增持，算均值等于永远得到「看好」。
 * 有信息量的是**反向评级的存在**——一家说卖出，比十家说买入更值得看一眼。
 *
 * @param {object} input
 * @param {{reports?: object[]}|null} input.reports 研报段（每篇带 ratingDescription 与 date）
 * @param {string|null} input.baseDate
 * @param {number} [input.days]
 * @returns {{hit:boolean, days:number, kind:string, items:object[], rule:string}|null}
 */
export function ratingPressure({ reports, baseDate, days = BEAR_RATING_DAYS } = {}) {
  const rows = Array.isArray(reports) ? reports : null;
  if (!rows?.length) return null;
  const baseMs = dayMs(baseDate);
  if (baseMs === null) return null;

  // 两种形态都要认：
  //   ① 原始研报行 —— `ratingDescription` / `institutionName` / `reportTitle`
  //   ② 付费快照里的 `reports.bear` —— `rating` / `institution` / `title`
  // 只认 ① 的后果是：analysis.js 传的是 ②，于是这道门在生产里**永远命中不了**，
  // 而免费档与付费档的结论自然一模一样。故障注入那套测试就是抓这个的。
  const ratingOf = (r) => r?.ratingDescription ?? r?.rating ?? '';

  const items = rows
    .filter((r) => BEAR_RATINGS.some((k) => String(ratingOf(r)).includes(k)))
    .map((r) => {
      const t = dayMs(r?.date);
      return {
        date: r?.date ?? null,
        institution: r?.institutionName ?? r?.institution ?? null,
        rating: ratingOf(r) || null,
        title: r?.reportTitle ?? r?.title ?? null,
        ageDays: t === null ? null : Math.round((baseMs - t) / 86400000),
      };
    })
    .filter((r) => Number.isFinite(r.ageDays) && r.ageDays >= 0 && r.ageDays <= days);

  // 去重：同一家同一天可能重复收录
  const seen = new Set();
  const uniq = items.filter((r) => {
    const k = `${r.date}|${r.institution}|${r.rating}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (!uniq.length) return null;
  uniq.sort((a, b) => a.ageDays - b.ageDays);
  return {
    hit: true,
    days,
    kind: 'rating',
    items: uniq,
    rule: `最近 ${days} 天内有券商给出「${uniq[0].rating}」评级：卖方自己在看空，`
      + '这种时候不建标准仓、不加仓；只降一档，不否决',
  };
}
