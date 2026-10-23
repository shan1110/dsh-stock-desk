/**
 * 提示词覆盖核查：程序算出来的「有编号的结论」里，有几类提示词压根没给用法。
 * 用法：node tools/prompt-coverage.mjs
 *
 * 为什么要有这个工具。模型能说的范围 = 提示词里提到过的编号。程序算了一条结论、
 * 给了编号、也放进了白名单，但提示词没提 —— 模型就不知道它可以拿这条来说什么，
 * 于是文案永远停在那几句套话上。用户说的「文案上太局限」，一半是这个原因：
 * 不是模型不会说，是没人告诉它能说什么。
 *
 * 两级口径，缺一不可：
 * ① 可用性（菜单级）：编号有没有出现在「今天能引用的编号」菜单里。缺了它，模型根本不知道有这个数；
 * ② 用法（规则级）：系统提示词有没有讲「这条编号能拿来说什么」。缺了它，模型知道有这个名字，
 *    但不知道该说什么 —— 上一轮实测 43 条编号正是这种状态（菜单里有、规则里一次没提）。
 *
 * 规则级按类（前缀）判断，不逐条点名：提示词里写「AN.d0~d2」「PV 组」是正常表达，
 * 逐条要求只会把提示词写成一串编号，反而更难读。
 * 位置类编号（S / R / K / C2 / BASE / P / MK）不要求：它们是事实行，讲清「怎么引用」就够。
 */

import { readFileSync } from 'node:fs';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';
import { SYSTEM_PROMPT, allowedIds, idMenu, idLabels } from '../lib/narrate.js';

const fixtures = ['sz002739', 'sh600519'];
const JUDGMENT = ['DEC', 'SC', 'OP', 'BR', 'HZ', 'WT', 'RG', 'LD', 'PV', 'SD', 'PN', 'DIST', 'PB', 'AN', 'INV', 'OC', 'BB', 'SS', 'MS', 'HC'];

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
const missingMenu = new Map();
// 编进菜单却没有标签的编号：模型引用它时换不成文字，界面上会露出 `PD.note` 这种键名
const noLabel = new Map();
const seenGroups = new Set();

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
    const all = allowedIds(r.data);
    const menu = idMenu(all).join('\n');
    const labels = idLabels(r.data);
    for (const id of all) if (!labels.has(id)) noLabel.set(id, (noLabel.get(id) ?? 0) + 1);
    for (const id of [...all].filter((x) => JUDGMENT.includes(x.split('.')[0]))) {
      total += 1;
      seenGroups.add(id.split('.')[0]);
      if (!menu.includes(id)) missingMenu.set(id, (missingMenu.get(id) ?? 0) + 1);
    }
  }
}

const groups = [...seenGroups].sort();
const noUsage = groups.filter((g) => !SYSTEM_PROMPT.includes(g));
const exampleIds = [...new Set([...missingMenu.keys()])].sort();

console.log(`\n结论类编号共出现 ${total} 次，涉及 ${groups.length} 类`);
console.log(`  可用性（菜单）：${exampleIds.length ? `${exampleIds.length} 条没进菜单` : '全部进菜单'}`);
if (exampleIds.length) for (const id of exampleIds) console.log(`    缺：${id}`);
console.log(`  用法（规则）：${groups.length - noUsage.length} / ${groups.length} 类在提示词里有说明`);
// 第三级：菜单里有、但换不成文字 —— 模型引用它，界面上就露出 `PD.note` 这种键名
console.log(`  标签（idLabels 覆盖）：${noLabel.size ? `${noLabel.size} 个编号没有标签` : '菜单里每个编号都能换成文字'}`);
if (noLabel.size) for (const id of [...noLabel.keys()].sort()) console.log(`    无标签：${id}`);
if (noUsage.length) {
  console.log('    没有任何用法的类：');
  for (const g of noUsage) console.log(`      ${g}`);
}
console.log('');
