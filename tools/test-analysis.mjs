/**
 * 分析总装（lib/analysis.js）自检
 * 用法：node tools/test-analysis.mjs
 *
 * 为什么要有这一套：其余 12 套都在验证纯函数（决策、事实表、文案、界面），
 * 而「付费数据怎么进到结论里」这件事一直只在 analysis.js 里发生，没有任何测试。
 * 结果就是 2026-10-22 那一轮：事件否决写好了、单测全绿，但接线读错了字段
 * （`iv.announcements`，而 `iv` 是 `{ok, data}` 的包装层），
 * 付费档的结论跟免费档一模一样 —— 正是用户抱怨的那件事，而且单测一点都没拦住。
 *
 * 这一套用桩市场 + 桩付费数据，只验证「接线」，不验证行情结论：
 * ② 免费档不碰付费数据；② 最近的硬风险要能一路走到结论、事实表与文案编号；
 * ③ 过期的硬风险不能挡住今天；④ 指数不出决策。
 */
import { collectAnalysis } from '../lib/analysis.js';
import { renderFacts } from '../lib/facts.js';
import { targetRevision, CUT_PCT } from '../lib/consensus.js';
import { paidLedger, ledgerLine } from '../lib/paidledger.js';
import { invalidationFor, invalidationLine, actionWord } from '../lib/invalidate.js';
import { outcomeStats, outcomeLine, streakProb } from '../lib/outcome.js';
import { allowedIds, idLabels, humanize } from '../lib/narrate.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

const LAST = '2026-10-22';
/** 从最后一天往回造 n 根日线；日期必须对得上，否则「最近 30 天」这条规则会被日期本身挡住 */
const candles = (n, start, step) => Array.from({ length: n }, (_, i) => {
  const c = start + step * i + Math.sin(i / 7) * start * 0.01;
  const d = new Date(Date.UTC(2026, 9, 22) - (n - 1 - i) * 86400000 * 1.4);
  return { date: d.toISOString().slice(0, 10), open: c, close: c, high: c * 1.01, low: c * 0.99, volume: 1000 };
});
const DAY = candles(600, 6, 0.01);
const WEEK = candles(120, 5, 0.05);

const stubMarket = {
  kline: async (code, opts = {}) => ({
    code, name: '测试股', period: opts.period ?? 'day',
    candles: opts.period === 'week' ? WEEK : DAY,
  }),
  session: async () => ({ phase: 'closed' }),
};
const stubStore = { load: async () => ({ investoday: { enabled: true, apiKey: 'x'.repeat(32) } }) };

/** 桩付费数据：形状与 investodaySnapshot 一致（{ok, data, quota, cached}） */
const ivStub = (risks, reports = null, gate = null) => async () => ({
  ok: true,
  quota: 0,
  cached: true,
  ms: 0,
  data: {
    date: LAST,
    announcements: { n: 20, total: 295, risks, riskCount: risks.length, recent: [] },
    reports,
    buyGate: gate,
    errors: {},
  },
});

const run = (opts = {}) => collectAnalysis(
  { market: stubMarket, store: stubStore, ivSnapshot: opts.iv ?? ivStub([]) },
  'sz002739',
  { paid: opts.paid !== false },
);

console.log('== 免费档：不碰付费数据，结论里没有公告这一层');
const free = await run({ paid: false });
check('免费档能出结果', free.ok === true, free.error);
check('免费档没有付费数据', free.data?.iv === null || free.data?.iv === undefined, String(free.data?.iv));
check('免费档没有被公告否决', !free.data?.decision?.risk, JSON.stringify(free.data?.decision?.risk));
check('免费档不出现 DEC.riskVeto 编号', !allowedIds(free.data).has('DEC.riskVeto'));
check('免费档事实表里没有事件否决那一行', !renderFacts(free.data).some((x) => /DEC\.riskVeto/.test(x)));

console.log('\n== 付费档：最近的硬风险要一路走到结论');
const hit = await run({ iv: ivStub([{ date: '2026-10-08', risk: '监管处罚-立案调查', title: '立案告知书' }]) });
const D = hit.data?.decision;
check('付费档拿到了公告段', Boolean(hit.data?.iv?.announcements), '');
check('30 天内的立案调查让结论变成「等」', D?.stance?.side === 'wait', `${D?.stance?.side}/${D?.stance?.key}`);
check('结论规则名是事件否决', D?.stance?.key === 'wait-risk-event', String(D?.stance?.key));
check('结论上带着否决理由', Boolean(D?.risk?.veto) && D?.risk?.items?.[0]?.risk === '监管处罚-立案调查', JSON.stringify(D?.risk?.items?.[0]));
check('理由里有距今天数', D?.risk?.items?.[0]?.ageDays === 14, String(D?.risk?.items?.[0]?.ageDays));
const lines = renderFacts(hit.data).filter((x) => /DEC\.riskVeto/.test(x));
check('事实表出了一行事件否决', lines.length === 1, String(lines.length));
check('那一行写明哪一条、几天前', /2026-10-08/.test(lines[0] ?? '') && /14 天前/.test(lines[0] ?? ''), (lines[0] ?? '').slice(0, 60));
check('放行了 DEC.riskVeto 编号', allowedIds(hit.data).has('DEC.riskVeto'));
check('编号有标签且能被替换掉',
  Boolean(idLabels(hit.data).get('DEC.riskVeto'))
  && !humanize('依据 DEC.riskVeto', idLabels(hit.data)).includes('DEC.riskVeto'),
  (idLabels(hit.data).get('DEC.riskVeto') ?? '').slice(0, 40));

console.log('\n== 边界：过期的不挡、软风险也不挡');
const old = await run({ iv: ivStub([{ date: '2026-08-01', risk: '监管处罚-立案调查', title: '旧案' }]) });
check('两个月前的立案调查不再否决', !old.data?.decision?.risk && old.data?.decision?.stance?.key !== 'wait-risk-event',
  `${old.data?.decision?.stance?.side}/${old.data?.decision?.stance?.key}`);
const soft = await run({ iv: ivStub([{ date: '2026-10-08', risk: '限售解禁', title: '解禁' }]) });
check('解禁不否决', !soft.data?.decision?.risk, JSON.stringify(soft.data?.decision?.risk));

console.log('\n== 指数：不做买卖决策');
const idxMarket = { ...stubMarket, kline: async (code, opts = {}) => ({ code, name: '上证指数', period: opts.period ?? 'day', candles: opts.period === 'week' ? WEEK : DAY }) };
const idx = await collectAnalysis({ market: idxMarket, store: stubStore, ivSnapshot: ivStub([]) }, 'sh000001', { paid: false });
check('指数不出决策', idx.ok === true && !idx.data?.decision, String(idx.data?.decision));


console.log('\n== 持有期：用户选了 20 日档，整份结论就该按 20 日算');
const hz20 = await collectAnalysis(
  { market: stubMarket, store: stubStore, ivSnapshot: ivStub([]) },
  'sz002739',
  { paid: false, horizon: 20 },
);
const D20 = hz20.data?.decision;
check('采用的那一档是 20 日', D20?.primaryHorizon === 20, String(D20?.primaryHorizon));
check('标出这是用户选的（不是默认）', D20?.horizonPicked === true, String(D20?.horizonPicked));
const byHz20 = (D20?.byHorizon ?? []).find((x) => x.isPrimary);
check('三档里只有 20 日那一档被标为采用', byHz20?.horizon === 20 && (D20?.byHorizon ?? []).filter((x) => x.isPrimary).length === 1,
  String(byHz20?.horizon));
const line20 = renderFacts(hz20.data).find((x) => /DEC\.byHz/.test(x)) ?? '';
check('事实表说「本次采用这一档」而不是「默认」', /本次采用这一档/.test(line20) && !/默认按这一档说/.test(line20), line20.slice(0, 60));
// 不选档位时必须还是默认的 10 日，文案也要说「默认」
const dflt = await run({ paid: false });
check('不选档位时采用 10 日', dflt.data?.decision?.primaryHorizon === 10 && dflt.data?.decision?.horizonPicked === false,
  `${dflt.data?.decision?.primaryHorizon}/${dflt.data?.decision?.horizonPicked}`);
const lineD = renderFacts(dflt.data).find((x) => /DEC\.byHz/.test(x)) ?? '';
check('默认档的文案写「默认按这一档说」', /默认按这一档说/.test(lineD), lineD.slice(0, 60));
// 选一个算不出样本的档：要退回默认，不能拿「样本不足」当结论
const hzBad = await collectAnalysis(
  { market: stubMarket, store: stubStore, ivSnapshot: ivStub([]) },
  'sz002739',
  { paid: false, horizon: 7 },
);
check('选了一个不存在的档位时退回默认', hzBad.data?.decision?.primaryHorizon === 10,
  String(hzBad.data?.decision?.primaryHorizon));



console.log('\n== 一致预期：只在「共识看不到上行空间」时把标准仓降成试仓');
// 桩数据的末根收盘约 11.95，所以目标价 8 元 = 看不到空间，20 元 = 有空间
const withRep = (over) => ({
  n: 29, total: 29, institutions: 15, targetN: 29,
  targetMedian: 12.5, targetMedianRecent: 12.4,
  latest: { date: '2026-10-12', rating: '买入', target: 12.5 },
  ...over,
});
const cRun = (reports) => collectAnalysis(
  { market: stubMarket, store: stubStore, ivSnapshot: ivStub([], reports) },
  'sz002739',
  { paid: true },
);
const cBelow = await cRun(withRep({ targetMedianRecent: 8, targetMedian: 8 }));
const cAbove = await cRun(withRep({ targetMedianRecent: 20, targetMedian: 20 }));
check('共识目标价低于现价 → 标准仓降成试仓',
  cBelow.data?.decision?.stance?.key === 'build-consensus', `${cBelow.data?.decision?.stance?.side}/${cBelow.data?.decision?.stance?.key}`);
check('合计里带着共识差距', cBelow.data?.decision?.consensus?.gapPct < 0, String(cBelow.data?.decision?.consensus?.gapPct));
check('共识高于现价时不改结论（不许拿它升档）',
  cAbove.data?.decision?.stance?.key !== 'build-consensus' && cAbove.data?.decision?.consensus?.gapPct > 0,
  `${cAbove.data?.decision?.stance?.key}/${cAbove.data?.decision?.consensus?.gapPct}`);
check('免费档没有共识这一层', !free.data?.decision?.consensus, JSON.stringify(free.data?.decision?.consensus));

const cStale = await cRun(withRep({ targetMedianRecent: 8, targetMedian: 8, latest: { date: '2025-12-01' } }));
check('报告过期时不算共识', cStale.data?.decision?.consensus?.stale === true
  && cStale.data?.decision?.stance?.key !== 'build-consensus', `${cStale.data?.decision?.consensus?.ageDays}天/${cStale.data?.decision?.stance?.key}`);
const cThin = await cRun(withRep({ targetMedianRecent: 8, targetMedian: 8, targetN: 2 }));
check('只有两家给目标价时不算共识', cThin.data?.decision?.consensus?.usable === false
  && cThin.data?.decision?.stance?.key !== 'build-consensus', `${cThin.data?.decision?.consensus?.n}家/${cThin.data?.decision?.stance?.key}`);

const lineC = renderFacts(cBelow.data).find((x) => /DEC\.consensus/.test(x)) ?? '';
check('事实表写明目标价、基准与家数', /8\.00 元/.test(lineC) && /最近一次预期/.test(lineC) && /29 家/.test(lineC), lineC.slice(0, 70));
check('事实表写明这条规则只降一档、不否决买入', /只降这一档/.test(lineC), '');
const lineStale = renderFacts(cStale.data).find((x) => /DEC\.consensus/.test(x)) ?? '';
check('过期时照实说「不参与结论」', /过期处理/.test(lineStale), lineStale.slice(0, 60));
const lineThin = renderFacts(cThin.data).find((x) => /DEC\.consensus/.test(x)) ?? '';
check('家数不够时照实说「按噪声处理」', /按噪声处理/.test(lineThin), lineThin.slice(0, 60));
check('放行 DEC.consensus 编号并能被替换', allowedIds(cBelow.data).has('DEC.consensus')
  && !humanize('看 DEC.consensus', idLabels(cBelow.data)).includes('DEC.consensus'),
  (idLabels(cBelow.data).get('DEC.consensus') ?? '').slice(0, 50));



console.log('\n== 目标价修订方向：最近一份研报大幅下调才降档');
const revRun = (latest) => collectAnalysis(
  { market: stubMarket, store: stubStore, ivSnapshot: ivStub([], { n: 20, targetN: 20, targetMedian: 20, targetMedianRecent: 20, latest }) },
  'sz002739',
  { paid: true },
);
// 桩收盘约 11.95：目标价 20 元高于现价 → 差距那一条不触发，只看修订方向
const cutBig = await revRun({ date: '2026-10-21', institution: '山西证券', target: 15, targetPrev: 26 });
check('大幅下调（-42%）→ 标准仓降成试仓',
  cutBig.data?.decision?.stance?.key === 'build-consensus-cut', `${cutBig.data?.decision?.stance?.side}/${cutBig.data?.decision?.stance?.key}`);
check('理由带着是谁、从多少改到多少', /山西证券/.test(cutBig.data?.decision?.consensus?.revision?.institution ?? '')
  && cutBig.data?.decision?.consensus?.revision?.from === 26, JSON.stringify(cutBig.data?.decision?.consensus?.revision));
const cutSmall = await revRun({ date: '2026-10-21', institution: '长江证券', target: 19.8, targetPrev: 20 });
check('小幅下调（-1%）不改结论', cutSmall.data?.decision?.stance?.key === 'build',
  `${cutSmall.data?.decision?.stance?.key}`);
const raised = await revRun({ date: '2026-10-21', institution: '摩根士丹利', target: 22, targetPrev: 20 });
check('上调不改结论（不许拿它升档）', raised.data?.decision?.stance?.key === 'build', `${raised.data?.decision?.stance?.key}`);
const lineRev = renderFacts(cutBig.data).find((x) => /DEC\.revision/.test(x)) ?? '';
check('事实表写明机构、日期与两个价', /山西证券/.test(lineRev) && /2026-10-21/.test(lineRev) && /26\.00/.test(lineRev), lineRev.slice(0, 80));
check('事实表写明「改成一成以上才降档」的规则', /一成以上/.test(lineRev), '');
check('放行 DEC.revision 编号并能替换', allowedIds(cutBig.data).has('DEC.revision')
  && !humanize('见 DEC.revision', idLabels(cutBig.data)).includes('DEC.revision'),
  (idLabels(cutBig.data).get('DEC.revision') ?? '').slice(0, 50));
check('没有研报时不放行 DEC.revision', !allowedIds(free.data).has('DEC.revision'));



console.log('\n== 一致预期的修订方向：算法层');
// 修订是「同一家把目标价从 X 改成 Y」，不是「现价跌了所以旧目标价看着乐观」——
// 所以这里只认接口给的 targetPrev，不做任何推测
const rev = (target, targetPrev) => ({ latest: { date: '2026-10-21', institution: 'X', target, targetPrev } });
check('下调 42% → cut', targetRevision({ reports: rev(296.27, 514.03) }).cut === true,
  String(targetRevision({ reports: rev(296.27, 514.03) }).pct));
check('下调 5% → 不算 cut（太小的单份修订不动结论）', targetRevision({ reports: rev(19, 20) }).cut === false);
check('上调 → 不算 cut', targetRevision({ reports: rev(22, 20) }).cut === false);
check('没有上一版目标价时返回 null', targetRevision({ reports: { latest: { target: 20 } } }) === null);
check('上一版为 0 时返回 null（不能拿 0 做分母）', targetRevision({ reports: rev(20, 0) }) === null);
check('没有研报段时返回 null', targetRevision({ reports: null }) === null && targetRevision({}) === null);
check('门槛是 10%', CUT_PCT === 10, String(CUT_PCT));





console.log('\n== 财务层否决：报表两处以上硬伤时，程序的动作也要跟着停');
const gateRun = (verdict) => collectAnalysis(
  { market: stubMarket, store: stubStore, ivSnapshot: ivStub([], null, verdict ? {
    verdict, hard: verdict === '不行' ? 2 : 0,
    hits: verdict === '不行' ? [{ code: 'z', id: 'BUY.z', text: '破产风险分数 0.74，低于一点八一属高风险区' }] : [],
  } : null) },
  'sz002739',
  { paid: true },
);
const gBlocked = await gateRun('不行');
check('财务判「不行」→ 不建仓（不再说「可以分批建仓」）',
  gBlocked.data?.decision?.stance?.key === 'wait-finance', `${gBlocked.data?.decision?.stance?.side}/${gBlocked.data?.decision?.stance?.key}`);
check('结论里带着财务那一层', gBlocked.data?.decision?.finance?.verdict === '不行'
  && gBlocked.data?.decision?.finance?.hard === 2, JSON.stringify(gBlocked.data?.decision?.finance ?? null).slice(0, 60));
const lineFin = renderFacts(gBlocked.data).find((x) => /DEC\.financeBlock/.test(x)) ?? '';
check('事实表把它和财务那一栏接上', /财务层挡住/.test(lineFin) && /2 条报表硬伤/.test(lineFin), lineFin.slice(0, 60));
check('事实表引用具体那一条硬伤', /破产风险分数/.test(lineFin), '');
check('放行 DEC.financeBlock 编号并能替换', allowedIds(gBlocked.data).has('DEC.financeBlock')
  && !humanize('见 DEC.financeBlock', idLabels(gBlocked.data)).includes('DEC.financeBlock'),
  (idLabels(gBlocked.data).get('DEC.financeBlock') ?? '').slice(0, 40));
const gOk = await gateRun('可以');
check('财务判「可以」时不出现这一层', !gOk.data?.decision?.finance
  && !renderFacts(gOk.data).some((x) => /DEC\.financeBlock/.test(x)), gOk.data?.decision?.stance?.key);
const gWait = await gateRun('等一下');
check('财务判「等一下」不改动作（它混着估值偏贵，只压解读语气）',
  !gWait.data?.decision?.finance && gWait.data?.decision?.stance?.key !== 'wait-finance',
  `${gWait.data?.decision?.stance?.key}`);



console.log('\n== 付费台账：这一天每样付费数据做了什么');
const lg = (over) => {
  const data = {
    date: '2026-10-21',
    valuation: { pe: 12.3, pePct: 41 },
    flow: { main1: 1, main5: 2 },
    diagnostics: null,
    diagnosis: { total: 61.7, items: [] },
    reports: { n: 20, targetN: 20, targetMedian: 20, targetMedianRecent: 20, latest: { date: '2026-10-21', target: 20, targetPrev: 20 } },
    announcements: { n: 20, risks: [], riskCount: 0 },
    buyGate: { verdict: '可以', hard: 0, hits: [] },
    ...over,
  };
  return paidLedger({ iv: { ok: true, data }, decision: over.__dec ?? { stance: { key: 'build' } } });
};
check('没付费 → 台账为 null（不是「一项都没用上」）', paidLedger({ iv: null }) === null);
check('付费配了但取数失败 → 说「这次没取到」', paidLedger({ iv: { ok: false } }).failed === true);
const L0 = lg({});
check('没有哪项改动作时说「没有改变动作」', L0.changed.length === 0 && /没有改变动作/.test(ledgerLine(L0)), ledgerLine(L0));
check('只做参照的项按名单列出', L0.observe.includes('个股诊断') && L0.observe.includes('资金流'), L0.observe.join('、'));
// 财务否决
const L1 = lg({ __dec: { stance: { key: 'wait-finance' }, finance: { hard: 2 } } });
check('财务否决记成「否决」且点名条数', L1.changed[0]?.key === 'finance' && /2 条报表硬伤/.test(L1.changed[0].text), ledgerLine(L1));
// 「等一下」不算改动作 —— 它只压解读语气
const L2 = lg({ buyGate: { verdict: '等一下', hard: 1, hits: [] }, __dec: { stance: { key: 'build' } } });
check('财务「等一下」不算改动作', L2.changed.length === 0, ledgerLine(L2));
// 公告：有公告但没硬风险，不算改动作
const L3 = lg({ announcements: { n: 20, risks: [], riskCount: 0 } });
check('有公告但没有硬风险时不记成否决', L3.changed.length === 0, ledgerLine(L3));
const L4 = lg({ __dec: { stance: { key: 'wait-risk-event' }, risk: { veto: true, days: 30, items: [{ date: '2026-10-12', risk: '立案调查', ageDays: 9 }] } } });
check('公告硬风险记成否决并带日期与类型', L4.changed[0]?.key === 'announcements' && /立案调查/.test(L4.changed[0].text), ledgerLine(L4));
// 形状回归：`collectAnalysis` 存进 `A.iv` 的是**数据本身**（`iv.data`），不是外层 `{ok, data}` 快照。
// 台账曾经只认外层形状，于是真实付费数据上永远读到空对象 —— 屏幕上那句「付费数据今天没有改变动作」
// 其实是一句写死的话。这组断言把两种形状都钉住，缺一种就会重新退回那个 bug。
const dataShape = {
  date: '2026-10-21',
  valuation: { pe: 12.3, pePct: 41 },
  flow: { main1: 1, main5: 2 },
  diagnosis: { total: 61.7, items: [] },
  reports: { n: 20, targetN: 20, targetMedian: 20, targetMedianRecent: 20, latest: { date: '2026-10-21', target: 20, targetPrev: 20 } },
  announcements: { n: 20, risks: [], riskCount: 0 },
  buyGate: { verdict: '可以', hard: 0, hits: [] },
  fin: { hard: 2 },
  margin: { balance: 1, chg5: 2 },
  dtBoard: { n: 1 },
  holders: { n: 1 },
  sentiment: { n: 1 },
  inst: { n: 1 },
};
const decFin = { stance: { key: 'wait-finance' }, finance: { hard: 2 } };
const Lraw = paidLedger({ iv: { ok: true, data: dataShape }, decision: decFin });
const Lbare = paidLedger({ iv: dataShape, decision: decFin });
check('台账认外层快照（{ok,data}）形状', Lraw.changed[0]?.key === 'finance', ledgerLine(Lraw));
check('台账也认裸数据（A.iv = iv.data）形状', Lbare.changed[0]?.key === 'finance', ledgerLine(Lbare));
check('两种形状给出的结论一致', JSON.stringify(Lraw.changed) === JSON.stringify(Lbare.changed), ledgerLine(Lbare));
check('裸数据形状下不再把已有的项报成「没取到」', Lbare.absent.length === 0, Lbare.absent.join('、'));
// 一致预期：两处降级要分清是哪一处
const L5 = lg({ __dec: { stance: { key: 'build-consensus' }, consensus: { gapPct: -8.5, usable: true, n: 29 } } });
check('目标价低于现价 → 记成降档，并写明差距', L5.changed[0]?.effect === 'downgrade' && /8\.5/.test(L5.changed[0].text), ledgerLine(L5));
const L6 = lg({ __dec: { stance: { key: 'build-consensus-cut' }, consensus: { gapPct: 30, usable: true, n: 29, revision: { pct: -42.4, cut: true } } } });
check('研报下调 → 记成降档，并写明幅度', L6.changed[0]?.effect === 'downgrade' && /42\.4/.test(L6.changed[0].text), ledgerLine(L6));
const L7 = lg({ __dec: { stance: { key: 'build' }, consensus: { gapPct: 36, usable: true, n: 29 } } });
check('目标价高于现价时不记改动作，并说明不改结论', L7.changed.length === 0, ledgerLine(L7));
// 缺项
const L8 = lg({ valuation: null, flow: null, diagnosis: null, reports: null, __dec: { stance: { key: 'build' } } });
check('没取到的项单独列，不混进「只做参照」', L8.absent.includes('估值分位') && !L8.observe.includes('估值分位'), L8.absent.join('、'));
check('台账每一行都有中文名', [...L8.observe, ...L8.absent].every((x) => /[\u4e00-\u9fa5]/.test(x)));




console.log('\n== 改口条件：一屏只有一条，且它必须真的能改动作');
// 这个模块的每一条分支都要能回答「哪个数变了、改成什么」，否则用户盯的不是一个可执行的条件
const KV = [{ id: 'K.entry', price: 8.35 }, { id: 'K.stop', price: 7.69 }, { id: 'K.mkt20', price: 3813.14 }];
const ib = (o) => invalidationFor({ close: 8.04, up: 8.67, down: 7.69, pUp: 36.4, exit: { stop: 7.69, stopId: 'S.lo20' }, keys: KV, ...o });
const kb = ['kind', 'price', 'id', 'dir', 'becomes', 'why'];

// 空仓：已经说可以建仓 → 失效点是止损；还在等 → 失效点要看是哪一道门
const b1 = ib({ side: 'build' });
check('建仓的改口条件是止损价（下破即不建仓）', b1.kind === 'price' && b1.price === 7.69 && b1.dir === '下' && b1.becomes === '不建仓', JSON.stringify(b1).slice(0, 80));
check('试仓与建仓同一条（都按止损作废）', ib({ side: 'build-trial' }).price === b1.price);
check('没有止损价时不给条件（宁可没有，也不给假的）', ib({ side: 'build', exit: {} }) === null);
const w1 = ib({ side: 'wait', key: 'wait-ev', evPoint: -0.1 });
check('期望值门给出「回到哪个价以下才划算」', w1.kind === 'price' && w1.price < 8.04 && w1.dir === '下', JSON.stringify(w1).slice(0, 70));
check('期望只是打平时不给触发价，直接说「没优势」', ib({ side: 'wait', key: 'wait-ev', evPoint: -0.01 }).kind === 'none');
const w2 = ib({ side: 'wait', key: 'wait-regime' });
check('大盘门挂在指数上，不拿本票的价冒充', w2.kind === 'index' && w2.price === 3813.14 && w2.id === 'K.mkt20');
check('财务门只能等财报，没有价格能表达它', ib({ side: 'wait', key: 'wait-finance' }).kind === 'finance');
check('事件门只能等事情有结论', ib({ side: 'wait', key: 'wait-risk-event' }).kind === 'event');

// 持有：加仓与持有都以止损为失效点；减/走要给「什么价买回来」
check('持有的失效点是止损（下破即离场）', ib({ side: 'hold' }).becomes === '离场');
check('加仓的失效点也是止损', ib({ side: 'add', key: 'add-ok' }).becomes === '离场');
const t1 = ib({ side: 'trim' });
check('减仓要说清什么价买回来', t1.kind === 'price' && t1.price === 8.35 && t1.dir === '上', JSON.stringify(t1).slice(0, 70));
check('离场同样给买回价', ib({ side: 'exit' }).price === 8.35);
check('拿不到加仓触发价时不编一个', ib({ side: 'exit', keys: [] }) === null);

// 每个分支的字段都齐全（界面与事实表按这几个字段渲染）
const all = [b1, w1, w2, ib({ side: 'wait', key: 'wait-finance' }), ib({ side: 'wait', key: 'wait-risk-event' }), t1];
check('每条条件都带 kind/becomes/why 三件套', all.every((x) => x && kb.every((k) => k in x)));
check('每条条件都不返回 undefined 的价格字段', all.every((x) => x.price === null || Number.isFinite(x.price)));
check('指数/事件/财报类不带价格', [w2, ib({ side: 'wait', key: 'wait-finance' })].every((x) => x.kind === 'index' || x.price === null));
check('指数门那一句写「点」不写「元」', invalidationLine(w2, '继续等').includes('点'));
check('价格门那一句写「元」', invalidationLine(b1, '建仓').includes('元'));
check('没有条件时那一句也诚实（不给数）', invalidationLine(ib({ side: 'wait', key: 'wait-ev', evPoint: -0.01 }), '继续等').includes('没有触发价'));
check('动作词能翻译六种动作', ['build', 'build-trial', 'add', 'hold', 'trim', 'exit'].every((s) => typeof actionWord(s, s) === 'string' && actionWord(s, s)));




console.log('\n== 照着做十次：把概率换成次数（含连亏）');
// 连亏概率不能给 p^k —— 那是「指定那 k 次都亏」，用户问的是「这十次里会不会遇到」
{
  const brute = (p, k, n) => { // 按概率加权的穷举，作为递推的对照
    let hit = 0;
    for (let mask = 0; mask < 2 ** n; mask += 1) {
      let run = 0, ok = false, w = 1;
      for (let i = 0; i < n; i += 1) {
        const lose = (mask >> i) & 1;
        w *= lose ? p : 1 - p;
        if (lose) { run += 1; if (run >= k) ok = true; } else run = 0;
      }
      if (ok) hit += w;
    }
    return hit;
  };
  let mism = 0;
  for (const p of [0.1, 0.3, 0.5, 0.7, 0.364]) for (const k of [2, 3, 4]) for (const n of [4, 6, 8, 10]) {
    if (Math.abs(streakProb(p, k, n) - brute(p, k, n)) > 1e-12) mism += 1;
  }
  check('连亏概率与加权穷举一致（60 组）', mism === 0, `${mism} 组不一致`);
  check('p=1 时只要 n≥k 就一定连亏', streakProb(1, 2, 10) === 1 && streakProb(1, 3, 2) === 0);
  check('k 大于 n 时概率为 0', streakProb(0.5, 11, 10) === 0);

  const o = outcomeStats({ tree: { pUp: 50.2, pDown: 33.7, pFlat: 16.1 }, sizing: { riskBudgetPct: 1 }, ratio: 0.78, evPoint: 0.03, side: 'build' });
  check('十次里的次数按概率四舍五入', o.nWin === 5 && o.nLose === 3 && o.nFlat === 2, `${o.nWin}/${o.nLose}/${o.nFlat}`);
  check('合计用历史口径（十次 × 每次期望）', o.totalR === 0.3, String(o.totalR));
  check('同时给出计划口径，差额可解释', o.planTotalR === 0.55, String(o.planTotalR));
  check('金额按单笔风险换算', o.totalPct === 0.3, String(o.totalPct));
  check('连亏只报概率 ≥5% 的那一档', o.maxLoseStreak === 4 && o.streakPct === Math.round(streakProb(0.337, 4, 10) * 1000) / 10, `${o.maxLoseStreak}/${o.streakPct}`);
  check('一句话里三个数都在', /5 次赚/.test(outcomeLine(o)) && /合计/.test(outcomeLine(o)) && /连亏/.test(outcomeLine(o)), outcomeLine(o));
  check('空仓等待时不给「做十次」的数（那等于鼓励动手）', outcomeStats({ tree: { pUp: 50, pDown: 34, pFlat: 16 }, side: 'wait' }) === null);
  check('缺概率时不编一个', outcomeStats({ tree: {}, side: 'build' }) === null);
  check('没有单笔风险时不给金额（不假装知道本金）', outcomeStats({ tree: { pUp: 50, pDown: 34, pFlat: 16 }, ratio: 1, side: 'build' }).totalPct === null);
}



console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
process.exitCode = fail === 0 ? 0 : 1;
