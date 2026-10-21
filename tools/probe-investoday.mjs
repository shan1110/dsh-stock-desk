/**
 * 今日投资接口探针（开发用）
 *
 * 用法：
 *   node tools/probe-investoday.mjs                 # 只算账，不发请求（默认）
 *   node tools/probe-investoday.mjs --yes           # 真打，会扣额度
 *   node tools/probe-investoday.mjs --yes --only=stock/finance/valuation
 *
 * 为什么需要它：`docs/调研-今日投资-Skill与全量接口.md` 里那 12 个待接接口，
 * 字段名是从官方 `openapi.json` 抄的，但**单位、量纲、方向（排名 0-100 是高还是低）**
 * 只能靠真实返回确认。没有这一步就写解析代码，等于照着文档猜口径。
 *
 * 设计上刻意「只读不改」：不写配置、不碰 K 线、只打一只票的 12 个接口，
 * 跑一次约 79 次额度，跑完把每个接口的第一行字段打出来，人工核一遍再写代码。
 *
 * @author cai shan
 * @date 2026-10-21 21:20
 */

import { createStore } from '../lib/store.js';

const YES = process.argv.includes('--yes');
const onlyArg = process.argv.find((a) => a.startsWith('--only='));
const ONLY = onlyArg ? onlyArg.slice('--only='.length) : null;
/** 探针只打这一只票：它有持仓、有研报、有亏损、又刚被下调预测，字段最容易暴露口径问题 */
const CODE = '601127';

/** 待验证清单：path / method / 额度倍数 / 参数 / 为什么值得接 */
const TARGETS = [
  { path: '/stock/basic-info', method: 'POST', quota: 1, body: { stockCode: CODE }, why: '行业与主营业务（异动归因、同行对比都要它）' },
  { path: '/stock/special-notices', method: 'GET', quota: 1, query: { stockCode: CODE }, why: 'ST/退市等一票否决项，最便宜的接口' },
  { path: '/stock/finance/valuation', method: 'GET', quota: 2, query: { stockCode: CODE }, why: 'PEG + 行业排名【0-100】+ 历史行业排名（方向待验）' },
  { path: '/stock/finance/valuation-hist', method: 'GET', quota: 2, query: { stockCode: CODE, type: 2 }, why: '估值历史序列（type 取值待验）' },
  { path: '/stock/finance/profit-ability', method: 'GET', quota: 2, query: { stockCode: CODE }, why: 'ROE/毛利率 + 排名 + 盈利能力综合得分' },
  { path: '/stock/finance/growth-ability', method: 'GET', quota: 2, query: { stockCode: CODE }, why: '三年 EPS/收入增速 + 排名 + 成长能力综合得分' },
  { path: '/stock/finance/financial-strength', method: 'GET', quota: 2, query: { stockCode: CODE }, why: '利息保障倍数、现金负债率（财务分析阈值表要用）' },
  { path: '/stock/finance/industry-compare', method: 'GET', quota: 2, query: { stockCode: CODE, type: 1, key: 1 }, why: '同行排名（type/key 枚举待验）' },
  { path: '/stock/margin-trades', method: 'POST', quota: 2, body: { stockCode: CODE, pageNum: 1, pageSize: 3 }, why: '个股融资融券（上一轮误用了基金口径）' },
  { path: '/stock/dt-details', method: 'POST', quota: 2, body: { stockCode: CODE, pageNum: 1, pageSize: 3 }, why: '龙虎榜（异动归因里「谁在买」的硬证据）' },
  { path: '/research/sentiment', method: 'POST', quota: 10, body: { stockCode: CODE, pageNum: 1, pageSize: 5 }, why: '研报舆情：核心内容/观点/机会/风险/情绪分(-5~5)/关联度' },
  { path: '/report/vector-search', method: 'POST', quota: 10, query: { stockCode: CODE, topK: 3 }, body: { query: '毛利率下滑的原因' }, why: '研报原文片段（RAG），一次调用返回 topK 段' },
];

const BASE = 'https://data-api.investoday.net/data';

async function callApi(t, apiKey) {
  const url = new URL(BASE + t.path);
  for (const [k, v] of Object.entries(t.query ?? {})) url.searchParams.set(k, String(v));
  const started = Date.now();
  const res = await fetch(url, {
    method: t.method,
    headers: { apiKey, Accept: 'application/json', ...(t.body ? { 'Content-Type': 'application/json; charset=utf-8' } : {}) },
    ...(t.body ? { body: JSON.stringify(t.body) } : {}),
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 下面按原文报错 */ }
  return { status: res.status, json, text, ms: Date.now() - started };
}

/** 只打第一行、只打 12 个字段：探针是用来读口径的，不是用来导数据的 */
function preview(json) {
  const d = json?.data;
  const row = Array.isArray(d) ? d[0] : (d && typeof d === 'object' ? d : null);
  if (!row) return '(没有 data)';
  const entries = Object.entries(row).slice(0, 14).map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v).slice(0, 40) : String(v)?.slice(0, 40)}`);
  return entries.join('  ');
}

// createStore().load() 直接返回配置本体（不是 { config }）—— 这里曾经写错一次，
// 结果探针在「明明配了 key」的情况下报「没有配置 apiKey」，看起来像配置丢了
const cfg = await createStore().load();
const apiKey = String(process.env.IV_KEY ?? cfg?.investoday?.apiKey ?? '').trim();

console.log(`探针目标：${CODE}`);
console.log(`待验证接口：${TARGETS.length} 个（只算「本轮要新增」的那批，不含已实现的 5 个）`);
const total = TARGETS.reduce((a, t) => a + t.quota, 0);
console.log(`预计消耗：${total} 次额度${ONLY ? `（--only 只跑 ${ONLY}）` : ''}`);
if (!apiKey) console.log('注意：没有配置 apiKey（跑 --yes 会被拒）');
if (!YES) {
  console.log('\n这是干跑。确认要花额度时加 --yes。清单：');
  for (const t of TARGETS) console.log(`  ${String(t.quota).padStart(2)}× ${t.method.padEnd(4)} ${t.path.padEnd(38)} ${t.why}`);
  process.exit(0);
}

let spent = 0;
const results = [];
for (const t of TARGETS) {
  if (ONLY && t.path !== `/${ONLY}` && t.path !== `/${ONLY}/`) continue;
  try {
    const r = await callApi(t, apiKey);
    const code = r.json?.code;
    const ok = code === 0;
    if (ok) spent += t.quota;
    results.push({ path: t.path, ok, code, status: r.status, ms: r.ms });
    console.log(`\n${ok ? 'PASS' : 'FAIL'} ${t.method} ${t.path}  HTTP ${r.status} code=${code ?? '-'} ${r.ms}ms`);
    if (ok) {
      console.log('   第一行：' + preview(r.json));
    } else {
      console.log('   返回：' + String(r.json?.message ?? r.text).slice(0, 200));
      // 额度用尽就没必要继续打了：后面的只会重复同一个错误
      if (/资源包|额度/.test(String(r.json?.message ?? ''))) {
        console.log('\n额度已用尽，剩余接口跳过。');
        break;
      }
    }
  } catch (e) {
    results.push({ path: t.path, ok: false, error: e?.message ?? String(e) });
    console.log(`\nERR  ${t.method} ${t.path}  ${e?.message ?? e}`);
  }
}

console.log(`\n合计：${results.filter((r) => r.ok).length} 个成功 / ${results.length} 个试过，消耗约 ${spent} 次额度`);
console.log('下一步：把成功的接口的字段与量纲写进 lib/investoday.js，失败的按其错误码决定「参数错」还是「接口没了」。');
