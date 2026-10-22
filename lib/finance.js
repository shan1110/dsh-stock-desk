/**
 * 今日投资「财务与估值」那六个接口的解析层。
 *
 * 为什么单开一个文件：这六块的字段名是 `f2030` 这种不含语义的编号，解析规则密集
 * （哪个是百分比、哪个是倍数、哪个字符串要 Number），塞进 `investoday.js` 会把
 * 那个文件的主题从「调用与缓存」变成「财务字典」。这里只做纯函数，输入是原始行、输出是带名字的事实。
 *
 * 三条贯穿全文件的实测结论（依据见 `docs/调研-接口口径实测.md`）：
 * 1. `finance/*` 的所有 f 字段都是**字符串**，`valuation-hist` 的同名字段却是数字 ——
 *    同一个字段两种类型，只能逐接口转换。不转的话 `"9" + "10"` 会拼成 `"910"`。
 * 2. `Rk` 是**行业排名【0-100】，100 = 全行业最有利**，不是「数值最大」。
 *    三只票交叉验证：毛利率都是各自行业第一的三只票 `f2030Rk` 全是 100；
 *    PE 最贵的 601127 `f2250Rk` 是 0，PE 5.1 的平安银行是 87.5。
 * 3. `RkHist` **不用**：文档叫「历史行业排名」，但实测自相矛盾 ——
 *    毛利率排名同样第一的 601127 是 87.5 而 600519 是 10.0。宁可自己按
 *    `val-indicators` 的 2500 个交易日算分位。
 *
 * @author cai shan
 * @date 2026-10-21 18:05
 */

/** 字符串转数字；null/空串返回 null，绝不返回 0（`Number(null)` 是 0，会把「没有」写成「零」） */
function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** `2026-06-30 00:00:00` → `2026-06-30` */
function dayOf(v) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v ?? ''));
  return m ? m[1] : null;
}

/** 取「指标值 + 行业排名」一对 */
function pair(row, code) {
  return { v: num(row?.[code]), rk: num(row?.[`${code}Rk`]) };
}

/**
 * 行业内位次的指标方向：`true` = 数值越大越有利。
 *
 * 估值类（PE/PB/PS/PCF/EV 系/PEG）是反过来 —— 越便宜越有利。
 * 这张表只在「自己要算同行位次」时用；接口自带的 `Rk` 已经按方向算好了，不需要它。
 */
export const PEER_DIR = {
  f2030: true, f2040: true, f2050: true, f2060: true, f2070: true, f2080: true,
  f2120: true, f2130: true, f2140: true, f2150: true, f2160: true, f2170: true, f2180: true,
  f2190: true, f2200: true, f2210: true, f2220: true, f2230: true,
  f2250: false, f2260: false, f2270: false, f2280: false, f2290: false, f2300: false,
  f2310: false, f2320: false, f2330: true, f2340: false, f2350: false, f2370: false,
  f2380: false, f2390: false, f2440: false, f2450: false, f2460: true, f2470: true, f2480: true,
};

/** 估值类指标的中文名，事实表与位次说明都要用 */
export const PEER_LABEL = {
  f2030: '毛利率', f2040: '营业利润率', f2050: '净利率', f2060: '净资产收益率', f2070: '资产收益率',
  f2080: '资本回报率', f2190: '现金负债率', f2200: '股东权益比率', f2210: '利息保障倍数',
  f2220: 'F 分数', f2230: 'Z 分数', f2240: 'M 分数', f2250: '市盈率', f2260: '预估市盈率',
  f2270: '市盈增长比', f2280: '市销率', f2290: '市净率', f2310: '企业价值倍数',
  f2320: '企业价值/收入', f2330: '格林布拉特收益率', f2340: '扣非市盈率', f2350: '周期调整市盈率',
  f2370: '股价/有形账面价值', f2380: '股价/自由现金流', f2390: '企业价值/EBIT', f2470: '股价/净流动资产价值',
};

/**
 * 算「我在同行里排第几」。
 *
 * 为什么自己算：`industry-compare` 实测返回的是**整个同行列表**（申万一级「汽车」327 家），
 * 不是「我的排名」。直接把它当排名用会读成「第 327 名」。
 *
 * @param {Array} rows 接口原始行，每行有 `stockCode` 与 `data`（该指标的数值）
 * @param {string} plain 6 位代码
 * @param {string} key 指标字段码，如 `f2030`，用来决定方向
 * @returns {{n:number, value:number, pos:number, better:number, worse:number, ties:number, dir:string}|null}
 */
export function peerRank(rows, plain, key) {
  const list = (Array.isArray(rows) ? rows : [])
    .map((r) => ({ code: String(r?.stockCode ?? ''), v: num(r?.data) }))
    .filter((r) => r.code && r.v !== null);
  const me = list.find((r) => r.code === String(plain));
  if (!me || list.length < 3) return null;
  const higherBetter = PEER_DIR[key] !== false;
  let better = 0;
  let ties = 0;
  for (const r of list) {
    if (r === me) continue;
    if (r.v === me.v) ties += 1;
    else if (higherBetter ? r.v > me.v : r.v < me.v) better += 1;
  }
  return {
    n: list.length,
    value: me.v,
    pos: better + 1,
    better,
    worse: list.length - better - ties - 1,
    ties,
    dir: higherBetter ? '越大越好' : '越小越好',
  };
}

/** `finance/valuation`：估值倍数 + 各自行业排名 + 大师估值综合得分 */
export function parseValuationFin(row) {
  if (!row) return null;
  const g = (c) => pair(row, c);
  const pe = g('f2250');
  const pb = g('f2290');
  const ps = g('f2280');
  const out = {
    pe: pe.v, peRk: pe.rk,
    peForecast: g('f2260').v, peForecastRk: g('f2260').rk,
    peg: g('f2270').v, pegRk: g('f2270').rk,
    ps: ps.v, psRk: ps.rk,
    pb: pb.v, pbRk: pb.rk,
    peDeducted: g('f2340').v, peDeductedRk: g('f2340').rk,
    pcf: g('f2380').v, pcfRk: g('f2380').rk,
    evEbitda: g('f2310').v, evEbitdaRk: g('f2310').rk,
    evSales: g('f2320').v, evSalesRk: g('f2320').rk,
    evEbit: g('f2390').v, evEbitRk: g('f2390').rk,
    ptbv: g('f2370').v, ptbvRk: g('f2370').rk,
    graham: g('f2330').v, grahamRk: g('f2330').rk,
    ncav: g('f2470').v, ncavRk: g('f2470').rk,
    score: num(row.f2530),
  };
  // 一个数都没解出来就当没这块，免得事实表出现一整节 null
  return Object.values(out).some((x) => x !== null) ? out : null;
}

/** `finance/profit-ability`：盈利能力（%）+ 行业排名 + 综合得分 */
export function parseProfit(row) {
  if (!row) return null;
  const out = {
    gross: pair(row, 'f2030').v, grossRk: pair(row, 'f2030').rk,
    opMargin: pair(row, 'f2040').v, opMarginRk: pair(row, 'f2040').rk,
    netMargin: pair(row, 'f2050').v, netMarginRk: pair(row, 'f2050').rk,
    roe: pair(row, 'f2060').v, roeRk: pair(row, 'f2060').rk,
    roa: pair(row, 'f2070').v, roaRk: pair(row, 'f2070').rk,
    roic: pair(row, 'f2080').v, roicRk: pair(row, 'f2080').rk,
    grahamCap: pair(row, 'f2090').v,
    icRoic: pair(row, 'f2100').v,
    score: num(row.f2500),
  };
  return Object.values(out).some((x) => x !== null) ? out : null;
}

/** `finance/growth-ability`：三年增速（%）+ 行业排名 + 综合得分 */
export function parseGrowth(row) {
  if (!row) return null;
  const out = {
    rev3y: pair(row, 'f2120').v, rev3yRk: pair(row, 'f2120').rk,
    epsGrowth: pair(row, 'f2130').v, epsGrowthRk: pair(row, 'f2130').rk,
    revGrowth: pair(row, 'f2140').v, revGrowthRk: pair(row, 'f2140').rk,
    dps3y: pair(row, 'f2150').v,
    epsDed3y: pair(row, 'f2160').v, epsDed3yRk: pair(row, 'f2160').rk,
    fcf3y: pair(row, 'f2170').v, fcf3yRk: pair(row, 'f2170').rk,
    bvps3y: pair(row, 'f2180').v, bvps3yRk: pair(row, 'f2180').rk,
    score: num(row.f2510),
  };
  return Object.values(out).some((x) => x !== null) ? out : null;
}

/**
 * `finance/financial-strength`：偿债与造假嫌疑。
 *
 * 注意 `f2220`（F 分数）/`f2230`（Z 分数）/`f2240`（M 分数）**没有排名字段**，
 * 接口只给数值。所以这三项只能落在「绝对值 + 行业条件化」那套里。
 */
export function parseStrength(row) {
  if (!row) return null;
  const out = {
    cashDebt: pair(row, 'f2190').v, cashDebtRk: pair(row, 'f2190').rk,
    equityRatio: pair(row, 'f2200').v, equityRatioRk: pair(row, 'f2200').rk,
    intCover: pair(row, 'f2210').v, intCoverRk: pair(row, 'f2210').rk,
    fScore: num(row.f2220),
    zScore: num(row.f2230),
    mScore: num(row.f2240),
    score: num(row.f2520),
  };
  return Object.values(out).some((x) => x !== null) ? out : null;
}

/** `basic-info`：行业归属要靠 `industry-compare`，这里只留公司自身的静态属性 */
export function parseBasic(row) {
  if (!row) return null;
  const out = {
    name: row.stockName ?? null,
    board: row.boardName ?? null,
    listDate: dayOf(row.listDate),
    sizeType: row.sizeType ?? null,
    style: row.styleClassification ?? null,
    growthStage: num(row.companyGrowthStage),
    sharesTotal: num(row.sharesTotal),
    sharesFloat: num(row.sharesFloat),
    marketCap: num(row.marketCap),
    marketCapFloat: num(row.marketCapFloat),
    // 主营简介常有两三百字，事实表里只留开头，够判断「它靠什么赚钱」
    business: String(row.mainBusiness ?? '').replace(/\s+/g, ' ').slice(0, 90) || null,
    listStatus: String(row.listStatus ?? '') || null,
  };
  return out;
}

/**
 * 三表：只留会被引用的行。
 *
 * `reportType` 实测有 `I`（中报）与 `Q1`（一季报），`fiscalPeriod` 是 6 与 3。
 * **中报是累计口径**，所以「Q2 单季」必须自己减出来 —— 直接把 Q1 与中报并列展示，
 * 用户会以为第二季度只赚了中报那么多。
 *
 * @param {{income?:Array, cash?:Array, balance?:Array}} raw 三个接口的原始行
 */
export function parseTables(raw) {
  const byDateDesc = (k) => (a, b) => String(b?.[k] ?? '').localeCompare(String(a?.[k] ?? ''));
  const inc = (raw.income ?? []).filter((r) => r && r.reportPeriodEnd).sort(byDateDesc('reportPeriodEnd'));
  const cfl = (raw.cash ?? []).filter((r) => r && r.reportDate).sort(byDateDesc('reportDate'));
  const bal = (raw.balance ?? []).filter((r) => r && r.reportPeriodEnd).sort(byDateDesc('reportPeriodEnd'));
  const i0 = inc[0] ?? null;
  const i1 = inc[1] ?? null;
  const c0 = cfl[0] ?? null;
  const b0 = bal[0] ?? null;
  if (!i0 && !c0 && !b0) return null;

  // Q2 单季 = 中报累计 − 一季报累计。只有当两期确实是「同一年的中报 + 一季报」时才算，
  // 否则（比如两份年报）减出来是没有意义的数。
  const singleQuarter = (() => {
    if (!i0 || !i1) return null;
    const p0 = dayOf(i0.reportPeriodEnd);
    const p1 = dayOf(i1.reportPeriodEnd);
    if (!p0 || !p1 || p0.slice(0, 4) !== p1.slice(0, 4)) return null;
    if (i0.reportType === i1.reportType) return null;
    const rev = num(i0.revenue);
    const rev1 = num(i1.revenue);
    const np = num(i0.netProfit);
    const np1 = num(i1.netProfit);
    if (rev === null || rev1 === null || np === null || np1 === null) return null;
    return { period: p0, revenue: rev - rev1, netProfit: np - np1, from: p1 };
  })();

  return {
    income: i0 ? {
      period: dayOf(i0.reportPeriodEnd),
      type: i0.reportType ?? null,
      fiscalPeriod: num(i0.fiscalPeriod),
      revenue: num(i0.revenue),
      costOfRevenue: num(i0.costOfRevenue),
      operatingProfit: num(i0.operatingProfit),
      profitBeforeTax: num(i0.profitBeforeTax),
      netProfit: num(i0.netProfit),
      netProfitParent: num(i0.netProfitParent),
      netProfitMinority: num(i0.netProfitMinority),
      epsBasic: num(i0.epsBasic),
    } : null,
    /**
     * 上一期（通常是同年一季报）。只留能被「由盈转亏」判据用到的三项。
     *
     * 为什么要它：`income` 是中报累计口径，光看它是正是负看不出「这一季变坏了」——
     * 中报还赚一点、但一季度赚得多，说明二季度在亏。601127 就是这种：一季度盈利、
     * 中报亏二十多亿，只看中报会读成「一直亏」。
     */
    prev: i1 ? {
      period: dayOf(i1.reportPeriodEnd),
      type: i1.reportType ?? null,
      revenue: num(i1.revenue),
      netProfit: num(i1.netProfit),
    } : null,
    singleQuarter,
    cash: c0 ? {
      period: dayOf(c0.reportDate),
      type: c0.reportType ?? null,
      cfo: num(c0.cfo),
      cfi: num(c0.cfi),
      cff: num(c0.cff),
      cashBegin: num(c0.cashBeginPeriod),
      cashEnd: num(c0.cashEndPeriod),
      netIncrease: num(c0.netCashIncrease),
      cashPaidDividendInterest: num(c0.cashPaidDividendInterest),
    } : null,
    balance: b0 ? {
      period: dayOf(b0.reportPeriodEnd),
      type: b0.reportType ?? null,
      totalAssets: num(b0.totalAssets),
      totalLiabilities: num(b0.totalLiabilities),
      totalEquity: num(b0.totalEquity),
      equityParent: num(b0.equityParent),
      cash: num(b0.cashAndEquiv),
      inventory: num(b0.inventory),
      accountsReceivable: num(b0.accountsReceivable),
      notesPayable: num(b0.notesPayable),
      goodwill: num(b0.goodwill),
      retainedEarnings: num(b0.retainedEarnings),
      shortTermBorrowing: num(b0.shortTermBorrowing),
      longTermBorrowing: num(b0.longTermBorrowing),
    } : null,
  };
}

/**
 * `institutional-research`：机构调研记录。
 *
 * 这个接口的价值全在 `irActivityContent` —— 实测 2004~4191 字的问答原文，
 * 里面有「公司今年上半年由盈转亏的原因之一是减值的影响」这种一手解释。
 * 研报是别人写的，这段是公司自己说的，所以哪怕只截 500 字也要进事实表。
 *
 * @param {Array} rows 原始行
 * @param {number} [total] totalCount
 */
export function parseInst(rows, total) {
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && r.publishDate)
    .sort((a, b) => String(b.publishDate).localeCompare(String(a.publishDate)));
  if (!list.length) return null;
  const r0 = list[0];
  // researchInstitutionName 是逗号拼起来的一整串，家数要自己数
  const names = String(r0.researchInstitutionName ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const content = String(r0.irActivityContent ?? '').replace(/\s+/g, ' ').trim();
  return {
    n: list.length,
    total: total ?? list.length,
    date: dayOf(r0.publishDate),
    start: dayOf(r0.researchStartDate),
    end: dayOf(r0.researchEndDate),
    instCount: names.length,
    instNames: names.slice(0, 10),
    title: String(r0.title ?? '').slice(0, 40) || null,
    contentLen: content.length,
    content: content.slice(0, 500) || null,
  };
}

/**
 * `special-notices`：ST / 退市 / 摘帽。
 *
 * 实测三只票各只有 2 行、都是上市初期的记录、`stStatus` 都是 1（无特别处理）。
 * 所以这块的正确用法是**一票否决门**：命中才展开，没命中事实表只写一行。
 * 注意这里 `listStatus` 返回的是**数字**，而 `basic-info` 里同名字段是字符串。
 *
 * @param {Array} rows 原始行
 */
export function parseNotices(rows) {
  const list = (Array.isArray(rows) ? rows : []).filter(Boolean);
  if (!list.length) return { n: 0, hit: false, st: null, lastChange: null, reason: null, cancelDate: null };
  const sorted = [...list].sort((a, b) => String(b.changeDate ?? '').localeCompare(String(a.changeDate ?? '')));
  const r0 = sorted[0];
  const st = num(r0.stStatus);
  const ls = num(r0.listStatus);
  // 2 ST / 3 *ST / 4 PT / 6 退市整理 都算命中；listStatus 6 特别处理 / 8 退市整理也算
  const hit = (st !== null && [2, 3, 4, 6].includes(st)) || (ls !== null && [6, 8].includes(ls));
  const cancel = dayOf(r0.stCancelAnnounceDate) ?? dayOf(r0.cancelDate);
  return {
    n: list.length,
    hit,
    st,
    listStatus: ls,
    lastChange: dayOf(r0.changeDate),
    reason: r0.changeReason ? String(r0.changeReason).slice(0, 20) : null,
    cancelDate: cancel,
  };
}

/** 金融业判别：这几类公司的杠杆与偿债指标与实业不可比（实测平安银行利息保障 0.71、Z 分 0.12） */
export function isFinancial(industryName, business) {
  return /银行|保险|证券|信托|期货|金融|存款|贷款|承兑|信用证|资产管理/.test(`${industryName ?? ''}${business ?? ''}`);
}

/**
 * 「能不能买」的财务层判定。
 *
 * 为什么必须由代码判：buy 这一问原来只看技术面（形态边缘 / 位置 / 触发 / 盈亏比），
 * 财报好坏完全没参与。于是会出现「破产风险分数在危险区、经营现金流负一百多亿、
 * 留存收益是负的，但形态边缘成立 → 结论『可以买』」。财务这一层是**可判定的**
 * （有明确门槛和实测值），所以判定权归代码，模型只负责把它讲成人话。
 *
 * 规则按严重度排序，命中即按下面的次序定档，不再往下走：
 *   一票否决（ST／退市） > 硬伤 2 条以上 → 不行 > 硬伤 1 条 → 等一下
 *   > 增长背离 / 利润没现金 / 估值双高 → 等一下 > 通过 → 可以
 *
 * 注意这不是价格预测：它说的是「按这些报表数字，该不该用『买』这个动作」，
 * 技术上完全可能有反弹。事实表里必须把这层边界写清楚，否则会被读成「这只票不会涨」。
 *
 * @param {object} iv `investodaySnapshot().data`
 * @returns {{verdict:string, tone:string, codes:string[], hits:Array<{code:string,id:string,text:string}>, hard:number, note:string}}
 *   `verdict` 的取值限定在 ADVICE_VERDICT.buy 里：可以 / 等一下 / 不行 / 数据不够
 */
export function buyGate(iv) {
  const NO = { verdict: '数据不够', tone: 'unknown', codes: [], hits: [], hard: 0, note: '没有财务数据，这一问只能答「数据不够」' };
  if (!iv || (!iv.fin && !iv.notices)) return NO;

  const fin = iv.fin ?? {};
  const tables = fin.tables ?? {};
  const inc = tables.income ?? null;
  const cfl = tables.cash ?? null;
  const bal = tables.balance ?? null;
  const strength = fin.strength ?? {};
  const growth = fin.growth ?? {};
  const financial = Boolean(iv.financial);

  const hits = [];
  const add = (code, text) => hits.push({ code, id: `BUY.${code}`, text });

  // 一票否决：ST / 退市整理
  if (iv.notices?.hit) {
    add('st', '命中风险警示（ST／退市整理），一票否决，财务再好也不买');
    return {
      verdict: '不行', tone: 'bad', codes: ['st'], hits, hard: 99,
      note: '这一条不需要别的理由，也不需要再看估值与技术面',
    };
  }

  // 一条可判的数字都没有时不能判「可以」—— 那等于把「没数据」当成「没问题」。
  // 601127 那种九项齐全的票不会走到这里；走到这里的通常是三表全挂了、只剩公告。
  const has = (x) => Number.isFinite(x);
  const judged = (has(strength.zScore) ? 1 : 0) + (has(cfl?.cfo) ? 1 : 0)
    + (has(bal?.retainedEarnings) ? 1 : 0) + (has(bal?.totalAssets) ? 1 : 0)
    + (has(growth.revGrowth) ? 1 : 0) + (has(iv.valuation?.pePct) ? 1 : 0);
  if (!judged) {
    return {
      verdict: '数据不够', tone: 'unknown', codes: [], hits: [], hard: 0,
      note: '报表这一块没取到（三表与财务指标都空），这一问只能答「数据不够」——不能当成「没问题」',
    };
  }

  // ---- 硬伤：三条独立的「报表本身有问题」，命中几条决定档位
  let hard = 0;
  if (!financial && Number.isFinite(strength.zScore) && strength.zScore < 1.81) {
    hard += 1;
    add('z', `破产风险分数 ${strength.zScore.toFixed(2)}，低于一点八一属高风险区`);
  }
  if (Number.isFinite(cfl?.cfo) && cfl.cfo < 0 && Number.isFinite(inc?.netProfit) && inc.netProfit < 0) {
    hard += 1;
    add('cfo', '经营现金流与净利润同时为负 —— 经营在失血，账上也在亏');
  }
  if (Number.isFinite(bal?.retainedEarnings) && bal.retainedEarnings < 0) {
    hard += 1;
    add('retained', '留存收益为负，累计未分配利润还是亏的（分红与自我造血都谈不上）');
  }
  if (!financial && Number.isFinite(bal?.totalAssets) && bal.totalAssets > 0
    && Number.isFinite(bal?.totalLiabilities) && (bal.totalLiabilities / bal.totalAssets) * 100 > 70) {
    hard += 1;
    add('debt', `资产负债率 ${((bal.totalLiabilities / bal.totalAssets) * 100).toFixed(1)}%，高于七成算杠杆偏高`);
  }

  if (hard >= 2) {
    return {
      verdict: '不行', tone: 'bad', codes: hits.map((h) => h.code), hits, hard,
      note: `命中 ${hard} 条报表硬伤（两条以上判「不行」）。这是财务层的结论，不是价格预测 —— `
        + '技术上可能有反弹，但按这些数字不该用「买」这个动作',
    };
  }

  // ---- 软伤：只有一条或以下时按这三条判「等一下」
  let wait = false;
  if (Number.isFinite(growth.revGrowth) && Number.isFinite(growth.epsGrowth)
    && growth.revGrowth > 10 && growth.epsGrowth < 0) {
    wait = true;
    add('diverge', `收入还在涨（${growth.revGrowth.toFixed(1)}%）而每股收益在降（${growth.epsGrowth.toFixed(1)}%），增长没换成利润`);
  }
  if (Number.isFinite(cfl?.cfo) && cfl.cfo < 0 && Number.isFinite(inc?.netProfit) && inc.netProfit > 0) {
    wait = true;
    add('profitNoCash', '账面是赚的，经营现金流却是负的 —— 利润没有现金支撑');
  }
  const pePct = iv.valuation?.pePct;
  const pbPct = iv.valuation?.pbPct;
  if (Number.isFinite(pePct) && Number.isFinite(pbPct) && pePct > 85 && pbPct > 85) {
    wait = true;
    add('expensive', `市盈率处在历史 ${Math.round(pePct)}% 分位、市净率 ${Math.round(pbPct)}% 分位，两个都偏贵`);
  }

  if (hard === 1 || wait) {
    return {
      verdict: '等一下', tone: 'warn', codes: hits.map((h) => h.code), hits, hard,
      note: hard === 1
        ? '有 1 条报表硬伤，不构成一票否决但足够让人等：先把这条弄清楚再谈买'
        : '报表没到「不行」的地步，但有需要先解释清楚的地方',
    };
  }

  return {
    verdict: '可以', tone: 'ok', codes: [], hits, hard: 0,
    note: '报表这一层没有拦住它的理由（这不等于价格会涨，技术面与位置另说）',
  };
}

/**
 * 「该不该卖」的财务层判定 —— 只回答「这家公司是不是已经在实质变坏」。
 *
 * 为什么不复用 buyGate：两者的判据不是同一个东西的反面。
 * 「不值得买」可能是单纯因为贵（估值 85 分位）；「该卖」问的是**基本面有没有实质恶化**。
 * 一只票可以「贵到不该买」而「公司还好好的，拿着没问题」。
 *
 * 另一条边界：这个结论只管公司，不管价格。跌破止损位是另一套（技术层），
 * 两者并列给出，不合并成一个「卖」字。
 *
 * 恶化条数（都是可判的硬事实，不含预期）：
 *   ① 由盈转亏（上一期是正的、这一期是负的 —— 中报累计口径看不出「一直亏」还是「刚亏」）
 *   ② 经营现金流为负
 *   ③ 破产风险分数 < 1.81
 *   ④ 留存收益为负
 *   ⑤ 机构在大幅下修盈利预测（下修超过三成）—— 这条是**别人的预期**，不是事实，措辞里必须写明
 *
 * 档位：ST → 该卖；恶化 ≥ 2 条 → 分批减；≤ 1 条 → 继续拿。
 * 没有持仓时返回 `applicable: false`，这一问不适用，也就不参与后面压上限。
 *
 * @param {object} iv `investodaySnapshot().data`
 * @param {{held?:boolean}|null} position 用户的持仓
 * @returns {{applicable:boolean, verdict:string|null, tone:string, codes:string[], hits:Array<{code:string,id:string,text:string}>, hard:number, note:string}}
 */
export function sellGate(iv, position) {
  const notHeld = {
    applicable: false, verdict: null, tone: 'unknown', codes: [], hits: [], hard: 0,
    note: '你没有这只票，这一问不适用（不是「该卖」也不是「继续拿」）',
  };
  if (!position?.held) return notHeld;
  if (!iv || (!iv.fin && !iv.notices)) {
    return {
      applicable: true, verdict: '数据不够', tone: 'unknown', codes: [], hits: [], hard: 0,
      note: '没有财务报表数据，这一问只能答「数据不够」',
    };
  }

  const fin = iv.fin ?? {};
  const tables = fin.tables ?? {};
  const inc = tables.income ?? null;
  const prev = tables.prev ?? null;
  const cfl = tables.cash ?? null;
  const bal = tables.balance ?? null;
  const strength = fin.strength ?? {};
  const financial = Boolean(iv.financial);

  const hits = [];
  const add = (code, text) => hits.push({ code, id: `SELL.${code}`, text });

  // 一票否决：退市风险下不赌「能不能翻身」
  if (iv.notices?.hit) {
    add('st', '命中风险警示（ST／退市整理），这一条本身就够了，不用再数别的');
    return {
      applicable: true, verdict: '该卖', tone: 'bad', codes: ['st'], hits, hard: 99,
      note: '退市风险是「先退出再想」的场景，不适用「等财报转好」',
    };
  }

  let hard = 0;
  // ① 由盈转亏：上一期正、这一期负。只看中报是负的会把它读成「一直亏」
  if (Number.isFinite(prev?.netProfit) && prev.netProfit > 0
    && Number.isFinite(inc?.netProfit) && inc.netProfit < 0) {
    hard += 1;
    const q = tables.singleQuarter;
    add('turnLoss', `${prev.period ?? '上一期'}还是盈利 ${(prev.netProfit / 1e8).toFixed(2)} 亿，`
      + `${inc.period ?? '本期'}变成亏损 ${(Math.abs(inc.netProfit) / 1e8).toFixed(2)} 亿`
      + `${Number.isFinite(q?.netProfit) ? `（单季亏 ${(Math.abs(q.netProfit) / 1e8).toFixed(2)} 亿）` : ''}`);
  }
  // ② 经营现金流为负
  if (Number.isFinite(cfl?.cfo) && cfl.cfo < 0) {
    hard += 1;
    add('cfo', `经营现金流 ${(cfl.cfo / 1e8).toFixed(2)} 亿 —— 主营业务本身在往外掏钱`);
  }
  // ③ 破产风险
  if (!financial && Number.isFinite(strength.zScore) && strength.zScore < 1.81) {
    hard += 1;
    add('z', `破产风险分数 ${strength.zScore.toFixed(2)}，低于一点八一属高风险区`);
  }
  // ④ 留存收益
  if (Number.isFinite(bal?.retainedEarnings) && bal.retainedEarnings < 0) {
    hard += 1;
    add('retained', `留存收益 ${(bal.retainedEarnings / 1e8).toFixed(2)} 亿 —— 历史上赚的钱还没填平亏空`);
  }
  // ⑤ 机构在下修预期（别人的判断，措辞里要写明）
  const cut = iv.reports?.latest?.epsCutPct;
  if (Number.isFinite(cut) && cut < -30) {
    hard += 1;
    add('epsCut', `机构把明年的每股收益预测下修了 ${Math.abs(cut).toFixed(1)}%（这是别人的预期，不是已发生的事实）`);
  }

  if (hard >= 2) {
    return {
      applicable: true, verdict: '分批减', tone: 'warn', codes: hits.map((h) => h.code), hits, hard,
      note: `命中 ${hard} 条基本面恶化（两条以上判「分批减」）。这是「公司层面在变坏」，`
        + '不是「股价会跌」；要不要一次清掉，还要看技术层的止损位与你的成本',
    };
  }
  if (hard === 1) {
    return {
      applicable: true, verdict: '继续拿', tone: 'mid', codes: hits.map((h) => h.code), hits, hard,
      note: '只有一条需要盯着的，够不上「减」；把它当成下一份财报要重点核对的那一项',
    };
  }
  return {
    applicable: true, verdict: '继续拿', tone: 'ok', codes: [], hits, hard: 0,
    note: '报表这一层没有变坏的证据（这不等于股价不会跌，技术面的止损另算）',
  };
}

/**
 * 财务体检的分档结论。
 *
 * 核心原则：**能拿到同行分位就用分位，拿不到才退回绝对值，且金融业跳过杠杆类**。
 * 这条原则是被实测逼出来的：一刀切的「利息保障倍数 < 2 → 偿债偏弱」会把平安银行判成
 * 偿债危险，而 0.71 对银行是常态；「Z 分数 < 1.81 → 破产区」同样会把所有银行判成破产。
 *
 * @param {object} fin 合并后的财务事实（profit / growth / strength / peers）
 * @param {boolean} financial 是否金融业
 * @returns {Array<{key:string, label:string, tone:string, text:string}>}
 */
export function financeVerdicts(fin, financial) {
  const out = [];
  const pct = (v) => (Number.isFinite(v) ? `${v.toFixed(1)}%` : null);

  /** 有行业位次就报位次，没有就报数值 */
  const byPeer = (label, value, peer, unit) => {
    const v = unit === '%' ? pct(value) : (Number.isFinite(value) ? value.toFixed(2) : null);
    if (!v) return null;
    if (peer && peer.n >= 5) return `${label} ${v}，同行 ${peer.n} 家里排第 ${peer.pos}`;
    return `${label} ${v}`;
  };

  const p = fin.profit ?? {};
  const g = fin.growth ?? {};
  const s = fin.strength ?? {};
  const peerOf = (k) => fin.peers?.[k] ?? null;

  // 盈利能力：优先用接口自带的 Rk（它就是行业排名，省一次计算）
  if (Number.isFinite(p.roe)) {
    const rk = p.roeRk;
    const tone = rk !== null && rk >= 66 ? 'good' : rk !== null && rk < 33 ? 'bad' : 'mid';
    out.push({
      key: 'roe', label: '净资产收益率', tone,
      text: `${pct(p.roe)}${rk !== null ? `，行业排名 ${Math.round(rk)} 分位（100 分是同行最好）` : ''}`,
    });
  }
  if (Number.isFinite(p.netMargin)) {
    out.push({
      key: 'netMargin', label: '净利率', tone: p.netMargin > 10 ? 'good' : p.netMargin < 0 ? 'bad' : 'mid',
      text: `${pct(p.netMargin)}${p.netMarginRk !== null ? `，行业 ${Math.round(p.netMarginRk)} 分位` : ''}`
        + '（每 100 元收入最后留下几元净利润）',
    });
  }
  if (Number.isFinite(p.gross)) {
    out.push({ key: 'gross', label: '毛利率', tone: 'neutral', text: byPeer('毛利率', p.gross, peerOf('f2030'), '%') ?? `${pct(p.gross)}` });
  }

  // 成长：营收增速与净利增速分开说 —— 实测 601127 营收 +49.97% 而净利 −12.14%，只报一个会误判
  if (Number.isFinite(g.revGrowth) || Number.isFinite(g.epsGrowth)) {
    const parts = [];
    if (Number.isFinite(g.revGrowth)) parts.push(`营收 ${pct(g.revGrowth)}`);
    if (Number.isFinite(g.epsGrowth)) parts.push(`每股收益 ${pct(g.epsGrowth)}`);
    const diverging = Number.isFinite(g.revGrowth) && Number.isFinite(g.epsGrowth)
      && g.revGrowth > 10 && g.epsGrowth < 0;
    out.push({
      key: 'growth', label: '增长', tone: diverging ? 'bad' : (g.revGrowth > 20 && g.epsGrowth > 20 ? 'good' : 'mid'),
      // 这句话是本轮的判决点：营收涨、利润降 = 增长没换成钱，比单纯「增速下滑」严重
      text: `${parts.join('、')}${diverging ? ' —— 收入在涨而利润在降，增长没有换成利润' : ''}`,
    });
  }

  // 现金流：利润有没有现金支撑。601127 实测营收 574.9 亿、经营现金流 −123.8 亿
  const cfo = fin.tables?.cash?.cfo;
  const netProfit = fin.tables?.income?.netProfit;
  if (Number.isFinite(cfo)) {
    const yi = (v) => `${(v / 1e8).toFixed(2)} 亿`;
    let text = `经营现金流 ${yi(cfo)}`;
    let tone = cfo > 0 ? 'good' : 'bad';
    if (Number.isFinite(netProfit) && netProfit > 0 && cfo < 0) {
      text += `，而净利润是正的 ${yi(netProfit)} —— 账面赚钱但现金在流出`;
      tone = 'bad';
    } else if (Number.isFinite(netProfit) && netProfit < 0 && cfo < 0) {
      text += `，净利润也是负的 ${yi(netProfit)} —— 两头都在失血`;
      tone = 'bad';
    }
    out.push({ key: 'cfo', label: '现金', tone, text });
  }

  // 杠杆与偿债：金融业整段跳过
  if (financial) {
    out.push({
      key: 'leverage', label: '杠杆', tone: 'neutral',
      text: '金融业——资产负债率、利息保障倍数、破产风险分数对它没有可比含义，这几项不判',
    });
  } else {
    if (Number.isFinite(s.intCover)) {
      out.push({
        key: 'intCover', label: '利息保障', tone: s.intCover < 2 ? 'bad' : s.intCover > 5 ? 'good' : 'mid',
        text: `利息保障倍数 ${s.intCover.toFixed(2)}（利润是利息的几倍；小于 2 说明还利息都吃力）`,
      });
    }
    if (Number.isFinite(s.zScore)) {
      out.push({
        key: 'z', label: '破产风险', tone: s.zScore < 1.81 ? 'bad' : s.zScore > 2.99 ? 'good' : 'mid',
        text: `Z 分数 ${s.zScore.toFixed(2)}（低于 1.81 属高风险区，高于 2.99 属安全区）`,
      });
    }
    const debtRatio = Number.isFinite(fin.tables?.balance?.totalAssets) && fin.tables.balance.totalAssets > 0
      && Number.isFinite(fin.tables.balance.totalLiabilities)
      ? (fin.tables.balance.totalLiabilities / fin.tables.balance.totalAssets) * 100 : null;
    if (debtRatio !== null) {
      out.push({
        key: 'debt', label: '负债率', tone: debtRatio > 70 ? 'bad' : debtRatio < 40 ? 'good' : 'mid',
        text: `${debtRatio.toFixed(1)}%（总负债 ÷ 总资产；高于 70% 算杠杆偏高）`,
      });
    }
  }

  return out;
}
