/**
 * 解读层实跑：把「事实表 → 提示词 → 模型 → 校验 → 记录」这条链路真的走一遍。
 *
 * 为什么要这个工具。此前只能证明三件事：提示词里有多少编号（`tools/prompt-coverage.mjs`）、
 * 校验函数拦得住什么（`test-narrate`）、记录文件能读能写。**「模型会不会用这些编号」一直没数据** ——
 * `narrations.jsonl` 是空的。没有这一步，「文案变宽了」就只是一句感觉。
 *
 * 两步走，因为模型不在这个进程里：
 *
 *   node tools/narrate-once.mjs --code=sh600519 --out=D:\tmp\prompt.txt
 *       → 打印菜单规模，把提示词写到文件
 *   （把提示词交给模型，拿回一段 JSON，存成 D:\tmp\narr.json）
 *   node tools/narrate-once.mjs --commit=D:\tmp\narr.json --out=D:\tmp\prompt.txt
 *       → 校验、统计用了哪些编号、追加一行到 narrations.jsonl
 *
 * `--commit` 只信 `--out` 里那份提示词对应的股票与菜单：换一只票重跑提示词，就得用新的提示词提交。
 *
 * @author cai shan
 * @date 2026-10-29 14:05
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';
import { renderFacts } from '../lib/facts.js';
import { allowedIds, buildPrompt, validateNarration, humanize, idLabels, SYSTEM_PROMPT } from '../lib/narrate.js';
import { recordNarration, narrLogPath } from '../lib/narrlog.js';
import { auditAnalysis, idsInText } from '../lib/audit.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argOf = (n, d = null) => {
  const hit = args.find((x) => x.startsWith(`--${n}=`));
  return hit ? hit.split('=').slice(1).join('=') : d;
};
const CODE = argOf('code', 'sh600519');
const HELD = args.includes('--held');
const SNAP = argOf('snapshot', null);
const OUT = argOf('out', join(process.cwd(), `.narr-prompt-${CODE}.txt`));
const COMMIT = argOf('commit', null);

function fixtureOf(code) {
  for (const rel of [
    `tools/fixtures/lite/${code}.json`,
    `tools/fixtures/${code}.json`,
    `tools/fixtures/paid/${code}.json`,
  ]) {
    try { return JSON.parse(readFileSync(join(ROOT, rel), 'utf8')); } catch { /* 试下一个 */ }
  }
  return null;
}

async function analyse() {
  const raw = fixtureOf(CODE);
  if (!raw) throw new Error(`没有 ${CODE} 的夹具`);
  const day = raw.day?.candles ?? raw.day ?? [];
  const week = raw.week?.candles ?? raw.week ?? [];
  const index = raw.index?.candles ?? raw.index ?? [];
  const snap = SNAP
    ? JSON.parse(readFileSync(SNAP, 'utf8'))
    : (raw.paid?.data ?? raw.paid ?? null);
  const last = day.at(-1)?.close;
  const market = {
    async kline(c, o = {}) {
      if (c === INDEX_CODE) return { ok: true, candles: index, deepOk: true };
      if (o.period === 'week') return { ok: true, candles: week };
      return { ok: true, candles: day, deepOk: true };
    },
    async session() { return { open: true }; },
    async overview() { return null; },
  };
  const store = {
    async load() {
      return {
        investoday: snap ? { enabled: true, apiKey: 'fixture' } : {},
        positions: HELD && Number.isFinite(last)
          ? { [CODE]: { held: true, cost: Math.round(last * 1.05 * 100) / 100, shares: 2000 } }
          : {},
      };
    },
    async save() {},
  };
  const r = await collectAnalysis({
    market, store,
    ivSnapshot: async () => (snap ? { ok: true, data: snap, quota: 0, cached: true } : { ok: false, code: 'FREE' }),
  }, CODE, { paid: Boolean(snap) });
  if (!r.ok) throw new Error(`分析失败：${r.error}`);
  return r.data;
}

const A = await analyse();
const facts = renderFacts(A).join('\n');
const ids = allowedIds(A);
const labels = idLabels(A);
const side = A.decision?.stance?.side ?? null;

if (!COMMIT) {
  const prompt = buildPrompt(facts, { side, ids, labels });
  writeFileSync(OUT, prompt, 'utf8');
  const byPrefix = {};
  for (const id of ids) {
    const p = id.split('.')[0];
    byPrefix[p] = (byPrefix[p] ?? 0) + 1;
  }
  console.log(`\n${CODE}${HELD ? '（持仓）' : '（空仓）'} · 结论 ${A.decision?.stance?.key ?? '—'}（${side ?? '—'}）`);
  console.log(`事实表 ${facts.split('\n').length} 行 · 菜单 ${ids.size} 个编号 · 提示词 ${prompt.length} 字符（系统提示 ${SYSTEM_PROMPT.length} 条规则）`);
  console.log(`编号分布：${Object.entries(byPrefix).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}×${v}`).join(' ')}`);
  console.log(`提示词已写到 ${OUT}`);
  console.log('下一步：把提示词交给模型，把返回的 JSON 存成文件，再用 --commit=<文件> 提交。');
  process.exit(0);
}

// ---- 提交：校验 + 统计 + 记账 -------------------------------------------
const rawText = readFileSync(COMMIT, 'utf8');
// 原始 JSON：统计字段级覆盖要用「模型写的」那一份，不是校验后的
const before = JSON.parse(rawText);
// 先跑一遍自洽检查：事实表本身有矛盾时，不该拿它去评模型
const bad = auditAnalysis(A);
if (bad.length) {
  console.log(`事实表自洽检查有 ${bad.length} 条违反项，先修事实表再评解读：`);
  for (const b of bad.slice(0, 5)) console.log(`  · ${b.code} ${b.msg}`);
  process.exit(1);
}

const v = validateNarration(rawText, ids, {
  stance: A.decision?.stance ?? null,
  buyGate: A.decision?.finance ? '不行' : null,
  sellGate: null,
});
if (!v.narration) {
  console.log(`校验没通过：parseError=${v.parseError}，整段丢弃 ${v.dropped} 处`);
  process.exit(1);
}
const nar = v.narration;
// 统计「用了哪些编号」：既要看原样引用，也要看替换后的正文（模型只写编号，正文里不会出现）
const usedIds = [...ids].filter((id) => rawText.includes(id));
const shownJson = JSON.stringify(Object.fromEntries(Object.entries(nar).map(([k, v]) => [k, (function deep(v2){ return typeof v2 === 'string' ? humanize(v2, labels) : Array.isArray(v2) ? v2.map(deep) : v2 && typeof v2 === 'object' ? Object.fromEntries(Object.entries(v2).map(([k2,x])=>[k2,deep(x)])) : v2; })(v)])));
const leftIds = idsInText(shownJson).filter((id) => ids.has(id));

// 字段级覆盖：结构级要求落地之后，看每一段到底挂了几个编号。
// 「总用量」会被一两段拉高，掩盖「有一半段落一个数都没有」这件事
{
  const cited = (t) => (typeof t === "string" ? [...ids].filter((id) => t.includes(id)).length : 0);
  const rows = [
    ["summary", cited(before.summary)],
    ["decision.text", cited(before.decision?.text)],
    ...(Array.isArray(before.paths) ? before.paths.map((x) => [`paths.${x?.sc ?? "?"}`, cited(x?.text)]) : []),
    ...(Array.isArray(before.advice) ? before.advice.map((x) => [`advice.${x?.q ?? "?"}`, cited(x?.text)]) : []),
    ...(Array.isArray(before.why) ? before.why.map((t, i) => [`why[${i}]`, cited(t)]) : []),
    ...(Array.isArray(before.observations) ? before.observations.map((t, i) => [`obs[${i}]`, cited(t)]) : []),
  ];
  const empty = rows.filter(([, n]) => n === 0);
  console.log("\n字段级编号覆盖（每一段引了几个编号）：");
  for (const [k, n] of rows) console.log(`  ${n === 0 ? "空" : "有"}  ${k.padEnd(14)} ${n}`);
  console.log(`  段落 ${rows.length} 段，其中 ${empty.length} 段一个编号都没有`);
}

console.log(`\n校验通过：丢弃 ${v.dropped} 处、降级 ${v.downgraded ?? 0} 处、数字未核对=${v.uncheckedNumbers}`);
console.log(`菜单 ${ids.size} 个，用了 ${usedIds.length} 个（${(usedIds.length / ids.size * 100).toFixed(1)}%）`);
const never = [...ids].filter((id) => !usedIds.includes(id));
console.log(`没用到的 ${never.length} 个：${never.slice(0, 20).join(' ')}${never.length > 20 ? ' …' : ''}`);
if (leftIds.length) console.log(`正文里还有未替换的编号：${leftIds.slice(0, 6).join(' ')}`);

// 落一行记录：与生产同一条路径（~/.dsh/stock-desk/narrations.jsonl）
const rec = recordNarration({
  code: CODE,
  side,
  horizon: A.decision?.primaryHorizon ?? null,
  menu: ids.size,
  used: usedIds.length,
  ids: usedIds,
});
console.log(`${rec.ok ? '已记录' : '记录失败'}：${rec.path}${rec.error ? `（${rec.error}）` : ''}`);
console.log(`记录文件现在共 ${existsSync(narrLogPath()) ? readFileSync(narrLogPath(), 'utf8').trim().split('\n').filter(Boolean).length : 0} 行`);

// 打印一段人类读的版本，方便肉眼看看它写了什么
const deep = (v) => {
  if (typeof v === 'string') return humanize(v, labels);
  if (Array.isArray(v)) return v.map(deep);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k2, x]) => [k2, deep(x)]));
  return v;
};
const shown = deep(nar);
console.log('\n=== 解读正文（已把编号换成文字）===');
console.log(JSON.stringify(shown, null, 2).slice(0, 2200));
