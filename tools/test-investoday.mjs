/**
 * 今日投资数据客户端自检（开发用）
 * 用法：node tools/test-investoday.mjs
 *       IV_LIVE=1 node tools/test-investoday.mjs   # 额外跑一次真实接口（会扣额度）
 *
 * 四层，各管一件事：
 * 1. 数值清洗 —— 它是「null 变 0」的重灾区：最新那篇研报的 targetPrice 就是 null，
 *    第一版直接显示成「目标价 0 元」。这一层就是钉住这个 bug。
 * 2. 分位 —— 历史分位是本项目自己算的（它的文档说带分位，实际只给原始值），
 *    所以负数 PE、样本太少这几条边界必须自己兜。
 * 3. 瘦身 —— 五个接口的原始行 → 事实表要用的那几十个字段，不能漏也不能瞎补。
 * 4. 失败路径 —— 没 key / 错 key / 网络断，都必须返回失败对象而不是抛异常，
 *    因为调用点在 Promise.all 里，抛出去会让整份分析失败。
 */
import {
  investodaySnapshot, slimSnapshot, pctRank, median, clearInvestodayCache, classifyError, isStaleByDate,
  cacheStillFresh, ivCacheFilePath, flushIvCache, resetInvestodayMemory, IV_CACHE_VERSION,
  ivCacheKey, IV_FULL_QUOTA,
} from '../lib/investoday.js';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateNarration, ADVICE_VERDICT, ADVICE_ORDER } from '../lib/narrate.js';
import { redactConfig, normalizeConfig, defaultConfig } from '../lib/store.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

// 一条真实的 601127 研报（2026-09-08 西部证券），targetPrice 为 null 是实测遇到的
const REPORT = {
  date: '2026-09-08 00:00:00', stockCode: '601127', stockName: '赛力斯',
  institutionName: '西部证券', reportTitle: '赛力斯2026中报点评：产品端提升大单品持续经营能力 26H2力争扭亏为盈',
  ratingDescription: '买入', ratingDescriptionPrev: '买入',
  targetPrice: null, targetPriceEx: 64.064, targetPriceExPrev: 118.1244,
  epsForecastT1: 0.8869, epsForecastT1Prev: 4.8273,
  netProfitForecastT1: 1545000000, peForwardT1: 55.5643, peForwardT2: 19.3172, peForwardT3: 15.8121,
};

console.log('\n【1】数值清洗：null 不许变成 0');
{
  const d = slimSnapshot({ reportRows: [REPORT] });
  check('targetPrice 为 null 时退到除权目标价', d.reports.latest.target === 64.064, String(d.reports.latest.target));
  const d2 = slimSnapshot({ reportRows: [{ ...REPORT, targetPrice: null, targetPriceEx: null }] });
  check('两个目标价都缺时给 null 而不是 0', d2.reports.latest.target === null, String(d2.reports.latest.target));
  check('盈利预测下修幅度算的是相对变化', Math.round(d.reports.latest.epsCutPct) === -82, String(d.reports.latest.epsCutPct));
  check('上次没有 EPS 时不下结论', slimSnapshot({ reportRows: [{ ...REPORT, epsForecastT1Prev: null }] }).reports.latest.epsCutPct === null);
  const flow = slimSnapshot({ flowRows: [{ date: '2026-10-20 00:00:00', mainNetInflow: null, controlRatio: 0 }] });
  check('没有资金流数据时 main1 是 null 不是 0', flow.flow.main1 === null, String(flow.flow.main1));
  check('一条都拼不出来时返回 null（上层据此落空这一节）', slimSnapshot({}) === null);
}

// 融资融券 / 龙虎榜 / 研报舆情：三节的形状与单位（实盘 sz002739 抓到的问题都要能挡住）
{
  // 21 个交易日，余额从 12.0 亿降到 11.5 亿；最近 5 日净买入 -2928.8 万
  const day = (i) => `2026-${String(10 - Math.floor(i / 30)).padStart(2, '0')}-${String(21 - i).padStart(2, '0')} 00:00:00`;
  const marginRows = Array.from({ length: 21 }, (_, i) => ({
    date: `2026-09-${String(15 + i).padStart(2, '0')} 00:00:00`,
    marginBalance: 1_200_000_000 - i * 2_500_000,
    marginBuyAmount: 50_000_000 - i * 100_000,
    marginRepayAmount: 55_000_000 - i * 100_000,
    shortBalanceVolume: 344_950,
  }));
  const mg = slimSnapshot({ marginRows }).margin;
  // 行按日期倒序排过再取最新：上面造的序列里 i 越大日期越晚，余额也随之下降
  check('融资余额按日期取最新一日（不是数组第一条）', mg.balance === 1_150_000_000, String(mg.balance));
  check('余额比 20 日前是负的（余额在降）', mg.chg20 < 0 && mg.chg20 > -10, String(mg.chg20));
  check('融资净买入是「买入 − 偿还」，逐行配对', mg.net === -5_000_000, String(mg.net));
  check('融资净买入不会因为缺字段而伪造成 0',
    slimSnapshot({ marginRows: [{ date: '2026-10-20 00:00:00', marginBalance: 1e9 }] }).margin.net === null);
  check('没有融资融券数据时整节落空', slimSnapshot({ flowRows: [{ date: '2026-10-20', mainNetInflow: 1 }] }).margin === null);

  // ---- 个股诊断（股票综合得分）：四维 + 参照
  // 真数据取自 2026-10-22 的 sz002739，字段名与顺序与接口返回一致
  const SCORE = {
    stockCode: '002739', stockName: '儒意电影',
    idu4Lv1Name: '传媒', idu4Lv2Name: '影视院线', idu4Lv3Name: '院线',
    score: '61.6703', scoreAvg: '63.5289',
    skillScore: '57.0862', skillScoreAvg: '68.6865',
    emotionScore: '54.1032', emotionScoreAvg: '70.5580',
    financeScore: '67.2487', financeScoreAvg: '59.7682',
    industryScore: '37.7902', industryScoreAvg: '53.0644',
  };
  const dg = slimSnapshot({ scoreRow: SCORE }).diagnosis;
  check('四维都解析出来，顺序是 财务/技术/情绪/赛道',
    dg.items.map((x) => x.key).join(',') === 'fin,tech,emotion,ind', dg.items.map((x) => x.key).join(','));
  check('每项都算出了与参照的差（不得只搬数值）',
    dg.items.every((x) => Number.isFinite(x.delta)), JSON.stringify(dg.items.map((x) => x.delta)));
  check('差额方向正确：财务高于参照、其余低于参照',
    dg.items.find((x) => x.key === 'fin').delta > 0 && dg.items.filter((x) => x.key !== 'fin').every((x) => x.delta < 0));
  check('字符串数字被转成数（接口全部返回 String）', typeof dg.total === 'number' && typeof dg.items[0].score === 'number');
  check('最靠上/最靠下由代码排序得出，不是写死的',
    dg.best.label === '财务面' && dg.worst.label === '情绪面', `${dg.best.label}/${dg.worst.label}`);
  check('行业三级名都留下', dg.industry.lv1 === '传媒' && dg.industry.lv3 === '院线', JSON.stringify(dg.industry));
  check('只有一维有差值时不说「最靠下」（避免把同一项说两遍）',
    (() => {
      const one = slimSnapshot({ scoreRow: { ...SCORE, skillScore: null, skillScoreAvg: null, emotionScore: null, emotionScoreAvg: null, industryScore: null, industryScoreAvg: null } }).diagnosis;
      return one.items.length === 1 && one.best && one.worst === null;
    })());
  check('整行空时这一节落空（不许造一个全 0 的诊断）',
    slimSnapshot({ scoreRow: { stockName: '空壳' } }).diagnosis === null);
  check('个股诊断能单独撑起一份快照（别的接口全挂也不许整份落空）',
    slimSnapshot({ scoreRow: SCORE }) !== null);

  // 同一个上榜日给 5 条记录：不能写成「5 次上榜」
  const dtRows = [
    { date: '2026-08-17 00:00:00', abnormalType: '日跌幅偏离值达7%', deviationPct: -10.55, amount: '2108485917' },
    { date: '2026-08-17 00:00:00', abnormalType: '日跌幅偏离值达7%', deviationPct: -10.55, amount: '2108485917' },
    { date: '2026-08-17 00:00:00', abnormalType: '连续三日跌幅偏离累计达20%', deviationPct: -20.01, amount: '2108485917' },
    { date: '2026-06-02 00:00:00', abnormalType: '日涨幅偏离值达7%', deviationPct: 9.1, amount: '1000000000' },
  ];
  // 只有龙虎榜时不单独出快照：这份数据的价值是「配合别的节解释异动」，
  // 单独一节凑不出结论，上层据此落空整块（而不是显示一份只有一行龙虎榜的体检）
  check('只有龙虎榜时整份快照仍是 null', slimSnapshot({ dtRows }) === null);
  const dt = slimSnapshot({ dtRows, flowRows: [{ date: '2026-10-20 00:00:00', mainNetInflow: 1 }] }).dtBoard;
  check('同一天的同类型异动只算一条', dt.n === 3, String(dt.n));
  check('上榜日数与记录条数分开算', dt.days === 2, String(dt.days));
  check('成交额是字符串也能转成数', dt.latest.amount === 2108485917, String(dt.latest.amount));
  check('不再输出量（单位存疑，实测量与成交额对不上）', !('volume' in dt.latest), JSON.stringify(dt.latest));

  // 舆情原文带 markdown 与 <br/>：进事实表之前必须剥干净
  const st = slimSnapshot({
    sentRows: [{
      date: '2026-10-12 00:00:00',
      title: 'AI浪潮下传媒内容与聚合平台价值重估',
      comScore: 3.2, sentiment: 5, minRelevance: 3,
      keyReason: 'AI智能复利，内容资产复用',
      investmentOpportunity: '- **智能复利机制**：关注建立AIOS系统的企业。<br/>- **优质IP内容资产**：边际改善。',
      investmentRisk: '- **AI产品商业化不及预期**：若未如期显现。<br/>- **地缘政治变化**：政策波动。',
    }, { date: '2026-09-28 00:00:00', comScore: -1, sentiment: -2 }],
  }).sentiment;  check('情绪分与均值都保留', st.latest.score === 3.2 && Math.abs(st.avgScore - 1.1) < 1e-9, String(st.avgScore));
  check('偏正面 / 偏负面分别计数', st.pos === 1 && st.neg === 1, `${st.pos}/${st.neg}`);
  check('机会里的加粗与 <br/> 被剥掉', !/\*|<br/i.test(st.latest.opportunity), st.latest.opportunity);
  check('列表符号换成空格后仍是通顺的一句话',
    st.latest.opportunity.startsWith('智能复利机制'), st.latest.opportunity);
  check('风险同样处理', !/\*|<br/i.test(st.latest.risk) && st.latest.risk.includes('AI产品商业化不及预期'), st.latest.risk);
  check('机会与风险都截断到 80 字以内', st.latest.opportunity.length <= 81 && st.latest.risk.length <= 81,
    `${st.latest.opportunity.length}/${st.latest.risk.length}`);
}

console.log('\n【2】分位：自己算的那一份');
{
  const vals = Array.from({ length: 100 }, (_, i) => i + 1);
  check('最小值分位 1%', Math.round(pctRank(vals, 1)) === 1, String(pctRank(vals, 1)));
  check('中位数分位 50%', Math.round(pctRank(vals, 50)) === 50, String(pctRank(vals, 50)));
  check('最大值分位 100%', Math.round(pctRank(vals, 100)) === 100, String(pctRank(vals, 100)));
  check('负数 PE 不参与分位（亏损股的 PE 没有意义）', pctRank([-5, ...vals], -5) === null, String(pctRank([-5, ...vals], -5)));
  check('样本不足 20 个不给分位', pctRank([1, 2, 3], 2) === null, String(pctRank([1, 2, 3], 2)));
  check('中位数：偶数个取中间两个的平均', median([1, 2, 3, 4]) === 2.5, String(median([1, 2, 3, 4])));
  check('中位数：空数组给 null', median([]) === null);
  // 故意按「从早到晚」喂进去：上游今天是倒序返回的，但代码不能依赖这个顺序
  const rows = vals.map((v, i) => ({
    date: `2026-${String(1 + Math.floor(i / 28)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')} 00:00:00`,
    pe: v, pb: v / 10,
  }));
  const d = slimSnapshot({ valuationRows: rows });
  check('最新一条按日期取，不依赖上游顺序', d.valuation.pe === 100, String(d.valuation.pe));
  check('分位用的是整段序列而不是最新一条', Math.round(d.valuation.pePct) === 100, String(d.valuation.pePct));
  check('分位样本区间写清了 from/to/n', d.valuation.span?.n === 100 && d.valuation.span.to === '2026-04-16',
    JSON.stringify(d.valuation.span));
}

console.log('\n【3】瘦身：五个接口 → 事实表字段');
{
  const d = slimSnapshot({
    valuationRows: [
      { date: '2026-10-20 00:00:00', stockName: '赛力斯', pe: 58.722, pb: 2.0356, ps: 0.4763, peDeducted: 269.6138, dividendYield: 0.0183, marketCap: 76281526915.94 },
      { date: '2026-10-19 00:00:00', pe: 60.17, pb: 2.08 },
    ],
    valTotal: 2512,
    flowRows: [
      { date: '2026-10-20 00:00:00', mainNetInflow: -6080.6774, controlRatio: 0.4371, bidAskVolumeDiff: -13263.76 },
      { date: '2026-10-19 00:00:00', mainNetInflow: -17737.4724 },
    ],
    holderRows: [
      { publishDate: '2026-08-20 00:00:00', endDate: '2026-06-30 00:00:00', source: '半年报', holderCount: 251128 },
      { publishDate: '2026-04-30 00:00:00', endDate: '2026-03-31 00:00:00', source: '第一季报', holderCount: 287205 },
    ],
    reportRows: [REPORT],
    annRows: [
      { date: '2026-10-17 00:00:00', title: '赛力斯:H股公告（董事会会议召开日期）', riskType: 999999 },
      { date: '2026-09-01 00:00:00', title: '赛力斯:关于股东减持股份的公告', riskType: 191000 },
    ],
  });
  check('估值取最新一条', d.valuation.pe === 58.722, String(d.valuation.pe));
  check('总市值原样保留（渲染时再换亿）', d.valuation.mcap === 76281526915.94);
  check('主力净流入近五日要把五条加起来', d.flow.main5 === -6080.6774 + -17737.4724, String(d.flow.main5));
  check('股东户数变化按相对上一期算', Math.round(d.holders.chgPct) === -13, String(d.holders.chgPct));
  check('公告里 999999 不算风险类型', d.announcements.risks.length === 1 && d.announcements.risks[0].risk === '减持预披露',
    JSON.stringify(d.announcements.risks));
  check('风险条数与 risks 长度一致', d.announcements.riskCount === 1, String(d.announcements.riskCount));
  check('研报只留聚合与最新一篇，不留 40 个字段', d.reports.latest.netProfitT1 === 1545000000 && d.reports.latest.epsT1Prev === 4.8273);
}

console.log('\n【4】失败路径：返回对象，不抛异常');
{
  // 错误码映射：这是本模块唯一靠文案认的地方，实测值都在这儿钉住
  check('额度用尽（HTTP 400 + 资源包文案）认成 QUOTA', classifyError(400, ' 您无可用的资源包，请前往个人中心购买后使用。 ') === 'QUOTA');
  check('key 缺失/无效认成 AUTH', classifyError(40008, '认证参数apiKey不能为空') === 'AUTH');
  check('方法或路径不对认成 ENDPOINT', classifyError(40001, '无效的接口') === 'ENDPOINT');
  check('pageSize 超限认成 PARAM', classifyError(451, 'pageSize不能大于最大值') === 'PARAM');
  check('其它业务码落到 API', classifyError(500, '服务器内部错误') === 'API');
  const noKey = await investodaySnapshot('sh601127', { apiKey: '' });
  check('没 key 直接返回 NO_KEY，不打上游', noKey.ok === false && noKey.code === 'NO_KEY', noKey.code);
  const badCode = await investodaySnapshot('sh000001', { apiKey: 'x' });
  check('指数被挡住（基本面按个股算，指数没有 PE/PB）', badCode.ok === false && badCode.code === 'BAD_CODE', badCode.code);
  const nan = await investodaySnapshot('sz399001', { apiKey: 'x' });
  check('深证成指同样被挡住', nan.ok === false && nan.code === 'BAD_CODE', nan.code);
}

console.log('\n【5】五问：结构与词表');
{
  const ids = new Set(['P.cost', 'S.lo20', 'POS.low.1d']);
  const raw = JSON.stringify({
    summary: '一句话',
    advice: [
      { q: 'risk', verdict: '资金面', text: '钱在往外走' },
      { q: 'buy', verdict: '等一下', text: '形态没有优势' },
      { q: 'add', verdict: '谨慎乐观', text: '词表外的结论' },
      { q: 'sell', verdict: '该卖', text: '跌破 S.nope 就走' },
      { q: 'hold', verdict: '一两周', text: '样本看不出偏好' },
      { q: 'bogus', verdict: '可以', text: '不该收' },
    ],
    why: ['成本 P.cost 就在现价上方'],
    observations: [],
    glossary: {},
    caveat: '未覆盖新闻',
  });
  const v = validateNarration(raw, ids);
  const a = v.narration.advice;
  check('词表外的 verdict 退回该问的兜底词', a.find((x) => x.q === 'add').verdict === '数据不够',
    a.find((x) => x.q === 'add')?.verdict);
  check('未知的 q 被丢掉', !a.some((x) => x.q === 'bogus'));
  check('按固定顺序排列', a.map((x) => x.q).join(',') === 'buy,add,hold,risk', a.map((x) => x.q).join(','));
  check('每问的 verdict 都在自己的词表里', a.every((x) => ADVICE_VERDICT[x.q].includes(x.verdict)));
  check('不在事实表里的编号所在的整条被丢', !a.some((x) => x.q === 'sell'), String(a.length));
  check('五问齐全时顺序表五项都在', ADVICE_ORDER.length === 5);
  const empty = validateNarration(JSON.stringify({ summary: '', advice: [], why: [], observations: [] }), ids);
  check('什么都没有时返回 null（界面显示「生成失败」而不是空白块）', empty.narration === null);
}

console.log('\n【6】配置：key 不许出现在返回给浏览器的配置里');
{
  const { config } = normalizeConfig({ ...defaultConfig(), investoday: { enabled: true, apiKey: '  abc123  ' } });
  check('key 去掉空白后存下来', config.investoday.apiKey === 'abc123', config.investoday.apiKey);
  const red = redactConfig(config);
  check('对外配置里 key 是空串', red.investoday.apiKey === '');
  check('但要说清「已经配了」', red.investoday.hasKey === true);
  check('抹的是拷贝，不污染原对象', config.investoday.apiKey === 'abc123');
  const { config: c2 } = normalizeConfig({ investoday: { valPages: 99, reportN: -1 } });
  check('页数越界回落到默认值', c2.investoday.valPages === 3 && c2.investoday.reportN === 30,
    `${c2.investoday.valPages}/${c2.investoday.reportN}`);
}

console.log('\n【7】缓存：按「数据的日期」失效，不按「缓存了多久」失效');
{
  // 2026-10-21 是周三，10-24 是周六
  const at = (s) => new Date(s).getTime();
  check('数据就是今天的 → 不重取', isStaleByDate({ date: '2026-10-21' }, at('2026-10-21T14:00:00')) === false);
  // 这条是实盘纠正的：数据商盘中给的最新日期仍是前一日（17:35 才入库），
  // 门槛写成 09:15 会让同一只票每点一次都重取 —— 缓存等于不存在，一次 73 次额度
  check('盘中数据是昨天 → 不重取（数据商还没入库，不是缓存过期）',
    isStaleByDate({ date: '2026-10-20' }, at('2026-10-21T10:00:00')) === false);
  check('17:20 还没到入库时点 → 先不重取', isStaleByDate({ date: '2026-10-20' }, at('2026-10-21T17:20:00')) === false);
  check('17:40 已过入库时点、数据仍是昨天 → 该重取', isStaleByDate({ date: '2026-10-20' }, at('2026-10-21T17:40:00')) === true);
  check('收盘后 20:00 发现数据还是昨天的 → 该重取（不能把昨天的 PE 顶到第二天）',
    isStaleByDate({ date: '2026-10-20' }, at('2026-10-21T20:00:00')) === true);
  check('周六不重取（本来就没有新数据）', isStaleByDate({ date: '2026-10-20' }, at('2026-10-24T10:00:00')) === false);
  check('周日不重取', isStaleByDate({ date: '2026-10-20' }, at('2026-10-25T10:00:00')) === false);
  check('没有日期字段时不因日期重取（交给 TTL 判）', isStaleByDate({}, at('2026-10-21T20:00:00')) === false);
  check('日期格式不对时不因日期重取', isStaleByDate({ date: '2026/10/20' }, at('2026-10-21T20:00:00')) === false);

  // 两道门合在一起的行为：实盘就是在这里漏的（日期门永远为真 → TTL 白设）
  const hit = (atMs, date) => ({ at: atMs, data: { date } });
  check('同一只票一分钟内点两次 → 第二次命中缓存',
    cacheStillFresh(hit(at('2026-10-21T10:00:00'), '2026-10-20'), at('2026-10-21T10:01:00')) === true);
  check('超过 6 小时 TTL → 不命中', cacheStillFresh(hit(at('2026-10-21T10:00:00'), '2026-10-20'), at('2026-10-21T16:30:00')) === false);
  check('过了入库时点、数据仍是昨天 → 不命中（去拿今天的数据）',
    cacheStillFresh(hit(at('2026-10-21T17:00:00'), '2026-10-20'), at('2026-10-21T17:40:00')) === false);
  check('没有缓存条目 → 不命中', cacheStillFresh(undefined, at('2026-10-21T10:00:00')) === false);

  // 「先问价」与「真取数」必须用同一个键：两处各写一遍，界面说 0 额度、点下去却扣 73，
  // 比不提示更让人不信任。这个键就是 investodaySnapshot 里那个 v4:…:p
  check('问价用的缓存键与取数时逐字一致', ivCacheKey('002739', {}) === 'v4:002739:3:20:30:20:p', ivCacheKey('002739', {}));
  check('整份体检 = 73 次额度', IV_FULL_QUOTA === 73, String(IV_FULL_QUOTA));
}

console.log('\n【8】缓存写入：有分块失败就不写，别把「少一节」锁住');
{
  // 用源码级断言：这条太贵了（要真打 73 次额度）不值得用实盘测，
  // 而它恰恰是最容易在重构时被写回去的一行（原来就是无条件的 memo.set）
  const src = readFileSync(new URL('../lib/investoday.js', import.meta.url), 'utf8');
  check('memo.set 被 errors 为空挡着',
    /if \(Object\.keys\(errors\)\.length === 0\) \{[\s\S]{0,400}?memo\.set\(/.test(src));
  check('过期条目会被清掉（Map 以前只增不减）', /for \(const \[k, v\] of memo\)[\s\S]{0,160}?memo\.delete\(k\)/.test(src));
}

console.log('\n【9】落盘缓存：重载后还能命中，结构变了就整份丢弃');
{
  // 用临时 profile 目录，绝不碰真实的 ~/.dsh/stock-desk/cache.json：
  // 这个文件是用户花钱取来的数据，自检不应该改写它
  const realFetch = globalThis.fetch;
  const realEnv = process.env.DSH_PROFILE_DIR;
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ivcache-'));
  process.env.DSH_PROFILE_DIR = dir;

  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  // 必须用本地日期：isStaleByDate 判的是「数据日期 vs 本地今天」，
  // 用 toISOString() 在东八区早上会差一天，测试就会变成「缓存永远过期」
  const today = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  /** 一份能通过 slimSnapshot 的最小行；industry-compare 要另给 3 行，否则 peerRank 失败会阻止入缓存 */
  const row = {
    stockCode: '601127', stockName: '赛力斯', industryName: '汽车', industryCode: '1',
    date: `${today} 00:00:00`, reportPeriodEnd: '2026-06-30', reportDate: '2026-06-30',
    endDate: '2026-06-30', pe: 50, pb: 2, ps: 0.5, close: 40, mainNetInflow: 1e8,
    holderCount: 1000, title: '公告', riskType: 100000, institutionName: '某证券',
    ratingDescription: '买入', epsForecastT1: 1, epsForecastT1Prev: 1, targetPrice: 50,
    revenue: 100, netProfit: 10, cfo: 5, totalAssets: 100, totalLiabilities: 40,
    retainedEarnings: 20, reportType: 'I', fiscalPeriod: 6, epsBasic: 1,
  };
  const peers = [
    { stockCode: '601127', data: 30, industryName: '汽车', industryCode: '1' },
    { stockCode: '600001', data: 10, industryName: '汽车', industryCode: '1' },
    { stockCode: '600002', data: 20, industryName: '汽车', industryCode: '1' },
  ];
  let calls = 0;
  const stubOk = async (url) => {
    calls += 1;
    const data = String(url).includes('industry-compare') ? peers : [row];
    return { status: 200, ok: true, json: async () => ({ code: 0, data, totalCount: data.length }) };
  };

  try {
    await clearInvestodayCache();
    globalThis.fetch = stubOk;
    const first = await investodaySnapshot('601127', { apiKey: 'k' });
    check('第一次取数正常返回、不命中缓存', first.ok === true && !first.cached,
      `quota=${first.quota} partial=${first.partial}`);
    await flushIvCache();

    const file = ivCacheFilePath();
    check('缓存写在 profile 数据目录下的 cache.json', file.endsWith('cache.json') && file.startsWith(dir),
      file);
    const saved = JSON.parse(await readFile(file, 'utf8'));
    check('文件里带 schemaVersion', saved.schemaVersion === IV_CACHE_VERSION, String(saved.schemaVersion));
    check('文件里按同一套键存了这条快照', Object.keys(saved.entries ?? {}).includes('v4:601127:3:20:30:20:p'),
      Object.keys(saved.entries ?? {}).join(','));

    // 模拟「插件重载」：内存清空、磁盘还在。没有再打一次 fetch 也必须命中 ——
    // 这正是落盘缓存存在的唯一理由（重开 DSH 不该重复扣 73 次额度）
    resetInvestodayMemory();
    calls = 0;
    globalThis.fetch = async () => { throw new Error('不该发请求'); };
    const second = await investodaySnapshot('601127', { apiKey: 'k' });
    check('重载后命中落盘缓存、额度为 0、没有发请求',
      second.ok === true && second.cached === true && second.quota === 0 && calls === 0,
      `cached=${second.cached} quota=${second.quota} calls=${calls}`);

    // 用户点「重新取数」：必须真的绕过缓存，宁可失败也不许把旧数据当新数据
    const bypass = await investodaySnapshot('601127', { apiKey: 'k', noCache: true });
    check('noCache 时绕过缓存（会真的去请求）', bypass.ok === false && !bypass.cached,
      `${bypass.code} / ${bypass.error}`);

    // 结构版本不符：整份丢弃，绝不按旧结构去读新代码的字段
    resetInvestodayMemory();
    await writeFile(ivCacheFilePath(), JSON.stringify({
      schemaVersion: IV_CACHE_VERSION + 1,
      entries: { 'v4:601127:3:20:30:20:p': { at: Date.now(), data: { date: today, basic: { name: '旧结构' } } } },
    }), 'utf8');
    const stale = await investodaySnapshot('601127', { apiKey: 'k' });
    check('缓存文件版本不符时整份丢弃', stale.ok === false && !stale.cached, String(stale.code));

    // 清缓存要连盘一起清，否则「重新取数」会立刻从盘里读回刚清掉的数据
    resetInvestodayMemory();
    await clearInvestodayCache();
    check('清缓存后文件消失', await readFile(ivCacheFilePath(), 'utf8').then(() => false).catch(() => true));
  } finally {
    // 先清缓存（此时 env 还指向临时目录），再恢复 env —— 顺序反了会把用户真实缓存删掉
    await clearInvestodayCache().catch(() => {});
    globalThis.fetch = realFetch;
    if (realEnv === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = realEnv;
    await rm(dir, { recursive: true, force: true });
  }
}

if (process.env.IV_LIVE === '1') {
  console.log('\n【7】真实接口（IV_LIVE=1，会消耗额度）');
  clearInvestodayCache();
  const r = await investodaySnapshot('sh601127', { apiKey: process.env.IV_KEY || '' });
  check('取到 601127 的基本面快照', r.ok === true, r.error ?? `${r.ms}ms / ${r.quota} 次`);
  if (r.ok) {
    check('PE 与腾讯 TTM 同量级（口径一致）', Math.abs(r.data.valuation.pe - 56.32) < 5, String(r.data.valuation.pe));
    check('研报里至少有一篇给了目标价', r.data.reports.targetN > 0, String(r.data.reports.targetN));
    check('公告条数与库内总数分开', r.data.announcements.n <= r.data.announcements.total,
      `${r.data.announcements.n}/${r.data.announcements.total}`);
    const again = await investodaySnapshot('sh601127', { apiKey: process.env.IV_KEY || '' });
    check('第二次命中缓存、不再扣额度', again.cached === true && again.quota === 0, `cached=${again.cached}`);
  }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);



