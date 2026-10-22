/**
 * 提示词覆盖核查：程序算出来的「有编号的结论」里，有多少条提示词压根没提过。
 * 用法：node tools/prompt-coverage.mjs
 *
 * 为什么要有这个工具。模型能说的范围 = 提示词里提到过的编号。程序算了一条结论、
 * 给了编号、也放进了白名单，但提示词没提 —— 模型就不知道它可以拿这条来说什么，
 * 于是文案永远停在那几句套话上。用户说的「文案上太局限」，一半是这个原因：
 * 不是模型不会说，是没人告诉它能说什么。
 *
 * 判定口径：
 * ① 结论类编号（DEC / SC / OP / BR / HZ / WT / RG / LD / PV / SD / PN / DIST / PB / AN / INV / OC / BB）
 *    必须出现在提示词里，缺一条就是一条「说不出」的结论。
 * ② 位置类编号（S / R / K / C2 / BASE / P / MK）不要求：它们是事实行，提示词里
 *    只要讲清「怎么引用」，不必逐个点名。
 */

import { readFileSync } from 'node:fs';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';
import { SYSTEM_PROMPT, allowedIds, idMenu } from '../lib/narrate.js';

const fixtures = ['sz002739', 'sh600519'];
const JUDGMENT = ['DEC', 'SC', 'OP', 'BR', 'HZ', 'WT', 'RG', 'LD', 'PV', 'SD', 'PN', 'DIST', 'PB', 'AN', 'INV', 'OC', 'BB'];

const marketFor = (fx) => ({
  async kline(c, o = {}) {
    if (c === INDEX_CODE) return { ok: true, candles: fx.index.candles, deepOk: true, name: '上证指数' };
    if (o.period === 'week') return { ok: true, candles: fx.week.candles };
    return { ok: true, candles: fx.day.candles, deepOk: true };
  },
  async session() { return fx.session ?? { open: true }; },
  async overview() { return null; },
});
const storeFor = (positions) => ({
  async load() { return { investoday: { apiKey: 'k', enabled: true }, positions }; },
  async save() {},
});

let total = 0;
const missing = new Map();
for (const code of fixtures) {
  const fx = JSON.parse(readFileSync(`tools/fixtures/${code}.json`, 'utf8'));
  for (const [label, positions] of [['空仓', {}], ['持仓', { [code]: { held: true, cost: Number(fx.day.candles.at(-1).close), shares: 2000 } }]]) {
    // eslint-disable-next-line no-await-in-loop
    const r = await collectAnalysis({
      market: marketFor(fx),
      store: storeFor(positions),
      ivSnapshot: async () => (fx.paid ? { ok: true, cached: true, quota: 0, data: fx.paid.data } : { ok: false, code: 'FREE' }),
    }, code, {});
    if (!r.ok) { console.log(`${code}/${label} 算不出来：${r.error}`); continue; }
    const ids = [...allowedIds(r.data)].filter((x) => JUDGMENT.includes(x.split('.')[0]));
    // 模型实际看到的是「骨架 + 编号菜单」：只查骨架会误报（菜单正是补这块的）
    const seen = [SYSTEM_PROMPT, ...idMenu(allowedIds(r.data))].join('\n');
    for (const id of ids) {
      total += 1;
      if (!seen.includes(id)) missing.set(id, (missing.get(id) ?? 0) + 1);
    }
  }
}

const uniq = [...missing.keys()].sort();
const uniqCount = missing.size;
console.log(`\n结论类编号共出现 ${total} 次，其中 ${uniqCount} 条未被「骨架 + 编号菜单」提到`);
if (!uniq.length) console.log('  全部覆盖（每条结论模型都知道能说）');
else {
  console.log('  未被提示词提到的编号：');
  for (const id of uniq) console.log(`    ${id}（${missing.get(id)} 次）`);
}
console.log('');
