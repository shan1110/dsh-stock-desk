/**
 * 端到端实盘校验：真的打一次今日投资，看新接的财务/调研/ST 那几节出来长什么样。
 *
 * 为什么要单独一个脚本而不是并进单测：单测用夹具（`.probe/raw`）跑，能验证解析但验证不了
 * 「十几个接口一起打、有的成功有的失败时，事实表还成不成立」。这一步会花 ~47 次额度，
 * 所以必须显式加 `--yes`。
 *
 * 用法：
 *   node tools/live-check.mjs                 # 不算账，不发请求
 *   node tools/live-check.mjs --yes           # 真打
 *   node tools/live-check.mjs --yes sh600519  # 指定股票
 *
 * @author cai shan
 * @date 2026-10-21 18:20
 */

import fs from 'node:fs';
import { createStore } from '../lib/store.js';
import { investodaySnapshot } from '../lib/investoday.js';

const YES = process.argv.includes('--yes');
const code = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'sh601127';

const cfg = await createStore().load();
const apiKey = String(process.env.IV_KEY ?? cfg?.investoday?.apiKey ?? '').trim();
if (!apiKey) {
  console.log('没有配置 apiKey。');
  process.exit(1);
}
if (!YES) {
  console.log(`将打 ${code}：15 个接口 + 同行横截面，预计 47 次额度。加 --yes 执行。`);
  process.exit(0);
}

const t0 = Date.now();
const r = await investodaySnapshot(code, { apiKey, noCache: true });
console.log(`\n耗时 ${Date.now() - t0}ms · 额度 ${r.quota ?? 0} · ok=${r.ok}${r.error ? ` · ${r.error}` : ''}`);
if (!r.ok) process.exit(1);

const d = r.data;
// 落一份快照：以后改事实表排版时用它重放，不必再花一次额度
try {
  fs.mkdirSync('.probe', { recursive: true });
  fs.writeFileSync(`.probe/live-${code}.json`, JSON.stringify(d, null, 2), 'utf8');
} catch { /* 存不下不影响校验 */ }
console.log(`\n出错的分块： ${Object.keys(d.errors ?? {}).length ? JSON.stringify(d.errors, null, 2) : '无'}`);

console.log('\n=== 新增字段体检 ===');
const rows = [
  ['basic.name', d.basic?.name],
  ['basic.sharesFloat', d.basic?.sharesFloat],
  ['notices.hit', d.notices?.hit],
  ['notices.st', d.notices?.st],
  ['fin.valuation.pe', d.fin?.valuation?.pe],
  ['fin.valuation.peRk', d.fin?.valuation?.peRk],
  ['fin.profit.gross', d.fin?.profit?.gross],
  ['fin.profit.roe', d.fin?.profit?.roe],
  ['fin.growth.revGrowth', d.fin?.growth?.revGrowth],
  ['fin.strength.zScore', d.fin?.strength?.zScore],
  ['fin.tables.income.revenue', d.fin?.tables?.income?.revenue],
  ['fin.tables.singleQuarter.netProfit', d.fin?.tables?.singleQuarter?.netProfit],
  ['fin.tables.cash.cfo', d.fin?.tables?.cash?.cfo],
  ['financial', d.financial],
  ['verdicts', (d.verdicts ?? []).map((v) => v.key).join(',')],
  ['inst.date', d.inst?.date],
  ['inst.instCount', d.inst?.instCount],
  ['inst.contentLen', d.inst?.contentLen],
  ['peers', d.fin?.peers ? Object.keys(d.fin.peers).join(',') : null],
];
for (const [k, v] of rows) console.log(`  ${k.padEnd(34)} ${v === null || v === undefined ? '(空)' : String(v).slice(0, 70)}`);

// 事实表的文本必须走真实链路（renderFacts 依赖整份 A：技术指标、命中表、加仓计划…），
// 手搓一个桩 A 会缺字段、验不到真正的渲染。所以第二段直接调 stock_analysis 工具；
// 因为同一个进程里 memo 已经缓存了这只票，这次不会再花额度。
import { createMarket } from '../lib/market.js';
import { buildToolDefs } from '../lib/tools.js';
import { createStore as createStore2 } from '../lib/store.js';

const market = createMarket();
const store2 = createStore2();
const defs = buildToolDefs(market, store2);
const tool = defs.find((t) => t.name === 'stock_analysis');
const out = await tool.execute({ code }, {});
const blocks = out?.blocks ?? [];
console.log('\n=== 事实表（只看今日投资那几节）===');
const text = blocks.map((b) => b.text ?? '').join('\n');
if (!text) {
  console.log(`（工具没出文本：${JSON.stringify(out).slice(0, 300)}）`);
} else {
  const lines = text.split('\n');
  const keep = [];
  let on = false;
  for (const l of lines) {
    if (/^【(特别处理|估值|机构预期|资金与筹码|财务体检|公司怎么说|近期公告)/.test(l)) on = true;
    else if (/^【/.test(l)) on = false;
    if (on || /^(FIN|IR|IV)\./.test(l.trim()) || /^  (FIN|IR|IV)\./.test(l)) keep.push(l);
  }
  console.log(keep.join('\n') || '（没截到今日投资那几节）');
}

