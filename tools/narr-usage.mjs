/**
 * 菜单利用率：这几次解读，把「能说的」说了多少。
 * 用法：node tools/narr-usage.mjs [--limit=50] [--all]
 *
 * 为什么要有这个工具。上一轮把 47 条「算出来却没说法」的编号补进了提示词，但
 * 「模型是不是真的用了」只能从真实输出里数。没有这一步，「文案变宽了」就只是一句感觉。
 *
 * 读的是本机记录（与配置同目录的 narrations.jsonl），不联网、不花钱：
 *   每次解读一行：菜单里有多少编号、实际用了哪些。
 *
 * 输出：
 * ① 总体利用率与各结论下（wait/trim/...）的平均用量；
 * ② 最常用的编号 —— 那几句就是现在文案的骨架；
 * ③ 从没被用过的编号 —— 下一轮该动的地方（补规则，或者删掉这条结论）。
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { readNarrations, summarizeNarrations, narrLogPath } from '../lib/narrlog.js';
import { allowedIds } from '../lib/narrate.js';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';

const args = process.argv.slice(2);
const arg = (n, d) => {
  const hit = args.find((x) => x.startsWith(`--${n}=`));
  return hit ? hit.split('=')[1] : d;
};
const limit = Number(arg('limit', '50')) || 50;

/**
 * 把「本工具默认目录」与「各 profile 目录」的记录合起来读。
 *
 * 为什么必须合：记录落在哪个目录取决于**谁调的**。
 * 宿主进程里跑的解读走 resolveDataDir()，落到 ~/.dsh/stock-desk/；
 * 而 tools/narrate-once.mjs 带 dir 参数，落到 ~/.dsh/profiles/<名>/stock-desk/。
 * 只看一个目录，就会把另一边的样本漏掉 —— 实测 80 条在 profile、宿主新跑的落在默认目录，
 * 两边分开数，利用率就永远算不准。
 *
 * @returns {{rows: object[], files: string[]}} 按 at 倒序去重后的记录与来源文件
 */
function mergedRows() {
  const files = new Set();
  const def = narrLogPath();
  if (existsSync(def)) files.add(def);
  // 宿主进程里的 resolveDataDir() 不认 DSH_PROFILE_DIR，会落到这里；不显式加就漏掉真跑的那几行
  const hostDefault = join(homedir(), '.dsh', 'stock-desk', 'narrations.jsonl');
  if (existsSync(hostDefault)) files.add(hostDefault);
  const prof = join(homedir(), '.dsh', 'profiles');
  try {
    for (const name of readdirSync(prof)) {
      const f = join(prof, name, 'stock-desk', 'narrations.jsonl');
      if (existsSync(f)) files.add(f);
    }
  } catch { /* 没有 profiles 目录就只读默认那个 */ }
  const seen = new Set();
  const rows = [];
  for (const f of files) {
    let text = '';
    try { text = readFileSync(f, 'utf8'); } catch { continue; }
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let row = null;
      try { row = JSON.parse(line); } catch { continue; }
      const key = `${row.at ?? 0}|${row.code ?? ''}|${row.used ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(row);
    }
  }
  rows.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  return { rows, files: [...files] };
}

const merged = mergedRows();
const rows = merged.rows.slice(0, limit);
const path = merged.files.join('  +  ') || narrLogPath();
console.log(`\n记录文件：${path}`);
if (!rows.length) {
  console.log('还没有记录。跑一次真实解读（点「分析」）之后，这里就会有数据。');
  console.log('为什么不在测试里造样本：造出来的样本只能证明工具会算，证明不了模型会写。\n');
  process.exit(0);
}

// 菜单基准：拿离线夹具算一次「此刻可用编号」，用来判断「从没被用过」
let menuIds = [];
try {
  const fx = JSON.parse(readFileSync('tools/fixtures/sz002739.json', 'utf8'));
  const market = {
    async kline(c, o = {}) {
      if (c === INDEX_CODE) return { ok: true, candles: fx.index.candles, deepOk: true };
      if (o.period === 'week') return { ok: true, candles: fx.week.candles };
      return { ok: true, candles: fx.day.candles, deepOk: true };
    },
    async session() { return { session: fx.session } ?? { open: true }; },
    async overview() { return null; },
  };
  const store = { async load() { return { investoday: { apiKey: 'k', enabled: true }, positions: {} }; }, async save() {} };
  const r = await collectAnalysis({ market, store, ivSnapshot: async () => ({ ok: true, cached: true, quota: 0, data: fx.paid.data }) }, fx.code, {});
  if (r.ok) menuIds = [...allowedIds(r.data)];
} catch { /* 夹具不可用就不做「从没被用过」的判断 */ }

const s = summarizeNarrations(rows, menuIds);
console.log(`最近 ${s.n} 次解读：平均可引用 ${s.avgMenu ?? '—'} 条，实际用了 ${s.avgUsed} 条，利用率 ${s.util ?? '—'}%`);
console.log('按结论看：');
for (const [k, v] of Object.entries(s.bySide)) console.log(`  ${k.padEnd(12)} ${v.n} 次，平均用 ${v.avgUsed} 条`);
console.log('\n最常用的编号（这几条就是现在的骨架）：');
for (const [id, n] of s.top) console.log(`  ${id.padEnd(18)} ${n} 次`);
if (menuIds.length) {
  console.log(`\n从没被用过的编号（共 ${s.neverUsed.length} / ${menuIds.length}）：`);
  for (const id of s.neverUsed.slice(0, 40)) console.log(`  ${id}`);
  if (s.neverUsed.length > 40) console.log(`  …另外 ${s.neverUsed.length - 40} 条`);
  console.log('\n读法：从没被用过 ≠ 没用。可能是模型没想到（该补规则），也可能是这条结论本来就不该说（该删）。');
}
console.log('');
