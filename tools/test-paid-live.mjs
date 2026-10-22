/**
 * 付费档：用一份**真实的今日投资快照**验一遍，一分额度不花。
 *
 * 为什么这份套件必须有：付费那半边一直是「夹具里有、但没人用真数据跑过」的状态。
 * 而付费要花钱，不能靠反复双击页面来验。`.probe/live-sh601127.json` 是 2026-10-21 真的打过
 * 15 个接口留下的快照（quota 49，errors 为空），把它固化成夹具以后，付费这条链路
 * 每次改动都能离线重放。
 *
 * 验四件事：
 * ① 付费才有的那几节真的出现在事实表里（估值 / 机构预期 / 资金与筹码 / 财务体检 / 公司怎么说 / 近期公告）；
 * ② 里面的数是真数，不是 undefined、NaN、空串；
 * ③ 免费档确实没有这几节（否则「免费与付费差不多」这句话就成立了）；
 * ④ 代码算出的买卖门槛（buyGate / sellGate）都带结论，不是「判不了」一片。
 *
 * 用法：node tools/test-paid-live.mjs
 *
 * @author cai shan
 * @date 2026-10-24 19:10
 */

import { readFileSync } from 'node:fs';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';
import { renderFacts } from '../lib/facts.js';

let pass = 0;
let fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  PASS  ${name}${extra ? `  → ${extra}` : ''}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? `  → ${extra}` : ''}`); }
};

const code = 'sh601127';
const lite = JSON.parse(readFileSync(`tools/fixtures/lite/${code}.json`, 'utf8'));
const paid = JSON.parse(readFileSync(`tools/fixtures/paid/${code}.json`, 'utf8'));
const day = lite.day;
const index = lite.index;
const week = lite.week;

const market = {
  async kline(c, o = {}) {
    if (c === INDEX_CODE) return { ok: true, candles: index, deepOk: true, name: '上证指数' };
    if (o.period === 'week') return { ok: true, candles: week };
    return { ok: true, candles: day, deepOk: true };
  },
  async session() { return { open: true }; },
  async overview() { return null; },
  health() { return {}; },
};
// 配置里要「启用且配了 key」，付费那一路才会真的被调用；这里把取数换成夹具
const store = {
  async load() {
    return {
      investoday: { enabled: true, apiKey: 'fixture', valPages: 3, flowDays: 20, reportN: 30, annN: 20 },
      // 有持仓才算得出「卖点下限」；空仓时它本来就该是 null
      positions: { [code]: { held: true, cost: 130, shares: 100 } },
    };
  },
  async save() {},
};
const ivSnapshot = async () => ({ ok: true, data: paid, quota: 0, cached: true });

const runPaid = await collectAnalysis({ market, store, ivSnapshot }, code, { paid: true });
const runFree = await collectAnalysis({ market, store, ivSnapshot }, code, { paid: false });

console.log('\n── 付费档（真实快照 2026-10-21，额度 0）');
check('算得出来', runPaid.ok, runPaid.error ?? '');
const A = runPaid.data;
const text = renderFacts(A).join('\n');

const SECTIONS = ['【估值', '【机构预期', '【资金与筹码', '【财务体检', '【公司怎么说', '【近期公告', '【特别处理'];
console.log('\n── 付费才有的那几节');
for (const sec of SECTIONS) {
  check(`${sec}…】出现`, text.includes(sec), '');
}

console.log('\n── 里面的数是真数');
const BAD = /undefined|NaN|\[object Object\]|：\s*—\s*$/m;
const badLines = text.split('\n').filter((x) => BAD.test(x));
check('没有 undefined / NaN / [object Object]', badLines.length === 0, badLines.slice(0, 2).join(' | '));

// 关键字段逐个点名：这些是付费站的看家数据，缺一个就说明解析没接上
const KEY_FIELDS = [
  ['估值 PE', A.iv?.valuation?.pe],
  ['估值分位', A.iv?.valuation?.pePct],
  ['市值', A.iv?.valuation?.mcap ?? A.iv?.valuation?.totalMv],
  ['机构家数', A.iv?.inst?.instCount],
  ['研报标题', A.iv?.reports?.latest?.title ?? A.iv?.reports?.latest?.org],
  ['目标价', A.iv?.reports?.latest?.target],
  ['主力净流入', A.iv?.flow?.main1],
  ['融资余额', A.iv?.margin?.balance ?? A.iv?.margin?.rzye, 'optional'],
  ['龙虎榜', A.iv?.dtBoard?.date ?? A.iv?.dtBoard?.hit, 'optional'],
  ['舆情', A.iv?.sentiment?.score ?? A.iv?.sentiment?.label, 'optional'],
  ['诊断', A.iv?.diagnosis?.summary ?? A.iv?.diagnosis?.label, 'optional'],
];
for (const [name, v, opt] of KEY_FIELDS) {
  if (opt === 'optional' && (v === undefined || v === null || v === '')) {
    // 这份快照早于那三块接入：没有就是没有，写成「快照里没有」，不装作验过
    console.log(`  SKIP  ${name}：这份 2026-10-21 的快照里没有这一块（那三块是 10-22 才接的）`);
    continue;
  }
  check(`${name} 有值`, v !== undefined && v !== null && v !== '', String(v ?? '（空）').slice(0, 40));
}

console.log('\n── 免费与付费确实不是一回事');
const freeText = renderFacts(runFree.data).join('\n');
check('免费档没有估值那几节', !freeText.includes('【估值'), '');
check('付费档比免费档多出可观的内容', text.length > freeText.length + 800, `免费 ${freeText.length} 字 / 付费 ${text.length} 字`);
check('免费档没有今日投资编号', !/IV\./.test(freeText), '');

console.log('\n── 代码给的买卖门槛');
check('快照里本来没有 buyGate（旧版本写的）', !paid.buyGate, String(paid.buyGate ?? '（没有）'));
check('缺 buyGate 时现算得出财务门槛', typeof A.decision?.finance?.verdict === 'string' && A.decision.finance.verdict.length > 0, `${A.decision?.finance?.verdict}（命中 ${A.decision?.finance?.hard} 条）`);
check('有持仓时卖出下限有结论', typeof A.sellGate?.verdict === 'string' && A.sellGate.verdict.length > 0, String(A.sellGate?.verdict ?? '（空）'));
check('财务体检有结论', Array.isArray(A.iv?.verdicts) && A.iv.verdicts.length > 0, String(A.iv?.verdicts?.length ?? 0));

console.log('\n── 快照本身');
check('快照没有出错的分块', Object.keys(paid.errors ?? {}).length === 0, JSON.stringify(paid.errors ?? {}));
check('快照日期是 2026-10-21', String(paid.date) === '2026-10-21', String(paid.date));

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
