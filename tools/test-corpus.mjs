/**
 * 全样本体检：把 41 只票各按「今天」跑一遍免费分析，检查说得通不通。
 *
 * 为什么单只票的套件不够。existing 的套件都只看一两只夹具：那一两只恰好数据齐、恰好不算 NaN、
 * 恰好算得出四种做法。可用户手里的票五花八门 —— 停牌的、刚上市的、一年没波动的、
 * 连跌三年的。这些票进到同一个分析里会不会崩、会不会印出「概率合计 97%」这种自相矛盾，
 * 只有拿整批样本跑一遍才知道。
 *
 * 检查项按「用户能一眼看出的错」排：
 * ① 跑得完（不抛），并且给得出结论；
 * ② 三种走法的概率是有限数、非负、合计 100%（±0.5）；
 * ③ 止损在现价下方、上沿在现价上方；仓位上限在 0~100% 之间；
 * ④ 事实表里没有 NaN / undefined / [object Object]；
 * ⑤ 事实表里印出的每个编号都在白名单里（否则解读层引用不了）。
 *
 * 用法：node tools/test-corpus.mjs [--limit=10] [--verbose]
 *
 * @author cai shan
 * @date 2026-10-25 11:20
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';
import { renderFacts } from '../lib/facts.js';
import { allowedIds } from '../lib/narrate.js';
import { idsInText } from '../lib/audit.js';

const args = process.argv.slice(2);
const limitArg = args.find((a) => a.startsWith('--limit='));
const limit = limitArg ? Number(limitArg.split('=')[1]) : 0;
const verbose = args.includes('--verbose');

const DIR = 'tools/fixtures/lite';
if (!existsSync(DIR)) { console.log('没有 lite 夹具：先跑 node tools/fetch-hist.mjs'); process.exit(2); }

const files = readdirSync(DIR).filter((f) => f.endsWith('.json') && !f.startsWith('_'));
const picked = limit ? files.slice(0, limit) : files;
console.log(`跑 ${picked.length} 只票（免费档，最后一天）\n`);

let pass = 0;
let fail = 0;
const problems = [];
const check = (code, cond, detail) => {
  if (cond) pass++;
  else { fail++; problems.push(`${code}: ${detail}`); }
};

const stanceCount = {};
const rows = [];

for (const f of picked) {
  const code = f.replace('.json', '');
  const fx = JSON.parse(readFileSync(`${DIR}/${f}`, 'utf8'));
  const market = {
    async kline(c, o = {}) {
      if (c === INDEX_CODE) return { ok: true, candles: fx.index ?? [], deepOk: true, name: '上证指数' };
      if (o.period === 'week') return { ok: true, candles: fx.week ?? [] };
      return { ok: true, candles: fx.day ?? [], deepOk: true };
    },
    async session() { return { open: true }; },
    async overview() { return null; },
  };
  const store = { async load() { return { investoday: {}, positions: {} }; }, async save() {} };

  let r;
  try {
    r = await collectAnalysis({ market, store, ivSnapshot: async () => ({ ok: false, code: 'FREE' }) }, code, { paid: false });
  } catch (e) {
    check(`${code} 跑得完`, false, `抛了：${e.message}`);
    continue;
  }
  check(`${code} 跑得完`, r.ok === true, r.error ?? '');
  if (!r.ok) continue;

  const A = r.data;
  const d = A.decision;
  check(`${code} 有结论`, Boolean(d?.stance?.side), '没有 stance');
  if (d?.stance?.side) stanceCount[d.stance.side] = (stanceCount[d.stance.side] ?? 0) + 1;

  // 概率：三种走法合计必须 100，且都是有限非负数
  // 概率从决策树那一层取：那里是三种走法各自的「先碰到」频率
  const tr = d?.trees?.find((t) => t.horizon === d?.primaryHorizon) ?? d?.trees?.[0];
  const probs = [tr?.pUp, tr?.pDown, tr?.pFlat].filter((x) => typeof x === 'number');
  if (probs.length === 3) {
    const sum = probs.reduce((a, b) => a + b, 0);
    check(`${code} 概率合计 100`, Math.abs(sum - 100) <= 0.5, `合计 ${sum.toFixed(2)}`);
    check(`${code} 概率非负`, probs.every((x) => x >= 0), JSON.stringify(probs));
  }

  // 三个时点各一组概率，每组都要合计 100：只查主档会漏掉「5 日那档合计 98」
  for (const t of d?.trees ?? []) {
    const three = [t.pUp, t.pDown, t.pFlat].map((x) => Number(x));
    if (three.every((x) => Number.isFinite(x))) {
      const sum3 = three.reduce((a, b) => a + b, 0);
      check(`${code} ${t.horizon}日概率合计 100`, Math.abs(sum3 - 100) <= 0.5, `合计 ${sum3.toFixed(2)}`);
    }
  }

  // 价位：止损在下、上沿在上
  const close = A.close;
  const stop = A.levels?.items?.find((x) => x.id === 'K.stop')?.price ?? A.decision?.sizing?.stop;
  const up = A.levels?.items?.find((x) => x.side === 'resistance')?.price ?? null;
  if (Number.isFinite(close) && Number.isFinite(stop)) {
    check(`${code} 止损在下方`, stop < close, `止损 ${stop} / 现价 ${close}`);
  }
  if (Number.isFinite(close) && Number.isFinite(up)) {
    check(`${code} 上沿在上方`, up > close, `上沿 ${up} / 现价 ${close}`);
  }
  const cap = d?.sizing?.maxPos;
  if (Number.isFinite(cap)) check(`${code} 仓位上限合理`, cap >= 0 && cap <= 100, `${cap}%`);

  // 文本：不能出现 NaN / undefined
  const text = renderFacts(A).join('\n');
  check(`${code} 没有 NaN`, !/NaN/.test(text), (text.match(/.{0,20}NaN.{0,20}/) ?? [''])[0]);
  check(`${code} 没有 undefined`, !/undefined/.test(text), (text.match(/.{0,20}undefined.{0,20}/) ?? [''])[0]);
  check(`${code} 没有 [object Object]`, !/\[object Object\]/.test(text), '');

  // 编号白名单：印出来的每个编号，解读层都得认识
  const allow = allowedIds(A);
  const bad = new Set();
  for (const id of idsInText(text)) if (!allow.has(id)) bad.add(id);
  check(`${code} 编号都在白名单`, bad.size === 0, [...bad].slice(0, 4).join(' '));

  rows.push({
    code,
    side: d?.stance?.side ?? '—',
    close: Number.isFinite(close) ? close.toFixed(2) : '—',
    pUp: Number.isFinite(tr?.pUp) ? Number(tr.pUp).toFixed(1) : '—',
    ev: Number.isFinite(d?.ev?.point) ? d.ev.point.toFixed(3) : '—',
    opts: A.options?.rows?.length ?? 0,
    facts: text.length,
  });

  if (verbose) console.log(`  ${code} ${d?.stance?.side} 收 ${rows.at(-1).close} 上沿概率 ${rows.at(-1).pUp}% 期望 ${rows.at(-1).ev}R 选项 ${rows.at(-1).opts}`);
}

// ── 持仓通跑：给每只票一个「成本 = 现价 ×1.05、一千股」的仓位，
//    把四种做法（不动 / 加仓 / 减仓 / 清掉）这条主路径也跑一遍。
//    不持仓时 options 恒为 null —— 只跑空仓的话，这条路径一年都验不到。
const heldRows = [];
for (const f of picked) {
  const code = f.replace('.json', '');
  const fx = JSON.parse(readFileSync(`${DIR}/${f}`, 'utf8'));
  const last = fx.day?.at(-1)?.close;
  if (!Number.isFinite(last)) continue;
  const market = {
    async kline(c, o = {}) {
      if (c === INDEX_CODE) return { ok: true, candles: fx.index ?? [], deepOk: true, name: '上证指数' };
      if (o.period === 'week') return { ok: true, candles: fx.week ?? [] };
      return { ok: true, candles: fx.day ?? [], deepOk: true };
    },
    async session() { return { open: true }; },
    async overview() { return null; },
  };
  const store = {
    async load() {
      return { investoday: {}, positions: { [code]: { held: true, cost: Math.round(last * 1.05 * 100) / 100, shares: 1000 } } };
    },
    async save() {},
  };
  let r;
  try {
    r = await collectAnalysis({ market, store, ivSnapshot: async () => ({ ok: false, code: 'FREE' }) }, code, { paid: false });
  } catch (e) {
    check(`${code} 持仓跑得完`, false, `抛了：${e.message}`);
    continue;
  }
  const A = r.data;
  const rows4 = A?.options?.rows ?? [];
  check(`${code} 持仓给出四种做法`, rows4.length === 4, `${rows4.length} 行`);
  const keys = rows4.map((x) => x.key).sort().join(',');
  check(`${code} 四种做法齐全`, keys === 'add,exit,hold,trim', keys);
  check(`${code} 四种做法都有期望`, rows4.every((x) => Number.isFinite(x.ev)), rows4.map((x) => x.ev).join(' '));
  check(`${code} 有推荐的那一种`, Boolean(A?.options?.best), String(A?.options?.best ?? '（无）'));
  // 卖出下限要读财务报表，免费档本来就没有 —— 没付费数据时不判它，别把「没有」写成「错」
  if (A?.iv?.ok) {
    check(`${code} 付费时持仓有卖出下限`, typeof A?.sellGate?.verdict === 'string', String(A?.sellGate?.verdict ?? '（无）'));
  }
  heldRows.push({ code, best: A?.options?.best ?? '—', ev: rows4.find((x) => x.key === A?.options?.best)?.ev ?? '—',
    cut: rows4.find((x) => x.key === 'exit')?.ifDown ?? '—' });
}

console.log('\n── 逐票结果');
const head = '代码        结论      现价     上沿概率   期望R    四种做法  事实表字数';
console.log(head);
for (const r of rows) {
  console.log(`${r.code.padEnd(11)}${String(r.side).padEnd(10)}${String(r.close).padStart(8)}${String(r.pUp).padStart(9)}%${String(r.ev).padStart(9)}${String(r.opts).padStart(8)}${String(r.facts).padStart(11)}`);
}

console.log(`\n── 持仓时推荐的做法：${heldRows.length} 只`);
const bestCount = {};
for (const h of heldRows) bestCount[h.best] = (bestCount[h.best] ?? 0) + 1;
for (const [k, v] of Object.entries(bestCount).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${k.padEnd(12)}${String(v).padStart(3)} 只  ${((v / (heldRows.length || 1)) * 100).toFixed(0)}%`);
}

console.log('\n── 结论分布');
const total = rows.length || 1;
for (const [k, v] of Object.entries(stanceCount).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${k.padEnd(12)}${String(v).padStart(3)} 只  ${((v / total) * 100).toFixed(0)}%`);
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail) {
  console.log('\n失败明细：');
  const byCode = {};
  for (const p of problems) {
    const k = p.split(':')[0];
    (byCode[k] ??= []).push(p.split(': ')[1]);
  }
  for (const [k, v] of Object.entries(byCode).slice(0, 20)) console.log(`  ${k}: ${v.slice(0, 3).join(' | ')}`);
  process.exit(1);
}
