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
import { MIN_N as CONSENSUS_MIN_N, MAX_AGE_DAYS as CONSENSUS_MAX_AGE } from './consensus.js';
import { ledgerLine } from './paidledger.js';
import { paidValueLine, STATUS_LABEL } from './paidvalue.js';
import { invalidationLine, actionWord } from './invalidate.js';
import { outcomeLine } from './outcome.js';
import { STATE_WORD } from './marketstate.js';
import { optionLine } from './options.js';
import { balanceLine } from './balance.js';
import { SUPPLY_DAYS, BEAR_RATING_DAYS } from './supply.js';

/** 四条件的英文键 -> 人话。给用户看的东西不写 edge / ratio 这种键名 */
/** 持有期表里的短标签：表格按字符数对齐，长标签会把后面几列顶歪 */
const HZ_SIDE_SHORT = { build: "建仓", "build-trial": "试仓", add: "加仓", hold: "持有", trim: "减仓", exit: "离场", wait: "等" };

const WHY_LABEL = { edge: '形态边缘', pos: '位置', trigger: '触发', ratio: '盈亏比' };

/** @param {string} k @returns {string} 条件键的人话说法 */
export function whyLabel(k) { return WHY_LABEL[k] ?? k; }

/**
 * 结论动作的人话。
 *
 * 六个动作与 decision.js 的 side 一一对应。为什么用中文而不是把 side 直接写进正文：
 * 「build-trial」在提示词里会变成一句英文，模型很可能把它翻译成「建立试验」这种怪话；
 * 给一个它一定会照抄的中文词，比事后检查它翻得对不对更省事。
 */
export const ACTION_LABEL = {
  build: '建仓（分批买）',
  'build-trial': '只用小仓位试（不能上标准仓）',
  add: '加仓（补一档）',
  hold: '持有不动',
  trim: '减半',
  exit: '清仓（先离场）',
  wait: '暂时不动手',
};

/**
 * 每一条结论规则的人话，供界面与事实表共用。
 *
 * 为什么要一份集中的词表：同一个规则名会出现在三个地方（界面标题、事实表、模型正文），
 * 三处各写一句就会互相矛盾，而用户分不清该信哪句。这里只给「规则说了什么」，
 * 数字由调用方另外拼 —— 词表里出现数字，就没法跟着数据变了。
 */
export const STANCE_LABEL = {
  'exit-stop': '收盘跌破止损位',
  'trim-trail': '浮盈但跌破十天平均成本',
  'trim-ev': '上方空间不够补下方风险',
  'add-ok': '四门成立且优势区间下沿为正',
  'hold-add-thin': '四门成立但区间下沿仍为负',
  'hold-regime': '当前大盘档位下赔率转负',
  'hold-finance': '财务层判了不行（报表两处以上硬伤）',
  'hold-risk-event': '公告里有硬风险，这种时候不加仓',
  hold: '两边都不占优',
  'wait-limit': '跌停封死',
  'wait-risk': '止损离现价太近',
  'wait-ev': '按当前赔率算不过账',
  'wait-regime': '当前大盘档位下赔率转负',
  'wait-risk-event': '公告里有硬风险，赔率再好也先不动',
  'wait-finance': '财务层判了不行（报表两处以上硬伤）',
  'wait-sample': '历史样本不足',
  'wait-barrier': '算不出上下两条边界',
  'build-thin': '优势方向为正但区间下沿未过平衡',
  build: '赔率与频率合起来为正',
  'build-consensus': '赔率够了但共识目标价还在现价下面',
  'build-consensus-cut': '赔率够了但最近一份研报大幅下调目标价',
};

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

/** 每样本 R：带正负号两位小数，算不出来就一个破折号 —— 不留空也让读者分不清「0」与「没有」 */
const fmtR = (v) => (Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(2)}` : '—');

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
 * 【今日结论】与【三种走法与概率】两节。
 *
 * 为什么单独一个函数：这两节是这一版分析的核心，行数不少（二十行上下），
 * 塞进 renderFacts 会让那一支函数更难维护；而且 agent 工具与解读接口都要用同一段文本，
 * 单独导出才能保证两边逐字一致。
 *
 * 写法上有一条硬规矩：**每个数字前面都有编号**（DEC.xxx / SC.xxx / REG.xxx），
 * 因为提示词不许模型在正文里写阿拉伯数字，它只能写编号、由程序填值。
 * 没有编号的数字等于模型看不见的数字。
 *
 * @param {object} A collectAnalysis 的 data
 * @returns {string[]} 逐行文本（含末尾空行）
 */
export function decisionLines(A) {
  // 指数没有买卖动作：写一句明确的「不适用」，而不是让它落进下面那句
  // 「K 线不够、边界取不到」—— 那句话会让模型以为数据缺了，去别处找补一个结论
  if (A.isIndex) {
    return [
      '【今日结论】指数不做买卖动作：没有仓位可加，也没有止损位，所以这一份不给动作。'
      + '它只用来看大盘处在什么位置、形态有没有边缘；五问里的买 / 加 / 卖三问一律答「数据不够」并说明「指数不能交易」。',
      '',
    ];
  }
  const d = A.decision;
  if (!d) {
    return ['【今日结论】这一屏没有算出结论（K 线不够，或者上下两条边界取不到），所以下面只有事实，没有建议。', ''];
  }
  const f2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : '—');
  const pct1 = (v) => (Number.isFinite(v) ? `${Math.abs(v).toFixed(2)}%` : '—');
  const ci = (c) => (Array.isArray(c) ? `${Math.round(c[0])}~${Math.round(c[1])}%` : '—');
  const rr = (v) => (Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(2)}` : '—');
  const held = Boolean(A.position?.held);
  const tree = d.trees.find((t) => t.horizon === d.primaryHorizon) ?? d.trees[0] ?? null;
  const rule = STANCE_LABEL[d.stance?.key] ?? d.stance?.key ?? '—';
  const L = [];

  /**
   * 一句话总起：最先印，因为大部分人只读这一段。
   *
   * 它复述的是下面四块已经算好的东西，一个字都不新算 —— 摘要与细节出现两个不同的数，
   * 是这类结构最典型的错法。所以四句都直接引用各自那一块的函数输出。
   */
  if (A.brief?.lines?.length) {
    L.push('【一句话】先说今天做什么、什么价位改口、照做十次什么样；下面才是凭什么');
    for (const it of A.brief.lines) L.push(`  ${pad(it.id, 10)}${it.text}`);
    L.push('');
  }

  /**
   * 支持与反对：七条判据并排，成不成立的都印。
   *
   * 为什么不只印成立的那一边：只印一边就是做印象管理 —— 支持多时像推销、反对多时像劝退。
   * 用户要的是账本：他得看见「哪些条件没成」，才能相信结论不是随口给的。
   */
  if (A.balance?.items?.length) {
    L.push(`【支持与反对】七条判据并排，${balanceLine(A.balance)}`);
    for (const it of A.balance.items) {
      // 标记写「支持 / 反对 / 中性 / 判不了」，不写两个一样的「成立」：那样读者得回头猜这一条站哪边
      const mark = it.state === 'ok' ? (it.side === 'bull' ? '支持' : it.side === 'flat' ? '中性' : '反对') : '判不了';
      L.push(`  ${pad(it.key, 10)}${pad(mark, 6)}${it.text}`);
    }
    L.push('');
  }

  L.push(`【今日结论】先给结论，再给凭什么。这条结论由程序按固定规则算出，不是模型的判断，正文不许改它的方向`);
  L.push(`  ${pad('DEC.action', 12)}${ACTION_LABEL[d.stance?.side] ?? d.stance?.side ?? '—'}（规则 ${rule}）—— ${d.stance?.note ?? ''}`);
  /**
   * T+1：今天买的今天卖不了。
   *
   * 这是 A 股最硬的一条规则，原来整份结论里只字未提 —— 于是「今天买、今天该减半」
   * 会被写成一条执行不了的指令。这里单列一行，模型不许漏、也不许把它说成「所以不用减」：
   * 该减还是减，只是今天动不了，明天开盘按同样条件处理。
   */
  if (d.t1?.blocked) {
    L.push(`  ${pad('DEC.t1', 12)}这笔是今天买的（${d.t1.boughtAt ?? '今天'}）。A 股 T+1：今天买进的最早明天才能卖，`
      + '所以上面那条「减／走」今天执行不了。处理方式只有一个：明天开盘仍按同样的条件做，不是取消它。'
      + '正文提到这个动作时必须说清「今天动不了、明天做」，不许只写「今天减半」');
  }
  L.push(`  ${pad('DEC.meaning', 12)}它回答的是「按纪律该怎么做」，不是「之后会涨」。复盘里结论与后续涨跌的关系还没有被证明显著（四种口径下差都不到 1 个标准误），所以拿它当风险控制与纪律用，别当预测`);

  // 动手类结论旁边必须有一行复盘的实测偏差：
  // 「建仓」25 次实际 +0.02R（当时说 +0.24）、「试仓」104 次实际 −0.01R（当时说 +0.09），
  // 而且浮亏中位更深（−5.32% 对等待的 −2.97%）。这是 docs §122 的数，不是我临时算的。
  if (['build', 'build-trial', 'add'].includes(d.stance?.side)) {
    L.push(`  ${pad('DEC.audit', 12)}复盘（41 只票、2741 个采样日）：这类结论的实际平均 +0.038R，当时说 +0.080R；`
      + '「建仓」那一档差得更多（实际 +0.125R，当时说 +0.232R）。而「动手」与「等待」哪一类之后更好，'
      + '在 41 只票上看不出稳定优势（先碰上沿反而低 6.2 个百分点，按票合并 t ≈ −1.5）。所以按「试」执行，不当「确认」');
  }

  // 结论是不是站在边缘：边缘时这句话比结论本身更需要被读到 ——
  // 60 个交易日的回放里，改口都发生在期望值贴着 0 打转的那几天（见 docs §105）
  if (d.edge?.edge) {
    L.push(`  ${pad('DEC.edge', 12)}这个结论站在边缘：${d.edge.why}。明天数据一变就可能改口，别把它当成「已经决定」`);
  }

  // 止损已经被跌破时（这时它在现价上方），决策层会改用 ATR 兜一个「往下还有多远」的尺度。
  // 早先这一行的文案统一写「按纪律止损」，于是同一屏上出现两个「止损」：上面【我的持仓】说
  // 已跌破 8.46，这里说按纪律止损 7.65 —— 读者只能猜哪个算数。所以临时尺度必须自报家门。
  // 每股风险 = 现价 − 风险单位下沿。有份额时顺带折成钱：
  // 「一个风险单位」写成两个价加一个箭头，用户看不出它是每股亏多少钱（§175 的登记）
  const perShareR = Number.isFinite(d.close) && Number.isFinite(d.down?.price) && d.close > d.down.price
    ? (d.close - d.down.price).toFixed(2) : '—';
  const rMoney = Number.isFinite(A.position?.shares) && A.position.shares > 0 && perShareR !== '—'
    ? Math.round(Number(perShareR) * A.position.shares) : null;
  /**
   * 「一个风险单位」折成钱：有份额给总额，没份额只说每股。
   *
   * 不给默认的 100 股 —— 编一个股数，后面所有金额都是错的，而且看不出错。
   */
  const rMoneyText = rMoney === null ? "每股亏这么多" : `按 ${A.position.shares} 股约 ${rMoney} 元`;
  const realStop = A.exit?.stop;
  if (d.down.synthetic) {
    L.push(`  ${pad('DEC.r', 12)}一个风险单位 R = 现价 ${f2(d.close)} − 止损 ${f2(d.down.price)} = ${perShareR} 元/股（${rMoneyText}），即 ${pct1(d.down.pct)}；`
      + '这个数是临时尺度（见下一条），不是你的止损位。下面所有「赚多少、亏多少」都以 R 计，这样两个不同价位的票才能比');
    L.push(`  ${pad('DEC.down', 12)}${f2(d.down.price)} 元（${d.down.id}，临时尺度：按现价下方 1.5 倍 ATR 兜的一个风险单位`
      + `${Number.isFinite(realStop) ? ` —— 你原本的止损 ${f2(realStop)}（${A.exit?.stopId ?? '—'}）已经跌破，且它在现价上方，没法再当「往下还有多远」的尺子` : ''}）`
      + `，比现价低 ${pct1(d.down.pct)}`);
  } else {
    L.push(`  ${pad('DEC.r', 12)}一个风险单位 R = 现价 ${f2(d.close)} − 止损 ${f2(d.down.price)} = ${perShareR} 元/股（${rMoneyText}），即 ${pct1(d.down.pct)}；`
      + '下面所有「赚多少、亏多少」都以 R 计，这样两个不同价位的票才能比');
    L.push(`  ${pad('DEC.down', 12)}${f2(d.down.price)} 元（${d.down.id}，`
      + `${d.down.capped ? '按两个半 ATR 封顶，原本的止损更远'
        : `按纪律止损${d.down.basis ? `，由 ${d.down.basis} 再减一个 ATR 缓冲算出` : ''}`}）`
      + `，比现价低 ${pct1(d.down.pct)}`);
  }
  L.push(`  ${pad('DEC.up', 12)}${f2(d.up.price)} 元（${d.up.id}，${d.up.synthetic ? '按三个 ATR 估，不是历史压力位' : '最近的压力位'}）`
    + `，比现价高 ${pct1(d.up.pct)}，约 ${f2(d.up.atrMult)} 个 ATR`);
  L.push(`  ${pad('DEC.ratio', 12)}${d.ratio} : 1（上方空间 ÷ 下方空间）`
    + `   盈亏平衡 ${pad('DEC.beWin', 10)} ${d.ev.beWin}%（这个赔率下胜率要过这条线才不亏；`
    + '已经扣掉「两边都没碰」那一档 —— 它不是零，到期末是赚是亏都算在它自己头上）');
  L.push(`  ${pad('DEC.ev', 12)}每做一次这样的操作，历史上平均 ${rr(d.ev.point)} R，区间 ${rr(d.ev.low)} ~ ${rr(d.ev.high)} R；`
    + `正收益的样本占 ${pad('DEC.win', 8)} ${Number.isFinite(tree?.winShare) ? `${Math.round(tree.winShare)}%` : '—'}`);
  // 三档持有期各算一遍结论：同一组价位，含金量在 5/10/20 日上常常不同（实测 8 只票里 6 只不一致）。
  // 只报默认那一档，做短线的人看到的就是一个不对他说话的结论。
  {
    const hzRows = Array.isArray(d.byHorizon) ? d.byHorizon.filter((x) => x?.ok) : [];
    if (hzRows.length >= 2) {
      const short = { wait: '等', 'build-trial': '小仓试', build: '可以建仓', add: '可以加', hold: '拿着', trim: '减半', exit: '清仓' };
      const same = hzRows.every((x) => x.stance?.side === hzRows[0].stance?.side);
      // 「采用」与「默认」要说清是哪一种：用户点了切换之后，还写「默认按这一档说」就是错的
      const mark = d.horizonPicked ? '本次采用这一档' : '默认按这一档说';
      // 默认那一档被大盘否决时不再复读：紧跟其后的 DEC.veto 已经把这件事说全了
      // （同一屏同一个原因写两遍，读者会以为是两件事）
      const parts = hzRows.map((x) => `${x.horizon} 日档「${short[x.stance?.side] ?? x.stance?.side}」`
        + `（期望 ${rr(x.ev?.point)} R，样本 ${x.n} 次${x.isPrimary ? `，${mark}` : ''}`
        + `${x.regimeVeto && !x.isPrimary ? '，大盘弱档下被否决' : ''}）`);
      L.push(`  ${pad('DEC.byHz', 12)}${same ? '三档持有期结论一致' : '三档持有期结论不一致'}：${parts.join('；')}`
        + (same ? '' : '。价位是同一组，差别只来自频率：换档不是价位变了，而是这套价位在不同持有期上的含金量不同'));
    }
  }
  L.push(`  ${pad('DEC.size', 12)}单笔只肯亏总资金的 ${d.sizing.riskBudgetPct}% 时，这个止损距离对应最多 ${d.sizing.maxPositionPct}% 的仓位；`
    + '超过这个比例，亏起来就不再是「一笔小错」了');
  // 折扣必须有一行解释：不解释的话，用户要么以为算错了，要么以为「大盘不好所以不能买」——
  // 这里是「可以买，但仓要小」，两件事完全不同
  if (Number.isFinite(d.sizing?.regimeScale) && d.sizing.regimeScale < 1) {
    const s = d.sizing;
    const why = s.regimeCapped
      // 撞下限时说清「比例是 0.31，但缩仓最多缩一半」：把 0.5 当成实测比例是假话
      ? `${s.regimeLabel ?? '当前大盘档'}下这一档的期望只有全样本的 ${s.regimeRatio} 倍（${s.regimeN} 次样本），`
        + `缩仓最多缩一半，所以按 ${s.regimeScale} 倍缩到 ${s.maxPositionPct}%（不缩是 ${s.basePositionPct}%）；`
        + '再低也不会给出更小的仓：到这个数就是「最小可执行」，不是「便宜了一半」'
      : `${s.regimeLabel ?? '当前大盘档'}下同一套赔率的期望是全样本的 ${s.regimeRatio} 倍（${s.regimeN} 次样本），`
        + `所以按 ${s.maxPositionPct}% 给，不按 ${s.basePositionPct}% 给；只缩不放，大盘好一点也不加码`;
    L.push(`  ${pad('DEC.sizeWhy', 12)}${why}`);
  }
  if (d.regime?.veto) {
    L.push(`  ${pad('DEC.veto', 12)}注意：全样本算出来是正的，但当前大盘档位（${d.regime.label}）下是负的，所以结论降了一档 —— 见【大盘环境】的分档`);
  }
  // 事件否决：这一条不走价格，走的是公告。不写清是哪一条、几天前，
  // 用户会以为结论是被行情算错的 —— 而它其实是被一件具体的事挡住的
  if (d.risk?.veto) {
    const it = d.risk.items?.[0] ?? null;
    L.push(`  ${pad('DEC.riskVeto', 12)}这条结论被公告挡了一道：${it
      ? `${it.date} 的【${it.risk}】（${it.ageDays} 天前）`
      : `${d.risk.days} 天内的一条硬风险`}。`
      + `规则是「最近 ${d.risk.days} 天内有立案调查／平仓风险／退市风险，就不建仓、不加仓」——`
      + '它说的是「事情」，不是「价格」：价格再好也不该在这种时候往上加；要不要减，仍由上面的止损与赔率决定');
    // 有多条时把其余几条也列出来：只报第一条，用户会以为只有一件
    for (const r of (d.risk.items ?? []).slice(1, 3)) {
      L.push(`  ${pad('', 12)}  还有 ${r.date}【${r.risk}】（${r.ageDays} 天前）：${r.title}`);
    }
  }
  /**
   * 财务否决：报表里两处以上硬伤（破产风险分数、留存收益、现金流、杠杆）。
   *
   * 不写这一行的后果很具体：程序说「等」或「别加」，财务那一栏说「不行」，
   * 两个结论都在屏幕上，用户不知道该信哪个。这一行把它们接上：
   * 是财务这条把动作压住了，而它只压「买」与「加」，不压「卖」。
   */
  if (d.finance) {
    const f1 = (d.finance.hits ?? [])[0] ?? null;
    L.push(`  ${pad('DEC.financeBlock', 12)}这条结论被财务层挡住：判「不行」（${d.finance.hard} 条报表硬伤`
      + `${f1 ? `，例如「${f1.text}」` : ''}）。`
      + '规则是「两条以上报表硬伤就不买、不加仓」——它是关于这门生意的判断，不是价格预测：'
      + '技术上完全可能有反弹，但按这些数字不该用「买」这个动作；已经持有的要不要减，仍看止损与赔率');
  }
  /**
   * 一致预期：卖方目标价与现价的差距。
   *
   * 这一行只在付费档才有（免费档拿不到研报）。写它的时候要把「基准是哪一个」说清：
   * 中位数有两种算法（全部历史 / 最近一次更新），差得很远，只写一个数会被当成另一种。
   */
  if (d.consensus) {
    const c = d.consensus;
    // 只有修订方向、没有目标价中位数时（研报段给了 latest 却没给中位数），也要如实写出来
    if (Number.isFinite(c.gapPct)) {
      const basis = c.basis === 'recent' ? '最近一次预期' : '全部历史目标价的中位数';
      const dir = c.gapPct > 0 ? '高' : '低';
      const tail = c.usable
        ? (c.gapPct <= 0
          ? '。规则：共识看不到上行空间时，标准仓降成试仓 —— 只降这一档，不否决买入'
          : '。这一条不改结论：机构看到空间不构成加仓理由，那属于把软证据当硬证据')
        : (c.stale
          ? `。最近一份报告是 ${c.ageDays ?? '?'} 天前，超过 ${CONSENSUS_MAX_AGE} 天按过期处理，不参与结论`
          : `。只有 ${c.n} 家机构给过目标价，少于 ${CONSENSUS_MIN_N} 家按噪声处理，不参与结论`);
      L.push(`  ${pad('DEC.consensus', 12)}机构一致目标价 ${f2(c.target)} 元（${basis}，${c.n} 家，最新 ${c.latestDate ?? '日期不详'}）`
        + `，比现价${dir} ${Math.abs(c.gapPct)}%${tail}`);
    }
    /**
     * 修订方向：同一家机构在这份报告里把目标价从 X 改成了 Y。
     *
     * 为什么要单独一行：A 股卖方目标价几乎永远高于现价（实测 5 只票全部高出 22%~57%），
     * 所以「目标价低于现价」这条几乎不触发，它只能当护栏。真正会动的是修订方向 ——
     * 那是它自己的判断变差了，而不是「股价跌了所以旧目标价显得乐观」这种算术假象。
     */
    const rv = c.revision;
    if (rv && Number.isFinite(rv.pct)) {
      const who = rv.institution ? `${rv.institution} ` : '';
      L.push(`  ${pad('DEC.revision', 12)}最新一份研报（${who}${rv.date ?? '日期不详'}）把目标价从 ${f2(rv.from)} 改成 ${f2(rv.to)} 元`
        + `，${rv.pct > 0 ? '上调' : '下调'} ${Math.abs(rv.pct)}%`
        + (rv.cut
          ? `。规则：最近一份研报下调一成以上，标准仓降成试仓 —— 与「共识低于现价」同一档位，都是「赔率够了但情报不支持标准仓」`
          : '。幅度不到一成，不改结论（单份报告不足以推翻赔率）'));
    }
  }
  L.push(held ? '  你有这只票，上面的动作是「对已有仓位」说的；空仓的人该不该买，看同一套数字但把动作换成建仓。'
    : '  你没有这只票（配置里没有成本与份额），上面的动作是「要不要建仓」说的。');
  L.push('');

  /**
   * 改口条件：一屏只给一条。
   *
   * 为什么单独一节而不是塞进【观察什么】：那一段是「留意这些」，这一条是「出现就改动作」，
   * 两件事混在一起时，用户会把它当成又一条观察项而错过。它也是唯一需要用户真正盯着的数。
   */
  if (A.invalidation) {
    const inv = A.invalidation;
    const line = invalidationLine(inv, actionWord(d.stance?.side, d.stance?.key));
    L.push('【改口条件】只有一条：出现它就改动作，没出现就别动');
    L.push(`  ${pad('INV.line', 12)}${line}`);
    if (inv.why) L.push(`  ${pad('', 12)}  ${inv.why}`);
    L.push('');
  }

  /**
   * 等的代价：把「等」也算成一种要付成本的选择。
   *
   * 为什么放在改口条件之后：前一段说「什么价位改口」，这一段说「等到那个价位要付什么」。
   * 两段连起来才是完整的「等」——只看前一段，等看起来是免费的。
   */
  if (A.waiting?.items?.length) {
    L.push('【等的代价】等不是免费的：买贵多少、等不到的概率、白等的那一档');
    for (const it of A.waiting.items) L.push(`  ${pad(it.key, 10)}${it.text}`);
    L.push('');
  }

  /**
   * 照着做十次会怎样：把概率换成次数。
   *
   * 为什么再写一遍「概率」这件事：【三种走法】给的是「先碰到上方 50%、下方 34%、都没碰 16%」，
   * 期望值给的是「+0.03 R」。这两个数对没做过几百笔的人没有体感。用户问的是
   * 「每种情况的概率是多少」，次数才是他心里的那个单位。
   *
   * 三句假设必须写在数旁边：碰到边界就走、都没碰按到期平仓、十次是同一套条件的重复抽样
   * 而不是十只票（同一只票的连续交易高度相关，真实连亏会更集中）。
   */
  if (A.outcome) {
    L.push('【照着做十次会怎样】这是把概率换成次数，不是新的预测');
    L.push(`  ${pad('OC.ten', 12)}${outcomeLine(A.outcome)}`);
    L.push(`  ${pad('', 12)}  假设：先碰到边界就按计划处理（上方走、下方认错），都没碰按到期平仓算不赚不亏；`
      + '十次是同一套条件的重复抽样，不是十只不同的票 —— 同一只票的连续交易高度相关，真实的连亏会比这个更集中。'
      + `如果每次都能干净地在边界上成交，这套计划会算成 ${A.outcome.planTotalR > 0 ? '+' : ''}${A.outcome.planTotalR} R；`
      + '合计用的是上面按真实路径统计的那个期望值，差额就是「没碰边界、到期平仓」与「破位时亏过 1 R」的那部分。');
    L.push('');
  }

  /**
   * 四种做法的对比：不动 / 加一半 / 减一半 / 清仓。
   *
   * 为什么要有「不动」这一行：只列加、减、清三种时，用户会以为「不动」是没有代价的默认选项。
   * 摆进来才能看出「不动」也是在下注 —— 它的期望与风险都在表里。
   */
  if (A.options) {
    const t = A.options;
    // 标题里不许再写「同一组概率」：四种做法问的不是同一个问题，每行有自己的口径
    L.push('【四种做法的对比】差额都相对今天的账户；每行的概率口径不同，跟着数字一起看');
    // 先说「选中的是哪个、凭什么」：四行数字摆在那里，读者自己比不出来 ——
    // 期望与股数成正比，比期望等于比谁下注多；真正判的是每股期望 ÷ 每股风险
    if (t.best) {
      const bRow = t.rows.find((r) => r.key === t.best);
      // 绝对值小于半分位的按 0 印：`-0.001.toFixed(2)` 是 `-0.00`，会被读成「赔率是负的」
      const ratio = Number.isFinite(t.oddsRatio)
        ? (Math.abs(t.oddsRatio) < 0.005 ? 0 : t.oddsRatio).toFixed(2)
        : '—';
      const ev = Number.isFinite(t.perShareEv) ? (Math.abs(t.perShareEv) < 0.005 ? 0 : t.perShareEv).toFixed(2) : '—';
      const risk = Number.isFinite(t.perShareRisk) ? (Math.abs(t.perShareRisk) < 0.005 ? 0 : t.perShareRisk).toFixed(2) : '—';
      L.push(`  ${pad('OP.pick', 10)}按赔率选的是「${bRow?.label ?? t.best}」：赔率 ${ratio}（每股期望 ${ev} 元 ÷ 每股风险 ${risk} 元）。`
        + '判的是这一笔下注值不值，不是哪一行金额最大 —— 金额大的那行只是因为股数多');
    }
    for (const r of t.rows) {
      const id = `OP.${r.key}`;
      L.push(`  ${pad(id, 10)}${optionLine(t, r.key)}`);
    }
    // 历史对照：分档方向对不对、差多少。用 41 只票 2537 个采样日复盘（docs 一百三十一节）
    L.push(`  ${pad('OP.audit', 12)}历史对照（41 只票、2537 个采样日，看之后 ${'10'} 天）：`
      + '赔率 0~1 那档实际 +0.093R、−0.2~0 那档 +0.023R、低于 −0.2 那档 −0.010R —— '
      + '顺序是对的（2/2 档单调），但差得不多（t 都小于 1.2），所以这只是「方向像」，不是「能预测」。'
      + '另外「加仓」要求赔率 ≥ 1，这 2537 个采样日里一次都没到过：这条线很严，近似等于「默认不加」。');
    if (A.distText) L.push(`  ${pad('DIST.line', 10)}${A.distText}`);
    L.push(`  ${pad('', 10)}  ${t.note}`);
    L.push('');
  }

  /**
   * 可执行性：这笔钱进得去、出得来吗。
   *
   * 为什么要有这一节：前面全是概率、赔率、止损位，却没有一处回答「我这个股数，
   * 市场吃不吃得下」。这不是预测，是拿最近 20 个交易日的成交量做除法 ——
   * 但它能把一套「看起来能执行」的结论变成废纸，所以必须写出来。
   */
  if (A.liq) {
    L.push('【能不能买得进卖得出】按最近 20 个交易日的成交量算，不是猜盘口');
    L.push(`  ${pad('LIQ.line', 10)}${A.liqText}`);
    L.push(`  ${pad('LIQ.band', 10)}分档：占日均成交 1% 以内直接挂单；1%~10% 分两批；`
      + '超过 10% 必须限价分批 —— 这三档是交易常识（占比越小冲击越小），不是回测拟合出来的阈值');
    L.push('');
  }

  /**
   * 付费数据台账：这一天每条付费数据做了什么。
   *
   * 为什么单独一节而不是散在各段里：用户的原话是「付费和免费差不多」。
   * 散着写他只会看到一堆数据，看不到「哪一条真的改变了动作」——
   * 而这件事恰恰是「值不值」的唯一判据。
   */
  const led = A.ledger;
  if (led) {
    L.push(`【付费数据今天做了什么】只回答一件事：哪一条改变了今天的动作`);
    if (led.failed) {
      L.push(`  ${pad('PD.ledger', 12)}这一次付费数据没取到，所以这一屏与免费档相同（不是「付费没用」，是这次没拿到）`);
    } else {
      // 传方向与两道门：付费门开了但动作没变时，这句话要说清「为什么没变」
    L.push(`  ${pad('PD.ledger', 12)}${ledgerLine(led, {
      side: A.decision?.stance?.side,
      gates: { finance: Boolean(A.decision?.finance), risk: Boolean(A.decision?.risk?.veto) },
    })}`);
      for (const c of led.changed) {
        L.push(`  ${pad('', 12)}  ${c.effect === 'veto' ? '否决' : '降档'}：${c.label} —— ${c.text}`);
      }
      // 「门命中了、但结论本来就是等」与「结论是这道门挡下的」是两件事：
      // 前者不是改变动作，后者才是。只印 changed 会把两者混成一句。
      const gateNotes = (led.details ?? []).filter((x) => x.text
        && !led.changed.some((c) => c.key === x.key)
        && ['announcements', 'finance', 'reports', 'supply', 'rating'].includes(x.key));
      for (const x of gateNotes) {
        L.push(`  ${pad('PD.note', 12)}${x.label}：${x.text}`);
      }
      if (led.observe.length) {
        L.push(`  ${pad('', 12)}  只做参照（页面有、结论不用它）：${led.observe.join('、')}`);
      }
      if (led.absent.length) {
        L.push(`  ${pad('', 12)}  这次没取到：${led.absent.join('、')}`);
      }
    }
    L.push('');
  }

  // ---- 三种走法与概率
  if (!tree) return L;
  L.push(`【三种走法与概率】先碰哪一边，比「到期涨多少」更接近真实处境：止损与止盈都是路径依赖的`);
  L.push(`  持有期 ${pad('DEC.h', 10)}${tree.horizon} 个交易日   `
    + `把「上方 ${pct1(d.up.pct)}、下方 ${pct1(d.down.pct)}」这两个距离套到 ${d.from ?? '最早一根'} 起的每一个收盘价上，非重叠取样 ${tree.n} 次`);
  const side = d.stance?.side ?? '';
  const upAct = held ? '先按止盈处理，减一部分或全部' : '说明上方那道压力被消化了，但这时追进去是另一笔交易，不是现在这笔';
  const downAct = held ? '止损离场，不要再往下挪止损' : '这正好是「等到更低再买」的那种情况，但要看它跌到那里时形态还在不在';
  const flatAct = held ? '拿着不动，等它自己选方向' : '继续等，不要在中间位置猜方向';
  L.push(`  ${pad('SC.up', 9)}先到 ${f2(d.up.price)}（${d.up.id}）  概率`
    + ` ${Number.isFinite(tree.pUp) ? `${tree.pUp.toFixed(1)}%` : '—'}（区间 ${ci(tree.ciUp)}）  `
    + `先到之后：到期末仍高于起点的占 ${pad('SC.upAfter', 10)} ${Number.isFinite(tree.upHoldPct) ? `${Math.round(tree.upHoldPct)}%` : '—'}，`
    + `中位第 ${Number.isFinite(tree.medianUpDays) ? tree.medianUpDays : '—'} 天到、`
    + `四分之三在 ${Number.isFinite(tree.upDaysP75) ? tree.upDaysP75 : '—'} 天内，`
    // 路上最深回撤：只有先到上方的那一路才需要它 —— 冲上去之前先挖多深的坑，
    // 决定了「拿着等」这件事实际要扛什么
    + `路上最深回撤中位 ${fmtPct(tree.maeUpMedian)}（最差一成 ${fmtPct(tree.maeUpWorst)}） → ${upAct}`);
  L.push(`  ${pad('SC.down', 9)}先到 ${f2(d.down.price)}（${d.down.id}）  概率`
    + ` ${Number.isFinite(tree.pDown) ? `${tree.pDown.toFixed(1)}%` : '—'}（区间 ${ci(tree.ciDown)}）  `
    + `先到之后：到期末仍低于起点的占 ${pad('SC.downAfter', 10)} ${Number.isFinite(tree.downHoldPct) ? `${Math.round(tree.downHoldPct)}%` : '—'}，`
    + `中位第 ${Number.isFinite(tree.medianDownDays) ? tree.medianDownDays : '—'} 天到、`
    + `四分之三在 ${Number.isFinite(tree.downDaysP75) ? tree.downDaysP75 : '—'} 天内 → ${downAct}`);
  // 「如果这么操作会有什么情况」：止损这一个动作，最该被看见的是它省下了什么
  if (Number.isFinite(tree.downWorseMedian)) {
    const back = Number.isFinite(tree.downHoldPct) ? Math.round(100 - tree.downHoldPct) : null;
    L.push(`  ${pad14('SC.downWorse')}止损之后到期末，这部分样本的最低收盘价中位还在止损价下方 `
      + `${Math.abs(tree.downWorseMedian).toFixed(1)}%（最差一成还在下方 ${Math.abs(tree.downWorseWorst ?? 0).toFixed(1)}%）`
      + ` —— 这一段是按纪律走掉省下的；另一边，砍掉的那些里有 ${back === null ? '—' : `${back}%`}`
      + ' 到期末又收回了起点之上，那是纪律的成本，不是纪律错了');
  }
  // 这一行是复盘的结论，不是免责声明：实测里「动手类」那些天先碰上沿的比例
  // 明显低于当天说的数（见 docs/研究-结论复盘.md 的首达口径表），
  // 所以这三个数只能当「历史上这种距离被碰到的频率」，当上限读
  L.push(`  ${pad('SC.read', 9)}读法：这三个百分比是历史上「同样距离先被碰到」的频率。`
    + '复盘（41 只票、2741 个采样日）里它与实际相差不大：试仓这类说的 42.7%、实际 40.1%，'
    + '等待这类说的 36.8%、实际 42.2%。所以它可以当参考，但不是这一笔的保证 —— 样本那一列更重要');
  L.push(`  ${pad('SC.flat', 9)}两边都没碰  概率`
    + ` ${Number.isFinite(tree.pFlat) ? `${tree.pFlat.toFixed(1)}%` : '—'}  `
    + `这一档到期末的涨跌中位 ${fmtPct(tree.medianFlatRet)}，`
    + `路上最深回撤中位 ${fmtPct(tree.maeFlatMedian)}（最差一成 ${fmtPct(tree.maeFlatWorst)}） → ${flatAct}`);
  L.push(`  ${pad('SC.both', 9)}同一天两条都碰到的有 ${tree.both} 次（日线看不出日内先后，一律按「先到下方」算，宁可低估胜率）；三种走法加起来正好 100%`);
  /**
   * 没算出来的那几节：说明原因，不静默省略。
   *
   * 「这一节没出现」与「今天没信号」在界面上分不开。缺数据的日子经常有，
   * 而用户看到的是一份看起来完整、其实少了一块的分析 —— 那比明说更糟。
   */
  if (A.missingSections?.length) {
    L.push('【没能算的部分】');
    for (const m of A.missingSections) L.push(`  ${m.id}　${m.why}`);
    L.push('  这几节缺的是数据，不是结论；不要用别的节去替它下判断');
    L.push('');
  }

  /**
   * 拿几天更好：把这个决定交给数据。
   *
   * 只印 1 / 3 / 5 / 10 / 20 五个点：20 行全印出来没人看，而曲线本身有抖动（见 readme 那行）。
   * 期望最高那一档单独标出来 —— 用户真正要选的是档位，不是曲线。
   */
  const hc = A.hcurve;
  if (hc?.rows?.length) {
    const marks = [1, 3, 5, 10, 20].map((h) => hc.rows.find((x) => x.h === h)).filter(Boolean);
    L.push(`【拿几天更好】目标与止损都不动，只拉长观察窗口；期望最高的是第 ${hc.best?.h ?? '—'} 天`);
    for (const r of marks) {
      const mark = hc.best && r.h === hc.best.h ? '　←期望最高' : '';
      const p1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : '—');
      const e2 = (v) => (Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(2)}` : '—');
      L.push(`  ${pad(r.id, 7)}拿 ${String(r.h).padStart(2)} 天　胜率 ${p1(r.pUp)}%　不动的比例 ${p1(r.pFlat)}%　期望 ${e2(r.ev)} R　样本 ${r.n} 个${mark}`);
    }
    if (A.hcurveText) L.push(`  ${pad('HC.line', 7)}${A.hcurveText}`);
    if (A.hcurveCaveat) L.push(`  读法：${A.hcurveCaveat}`);
    L.push('');
  }

  /**
   * 大盘分档：今天大盘处在哪一档，这一档下先到上沿的历史比例是多少。
   *
   * 位置放在三条走法之后：先知道自己的概率，再看「大盘换一档时这个概率怎么变」，
   * 顺序反了会让人以为「大盘强就该买」—— 表里强档的期望也未必为正。
   */
  const ms = A.mstate;
  if (ms?.rows?.length) {
    L.push(`【大盘这样时，这只票怎么样】按上证指数当时在近六十日区间的相对位置分档：≤${30}% 记大盘弱、≥${70}% 记大盘强、中间记中性`);
    for (const r of ms.rows) {
      const mark = r.state === ms.now ? '　←今天在这档' : '';
      const tail = r.ok ? `胜率 ${r.pUp}%　赔率 ${A.decision?.ratio ?? '—'} 倍　期望 ${r.ev > 0 ? '+' : ''}${r.ev} R　样本 ${r.n} 个`
        : `样本只有 ${r.n} 个，不够 ${8} 个，不给概率`;
      L.push(`  ${pad(r.id, 9)}${STATE_WORD[r.state]}${mark}　${tail}`);
    }
    if (A.mstateText) L.push(`  ${pad('MS.line', 9)}${A.mstateText}`);
    // 按分档看「动手」到底怎么样。这一行只在动手类结论上出现，因为弱档那一格正是它的警示：
  // 弱档 33 次平均 −0.186R、浮亏中位 −8.55%，而同一档里「等待」是 +0.043R。
  if (['build', 'build-trial', 'add'].includes(d.stance?.side) && A.mstate?.now) {
    const A_ = { weak: '弱档 156 次 −0.035R（同档等待 +0.018R）',
      mid: '中性档 303 次 +0.163R（同档等待 +0.155R）',
      strong: '强档 390 次 −0.016R（同档等待 −0.152R，动手比等待好一点）' }[A.mstate.now];
    if (A_) {
      L.push(`  ${pad('MS.audit', 11)}按大盘分档看：${A_}`);
      L.push('  · 这几格是 41 只票、2741 个采样日的复盘（docs §126）。三档里都没有「动手明显占优」的一格：'
        + '强档动手比等待好、弱档反过来、中性档几乎打平 —— 所以分档不是「换个档就能做」的开关，只是告诉你现在哪一格更差');
    }
  }

  L.push('  读法：这是「大盘处在不同位置时」的分别统计，不是因果；强档胜率高一点，也不等于强档就该追');
    L.push('');
  }

  /**
   * 止损放多远更划算：同一段历史、同一个目标，只挪下方那道线。
   *
   * 放在三条走法之后：先知道「先碰哪边」的概率，再问「止损挪一挪会怎样」。
   * 顺序反过来，读者会拿四档胜率当「这只票有多大机会涨」，那是另一件事。
   */
  const ss = A.stopSens;
  if (ss?.rows?.length) {
    L.push(`【止损放多远更划算】上方目标不动（${Number(ss.upPct).toFixed(2)}%），只挪下方止损；同一段历史、同一套非重叠取样`);
    for (const r of ss.rows) {
      const mark = ss.best && r.id === ss.best.id ? '　←期望最高' : '';
      L.push(`  ${pad(r.id, 8)}止损 ${r.stop} 元（${r.mult} 倍 ATR，${r.downPct}%）　胜率 ${r.pUp}%　赔率 ${r.ratio} 倍　期望 ${r.ev > 0 ? '+' : ''}${r.ev} R　样本 ${r.n} 次${mark}`);
    }
    if (A.stopSensText) L.push(`  ${pad('SS.line', 8)}${A.stopSensText}`);
    L.push('  读法：挪止损主要在换「胜率」与「赔率」的分配，不是在提高期望；差得很少时，按能睡得着的那一档选');
    L.push('');
  }

  /**
   * 相似的过去：「以前有没有过、那次怎么样」。
   *
   * 放在概率之后：先给分布，再给具体案例。反过来读者会拿三个案例当概率。
   */
  const an = A.analog;
  if (an?.cases?.length) {
    L.push('【类似的过去】按五日涨幅、二十日涨幅、离二十日均线的 ATR 距离、二十日振幅找最像的几天；样本之间至少隔一个持有期');
    for (const c of an.cases) {
      L.push(`  ${pad(c.id, 8)}${c.date}  收 ${c.close} 元（与今天的距离 ${c.gap}）  →  之后 ${an.horizon} 个交易日：`
        + `收 ${c.ret > 0 ? '+' : ''}${c.ret}%、盘中最多 ${c.up > 0 ? '+' : ''}${c.up}%、最深 ${c.down}%`);
    }
    if (A.analogText) L.push(`  ${pad('AN.line', 8)}${A.analogText}`);
    L.push('  这一节是案例，不是概率：样本只有几个，说服力来自具体日期，不来自比例；要谈概率看上面那三条走法');
    L.push('');
  }

  /**
   * 什么情况做什么：三条走法各翻成一句可执行的话。
   *
   * 为什么不和上面那一节合并：上面回答「多大概率」，这里回答「真到了怎么办」。
   * 放在一起会变成一大段，读者会漏掉后者 —— 而后者才是能照着做的那一半。
   */
  const pb = A.playbook;
  if (pb?.rows?.length) {
    L.push('【什么情况做什么】每条都写清：到了哪个价、多大概率、做什么、多少股、之后怎么办（概率是「先碰到哪一边」的比例，与上面三条走法同一套样本）');
    for (const r of pb.rows) {
      const qty = r.shares > 0 ? `　${r.shares} 股` : '';
      const money = r.shares > 0 && Number.isFinite(r.money) ? `、约 ${r.money > 0 ? '+' : ''}${r.money} 元` : '';
      // 概率是本行最重要的一半：没有它，读者会以为三条情况一样可能
      // 概率取一位小数：原始浮点是 40.25974025974026%，印出来像没算完
      const odds = r.odds && Number.isFinite(r.odds.p) ? `　历史上 ${(Math.round(r.odds.p * 10) / 10)}%（${r.odds.n ?? '—'} 次样本）` : '';
      L.push(`  ${pad(r.id, 9)}${r.when} → ${r.act}${qty}${money}${odds}`);
      if (r.then) L.push(`  ${pad('', 9)}  之后：${r.then}`);
    }
    if (A.playbookText) L.push(`  ${pad('PB.line', 9)}${A.playbookText}`);
    L.push('');
  }

  /**
   * 持有体验：概率之外的另一半 —— 中间那一段有多难受。
   *
   * 三种走法回答「结局」，这一段回答「过程」：那 1R 是慢慢磨出来的还是先赚后亏，
   * 不止损会掉到哪，摸到目标会不会又跌回来。数都来自同一档统计，只是换了个说法。
   */
  if (A.pain?.items?.length) {
    L.push('【持有体验】不是概率，是过程：最难受的时候亏多少、要等多久');
    for (const it of A.pain.items) L.push(`  ${pad(it.key, 10)}${it.text}`);
    L.push('');
  }

  const others = d.trees.filter((t) => t.horizon !== tree.horizon);
  if (others.length) {
    const txt = others.map((t) => `${t.horizon} 日 上 ${pad(`SC${t.horizon}.up`, 10)} `
      + `${Number.isFinite(t.pUp) ? `${t.pUp.toFixed(1)}%` : '—'} / 下 ${pad(`SC${t.horizon}.down`, 10)} `
      + `${Number.isFinite(t.pDown) ? `${t.pDown.toFixed(1)}%` : '—'}（样本 ${t.n}）`).join('；');
    L.push(`  换个持有期看：${txt} —— 日子越长，先碰到上方的比例越高，但也要拿更久、路上更颠`);
  }
  /**
   * 弱档里再切一刀：相对大盘强的样本，赔率是不是也变负。
   *
   * 这一条**只观察、不参与动作**，所以文案里必须写明。之所以值得印：结论里「大盘否决」是唯一
   * 会整体否掉一笔交易的门，而它把弱档里跑赢大盘与跑输大盘的个股同样对待 —— 这可能是错的，
   * 也可能不是。先把两组的数摆出来，等样本说话，而不是先改规则。
   */
  {
    const ws = tree.byWeakRs?.strong ?? null;
    const ww = tree.byWeakRs?.weak ?? null;
    if (ws?.ok || ww?.ok) {
      const one = (tag, x, word) => `${pad(tag, 9)}弱档里相对大盘${word}的 ${x.n} 次：先到上方 `
        + `${Number.isFinite(x.pUp) ? `${x.pUp.toFixed(1)}%` : '—'}，每样本 ${fmtR(x.meanR)} R`;
      if (ws?.ok) L.push(one('RG.ws', ws, '强'));
      if (ww?.ok) L.push(one('RG.ww', ww, '弱'));
      L.push('  这一条只观察、不参与动作：两组差得明显，才谈得上要不要改「大盘否决」这条规则；样本不足八次的那一组不印。');
    }
  }

  L.push(`  读法：「先到上方」的概率减去盈亏平衡那条线，就是这个赔率值不值得做。`
    + `这个数不是预测，是「历史上有多少次先碰到那里」；样本只有几十次，区间很宽的时候两边都别当真。`);
  L.push('');
  return L;
}

/**
 * 【照结论做，钱会变成什么样】：把动作落成金额。
 *
 * 用户的问题是「如果这么操作会有什么情况？每种情况的概率？」。前面几节答了方向、
 * 概率与门槛，唯一缺的是「钱会变成多少」—— 而这一屏的读者多数是拿几万块在做的个人，
 * 百分比对他们不如金额直观。
 *
 * 三条纪律：
 * ① 只列**与当前结论一致**的动作。结论是清仓时还给「加 500 股会怎样」，
 *    读者会以为那也是一条路（这是本项目反复修的自相矛盾，见 §60）；
 * ② 金额全部按用户自己填的股数与成本算，不假设总资金；
 * ③ 概率只搬上面三支树的数，不重采样 —— 同一屏两个期望值必然打架。
 */
function actionLines(A) {
  const L = [];
  const acts = A.acts;
  const d = A.decision;
  if (!acts || !d) return L;
  const P = A.position ?? {};
  const side = d.stance?.side ?? '';
  const tree = d.trees?.find((t) => t.horizon === d.primaryHorizon) ?? null;
  const p1 = (v) => (Number.isFinite(v) ? `${v.toFixed(1)}%` : '—');
  // 这个文件里 f2 在好几个函数里各定义一次，作用域互不相通，这里必须自带
  const f2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : '—');
  // 「少亏 / 少赚 / 多亏」都是差额，带 + 号读起来像收益，所以差额一律用绝对值
  const amt = (v) => (Number.isFinite(v) ? `${Math.abs(v).toFixed(2)} 元` : '—');
  const shares = P.shares;
  const word = ACTION_LABEL[side] ?? side;

  L.push(`【照结论做，钱会变成什么样】结论是「${word}」。下面按你填的 ${shares} 股、成本 ${f2(P.cost)} 算，`
    + `概率取上面 ${d.primaryHorizon} 个交易日那棵树（不是新的预测）`);

  // 清仓：这时「全卖」才是照结论做的动作；顺手把「只减一半」摆出来，
  // 因为用户最常问的正是「能不能别一次卖完」
  if (side === 'exit') {
    const o = acts.out;
    if (o) {
      const bits = [`立刻兑现 ${fmtMoney(o.realized)}`];
      if (Number.isFinite(o.savedDown)) bits.push(`若之后先到下方 ${f2(d.down.price)}（${p1(o.pDown)}），这 ${o.shares} 股少亏 ${amt(o.savedDown)}`);
      if (Number.isFinite(o.forgoUp)) bits.push(`若先到上方 ${f2(d.up.price)}（${p1(o.pUp)}），少赚 ${amt(o.forgoUp)}`);
      L.push(`  ${pad('ACT.out', 12)}全卖 ${o.shares} 股：${bits.join('；')}`);
    }
    const t = acts.trim;
    if (t) {
      L.push(`  ${pad('ACT.trim', 12)}只减一半（${t.trimShares} 股，比结论弱一档）：立刻兑现 ${fmtMoney(t.realized)}；`
        + `剩 ${t.left} 股若也按纪律在 ${f2(d.down.price)} 走，合计 ${fmtMoney(t.totalIfStopped)}`
        + `${Number.isFinite(acts.out?.realized) ? `，比全卖多亏 ${amt(acts.out.realized - t.totalIfStopped)}` : ''}`);
      L.push(`  ${pad('ACT.trimCut', 12)}两条路的差别就在这 ${amt(Number.isFinite(acts.out?.realized) ? acts.out.realized - t.totalIfStopped : null)}：`
        + '留着的那半仓是在赌反弹，不是纪律要求');
    }
  } else {
    // 其余结论（可以加 / 小仓可以 / 减半 / 先拿住）：把结论那一条算出来，
    // 加仓被门槛挡住时明确说不给钱数，别留一个空白让人猜
    const t = acts.trim;
    if (t) {
      L.push(`  ${pad('ACT.trim', 12)}减一半（${t.trimShares} 股）：立刻兑现 ${fmtMoney(t.realized)}；`
        + `剩 ${t.left} 股若在 ${f2(d.down.price)} 止损，合计 ${fmtMoney(t.totalIfStopped)}；`
        + `若先到上方 ${f2(d.up.price)}，这 ${t.trimShares} 股少赚 ${amt(t.forgoUp)}`
        + `${Number.isFinite(t.savedDown) ? `，若先到下方少亏 ${amt(t.savedDown)}` : ''}`);
      L.push(`  ${pad('ACT.trimEv', 12)}减半的期望代价 ${fmtMoney(t.evCost)}（${t.trimShares} 股 × 每股期望；`
        + '正数 = 放弃了这么多期望收益，负数 = 躲掉了这么多期望亏损；'
        + '接近 0 说明按历史样本减不减差不多，它买到的是波动更小，不是收益更高）');
    }
    const a = acts.add;
    if (a) {
      L.push(`  ${pad('ACT.add', 12)}在 ${f2(a.addPx)} 加 ${a.addShares} 股：成本 ${f2(P.cost)} → ${f2(a.newCost)}`
        + `（${a.costMove >= 0 ? '摊薄' : '抬高'} ${f2(Math.abs(a.costMove))} 元）；`
        + `若之后在 ${f2(d.down.price)} 止损，总亏损从 ${fmtMoney(a.lossBefore)} 变成 ${fmtMoney(a.lossAfter)}`
        + `（多亏 ${amt(a.extraLoss)}）`);
      L.push(`  ${pad('ACT.addProb', 12)}加仓不改变「先到止损」的概率（${p1(a.pDown)}）—— 它改变的是那一天你亏多少。`
        + '把加仓当成提高胜率的手段，是这一屏最容易被误读的地方');
    }
  }
  // 门槛没过时，两种结论下都要说清「为什么这里没有加仓的钱数」。
  // 早先这句只写在非清仓分支里，于是「清仓」那一屏干脆不提加仓 —— 不提也是一种省略，
  // 读者会以为加仓这条路没人评估过。
  if (!acts.add && acts.addBlocked) {
    L.push(`  ${pad('ACT.addNo', 12)}现在不给加仓的钱数：加仓四条门槛没凑齐（见【能不能加仓】），`
      + '一边说别动手、一边算出「加了会怎样」，等于给了两条互相矛盾的路');
  }
  L.push('');
  return L;
}

/**
 * 【今天盯这几个价】：把结论压成可执行的三四个数。
 *
 * 为什么单独一节：用户原话是「这信号是什么？能不能明示？」。
 * 结论再对，只要没落到「跌破哪个价、碰到哪个价、收回哪个价」，第二天就没法照着做。
 *
 * @param {object} A collectAnalysis 的 data
 * @returns {string[]}
 */
export function watchLines(A) {
  const d = A.decision;
  if (!d?.watch?.length) return [];
  const f2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : '—');
  const ROLE_ID = { stop: 'W.stop', target: 'W.target', add: 'W.add', line: 'W.line' };
  const L = ['【今天盯这几个价】结论要能执行，就只剩这几个数；每个都带编号，引用时写编号'];
  for (const w of d.watch) {
    L.push(`  ${pad(ROLE_ID[w.role] ?? w.role, 10)}${pad(`${f2(w.price)} 元`, 10)}（${w.id}）  ${w.note}`);
  }
  L.push('  这几个价之外的东西（消息、板块、别人的观点）今天都不改变结论；价格到了才算数。');
  L.push('');
  return L;
}

/**
 * 把 collectAnalysis 的结果渲染成事实表（一组文本行）。
 *
 * 行序是阅读顺序：标的与均线 → 我的持仓 → 今日结论 → 三种走法 → 历史形态频率 → 位置表
 * → 四条件 → 止损止盈 → 今天盯这几个价 → 读法。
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

  // 名称取不到时 `A.name` 会退化成代码，标题就成了「sz002739 sz002739」——取不到就只印一次
  L.push(`【${A.name && A.name !== A.code ? `${A.name} ` : ''}${A.code}】日线 ${A.bars} 根（${A.from} → ${A.to}）  现价 ${f2(ind.close)}`);
  L.push(`  均线 MA5 ${f2(ind.ma.ma5)}  MA10 ${f2(ind.ma.ma10)}  MA20 ${f2(ind.ma.ma20)}  MA60 ${f2(ind.ma.ma60)}  MA120 ${f2(ind.ma.ma120)}  MA250 ${f2(ind.ma.ma250)}`);
  L.push(`  排列 ${alignLabel(ind.align)}   距均线 MA20 ${fmtPct(ind.distMa.ma20)}  MA60 ${fmtPct(ind.distMa.ma60)}  MA250 ${fmtPct(ind.distMa.ma250)}`);
  // 盘中的量按已成交算，必须说明，否则「量比 0.3」会被当成缩量
  const volTag = A.partialDay ? '，盘中未走完，偏低' : '';
  L.push(`  ATR14 ${f2(ind.atr)}（${f2(ind.atrPct)}%）   量比 ${f2(ind.volRatio5)}（末根量 ÷ 前 5 根均量${volTag}）`);
  L.push(`  区间位置 60根 ${f2(ind.pos.d60)}%   120根 ${f2(ind.pos.d120)}%   250根 ${f2(ind.pos.d250)}%`);
  // 涨跌停与今日涨跌：没有这一行，模型会给出「收盘跌破 8.71 就走」这种当天不可能成交的规则。
  // 指数没有涨跌停（交易所不对指数设幅度限制），所以这一行走另一套说法 ——
  // 实测旧版给上证指数印出「涨停 4084.33 跌停 3341.73」，两个数都是凭空按 10% 算的。
  if (A.isIndex) {
    L.push(`  今日 ${signedPct(A.chgPct)}   昨收 ${f2(A.prevClose)}`
      + '   （指数没有涨跌停，也没有持仓与止损，这一份只用来看大盘位置与形态）');
  } else if (A.limit && Number.isFinite(A.limit.down)) {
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
  if (A.isIndex) {
    // 指数不持仓：写一句说明而不是套用「未持有这只票，下面就回答该不该建仓」,
    // 那句话会把模型推去算一个不存在的建仓动作
    L.push('【我的持仓】指数不能买卖、没有仓位也没有止损位；这一份只回答「大盘处在什么位置」，不给买卖动作。');
  } else if (P && P.held) {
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
    // 套住了才有的那一节：多久能回到成本之上。这是「拿着等回本」这个动作唯一的量化依据
    const RC = A.recovery;
    if (RC?.rows?.length) {
      L.push('');
      L.push(`【被套回本概率】现在浮亏 ${Math.abs(RC.dropPct).toFixed(2)}%。历史上同一只票在同样的浮亏处境下，`
        + `收盘价回到成本之上的比例（成本按现价折算，不是按你真实的买入日）`);
      for (const r of RC.rows) {
        L.push(`  ${pad14(r.id)}${r.horizon} 个交易日内回到成本之上 ${pctPos(r.rate)}`
          + `${r.ci ? `（区间 ${Math.round(r.ci[0])}~${Math.round(r.ci[1])}%` : '（区间算不出'}`
          + `，样本 ${r.n} 次${r.n < 15 ? '，偏少' : ''}）`);
      }
      // 中位天数与「还要再扛多深」都取 20 个交易日那一档：太短看不出结论，太长样本不够
      const ref = RC.rows.find((r) => r.horizon === 20) ?? RC.rows.at(-1);
      if (ref) {
        if (Number.isFinite(ref.medianDays)) {
          L.push(`  ${pad14('REC.days')}回本的那些里，中位第 ${ref.medianDays} 天（按 ${ref.horizon} 日这一档算）`);
        } else {
          L.push(`  ${pad14('REC.days')}这 ${ref.n} 次样本里一次都没回到成本之上（按 ${ref.horizon} 日这一档算）`);
        }
        if (Number.isFinite(ref.ddMedian)) {
          L.push(`  ${pad14('REC.dd')}没回本的那些，期间还要再扛：中位再跌 ${Math.abs(ref.ddMedian).toFixed(1)}%，`
            + `最差一成再跌 ${Math.abs(ref.ddWorstDecile).toFixed(1)}%`);
        }
      }
      L.push(`  ${pad('', 14)}口径：把历史上每一天都当成「你在这天浮亏 ${Math.abs(RC.dropPct).toFixed(2)}%」，`
        + `看之后 N 天内有没有哪天收盘价 ≥ 成本；各档持有期各自做非重叠取样，所以样本量不同`);
    }
  } else {
    L.push('【我的持仓】未持有这只票（配置里没有设成本与份额）。下面的判断只回答「现在该不该建仓」，与已有仓位无关。');
  }
  L.push('');

  // ---- 今日结论 + 三种走法：整份事实表的结论放这里，前面的持仓是它的前提，后面的是它的依据
  L.push(...decisionLines(A));
  // ---- 改口对比：昨天是什么、今天为什么变。
  // 结论变了却不解释，读者只能记住「今天说等」，明天又换一个说法，纪律就无从执行
  if (A.prevView?.error) {
    L.push('【和上一交易日比】这份算不出上一交易日：' + A.prevView.error);
    L.push('');
  } else if (A.prevView?.diff) {
    const d = A.prevView.diff;
    L.push('【和上一交易日比】只比会进决策的输入（价位、期望、大盘档位、几道门），不比文案');
    L.push(`  ${pad('WC.line', 10)}上一交易日 ${A.prevView.date ?? '—'} 的结论是「${d.from ?? '—'}」，`
      + `今天是「${d.to ?? '—'}」${d.changed ? ' —— 改口了' : ' —— 没改口'}`);
    if (d.diffs?.length) {
      L.push(`  ${pad('WC.diff', 10)}${d.diffs.map((x) => x.text).join('；')}`);
    } else if (d.changed) {
      L.push(`  ${pad('WC.diff', 10)}按今天的输入找不到一条跨过阈值的理由 —— 这种情况下更该按纪律执行，而不是猜哪边对`);
    } else {
      L.push(`  ${pad('WC.diff', 10)}输入也没有跨过阈值的差异（价格 0.5%、期望 0.02R 以内不算差异）`);
    }
    L.push('');
  }

  // ---- 钱数：紧跟在概率后面 —— 这一节用的就是上一节那棵树，不重新采样
  L.push(...actionLines(A));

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
  L.push(A.isIndex
    ? '【大盘环境】这一份就是大盘本身（上证指数），所以没有「跑赢跑输」这回事；位置与排列照常给'
    : '【大盘环境】个股的涨跌要放在大盘背景里看；这里只给位置和方向，不做预测');
  const mk = A.mkt;
  if (!mk) {
    L.push('  （这次没取到指数数据，所以下面的判断没有大盘背景，别自己补一个）');
  } else {
    L.push(`  ${mk.name} ${mk.code} ${f2(mk.close)}  当日 ${fmtPct(mk.chgPct)}  ${mk.date ?? ''}`);
    L.push(`  位置 近60日区间 ${pctPos(mk.pos60)}   近250日区间 ${pctPos(mk.pos250)}   排列 ${mk.alignLabel}`);
    L.push(`  MA20（${f2(mk.ma20)}）${sideText(mk.close, mk.ma20)}   MA60（${f2(mk.ma60)}）${sideText(mk.close, mk.ma60)}`
      + `   近20日 ${fmtPct(mk.ret20)}   量比 ${num1(mk.volRatio5)}`);
    if (mk.rs20 !== null && !A.isIndex) {
      L.push(`  相对强弱 本票近20日 ${fmtPct(mk.stockRet20)} vs 指数 ${fmtPct(mk.ret20)}`
        + ` → ${mk.rs20 >= 0 ? '跑赢' : '跑输'} ${Math.abs(mk.rs20).toFixed(2)} 个百分点`);
    }
  }
  /**
   * 全市场涨跌停家数：大盘参考的第二条腿。
   *
   * 为什么只靠指数位置不够：指数跌 1.5% 可能是权重在跌、八成个股在涨，也可能是全场普跌。
   * 这两种局面下做同一笔交易的后果完全不同，而指数那一条数看不出区别。
   * 涨跌停家数是唯一一个「一眼看出今天是什么日子」的免费口径。
   */
  if (A.mood) {
    for (const it of A.mood.items ?? []) L.push(`  ${pad(it.id, 12)}${it.text}`);
  }

  /**
   * 大盘分档：同一套赔率在不同的大盘状态下，先碰上沿的比例不一样。
   *
   * 为什么必须单列这一段：用户原话是「没有参考当前大盘的形式」。只说「大盘在低位」
   * 对他没有用；有用的是「大盘也在低位时，这个操作历史上的胜率是多少」。
   * 分档的样本通常只有十几二十个，所以要写清「它只能降档、不能升档」。
   */
  const dg = A.decision?.regime;
  if (dg && dg.now) {
    const ci2 = (c) => (Array.isArray(c) ? `${Math.round(c[0])}~${Math.round(c[1])}%` : '—');
    const r2 = (v) => (Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(2)}` : '—');
    L.push(`  分档 现在上证在近六十日区间的 ${Number.isFinite(mk?.pos60) ? mk.pos60.toFixed(1) : '—'}% 位置，`
      + `属于${dg.label}（≤${dg.pos}% 记弱，与【位置历史】的分档同一口径）`);
    if (dg.usable) {
      L.push(`  ${pad('REG.p', 10)}同样的两个距离，历史上${dg.label}时先到上方 ${Number.isFinite(dg.pUp) ? `${dg.pUp.toFixed(1)}%` : '—'}`
        + `（区间 ${ci2(dg.ciUp)}，样本 ${dg.n} 次，平均 ${r2(dg.meanR)} R）；`
        + `换一个档位就只有 ${A.decision.trees.find((t) => t.horizon === A.decision.primaryHorizon)?.byRegime?.[dg.now === 'weak' ? 'calm' : 'weak']?.pUp?.toFixed(1) ?? '—'}%`);
      L.push(`  ${pad('REG.veto', 10)}这一档只用来把结论降一档，不用来把它抬高：${dg.n} 个样本没有资格说服你动手，只有资格劝你住手。`
        + `这次${dg.veto ? '就是它把结论降下来的' : '它没有推翻上面的结论'}`);
    } else {
      L.push(`  （这一档历史上只有 ${dg.n} 个非重叠样本，不够单独下判断，所以结论用的是全样本。这不是「大盘没问题」）`);
    }
  }
  L.push('');

  // ---- 这几年它在什么位置：位置表只有 60/120/250 日，回答不了「三年、七年」
  if (A.hist) {
    const h = A.hist;
    L.push(`【这几年它在什么位置】日线 ${h.day.n} 根 ≈ ${h.day.years ?? '—'} 年、周线 ${h.week ? `${h.week.n} 根 ≈ ${h.week.years ?? '—'} 年` : '样本不足'}；只说位置，不预测`);
    L.push(`  ${pad('HIST.pct', 10)}近 ${h.day.years ?? '—'} 年里，现在的价高于 ${h.day.pct}% 的收盘价；最高 ${f2(h.day.high)}（${h.day.highDate ?? '—'}），最低 ${f2(h.day.low)}（${h.day.lowDate ?? '—'}）`);
    L.push(`  ${pad('HIST.edge', 10)}距那段最高 ${signedPct(h.day.fromHigh)}、距最低 ${signedPct(h.day.fromLow)}`);
    if (h.week) {
      L.push(`  ${pad('HIST.week', 10)}按周线看 ${h.week.years ?? '—'} 年（${h.week.n} 根周收盘），现在的价高于 ${h.week.pct}% 的周收盘`
        + `（周线口径，与上面的日线数略有差别；两个数不要互相替代）`);
    } else {
      L.push(`  ${pad('HIST.week', 10)}周线样本不够，这一层只给日线的窗口`);
    }
    L.push('');
  }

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
    // 两个口径统一到「离现价多少」：分母永远是现价，方向用「高于/低于」说。
    // 原来是「现价比它低 X%」（分母是那条线），同一段距离因此会和结论里的
    // 「比现价高 Y%」差出零点几个百分点 —— 一屏两个数，读者只能挑一个信。
    const p = ((Number(k.price.toFixed(2)) / Number(base.toFixed(2))) - 1) * 100;
    // 指数那两条写「上证」不写「现价」：个股页上「现价」只有一个意思，混进去就分不清是哪个数
    const who = Number.isFinite(k.base) ? '上证' : '现价';
    return `${p >= 0 ? '高于' : '低于'}${who} ${Math.abs(p).toFixed(2)}%`;
  };
  for (const k of A.keys ?? []) {
    L.push(`  ${pad(k.id, 10)}${pad(f2(k.price), 9)}${k.unit}  ${k.label}  ${nearOf(k)}`);
  }
  L.push('');

  // ---- 换个持有期：三档都算过，别让「这只票只值得做短的」埋在一行注脚里
  if (A.hz?.rows?.length) {
    L.push("【换个持有期】同一套止损与目标，只改拿多久；三档都算过，挑哪一档本身就是一次选择");
    L.push(`  ${pad("id", 10)}${pad("持有期", 8)}${pad("结论", 12)}${pad("期望", 9)}${pad("区间下沿", 9)}${pad("样本", 6)}判定`);
    for (const r of A.hz.rows) {
      // 三档判定：能不能上标准仓，与决策层的三种买方向一一对应
      const verdict = r.grade === "build" ? "区间下沿为正（可上标准仓）"
        : r.grade === "trial" ? "点估计为正、下沿为负（只能小仓试）"
          : r.grade === "thin" ? "样本不足" : "不划算";
      // 结论这一列用两三个字的短标签：表格宽度按字符数对齐，长标签会把后面几列顶歪
      const act = HZ_SIDE_SHORT[r.side] ?? ACTION_LABEL[r.side] ?? r.side ?? "—";
      L.push(`  ${pad(`HZ.${r.horizon}`, 10)}${pad(r.label, 8)}${pad(act, 12)}`
        + `${pad(Number.isFinite(r.ev) ? `${r.ev > 0 ? "+" : ""}${r.ev} R` : "—", 9)}`
        + `${pad(Number.isFinite(r.low) ? `${r.low} R` : "—", 9)}${pad(String(r.n), 6)}${verdict}${r.isPrimary ? "   ← 当前这一档" : ""}`);
    }
    if (A.hzText) L.push(`  ${pad("HZ.line", 10)}${A.hzText}`);
    L.push("  结论一列：建仓=可以分批建标准仓 / 试仓=只用小仓位试 / 加仓 / 持有 / 减仓 / 离场 / 等");
    L.push("  读法：三档都试过，所以「挑出能做的那一档」不能当成这只票有优势 —— 它只说明这一个持有期上的历史样本恰好是正的；");
    L.push("  短档的代价是进出更频繁（手续费与滑点），长档的代价是资金占用更久；两者的期望不在同一个量纲上比大小。");
    L.push("");
  }

  // ---- 供应面与卖方：解禁、减持、看空评级
  //
  // 为什么单列：这三样只有付费数据里有，而且方向明确（筹码要变多 / 卖方看空），
  // 但强度不定 —— 所以它们进的是「降一档」而不是「否决」。
  if (A.decision?.pressure) {
    const sp = A.decision.pressure.supply;
    const rt = A.decision.pressure.rating;
    const sup = A.decision.pressure.support;
    L.push("【供应面与卖方】解禁／减持／看空评级：方向明确但强度不定，只降一档，不否决");
    if (sp?.hit) {
      const it = sp.items[0];
      L.push(`  ${pad("SD.supply", 12)}${it.date} 的【${it.risk}】（${it.ageDays} 天前）`
        + `${sp.items.length > 1 ? `，同类共 ${sp.items.length} 条` : ""} —— ${sp.rule}`);
    } else {
      L.push(`  ${pad("SD.supply", 12)}最近 ${SUPPLY_DAYS} 天内的公告里没有解禁或减持`);
    }
    if (rt?.hit) {
      const it = rt.items[0];
      L.push(`  ${pad("SD.rating", 12)}${it.date} 的【${it.rating}】（${it.institution ?? "某券商"}，${it.ageDays} 天前）`
        + `${rt.items.length > 1 ? `，同类共 ${rt.items.length} 篇` : ""} —— ${rt.rule}`);
    } else {
      L.push(`  ${pad("SD.rating", 12)}最近 ${BEAR_RATING_DAYS} 天内的研报里没有减持或卖出评级`);
    }
    // 反向供给排在最后：它只做参照，不是降档的理由，天然该排在两个门后面
    if (sup?.hit) {
      const it = sup.latest;
      const more = sup.items.length > 1 ? `，同类共 ${sup.items.length} 条` : "";
      L.push(`  ${pad("SD.support", 12)}${it.date} 的【${it.title}】（${it.ageDays} 天前）${more} —— 公司在回购或大股东在增持，供给在减少；这一条只做参照，不改动作`);
    }
    L.push("");
  }

  // ---- 付费数据值不值：每项的角色、验证状态、今天用上没用上
  //
  // 为什么要把「没测过」写出来：用户花钱买的是数据，他要判断的是这笔钱值不值。
  // 一张只写「已接入」的表等于没说；写清「三项测过且没有优势」，他才好做判断。
  if (A.paidValue?.rows?.length) {
    L.push("【付费数据值不值】每项付费数据的角色、验证状态、今天用上没用上（未测就是未测，不留白）");
    // id 列要放得下 PV.announcements（16 字符），窄了会把后面几列顶歪
    L.push(`  ${pad("id", 18)}${pad("角色", 8)}${pad("验证状态", 16)}${pad("今天", 10)}说明`);
    for (const r of A.paidValue.rows) {
      const role = r.role === "gate" ? "否决" : r.role === "downgrade" ? "降档" : "只展示";
      const today = r.today === "changed" ? "改了动作" : "没动";
      L.push(`  ${pad(`PV.${r.key}`, 18)}${pad(role, 8)}${pad(STATUS_LABEL[r.status] ?? r.status, 16)}${pad(today, 10)}${r.note}`);
    }
    const line = paidValueLine(A.paidValue);
    if (line) L.push(`  ${pad("PV.line", 10)}${line}`);
    L.push("");
  }

  // ---- 入场价阶梯：把「等」翻译成「等到哪个价」
  //
  // 只回答一件事：同一个止损、同一个目标，换个价格买，期望会不会从负转正。
  // 止损固定不动 —— 为了让算式转正去挪止损，等于自己骗自己。
  if (A.ladder?.rows?.length) {
    L.push("【在什么价位买才划算】止损与目标固定不动，只换入场价，看期望什么时候转正");
    L.push(`  ${pad("id", 10)}${pad("入场价", 9)}${pad("上方", 8)}${pad("下方", 8)}${pad("赔率", 8)}${pad("期望", 9)}${pad("区间下沿", 9)}${pad("样本", 6)}判定`);
    for (const r of A.ladder.rows) {
      const judge = r.skipped === "risk-too-close" ? "止损太近，不算价位"
        : !r.enough ? "样本不足"
          : Number.isFinite(r.evLow) && r.evLow > 0 ? "区间下沿为正" : "不划算";
      L.push(`  ${pad(r.id, 10)}${pad(f2(r.price), 9)}${pad(`${r.upPct}%`, 8)}${pad(`${r.downPct}%`, 8)}`
        + `${pad(`${r.ratio}:1`, 8)}${pad(Number.isFinite(r.ev) ? `${r.ev > 0 ? "+" : ""}${r.ev} R` : "—", 9)}`
        + `${pad(Number.isFinite(r.evLow) ? `${r.evLow} R` : "—", 9)}${pad(String(r.n), 6)}${judge}`);
    }
    if (A.ladderText) L.push(`  ${pad("LD.line", 10)}${A.ladderText}`);
    L.push("  读法：这一行的期望与【今日结论】里那个是同一个口径（非重叠取样、步长 = 持有期），只是入场价不同；");
    L.push("  止损不变、目标不变 —— 如果两个价位算出来的数不一样，差别只在「你花多少钱买」这一件事上。");
    L.push("");
  }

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
        // 卖方目标价 vs 本站上沿：两套价并排，读者才知道「按上沿止盈」是在哪个尺度上做的决定
  {
    const tgt = Number.isFinite(latest.target) ? latest.target : (Number.isFinite(r.targetMedian) ? r.targetMedian : null);
    const upPx = Number.isFinite(A.decision?.up?.price) ? A.decision.up.price : null;
    if (tgt !== null && upPx !== null && Number.isFinite(A.close)) {
      const upPct = ((upPx - A.close) / A.close) * 100;
      const tgtPct = ((tgt - A.close) / A.close) * 100;
      const rel = tgt > upPx ? '高' : tgt < upPx ? '低' : '相当';
      L.push(`  ${pad('IV.vsUp', 10)}卖方目标价 ${f2(tgt)}（较现价 ${signedPct(tgtPct)}）比本站上沿 ${f2(upPx)}（${signedPct(upPct)}）${rel}`
        + `${rel === '高' ? ' —— 你要按上沿止盈，就是只吃它看到的一部分；两者不是一回事（卖方看 12 个月，本站上沿是十日边界）' : rel === '低' ? ' —— 卖方看得比本站上沿还近，按上沿等下去会超过多数卖方的预期' : ''}`);
    }
  }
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

      // 研报舆情：把「机会」与「风险」两句原文摆出来，再给一个情绪分。
      // 这一节的价值不在分数，而在于它是唯一写明「机构自己认为风险是什么」的地方 ——
      // 【机构预期】只有目标价与评级，说了看好，不说怕什么。
      if (iv.sentiment) {
        const st = iv.sentiment;
        const q = st.latest;
        L.push('【研报舆情】卖方在研报里写的「机会」与「风险」，情绪分是它的口径（-5~5），不是本站判定');
        L.push(`  ${pad('IV.sent', 10)}最近 ${st.n} 篇的情绪分：最新 ${f2(q.score)}（${q.date}）`
          + `${Number.isFinite(st.avgScore) ? `   这 ${st.scored} 篇均值 ${f2(st.avgScore)}` : ''}`
          + `${st.scored ? `（偏正面 ${st.pos} 篇 / 偏负面 ${st.neg} 篇 / 中性 ${st.scored - st.pos - st.neg} 篇）` : ''}`);
        if (q.keyReason) L.push(`  ${pad14('IV.sentKey')}关键事由：${q.keyReason}`);
        if (q.opportunity) L.push(`  ${pad14('IV.sentOpp')}它说的机会：${q.opportunity}`);
        if (q.risk) L.push(`  ${pad14('IV.sentRisk')}它说的风险：${q.risk}`);
        L.push(`  ${pad('', 10)}跟【机构预期】是同一批人写的，不能两边都当独立证据；它说的「机会」不是本站的机会`);
        L.push('');
      } else if (iv.errors?.sentiment) {
        L.push(`【研报舆情】这一节没拿到：${iv.errors.sentiment}`, '');
      }

      // 个股诊断：四维得分 + 参照值。这是付费档里唯一「免费拿不到」的东西 ——
      // 本站的财务判定是绝对值好坏，不知道这只票在同行里算强还是弱。
      if (iv.diagnosis) {
        const dg = iv.diagnosis;
        // 一位小数：四维得分的参照差常常只有零点几分，两位小数会把「高 7.5 分」写成 7.48，噪声比信号长
        const f1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : '—');
        const diffText = (d) => {
          if (!Number.isFinite(d)) return '差值算不出';
          if (Math.abs(d) < 0.05) return '与参照持平';
          return d > 0 ? `高于参照 ${Math.abs(d).toFixed(1)} 分` : `低于参照 ${Math.abs(d).toFixed(1)} 分`;
        };
        const ind = [dg.industry?.lv1, dg.industry?.lv2, dg.industry?.lv3].filter(Boolean).join('/');
        // 这一节用 16 格而不是全局的 14：`IV.scoreEmotion` 是 15 个字符，
        // pad14 遇到超长会原样返回，编号就和后面的正文粘在一起（`IV.scoreEmotion情绪面…`）。
        // 宽度写在节内，别为了这一节的编号去改全局对齐
        const padS = (s) => pad(s, 16);
        L.push(`【个股诊断】接口给的四维得分（0~100），每项后面是它给的参照值；这是个外部评分，不是本站判定${ind ? `；所属行业 ${ind}` : ''}`);
        if (Number.isFinite(dg.total)) {
          L.push(`  ${padS('IV.score')}综合 ${f1(dg.total)}${Number.isFinite(dg.totalRef) ? `（参照 ${f1(dg.totalRef)}，${diffText(dg.total - dg.totalRef)}）` : ''}`);
        }
        const ID = { fin: 'IV.scoreFin', tech: 'IV.scoreTech', emotion: 'IV.scoreEmotion', ind: 'IV.scoreInd' };
        for (const it of dg.items) {
          L.push(`  ${padS(ID[it.key] ?? 'IV.scoreItem')}${it.label} ${f1(it.score)}`
            + `${Number.isFinite(it.ref) ? `（参照 ${f1(it.ref)}，${diffText(it.delta)}）` : ''}`);
        }
        if (dg.best && dg.worst) {
          L.push(`  ${padS('IV.scoreDiag')}四维里最靠上的是${dg.best.label}（${diffText(dg.best.delta)}），最靠下的是${dg.worst.label}（${diffText(dg.worst.delta)}）`);
        }
        // 参照值不是同行均值这件事必须写在数据旁边：实测四个不同申万一级行业，
        // 赛道那一项的参照都是 53.0644，财务那一项都在 59.8~60.2（docs §58.2）
        L.push(`  ${pad('', 10)}参照值只当刻度用：实测传媒、食品饮料、银行、电力设备四个行业，「赛道」的参照都是 53.06、`
          + `「财务」都在 60 附近，所以它不是同行平均值；能读的只有「比参照高/低多少分」`);
        L.push('');
      } else if (iv.errors?.score) {
        L.push(`【个股诊断】这一节没拿到：${iv.errors.score}`, '');
      }

      if (iv.flow || iv.holders || iv.margin || iv.dtBoard) {
        L.push('【资金与筹码】谁在买谁在卖，筹码在集中还是在分散');
        const fl = iv.flow;
        if (fl) {
          const yi = (v) => (Number.isFinite(v) ? `${(v / 10000).toFixed(2)} 亿` : '—');
          L.push(`  ${pad('IV.flow', 10)}主力净流入：当日 ${yi(fl.main1)}   近 5 日 ${yi(fl.main5)}   近 20 日 ${yi(fl.main20)}（正=流入）`);
          L.push(`  ${pad('IV.ctrl', 10)}控盘比例 ${Number.isFinite(fl.control) ? fl.control.toFixed(2) : '—'}（它的口径，按大单成交占比算）`
            + `   内外盘差 ${Number.isFinite(fl.bidAsk) ? `${fl.bidAsk.toFixed(0)} 手` : '—'}（负=内盘多，卖压大）`);
        }
        // 融资融券：唯一能直接看到「杠杆盘在加还是在撤」的接口。主力净流入只算大单，
        // 融资盘可以是用小单一点点买的，两种钱不是一回事，所以分两行摆着，不合并成一个结论。
        // 注意额度单位：资金流那几个字段是万元（上面那个 yi 除 1e4），融资余额与成交额是元（这里除 1e8）
        const yiY = (v) => (Number.isFinite(v) ? `${(v / 1e8).toFixed(2)} 亿` : '—');
        const mg = iv.margin;
        if (mg) {
          L.push(`  ${pad('IV.margin', 10)}融资余额 ${yiY(mg.balance)}（${mg.date ?? '—'}，取到 ${mg.days} 个交易日）`
            + `${Number.isFinite(mg.chg1) ? `   比前一日 ${signedPct(mg.chg1)}` : ''}`
            + `${Number.isFinite(mg.chg5) ? `   比 5 日前 ${signedPct(mg.chg5)}` : ''}`
            + `${Number.isFinite(mg.chg20) ? `   比 20 日前 ${signedPct(mg.chg20)}` : ''}`);
          L.push(`  ${pad('IV.mnet', 10)}融资净买入：当日 ${yiY(mg.net)}   近 5 日 ${yiY(mg.net5)}   近 20 日 ${yiY(mg.net20)}`
            + `（买入额 − 偿还额，正=杠杆盘在加）`);
          if (Number.isFinite(mg.shortVol)) {
            L.push(`  ${pad('', 10)}融券余量 ${(mg.shortVol / 1e4).toFixed(2)} 万股（做空盘的存量，A 股这个数通常很小，别当主要矛盾）`);
          }
        } else if (iv.errors?.margin) {
          L.push(`  ${pad('IV.margin', 10)}这一节没拿到：${iv.errors.margin}`);
        }
        // 龙虎榜：只有异动那天才有记录。「最近没有」本身是一条信息，但要写明查询窗口，
        // 否则会被读成「这只票从来没上过榜」
        const dt = iv.dtBoard;
        if (dt) {
          L.push(`  ${pad('IV.dt', 10)}最近 ${dt.days} 个上榜日（${dt.n} 条记录，同一天可能触发多条异动）：`
            + dt.recent.map((r) => `${r.date}${r.type ? `【${r.type}】` : ''}${Number.isFinite(r.dev) ? ` 偏离 ${signedPct(r.dev)}` : ''}`).join('；'));
          L.push(`  ${pad('', 10)}最近一次成交 ${yiY(dt.latest.amount)}（${dt.latest.date}）。这个接口只给异动类型与成交额，`
            + '没有席位明细（谁买的第一名拿不到），所以只能说明「那天被交易所点名了」');
        } else if (iv.errors?.dtBoard) {
          L.push(`  ${pad('IV.dt', 10)}这一节没拿到：${iv.errors.dtBoard}`);
        } else {
          // 快照里没有这个字段、也没有错误记录：多半是旧版本快照（龙虎榜 2026-10-22 才接）。
          // 「没有数据」与「没有上榜」是两件事，不能说成后者。
          L.push(`  ${pad('IV.dt', 10)}这份快照里没有龙虎榜数据（旧版本快照或当时未接入），所以不判断「有没有上榜」`);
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
        // 分块失败时快照里可能只有计数、没有数组（errors 里会记一条）。
        // 这里一律当空数组处理：缺一块不该让整屏抛异常 —— 那是「一次接口抖动」变成「整页打不开」
        const risks = Array.isArray(a.risks) ? a.risks : [];
        const recent = Array.isArray(a.recent) ? a.recent : [];
        const nAnn = Number.isFinite(a.n) ? a.n : recent.length;
        L.push(`【近期公告】近 ${nAnn} 条（库里共 ${Number.isFinite(a.total) ? a.total : '—'} 条）；只列事件，不解读公告内容`);
        if (risks.length) {
          for (const r of risks) L.push(`  ${pad('IV.risk', 10)}${r.date} 【${r.risk}】${r.title}`);
        } else {
          L.push(`  ${pad('IV.risk', 10)}这 ${nAnn} 条里没有解禁/减持/立案/质押/业绩预告这类风险类型`);
        }
        // IV.an 是「最近三条公告」，与 IV.risk（风险公告）不是一回事：
        // 白名单原先只在「有风险公告」时放行 IV.an，于是这一行印了却引用不了
        for (const r of recent.slice(0, 3)) L.push(`  ${pad('IV.anList', 10)}${r.date} ${r.title}`);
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
  // 指数跳过这一节与下面两节：没有加仓位、没有止损、没有盯盘价，
  // 硬算出来的四条门槛（实测 sh000001 的「位置成立」按 S.atr2 算）
  // 会被模型当成「这只指数到了可以加仓的位置」
  if (A.isIndex) {
    L.push('【能不能加仓】指数不加仓，这一节不适用（加仓是仓位概念，指数没有仓位）。');
    L.push('');
  } else {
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
  // 这一行是复盘的结论，不是劝告：回踩进场比收盘进场好 0.49~1.23 个百分点（配对 t 2.74~5.28，
  // 两只票都成立），而「动手 vs 等待」的区分度一直 |t| < 1。
  // 所以真正能改的是下单方式 —— 在计划价挂单等，别按收盘追。
  L.push('  → 进场方式比挑日子更有证据：复盘里「在计划价挂单等回踩」比「按收盘价买」好 0.5~1.2 个百分点'
    + '（同一批日子、配对对照，t 值远超 2），而「该出手 vs 该等」这个判断本身没有被证明有区分度。'
    + '所以下单要挂在价上，不要追收盘');
  L.push('');
  }

  // ---- 止损与止盈
  if (A.isIndex) {
    L.push('【止损与止盈】指数不设止损止盈。', '');
  } else {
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
  }

  // ---- 今天盯这几个价：放在读法之前，它是整份表最后要落到的动作
  L.push(...watchLines(A));

  L.push('【读法】历史频率不等于未来概率；区间跨过基准的格子等于没有信号。'
    + (A.iv ? '未覆盖：龙虎榜明细、公告全文、新闻（研报只给了预测与评级，没给推理过程）。' : '未覆盖：财报、资金流、龙虎榜、公告。'));

  return L;
}

















