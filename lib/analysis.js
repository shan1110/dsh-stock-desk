/**
 * 单股分析：把指标、历史频率、位置、四条件组装成一份结果
 *
 * 为什么单独一层：同一份结果有两个消费者 —— agent 工具（渲染成文本给模型）和
 * HTTP 接口（渲染成界面）。两边各写一遍组装逻辑，迟早会出现「工具说 C2 是负边缘、
 * 界面说它是无信号」这种自相矛盾，而用户无法判断该信哪个。
 *
 * 输出是纯 JSON 可序列化的：明细数组（returns / phases）在 slim 里被剥掉，
 * 因为一行的明细可能几百个数，40 行乘起来就是几十 KB，而界面一个都用不上。
 *
 * @author cai shan
 * @date 2026-10-20 16:20
 */

import { analyze, alignLabel } from './indicators.js';
import { buildTable, todayHits, HORIZONS, positionStats, regimeStats, holdingProfile, recoveryStats } from './baserates.js';
import { quantDiagnose, slimQuant } from './quant.js';
import { investodaySnapshot } from './investoday.js';
import { sellGate, buyGate } from './finance.js';
import { buildLevels, addPlan, exitPlan, triggerToday, holdPlan } from './levels.js';
import { buildDecision } from './decision.js';
// T+1 要一个「今天」：与「今天买」写入时用的是同一个函数，跨零点才不会两边算错
import { todayKey } from './store.js';
import { riskEvent, RISK_ANN_DAYS } from './risk.js';
import { supplyPressure, ratingPressure, supplySupport } from './supply.js';
import { marketMood } from './mood.js';
import { sizeCheck, sizeLine } from './liquidity.js';
import { driversOf, whatChanged } from './whatchanged.js';
import { longTermPosition, longTermLine } from './history.js';
import { entryLadder, ladderLine } from './ladder.js';
import { horizonView, horizonLine } from './hzview.js';
import { consensusGap, targetRevision } from './consensus.js';
import { paidLedger } from './paidledger.js';
import { paidValueTable, paidValueLine } from './paidvalue.js';
import { invalidationFor } from './invalidate.js';
import { outcomeStats } from './outcome.js';
import { compareOptions } from './options.js';
import { endReturnDist, endDistLine } from './basedist.js';
import { playbook, playbookLine } from './playbook.js';
import { analogDays, analogLine } from './analog.js';
import { stopSensitivity, stopLine } from './stopsens.js';
import { stateTable, stateLine } from './marketstate.js';
import { horizonCurve, curveLine, CURVE_CAVEAT } from './hzcurve.js';
import { briefing } from './briefing.js';
import { bullBear } from './balance.js';
import { painExperience } from './pain.js';
import { waitCost } from './waiting.js';
import { actionConsequences } from './actions.js';
import { INDEX_CODES } from './market.js';

/**
 * 这份分析的对象是不是指数。
 *
 * 为什么要分开：指数没有仓位、没有止损位、没有涨跌停，建仓/加仓/减仓这三个动作对它
 * 全部不成立。实测 `sh000001` 走同一条路会输出「暂时不动手」「仓位上限 61.7%」
 * 和一行「涨停 4084.33 跌停 3341.73」—— 这三句话没有任何一句是真的，
 * 而它同时出现在界面、`/analysis` 接口和 agent 的 stock_analysis 工具里。
 *
 * @param {string} code 带市场前缀的代码
 * @returns {boolean}
 */
export function isIndexCode(code) {
  const s = String(code ?? '').trim().toLowerCase();
  return INDEX_CODES.some((x) => x.code === s);
}

/** 剥掉只有统计内部才需要的明细数组 */
function slim(s) {
  if (!s || typeof s !== 'object') return s;
  const { returns, phases, ...rest } = s;
  return rest;
}

/** 大盘基准指数：只取上证指数，够回答「大盘在什么位置」；全市场涨跌家数在 market 层，不在这里 */
export const INDEX_CODE = 'sh000001';

/** 至少多少根日线才够做形态统计：MA20 预热 21 根 + 一个持有期 */
export const MIN_BARS = 30;

/** 加仓要求的盈亏比，与 levels.js 的 MIN_RATIO 一致；这里另存一份是为了不改动 levels 的公开常量语义 */
const MIN_RATIO_FOR_UNLOCK = 2;

/**
 * 涨跌停幅度。
 *
 * 为什么要知道：止损价可能落在当日跌停价下面，那时这条止损当天根本不可能成交（用户原话
 * 「大A一天最多跌10%，今天跌停也不走呗」）。不识别涨跌停，解读就会给一条永远触发不了的规则。
 *
 * 板块口径：创业板 30 / 科创板 68 是 20%，北交所 4/8 开头是 30%，其余主板 10%；
 * 主板 ST 是 5%（创业板 ST 仍是 20%）。这里只按代码与名字判断，取不到 ST 名时按 10% 处理。
 */
export function boardLimitPct(code, name) {
  const digits = String(code ?? '').replace(/^[a-z]+/i, '');
  const st = /ST/i.test(String(name ?? ''));
  if (/^(30|68)/.test(digits)) return 0.2;
  if (/^(4|8)/.test(digits)) return 0.3;
  return st ? 0.05 : 0.1;
}

/**
 * 大盘环境：只回答「大盘现在在什么位置、往哪个方向」，不做预测。
 *
 * 为什么必须进事实表：原来整份表里没有一个字提到指数，于是解读只能说这只票自己怎么样。
 * 用户的原话是「没有结合当前大盘环境」—— 而大盘是所有个股共同的分母：
 * 同一天上证 -0.6%，一只票 -4% 与 -0.5% 的含义完全不同，这个差别只能靠指数补上。
 *
 * 相对强弱（本票 20 日涨跌 - 指数 20 日涨跌）是这里唯一用到个股数据的地方，
 * 缺一侧就留空，不拿 0 顶替着编一个差值。
 *
 * @param {Array<object>} candles 指数日线，升序
 * @param {object} [opts] { name, code, stockRet20 }
 * @returns {object|null} 指数数据不足 21 根时返回 null（调用方显示「取不到」）
 */
export function indexContext(candles, opts = {}) {
  if (!Array.isArray(candles) || candles.length < 21) return null;
  const ind = analyze(candles);
  if (!ind) return null;
  const last = candles[candles.length - 1];
  const stockRet20 = Number.isFinite(opts.stockRet20) ? opts.stockRet20 : null;
  const ret20 = Number.isFinite(ind.returns.d20) ? ind.returns.d20 : null;
  return {
    code: opts.code ?? INDEX_CODE,
    name: opts.name ?? '上证指数',
    date: ind.date,
    close: ind.close,
    chgPct: Number.isFinite(last?.changePct) ? last.changePct : null,
    pos60: ind.pos.d60,
    pos250: ind.pos.d250,
    ma20: ind.ma.ma20,
    ma60: ind.ma.ma60,
    align: ind.align,
    alignLabel: alignLabel(ind.align),
    volRatio5: ind.volRatio5,
    ret20,
    ret60: Number.isFinite(ind.returns.d60) ? ind.returns.d60 : null,
    stockRet20,
    rs20: ret20 !== null && stockRet20 !== null ? stockRet20 - ret20 : null,
  };
}

/**
 * @param {object} deps { market, store }
 * @param {string} code 股票代码
 * @param {object} [opts] { signal, noCache, paid }
 * @param {boolean} [opts.noCache] 忽略今日投资的缓存重取一次（界面上的「重新取数」）
 * @param {boolean} [opts.paid] false = 免费分析，一次都不碰今日投资（0 额度）。
 *   默认 true，兼容没带这个参数的旧调用；界面上的两个按钮显式传 1 / 0
 * @returns {Promise<{ok: true, data: object}|{ok: false, error: string}>}
 */
export async function collectAnalysis({ market, store, ivSnapshot = investodaySnapshot }, code, opts = {}) {
  const { signal, noCache } = opts;
  // 免费分析必须连缓存都不读：读缓存虽然不花钱，但会让「免费」与「付费」的结果看起来一样，
  // 用户点哪个都一样，就没法判断这笔钱值不值
  const paid = opts.paid !== false;
  // 配置先读：量化引擎的开关与路径都在配置里，先读出来才能让它与行情并行跑，
  // 否则一次分析要串成「行情 1.5 秒 + 子进程 2 秒」，用户点一次要等三秒半
  let cfg = null;
  try {
    cfg = await store.load();
  } catch { /* 用默认口径 */ }
  const qcfg = cfg?.quant ?? {};
  const quantPromise = qcfg.enabled === false
    ? Promise.resolve({ ok: false, code: 'DISABLED', ms: 0, error: '配置里关掉了量化引擎' })
    : quantDiagnose(code, {
      skillPath: qcfg.skillPath || undefined,
      python: qcfg.pythonPath || undefined,
      days: qcfg.days,
      timeoutMs: qcfg.timeoutMs,
    }).catch((e) => ({ ok: false, code: 'FAILED', ms: 0, error: String(e?.message ?? e) }));

  // 基本面/资金面/机构预期走今日投资的数据接口（本站没有这些）。同样先起跑再等，
  // 并且自带缓存：一次 49 次额度、被 15 个接口瓜分，连点几下就在烧用户的钱。
  // 免费分析这一支直接短路，连缓存都不碰 —— 见上面 paid 的注释
  const icfg = cfg?.investoday ?? {};
  const ivPromise = !paid
    ? Promise.resolve({ ok: false, code: 'FREE', ms: 0, error: '免费分析：这一档不取今日投资的付费数据' })
    : !icfg.apiKey
      ? Promise.resolve({ ok: false, code: 'NO_KEY', ms: 0, error: '还没配置今日投资的 API Key' })
      : icfg.enabled === false
        ? Promise.resolve({ ok: false, code: 'DISABLED', ms: 0, error: '配置里关掉了今日投资数据' })
        : ivSnapshot(code, {
        apiKey: icfg.apiKey,
        valPages: icfg.valPages,
        flowDays: icfg.flowDays,
        reportN: icfg.reportN,
        annN: icfg.annN,
        // 只有界面显式点「重新取数」时才绕过缓存：默认命中缓存是给用户省钱的
        noCache: noCache === true,
      }).catch((e) => ({ ok: false, code: 'FAILED', ms: 0, error: String(e?.message ?? e) }));

  // 指数与个股一起取：大盘取不到不该让整份分析失败，所以单独 catch 成 null
  //
  // 日线走 deep（往回翻页）：单次上限 800 根只覆盖 2023-06 起，而这里最长那一档
  // 持有期是 60 个交易日，非重叠取样只剩 12 次。翻页后 sh600519 能回到 2015-11（2661 根），
  // 60 日档的样本数从 12 提到 40 上下。指数也走 deep：大盘分档要按日期对齐，
  // 个股 2600 根而指数只有 800 根时，早年的那些 K 线就没有档位可比。
  // 全市场涨跌停家数：一次同花顺调用，跟着指数一起并发。取不到不影响整份分析 ——
  // 「大盘情绪没拿到」是一条能说出口的事实，不该让整屏失败
  const moodPromise = market.overview?.({ signal }).catch(() => null) ?? Promise.resolve(null);
  const [dkl, wkl, sess, ikl, quant, iv, ov] = await Promise.all([
    market.kline(code, { period: 'day', limit: 800, deep: true, signal }),
    market.kline(code, { period: 'week', limit: 800, signal }),
    market.session({ signal }).catch(() => null),
    market.kline(INDEX_CODE, { period: 'day', limit: 800, deep: true, signal }).catch(() => null),
    quantPromise,
    ivPromise,
    moodPromise,
  ]);
  const mood = marketMood({ overview: ov });
  const day = dkl?.candles ?? [];
  const week = wkl?.candles ?? [];
  if (day.length < MIN_BARS) {
    return { ok: false, error: `${dkl?.name || code} 的日线只有 ${day.length} 根，不够做形态统计（至少要 ${MIN_BARS} 根）。` };
  }

  // 持仓成本只用来给参考位；取不到就留空，不拿一个默认值顶替。
  // 顺手把两个口径开关读出来 —— 它们会改变结论，所以必须能被看到、能被改。
  let cost = null;
  let settings = { trailMode: 'profit', stopBase: 'cost' };
  // 卖没卖、买多少、是不是今天刚买的，都是用户问「结合我的持仓」时要回答的东西。
  // 之前只读了 cost，于是界面上能说「你的成本在这条支撑上方」，
  // 却答不了「我到底有没有这只票」—— 这两件事对用户的含义完全不同。
  let pos = null;
  try {
    const p = cfg?.positions?.[code];
    const c = p?.cost;
    cost = Number.isFinite(c) && c > 0 ? c : null;
    if (p) {
      pos = {
        held: p.held !== false,
        cost,
        shares: Number.isFinite(p.shares) && p.shares > 0 ? p.shares : null,
        todayBuy: typeof p.todayBuy === 'string' ? p.todayBuy : (p.todayBuy === true ? true : null),
      };
    }
    if (cfg?.analysis) settings = { trailMode: cfg.analysis.trailMode, stopBase: cfg.analysis.stopBase };
  } catch { /* 用默认口径 */ }

  const ind = analyze(day);
  /**
   * 今日涨跌与涨跌停价。
   *
   * 不是装饰：止损位可能落在跌停价下面（止损 8.71、跌停价 8.73），那条止损当天不可能触发；
   * 跌停封死时也卖不出去。这两件事不写进事实表，模型就会给一条执行不了的规则。
   */
  const lastBar = day.at(-1) ?? null;
  const prevBarClose = day.length >= 2 ? day[day.length - 2].close : null;
  const chgPct = Number.isFinite(prevBarClose) && prevBarClose > 0 && Number.isFinite(lastBar?.close)
    ? ((lastBar.close - prevBarClose) / prevBarClose) * 100 : null;
  const limitPct = boardLimitPct(code, dkl?.name);
  const round2 = (v) => Math.round(v * 100) / 100;
  const limitDownPrice = Number.isFinite(prevBarClose) ? round2(prevBarClose * (1 - limitPct)) : null;
  const limitUpPrice = Number.isFinite(prevBarClose) ? round2(prevBarClose * (1 + limitPct)) : null;
  // 一分钱是价格的最小变动单位：容差取 0.001，只吸收浮点误差，
  // 不能取半分钱以上 —— 否则「跌停价 8.73、收盘 8.74」会被误判成跌停封死
  const eps = 0.001;
  const limit = {
    pct: limitPct,
    prevClose: prevBarClose,
    down: limitDownPrice,
    up: limitUpPrice,
    hitDown: limitDownPrice !== null && Number.isFinite(lastBar?.low) && lastBar.low <= limitDownPrice + eps,
    hitUp: limitUpPrice !== null && Number.isFinite(lastBar?.high) && lastBar.high >= limitUpPrice - eps,
    closedAtDown: limitDownPrice !== null && Number.isFinite(lastBar?.close) && lastBar.close <= limitDownPrice + eps,
    closedAtUp: limitUpPrice !== null && Number.isFinite(lastBar?.close) && lastBar.close >= limitUpPrice - eps,
  };
  const table = buildTable({ day, week });
  const levels = buildLevels({ candles: day, close: ind.close, cost });
  // 位置历史：与「区间位置」同一个定义，回答「同样在最低价之后，1/5/10/15/20 日什么行情」
  const posHist = positionStats(day);
  // 位置再按「当时大盘什么情况」切一刀：只在当前真的落在某一档时才做，
  // 中间档做出来的分档没有对应的现实处境，只会多两行没人能用的数字
  const bandKind = Number.isFinite(ind.pos.d60)
    ? (ind.pos.d60 <= posHist.edge ? 'low' : (ind.pos.d60 >= 100 - posHist.edge ? 'high' : null))
    : null;
  const regime = bandKind && ikl?.candles ? regimeStats(day, ikl.candles, { kind: bandKind }) : null;
  // 持有期画像：只有当前真的在低/高位才算 —— 中间档没有对应的现实处境，
  // 硬算出来的「历史上中间位置拿二十天」用户拿不走任何东西
  const holding = bandKind ? holdingProfile(day, { kind: bandKind }) : null;
  const mkt = indexContext(ikl?.candles, {
    name: ikl?.name || '上证指数',
    stockRet20: ind.returns.d20,
  });

  const hits = { day: todayHits(day, 'day'), week: todayHits(week, 'week') };
  /**
   * 每条命中带上「它到底以哪条线为界」的数值。
   *
   * 用户的原话：「今天刚命中周线跌破二十天平均成本，这个成本的多少？」——
   * 只给形态名字等于没给信息。MA20 是按那条周期自己的收盘算的，周线的 MA20 不是日线 MA20，
   * 两个数差得远，所以 period 必须跟着一起给。
   */
  const wkInd = week.length >= 30 ? analyze(week) : null;
  const weekMa20 = Number.isFinite(wkInd?.ma?.ma20) ? wkInd.ma.ma20 : null;
  const wkClose = Number.isFinite(week.at(-1)?.close) ? week.at(-1).close : null;
  const hitDetail = [
    ...hits.day.map((cond) => ({ period: 'day', cond, ma20: ind.ma.ma20, close: ind.close })),
    ...hits.week.map((cond) => ({ period: 'week', cond, ma20: weekMa20, close: wkClose })),
  ];
  /**
   * 加仓要等的那个「信号」，翻成可观察的两个数：站上哪条线、量要到多少倍。
   * 触发条件在 triggerToday 里就是按日线 MA20 + 量比 1.5 判的，这里只是把同一套数搬给模型看，
   * 不让它自己编一个「等信号」。
   */
  const entry = {
    ma20: Number.isFinite(ind.ma.ma20) ? Math.round(ind.ma.ma20 * 100) / 100 : null,
    volRatio: 1.5,
    close: ind.close,
  };
  entry.distPct = Number.isFinite(entry.ma20) && Number.isFinite(ind.close) && entry.ma20 > 0
    ? ((ind.close - entry.ma20) / entry.ma20) * 100 : null;
  /**
   * 「什么价才谈得上买回来」——这个价必须**高于现价**，否则那句话自相矛盾。
   *
   * 原来固定用 MA20：现价站在 MA20 上面时（例如 sh600000 收 9.62、MA20 是 9.42），
   * 结论会写「收盘站上 9.42 才可以买回来」—— 已经站上了，等于什么都没说。
   * `lib/audit.js` 的 inv-price-side 就是抓这个的。
   *
   * 规则：MA20 在现价上方就用 MA20；否则取现价上方最近的那条压力位；
   * 两条都没有就不给触发价（宁可说「没有」，也不给一个已经成立的价）。
   */
  const resAbove = (levels.items ?? [])
    .filter((x) => x.side === 'resistance' && Number.isFinite(x.price) && x.price > ind.close)
    .sort((a, b) => a.price - b.price);
  const buyBackId = entry.ma20 !== null && entry.ma20 > ind.close
    ? 'K.ma20'
    : (resAbove[0]?.id ?? null);
  const buyBackPx = buyBackId === 'K.ma20' ? entry.ma20 : (resAbove[0]?.price ?? null);
  entry.buyBack = Number.isFinite(buyBackPx) ? buyBackPx : null;
  entry.buyBackId = buyBackId;
  const primary = hits.day[0] ?? hits.week[0] ?? null;
  const primaryPeriod = hits.day.length ? 'day' : (hits.week.length ? 'week' : null);
  const h0 = primaryPeriod ? (HORIZONS[primaryPeriod] ?? [1])[0] : null;
  // 边缘取命中的那个条件在「最短持有期」上的那一格：持有期越长样本越少，
  // 而第 1 条问的只是「这个形态本身有没有优势」，不该用 8 周的稀疏样本去答。
  const edgeRow = primary
    ? table.rows.find((r) => r.cond === primary && r.period === primaryPeriod && r.horizon === h0
      && (primaryPeriod === 'week' ? r.era === 'A' : r.era === null))
    : null;
  const trigger = primary
    ? triggerToday({ candles: day, condId: primary, ma20: ind.ma.ma20, atr: ind.atr })
    : { ok: false, why: '今天没有命中任何形态' };

  const plan = addPlan({
    levels,
    edge: edgeRow ? { judge: edgeRow.judge, condId: primary, row: edgeRow } : { judge: 'unknown', condId: null },
    trigger: trigger.ok,
    cost,
  });
  const exit = exitPlan({ levels, cost, ma10: ind.ma.ma10, ma20: ind.ma.ma20, stopBase: settings.stopBase });
  const floatPct = Number.isFinite(cost) && cost > 0 && Number.isFinite(ind.close)
    ? ((ind.close - cost) / cost) * 100 : null;
  const hold = holdPlan({ levels, exit, cost, close: ind.close, floatPct, trailMode: settings.trailMode });

/**
 * 可执行性：这个股数，市场吃不吃得下。
 *
 * 放在持仓层之后算，因为要用到股数；不持仓时也算（只报日均成交量与量比），
 * 那样读者至少知道「这只票一天能做多少」—— 后面填上股数就能自己对比。
 */
const liq = sizeCheck({ shares: pos?.shares, close: ind.close, day, avgN: 20 });
const liqText = sizeLine(liq);

  /**
   * 关键价位编号。
   *
   * 为什么需要单独一组：提示词要求「要引用数值只写编号，程序会换成数值 + 它是什么」，
   * 而均线、加仓触发价、止损位这些以前只有裸数字、没有编号 —— 模型想引也引不了，
   * 于是写成「跌破二十天平均成本」而不带数值。用户对这条的反馈是「这个成本的多少？」。
   */
  const keys = [
    { id: 'K.ma10', price: ind.ma.ma10, label: '十日均价（日线）', unit: '元' },
    { id: 'K.ma20', price: ind.ma.ma20, label: '二十日均价（日线）', unit: '元' },
    { id: 'K.ma60', price: ind.ma.ma60, label: '六十日均价（日线）', unit: '元' },
    { id: 'K.wma20', price: weekMa20, label: '二十周均价（周线）', unit: '元' },
    // 触发价用 entry.buyBack：它保证在现价上方。写成 MA20 时，现价站在均线上方的日子会给出
    // 「收盘站上 9.42」而现价是 9.62 —— 等于给了一个已经成立的触发价（audit 的 inv-price-side）
    {
      id: 'K.entry',
      price: entry.buyBack,
      label: entry.buyBackId === 'K.ma20'
        ? '加仓触发价（收盘站上这条且放量）'
        : `买回触发价（收盘站上这条且放量；${entry.buyBackId ?? '压力位'}）`,
      unit: '元',
    },
    { id: 'K.stop', price: exit.stop, label: `止损位（${exit.stopId ?? '成本'}${exit.breached ? '，已跌破' : ' 再减一个 ATR 缓冲'}）`, unit: '元' },
    { id: 'K.tgt1', price: exit.target1, label: `止盈一（${exit.target1Id}）`, unit: '元' },
    { id: 'K.tgt2', price: exit.target2, label: `止盈二（${exit.target2Id}）`, unit: '元' },
    { id: 'K.mkt20', price: mkt?.ma20, label: '上证二十日均价', unit: '点', base: mkt?.close },
    { id: 'K.mkt60', price: mkt?.ma60, label: '上证六十日均价', unit: '点', base: mkt?.close },
  ].filter((x) => Number.isFinite(x.price) && x.price > 0);

  /**
   * 持仓现状：把「我有没有这只票、什么成本、现在浮盈浮亏多少」算成一组确定的数字。
   *
   * 昨收取倒数第二根日线。盘中最后一根是今天没走完的，收盘后最后一根就是今天，
   * 两种情况下倒数第二根都是上一交易日 —— 直接用末根当昨收会让当日盈亏恒为 0。
   */
  const prevClose = day.length >= 2 ? day[day.length - 2].close : null;
  const position = {
    held: Boolean(pos?.held),
    cost,
    shares: pos?.shares ?? null,
    todayBuy: pos?.todayBuy ?? null,
    prevClose: Number.isFinite(prevClose) ? prevClose : null,
    // 浮盈金额要份额才能算；只有成本价时只给百分比
    floatAmt: Number.isFinite(cost) && Number.isFinite(pos?.shares) && Number.isFinite(ind.close)
      ? (ind.close - cost) * pos.shares : null,
    todayPnl: Number.isFinite(prevClose) && Number.isFinite(pos?.shares) && Number.isFinite(ind.close)
      ? (ind.close - prevClose) * pos.shares : null,
  };

  /**
   * 今日决策：三种走法、经验概率、期望值，最后落成一个动作。
   *
   * 为什么放在这里而不是 facts 那一层：它是**结论**，不是渲染。界面上的可点击概率图、
   * 模型要照着说的那句话、agent 工具返回的文本，三者都读同一个对象 ——
   * 三处各算一遍，迟早出现「图上说四成、正文说六成」这种自相矛盾。
   *
   * 指数不算：建仓 / 加仓 / 减仓 / 止损对一个指数全都不成立，算出来的动作只能是假的。
   */
  const index = isIndexCode(code);

  /**
   * 被套回本：只有「确实持有 + 有成本价 + 现在是浮亏」三种都成立才算。
   *
   * 为什么绑在持仓上而不对所有人算：这个统计的输入是「你浮亏多少」，没有持仓就没有这个数。
   * 给空仓的人算一个「假如你亏损 X%」的假设，等于把两件事混成一件。
   *
   * 符号约定要小心：这一屏的 `floatPct`（上面那个）是「浮盈率」，正数表示赚钱；
   * `recoveryStats` 要的是「浮亏率」，正数表示套住了。两者符号相反，所以这里取负一次，
   * 变量名也分开叫 —— 混用一个名字时，测试里看不出错，只有真套住的人会看到「浮亏 -9.6%」。
   */
  const underwaterPct = Number.isFinite(floatPct) ? -floatPct : null;
  const recovery = (!index && position.held && Number.isFinite(underwaterPct) && underwaterPct > 0)
    ? recoveryStats(day, { dropPct: underwaterPct })
    : null;

  /**
   * 事件风险否决：付费档那堆数据里，唯一真正会**改变动作**的一件。
   *
   * 为什么要有：公告那一段一直只把风险类型印出来，不参与结论。于是「今天有没有立案调查」
   * 对「该不该建仓」没有任何影响 —— 这正是用户说的「付费和免费差不多」：
   * 数据加进来了，但没有重量。
   *
   * 规则本身在 lib/risk.js（纯函数，可以脱离整份分析单独验证）。
   * 免费档拿不到公告，riskVeto 就是 false。所以同一只票付费档的结论可能比免费档更保守 ——
   * 这不是前后矛盾，是信息多了。
   */
  const riskAnn = riskEvent({ announcements: iv?.ok ? iv.data?.announcements ?? null : null, baseDate: day.at(-1)?.date ?? null });
  /**
   * 供应面：解禁／减持／卖方看空评级。与公告风险不是一回事 ——
   * 立案调查是「公司出事了」（否决），解禁减持是「筹码要变多」（降一档）。
   * 免费档拿不到公告与研报，所以这两条只在付费档生效。
   */
  const dayBase = day.at(-1)?.date ?? null;
  const supply = iv?.ok ? supplyPressure({ announcements: iv.data?.announcements ?? null, baseDate: dayBase }) : null;
  // 只传「看空的那几篇」：slim 之后的 reports 是统计对象，不是原始行数组
  const rating = iv?.ok ? ratingPressure({ reports: iv.data?.reports?.bear ?? null, baseDate: dayBase }) : null;
  // 反向供给：公司在回购、大股东在增持。只做展示，不进决策（不对称原则）
  const support = iv?.ok ? supplySupport({ announcements: iv.data?.announcements ?? null, baseDate: dayBase }) : null;
  // 一致预期：卖方目标价与现价的差距。只有「看不到上行空间」时才降档（见 lib/consensus.js）
  const consensus = iv?.ok
    ? consensusGap({ reports: iv.data?.reports ?? null, close: ind.close, baseDate: day.at(-1)?.date ?? null })
    : null;
  // 最新一份研报的修订方向。A 股目标价几乎总高于现价（实测 5 只票全部高 22%~57%），
  // 所以「目标价低于现价」只是护栏；有信息量的是「同一家把目标价从 X 改成了 Y」
  const revision = iv?.ok ? targetRevision({ reports: iv.data?.reports ?? null }) : null;
  /**
   * 财务层判「不行」时，程序的动作也要跟着停 —— 不能程序说「可以建仓」、
   * 财务那一栏说「不行」。这两个结论并排摆在一屏上，相互矛盾的指导比没有指导更糟。
   *
   * 只认「不行」（两条以上报表硬伤或 ST）；「等一下」不进门 —— 那一条里混着估值偏贵，
   * 它更适合压解读的语气（narrate 已经在做），不适合直接改动作。
   */
  // 快照里的 buyGate 是「生成快照时」算的。若缓存里躺着一份旧版本写的快照
  // （例如 .probe/live-sh601127.json），它没有这一项，财务否决就会静默失效 ——
  // 付费买了数据、门槛却不见了。所以缺了就现算一次，用的是同一个函数，不会有两套口径。
  const financeGate = iv?.ok
    ? (iv.data?.buyGate ?? buyGate({
      notices: iv.data?.notices, fin: iv.data?.fin, financial: iv.data?.financial, valuation: iv.data?.valuation,
    }))
    : null;
  const financeBlock = financeGate?.verdict === '不行';

  const decision = index ? null : buildDecision({
    candles: day,
    indexCandles: ikl?.candles ?? null,
    close: ind.close,
    atr: ind.atr,
    levels,
    exit,
    hold,
    plan,
    position,
    limit,
    // T+1：今天买的今天卖不了，结论那边要据此补一句「今天动不了」
    today: todayKey(),
    riskVeto: Boolean(riskAnn?.veto),
    financeBlock,
    // 用户选的持有期（5/10/20）：整份结论、仓位、金额与解读都跟着它走。
    // 不选就是 null —— buildDecision 那一侧会退回默认档
    horizon: Number.isFinite(opts.horizon) ? opts.horizon : null,
    // 可用的共识差距才参与结论（过期/家数不够的不传，交给事实表解释）
    consensusGap: consensus?.usable ? consensus.gapPct : null,
    consensusCut: revision?.cut ? revision.pct : null,
    // 全市场跌停家数远超涨停：只用来降档，永不用来抬高（见 lib/mood.js 的注释）
    moodWeak: Boolean(mood?.weak),
    supplyHit: Boolean(supply?.hit),
    ratingHit: Boolean(rating?.hit),
    moodText: mood?.ok ? `涨停 ${mood.limitUp} 家 / 跌停 ${mood.limitDown} 家` : null,
  });
  // 否决的理由要跟着结论一起走：界面上只写「等」而不说为什么，用户会以为算错了
  if (decision) decision.risk = riskAnn;
  // 付费档一律写上（哪怕两头都为空）：事实表要能说「查过了，没有」——
  // 与「没付费，查不了」是两句话，不能都沉默
  if (decision && iv?.ok) decision.pressure = { supply: supply ?? null, rating: rating ?? null, support: support ?? null };
  if (decision) decision.consensus = consensus ? { ...consensus, revision } : (revision ? { revision } : null);
  if (decision && financeBlock) {
    decision.finance = { verdict: financeGate.verdict, hard: financeGate.hard, hits: financeGate.hits ?? [] };
  }
  // 付费台账必须放在 decision.finance / decision.consensus 挂上之后。
  // 原先它在前面（第 475 行），于是台账里的「财务体检」「一致预期」两行永远看不到结论 ——
  // financeRow 拿不到 dec.finance 就退回「只做参照」，reportsRow 拿不到 dec.consensus
  // 也退回「只做参照」。结果是一份「付费数据一条都没改变动作」的假账：
  // 门的命中（3 条报表硬伤 → 不买不加仓）根本没进台账（见 docs 一百三十二节）。
  const ledger = paidLedger({ iv, decision });

  /**
   * 换个持有期看：三档都算过了，只是以前只有一行「三档一致」的注脚。
   *
   * 如果十天那一档不划算、五天那一档区间下沿是正的，那结论不是「这只票不能做」，
   * 而是「这只票只值得做短的」—— 后者才是能执行的指导。
   */
  const hz = horizonView(decision);
  const hzText = horizonLine(hz);

  /**
   * 入场价阶梯：同一个止损、同一个目标，换几个入场价各算一遍。
   *
   * 为什么要有：八只票实测六只的结论是「等」。那个结论常常是对的，
   * 但它只说了「现在别买」，没说「那什么价才值得买」—— 后者才是能执行的指导。
   * 候选价位直接取【位置表】里的支撑（现价下方、止损上方），不另造数。
   */
  const ladderStop = Number.isFinite(exit?.stop) ? exit.stop : null;
  const ladderTarget = Number.isFinite(decision?.up?.price) ? decision.up.price : null;
  const ladderCands = [{ id: "now", price: ind.close, note: "现价" }];
  for (const it of levels?.items ?? []) {
    if (it.side !== "support") continue;
    if (!Number.isFinite(it.price)) continue;
    if (it.id === "now") continue;
    ladderCands.push({ id: it.id, price: it.price, note: it.note });
  }
  const ladder = !index && ladderStop && ladderTarget
    ? entryLadder({
      candles: day,
      close: ind.close,
      stop: ladderStop,
      target: ladderTarget,
      candidates: ladderCands,
      horizon: decision?.primaryHorizon ?? undefined,
      // 与决策层同一个起点：两边各用各的起点，就会出现「结论说 -0.03 R、
      // 阶梯里的现价那一行说 -0.02 R」—— 同一件事两个数，读者只能挑一个信
      from: decision?.fromSample ?? 20,
    })
    : null;
  const ladderText = ladder ? ladderLine(ladder, ind.close) : null;

  /**
   * 改口条件：哪个数变了，今天这个结论就该改。
   *
   * 为什么由代码算而不是让模型说：用户要拿它去挂单/盯盘，六位小数的模型幻觉比没有更糟。
   * 这里所有价都复用决策层已经算好的那几个（止损位、加仓触发价、上方/下方边界、上证二十日均价），
   * 需要推的只有「期望刚好转正」那个价，推法见 lib/invalidate.js 的注释。
   */
  const primaryTree = decision?.trees?.find((t) => t.horizon === decision?.primaryHorizon) ?? null;
  /**
   * 照着做十次会怎样：把概率换成「赚几次、亏几次、最坏连亏几次」。
   *
   * 为什么跟着 decision 走而不是自己再算一套：它用的就是这一档的 pUp/pDown 与赔率，
   * 换档位（5/10/20）时必须一起变；自己另取一份数就会出现「概率图说 50%、十次里说 40%」。
   */
  const outcome = decision ? outcomeStats({
    tree: primaryTree,
    sizing: decision.sizing,
    ratio: decision.ratio,
    evPoint: decision.ev?.point,
    side: decision.stance?.side ?? null,
  }) : null;
  const invalidation = index ? null : invalidationFor({
    side: decision?.stance?.side ?? null,
    key: decision?.stance?.key ?? null,
    close: ind.close,
    up: decision?.up?.price,
    down: decision?.down?.price,
    pUp: primaryTree?.pUp,
    evPoint: decision?.ev?.point,
    exit,
    keys,
    regime: decision?.regime ?? null,
  });

  /**
   * 加仓与减仓的后果：用户问的是「这么操作会有什么情况」，所以要钱数，不要方向。
   *
   * 三个价位全部取自决策层已经算好的那几个，不另选一套：加仓价 = 加仓触发价（K.entry，
   * 门槛没凑齐时它也照样存在，它只是一个价位）、止损 = 决策层用的那一个（注意它可能是
   * ATR 兜的临时尺度，见 §60）、目标 = 上方那一道。三处一致，界面上才不会出现
   * 「按 8.35 算减仓、按 8.40 说止盈」。
   */
  const actTree = decision?.trees?.find((t) => t.horizon === decision.primaryHorizon) ?? null;
  const acts = (decision && !index && position.held)
    ? actionConsequences({
      close: decision.close,
      cost,
      shares: position.shares,
      addPx: plan.addZone ?? keys.find((k) => k.id === 'K.entry')?.price ?? null,
      stop: decision.down?.price,
      target: decision.up?.price,
      tree: actTree,
      // 加仓四条门槛没过时不给加仓的钱数：一边清仓一边算加仓，自相矛盾
      planOk: plan.ok,
      R: Number.isFinite(decision.close) && Number.isFinite(decision.down?.price)
        ? decision.close - decision.down.price : null,
      evR: decision.ev?.point,
    })
    : null;

  /**
   * 四种做法的对比：不动 / 加一半 / 减一半 / 清仓。
   *
   * 与上面的 acts 不重复：acts 讲的是每一种做法**自己**的账（摊薄后的成本、放弃了多少期望），
   * 这一张表讲的是它们**放在一起**时的差别 —— 用户问的是「能不能加、能不能减」，
   * 那是比较题，只有并排才回答得了。价位与概率都取同一份，不另采样。
   */
  /**
   * 拿几天更好：持有期从 1 天拉到 20 天，先碰上沿的机会怎么变。
   *
   * 用户会问「拿三天行不行」。以前只给 5 / 10 / 20 三档，答不了这句 ——
   * 时间是他唯一能自己定、又确实改变结果的变量。
   */
  const hcurve = decision && !index
    ? horizonCurve({
      candles: day,
      upPct: decision.up?.pct,
      downPct: Math.abs(decision.down?.pct ?? 0),
      from: decision.fromSample ?? 0,
    })
    : null;
  const hcurveText = hcurve ? curveLine(hcurve) : null;
  /**
   * 哪一节没算出来、为什么。
   *
   * 真实数据里缺指数日线、缺 ATR、日线不够长都会让某一节整段消失。
   * 消失和「今天没话说」在界面上长得一模一样 —— 用户没法区分是「没有信号」还是「没取到数」。
   * 所以这里把原因记下来，由事实表用一行说明，而不是静默省略。
   */
  const missingSections = [];
  if (!index && decision) {
    if (!ikl?.candles?.length) {
      missingSections.push({ id: 'MS', why: '这次没取到上证指数日线，算不出「大盘这样时」那一节' });
    }
    if (!(ind.atr > 0)) missingSections.push({ id: 'SS', why: '这只票没有可用的一天波动幅度，止损对照算不出来' });
    if (!hcurve) missingSections.push({ id: 'HC', why: '日线不够长，持有期曲线画不出来' });
  }
  /**
   * 大盘这样的时候，这一笔的历史概率：按指数位置分三档，各档分开算先到上沿的比例。
   *
   * 之前大盘只用来「否决」：弱档降级。但用户问的是「现在大盘这样，我这只票概率是多少」——
   * 那需要一张按大盘分档的对照表，而不是一句「大盘弱所以别做」。
   */
  const mstate = decision && !index && ikl?.candles
    ? stateTable({
      candles: day,
      indexCandles: ikl.candles,
      horizon: decision.primaryHorizon ?? 10,
      upPct: decision.up?.pct,
      downPct: Math.abs(decision.down?.pct ?? 0),
      from: decision.fromSample ?? 0,
    })
    : null;
  const mstateText = stateLine(mstate);
  /**
   * 止损放多远更划算：目标不动，只挪下方那道线。
   *
   * 用户会问「我止损放近一点是不是更好」。这个问题用一个止损位答不了，
   * 需要一张对照表：四档止损各自的胜率、赔率、期望。
   */
  const stopSens = decision && !index
    ? stopSensitivity({
      candles: day,
      close: decision.close,
      up: decision.up?.price,
      // 幅度取决策层那个数：这里再自己算一遍会得到 3.8557，而决策层印 3.86
      upPct: decision.up?.pct,
      atr: ind.atr,
      horizon: decision.primaryHorizon ?? 10,
      from: decision.fromSample ?? 0,
    })
    : null;
  const stopSensText = stopLine(stopSens);

  /**
   * 相似历史日：「以前有没有过、那次怎么样」。
   *
   * 统计量回答「平均会怎样」，答不了这句。三个具体日期比十个百分比更像证据 ——
   * 但它只是案例，措辞里必须说清楚（概率那条路由三条走法回答）。
   */
  const analog = !index && decision
    ? analogDays({ candles: day, horizon: decision.primaryHorizon ?? 10, atrPct: Number.isFinite(ind.atr) && decision.close > 0 ? (ind.atr / decision.close) * 100 : null, top: 3 })
    : null;
  const analogText = analogLine(analog);
  /**
   * 到期收益分布：四种做法里只有「不动」问的是首达哪一边，其余三行问的是到期赚不赚。
   * 两个口径必须分开算，混成一个就会得出「加仓提高胜率」这种假结论。
   */
  const distHz = decision?.primaryHorizon ?? 10;
  const dist = endReturnDist({ candles: day, horizon: distHz, from: decision?.fromSample ?? 20 });
  const distText = endDistLine(dist);
  const options = (decision && !index && position.held && position.shares > 0)
    ? compareOptions({
      close: decision.close,
      shares: position.shares,
      up: decision.up?.price,
      down: decision.down?.price,
      tree: actTree,
      dist,
    })
    : null;

  /**
   * 什么情况做什么：把三条走法翻成三句可执行的话。
   *
   * 解读里也有类似的三段（模型写的），但模型那一段可能没写或被校验丢掉 ——
   * 那时「什么情况做什么」就空了。这一份由程序给，模型写不写都在。
   */
  const pb = decision ? playbook({ decision, position, options }) : null;
  const pbText = playbookLine(pb);
  /**
   * 「什么条件下才能加」：把每条没过的门槛翻成可观察的条件，并做一次反事实检查 ——
   * 补齐这一条之后，另外三条现在成不成立。
   *
   * 为什么需要反事实：只说「等形态变成放量突破」是不够的 —— 换过去之后可能盈亏比
   * 又不达标，用户白等。逐条算出来，才不会给一个单看成立、合起来无解的条件。
   */
  const unlock = plan.ok ? [] : plan.addWhy.map((gateId) => {
    if (gateId === 'edge') {
      // 四个形态里，哪个在「今天这种口径」下是正边缘？只报有依据的，没有就说没有
      const posConds = ['C1', 'C2', 'C3', 'C4'].filter((cid) => {
        const r = table.rows.find((x) => x.cond === cid && x.period === 'day' && x.horizon === (HORIZONS.day[0]) && x.era === null);
        return r?.judge === 'pos';
      });
      return {
        gate: gateId,
        need: 'day',
        candidates: posConds,
        note: posConds.length
          ? `日线口径下历史上是正边缘的形态：${posConds.join('、')}`
          : '日线口径下没有任何一个形态是正边缘，这条只能等，不能凑',
      };
    }
    if (gateId === 'pos') {
      const first = levels.support?.[0] ?? null;
      return {
        gate: gateId,
        need: first ? first.price : null,
        note: first ? `跌到 ${first.price}（${first.id}）以下，且距离现价超过 1 个 ATR` : '现价下方没有任何支撑位',
      };
    }
    if (gateId === 'trigger') {
      return {
        gate: gateId,
        need: 'close-and-volume',
        note: primary === 'C1' ? '收盘站回 MA20 且量放大到 1.5 倍以上' : '收盘守住且量缩到 0.8 倍以下',
      };
    }
    const r = plan.detail?.ratio;
    return {
      gate: gateId,
      need: MIN_RATIO_FOR_UNLOCK,
      note: Number.isFinite(r?.value)
        ? `现在是 ${r.value}:1，要到 ${MIN_RATIO_FOR_UNLOCK}:1（要么加仓位更低，要么上方阻力更高）`
        : `算不出来：缺少上方压力位或止损位`,
    };
  });

  /**
   * 一句话总起：把上面四块（结论、改口条件、十次、四种做法）压成四句。
   *
   * 放在这里而不是让模型写：这一句是整屏的入口，它必须与下面的每一块逐字一致。
   * 模型自己写完再与四块对齐，等于让它在四个地方同时正确 —— 做不到。
   */
  /**
   * 支持与反对：七条判据并排，成不成立的都列。
   *
   * 放在 brief 之前算：总起句里那句「为什么」如果来自这张账本，两边就不会说两套理由。
   */
  const balance = bullBear({
    decision, plan, isIndex: index, paid: Boolean(iv?.ok), hasFinance: Boolean(iv?.data?.finance ?? iv?.finance),
    riskDays: RISK_ANN_DAYS,
  });

  /**
   * 持有体验：把「概率」换成「中间那一段有多难受」。
   *
   * 只用当前这一档已经算好的统计，不重新采样 —— 这段的作用是翻译，不是再算一遍。
   */
  const pain = decision ? painExperience({
    close: decision.close,
    upPct: decision.up?.pct,
    downPct: decision.down?.pct,
    shares: position.shares,
    tree: primaryTree,
  }) : null;

  /**
   * 等的代价：只在「等」与「小仓试」这一侧给，别的动作没有「等」可谈。
   *
   * 触发价用 K.entry（与改口条件、加仓触发价同一个数），不另选一个 ——
   * 同一屏上两个「等到多少才买」是最容易出的自相矛盾。
   */
  const waiting = decision ? waitCost({
    close: decision.close,
    entry: keys.find((x) => x.id === 'K.entry')?.price ?? plan.addZone ?? null,
    tree: primaryTree,
    side: decision.stance?.side ?? null,
  }) : null;

  /**
 * 和上一交易日比：结论变了没有、为什么变。
 *
 * 稳定性体检量出 41 只票平均每 5 个交易日换一次说法；换说法本身没错，
 * 但用户看到「今天：等」时无法知道昨天是什么、哪一项动了。纪律要能执行，
 * 前提是它能被解释 —— 这一层只解释，不改今天的结论。
 *
 * 三个约束：
 * ① 付费快照复用这一轮已经取到的那份（同一个 iv），不重新请求，不多扣额度；
 * ② 周线与指数按「上一交易日的日期」过滤：拿今天的周线去配昨天的日线，档位会算错；
 * ③ 量化引擎在这一遍里关掉（它要起子进程），上一交易日的结论只用来比驱动，不重算收益；
 * ④ 任何异常都不让整屏失败：算不出来就明说算不出来。
 */
let prevView = null;
if (!index && !opts.skipPrev && day.length > 80) {
  try {
    const cutDay = day.slice(0, -1);
    const cutTo = cutDay.at(-1)?.date ?? null;
    const cutWeek = week.filter((x) => x.date <= cutTo);
    const cutIndex = (ikl?.candles ?? []).filter((x) => x.date <= cutTo);
    const prevMarket = {
      kline: async (c, o = {}) => {
        if (c === INDEX_CODE) return { ok: true, candles: cutIndex, deepOk: true };
        if (o.period === 'week') return { ok: true, candles: cutWeek };
        return { ok: true, candles: cutDay, deepOk: true };
      },
      session: async () => sess,
      overview: async () => ov,
    };
    const quietConfig = {
      load: async () => ({ ...(cfg ?? {}), quant: { ...(cfg?.quant ?? {}), enabled: false } }),
      save: async () => {},
    };
    const prevRun = await collectAnalysis({
      market: prevMarket,
      store: quietConfig,
      // 同一个 iv：不重新请求付费接口，所以这一遍不花钱
      ivSnapshot: async () => iv,
    }, code, { ...opts, skipPrev: true, noCache: true });
    if (prevRun?.ok) {
      const todayDrivers = driversOf({
        date: day.at(-1)?.date,
        close: ind.close,
        ind,
        decision,
        riskVeto: Boolean(riskAnn?.veto),
        financeBlock,
        supplyHit: Boolean(supply?.hit),
        ratingHit: Boolean(rating?.hit),
      });
      const prevDrivers = driversOf(prevRun.data);
      const diffWC = whatChanged(todayDrivers, prevDrivers);
      // 带上 side：客户端只有「side → 中文」的词表（建仓/试仓/持有/减仓/离场/等），
      // 没有 key → 中文的，key 直接印出来是 build-thin 这种英文串
      diffWC.fromSide = prevDrivers.side;
      diffWC.toSide = todayDrivers.side;
      prevView = { date: prevRun.data.to ?? prevRun.data.date ?? null, drivers: prevDrivers, today: todayDrivers, diff: diffWC };
    }
  } catch (e) {
    prevView = { error: e?.message ?? String(e) };
  }
}

/**
 * 长期位置：现在的价放在三年、七年里算高还是低。
 *
 * 位置表只看 60/120/250 日 —— 那回答「这个月在哪」，回答不了「这几年一直在高位还是刚从坑里爬出来」。
 * 日线 800 根（≈3.2 年）与周线 400 根（≈7.7 年）本来就在手上，不需要多取。
 */
const hist = longTermPosition({ day, week, close: ind.close });
const histText = longTermLine(
  hist,
  (v) => (Number.isFinite(v) ? v.toFixed(2) : '—'),
  (v) => (Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(2)}%` : '—'),
);

const brief = briefing({
    code, name: dkl?.name || code, isIndex: index, position,
  // 可执行性：这个股数市场吃不吃得下（lib/liquidity.js 算，事实表与界面都读这一份）
  liq, liqText, decision, invalidation, outcome, options,
  });

  return {
    ok: true,
    data: {
      code,
      name: dkl?.name || code,
      bars: day.length,
      from: day[0]?.date ?? null,
      to: day.at(-1)?.date ?? null,
      close: ind.close,
      chgPct,
      prevClose: prevBarClose,
      limit,
      ind,
      hits,
      hitDetail,
      entry,
      // 周线的 MA20：与日线 MA20 不是同一个数，用户问「跌破的那条线是多少」时要答它
      weekMa20,
      primary,
      primaryPeriod,
      edgeRow: slim(edgeRow),
      trigger,
      // 不排序：Object 的字符串键按插入顺序遍历，正好是「1日 3日 5日 10日 周线 A…」的阅读顺序
      baselines: Object.values(table.base).map(slim),
      rows: table.rows.map(slim),
      // 位置条件是「事先定死的另一组统计」，与形态表并列而不是塞进去：
      // 两边的条件数、持有期都不同，混在一张表里会让「检验次数」这个数字失去意义
      pos: { window: posHist.window, edge: posHist.edge, horizons: posHist.horizons, rows: posHist.rows.map(slim) },
      regime: regime
        ? {
          kind: regime.kind,
          regimePos: regime.regimePos,
          horizons: regime.horizons,
          context: regime.context,
          rows: regime.rows.map(slim),
        }
        : null,
      mkt,
      // 持有期画像：同一档位置、不同持有长度下的「终点」与「途中回撤」。
      // 与【位置历史】并列，不合并：那一组答涨不涨，这一组答「要扛多深、要等多久」
      holding: holding
        ? { kind: holding.kind, window: holding.window, edge: holding.edge, rows: holding.rows }
        : null,
      // 量化引擎：另一套口径的独立结论。失败时留下错误码与原因，让界面能说明「为什么这一节没有」
      quant: quant?.ok ? slimQuant(quant.data) : null,
      quantError: quant?.ok ? null : { code: quant?.code ?? 'FAILED', error: quant?.error ?? '未知原因' },
      // 基本面与机构预期（今日投资数据市场）。与上面几节并列，不参与本站的四条判定：
      // 那四条只看技术面与成本，掺进估值会让「位置成立」变成一个说不清的东西。
      iv: iv?.ok ? iv.data : null,
      // 全市场涨跌停家数：大盘参考的第二条腿（第一条是上证自己的位置）
      mood,
      ladder,
      ladderText,
      dist,
      distText,
      playbook: pb,
      playbookText: pbText,
      analog,
      analogText,
      stopSens,
      stopSensText,
      mstate,
      mstateText,
      hcurve,
      hcurveText,
      hcurveCaveat: CURVE_CAVEAT,
      missingSections,
      hz,
      hzText,
      ivError: iv?.ok ? null : { code: iv?.code ?? 'FAILED', error: iv?.error ?? '未知原因' },
      /**
       * 「该不该卖」的财务层结论。
       *
       * 为什么在这里算而不是放进出快照的那一层：「有没有持仓」只有这一层知道，
       * 而同一个快照会被不同持仓的用户复用 —— 结论跟着用户走，不能跟着快照走。
       */
      sellGate: iv?.ok && position.held ? sellGate(iv.data, position) : null,
      // partial：这一份里有的分块失败了。它不会进缓存（见 investoday.js 的 memo 守卫），
      // 所以界面要能提示「再点一次会重扣额度」
      ivMeta: iv?.ok ? { quota: iv.quota ?? 0, cached: Boolean(iv.cached), ms: iv.ms ?? 0, partial: Boolean(iv.partial) } : null,
      levels: {
        items: levels.items,
        support: levels.support,
        resistance: levels.resistance,
        close: levels.close,
        atr: levels.atr,
      },
      plan,
      exit,
      keys,
      hold,
      position,
      // 可执行性：这个股数市场吃不吃得下（lib/liquidity.js 算一次，事实表与界面读这一份）
      liq,
      liqText,
      // 长期位置：日线三年 + 周线七年（样本不够时为 null）
      hist,
      histText,
      // 改口对比：上一交易日的驱动与差异（算不出来时是 { error }）
      prevView,
      // 今日决策：这一个是「该做什么」，上面那些是「凭什么」。界面把结论放最前面，
      // 概率图与盯盘价跟着它走
      decision,
      /**
       * 付费数据台账：这一天每条付费数据做了什么（改了动作 / 只做参照 / 没取到）。
       *
       * 为什么要跟着结论一起出去：用户的原话是「付费和免费差不多」。这一层不解释数据，
       * 只回答「它有没有改变今天的动作」—— 而这件事从任何单独一项的小块里都看不出来。
       */
      // 改口条件：一屏只给一条（见 lib/invalidate.js 的三条规矩）
      invalidation,
      outcome,
      options,
      balance,
      pain,
      waiting,
      brief,
      ledger,
      // 付费数据值不值：每项的角色、验证状态、今天用上没用上。
      // 与台账同源 —— 两边各算一次的话，出现分歧时没人知道该信哪边
      paidValue: paidValueTable({ ledger }),
      // 指数：没有买卖动作。事实表、界面、agent 工具都要按这个标志换一套说法，
      // 否则会给出「上证指数仓位上限 61.7%」这种不存在的东西
      isIndex: index,
      unlock,
      // 被套回本概率：套住了才有，空仓 / 浮盈 / 指数都是 null。界面与事实表都读这一份
      recovery,
      // 加仓与减仓的后果（钱数）：持有 + 填了份额才算，其余情况都是 null
      acts,
      floatPct: floatPct === null ? null : Math.round(floatPct * 100) / 100,
      // 盘中：日线与周线的最新一根都还没走完。历史频率不受影响（最后一根没有未来收益，
      // 本来就不进统计），但「今天命中什么形态」和量比会失真 —— 量按已成交算，
      // 上午十点的 0.3 倍放到收盘可能是 1.5 倍。这个标记必须传下去，界面要据此提醒。
      session: sess ? { label: sess.label, trading: Boolean(sess.trading), origin: sess.origin ?? null } : null,
      partialDay: Boolean(sess?.trading),
      // 界面要显示「当前用的是哪套口径」，否则用户看到的结论取决于一个看不见的开关
      settings,
      meta: table.meta,
    },
  };
}


















