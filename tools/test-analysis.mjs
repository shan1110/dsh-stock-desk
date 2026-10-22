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
const ivStub = (risks) => async () => ({
  ok: true,
  quota: 0,
  cached: true,
  ms: 0,
  data: {
    date: LAST,
    announcements: { n: 20, total: 295, risks, riskCount: risks.length, recent: [] },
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

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
process.exitCode = fail === 0 ? 0 : 1;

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

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
process.exitCode = fail === 0 ? 0 : 1;

