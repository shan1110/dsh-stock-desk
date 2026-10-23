import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
/**
 * 解读层自检（开发用）
 * 用法：node tools/test-narrate.mjs
 *
 * 不打网络、不调模型：llm 用假的 stream 替身，事实表用最小样例。
 * 这样跑一次不到一秒，改校验规则时能反复跑。
 */
import {
  SYSTEM_PROMPT, buildPrompt, allowedIds, checkText, validateNarration, narrate, idMenu,
  explainTerms, idLabels, humanize, plainWords, maxReasoningEffort, ADVICE_VERDICT, fixParens, flattenParens } from '../lib/narrate.js';
import { outcomeStats } from '../lib/outcome.js';
import { compareOptions } from '../lib/options.js';
import { briefing } from '../lib/briefing.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

/** 最小事实表数据：只放 allowedIds 用到的字段 */
const A = {
  levels: { items: [{ id: 'S.lo20' }, { id: 'R.ma20' }, { id: 'R.ma60' }, { id: 'P.cost' }, { id: 'S.atr1' }] },
  rows: [{ id: 'C2.1d' }, { id: 'C2.1w.A' }],
  baselines: [{ id: 'BASE.1d' }],
  plan: { addWhy: ['edge', 'pos'] },
};
// 解读记录会落盘：测试一律写临时目录，绝不动用户真实数据
const NARR_LOG_DIR = mkdtempSync(join(tmpdir(), 'dsh-narrate-log-'));
// 兜底：本进程所有「默认数据目录」都指向临时目录，任何漏传 logDir 的调用也写不出去
process.env.DSH_PROFILE_DIR = NARR_LOG_DIR;
const ids = allowedIds(A);

// ------------------------------------------------ 编号集合
{
  check('allowedIds 收齐位置表与频率表编号', ids.has('S.lo20') && ids.has('C2.1w.A') && ids.has('BASE.1d'));
  check('allowedIds 不含派生词', !ids.has('S.lo30'));
}

// ------------------------------------------------ 关键价位编号（K.*）
// 用户点名的两处含糊：「跌破二十天平均成本，这个成本多少？」「信号是什么，能不能明示？」
// 以前均线、加仓触发价、止损位都是裸数字没有编号，模型想引也引不了，只能写成语焉不详的方向。
{
  const A3 = { levels: { items: [] }, keys: [{ id: 'K.ma20', price: 10.02, label: '二十日均价（日线）', unit: '元' }] };
  const ids2 = allowedIds(A3);
  check('关键价位编号进白名单', ids2.has('K.ma20'));
  check('K 编号能写进正文且不算裸数字', checkText('收盘站上 K.ma20 才算触发', ids2).ok);
  const label = idLabels(A3).get('K.ma20');
  check('K 编号渲染成「数值 + 单位 · 名称」', label === '10.02 元 · 二十日均价（日线）', label);
  // 文案太局限的一个具体来源是骨架把字数与条数卡得太死：summary 四十字又不许有数字，
// 于是只能写「今天先观察」；why 四条的配额被「大盘 + 位置历史 + 量化 + 持仓」占满，
// 最关键的「谁在挡」反而没位置。这一组断言把放宽后的口径钉住。
check('骨架允许 summary 引用一个编号（不然结论落不到价上）',
  buildPrompt('表').includes('一个**编号**') || buildPrompt('表').includes('**一个**编号'));
check('骨架把 summary 上限从四十字放到四十六字', buildPrompt('表').includes('46 字内'));
check('why 的条数上限放到五条', buildPrompt('表').includes('最多 5 条'));
check('提示词里有好/坏对照，不只给规则',
  SYSTEM_PROMPT.includes('坏：summary') && SYSTEM_PROMPT.includes('好：summary'));
check('提示词要求线与触发条件必须带数', SYSTEM_PROMPT.includes('K.xxx') && SYSTEM_PROMPT.includes('等信号'));
}

// ------------------------------------------------ 今日决策：编号、标签、三条走法
// 这一版新增的两段（decision / paths）全靠这一组编号才能说人话：
// 不给编号，模型只能写「概率约五成」这种看起来像分析、其实什么都没说的话。
{
  const D = {
    close: 8.06, primaryHorizon: 10,
    up: { id: 'R.ma20', price: 8.35, pct: 3.6 },
    down: { id: 'S.lo20', price: 7.69, pct: -4.59 },
    ratio: 0.78,
    ev: { point: -0.01, low: -0.18, high: 0.2, beWin: 56.1 },
    sizing: { riskBudgetPct: 1, riskPct: 4.59, maxPositionPct: 21.8 },
    stance: { side: 'wait', key: 'wait-ev', note: '' },
    regime: { usable: true, now: 'weak', label: '大盘弱档', veto: true, n: 16, pUp: 43.8 },
    watch: [{ id: 'S.lo20', role: 'stop', price: 7.69 }, { id: 'R.ma20', role: 'target', price: 8.35 }],
    trees: [
      { horizon: 5, n: 155, pUp: 34.2, pDown: 29.7, pFlat: 36.1, ciUp: [27, 42], ciDown: [23, 37], both: 0, upHoldPct: 79, downHoldPct: 93, downWorseMedian: -3.1, downWorseWorst: -11, winShare: 50 },
      { horizon: 10, n: 77, pUp: 49.4, pDown: 36.4, pFlat: 14.3, ciUp: [38, 60], ciDown: [27, 48], both: 0, upHoldPct: 74, downHoldPct: 89, downWorseMedian: -2.9, downWorseWorst: -9.5, winShare: 56 },
      { horizon: 20, n: 38, pUp: 55.3, pDown: 42.1, pFlat: 2.6, ciUp: [40, 70], ciDown: [28, 58], both: 0, upHoldPct: 62, downHoldPct: 88, winShare: 55 },
    ],
  };
  // rows / baselines 要补齐 cond 与 horizon：idLabels 会拿它们拼人话，缺字段会抛错
  const A4 = {
    ...A,
    rows: [{ id: 'C2.1d', cond: 'C2', horizon: 1, period: 'day' }, { id: 'C2.1w.A', cond: 'C2', horizon: 1, period: 'week' }],
    baselines: [{ id: 'BASE.1d', horizon: 1, period: 'day' }],
    decision: D,
  };
  const ids4 = allowedIds(A4);
  check('决策编号进白名单', ['DEC.action', 'DEC.ev', 'DEC.ratio', 'DEC.beWin', 'DEC.size', 'DEC.r'].every((x) => ids4.has(x)));
  check('三条走法的编号进白名单', ['SC.up', 'SC.down', 'SC.flat', 'SC.upAfter', 'SC.downAfter', 'SC.both'].every((x) => ids4.has(x)));
  check('另外两档持有期各有一对编号', ids4.has('SC5.up') && ids4.has('SC20.down') && !ids4.has('SC10.up'));
  check('「止损之后还会低多少」也有编号（说清止损的后果才引得到）', ids4.has('SC.downWorse'));
  check('没有这一项时不放行 SC.downWorse（老快照兼容）',
    !allowedIds({ ...A, decision: { ...D, trees: D.trees.map((t) => ({ ...t, downWorseMedian: undefined })) } }).has('SC.downWorse'));
  check('大盘分档与盯盘价的编号进白名单', ids4.has('REG.p') && ids4.has('REG.veto') && ids4.has('W.stop') && ids4.has('W.target'));
  check('分档否决时给出 DEC.veto', ids4.has('DEC.veto'));
  check('分档没否决时不给 DEC.veto', !allowedIds({ ...A, decision: { ...D, regime: { ...D.regime, veto: false } } }).has('DEC.veto'));
  // 大盘折扣：只有真被折扣时才放行 DEC.sizeWhy；折扣为 1 或没有分档时一律不给
  {
    const SZ = { riskBudgetPct: 1, riskPct: 4.85, maxPositionPct: 15.5, basePositionPct: 20.6, regimeScale: 0.75, regimeRatio: 0.75, regimeCapped: false, regimeN: 17, regimeLabel: '大盘弱档' };
    const withDisc = { ...A4, decision: { ...D, sizing: SZ } };
    check('有折扣时放行 DEC.sizeWhy', allowedIds(withDisc).has('DEC.sizeWhy'));
    const lb = idLabels(withDisc).get('DEC.sizeWhy') ?? '';
    check('折扣标签写明比例、样本数、折后与折前', /0\.75 倍/.test(lb) && /17 次/.test(lb) && /15\.5%/.test(lb) && /20\.6%/.test(lb), lb);
    const capped = idLabels({ ...A4, decision: { ...D, sizing: { ...SZ, regimeScale: 0.5, regimeRatio: 0.09, regimeCapped: true, maxPositionPct: 8, basePositionPct: 16 } } }).get('DEC.sizeWhy') ?? '';
    check('撞下限时标签报实测比例与折后折前', /0\.09 倍/.test(capped) && /原 16%/.test(capped), capped);
    check('折扣为 1 时不放行 DEC.sizeWhy',
      !allowedIds({ ...A4, decision: { ...D, sizing: { ...SZ, regimeScale: 1, maxPositionPct: 20.6 } } }).has('DEC.sizeWhy'));
    check('没有 sizing 字段时不放行（老快照兼容）',
      !allowedIds({ ...A4, decision: { ...D, sizing: { riskBudgetPct: 1, riskPct: 4.59, maxPositionPct: 21.8 } } }).has('DEC.sizeWhy'));
    check('提示词写明折扣是「可以买但仓要小」，不许说成「别买」',
      SYSTEM_PROMPT.includes('DEC.sizeWhy') && SYSTEM_PROMPT.includes('可以买，但仓要小'));
  }
  check('没有决策数据时这些编号一个都不放行', !allowedIds(A).has('DEC.ev') && !allowedIds(A).has('SC.up'));

  // 一致预期：拿到目标价才放行，且标签必须说清「会不会改结论」
  {
    const C = { gapPct: -8.5, basis: 'recent', target: 10.93, n: 29, latestDate: '2026-10-12', ageDays: 10, stale: false, usable: true };
    const A7 = { ...A4, decision: { ...D, consensus: C } };
    check('有一致预期时放行 DEC.consensus', allowedIds(A7).has('DEC.consensus'));
    const lb = idLabels(A7).get('DEC.consensus') ?? '';
    check('标签写明基准与家数', /最近一次预期/.test(lb) && /29 家/.test(lb), lb.slice(0, 50));
    check('负向时说明「降成试仓、不否决」', /降成试仓/.test(lb) && /不否决/.test(lb), lb);
    const C2 = { ...C, gapPct: 36 };
    const lb2 = idLabels({ ...A4, decision: { ...D, consensus: C2 } }).get('DEC.consensus') ?? '';
    check('正向时明说「不改结论」', /不改结论/.test(lb2), lb2.slice(40, 100));
    check('humanize 能把它换掉', !/DEC\.consensus/.test(humanize('看 DEC.consensus', idLabels(A7))), humanize('看 DEC.consensus', idLabels(A7)).slice(0, 40));
    check('没有一致预期时不放行', !allowedIds(A4).has('DEC.consensus'));
    check('提示词要求正向不许说成加仓理由', SYSTEM_PROMPT.includes('DEC.consensus') && SYSTEM_PROMPT.includes('不许说成加仓或买入理由'));
    check('提示词要求修订与差距分开说', SYSTEM_PROMPT.includes('DEC.revision') && SYSTEM_PROMPT.includes('别把修订和差距混成一句'));
  }

  // 「最大的风险在哪」那一问必须与两道门一致 —— 同一屏不许一个说有事、一个说没事
  {
    const mkAdv = (riskVerdict) => JSON.stringify({
      summary: '先别动手', why: [], observations: [], glossary: {},
      advice: [
        { q: 'buy', verdict: '等一下', text: '先等' },
        { q: 'add', verdict: '等一下', text: '先等' },
        { q: 'sell', verdict: '继续拿', text: '拿着' },
        { q: 'hold', verdict: '几天', text: '几天' },
        { q: 'risk', verdict: riskVerdict, text: '风险说明' },
      ],
    });
    const riskOf = (out) => out.narration?.advice?.find((a) => a.q === 'risk')?.verdict;
    const v = (opts, verdict = '没有明显风险') => validateNarration(mkAdv(verdict), new Set(), { stance: { side: 'wait' }, ...opts });
    check('公告硬风险时，风险那问被改成「公告面」', riskOf(v({ riskVeto: true })) === '公告面', riskOf(v({ riskVeto: true })));
    check('财务硬伤时，风险那问被改成「财务面」', riskOf(v({ financeBlock: true })) === '财务面', riskOf(v({ financeBlock: true })));
    check('两者都有时以更急的公告为准', riskOf(v({ riskVeto: true, financeBlock: true })) === '公告面');
    check('两道门都没触发时保留模型自己的判断', riskOf(v({})) === '没有明显风险' && riskOf(v({}, '资金面')) === '资金面');
    check('被改时计入「被下调」', v({ riskVeto: true }).downgraded >= 1, String(v({ riskVeto: true }).downgraded));
    check('词表里确实有「财务面」', ADVICE_VERDICT.risk.includes('财务面'));
    check('提示词把这一问与两道门绑在一起', SYSTEM_PROMPT.includes('公告面') && SYSTEM_PROMPT.includes('财务面')
      && SYSTEM_PROMPT.includes('29j'));
    check('提示词骨架里 risk 的枚举也带上了财务面', buildPrompt('表').includes('财务面'));
  }

  // 财务否决：编号放行、标签带硬伤条数与原文、提示词三条纪律
  {
    const F = { verdict: '不行', hard: 2, hits: [{ code: 'z', id: 'BUY.z', text: '破产风险分数 0.74，低于一点八一属高风险区' }] };
    const A8 = { ...A4, decision: { ...D, finance: F } };
    check('有财务否决时放行 DEC.financeBlock', allowedIds(A8).has('DEC.financeBlock'));
    const lb = idLabels(A8).get('DEC.financeBlock') ?? '';
    check('标签写明几条硬伤与具体那条', /2 条报表硬伤/.test(lb) && /破产风险分数/.test(lb), lb.slice(0, 50));
    check('标签写明只压买与加、不压卖', /不是价格/.test(lb) && /仍看止损与赔率/.test(lb), lb.slice(50, 110));
    check('humanize 能把它换掉', !/DEC\.financeBlock/.test(humanize('见 DEC.financeBlock', idLabels(A8))));
    check('没有财务否决时不放行', !allowedIds(A4).has('DEC.financeBlock'));
    check('提示词要求不许说成「这票不会涨」', SYSTEM_PROMPT.includes('DEC.financeBlock') && SYSTEM_PROMPT.includes('硬伤说的是生意'));
  }

  // 改口条件：一屏一条，编号放行，标签带价与动作
  {
    const INV = { kind: 'price', price: 7.69, id: 'K.stop', dir: '下', becomes: '不建仓', why: '收盘跌破 7.69 元，这套赔率的前提就不成立' };
    const A10 = { ...A4, invalidation: INV, decision: { ...D, stance: { side: 'build', key: 'build' } } };
    check('有改口条件时放行 INV.line', allowedIds(A10).has('INV.line'));
    const lb = idLabels(A10).get('INV.line') ?? '';
    check('标签带方向、价位与改成什么动作', /跌破 7\.69 元/.test(lb) && /不建仓/.test(lb), lb.slice(0, 60));
    // 标签改成「方向 + 价 + 改成什么动作」之后，那句理由留在事实表里（INV.line 那一行）；
// 这里断言的是它在正文里能独立成句：有方向、有价、有动作
check('标签带方向、价位与改成的动作', /改做「/.test(lb) && /元/.test(lb), lb);
    // 真跑宿主时发现的：标签自己会嵌编号（K.stop 的标签里写着「S.lo20 再减一个 ATR 缓冲」），
  // 单轮替换只换外层，里层那个编号会原样出现在正文里 —— 286 段里有 15 段这样。
  {
    const L = new Map([['K.stop', '128.88 元 · 止损位（S.lo20 再减一个 ATR 缓冲）'], ['S.lo20', '135.9 元 · 近二十日最低价']]);
    const out = humanize('跌破 K.stop 就作废', L);
    {
    // 真跑宿主时 30% 的段落带一个没关上的「（」，模型一路写下去忘了关。
    // 修法是删掉那个没关上的，而不是往段尾补一个「）」。
    const L2 = new Map([['S.lo20', '135.9 元 · 近二十日最低价']]);
    const bad = '先到上方的机会 21.2%（区间 16% 到 27% 是历史上同一距离被先碰到的频率。';
    const fixed = fixParens(bad);
    check('括号不配对时去掉没关上的那个', !/[（(]/.test(fixed) && fixed.includes('21.2%'), fixed);
    const stray = '这一档没有（样本够）多出来的）括号';
    check('多出来的右括号也去掉', fixParens(stray) === '这一档没有（样本够）多出来的括号', fixParens(stray));
    check('本来就配平的不动', fixParens('好（样本 5 次）') === '好（样本 5 次）');
  }
  {
    // 真跑宿主（重启后）抓到的两处：
    // ① 标签「1363.35 元 · 买回触发价（收盘站上这条且放量；R.hi60）」在括号内的「；」被切开，
    //    留下半个括号，修完变「买回触发价收盘站上这条且放量」；
    // ② 模型写「收盘跌破 K.entry」，标签本身以「跌破」开头，替换后「跌破 跌破」。
    const L3 = new Map([
      ['K.entry', '1363.35 元 · 买回触发价（收盘站上这条且放量；R.hi60）'],
      ['R.hi60', '1363.35 元 · 近六十个交易日的最高价'],
      ['K.stop', '44.43 元 · 止损位'],
    ]);
    const out3 = humanize('收盘跌破 K.entry 就减，跌破 K.stop 就清', L3);
    check('括注里嵌编号时整段去掉，不留半句', !out3.includes('收盘站上这条且放量') && !out3.includes('（'), out3);
    check('不会出现「跌破 跌破」', !/跌破\s*跌破/.test(out3), out3);
  }
  // 现在的口径：嵌着编号的括注整段去掉（而不是再把里层编号换成短句），
  // 所以这里断言「编号不漏、括注不留、价格还在」
  // 用户最初的抱怨之一是「分析没参考大盘」。原来大盘只以「弱档/中性档」这种历史分档出现,
  // 今天涨跌多少、本票相对强弱一个数字都没进正文 —— 那三个编号算了却从没被引用过。
  check('提示词要求把今天的大盘三个数写进正文',
    SYSTEM_PROMPT.includes('MKT.chg') && SYSTEM_PROMPT.includes('MKT.rs20') && /没参考大盘/.test(SYSTEM_PROMPT),
    (SYSTEM_PROMPT.match(/MKT\.(chg|pos60|rs20)/g) ?? []).join(','));
  // 这两条写在 OUTPUT_SHAPE 里（按字段要求的形状），所以要拿拼好的提示词断言
  const pr = buildPrompt('【事实表】占位', { ids: new Set(['MKT.chg', 'MKT.rs20']) });
  check('五问的风险那一问要求引大盘的数', /写「趋势面」时必须引 MKT\.chg/.test(pr));
  check('理由里要求分档与今天的数都要有', /分档（MS 组）与今天的数/.test(pr));
  {
    // 真跑宿主抓到的：模型写「上证当天 MKT.chg 是跌的」，而标签是「上证指数当天 -1.20%」，
    // 替换后主语重复成「上证当天 上证指数当天 -1.20% 是跌的」。
    // 处置：这三个标签只给纯数值，主语由模型自己写。
    const A13 = {
      ...A4,
      mkt: { chgPct: -1.2, pos60: 9.5, rs20: 7.79 },
    };
    const lb13 = idLabels(A13);
    const chg = String(lb13.get('MKT.chg') ?? '');
    const pos = String(lb13.get('MKT.pos60') ?? '');
    const rs = String(lb13.get('MKT.rs20') ?? '');
    check('大盘三个数是纯数值，不带主语', chg === '-1.20%' && pos === '9.5%' && rs === '跑赢 7.79 个百分点', `${chg} / ${pos} / ${rs}`);
    const out13 = humanize('上证当天 MKT.chg 是跌的，指数只剩 MKT.pos60 的位置', lb13);
    check('嵌进句子不再重复主语', /上证当天 -1\.20% 是跌的/.test(out13) && !out13.includes('上证指数当天'), out13);
  }
  // 161 节记下的事:模型引用了编号之后又用自己的话把同一件事说一遍(「没有触发价 —— 这次就是没优势,不用盯」)。
  // 替换层修不了,只能在提示词里禁:允许追加信息,不允许复述。
  // ID_RULE 只在「有编号可引」时附加，所以要拿拼好的提示词断言
  const pr2 = buildPrompt('【事实表】占位', { ids: new Set(['K.entry']) });
  {
    // 模型写「收盘跌破 INV.line」，替换前的正文以「跌破 」结尾（带空格）；
    // 只判 $ 会漏掉，于是「跌破 跌破」照样出现。
    const L4 = new Map([['INV.line', '跌破 76.28 元 → 改做「不建仓」']]);
    const out4 = humanize('收盘跌破 INV.line，即改口。', L4);
    {
    // 真跑宿主抓到的：「本票近二十日却是跑赢的，跑赢 14.49 个百分点」
    const L5 = new Map([['MKT.rs20', '跑赢 7.79 个百分点']]);
    const out5 = humanize('本票近二十日反而是跑赢的，MKT.rs20', L5);
    check('「跑赢的，」也要去重', !/跑赢的，\s*跑赢/.test(out5), out5);
  }
  {
    // 有些标签自带括号（样本太少，给不出方向（判不了）），模型又放进自己的括注里，
    // 于是「（…（判不了））」套了两层。真跑宿主 54 段里 3 处。
    const L6 = new Map([['CL.edge', '样本太少，给不出方向（判不了）']]);
    const out6 = humanize('形态那一格没方向（CL.edge）', L6);
    const flat6 = flattenParens(out6);
    const fixed6 = fixParens(flat6);
    {
    // 真跑 hold 那档抓到的：模型写「收盘不破 INV.line」，标签是「跌破 …」,
    // 替换完成了「收盘不破 跌破 76.28 元」—— 意思还反了。
    const L7 = new Map([['INV.line', '跌破 76.28 元 → 改做「离场」']]);
    const out7 = humanize('收盘不破 INV.line 就不用动', L7);
    check('否定式不再把动词塞回去', !/不破\s*跌破/.test(out7), out7);
  }
  check('括号套两层要压平', !/[（(][^）)]*[（(]/.test(fixed6) && (fixed6.match(/（/g) ?? []).length === (fixed6.match(/）/g) ?? []).length, fixed6);
    check('只有一层括号时不动', flattenParens('跌到 76 元（ATR 兜底）') === '跌到 76 元（ATR 兜底）');
  }
  check('动词后面有空格也要去重', !/跌破\s+跌破/.test(out4), out4);
  }
  // 真跑 exit 那档抓到的：同一段里「站上 51.94 才失效」与「47.94 是这个结论的失效点」并排，
  // 读者会以为有两个失效点。下方叫纪律线、上方叫改口线。
  // 真跑 hold/trim/exit 三只时，buy 与 add 都在讲「等价格、等量」，读者拿到的还是同一个含糊的「等」。
  // 分工写进规则：buy 只答「现价开新仓值不值」，add 只答「已有仓补不补、卡哪条门槛」。
  check('buy 与 add 各答一半（规则）',
    SYSTEM_PROMPT.includes('只回答「以今天的价开新仓值不值」') && SYSTEM_PROMPT.includes('只回答「已有仓要不要补'));
  check('两问不许把同一个理由说两遍', SYSTEM_PROMPT.includes('都不许把同一个理由说两遍'));
  check('字段形状里也写了分工', pr.includes('只答「以今天的价开新仓值不值」') && pr.includes('只答「已有仓要不要补'));
  // 真跑抓到的：「按 这三个百分比是历史上同样距离被先碰到的频率 的读法只能当上限看」——
  // 整句标签被塞进「按 X 的读法」这种结构，替换后语法散了。
  check('编号不许当从句主干', SYSTEM_PROMPT.includes('编号不能当从句的「主干」用') && SYSTEM_PROMPT.includes('不要**用编号去修饰后面那个名词'));
  check('纪律线与改口线要分开叫', /叫「纪律线」或「止损线」/.test(SYSTEM_PROMPT) && /叫「改口线」/.test(SYSTEM_PROMPT));
  check('说缺哪一节要点名，且不和三档持有期并列', /缺【持有期研究】（只在低位或高位档印）/.test(SYSTEM_PROMPT));
  check('提示词禁止把编号摞在括号里当注脚', pr2.includes('不要把编号摞在括号里当注脚'));
  check('提示词禁止引用后再复述',
    pr2.includes('不许再用白话说同一件事') && pr2.includes('不允许复述'),
    'ID_RULE 里那两条');
  check('标签里嵌着别的编号时也能换干净', !/\b[A-Z][A-Z0-9]*\.[A-Za-z0-9]+\b/.test(out) && /128\.88 元/.test(out) && !out.includes('（'), out);
  }
  check('humanize 能把它换掉', !/INV\.line/.test(humanize('看 INV.line', idLabels(A10))));
    check('没有改口条件时不放行', !allowedIds(A4).has('INV.line'));
    check('提示词要求只说一条、不许当观察项', SYSTEM_PROMPT.includes('INV.line') && SYSTEM_PROMPT.includes('不许再加第二个条件'));
  }

  // 十次结果：编号放行、标签带次数与假设
  {
    const O = outcomeStats({ tree: { pUp: 50.2, pDown: 33.7, pFlat: 16.1 }, sizing: { riskBudgetPct: 1 }, ratio: 0.78, evPoint: 0.03, side: "build" });
    const A11 = { ...A4, outcome: O, decision: { ...D, stance: { side: "build", key: "build" } } };
    check("有十次结果时放行 OC.ten", allowedIds(A11).has("OC.ten"));
    const lb2 = idLabels(A11).get("OC.ten") ?? "";
    check("标签写出赚几次、亏几次", /5 次赚/.test(lb2) && /3 次亏/.test(lb2), lb2.slice(0, 40));
    check("标签带上「不是十只票」这句假设", /不是十只票/.test(lb2), lb2.slice(-60));
    check("没有十次结果时不放行", !allowedIds(A4).has("OC.ten"));
    check("提示词禁止自己乘胜率", SYSTEM_PROMPT.includes("OC.ten") && SYSTEM_PROMPT.includes("不许自己拿胜率乘一遍"));
  }

  // 四种做法：编号放行、标签带三个数、提示词禁止自己乘股数
  {
    const table = compareOptions({
      close: 8.05, shares: 1000, up: 8.35, down: 7.69,
      tree: { pUp: 50.2, pDown: 33.7, pFlat: 16.1 },
    });
    const A12 = { ...A4, options: table, decision: { ...D, stance: { side: "hold", key: "hold" } } };
    const ids12 = allowedIds(A12);
    check('四种做法各自放行（OP.hold / OP.add / OP.trim / OP.exit）',
      ['hold', 'add', 'trim', 'exit'].every((k3) => ids12.has('OP.' + k3)));
    const lb3 = idLabels(A12).get("OP.add") ?? "";
    // 两边的金额在事实表里逐项印着（OP 那几行），标签只留「期望 + 股数」；
    // 一行标签 113 字时，模型把它嵌进句子中间读不通
    check('标签带期望与股数', /期望 -?\d/.test(lb3) && /\d+ 股/.test(lb3), lb3);
    check("没有对比表时不放行 OP.*", ![...allowedIds(A4)].some((x) => x.startsWith("OP.")));
    check("提示词禁止自己拿股数再乘一遍", SYSTEM_PROMPT.includes("OP.hold") && SYSTEM_PROMPT.includes("不许自己拿股数再乘一遍"));
  }

  // 总起句：四个编号放行，标签与事实表逐字一致
  {
    const b = briefing({
      code: "sz002739", name: "测试股", position: { held: false },
      decision: { ...D, stance: { side: "wait", key: "wait-ev" }, ev: { point: -0.01 }, ratio: 0.89, regime: { label: "大盘弱档" } },
      invalidation: { kind: "none", price: null, becomes: "不建仓（不是等信号）", why: "期望只有 -0.01 R" },
      outcome: null, options: null,
    });
    const A13 = { ...A4, brief: b };
    check("总起句的编号都放行", b.lines.every((x) => allowedIds(A13).has(x.id)), b.lines.map((x) => x.id).join(","));
    check("放行的标签与事实表那句一致", b.lines.every((x) => idLabels(A13).get(x.id) === x.text));
    check("没有总起句时不放行 BR.*", ![...allowedIds(A4)].some((x) => x.startsWith("BR.")));
    check("提示词要求按编号引用总起句", SYSTEM_PROMPT.includes("BR.do") && SYSTEM_PROMPT.includes("不许自己另写一句摘要"));
  }

  // 支持与反对：七条编号放行，标签带「支持 / 反对 / 判不了」
  {
    const bb = {
      items: [
        { key: "BB.edge", side: "bull", state: "ok", text: "形态有正边缘" },
        { key: "BB.ev", side: "bear", state: "ok", text: "期望 -0.01 R，不是正的" },
        { key: "BB.risk", side: "none", state: "unk", text: "没查公告，不等于没有" },
      ],
      bull: 1, bear: 1, unknown: 1,
    };
    const A14 = { ...A4, balance: bb };
    const ids14 = allowedIds(A14);
    check("账本的编号都放行", bb.items.every((x) => ids14.has(x.key)), bb.items.map((x) => x.key).join(","));
    const lb4 = idLabels(A14);
    check("标签写清这一条站哪边", /（支持）$/.test(lb4.get("BB.edge") ?? '') && /（反对）$/.test(lb4.get("BB.ev") ?? ''), lb4.get("BB.ev"));
    check("判不了的那条也照实标", /（判不了）$/.test(lb4.get("BB.risk") ?? ''), lb4.get("BB.risk"));
    check("没有账本时不放行 BB.*", ![...allowedIds(A4)].some((x) => x.startsWith("BB.")));
    check("提示词禁止只挑支持的那几条讲", SYSTEM_PROMPT.includes("BB.edge") && SYSTEM_PROMPT.includes("不许只挑支持那几条讲"));
  }

  // 持有体验：三个编号放行，标签就是那段话
  {
    const pain = { items: [
      { key: "PN.stop", text: "按纪律走的那一天：每股亏 0.36 元", money: 359.84 },
      { key: "PN.worse", text: "不止损的话：最深到 -13.55%", money: 1090.77 },
      { key: "PN.time", text: "到上方中位 2 天", money: null },
    ] };
    const A15 = { ...A4, pain };
    check("持有体验的编号都放行", pain.items.every((x) => allowedIds(A15).has(x.key)));
    check("标签与事实表那句一致", pain.items.every((x) => idLabels(A15).get(x.key) === x.text));
    check("没有这一段时不放行 PN.*", ![...allowedIds(A4)].some((x) => x.startsWith("PN.")));
    check("提示词要求注明「从今天算」", SYSTEM_PROMPT.includes("PN.stop") && SYSTEM_PROMPT.includes("从今天算"));
  }

  // 等的代价：三个编号放行，标签就是那段话
  {
    const waiting = { items: [
      { key: "WT.dear", text: "等到 8.35 才买，等于比今天贵 3.86%" },
      { key: "WT.miss", text: "有 50.2% 的样本先往上走" },
      { key: "WT.flat", text: "还有 16.1% 的样本到期末两边都没碰" },
    ] };
    const A16 = { ...A4, waiting };
    check("等的代价编号都放行", waiting.items.every((x) => allowedIds(A16).has(x.key)));
    check("标签与事实表那句一致", waiting.items.every((x) => idLabels(A16).get(x.key) === x.text));
    check("没有这一段时不放行 WT.*", ![...allowedIds(A4)].some((x) => x.startsWith("WT.")));
    check("提示词要求成本与条件一起说", SYSTEM_PROMPT.includes("WT.dear") && SYSTEM_PROMPT.includes("不许只讲成本"));
  }

  // 弱档分层：成立才放行，标签带「只观察」
  {
    const okTree = { horizon: 10, pUp: 40, pDown: 40, pFlat: 20, ok: true, byWeakRs: {
      strong: { n: 14, pUp: 61.5, meanR: 0.42, ok: true },
      weak: { n: 11, pUp: 33.2, meanR: -0.51, ok: true } } };
    const thinTree = { ...okTree, byWeakRs: { strong: { n: 3, ok: false }, weak: { n: 2, ok: false } } };
    const A17 = { ...A4, decision: { ...A4.decision, trees: [okTree], primaryHorizon: 10 } };
    check("弱档分层成立时放行两个编号", allowedIds(A17).has("RG.ws") && allowedIds(A17).has("RG.ww"));
    check("标签写出「相对大盘强」与次数", /相对大盘强的 14 次/.test(idLabels(A17).get("RG.ws")), idLabels(A17).get("RG.ws"));
    const A18 = { ...A4, decision: { ...A4.decision, trees: [thinTree], primaryHorizon: 10 } };
    check("样本不足时不放行", !allowedIds(A18).has("RG.ws") && !allowedIds(A18).has("RG.ww"));
    check("提示词写明只观察不许据此改动作", SYSTEM_PROMPT.includes("RG.ws") && SYSTEM_PROMPT.includes("只观察、不参与动作"));
  }

  // 止损被 ATR 封顶后编号会换成 K.stopCap：不放行的话界面上就是这五个字母
  {
    const capped = { ...A4, decision: { ...A4.decision, down: { id: "K.stopCap", price: 20.57, synthetic: false } } };
    check("封顶后的止损编号也放行", allowedIds(capped).has("K.stopCap"), [...allowedIds(capped)].filter((x) => x.startsWith("K.")).join(","));
    check("标签带上「下方边界」与价格", /20\.57 元 · 下方边界/.test(idLabels(capped).get("K.stopCap") ?? ""), idLabels(capped).get("K.stopCap"));
    check("没封顶时不凭空放行 K.stopCap", !allowedIds(A4).has("K.stopCap"));
  }

  // 付费台账：编号放行、标签分清改了/参照、提示词三条纪律
  {
    const L1 = { changed: [{ key: 'finance', label: '财务体检', effect: 'veto', text: '2 条报表硬伤 → 不买、不加仓' }], observe: ['资金流', '估值分位'], absent: [] };
    const A9 = { ...A4, ledger: L1 };
    check('有台账时放行 PD.ledger', allowedIds(A9).has('PD.ledger'));
    const lb = idLabels(A9).get('PD.ledger') ?? '';
    check('标签点名改了哪一项、怎么改的', /财务体检/.test(lb) && /2 条报表硬伤/.test(lb), lb.slice(0, 60));
    check('标签把「只做参照」的项数说清', /2 项只做参照/.test(lb), lb.slice(60, 120));
    check('humanize 能把它换掉', !/PD\.ledger/.test(humanize('见 PD.ledger', idLabels(A9))));
    check('没有台账时不放行', !allowedIds(A4).has('PD.ledger'));
    const lbNo = idLabels({ ...A4, ledger: { changed: [], observe: ['资金流'], absent: [] } }).get('PD.ledger') ?? '';
    check('没改动作时标签说「没有改变动作」而不是「没用上」', /没有改变动作/.test(lbNo) && !/没用上/.test(lbNo), lbNo.slice(0, 50));
    check('提示词要求把「有数据」和「支持买入」分开', SYSTEM_PROMPT.includes('PD.ledger') && SYSTEM_PROMPT.includes('不许把「有数据」说成「支持买入」'));
  }

  // 三档持有期：不一致时必须点出来，一致时一句话带过
  {
    const HZ = [
      { horizon: 5, ok: true, n: 155, isPrimary: false, ev: { point: -0.06, low: -0.1, high: -0.02, beWin: 52 }, stance: { side: 'wait', key: 'wait-ev' } },
      { horizon: 10, ok: true, n: 77, isPrimary: true, ev: { point: 0.01, low: -0.1, high: 0.2, beWin: 56 }, stance: { side: 'wait', key: 'wait-regime' } },
      { horizon: 20, ok: true, n: 38, isPrimary: false, ev: { point: 0.04, low: -0.1, high: 0.3, beWin: 55 }, stance: { side: 'build-trial', key: 'build-thin' } },
    ];
    const A5 = { ...A4, decision: { ...D, byHorizon: HZ } };
    check('三档都算出来时放行 DEC.byHz', allowedIds(A5).has('DEC.byHz'));
    const lb = idLabels(A5).get('DEC.byHz') ?? '';
    check('标签说清不一致并点出默认档', /三档结论不一致/.test(lb) && /10 日档等（默认）/.test(lb), lb);
    check('标签给出三档各自的结论词', /5 日档等/.test(lb) && /20 日档小仓试/.test(lb), lb);
    const same = idLabels({ ...A4, decision: { ...D, byHorizon: HZ.map((h) => ({ ...h, stance: { side: 'wait', key: 'wait-ev' } })) } }).get('DEC.byHz') ?? '';
    check('一致时说「一致」且不解释频率', /三档结论一致/.test(same) && !/频率/.test(same), same);
    check('只有一档算出来时不放行',
      !allowedIds({ ...A4, decision: { ...D, byHorizon: [HZ[1]] } }).has('DEC.byHz'));
    check('没有 byHorizon 时不放行（老快照兼容）', !allowedIds(A4).has('DEC.byHz'));
    check('提示词要求三档不一致必须说出来',
      SYSTEM_PROMPT.includes('DEC.byHz') && SYSTEM_PROMPT.includes('三档不一致时必须把不一致说出来'));
  }

  // 事件否决：只有真被公告挡住时才放行，且必须能被替换成「值 + 含义」
  {
    const RISK = { veto: true, days: 30, items: [{ date: '2026-10-08', risk: '监管处罚-立案调查', title: 'x', ageDays: 14 }] };
    const A6 = { ...A4, decision: { ...D, risk: RISK } };
    check('有事故事件时放行 DEC.riskVeto', allowedIds(A6).has('DEC.riskVeto'));
    const lb = idLabels(A6).get('DEC.riskVeto') ?? '';
    check('标签写明哪一条、几天前', /2026-10-08/.test(lb) && /立案调查/.test(lb) && /14 天前/.test(lb), lb.slice(0, 60));
    check('标签写明规则与「只压加不压减」', /30 天/.test(lb) && /要不要减仍看止损与赔率/.test(lb), lb.slice(0, 90));
    check('humanize 能把它换掉，不留原始编号', !/DEC\.riskVeto/.test(humanize('看这个 DEC.riskVeto 吧', idLabels(A6))), humanize('看这个 DEC.riskVeto 吧', idLabels(A6)));
    check('没有事故事件时不放行', !allowedIds(A4).has('DEC.riskVeto'));
    check('提示词要求说清「事情不是价格」', SYSTEM_PROMPT.includes('DEC.riskVeto') && SYSTEM_PROMPT.includes('只压「加」不压「减」'));
  }

  const lbl = idLabels(A4);
  check('DEC.action 渲染成带引号的动作词', lbl.get('DEC.action') === '「暂时不动手」', lbl.get('DEC.action'));
  check('DEC.ev 渲染成「期望几 R，区间多少」', /期望 .*个风险单位（.*~/ .test(lbl.get('DEC.ev') ?? ''), lbl.get('DEC.ev'));
  check('SC.up 的标签带样本量与区间', /样本 77 次/.test(lbl.get('SC.up') ?? '') && /38% 到 60%/.test(lbl.get('SC.up') ?? ''),
    lbl.get('SC.up'));
  check('W.stop 渲染成价位', lbl.get('W.stop') === '7.69 元', lbl.get('W.stop'));
  check('SC.downWorse 的标签把「省下的」与「砍在地板上」一起说清',
    /止损价下方 2\.9%/.test(lbl.get('SC.downWorse') ?? '') && /11% 砍完又收回/.test(lbl.get('SC.downWorse') ?? ''),
    lbl.get('SC.downWorse'));
  // 止损已跌破时决策层改用 ATR 兜的临时尺度：标签必须自报家门，
  // 否则「DEC.down 7.65 元，跌破就走」会和【我的持仓】的「已跌破止损位」打架
  const lblSyn = idLabels({ ...A4, decision: { ...D, down: { ...D.down, id: 'D.atr', price: 7.65, synthetic: true, pct: 4.85, distPct: -4.85 } } });
  check('临时尺度的 DEC.down 标签写清「不是你原本的止损位」',
    /兜底/.test(lblSyn.get('DEC.down') ?? '') && /不是你原本的止损位/.test(lblSyn.get('DEC.down') ?? '')
    && !/跌破就走/.test(lblSyn.get('DEC.down') ?? ''),
    lblSyn.get('DEC.down'));
  check('真止损时 DEC.down 标明这是下方止损', /下方止损/.test(lbl.get('DEC.down') ?? ''), lbl.get('DEC.down'));

  // 两条走法的正文能写出编号且不触发裸数字
  check('走法正文可以只写编号', checkText('先到 SC.up 的机会有 SC.up', ids4).ok);
  check('走法正文里编一个 SC.mid 会被拦', checkText('先到 SC.mid 的机会更大', ids4).badIds.includes('SC.mid'));
}

// ------------------------------------------------ 今日决策：结论段与三条走法
{
  const base = {
    summary: '先别动手',
    decision: { text: '这个位置赔率不够，先看着' },
    paths: [
      { sc: 'down', text: '先去下沿就止损离场' },
      { sc: 'up', text: '先到上沿就减一半' },
      { sc: 'flat', text: '都没碰就拿着不动' },
    ],
  };
  const r = validateNarration(JSON.stringify(base), ids);
  check('结论段原样保留', r.narration?.decision?.text === '这个位置赔率不够，先看着', JSON.stringify(r.narration?.decision));
  check('三条走法按「上/下/平」固定顺序排', (r.narration?.paths ?? []).map((p) => p.sc).join(',') === 'up,down,flat',
    (r.narration?.paths ?? []).map((p) => p.sc).join(','));
  check('结论段与走法都不算「丢弃」', r.dropped === 0, String(r.dropped));

  // summary 允许带一个编号：这是「文案太局限」的正解 —— 让结论落到价上，数字仍由程序说
  const withId = validateNarration(JSON.stringify({ ...base, summary: '先不动手，跌到 S.lo20 再看' }), ids);
  check('summary 里的编号被保留', withId.narration?.summary === '先不动手，跌到 S.lo20 再看', JSON.stringify(withId.narration?.summary));
  const shown = humanize(withId.narration?.summary ?? '', new Map([['S.lo20', '7.95 元 · 二十期最低']]));
  check('编号在显示前被换成一个真实数值', /\d/.test(shown) && !/S\.lo20/.test(shown), shown);
  const withDigit = validateNarration(JSON.stringify({ ...base, summary: '站上 8.35 才买' }), ids);
  check('summary 里直接写数字仍然被拒（数字只能由程序给）', !withDigit.narration?.summary, JSON.stringify(withDigit.narration?.summary));
  const bad = { ...base, paths: [...base.paths, { sc: 'sideways', text: '横盘' }] };
  const r2 = validateNarration(JSON.stringify(bad), ids);
  check('不认识的走法键被丢掉，其余照常', r2.narration.paths.length === 3 && r2.dropped === 1,
    `${r2.narration.paths.length}/${r2.dropped}`);

  const dup = { ...base, paths: [...base.paths, { sc: 'up', text: '重复的一条' }] };
  check('重复的走法键只留第一条', validateNarration(JSON.stringify(dup), ids).narration.paths.filter((p) => p.sc === 'up').length === 1);

  const noText = { ...base, decision: { text: 123 } };
  const r3 = validateNarration(JSON.stringify(noText), ids);
  check('结论段类型不对时置空，且不额外记一次丢弃', r3.narration.decision === null && r3.dropped === 0,
    `${JSON.stringify(r3.narration.decision)}/${r3.dropped}`);

  check('老格式（没有结论段与走法）仍然通过', (() => {
    const r4 = validateNarration(JSON.stringify({ summary: '只有摘要' }), ids);
    return r4.narration !== null && r4.narration.decision === null && r4.narration.paths.length === 0;
  })());
}

// ------------------------------------------------ 五问与程序结论对齐
// 以前只拦财务层那一侧；技术面的结论由模型自己拿主意，拦不住。
// 现在结论由 decision.js 算出，buy / add / sell 三问都要压回与它一致的范围内。
{
  const mk = (q, verdict) => ({ summary: 'x', advice: [{ q, verdict, text: '依据' }] });
  const buyWith = (side, verdict) => validateNarration(JSON.stringify(mk('buy', verdict)), ids, { stance: { side } })
    .narration.advice[0].verdict;

  check('动作是「等」时，buy 不许写「可以」', buyWith('wait', '可以') === '等一下', buyWith('wait', '可以'));
  check('动作是「等」时，buy 写「不行」保持不动（更保守是允许的）', buyWith('wait', '不行') === '不行');
  check('动作是「建仓」时，buy 可以写「可以」', buyWith('build', '可以') === '可以');
  check('动作是「减半」时，buy 只能写「不行」', buyWith('trim', '可以') === '不行', buyWith('trim', '可以'));
  check('不给 stance 时保持原样（兼容旧调用）',
    validateNarration(JSON.stringify(mk('buy', '可以')), ids).narration.advice[0].verdict === '可以');

  const sellWith = (side, verdict) => validateNarration(JSON.stringify(mk('sell', verdict)), ids, { stance: { side } })
    .narration.advice[0].verdict;
  check('动作是「清仓」时，sell 必须写「该卖」', sellWith('exit', '继续拿') === '该卖', sellWith('exit', '继续拿'));
  check('动作是「减半」时，sell 至少要写「分批减」', sellWith('trim', '继续拿') === '分批减');
  check('动作是「持有」时，sell 说「继续拿」不受影响', sellWith('hold', '继续拿') === '继续拿');

  const addWith = (side, verdict) => validateNarration(JSON.stringify(mk('add', verdict)), ids, { stance: { side } })
    .narration.advice[0].verdict;
  check('动作是「等」时，add 不许写「可以」', addWith('wait', '可以') === '等一下');
  check('数据不够不参与压档（它表示没有数据可判）', buyWith('trim', '数据不够') === '数据不够');

  // ---- 词表放宽之后：同档换说法，跨档才被压
  // 用户原话「文案上太局限」：旧词表每个问题只有三个词，每天的答案长得一样
  check('「等回踩」是比「等一下」更具体的等待，动作是「等」时也压成「等一下」',
    buyWith('wait', '等回踩') === '等一下', buyWith('wait', '等回踩'));
  check('「等放量确认」同理', buyWith('wait', '等放量确认') === '等一下');
  check('动作是「小仓试」时，buy 可以写「小仓可以」（程序说可以小仓试，正文不该说等一下）',
    buyWith('build-trial', '小仓可以') === '小仓可以', buyWith('build-trial', '小仓可以'));
  check('动作是「小仓试」时，buy 仍然不许写满仓的「可以」',
    buyWith('build-trial', '可以') === '小仓可以', buyWith('build-trial', '可以'));
  check('动作是「建仓」时，buy 说「小仓可以」保持不动（更保守是允许的）',
    buyWith('build', '小仓可以') === '小仓可以');
  check('财务层「不行」时，add 写「小仓可以」也要压回「等一下」',
    validateNarration(JSON.stringify(mk('add', '小仓可以')), ids, { buyGate: '不行' }).narration.advice[0].verdict === '等一下',
    validateNarration(JSON.stringify(mk('add', '小仓可以')), ids, { buyGate: '不行' }).narration.advice[0].verdict);
  check('「先减一半」是比「分批减」更具体的减仓：动作是「持有」时不该被压',
    sellWith('hold', '先减一半') === '先减一半', sellWith('hold', '先减一半'));
  check('动作是「减半」时，「先减一半」正好达标，不被压成「分批减」',
    sellWith('trim', '先减一半') === '先减一半', sellWith('trim', '先减一半'));
  check('动作是「清仓」时，「清仓」与「该卖」都在最重一档',
    sellWith('exit', '清仓') === '清仓' && sellWith('exit', '该卖') === '该卖');
  check('「三个月以上」在 hold 这一问可用（对应【持有期研究】的约三个月那一行）',
    validateNarration(JSON.stringify(mk('hold', '三个月以上')), ids).narration.advice[0].verdict === '三个月以上');
  check('词表外的值仍然退回「数据不够」', buyWith('build', '谨慎乐观') === '数据不够');
}

// ------------------------------------------------ 词表 ↔ 档次表的不变式
// 漏一个词，RANK[x] 就是 undefined，上下限会被静默跳过 —— 这是最难发现的一类失效
{
  const RANK_WORDS = ['可以', '小仓可以', '等放量确认', '等回踩', '等一下', '不行'];
  const RANK_SELL_WORDS = ['继续拿', '分批减', '先减一半', '该卖', '清仓'];
  check('buy/add 的每个词都排得出档次（否则压档会被跳过）',
    ADVICE_VERDICT.buy.every((w) => w === '数据不够' || RANK_WORDS.includes(w))
    && ADVICE_VERDICT.add.every((w) => w === '数据不够' || RANK_WORDS.includes(w)),
    ADVICE_VERDICT.buy.join(','));
  check('sell 的每个词都排得出档次', ADVICE_VERDICT.sell.every((w) => w === '数据不够' || RANK_SELL_WORDS.includes(w)),
    ADVICE_VERDICT.sell.join(','));
  check('每问的兜底词都是「数据不够」（模型给词表外的值时退回它）',
    ['buy', 'add', 'sell', 'hold', 'risk'].every((q) => ADVICE_VERDICT[q].at(-1) === '数据不够'));
  check('同一档里至少有两个说法可选（否则「太局限」没解决）',
    ADVICE_VERDICT.buy.filter((w) => w !== '数据不够').length >= 6, String(ADVICE_VERDICT.buy.length));
}

// ------------------------------------------------ 数字规则
{
  // 这条是踩过的坑：编号自带数字（R.ma20、C2.1d、S.atr1），
  // 早期实现直接对原文查数字，把四条合法理由全判成违规
  check('编号里的数字不算违规', checkText('现价在 R.ma20 下方，参照 C2.1d 与 S.atr1', ids).ok);
  check('指标名里的数字不算违规', checkText('MA20 与 ATR14 都朝下', ids).ok);
  check('裸价格算违规', !checkText('现价大概 10.90 元', ids).ok);
  check('百分比算违规', !checkText('涨了 2.5%', ids).ok);
  check('裸数字但仍给出正确编号不算豁免', !checkText('样本 30 例，见 C2.1w.A', ids).ok);
  check('中文数字合法', checkText('样本三十例，量能偏低', ids).ok);
  check('事实表里没有的编号算违规', !checkText('支撑在 S.lo30', ids).ok,
    JSON.stringify(checkText('支撑在 S.lo30', ids).badIds));
}

// ------------------------------------------------ 输出校验
{
  // 一条完全合规的输出：数字全部藏在编号里
  const good = {
    summary: '缩量回踩没有优势，等信号更清楚',
    why: ['现价在 R.ma20 与 R.ma60 下方，均线空头排列', '今日命中 C2.1d，判定无信号'],
    observations: ['能不能站回 R.ma20 上方'],
    glossary: { 空头排列: '短期均线排在长期均线下面' },
    caveat: '未覆盖财报与资金流',
  };
  const r1 = validateNarration(JSON.stringify(good), ids);
  check('合规输出整条通过', r1.narration && r1.dropped === 0 && !r1.uncheckedNumbers);
  check('why 与 observations 条数保留', r1.narration.why.length === 2 && r1.narration.observations.length === 1);

  // 单条带数字：只丢那一条，其余照常显示 —— 整块消失比少一条理由更糟
  const partly = { ...good, why: [...good.why, '量比只有 0.3，偏低'] };
  const r2 = validateNarration(JSON.stringify(partly), ids);
  check('带数字的那条被丢弃', r2.narration.why.length === 2 && r2.dropped === 1, JSON.stringify(r2.dropped));
  check('含数字时打标给界面', r2.uncheckedNumbers === true);

  // 编造编号：整条丢弃
  const fake = { ...good, why: ['支撑在 S.lo30 一带'] };
  const r3 = validateNarration(JSON.stringify(fake), ids);
  check('编造编号的那条被丢弃', r3.narration.why.length === 0 && r3.dropped === 1);

  // 围栏：模型爱在 JSON 外面套 ```json
  const fenced = '```json\n' + JSON.stringify(good) + '\n```';
  check('代码围栏能被剥掉', validateNarration(fenced, ids).narration !== null);

  check('坏 JSON 判 parseError', validateNarration('{不是 json', ids).parseError === true);
  check('空对象不算成功', validateNarration('{}', ids).narration === null);
  check('字段类型不对按空处理', validateNarration(JSON.stringify({ ...good, why: '一句话' }), ids).narration.why.length === 0);
}

// ------------------------------------------------ 提示词
{
  const p = buildPrompt('【事实表】\n现价 10.90');
  check('提示词带事实表', p.includes('【事实表】'));
  check('提示词带输出骨架', p.includes('"summary"') && p.includes('"glossary"'));
  check('系统提示词禁数字与禁指令', SYSTEM_PROMPT.includes('阿拉伯数字') && SYSTEM_PROMPT.includes('买入'));
}

// ------------------------------------------------ 调用链路
{
  /** 假 llm：记录入参，按给定文本吐块 */
  const mkLlm = (text, { finish = { kind: 'stop' }, usage = { inputTokens: 10, outputTokens: 20 } } = {}) => {
    const seen = {};
    return {
      seen,
      stream(opts) {
        Object.assign(seen, opts);
        return (async function* gen() {
          yield { type: 'text-delta', text };
          yield { type: 'usage', usage };
          yield { type: 'finish', reason: finish };
        })();
      },
    };
  };

  const llm = mkLlm(JSON.stringify({
    summary: '缩量回踩没有优势',
    why: ['现价在 R.ma20 下方'],
    observations: [],
    glossary: {},
    caveat: '未覆盖财报',
  }));
  const r = await narrate({ logDir: NARR_LOG_DIR, llm, provider: 'gy', model: 'm', factsText: '表', ids });
  check('跑通一次调用', r.ok && r.code === 'OK', JSON.stringify(r.code));
  check('用量回传', r.usage.outputTokens === 20);
  check('转出来的 why 保留编号', r.narration.why[0].includes('R.ma20'));
  // 不带 sessionId 是刻意的：这不是某次对话的一部分，写进会话历史是污染
  check('调用没带 sessionId', llm.seen.sessionId === undefined);
  check('调用带了 output 上限', llm.seen.maxTokens > 0, String(llm.seen.maxTokens));
  check('调用消息是 user 文本块', llm.seen.messages[0].role === 'user' && llm.seen.messages[0].content[0].type === 'text');

  const emptyLlm = mkLlm('');
  const r2 = await narrate({ logDir: NARR_LOG_DIR, llm: emptyLlm, provider: 'gy', model: 'm', factsText: '表', ids });
  check('空文本判 EMPTY', !r2.ok && r2.code === 'EMPTY', JSON.stringify(r2.error));

  const errLlm = mkLlm('', { finish: { kind: 'error', failure: { message: '额度用完了' } } });
  const r3 = await narrate({ logDir: NARR_LOG_DIR, llm: errLlm, provider: 'gy', model: 'm', factsText: '表', ids });
  check('流里报错判 LLM_ERROR', !r3.ok && r3.code === 'LLM_ERROR' && r3.error.includes('额度'));

  // 被长度截断：给的是「截断了」而不是「没给出可用内容」。
  // 用户看到后者只会猜「上下文太大了」，真正的原因是思考把输出额度吃光。
  const truncLlm = mkLlm('{"summary":"x"', { finish: { kind: 'max-tokens' }, usage: { inputTokens: 10, outputTokens: 12000 } });
  const rt = await narrate({ logDir: NARR_LOG_DIR, llm: truncLlm, provider: 'gy', model: 'm', factsText: '表', ids });
  check('截断判 TRUNCATED', !rt.ok && rt.code === 'TRUNCATED', String(rt.code));
  check('截断说明里带用量与上限', /12000/.test(String(rt.error)) && /思考/.test(String(rt.error)), String(rt.error));

  // 推理档位要能传下去；不传就不带（宿主默认），不能替模型猜档位名
  const lowLlm = mkLlm(JSON.stringify({ summary: '缩量回踩没有优势', why: [], observations: [], glossary: {}, caveat: '' }));
  await narrate({ logDir: NARR_LOG_DIR, llm: lowLlm, provider: 'gy', model: 'm', factsText: '表', ids, reasoningEffort: 'low' });
  check('reasoningEffort 传到 llm.stream', lowLlm.seen.reasoningEffort === 'low', JSON.stringify(lowLlm.seen.reasoningEffort));
  check('不传档位时不带该字段', llm.seen.reasoningEffort === undefined);
  const highLlm = mkLlm(JSON.stringify({ summary: '缩量回踩没有优势', why: [], observations: [], glossary: {}, caveat: '' }));
  await narrate({ logDir: NARR_LOG_DIR, llm: highLlm, provider: 'gy', model: 'm', factsText: '表', ids, maxTokens: 900 });
  check('maxTokens 可覆盖', highLlm.seen.maxTokens === 900, String(highLlm.seen.maxTokens));

  // 推理档位：用户要求「必须最大思考强度」，只能在 max/xhigh/high 里取，取不到不猜
  {
    const info = (...ids) => ({ reasoning: { efforts: ids.map((id) => ({ id })) } });
    check('最强档优先 max', maxReasoningEffort(info('low', 'high', 'max')) === 'max');
    check('没有 max 时取 high', maxReasoningEffort(info('low', 'high')) === 'high');
    check('只有低档时不硬塞（返回 undefined，交给宿主默认）',
      maxReasoningEffort(info('low', 'off')) === undefined);
    check('模型没有推理档位时返回 undefined', maxReasoningEffort({}) === undefined);
  }

  // 宿主不认这个档位（建流时抛错）：退回默认档重试，不能让解读整块挂掉
  {
    const okBody = JSON.stringify({ summary: '缩量回踩没有优势', why: [], observations: [], glossary: {}, caveat: '' });
    let calls = 0;
    const pickyLlm = {
      stream(opts) {
        calls++;
        if (opts.reasoningEffort) throw new Error('unknown reasoning effort');
        return mkLlm(okBody).stream(opts);
      },
    };
    const rp = await narrate({ logDir: NARR_LOG_DIR, llm: pickyLlm, provider: 'gy', model: 'm', factsText: '表', ids, reasoningEffort: 'low' });
    check('档位不被支持时退回默认档重试', rp.ok === true && calls === 2, `ok=${rp.ok} calls=${calls}`);
  }

  // 超时：流一直不结束，timeoutMs 到点后必须返回而不是挂着。
  // 替身必须自己听 signal —— 真实适配器 abort 时会抛错；一个只会 sleep 的假流
  // 测出的不是「我们超时退出了」，而是「我们陪它睡满了五秒」
  const hangLlm = {
    stream(opts) {
      return (async function* gen() {
        yield { type: 'text-delta', text: '一半' };
        await new Promise((_, rej) => {
          opts.signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true });
        });
      })();
    },
  };
  const t0 = Date.now();
  const r4 = await narrate({ logDir: NARR_LOG_DIR, llm: hangLlm, provider: 'gy', model: 'm', factsText: '表', ids, timeoutMs: 60 });
  check('超时能返回', !r4.ok && r4.code === 'TIMEOUT', JSON.stringify(r4.code));
  check('超时不会挂满 5 秒', Date.now() - t0 < 3000, `${Date.now() - t0}ms`);
}

// ------------------------------------------------ 五问：能不能买的下限由代码压
// 财务层判「不行」时，模型不能写「可以买」。这不是提示词能保证的事 ——
// 模型看到「43 家机构调研」「毛利率同行第一」时几乎一定写「可以」，
// 所以上限必须在校验层强制执行，而且被压过几次要能数出来。
{
  const adviceOf = (buy, add = '等一下') => ({
    summary: '测试',
    why: [],
    observations: [],
    glossary: {},
    caveat: '',
    advice: [
      { q: 'buy', verdict: buy, text: '按报表这一层不成立' },
      { q: 'add', verdict: add, text: '先看已有仓位与成本' },
    ],
  });
  const run = (gate, buy, add) => validateNarration(JSON.stringify(adviceOf(buy, add)), ids, { buyGate: gate });
  const verdictOf = (r, q) => r.narration.advice.find((a) => a.q === q)?.verdict;

  check('财务层说「不行」时，buy 写「可以」被压成「不行」', verdictOf(run('不行', '可以'), 'buy') === '不行');
  check('被压过要能数出来', run('不行', '可以').downgraded === 1, String(run('不行', '可以').downgraded));
  check('财务层说「等一下」时，buy 写「可以」被压成「等一下」', verdictOf(run('等一下', '可以'), 'buy') === '等一下');
  check('财务层说「可以」时，buy 写「等一下」保留（更保守是允许的）',
    verdictOf(run('可以', '等一下'), 'buy') === '等一下' && run('可以', '等一下').downgraded === 0);
  check('财务层说「可以」时，buy 写「不行」也保留', verdictOf(run('可以', '不行'), 'buy') === '不行');
  check('财务层说「数据不够」时不参与比较（它不是「好」也不是「差」）',
    verdictOf(run('数据不够', '可以'), 'buy') === '可以', String(verdictOf(run('数据不够', '可以'), 'buy')));
  check('没传 buyGate 时行为与以前一致', verdictOf(run(undefined, '可以'), 'buy') === '可以');

  // 同一只票不能一边说不能买、一边说可以补
  check('财务层「不行」时，add 的「可以」被压成「等一下」', verdictOf(run('不行', '不行', '可以'), 'add') === '等一下');
  check('财务层「等一下」时不管 add（补仓是另一件事）', verdictOf(run('等一下', '等一下', '可以'), 'add') === '可以');
  check('压下来的条数两条都算进去', run('不行', '可以', '可以').downgraded === 2,
    String(run('不行', '可以', '可以').downgraded));
}

// ------------------------------------------------ 五问：该不该卖的下限也由代码压
// 与 buy 不是同一件事：buy 的上限来自「报表硬伤」，sell 的下限来自「公司是否在实质变坏」。
// 就算 buyGate 说可以，只要 sellGate 说公司在变坏，sell 也不许写「继续拿」。
{
  const adviceOf = (sell) => ({
    summary: '测试',
    why: [],
    observations: [],
    glossary: {},
    caveat: '',
    advice: [{ q: 'sell', verdict: sell, text: '公司层面与价格层面分开说' }],
  });
  const run = (gate, sell) => validateNarration(JSON.stringify(adviceOf(sell)), ids, { sellGate: gate });
  const verdictOf = (r) => r.narration.advice.find((a) => a.q === 'sell')?.verdict;

  check('公司层面说「分批减」时，sell 写「继续拿」被压成「分批减」', verdictOf(run('分批减', '继续拿')) === '分批减');
  check('公司层面说「该卖」时，sell 的「继续拿」被压成「该卖」', verdictOf(run('该卖', '继续拿')) === '该卖');
  check('公司层面说「该卖」时，sell 写「分批减」也压到「该卖」', verdictOf(run('该卖', '分批减')) === '该卖');
  check('公司层面说「继续拿」时，sell 写「分批减」保留（更保守是允许的）',
    verdictOf(run('继续拿', '分批减')) === '分批减' && run('继续拿', '分批减').downgraded === 0);
  check('公司层面说「数据不够」时不参与比较（它不是「好」也不是「差」）',
    verdictOf(run('数据不够', '继续拿')) === '继续拿', String(verdictOf(run('数据不够', '继续拿'))));
  check('没传 sellGate 时行为与以前一致', verdictOf(run(undefined, '继续拿')) === '继续拿');
  check('卖点被压也计入 downgraded', run('分批减', '继续拿').downgraded === 1,
    String(run('分批减', '继续拿').downgraded));

  // 两个 gate 各管各的：buy 的下限不能顺手把 sell 也压掉，反之亦然
  const both = (buy, sell, bg, sg) => validateNarration(JSON.stringify({
    summary: '测试', why: [], observations: [], glossary: {}, caveat: '',
    advice: [{ q: 'buy', verdict: buy, text: '买点' }, { q: 'sell', verdict: sell, text: '卖点' }],
  }), ids, { buyGate: bg, sellGate: sg });
  const bv = (r, q) => r.narration.advice.find((a) => a.q === q)?.verdict;
  check('buyGate 不压 sell', bv(both('可以', '继续拿', '不行', '继续拿'), 'sell') === '继续拿');
  check('sellGate 不压 buy', bv(both('可以', '继续拿', '可以', '该卖'), 'buy') === '可以');
  check('两个都触发时各压一条', both('可以', '继续拿', '不行', '该卖').downgraded === 2,
    String(both('可以', '继续拿', '不行', '该卖').downgraded));
}

// ------------------------------------------------ 卖点编号：白名单与标签
{
  const sellGate = {
    applicable: true,
    verdict: '分批减',
    hard: 2,
    hits: [
      { code: 'turnLoss', id: 'SELL.turnLoss', text: '上一期还是盈利，这一期变成亏损' },
      { code: 'cfo', id: 'SELL.cfo', text: '经营现金流为负' },
    ],
  };
  const A3 = { ...A, sellGate };
  const ids3 = allowedIds(A3);
  check('sellGate 的结论与每条证据进白名单',
    ids3.has('SELL.verdict') && ids3.has('SELL.turnLoss') && ids3.has('SELL.cfo'));
  check('恶化两条以上才给 SELL.count', ids3.has('SELL.count'));
  check('只有一条时不放 SELL.count', !allowedIds({ ...A, sellGate: { ...sellGate, hard: 1 } }).has('SELL.count'));
  check('没有持仓（sellGate 为 null）时 SELL 编号不进白名单',
    !allowedIds({ ...A, sellGate: null }).has('SELL.verdict'));

  const lb = idLabels({ levels: { items: [] }, rows: [], baselines: [], sellGate });
  check('卖点标签写清「公司是否在变坏」', /公司是否在变坏/.test(lb.get('SELL.verdict') ?? ''), lb.get('SELL.verdict'));
  check('证据标签原样带出', lb.get('SELL.turnLoss') === '上一期还是盈利，这一期变成亏损', lb.get('SELL.turnLoss'));
  check('SELL.count 说清几条', /2 条/.test(lb.get('SELL.count') ?? ''), lb.get('SELL.count'));
}

// ------------------------------------------------ 个股诊断：编号要能引到，标签要说人话
// 这一节是付费档独有的一格（相对参照的强弱）。编号不进白名单，事实表里印了也白印 ——
// 模型照规矩只能写编号，写不出来就等于没有这一节。
{
  const DG = {
    total: 61.6703, totalRef: 63.5289,
    items: [
      { key: 'fin', label: '财务面', score: 67.2487, ref: 59.7682, delta: 7.4805 },
      { key: 'tech', label: '技术面', score: 57.0862, ref: 68.6865, delta: -11.6003 },
      { key: 'emotion', label: '情绪面', score: 54.1032, ref: 70.558, delta: -16.4548 },
      { key: 'ind', label: '赛道', score: 37.7902, ref: 53.0644, delta: -15.2742 },
    ],
    best: { label: '财务面', delta: 7.4805 },
    worst: { label: '情绪面', delta: -16.4548 },
    industry: { lv1: '传媒', lv2: '影视院线', lv3: '院线' },
  };
  const AD = { levels: { items: [] }, rows: [], baselines: [], iv: { diagnosis: DG } };
  const idsDg = allowedIds(AD);
  check('四维与综合的编号都进白名单',
    ['IV.score', 'IV.scoreFin', 'IV.scoreTech', 'IV.scoreEmotion', 'IV.scoreInd', 'IV.scoreDiag'].every((k) => idsDg.has(k)),
    ['IV.score', 'IV.scoreFin', 'IV.scoreTech', 'IV.scoreEmotion', 'IV.scoreInd', 'IV.scoreDiag'].filter((k) => !idsDg.has(k)).join(','));
  const lb = idLabels(AD);
  check('IV.score 的标签写「得分 + 参照 + 方向」，不是裸数字',
    /综合得分 61\.7/.test(lb.get('IV.score') ?? '') && /低于参照 1\.9 分/.test(lb.get('IV.score') ?? ''),
    lb.get('IV.score'));
  check('单维标签同样带参照与方向',
    /财务面得分 67\.2/.test(lb.get('IV.scoreFin') ?? '') && /高于参照 7\.5 分/.test(lb.get('IV.scoreFin') ?? ''),
    lb.get('IV.scoreFin'));
  check('没有诊断数据时这些编号一个都不放行',
    !allowedIds({ levels: { items: [] }, rows: [], baselines: [] }).has('IV.score'));
}

// ------------------------------------------------ 被套回本：套住了才放行，标签带样本量
{
  const RC = {
    dropPct: 9.6629,
    rows: [
      { id: 'REC.5d', horizon: 5, n: 155, rate: 4.5161, ci: [2.2045, 9.0278], medianDays: 3, ddMedian: -11.68, ddWorstDecile: -15.43 },
      { id: 'REC.10d', horizon: 10, n: 77, rate: 11.6883, ci: [6.2725, 20.7453], medianDays: 6, ddMedian: -12.78, ddWorstDecile: -18.38 },
      { id: 'REC.20d', horizon: 20, n: 38, rate: 23.6842, ci: [12.9936, 39.2071], medianDays: 10, ddMedian: -13.84, ddWorstDecile: -22.37 },
      { id: 'REC.60d', horizon: 60, n: 12, rate: 50, ci: [25.3778, 74.6222], medianDays: 29.5, ddMedian: -20.63, ddWorstDecile: -28.06 },
    ],
  };
  const AR = { levels: { items: [] }, rows: [], baselines: [], recovery: RC };
  const idsRc = allowedIds(AR);
  check('回本概率的编号都进白名单',
    ['REC.5d', 'REC.10d', 'REC.20d', 'REC.60d', 'REC.days', 'REC.dd'].every((k) => idsRc.has(k)),
    ['REC.5d', 'REC.10d', 'REC.20d', 'REC.60d', 'REC.days', 'REC.dd'].filter((k) => !idsRc.has(k)).join(','));
  const lbRc = idLabels(AR);
  check('回本标签带区间与样本量（只说「23%」会被当成保证）',
    /20 个交易日内回到成本之上的比例 23\.7%（区间 13~39%，样本 38 次）/.test(lbRc.get('REC.20d') ?? ''), lbRc.get('REC.20d'));
  check('中位天数标签说明是哪一档', /中位第 10 天（20 日这一档）/.test(lbRc.get('REC.days') ?? ''), lbRc.get('REC.days'));
  check('还要再扛多深的标签带中位与最差一成', /中位再跌 13\.8%/.test(lbRc.get('REC.dd') ?? '') && /最差一成再跌 22\.4%/.test(lbRc.get('REC.dd') ?? ''),
    lbRc.get('REC.dd'));
  check('没有持仓 / 浮盈时这些编号一个都不放行',
    !allowedIds({ levels: { items: [] }, rows: [], baselines: [] }).has('REC.20d'));
  // 一次都没回本时不能印「中位第 null 天」
  const lbNever = idLabels({ levels: { items: [] }, rows: [], baselines: [], recovery: { dropPct: 30, rows: [{ id: 'REC.20d', horizon: 20, n: 20, rate: 0, ci: [0, 16], medianDays: null, ddMedian: -35, ddWorstDecile: -40 }] } });
  check('一次都没回本时标签说「一次都没回到成本之上」', /一次都没回到成本之上/.test(lbNever.get('REC.days') ?? ''), lbNever.get('REC.days'));
}

// ------------------------------------------------ 钱数（ACT）：只放行算出来的那几条
{
  const AC = {
    add: { addPx: 8.35, addShares: 500, newShares: 1500, newCost: 8.72, costMove: 0.18, lossBefore: -1250, lossAfter: -1600, extraLoss: -350, pDown: 36.4, pUp: 48.1 },
    addBlocked: true,
    trim: { trimShares: 500, left: 500, realized: -430, leftLoss: -625, totalIfStopped: -1055, forgoUp: 155, savedDown: 195, evCost: 0 },
    out: { shares: 1000, realized: -860, forgoUp: 310, savedDown: 390 },
  };
  const AA = { levels: { items: [] }, rows: [], baselines: [], acts: AC };
  const idsA = allowedIds(AA);
  check('钱数的编号都进白名单',
    ['ACT.out', 'ACT.trim', 'ACT.trimEv', 'ACT.add', 'ACT.addProb', 'ACT.addNo'].every((k) => idsA.has(k)),
    ['ACT.out', 'ACT.trim', 'ACT.trimEv', 'ACT.add', 'ACT.addProb', 'ACT.addNo'].filter((k) => !idsA.has(k)).join(','));
  const lbA = idLabels(AA);
  check('全卖标签把兑现、少亏、少赚三件事说全',
    /立刻兑现 -860\.00 元/.test(lbA.get('ACT.out') ?? '') && /少亏 390\.00 元/.test(lbA.get('ACT.out') ?? '') && /少赚 310\.00 元/.test(lbA.get('ACT.out') ?? ''),
    lbA.get('ACT.out'));
  check('加仓标签给「成本变成」与「总亏损从…变成…」', /成本变成 8\.72 元/.test(lbA.get('ACT.add') ?? '') && /从 -1250\.00 元 变成 -1600\.00 元/.test(lbA.get('ACT.add') ?? ''),
    lbA.get('ACT.add'));
  check('加仓标签明说概率不变', /不改变「先到止损」的概率（36\.4%）/.test(lbA.get('ACT.addProb') ?? ''), lbA.get('ACT.addProb'));

  // 空仓：一个编号都不该放行（否则模型能引用不存在的金额）
  check('没有 acts 时钱数编号一个都不放行',
    ['ACT.out', 'ACT.trim', 'ACT.add'].every((k) => !allowedIds({ levels: { items: [] }, rows: [], baselines: [] }).has(k)));
  // 只有 addBlocked 时只放行 ACT.addNo；没有 out 就不放行 ACT.out
  const onlyBlocked = allowedIds({ levels: { items: [] }, rows: [], baselines: [], acts: { add: null, addBlocked: true, trim: null, out: null } });
  check('只有「被门槛挡住」时只放行 ACT.addNo',
    onlyBlocked.has('ACT.addNo') && !onlyBlocked.has('ACT.out') && !onlyBlocked.has('ACT.trim') && !onlyBlocked.has('ACT.add'),
    [...onlyBlocked].filter((k) => k.startsWith('ACT')).join(','));
}

// ------------------------------------------------ 术语兜底（用户：术语太多，对小白不友好）
{
  const n1 = validateNarration(JSON.stringify({
    summary: '价格在均线下方缩量回踩，暂时没有加仓位',
    why: ['现价在 R.ma20 下方'],
    observations: [],
    glossary: {},
    caveat: '',
  }), ids).narration;
  // 模型漏解释的术语必须由程序补上，否则「术语太多」这条抱怨只会靠模型自觉
  check('正文里出现但没解释的术语会被补进 glossary',
    n1.glossary['均线'] && n1.glossary['缩量'] && n1.glossary['回踩'],
    Object.keys(n1.glossary).join('/'));
  check('补上的解释不含阿拉伯数字（不许突破数字闸）',
    Object.values(n1.glossary).every((v) => !/[0-9０-９]/.test(v)));
  check('补出来的每条都是真解释，不是术语本身', Object.values(n1.glossary).every((v) => v.length > 8));

  const n2 = validateNarration(JSON.stringify({
    summary: '价格在均线下方',
    why: [],
    observations: [],
    glossary: { '均线': '我自己写的解释，模型版本优先' },
    caveat: '',
  }), ids).narration;
  check('模型自己解释过的术语不被覆盖', n2.glossary['均线'] === '我自己写的解释，模型版本优先');

  const n3 = validateNarration(JSON.stringify({
    summary: '均线 ATR 量比 缩量 放量 回踩 支撑 压力 盈亏比 形态 胜率 样本',
    why: [],
    observations: [],
    glossary: {},
    caveat: '',
  }), ids).narration;
  check('术语条数有上限（否则一块解释比正文还长）', Object.keys(n3.glossary).length <= 6, String(Object.keys(n3.glossary).length));
}

// ------------------------------------------------ 编号换人话（小白看不懂 C1.1d）
{
  const A2 = {
    levels: { items: [
      { id: 'S.lo20', price: 7.86, side: 'support', note: '20 期最低' },
      { id: 'R.ma20', price: 8.38, side: 'resistance', note: 'MA20' },
      { id: 'S.atr2', price: 7.81, side: 'support', note: '2 倍 ATR 通道' },
      { id: 'P.cost', price: 8.545, side: 'resistance', note: '你的成本' },
    ] },
    rows: [{ id: 'C2.1d', cond: 'C1', period: 'day', horizon: 1 }],
    baselines: [{ id: 'BASE.1d', period: 'day', horizon: 1 }],
    plan: { addWhy: ['edge'] },
    position: { held: true, cost: 8.545, shares: 200, floatPct: -2.63, floatAmt: -45, todayPnl: 2, prevClose: 8.31 },
  };
  const labels = idLabels(A2);
  check('位置编号换成「价格 + 它是什么」', labels.get('S.lo20') === '7.86 元 · 近二十个交易日的最低价', labels.get('S.lo20'));
  check('成本那一格不再嵌套「（你的成本）」', labels.get('P.cost') === '8.545 元', labels.get('P.cost'));
  // 术语气质最容易从这里漏回界面：位置表的 note 是程序串，原样塞进括号就是 MA20
  check('note 里的 MA20 被翻成人话', labels.get('R.ma20') === '8.38 元 · 二十个交易日的平均成本', labels.get('R.ma20'));
  check('note 里的 ATR 通道被翻成人话', /一天平均波动幅度的二倍位置/.test(labels.get('S.atr2') ?? ''), labels.get('S.atr2'));
  check('频率编号换成形态名 + 口径', /放量突破/.test(labels.get('C2.1d')) && /一天/.test(labels.get('C2.1d')), labels.get('C2.1d'));
  // C3 的形态名本身就叫「跌破 MA20」，换个编号就又把 MA20 漏回正文了
  const A3 = { levels: { items: [] }, rows: [{ id: 'C3.8w', cond: 'C3', period: 'week', horizon: 8, judge: 'neg', n: 25 }], baselines: [] };
  const l3 = idLabels(A3).get('C3.8w');
  check('形态名里的 MA20 也被翻掉', !/MA\d/.test(l3) && /二十天平均成本线/.test(l3), l3);
  check('标签只留形态名与口径，不重复判定词', !/边缘/.test(l3) && !/25 次/.test(l3), l3);
  check('基准编号也能换成人话', /基准/.test(labels.get('BASE.1d')), labels.get('BASE.1d'));
  check('持仓编号有价：浮盈金额', /45/.test(labels.get('P.floatAmt')), labels.get('P.floatAmt'));

  // 位置历史与大盘：用户问的正是这两块，编号换不成人话这两块就白加了
  const A4 = {
    levels: { items: [] },
    pos: { window: 60, edge: 10, rows: [
      { id: 'POS.low.5d', kind: 'low', horizon: 5, upPct: 43, n: 51, avg: -0.36 },
      { id: 'POS.high.20d', kind: 'high', horizon: 20, upPct: 44, n: 9, avg: 7.79 },
    ] },
    mkt: { chgPct: -0.6, pos60: 11.9, rs20: -3.7 },
    regime: {
      kind: 'low',
      regimePos: 30,
      horizons: [5, 20],
      context: { n: 187, matched: 187, missing: 0, idxPosMedian: 44.2, idxChgMedian: 0, weakBars: 57, weakShare: 30.5 },
      rows: [
        { id: 'REG.low.weak.5d', kind: 'low', weak: true, horizon: 5, upPct: 56, n: 18, avg: 1.05 },
        { id: 'REG.low.calm.20d', kind: 'low', weak: false, horizon: 20, upPct: 31, n: 13, avg: -0.95 },
      ],
    },
  };
  const l4 = idLabels(A4);
  check('位置历史编号带比例与样本，不再复读持有期',
    /上涨的比例 43%/.test(l4.get('POS.low.5d') ?? '') && /51 次/.test(l4.get('POS.low.5d') ?? '')
    && /-0\.36%/.test(l4.get('POS.low.5d') ?? '') && !/一周|第二天/.test(l4.get('POS.low.5d') ?? ''),
    l4.get('POS.low.5d'));
  check('高位用同一套格式', /44%/.test(l4.get('POS.high.20d') ?? ''), l4.get('POS.high.20d'));
  check('大盘编号带当日涨跌', /0\.60%/.test(l4.get('MKT.chg') ?? ''), l4.get('MKT.chg'));
  check('相对强弱编号说跑赢还是跑输', /跑输/.test(l4.get('MKT.rs20') ?? ''), l4.get('MKT.rs20'));
  check('「当时大盘」两档标签能区分', /也在弱势档/.test(l4.get('REG.low.weak.5d') ?? '')
    && /不算弱/.test(l4.get('REG.low.calm.20d') ?? '')
    && /56%/.test(l4.get('REG.low.weak.5d') ?? '') && /18 次/.test(l4.get('REG.low.weak.5d') ?? ''),
    l4.get('REG.low.weak.5d'));
  const ids4 = allowedIds(A4);
  check('位置历史与大盘编号进白名单',
    ids4.has('POS.low.5d') && ids4.has('POS.high.20d') && ids4.has('MKT.chg') && ids4.has('MKT.rs20')
    && ids4.has('REG.low.weak.5d') && ids4.has('REG.low.calm.20d'),
    [...ids4].join(','));

  // 每个放行的编号都必须能被换成中文：替换不掉的编号会原样留在正文里，
  // 读者看到的是「DEC.down」这种内部命名。这是 id 体系存在的唯一理由，所以要整体扫一遍。
  {
    const l5 = idLabels(A4);
    const leaked = [...ids4].filter((k) => l5.get(k) && humanize(`见 ${k} 这个地方`, l5).includes(k));
    check('每个放行的编号都能被替换掉（不会原样漏到正文）', leaked.length === 0, leaked.join(' '));
    // 反向：不在白名单的编号不会被替换（否则模型可以引用事实表里没有的数）
    check('不放行的编号替换后仍是原样（说明替换只认白名单）',
      humanize('见 ZZ.unknown 这个', l5) === '见 ZZ.unknown 这个', humanize('见 ZZ.unknown 这个', l5));
  }

  // 量化引擎：另一套口径。标签必须带「另一个引擎」的身份，否则读者会以为那是本站的判定
  const A5 = {
    levels: { items: [] },
    pos: { window: 60, edge: 10, rows: [] },
    quant: {
      date: '2026-10-21',
      close: 42,
      rsi14: 35.36,
      ret20: -7.61,
      ret60: -24.34,
      maStructure: '非多头排列',
      hits: [{ id: 'S04', name: '横盘调整', score: 0.6 }],
      total: 23,
      trendCount: 0,
      trendRead: '无明显多头信号',
      bt: { strategy: 'S09', trades: 0, winRate: 0, totalReturn: 0, error: null },
      verdict: { label: '偏空（离场/规避）', reasons: ['趋势类策略通过 0 个'] },
      disclaimer: '不构成投资建议',
    },
  };
  const l5 = idLabels(A5);
  check('量化引擎编号标出「另一个引擎」的身份', /另一个引擎/.test(l5.get('Q.rsi14') ?? '')
    && /35\.4/.test(l5.get('Q.rsi14') ?? ''), l5.get('Q.rsi14'));
  check('命中数说清「几个/共几个」', /1 个/.test(l5.get('Q.hit') ?? '') && /23 个/.test(l5.get('Q.hit') ?? ''),
    l5.get('Q.hit'));
  check('零交易时不说胜率是 0%，而说无从计算', /无从计算/.test(l5.get('Q.win') ?? ''), l5.get('Q.win'));
  const ids5 = allowedIds(A5);
  check('量化引擎编号进白名单', ['Q.rsi14', 'Q.ret20', 'Q.hit', 'Q.trades', 'Q.win'].every((k) => ids5.has(k)),
    [...ids5].join(','));
  check('没有量化引擎时不进白名单', !allowedIds({ levels: { items: [] }, pos: { window: 60, edge: 10, rows: [] } }).has('Q.rsi14'));
  // 解释一个正文里没出现过的词，用户只会觉得「又在堆术语」
  const g = explainTerms({
    summary: '价格在支撑附近站住',
    why: [],
    observations: [],
    glossary: { 支撑: '跌到这里容易有人买', ATR通道: '按一天波动算出来的边界' },
  });
  check('glossary 只留正文真出现过的词', '支撑' in g && !('ATR通道' in g), JSON.stringify(Object.keys(g)));

  check('正文里的编号被换成数值', humanize('跌到 S.lo20 附近', labels) === '跌到 7.86 元 · 近二十个交易日的最低价 附近',
    humanize('跌到 S.lo20 附近', labels));
  check('不认识的编号原样保留（不会把普通词换坏）', humanize('这是普通一句话', labels) === '这是普通一句话');
  check('程序词汇换成大白话', plainWords('判为负边缘，样本不足') === '判为历史上偏弱，样本太少', plainWords('判为负边缘，样本不足'));
  check('形态边缘不与负边缘互相干扰', plainWords('形态边缘不成立') === '形态上的历史优势不成立', plainWords('形态边缘不成立'));
  // 顺序陷阱：替换后一定出现数字，所以替换必须在「不许有裸数字」的校验之后
  check('替换后的文本确实含数字（所以不能先替换再校验）', /[0-9]/.test(humanize('见 S.lo20', labels)));

  const ids2 = allowedIds(A2);
  check('有持仓时才能引用持仓编号', ids2.has('P.shares') && ids2.has('P.todayPnl') && ids2.has('P.floatAmt'));
  check('没有持仓时不放持仓编号', !allowedIds({ ...A2, position: null }).has('P.shares'));
}

// ------------------------------------------------ 提示词：通俗与持仓
{
  check('系统提示词要求不用术语', SYSTEM_PROMPT.includes('不许裸用术语'));
  check('系统提示词给了术语 -> 大白话的替换示例', SYSTEM_PROMPT.includes('最近二十天买入的平均成本'));
  check('系统提示词要求结合持仓回答', SYSTEM_PROMPT.includes('【我的持仓】') && SYSTEM_PROMPT.includes('有没有持有'));
  check('系统提示词禁止假装有仓位', SYSTEM_PROMPT.includes('不许写「你的成本」'));
  check('输出骨架里也写了持仓要求', buildPrompt('表').includes('有持仓时必须点明'));
}










// ------------------------------------------------ 提示词：骨架跟着动作走
{
  const P = (side) => buildPrompt('【事实表】X', side ? { side } : {});
  const marks = {
    wait: '什么情况下你会改口',
    build: '分几笔、第一笔多少',
    add: '加多少、加在哪',
    hold: '拿着别动',
    trim: '减多少、之后怎么办',
    exit: '什么价格重新站回来',
  };
  check('六种动作各有自己的回答要点', Object.values(marks).every((m) => Object.keys(marks).some((s) => P(s).includes(m))));
  for (const [side, m] of Object.entries(marks)) {
    check(`「${side}」时要点里必须出现它那一句`, P(side).includes(m), m);
    // 要点之间不能互相串：串了等于还是同一份骨架
    const others = Object.entries(marks).filter(([s]) => s !== side).map(([, x]) => x);
    check(`「${side}」的要点不掺别种动作的话`, !others.some((x) => P(side).includes(x)));
  }
  check('不传动作时退回通用骨架（老调用方不受影响）', !P(null).includes('【今天这个局面】'));
  check('无论如何都带上「可执行」那三条', P('wait').includes('第一个词必须是动作本身')
    && P('wait').includes('只给**一个**改口条件') && P('wait').includes('不许出现「可能」'));
  check('要点排在输出结构之前', P('build').indexOf('【今天这个局面】') < P('build').indexOf('请按下面的 JSON 结构'));
  check('未知动作不会让提示词缺东西', P('nonsense').includes('请按下面的 JSON 结构') && !P('nonsense').includes('【今天这个局面】'));
}

// 持有期与阶梯的编号：引用了要被放行，没引用也不能报错
{
  const A = {
    ladder: { rows: [{ id: "now", price: 8.04, ratio: 0.89, ev: -0.03, evLow: -0.15, n: 204, enough: true }, { id: "S.atr1", price: 7.78, ratio: 6.33, ev: 0.19, evLow: -0.16, n: 204, enough: true, skipped: null }], best: null, stop: 7.69, target: 8.35 },
    ladderText: "试过的 2 个价位里没有一个能让期望的区间下沿转正",
    hz: {
      rows: [
        { horizon: 5, label: "五天", isPrimary: false, side: "build", ev: 0.12, low: 0.03, n: 408, enough: true, actionable: true },
        { horizon: 10, label: "十天", isPrimary: true, side: "wait", ev: -0.03, low: -0.15, n: 204, enough: true, actionable: false },
      ],
      alt: { horizon: 5 }, primaryWait: true, tried: 3, primary: { horizon: 10, label: "十天" },
    },
    hzText: "三档都算过：十天这一档不划算，五天这一档区间下沿是正的",
  };
  const ids = allowedIds(A);
  check("编号：持有期三档都放行", ids.has("HZ.5") && ids.has("HZ.10"), [...ids].filter((x) => x.startsWith("HZ")).join(","));
  check("编号：持有期结论句放行", ids.has("HZ.line"), "");
  check("编号：阶梯每一档放行", ids.has("LD.now") && (ids.has("LD.S.atr1") || ids.has("LD.S.lo20")), [...ids].filter((x) => x.startsWith("LD")).join(","));
  const labels = idLabels(A);
  check("标签：持有期那一行带自己的样本与下沿", /五天档/.test(labels.get("HZ.5") ?? "") && /408/.test(labels.get("HZ.5") ?? ""), labels.get("HZ.5"));
  check("标签：阶梯那一行带赔率与区间下沿", /8\.04/.test(labels.get("LD.now") ?? "") && /0\.89:1/.test(labels.get("LD.now") ?? ""), labels.get("LD.now"));
}

// 语气：提示词要按结论换说法，且不同结论给的要求不一样
{
  const build = buildPrompt("【事实表】", { side: "build" });
  const wait = buildPrompt("【事实表】", { side: "wait" });
  check("语气：建仓那一屏带上「结论是建仓」", /这一屏的结论是「建仓」/.test(build), "");
  check("语气：「等」那一屏带上「结论是等」", /这一屏的结论是「等」/.test(wait), "");
  check("语气：两种结论的提示词不是同一份", build.includes("这一屏的结论是「建仓」") && !wait.includes("结论是「建仓」"), "");
  check("语气：建仓那一屏要求说清在哪个价动手", /该说清：/.test(build) && /价位/.test(build), "");
  check("语气：没有结论时提示词里不出现语气段", !/这一屏的结论是/.test(buildPrompt("【事实表】", {})), "");
}

// 什么情况做什么：三个编号都要能引用，标签要带价与股数
{
  // 自备一份完整决策：idLabels 会读 up.pct / ev.beWin 等字段，少一个就抛错
  const A9 = {
    levels: { items: [{ id: "S.lo20" }, { id: "R.ma20" }] },
    rows: [{ id: "C2.1d", cond: "C2", horizon: 1, period: "day" }],
    baselines: [{ id: "BASE.1d", horizon: 1, period: "day" }],
    decision: {
      close: 8.05, primaryHorizon: 10,
      up: { id: "R.ma20", price: 8.35, pct: 3.7 },
      down: { id: "K.stop", price: 7.72, pct: -4.1 },
      ratio: 0.9,
      ev: { point: 0.05, low: -0.1, high: 0.2, beWin: 52 },
      sizing: { riskBudgetPct: 1, riskPct: 4.1, maxPositionPct: 20 },
      stance: { side: "hold", key: "hold" },
      trees: [{ horizon: 10, n: 100, pUp: 45, pDown: 47, pFlat: 8, ciUp: [38, 52], ciDown: [40, 54], both: 0, upHoldPct: 70, downHoldPct: 80 }],
      watch: [{ id: "K.stop", role: "stop", price: 7.72 }, { id: "R.ma20", role: "target", price: 8.35 }],
    },
    playbook: { rows: [
      { id: "PB.up", when: "先到 8.35（R.ma20）", act: "先减 1000 股，剩下的继续拿。", shares: 1000, money: 300 },
      { id: "PB.down", when: "先到 7.72（K.stop）", act: "按纪律走：2000 股全出。", shares: 2000, money: -660 },
      { id: "PB.flat", when: "两边都没碰", act: "拿着不动", shares: 0, money: null },
    ] },
    playbookText: "持有这一天，三条情况分别怎么办：…",
  };
  const ids9 = allowedIds(A9);
  check("情况表：三个编号都放行", ["PB.up", "PB.down", "PB.flat"].every((x) => ids9.has(x)), [...ids9].filter((x) => x.startsWith("PB.")).join(","));
  check("情况表：汇总句也放行", ids9.has("PB.line"), "");
  const lab = idLabels(A9);
  check("情况表：标签带价格与股数", /1000 股/.test(lab.get("PB.up") ?? ""), lab.get("PB.up"));
  check("情况表：没有股数的那条不带金额", !/元/.test(lab.get("PB.flat") ?? ""), lab.get("PB.flat"));
  check("情况表：没有这张表时一个编号都不放行", !allowedIds(A).has("PB.up"), "");
}

// 相似的过去：案例编号放行，标签必须写「案例，不是概率」
{
  const A10 = {
    levels: { items: [{ id: "S.lo20" }, { id: "R.ma20" }] },
    rows: [{ id: "C2.1d", cond: "C2", horizon: 1, period: "day" }],
    baselines: [{ id: "BASE.1d", horizon: 1, period: "day" }],
    decision: {
      close: 8.05, primaryHorizon: 10,
      up: { id: "R.ma20", price: 8.35, pct: 3.7 }, down: { id: "K.stop", price: 7.72, pct: -4.1 },
      ratio: 0.9, ev: { point: 0.05, low: -0.1, high: 0.2, beWin: 52 },
      stance: { side: "hold", key: "hold" },
      trees: [{ horizon: 10, n: 100, pUp: 45, pDown: 47, pFlat: 8, ciUp: [38, 52], ciDown: [40, 54], both: 0 }],
    },
    analog: { n: 1, horizon: 10, cases: [{ id: "AN.d0", date: "2024-01-18", close: 12.23, gap: 0.1, ret: -11.6, up: 0.7, down: -11.6 }] },
    analogText: "最像的一天是 2024-01-18（12.23 元）…",
  };
  const ids10 = allowedIds(A10);
  check("相似日：案例编号放行", ids10.has("AN.d0") && ids10.has("AN.line"), [...ids10].filter((x) => x.startsWith("AN.")).join(","));
  const lab10 = idLabels(A10);
  check("相似日：标签带日期与之后的涨跌", /2024-01-18/.test(lab10.get("AN.d0") ?? "") && /-11.6%/.test(lab10.get("AN.d0") ?? ""), lab10.get("AN.d0"));
  check("相似日：标签里写明不是概率", /不是概率/.test(lab10.get("AN.d0") ?? ""), "");
  check("相似日：没有案例时一个都不放行", !allowedIds(A).has("AN.d0"), "");
}

// 编号菜单：模型能说多少，取决于它知道自己有什么
{
  const ids = new Set(["DEC.up", "DEC.down", "DEC.edge", "DEC.beWin", "SC.both", "SC.downWorse", "HZ.10", "PV.line", "PV.flow", "DIST.line", "PB.up", "AN.d0", "SD.supply", "LD.line", "S.lo20", "K.stop"]);
  const menu = idMenu(ids).join("\n");
  check("菜单：开头写明「只许引用这里出现的编号」", /只许引用这里出现的编号/.test(menu), "");
  check("菜单：逐类列出结论编号（DEC/SC/HZ/PV/DIST/PB/AN/SD/LD 都在）",
    ["DEC.", "SC.", "HZ.", "PV.", "DIST.", "PB.", "AN.", "SD.", "LD."].every((g) => menu.includes(`${g.replace(".", "")}：`) || menu.includes(g)), "");
  check("菜单：每组给一句「这组能说什么」", /今日结论：方向/.test(menu) && /什么情况做什么/.test(menu), "");
  check("菜单：位置类编号不进菜单（它们由事实表行负责）", !/S\.lo20/.test(menu) && !/K\.stop/.test(menu), "");
  check("菜单：之前「放行了但提示词没提」的编号现在都出现了",
    ["DEC.up", "DEC.edge", "AN.d0", "PV.line", "DIST.line", "HZ.10", "PB.up", "SD.supply", "LD.line"].every((x) => menu.includes(x)), "");
  check("菜单：没有编号时为空", idMenu(new Set()).length === 0 && idMenu(undefined).length === 0, "");

  const prompt = buildPrompt("【今日结论】表", { side: "wait", ids });
  check("菜单：接进了提示词", prompt.includes("今天能引用的编号") && prompt.includes("DEC.up"), "");
  check("菜单：没给编号时提示词里不出现这一节", !buildPrompt("【今日结论】表", {}).includes("今天能引用的编号"), "");
  check("菜单：菜单在决定性规则之前（先给材料再给约束）",
    prompt.indexOf("今天能引用的编号") < prompt.indexOf("请按下面的 JSON 结构输出"), "");
  // 结构级要求：真实记录里 54 条解读平均只用了 3.6% 的编号（7.2 / 201），
  // 所以「每段必须挂编号」必须真的出现在提示词里，且只在有菜单时出现
  check("结构级：每段必须挂编号", prompt.includes("【每一段必须挂编号】"), "");
  check("结构级：没有菜单时不附这一段（否则自相矛盾）",
    !buildPrompt("【今日结论】表", {}).includes("每一段必须挂编号"), "");
  check("结构级：明确写了「不存在的编号整段丢」", /写了不存在的编号/.test(prompt), "");
  check("结构级：明确给了「数据不够」的出口", /数据不够：缺/.test(prompt), "");
}

// 价格、赔率、两个胜率、持有期、边缘：这些编号必须有用法，不然模型只会说「注意风险」
{
  check("规则：区分上方压力与下方防线", SYSTEM_PROMPT.includes("DEC.up 是今天上方那道压力"), "");
  check("规则：把门槛胜率与现实胜率分开", SYSTEM_PROMPT.includes("DEC.beWin") && SYSTEM_PROMPT.includes("DEC.win"), "");
  check("规则：边缘警告出现时必须说会改口", /DEC\.edge 是「结论站在边缘」/.test(SYSTEM_PROMPT), "");
  check("规则：三条走法里那两格（both／止损之后更低）有用法", SYSTEM_PROMPT.includes("SC.both") && SYSTEM_PROMPT.includes("SC.downWorse"), "");
  check("规则：换持有期各档不一致时不许挑一个当总判", SYSTEM_PROMPT.includes("HZ.5") && /短做与长拿是两笔不同的交易/.test(SYSTEM_PROMPT), "");
  check("规则：讲行动优先引 PB 编号", SYSTEM_PROMPT.includes("PB.up") && SYSTEM_PROMPT.includes("PB.line"), "");
  check("规则：引用相似历史必须说案例不是概率", /AN 组/.test(SYSTEM_PROMPT) && /案例，不是概率/.test(SYSTEM_PROMPT), "");
  check("规则：到期分布与三条走法不是一回事", SYSTEM_PROMPT.includes("DIST.line"), "");
  check("规则：付费项测过无优势就不许当理由", /PV 组/.test(SYSTEM_PROMPT) && /测过：无优势/.test(SYSTEM_PROMPT), "");
  check("规则：入场阶梯只在允许建仓时才提", /LD 组/.test(SYSTEM_PROMPT), "");
  // 组级守卫：新增一类结论时，必须同时给它一句用法，否则下次就会重演「菜单里有、规则里没有」
  const JUDGMENT = ["DEC", "SC", "OP", "BR", "HZ", "WT", "RG", "LD", "PV", "SD", "PN", "DIST", "PB", "AN", "INV", "OC", "BB"];
  const noUsage = JUDGMENT.filter((g) => !SYSTEM_PROMPT.includes(g));
  check("规则：每一类结论在提示词里都有用法说明", noUsage.length === 0, noUsage.join(","));
}

// 止损对照：四个编号都要能引用，且标签带止损价与胜率
{
  const A11 = {
    levels: { items: [{ id: "S.lo20" }] },
    rows: [{ id: "C2.1d", cond: "C2", horizon: 1, period: "day" }],
    baselines: [{ id: "BASE.1d", horizon: 1, period: "day" }],
    decision: {
      close: 8.05, primaryHorizon: 10,
      up: { id: "R.ma20", price: 8.35, pct: 3.7 }, down: { id: "K.stop", price: 7.72, pct: -4.1 },
      ratio: 0.9, ev: { point: 0.05, low: -0.1, high: 0.2, beWin: 52 },
      stance: { side: "wait", key: "wait-ev" },
      trees: [{ horizon: 10, n: 100, pUp: 45, pDown: 47, pFlat: 8, ciUp: [38, 52], ciDown: [40, 54], both: 0 }],
    },
    stopSens: { upPct: 3.7, best: { id: "SS.07" }, rows: [
      { id: "SS.07", mult: 0.7, stop: 7.86, downPct: 2.25, pUp: 34.8, ratio: 1.71, ev: -0.04, n: 204 },
      { id: "SS.16", mult: 1.6, stop: 7.63, downPct: 5.14, pUp: 47.5, ratio: 0.75, ev: -0.04, n: 204 },
    ] },
    stopSensText: "目标不动、只挪止损：…",
  };
  const ids11 = allowedIds(A11);
  check("止损对照：四档编号放行", ids11.has("SS.07") && ids11.has("SS.16") && ids11.has("SS.line"), [...ids11].filter((x) => x.startsWith("SS.")).join(","));
  const lab11 = idLabels(A11);
  check("止损对照：标签带止损价与胜率", /7\.86/.test(lab11.get("SS.07") ?? "") && /34\.8%/.test(lab11.get("SS.07") ?? ""), lab11.get("SS.07"));
  check("止损对照：没有数据时一个都不放行", !allowedIds({ levels: { items: [] }, rows: [], baselines: [] }).has("SS.07"), "");
}

// 菜单组清单：每一类结论编号都必须能在菜单里出现（漏一类，模型就看不到那批数）
{
  const JUDGMENT = ["DEC", "SC", "OP", "BR", "HZ", "WT", "RG", "LD", "PV", "SD", "PN", "DIST", "PB", "AN", "INV", "OC", "BB", "SS", "MS", "HC"];
  const fake = new Set(JUDGMENT.map((g) => `${g}.x`));
  const menu = idMenu(fake).join("\n");
  const missing = JUDGMENT.filter((g) => !menu.includes(`${g}.x`));
  check("菜单：每一类结论编号都能出现在菜单里", missing.length === 0, missing.join(","));
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);

