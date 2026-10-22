/**
 * 单股事实表渲染
 *
 * 为什么单独一层：这段文本有两个去处 —— agent 工具（stock_analysis 直接把它当输出）
 * 和 P3 的解读接口（喂给模型写人话）。两边各写一遍的话，迟早出现「工具说这条是负边缘、
 * 解读说无信号」这种同源不同话，而用户无法判断该信哪个。
 *
 * 逐字稳定是硬要求：动这段之前先看 tools\test-tools.mjs 里的快照断言。
 * 措辞一改，模型引用的事实（编号、n、区间）就对不上编号表了。
 *
 * @author cai shan
 * @date 2026-10-21 14:40
 */

import { condName } from './baserates.js';
import { alignLabel } from './indicators.js';
import { fmtPct } from './format.js';

/** 四条件的英文键 -> 人话。给用户看的东西不写 edge / ratio 这种键名 */
const WHY_LABEL = { edge: '形态边缘', pos: '位置', trigger: '触发', ratio: '盈亏比' };

/** @param {string} k @returns {string} 条件键的人话说法 */
export function whyLabel(k) { return WHY_LABEL[k] ?? k; }

/**
 * 边缘判定的中文说法。
 *
 * 与 baserates.judge 的四个返回值一一对应：pos / neg 是显著方向，none 是区间跨过基准，
 * unknown 是样本不足（n < 15）。这四档不能合并成「有/没有」，因为「样本不足」和
 * 「测了但没有信号」对用户的含义完全不同。
 *
 * @param {string} j @returns {string}
 */
export function judgeLabel(j) {
  switch (j) {
    case 'pos': return '正边缘';
    case 'neg': return '负边缘';
    case 'none': return '无信号';
    default: return '样本不足';
  }
}

/**
 * 按显示宽度右侧补空格。中文按 2 列算，否则表格列对不齐。
 *
 * @param {string|number} s @param {number} width @returns {string}
 */
export function pad(s, width) {
  const str = String(s ?? '');
  let w = 0;
  for (const ch of str) w += ch.charCodeAt(0) > 0x2e80 ? 2 : 1;
  return str + ' '.repeat(Math.max(0, width - w));
}

/**
 * 编号列宽 14 的版本。
 *
 * 为什么不用默认的 10：财务那几个编号最长是 `FIN.netMargin`（13 字符），
 * 用 10 会顶到后面没有空格，读出来是「FIN.netMargin0.6%」。宽 14 留一格。
 */
function pad14(s) { return pad(s, 14); }

/**
 * 持仓提示的三个状态 -> 人话。
 *
 * 为什么不在 facts 里直接写 state 原值：holdPlan 返回的是 'stop' / 'trim' / 'hold'，
 * 模型看到英文键名容易自己发明含义（把 trim 讲成「加仓」）。
 */
export function holdStateLabel(state) {
  switch (state) {
    case 'stop': return '已跌破止损位（纪律上该走，不是预测会跌）';
    case 'trim': return '浮盈状态下已跌破 MA10，按纪律先减一半';
    default: return '继续持有，没有触发止损或减仓条件';
  }
}

/**
 * 金额：带正负号与两位小数，金额用「元」。
 *
 * 与界面上的 money() 分开：这里不排版千分位以外的花样，
 * 而且事实表是给模型读的，写成「+1,234.00 元」比裸数字更难被误读成价格。
 */
function fmtMoney(v) {
  if (!Number.isFinite(v)) return '—';
  const sign = v > 0 ? '+' : '';
  return `${sign}${v.toFixed(2)} 元`;
}

/**
 * 分位的中文说法。
 *
 * 只描述「在样本里的位置」，不说「贵」或「便宜」：PE 分位 85% 只说明过去六年里
 * 85% 的日子比现在便宜，不说明接下来会跌；这个区别在事实表里必须保住。
 */
function ivPctDesc(pct) {
  const p = Math.min(Math.max(pct, 0), 100);
  const band = p <= 10 ? '很低' : p <= 30 ? '偏低' : p <= 70 ? '居中' : p <= 90 ? '偏高' : '很高';
  return `分位 ${Math.round(p)}%（${band}）`;
}

/**
 * 把 collectAnalysis 的结果渲染成事实表（一组文本行）。
 *
 * 行序是阅读顺序：标的与均线 → 历史形态频率 → 位置表 → 四条件 → 止损止盈 → 读法。
 * 位置表与频率表的每一行都带编号，模型只能写编号、数值由程序填，
 * 这是「幻觉价格在结构上不可能发生」的那道闸。
 *
 * @param {object} A collectAnalysis 的 data
 * @param {{head?: string}} [opts] head 是要不要在第一行加取数时刻与数据源健康度
 * @returns {string[]} 逐行文本
 */
export function renderFacts(A, opts = {}) {
  const { ind, levels, plan, exit } = A;
  const hitsDay = A.hits.day;
  const hitsWeek = A.hits.week;
  const primaryCond = A.primary;
  // 渲染沿用「按 id 查基准」的写法，这里把数组还原成同形的表
  const table = { rows: A.rows, meta: A.meta, base: Object.fromEntries(A.baselines.map((b) => [b.id, b])) };

  const f2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : '—');
  const pct0 = (v) => (Number.isFinite(v) ? `${Math.round(v)}%` : '—');
  const num1 = (v) => (Number.isFinite(v) ? v.toFixed(2) : '—');
  /** 区间位置保留一位小数：0.05% 与 0% 在判断「是不是在最低」时含义不同，取整会抹掉 */
  const pctPos = (v) => (Number.isFinite(v) ? `${v.toFixed(1)}%` : '—');
  /** 带符号的百分比，但 -0.00% 一律写成 0.00%：负零看着像有意义的信号 */
  const signedPct = (v) => {
    if (!Number.isFinite(v)) return '—';
    const t = v.toFixed(2);
    return `${t === '-0.00' ? '0.00' : t}%`;
  };
  /** 「现价在均线上方 / 下方」，任一侧缺失就说「—」，不编方向 */
  const sideText = (close, line) => (Number.isFinite(close) && Number.isFinite(line)
    ? (close >= line ? ' 现价在其上方' : ' 现价在其下方') : ' —');
  const L = [];
  if (opts.head) L.push(opts.head, '');

  L.push(`【${A.name} ${A.code}】日线 ${A.bars} 根（${A.from} → ${A.to}）  现价 ${f2(ind.close)}`);
  L.push(`  均线 MA5 ${f2(ind.ma.ma5)}  MA10 ${f2(ind.ma.ma10)}  MA20 ${f2(ind.ma.ma20)}  MA60 ${f2(ind.ma.ma60)}  MA120 ${f2(ind.ma.ma120)}  MA250 ${f2(ind.ma.ma250)}`);
  L.push(`  排列 ${alignLabel(ind.align)}   距均线 MA20 ${fmtPct(ind.distMa.ma20)}  MA60 ${fmtPct(ind.distMa.ma60)}  MA250 ${fmtPct(ind.distMa.ma250)}`);
  // 盘中的量按已成交算，必须说明，否则「量比 0.3」会被当成缩量
  const volTag = A.partialDay ? '，盘中未走完，偏低' : '';
  L.push(`  ATR14 ${f2(ind.atr)}（${f2(ind.atrPct)}%）   量比 ${f2(ind.volRatio5)}（末根量 ÷ 前 5 根均量${volTag}）`);
  L.push(`  区间位置 60根 ${f2(ind.pos.d60)}%   120根 ${f2(ind.pos.d120)}%   250根 ${f2(ind.pos.d250)}%`);
  // 涨跌停与今日涨跌：没有这一行，模型会给出「收盘跌破 8.71 就走」这种当天不可能成交的规则
  if (A.limit && Number.isFinite(A.limit.down)) {
    const tags = [];
    // 盘中还没收盘时写「现封在」，不能写成「收盘」—— 用户会以为今天已经定了
    const trading = Boolean(A.partialDay);
    if (A.limit.closedAtUp) tags.push(trading ? '现封在涨停' : '涨停收盘');
    else if (A.limit.hitUp) tags.push('盘中触及涨停');
    if (A.limit.closedAtDown) tags.push(trading ? '现封在跌停' : '跌停收盘');
    else if (A.limit.hitDown) tags.push('盘中触及跌停');
    L.push(`  今日 ${signedPct(A.chgPct)}   昨收 ${f2(A.limit.prevClose)}`
      + `   涨停 ${f2(A.limit.up)}（${Math.round(A.limit.pct * 100)}%）   跌停 ${f2(A.limit.down)}`
      + (tags.length ? `   【${tags.join('、')}】` : ''));
  }
  L.push('');

  // ---- 我的持仓
  // 为什么放在这么靠前：用户问「结合我的持仓分析」时，答案要能直接对应到「我有没有这只票」。
  // 只给成本价而不说持没持有，模型就会写出「你的成本在这条支撑上方」这种
  // 看着针对你、其实对空仓用户毫无意义的话。
  const P = A.position ?? null;
  if (P && P.held) {
    const amtTag = Number.isFinite(P.floatAmt) ? `（${fmtMoney(P.floatAmt)}）` : '（未填份额，只给比例）';
    L.push(`【我的持仓】已持有${P.shares ? ` ${P.shares} 股` : '（份额未填）'}，成本 ${f2(P.cost)}，现价 ${f2(ind.close)}`
      + ` → 浮动 ${fmtPct(A.floatPct)}${amtTag}`);
    const bits = [];
    if (Number.isFinite(P.todayPnl)) bits.push(`今日盈亏 ${fmtMoney(P.todayPnl)}（昨收 ${f2(P.prevClose)}）`);
    if (Number.isFinite(P.cost) && Number.isFinite(ind.atr) && ind.atr > 0) {
      bits.push(`成本距现价 ${Math.abs(ind.close - P.cost).toFixed(2)} 元（${(Math.abs(ind.close - P.cost) / ind.atr).toFixed(1)} 倍 ATR）`);
    }
    if (bits.length) L.push(`  ${bits.join('   ')}`);
    // 成本在位置表的哪一格之间：用户真正想知道的是「跌到哪我该慌、涨到哪我先减」
    const support = levels.support.filter((x) => Number.isFinite(P.cost) && x.price < P.cost).at(-1)
      ?? levels.support.at(-1) ?? null;
    const resist = levels.resistance.find((x) => Number.isFinite(P.cost) && x.price > P.cost) ?? null;
    if (support || resist) {
      L.push(`  成本位于 ${support ? `支撑 ${support.id}（${f2(support.price)}）上方` : '所有支撑下方'}`
        + `${resist ? `，压力 ${resist.id}（${f2(resist.price)}）下方` : '，上方没有压力位'}`);
    }
    if (P.todayBuy) L.push(`  今天刚买：${P.todayBuy === true ? '是（成本里含今天的成交）' : String(P.todayBuy)}`);
    if (A.hold?.state) L.push(`  按当前口径的持仓提示：${holdStateLabel(A.hold.state)}`);
  } else {
    L.push('【我的持仓】未持有这只票（配置里没有设成本与份额）。下面的判断只回答「现在该不该建仓」，与已有仓位无关。');
  }
  L.push('');

  // ---- 历史频率：只列有方向的格子 + 今日命中形态的所有持有期
  L.push('【历史形态频率】区间为 95% Wilson 区间；n 为非重叠样本；基准与条件用同一段样本');
  const baseLines = Object.values(table.base)
    .filter((b) => b.n > 0)
    .map((b) => `${b.id} ${pct0(b.upPct)}（相位 ${b.phaseRange?.[0]}~${b.phaseRange?.[1]}%）`);
  L.push(`  基准：${baseLines.join('   ')}`);
  L.push('  id          条件      口径      胜率   n     区间        基准   判定');
  const showRows = table.rows.filter((r) => r.judge === 'pos' || r.judge === 'neg'
    || (primaryCond && r.cond === primaryCond));
  if (showRows.length === 0) L.push('  （没有任何一个格子的区间越过基准；也就是说这套形态在这只票上没有可用的边缘）');
  for (const r of showRows) {
    const unit = r.period === 'week' ? '周' : '日';
    L.push(`  ${pad(r.id, 12)}${pad(condName(r.cond), 10)}${pad(`${r.horizon}${unit}`, 9)}${pad(pct0(r.upPct), 6)}${pad(r.n, 7)}${pad(r.ci ? `${Math.round(r.ci[0])}~${Math.round(r.ci[1])}%` : '—', 13)}${pad(pct0(r.base), 7)}${judgeLabel(r.judge)}`);
  }
  if (showRows.length > 0 && showRows.length < table.rows.length) {
    L.push(`  （其余 ${table.rows.length - showRows.length} 个格子的区间都跨过基准，判为无信号，未列出）`);
  }
  const hitTag = A.partialDay ? '（盘中，收盘前会变）' : '';
  /**
   * 命中条件带上「以哪条线为界」的数值。
   *
   * 用户原话：「今天刚命中周线跌破二十天平均成本，这个成本的多少？」——
   * 只说形态名等于没说。周线的 MA20 与日线 MA20 是两个数，所以按 period 取。
   * C4（超跌）与均线无关，套 MA20 会误导，原样返回。
   */
  const fmtHit = (cond, period) => {
    const name = condName(cond);
    const d = (A.hitDetail ?? []).find((x) => x.period === period && x.cond === cond);
    if (!d || cond === 'C4' || !Number.isFinite(d.ma20) || !Number.isFinite(d.close)) return name;
    const dist = ((d.close - d.ma20) / d.ma20) * 100;
    return `${name}（${period === 'week' ? '周线' : '日线'} MA20 ${f2(d.ma20)}，收盘 ${f2(d.close)}，`
      + `${dist < 0 ? '低' : '高'} ${Math.abs(dist).toFixed(2)}%）`;
  };
  L.push(`  今日命中：日线 ${hitsDay.length ? hitsDay.map((c) => fmtHit(c, 'day')).join('、') : '无'}；`
    + `周线 ${hitsWeek.length ? hitsWeek.map((c) => fmtHit(c, 'week')).join('、') : '无'}${hitTag}`);
  L.push(`  检验次数 ${table.meta.tests}（条件事先定死，不做事后挑选；多重检验后只能说「有迹象」）`);
  L.push('');

  // ---- 大盘环境：个股不是孤立的，同一天大盘 -0.6% 时 -4% 与 -0.5% 含义完全不同
  // 取不到指数时明确写「取不到」，不省略整段 —— 省略会让模型以为大盘没问题
  L.push('【大盘环境】个股的涨跌要放在大盘背景里看；这里只给位置和方向，不做预测');
  const mk = A.mkt;
  if (!mk) {
    L.push('  （这次没取到指数数据，所以下面的判断没有大盘背景，别自己补一个）');
  } else {
    L.push(`  ${mk.name} ${mk.code} ${f2(mk.close)}  当日 ${fmtPct(mk.chgPct)}  ${mk.date ?? ''}`);
    L.push(`  位置 近60日区间 ${pctPos(mk.pos60)}   近250日区间 ${pctPos(mk.pos250)}   排列 ${mk.alignLabel}`);
    L.push(`  MA20（${f2(mk.ma20)}）${sideText(mk.close, mk.ma20)}   MA60（${f2(mk.ma60)}）${sideText(mk.close, mk.ma60)}`
      + `   近20日 ${fmtPct(mk.ret20)}   量比 ${num1(mk.volRatio5)}`);
    if (mk.rs20 !== null) {
      L.push(`  相对强弱 本票近20日 ${fmtPct(mk.stockRet20)} vs 指数 ${fmtPct(mk.ret20)}`
        + ` → ${mk.rs20 >= 0 ? '跑赢' : '跑输'} ${Math.abs(mk.rs20).toFixed(2)} 个百分点`);
    }
  }
  L.push('');

  // ---- 位置历史：用户问的是「现在就最低，历史上同样在最低之后是什么行情」
  // 当前落在哪一档由程序算出来写进表里：让模型自己比大小，它会把中间档也说成「在低位」
  const d60 = A.ind.pos?.d60;
  const band = !Number.isFinite(d60) ? '取不到'
    : d60 <= A.pos.edge ? '属于低位档'
      : d60 >= 100 - A.pos.edge ? '属于高位档'
        : '属于中间档（既不在低位也不在高位，下面两组只能当参考）';
  L.push(`【位置历史】现在在近 ${A.pos.window} 日区间的 ${Number.isFinite(d60) ? d60.toFixed(2) : '—'}%，${band}；`
    + `位置 ≤${A.pos.edge} 记为低位、≥${100 - A.pos.edge} 记为高位，以下是历史上同样处于该位置之后的表现`);
  L.push('  id          位置   持有期   胜率   n     区间        平均     中位     基准   判定');
  for (const r of A.pos.rows) {
    L.push(`  ${pad(r.id, 13)}${pad(r.kind === 'low' ? '低位' : '高位', 7)}${pad(`${r.horizon}日`, 8)}`
      + `${pad(pct0(r.upPct), 6)}${pad(r.n, 7)}`
      + `${pad(r.ci ? `${Math.round(r.ci[0])}~${Math.round(r.ci[1])}%` : '—', 13)}`
      + `${pad(fmtPct(r.avg), 9)}${pad(fmtPct(r.median), 9)}${pad(pct0(r.base.upPct), 7)}${judgeLabel(r.judge)}`);
  }
  L.push('  持有期 1/5/10/15/20 个交易日 = 第二天/一周/两周/三周/四周。'
    + '  低/高位各 5 个持有期，共 10 格；条件事先定死，不看结果挑格子。'
    + '平均与中位差很大时说明结果被少数极端样本拉着，中位更能代表「大多数时候」。');

  // ---- 当时大盘：低位不等于「同样的处境」，要按大盘当时的状态再切一刀
  if (A.regime) {
    const g = A.regime;
    const c = g.context;
    L.push(`  当时大盘：这 ${c.n} 个${g.kind === 'low' ? '低位' : '高位'}日里，上证当日涨跌中位 ${signedPct(c.idxChgMedian)}，`
      + `处于近60日区间位置的中位 ${pctPos(c.idxPosMedian)}，其中 ${pct0(c.weakShare)} 的时间大盘也在弱势档`
      + `（指数当时在自己近60日区间 ≤${g.regimePos}% 记为弱）${c.missing > 0 ? `；另有 ${c.missing} 个交易日取不到指数，未计入` : ''}`);
    L.push('  id                      大盘   持有期   胜率   n     区间        平均     基准   判定');
    for (const r of g.rows) {
      L.push(`  ${pad(r.id, 23)}${pad(r.weak ? '也弱' : '不弱', 6)}${pad(`${r.horizon}日`, 8)}`
        + `${pad(pct0(r.upPct), 6)}${pad(r.n, 7)}`
        + `${pad(r.ci ? `${Math.round(r.ci[0])}~${Math.round(r.ci[1])}%` : '—', 13)}`
        + `${pad(fmtPct(r.avg), 9)}${pad(pct0(r.base.upPct), 7)}${judgeLabel(r.judge)}`);
    }
    L.push(`  只有 ${g.horizons.join(' 日与 ')} 日两档，样本一分为二后格子更多只会更空；判定仍是「区间越过基准才算有优势」。`);
  }
  L.push('');

  // ---- 持有期画像：同一档位置、拿不同长度，终点在哪、路上要先扛多深
  // 为什么单开一节：位置历史只答「涨不涨」。用户问「该持有多久」时真正卡住他的是途中那一段 ——
  // 终点中位为正、途中中位回撤很深时，说「拿一个月」等于什么都没说。
  if (A.holding) {
    const hp = A.holding;
    L.push(`【持有期研究】现在处在${hp.kind === 'low' ? '低位' : '高位'}档，历史上同类位置拿不同长度：终点在哪、路上要先扛多深（回撤按收盘算，纪律用的也是收盘）`);
    L.push('  id            持有期   正收益   n     区间        终点中位   中间五成区间      途中回撤中位   最差一成   判定');
    for (const r of hp.rows) {
      const band = r.horizon === 60 ? '约三个月' : `${r.horizon}日`;
      L.push(`  ${pad(r.id, 14)}${pad(band, 9)}${pad(pct0(r.upPct), 8)}${pad(r.n, 6)}`
        + `${pad(r.ci ? `${Math.round(r.ci[0])}~${Math.round(r.ci[1])}%` : '—', 13)}`
        + `${pad(signedPct(r.median), 12)}`
        + `${pad(`${signedPct(r.p25)} ~ ${signedPct(r.p75)}`, 18)}`
        + `${pad(signedPct(r.ddMedian), 15)}${pad(signedPct(r.ddWorstDecile), 11)}${judgeLabel(r.judge)}`);
    }
    L.push('  读法：终点中位为正但途中回撤中位很深，意思是「方向可能对、路很难走」；'
      + '「最差一成」是你必须扛得住的那一档，扛不住就不该用这个持有长度。');
    const best = hp.rows.filter((r) => Number.isFinite(r.ddMedian)).sort((a, b) => a.horizon - b.horizon);
    if (best.length) {
      L.push(`  按持有期从短到长看，途中回撤中位依次是 ${best.map((r) => `${r.horizon}日 ${signedPct(r.ddMedian)}`).join('、')}`
        + '——变深说明「拿得越久、路上越颠」，不代表终点更差。');
    }
    L.push('');
  }

  // ---- 位置表
  L.push('【位置表】现价下方的支撑与上方的压力，都带编号，引用时写编号');
  for (const x of levels.items) {
    L.push(`  ${pad(x.id, 10)}${pad(f2(x.price), 9)}${pad(x.side === 'support' ? '支撑' : x.side === 'resistance' ? '压力' : '持平', 6)}距现价 ${fmtPct(x.distPct)}${Number.isFinite(x.distAtr) ? `（${x.distAtr.toFixed(1)} 倍 ATR）` : ''}  ${x.note}`);
  }
  L.push('');

  // ---- 关键价位：专供「接下来看什么」引用
  // 用户的原话是「接下来看什么，能不能把具体的价格带上」。方向性的话模型本来就会写，
  // 缺的是可核对的数：哪条线、多少钱、离现价多远。每个都带编号，模型才能写进正文
  L.push('【关键价位】每条都带编号，引用时写编号；「接下来看什么」要落到这里的价，不要只说方向');
  const nearOf = (k) => {
    // 上证那两条要用指数自己的收盘比，拿个股现价比会得出「下方 99%」这种荒谬的数
    const base = Number.isFinite(k.base) ? k.base : ind.close;
    if (!Number.isFinite(k.price) || !Number.isFinite(base) || k.price <= 0) return '';
    const p = ((base - k.price) / k.price) * 100;
    return `现价比它${p >= 0 ? '高' : '低'} ${Math.abs(p).toFixed(2)}%`;
  };
  for (const k of A.keys ?? []) {
    L.push(`  ${pad(k.id, 10)}${pad(f2(k.price), 9)}${k.unit}  ${k.label}  ${nearOf(k)}`);
  }
  L.push('');

  // ---- 量化引擎：另一套口径的独立结论
  // 为什么不把它并进上面的判定：它按「23 个策略命中/不命中」打分，没有样本、没有区间；
  // 本站的判定要有非重叠样本与 95% 区间。两套结论并排才诚实，合并成一个就是编。
  if (A.quant || (A.quantError && A.quantError.code !== 'DISABLED')) {
    L.push('【量化引擎】第三方「多策略量化研究」引擎的结论：按规则命中打分，没有样本与区间；与本站判定不同层，不许合并成一句话');
    const q = A.quant;
    if (!q) {
      L.push(`  （这一节没跑通：${A.quantError?.code ?? '未知'} —— ${A.quantError?.error ?? ''}；不要自己补它的结论）`);
    } else {
      L.push(`  ${pad('Q.rsi14', 10)}RSI14 ${pad(Number.isFinite(q.rsi14) ? q.rsi14.toFixed(1) : '—', 9)}`
        + `均线排列 ${q.maStructure ?? '—'}   数据时点 ${q.date ?? '—'}`);
      L.push(`  ${pad('Q.ret20', 10)}近20日涨跌 ${fmtPct(q.ret20)}（本站 ${fmtPct(A.ind.returns.d20)}）`
        + `   近60日 ${fmtPct(q.ret60)}`);
      const hitText = q.hits.length
        ? q.hits.map((h) => `${h.id} ${h.name}${Number.isFinite(h.score) ? ` ${h.score.toFixed(2)}` : ''}`).join('、')
        : '无';
      L.push(`  ${pad('Q.hit', 10)}今天命中 ${q.hits.length} / ${q.total} 个策略：${hitText}`);
      const bt = q.bt ?? {};
      L.push(`  ${pad('Q.trades', 10)}趋势回测（${bt.strategy ?? '—'}，250 个交易日）交易 ${Number.isFinite(bt.trades) ? bt.trades : '—'} 次`
        + `   总收益 ${fmtPct(bt.totalReturn)}`);
      L.push(`  ${pad('Q.win', 10)}回测胜率 ${Number.isFinite(bt.winRate) && Number.isFinite(bt.trades) && bt.trades > 0 ? `${Math.round(bt.winRate)}%` : '—（0 次交易，胜率无意义）'}`);
      if (q.verdict?.label) {
        L.push(`  它的综合判断：${q.verdict.label}${q.verdict.reasons?.length ? ` —— 依据「${q.verdict.reasons.join('」「')}」` : ''}`);
        L.push('  这句只代表那个引擎的规则，不是本站的判定；两边不一致时并列说，不合并、不挑一个');
      }
    }
    L.push('');
  }

  // ---- 今日投资：估值 / 机构预期 / 资金筹码 / 公告
  // 为什么单列一节、不并进上面的四条判定：那四条只看技术面与成本。估值掺进去会让
  // 「位置成立」变成一个说不清的东西——同一个价位，PE 分位 85% 和 5% 会导致相反的结论，
  // 而那个结论没有样本支撑。所以这里只给事实与编号，判断交给模型按五问去组织。
  if (A.iv || (A.ivError && A.ivError.code !== 'DISABLED')) {
    const iv = A.iv;
    if (!iv) {
      const e = A.ivError ?? {};
      const hint = e.code === 'FREE'
        ? '这一档是免费分析（0 额度），本来就不取付费数据；要估值、机构预期、资金、公告、财务体检，请点「付费分析」'
        : e.code === 'NO_KEY'
          ? '还没配今日投资的 API Key（设置里填上才有这一节）'
          : e.code === 'QUOTA'
            ? '今日投资的额度用完了（免费 200 次已耗尽，或资源包到期），去个人中心买资源包后这一节才会回来'
            : e.code === 'AUTH'
              ? 'API Key 无效或这个 Key 没有这几个接口的权限'
              : `${e.code ?? '未知'} —— ${e.error ?? ''}`;
      L.push(`【基本面与机构预期】（这一节没拿到：${hint}；不要自己补它的结论）`, '');
    } else {
      const close = Number.isFinite(ind.close) ? ind.close : null;
      const upside = (t) => (Number.isFinite(t) && close ? ((t - close) / close) * 100 : null);
      /** 元 → 亿。财务数字动辄十一二位，直接写出来读不了 */
      const yi = (v) => (Number.isFinite(v) ? `${(v / 1e8).toFixed(2)} 亿` : '—');

      // ---- 一票否决门放在最前面：命中 ST/退市时，后面所有「贵不贵、好不好」都不该被引用
      if (iv.notices) {
        const n = iv.notices;
        if (n.hit) {
          L.push(`【特别处理】${pad('IV.st', 10)}命中风险警示：stStatus=${n.st ?? '—'}，listStatus=${n.listStatus ?? '—'}，`
            + `公告日 ${n.lastChange ?? '—'}（${n.reason ?? '—'}）`);
          L.push('  这一项是**一票否决**：有 ST/退市风险时，下面的估值便宜、机构看好都不构成买入理由，先解决这一条再说');
        } else {
          L.push(`【特别处理】${pad('IV.st', 10)}没有 ST／退市风险（stStatus=${n.st ?? '—'} 无特别处理；`
            + `最近一条变动是 ${n.lastChange ?? '—'}「${n.reason ?? '—'}」）${n.cancelDate ? `；摘帽公告日 ${n.cancelDate}` : ''}`);
        }
        if (iv.basic?.name) {
          L.push(`  ${pad('IV.biz', 10)}${iv.basic.name}（${iv.basic.board ?? '—'}，${iv.basic.sizeType ?? '—'}/${iv.basic.style ?? '—'}，`
            + `上市 ${iv.basic.listDate ?? '—'}）主营：${iv.basic.business ?? '—'}`);
        }
        L.push('');
      }

      if (iv.valuation) {
        const v = iv.valuation;
        L.push(`【估值】现价 ${f2(close)} 对应什么贵贱（数据日 ${v.date ?? '—'}，本公司口径与腾讯 TTM 一致，已核对）`);
        if (v.span) L.push(`  分位样本 ${v.span.from} → ${v.span.to}（${v.span.n} 个交易日；库里共 ${v.span.all} 个）`);
        L.push(`  ${pad('IV.pe', 10)}PE ${f2(v.pe)}${Number.isFinite(v.pePct) ? `   ${ivPctDesc(v.pePct)}` : ''}`
          + `   扣非 PE ${f2(v.peDeducted)}`);
        L.push(`  ${pad('IV.pb', 10)}PB ${f2(v.pb)}${Number.isFinite(v.pbPct) ? `   ${ivPctDesc(v.pbPct)}` : ''}`
          + `   市销率 PS ${f2(v.ps)}   股息率 ${Number.isFinite(v.divYield) ? `${v.divYield.toFixed(2)}%` : '—'}`);
        if (Number.isFinite(v.mcap)) L.push(`  ${pad('IV.mcap', 10)}总市值 ${(v.mcap / 1e8).toFixed(2)} 亿`);
        // PE 分位与 PB 分位打架，通常是利润被打下去了：这时 PE 分位几乎不能用来判贵贱
        if (Number.isFinite(v.pePct) && Number.isFinite(v.pbPct) && Math.abs(v.pePct - v.pbPct) >= 30) {
          L.push(`  注意：PE 分位 ${Math.round(v.pePct)}% 与 PB 分位 ${Math.round(v.pbPct)}% 相差 ${Math.round(Math.abs(v.pePct - v.pbPct))} 个点，`
            + '两者对「贵不贵」的结论相反；这种时候 PE 受盈利波动支配，别只引 PE 分位');
        }
        L.push('');
      }

      if (iv.reports?.latest) {
        const r = iv.reports;
        const latest = r.latest;
        L.push('【机构预期】卖方研报的预测与评级：这是**别人的预期**，没有样本与区间，不算本站判定');
        L.push(`  ${pad('IV.rn', 10)}取了最新 ${r.n} 篇 / ${r.institutions} 家机构（库里共 ${r.total} 篇）`);
        if (Number.isFinite(r.targetMedian)) {
          const med = r.targetMedian;
          const medRecent = Number.isFinite(r.targetMedianRecent) ? r.targetMedianRecent : null;
          L.push(`  ${pad('IV.target', 10)}目标价中位 ${f2(med)}${Number.isFinite(upside(med)) ? `（较现价 ${signedPct(upside(med))}）` : ''}`
            + `${medRecent !== null ? `   最近 5 篇中位 ${f2(medRecent)}` : ''}`
            + `   区间 ${f2(r.targetLow)} ~ ${f2(r.targetHigh)}（${r.targetN} 篇给了目标价）`);
        }
        const ratingText = Object.entries(r.ratings ?? {})
          .sort((a, b) => b[1] - a[1]).slice(0, 4)
          .map(([k, n]) => `${k} ${n}`).join(' / ');
        if (ratingText) L.push(`  ${pad('IV.rating', 10)}评级分布 ${ratingText}（各家口径不统一，不合并成一个分数）`);
        L.push(`  ${pad('IV.latest', 10)}最新一篇 ${latest.date} ${latest.institution ?? '—'}「${latest.rating ?? '—'}」`
          + `   目标价 ${f2(latest.target)}${Number.isFinite(latest.targetPrev) ? `（上次 ${f2(latest.targetPrev)}）` : ''}`);
        if (latest.title) L.push(`  ${pad('IV.title', 10)}${latest.title}`);
        if (Number.isFinite(latest.epsT1)) {
          L.push(`  ${pad('IV.eps', 10)}T+1 EPS 预测 ${latest.epsT1.toFixed(2)}`
            + `${Number.isFinite(latest.epsT1Prev) ? `（上次 ${latest.epsT1Prev.toFixed(2)}` : ''}`
            + `${Number.isFinite(latest.epsCutPct) ? `，${latest.epsCutPct > 0 ? '上调' : '下修'} ${Math.abs(latest.epsCutPct).toFixed(1)}%）` : (Number.isFinite(latest.epsT1Prev) ? '）' : '')}`);
        }
        const fwd = [['T+1', latest.peFwdT1], ['T+2', latest.peFwdT2], ['T+3', latest.peFwdT3]]
          .filter(([, x]) => Number.isFinite(x));
        if (fwd.length) L.push(`  ${pad('IV.fwd', 10)}前瞻 PE ${fwd.map(([k, x]) => `${k} ${f2(x)}`).join('   ')}（按它自己的盈利预测算，预测一旦错，这个数也错）`);
        L.push('');
      }

      if (iv.flow || iv.holders) {
        L.push('【资金与筹码】谁在买谁在卖，筹码在集中还是在分散');
        const fl = iv.flow;
        if (fl) {
          const yi = (v) => (Number.isFinite(v) ? `${(v / 10000).toFixed(2)} 亿` : '—');
          L.push(`  ${pad('IV.flow', 10)}主力净流入：当日 ${yi(fl.main1)}   近 5 日 ${yi(fl.main5)}   近 20 日 ${yi(fl.main20)}（正=流入）`);
          L.push(`  ${pad('IV.ctrl', 10)}控盘比例 ${Number.isFinite(fl.control) ? fl.control.toFixed(2) : '—'}（它的口径，按大单成交占比算）`
            + `   内外盘差 ${Number.isFinite(fl.bidAsk) ? `${fl.bidAsk.toFixed(0)} 手` : '—'}（负=内盘多，卖压大）`);
        }
        const h = iv.holders;
        if (h) {
          L.push(`  ${pad('IV.holder', 10)}股东户数 ${h.count.toLocaleString('en-US')} 户（截至 ${h.endDate ?? '—'}，${h.publishDate ?? '—'} 披露·${h.source ?? '—'}）`
            + `${Number.isFinite(h.chgPct) ? `   比上期 ${signedPct(h.chgPct)}` : ''}`);
          if (Number.isFinite(h.chgPct)) {
            L.push(`  ${pad('', 10)}户数减少=筹码向少数人集中，增加=散户在接；这只是持仓结构，不直接说明涨跌`);
          }
          // 户均持股股数 = 流通股 ÷ 股东户数。用**股数**而不是金额：金额会跟着股价涨，
          // 分不清是「筹码集中了」还是「股价涨了」。分母只能用总户数 —— 实测
          // `floatShareHolderCount` 永远返回 null，所以这一列是「户均持有流通股」的近似。
          const sf = iv.basic?.sharesFloat;
          if (Number.isFinite(sf) && h.count > 0) {
            L.push(`  ${pad14('IV.avgHold')}户均持有流通股 ${Math.round(sf / h.count).toLocaleString('en-US')} 股`
              + `（流通股 ${(sf / 1e8).toFixed(2)} 亿股 ÷ ${h.count.toLocaleString('en-US')} 户；股数不受股价影响，跨期可比）`);
          }
        }
        L.push('');
      }

      if (iv.announcements) {
        const a = iv.announcements;
        L.push(`【近期公告】近 ${a.n} 条（库里共 ${a.total} 条）；只列事件，不解读公告内容`);
        if (a.risks.length) {
          for (const r of a.risks) L.push(`  ${pad('IV.risk', 10)}${r.date} 【${r.risk}】${r.title}`);
        } else {
          L.push(`  ${pad('IV.risk', 10)}这 ${a.n} 条里没有解禁/减持/立案/质押/业绩预告这类风险类型`);
        }
        for (const r of a.recent.slice(0, 3)) L.push(`  ${pad('IV.an', 10)}${r.date} ${r.title}`);
        L.push('');
      }

      // ---- 财务体检
      if (iv.fin && (iv.fin.profit || iv.fin.strength || iv.fin.tables || iv.verdicts?.length)) {
        const t = iv.fin.tables;
        const inc = t?.income ?? null;
        const bal = t?.balance ?? null;
        const cfl = t?.cash ?? null;
        const typeText = { I: '中报（累计口径）', A: '年报', Q1: '一季报', Q2: '二季报', Q3: '三季报' }[inc?.type] ?? (inc?.type ?? '—');
        // peers 是按指标码存的一层（`{ f2030: {...} }`），取第一个就是当前用的那个
        const pr = iv.fin.peers ? Object.values(iv.fin.peers)[0] : null;
        L.push(`【财务体检】最近一期 ${inc?.period ?? bal?.period ?? '—'} ${typeText}`
          + `${pr?.industry ? `；所属 ${pr.industry}（${pr.n ?? '—'} 家同行）` : ''}`
          + `${iv.financial ? '；金融业，杠杆类指标单独处理' : ''}`);

        if (inc) {
          const g = iv.fin.growth ?? {};
          L.push(`  ${pad14('FIN.rev')}营业收入 ${yi(inc.revenue)}`
            + `${Number.isFinite(g.revGrowth) ? `   总收入增速 ${signedPct(g.revGrowth)}（TTM 当前值）` : ''}`
            + `${Number.isFinite(g.rev3y) ? `   三年每股收入增速 ${signedPct(g.rev3y)}` : ''}`);
          L.push(`  ${pad14('FIN.net')}净利润 ${yi(inc.netProfit)}   归母 ${yi(inc.netProfitParent)}`
            + `${Number.isFinite(inc.epsBasic) ? `   每股收益 ${inc.epsBasic.toFixed(2)} 元` : ''}`);
          if (t.singleQuarter) {
            const q = t.singleQuarter;
            L.push(`  ${pad14('FIN.q2')}最新一季单季：营收 ${yi(q.revenue)}、净利润 ${yi(q.netProfit)}`
              + `（= 本报告期累计 − 上一期累计，不是单季披露值）`);
          }
        }
        if (cfl) {
          // 编号叫 cashflow 而不是 cfo：下面判定那一节已经用 `FIN.cfo` 讲现金流了，
          // 同一节里两个 `FIN.cfo` 会让模型引用到两种不同的说法。
          L.push(`  ${pad14('FIN.cashflow')}经营 ${yi(cfl.cfo)}   投资 ${yi(cfl.cfi)}   筹资 ${yi(cfl.cff)}`);
          if (Number.isFinite(cfl.cashBegin) && Number.isFinite(cfl.cashEnd)) {
            const chg = cfl.cashEnd - cfl.cashBegin;
            L.push(`  ${pad14('FIN.cash')}现金 ${yi(cfl.cashBegin)} → ${yi(cfl.cashEnd)}（本报告期${chg >= 0 ? '增加' : '减少'} ${yi(Math.abs(chg))}）`);
          }
        }
        const s = iv.fin.strength;
        if (s && (s.zScore !== null || s.fScore !== null || s.mScore !== null)) {
          // 同理改叫 riskScore：`FIN.z` 留给判定那一节（它带着「低于 1.81 属高风险区」的解释）
          L.push(`  ${pad14('FIN.riskScore')}Z 分数 ${f2(s.zScore)}（破产风险，越低越险）  F 分数 ${s.fScore ?? '—'}（基本面趋势）  `
            + `M 分数 ${f2(s.mScore)}（造假嫌疑，越负越好）`);
        }
        const p = iv.fin.profit;
        if (p && (p.score !== null || iv.fin.growth?.score !== null || s?.score !== null)) {
          L.push(`  ${pad14('FIN.score')}盈利 ${f2(p.score)} 分 / 成长 ${f2(iv.fin.growth?.score)} 分 / 财务实力 ${f2(s?.score)} 分`
            + '（100 分制，是同行里的相对位置，不是绝对好坏）');
        }
        // 判定：能用同行分位就不用绝对值分数线，金融业跳过杠杆类
        for (const v of iv.verdicts ?? []) {
          L.push(`  ${pad14(`FIN.${v.key}`)}${v.text}`);
        }
        L.push('');
      }

      // ---- 公司自己的说法（机构调研问答原文）
      if (iv.inst) {
        const x = iv.inst;
        L.push(`【公司怎么说】机构调研记录 ${x.n} 条（库里共 ${x.total} 条）；这是公司自己的说法，不是我们的判断`);
        L.push(`  ${pad14('IR.date')}最近一次 ${x.date ?? '—'}`
          + `${x.start && x.end && x.start !== x.end ? `（调研区间 ${x.start} ~ ${x.end}）` : ''}`
          + `${Number.isFinite(x.instCount) ? `   ${x.instCount} 家机构到场` : ''}`);
        if (x.instNames?.length) L.push(`  ${pad14('IR.inst')}${x.instNames.join('、')}${x.instCount > x.instNames.length ? ' 等' : ''}`);
        if (x.content) {
          L.push(`  ${pad14('IR.content')}原文摘录（全文 ${x.contentLen} 字）：`);
          L.push(`    ${x.content}`);
        }
        // 实测提醒：最新一条不一定回答了最要紧的问题（601127 的「为什么转亏」在更早一条里），
        // 所以日期必须一起给，不能让读者把它当成对当下的完整解释。
        L.push(`  ${pad('', 10)}注意：调研记录按日期倒序，最新一条未必回答了最要紧的问题；引它时要把日期一起说出来`);
        L.push('');
      }

      // ---- 能不能买：财务层。放在【能不能加仓】前面，先给「该不该动手」，再给「加多少」
      const gate = iv.buyGate;
      if (gate) {
        L.push(`【能不能买·财务层】结论「${gate.verdict}」—— 只看报表，技术面与位置另说；这不是价格预测`);
        L.push(`  ${pad14('BUY.verdict')}财务层的结论是「${gate.verdict}」—— ${gate.note}`);
        for (const h of gate.hits) L.push(`  ${pad14(h.id)}${h.text}`);
        if (gate.hard >= 2) {
          L.push(`  ${pad14('BUY.count')}命中 ${gate.hard} 条报表硬伤；两条以上判「不行」，只有一条判「等一下」`);
        }
        L.push(`  ${pad('', 14)}buy 那一问的结论不许比它更乐观；它只回答「按这些报表数字该不该买」，`
          + '不回答「会不会涨」');
        L.push('');
      }

      if (iv.quota) L.push(`  （本节消耗今日投资 ${iv.quota} 次额度${A.ivMeta?.cached ? '，命中当日缓存，实际 0 次' : ''}）`, '');
    }
  }

  // ---- 该不该卖：财务层
  // 单独一节的理由：「公司是否在变坏」与「价格是否破位」是两件事，混在一句话里
  // 会让用户以为「财报差 = 明天跌」。这里只答公司，价格归下面的止损与止盈。
  const sg = A.sellGate;
  if (sg?.applicable) {
    L.push(`【该不该卖·财务层】结论「${sg.verdict}」—— 只看公司有没有实质变坏，不看价格；不是卖出时点`);
    L.push(`  ${pad14('SELL.verdict')}财务层的结论是「${sg.verdict}」—— ${sg.note}`);
    for (const h of sg.hits) L.push(`  ${pad14(h.id)}${h.text}`);
    if (sg.hard >= 2) {
      L.push(`  ${pad14('SELL.count')}命中 ${sg.hard} 条基本面恶化；两条以上判「分批减」，只有一条判「继续拿」并盯着它`);
    }
    L.push(`  ${pad('', 14)}sell 那一问的结论不许比它更乐观；要不要一次清掉，看技术层的止损位与你的成本`);
    L.push('');
  }

  // ---- 四条判定
  L.push('【能不能加仓】四条同时成立才给加仓位，否则不给');
  const fourLines = [
    ['形态边缘', plan.four.edge, plan.detail.edge.note],
    ['位置', plan.four.pos, plan.detail.pos.note],
    ['触发', plan.four.trigger, plan.detail.trigger.note],
    ['盈亏比', plan.four.ratio, plan.detail.ratio.note],
  ];
  fourLines.forEach(([name, ok, note], i) => {
    L.push(`  ${i + 1}) ${pad(name, 10)}${ok ? '成立' : '不成立'}  ${note}`);
  });
  /**
   * 「等信号」必须说清是哪个数。
   *
   * 用户原话：「并没有真的出现买入信号…这信号是什么？能不能明示？」
   * 触发条件本来就是 triggerToday 里的两条：收盘站回日线 MA20、量比过 1.5。
   * 这里把同两个数直接写进事实表，模型没有空间再写一句「等信号」。
   */
  if (!plan.four.trigger && A.entry && Number.isFinite(A.entry.ma20)) {
    const e = A.entry;
    const cond = A.primary === 'C2'
      ? '收盘不跌破前一交易日收盘价，且当日成交量 ≤ 前 5 日均量 ×0.8'
      : `${A.primary === 'C3' || A.primary === 'C4' ? '这类下跌形态本身没有入场条件；要等日线出现「放量站上 MA20」：' : ''}`
        + `收盘价 > 日线 MA20（${f2(e.ma20)}），且当日成交量 ≥ 前 5 日均量 ×${e.volRatio}`;
    L.push(`  → 触发条件（两个数同时成立才算）：${cond}；`
      + `现价 ${f2(e.close)} 在日线 MA20 ${e.distPct >= 0 ? '上方' : '下方'} ${Math.abs(e.distPct).toFixed(2)}%`);
  }
  L.push(plan.ok
    ? `  → 加仓位 ${f2(plan.addZone)}（${plan.addZoneId}）  止损 ${f2(plan.stop)}  止盈 ${f2(plan.target)}  盈亏比 ${plan.ratio}:1`
    : `  → 当前没有符合条件的加仓位（卡在：${plan.addWhy.map(whyLabel).join('、')}）`);
  L.push('');

  // ---- 止损与止盈
  L.push('【止损与止盈】');
  if (exit.stop !== null) L.push(`  止损 ${f2(exit.stop)}（依据 ${exit.stopId ?? 'ATR 缓冲'}，${exit.stopNote}）`);
  if (exit.breached) {
    L.push('  ⚠ 收盘价已经跌破这条止损：按纪律该减仓或离场，不是「等它回来」。这不是预测，是既定规则');
  }
  if (A.limit?.closedAtDown) {
    L.push('  今天跌停收盘：想卖也卖不出去，执行只能放到下一个交易日开盘；不要在跌停板上挂单赌成交');
  }
  if (Number.isFinite(exit.stop) && Number.isFinite(A.limit?.down) && exit.stop < A.limit.down) {
    L.push(`  注意：止损 ${f2(exit.stop)} 低于今天跌停价 ${f2(A.limit.down)}，今天根本不可能成交到这条线，`
      + '按它说「跌破就走」等于给了一条空规则');
  }
  if (exit.target1 !== null) L.push(`  止盈一 ${f2(exit.target1)}（${exit.target1Id}）  止盈二 ${f2(exit.target2)}（${exit.target2Id}）`);
  if (exit.trail) L.push(`  移动止盈：收盘跌破 MA10 ${f2(exit.trail.ma10)} 减半，跌破 MA20 ${f2(exit.trail.ma20)} 清仓`);
  L.push('');
  L.push('【读法】历史频率不等于未来概率；区间跨过基准的格子等于没有信号。'
    + (A.iv ? '未覆盖：龙虎榜明细、公告全文、新闻（研报只给了预测与评级，没给推理过程）。' : '未覆盖：财报、资金流、龙虎榜、公告。'));

  return L;
}
