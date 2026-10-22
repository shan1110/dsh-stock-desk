/**
 * 免费档实盘校验：用真实行情跑一遍 collectAnalysis，看新加的那几节在真实数据上成不成立。
 *
 * 为什么要单独一步：夹具是「离线也能跑」的保证，但它也会掩盖真实数据的坑 ——
 * 夹具里指数 K 线一定有、日线一定够长，真实数据里可能缺指数、可能只有几百根。
 * 大盘分档、持有期曲线、止损对照这三节都依赖这两样东西，缺了就会整节消失。
 * 「整节消失」在界面上看起来像「今天没话说」，很难发现，所以要专门看一眼。
 *
 * 只走免费档（不花今日投资额度）。
 *
 * 用法：
 *   node tools/live-analysis.mjs            # 默认 sz002739
 *   node tools/live-analysis.mjs sh600519   # 指定代码
 *
 * @author cai shan
 * @date 2026-10-23 10:05
 */

import { createMarket } from '../lib/market.js';
import { createStore } from '../lib/store.js';
import { collectAnalysis } from '../lib/analysis.js';
import { renderFacts } from '../lib/facts.js';

const code = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'sz002739';
const market = createMarket({});
const store = createStore();

const t0 = Date.now();
const r = await collectAnalysis({ market, store }, code, { paid: false });
if (!r.ok) {
  console.log(`${code} 算不出来：${r.error}`);
  process.exit(1);
}
const A = r.data;
const d = A.decision;
const tree = (d.trees ?? []).find((x) => x.horizon === d.primaryHorizon);
const secs = (s) => ((Date.now() - t0) / 1000).toFixed(1);

console.log(`\n${code} ${A.name ?? ''}　${A.bars} 根日线　${secs()} 秒　免费档`);
console.log(`结论 ${d.stance?.side}　上方 ${d.up?.pct}%　下方 ${d.down?.pct}%　`
  + `先到上方 ${tree?.pUp?.toFixed(1) ?? '—'}%（样本 ${tree?.n ?? 0}）`);

const rows = [
  ['大盘分档', A.mstate ? `${A.mstate.now}（指数位置 ${A.mstate.nowPos}%）三档 ${A.mstate.rows.map((x) => `${x.state}:${x.n}`).join(' ')}` : '没有出现'],
  ['持有期曲线', A.hcurve ? `${A.hcurve.rows.length} 档，期望最高 h${A.hcurve.best?.h ?? '—'}` : '没有出现'],
  ['止损对照', A.stopSens ? `${A.stopSens.rows.length} 档，上方幅度 ${A.stopSens.upPct}（决策层 ${d.up?.pct}）` : '没有出现'],
  ['相似过去', A.analog ? `${A.analog.cases?.length ?? 0} 个案例，持有期 ${A.analog.horizon}` : '没有出现'],
  ['什么情况做什么', A.playbook?.rows?.length ? `${A.playbook.rows.length} 行` : '没有出现'],
];
for (const [k, v] of rows) console.log(`  ${k.padEnd(10)} ${v}`);

const text = renderFacts(A);
console.log(`事实表 ${text.length} 行`);
for (const key of ['【拿几天更好】', '【大盘这样时', '【止损放多远更划算】', '【类似的过去】', '【什么情况做什么】']) {
  console.log(`  ${key} → ${text.some((x) => x.includes(key)) ? '在' : '不在'}`);
}

// 对帐：同一个量只能有一个数（实盘上再验一次，夹具里对得上不代表真实数据也对得上）
const same = (a, b, tol = 0.001) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol;
const checks = [
  ['曲线在决策层那一档与三条走法同数', !A.hcurve || same(A.hcurve.rows.find((x) => x.h === d.primaryHorizon)?.pUp, tree?.pUp)],
  ['止损对照的上方幅度 = 决策层', !A.stopSens || same(A.stopSens.upPct, d.up?.pct)],
  ['大盘分档三档 + 缺数据 = 样本', !A.mstate || A.mstate.rows.reduce((a, b) => a + b.n, 0) + A.mstate.missingSamples === A.mstate.samples],
];
for (const [k, ok] of checks) console.log(`  ${ok ? '✓' : '✗'} ${k}`);
if (checks.some(([, ok]) => !ok)) process.exitCode = 1;
