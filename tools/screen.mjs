/**
 * 自选一屏：每只票今天的结论与「稳不稳」。
 * 用法：node tools/screen.mjs [--codes=sz002739,sh600519] [--paid] [--limit=12]
 *
 * 不传 codes 就读配置文件里的自选分组（不含指数：指数不做买卖动作）。
 * 默认只用免费档，不花额度；加 --paid 才取今日投资（有缓存就命中缓存）。
 */

import { collectAnalysis } from '../lib/analysis.js';
import { createMarket } from '../lib/market.js';
import { createStore } from '../lib/store.js';
import { screenOne, screenSort, screenLine } from '../lib/screen.js';
import { investodaySnapshot } from '../lib/investoday.js';

const args = process.argv.slice(2);
const arg = (n, d) => {
  const hit = args.find((x) => x.startsWith(`--${n}=`));
  return hit ? hit.split('=')[1] : d;
};
const paid = args.includes('--paid');
const limit = Math.max(1, Math.min(30, Number(arg('limit', '12')) || 12));

const store = createStore();
const cfg = await store.load();
const codesArg = arg('codes', '');
const codes = codesArg
  ? codesArg.split(',').map((x) => x.trim()).filter(Boolean)
  : (cfg.groups ?? [])
    .filter((g) => g.id !== 'index' && !/指数/.test(g.name ?? ''))
    .flatMap((g) => g.items ?? [])
    .slice(0, limit);

if (!codes.length) {
  console.log('自选里没有可分析的票（指数不做买卖动作）');
  process.exit(0);
}

const market = createMarket({});
const iv = paid
  ? async (code) => investodaySnapshot(code, { apiKey: cfg.investoday?.apiKey, noCache: false })
  : async () => ({ ok: false, code: 'FREE', error: '未开付费档' });

const started = Date.now();
const rows = [];
for (const code of codes) {
  // eslint-disable-next-line no-await-in-loop
  const r = await collectAnalysis({ market, store, ivSnapshot: iv }, code, { paid });
  rows.push(screenOne(r.ok ? r.data : null, {
    code,
    name: r.ok ? (r.data?.name ?? null) : null,
    error: r.ok ? null : String(r.error ?? '失败').slice(0, 60),
  }));
}

const sorted = screenSort(rows);
const fmt = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');
console.log(`\n自选一屏（${paid ? '含付费档' : '只用免费档'}，${((Date.now() - started) / 1000).toFixed(1)} 秒）`);
console.log('代码'.padEnd(9) + '名称'.padEnd(10) + '结论'.padEnd(10) + '上方'.padStart(7) + '下方'.padStart(7) + '胜率'.padStart(7) + '期望'.padStart(8) + '边缘'.padStart(6));
const LABEL = { build: '建仓', 'build-trial': '试仓', add: '加仓', hold: '持有', trim: '减仓', exit: '离场', wait: '等' };
for (const r of sorted) {
  if (!r.ok) {
    console.log(`${String(r.code).padEnd(9)}${String(r.name ?? '').slice(0, 8).padEnd(10)}${'没算出来'.padEnd(10)}${r.error ?? ''}`);
    continue;
  }
  console.log(`${String(r.code).padEnd(9)}${String(r.name ?? '').slice(0, 8).padEnd(10)}${(LABEL[r.side] ?? r.side).padEnd(10)}`
    + `${fmt(r.upPct) + '%'}`.padStart(7) + `${fmt(r.downPct) + '%'}`.padStart(7)
    + `${fmt(r.pUp, 1) + '%'}`.padStart(7) + `${fmt(r.ev)}R`.padStart(8) + `${r.edge ? '是' : ''}`.padStart(6));
}
console.log(`\n${screenLine(sorted)}`);
const edges = sorted.filter((r) => r.ok && r.edge);
if (edges.length) {
  console.log('\n结论在边缘的几只（明天数据一变就可能改口）：');
  for (const r of edges) console.log(`  ${r.code}：${r.edgeWhy ?? ''}`);
}
console.log('');
