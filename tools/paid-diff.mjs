/**
 * 免费档与付费档同一只票的逐项对照。
 *
 * 用户的原话是「付费分析没有很好的利用付费接口的能力，感觉上和免费的分析差不多」。
 * 这句话只能靠并排给数字来回答：付费到底多给了哪几行、改了哪几个判定、
 * 其中几处**真的能改动作**（其余只是把话说得更细）。
 *
 * 不扣额度：用夹具里嵌的那份付费快照（`tools/fixtures/<code>.json` 的 `.paid`）。
 * 没有付费快照的代码给一句「这份夹具没有付费数据」，不假装能比。
 *
 * 用法：
 *   node tools/paid-diff.mjs                    # 默认 sz002739
 *   node tools/paid-diff.mjs --code=sz002739 --json
 *
 * @author cai shan
 * @date 2026-10-28 14:10
 */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';
import { renderFacts } from '../lib/facts.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argOf = (n, d) => {
  const a = args.find((x) => x.startsWith(`--${n}=`));
  return a ? a.split('=')[1] : d;
};
const CODE = argOf('code', 'sz002739');
const AS_JSON = args.includes('--json');
// 可选：临时用一份刚抓下来的付费快照（行情仍从 lite 夹具取）
const SNAPSHOT = argOf('snapshot', null);

/** 找夹具：lite 里没有就找 tools/fixtures/<code>.json（带 paid 的那几份） */
function fixtureOf(code) {
  for (const rel of [`tools/fixtures/${code}.json`, `tools/fixtures/lite/${code}.json`, `tools/fixtures/paid/${code}.json`]) {
    try { return JSON.parse(readFileSync(join(ROOT, rel), 'utf8')); } catch { /* 试下一个 */ }
  }
  return null;
}

async function run(code, raw, { paid, held }) {
  const day = raw.day?.candles ?? raw.day ?? [];
  const week = raw.week?.candles ?? raw.week ?? [];
  const index = raw.index?.candles ?? raw.index ?? [];
  const snap = SNAPSHOT
    ? JSON.parse(readFileSync(SNAPSHOT, 'utf8'))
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
        investoday: paid ? { enabled: true, apiKey: 'fixture' } : {},
        positions: held && Number.isFinite(last)
          ? { [code]: { held: true, cost: Math.round(last * 1.05 * 100) / 100, shares: 2000 } }
          : {},
      };
    },
    async save() {},
  };
  const r = await collectAnalysis({
    market, store,
    ivSnapshot: async () => (snap ? { ok: true, data: snap, quota: 0, cached: true } : { ok: false, code: 'NO_KEY' }),
  }, code, { paid });
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, A: r.data, lines: renderFacts(r.data) };
}

/** 一行一行的差：只保留「新增」与「消失」，不列位置变化（付费行插在中间是正常的） */
const lineDiff = (a, b) => {
  const setA = new Set(a.map((x) => x.trim()));
  const setB = new Set(b.map((x) => x.trim()));
  const added = b.filter((x) => !setA.has(x.trim()));
  const removed = a.filter((x) => !setB.has(x.trim()));
  return { added, removed };
};

/** 判定层的几个数：改没改、改在哪 */
const verdictOf = (A) => {
  const d = A.decision ?? {};
  return {
    stance: d.stance?.key ?? null,
    side: d.stance?.side ?? null,
    ev: d.ev?.point ?? null,
    evLow: d.ev?.low ?? null,
    up: d.up?.price ?? null,
    down: d.down?.price ?? null,
    size: d.sizing?.maxPositionPct ?? null,
    gates: {
      risk: Boolean(d.risk?.veto),
      finance: Boolean(d.finance),
      supply: Boolean(d.supply),
      rating: Boolean(d.rating),
      regime: Boolean(d.regime?.veto),
    },
  };
};

const raw = fixtureOf(CODE);
if (!raw) { console.log(`没有 ${CODE} 的夹具。`); process.exit(2); }
const hasPaid = Boolean(SNAPSHOT ?? raw.paid?.data ?? raw.paid);
if (!hasPaid) {
  console.log(`${CODE} 的夹具里没有付费快照，没法做免费/付费对照。`);
  console.log('带付费快照的夹具：sz002739（完整录制）、paid/sh601127（单日快照）。');
  process.exit(2);
}

const out = { code: CODE, paidAvailable: true, views: {} };
for (const held of [false, true]) {
  const free = await run(CODE, raw, { paid: false, held });
  const paid = await run(CODE, raw, { paid: true, held });
  if (!free.ok || !paid.ok) { console.log(`跑不出来：${free.error ?? paid.error}`); process.exit(1); }
  const diff = lineDiff(free.lines, paid.lines);
  out.views[held ? 'held' : 'flat'] = {
    freeVerdict: verdictOf(free.A),
    paidVerdict: verdictOf(paid.A),
    facts: {
      freeLines: free.lines.length,
      paidLines: paid.lines.length,
      added: diff.added,
      removed: diff.removed,
    },
  };
}

if (args.includes('--check')) {
  // 自检口径：付费档必须① 行数更多 ② 至少多开一道门 ③ 台账写明「为什么没变」
  let bad = 0;
  for (const [view, x] of Object.entries(out.views)) {
    const more = x.facts.paidLines > x.facts.freeLines;
    const gates = Object.keys(x.freeVerdict.gates).filter((k) => !x.freeVerdict.gates[k] && x.paidVerdict.gates[k]);
    const explained = paidLinesExplain(out.views[view]);
    if (!more) { bad++; console.log(`  FAIL  ${view} 付费行数没有变多`); }
    if (!gates.length) { bad++; console.log(`  FAIL  ${view} 付费没有多开任何一道门`); }
    if (!explained) { bad++; console.log(`  FAIL  ${view} 动作没变但台账没解释`); }
  }
  console.log(bad === 0 ? `  付费对照自检通过（${Object.keys(out.views).length} 个视角）` : `  付费对照自检失败 ${bad} 项`);
  process.exit(bad === 0 ? 0 : 1);
}

if (AS_JSON) { console.log(JSON.stringify(out, null, 2)); process.exit(0); }

/** 动作没变时，台账里有没有那句「为什么没变」 */
function paidLinesExplain(x) {
  if (x.freeVerdict.stance !== x.paidVerdict.stance) return true;
  return x.facts.added.some((l) => /本来就不会是建仓或加仓|不是这条数据没用/.test(l));
}

const show = (v) => (v === null || v === undefined ? '—' : String(v));
for (const [view, x] of Object.entries(out.views)) {
  console.log(`\n══ ${CODE} · ${view === 'held' ? '持仓' : '空仓'} ══`);
  console.log(`事实表 ${x.facts.freeLines} 行 → ${x.facts.paidLines} 行（新增 ${x.facts.added.length}、消失 ${x.facts.removed.length}）`);
  const f = x.freeVerdict;
  const p = x.paidVerdict;
  const row = (k, a, b) => console.log(`  ${k.padEnd(8, '　')} ${show(a).padEnd(16)} → ${show(b)}`);
  row('结论', f.stance, p.stance);
  row('期望', f.ev, p.ev);
  row('区间下沿', f.evLow, p.evLow);
  row('上沿', f.up, p.up);
  row('下沿', f.down, p.down);
  row('仓位上限', f.size, p.size);
  const gates = Object.keys(f.gates);
  const opened = gates.filter((k) => !f.gates[k] && p.gates[k]);
  console.log(`  门：付费多开了 ${opened.length ? opened.join('、') : '（没有）'}`);
  if (x.facts.removed.length) console.log(`  消失的行：${x.facts.removed.slice(0, 3).map((s) => s.trim().slice(0, 40)).join(' | ')}`);
  if (x.facts.added.length) {
    console.log('  新增的行：');
    for (const l of x.facts.added.slice(0, 12)) console.log(`    + ${l.trim().slice(0, 96)}`);
    if (x.facts.added.length > 12) console.log(`    … 还有 ${x.facts.added.length - 12} 行`);
  }
}
