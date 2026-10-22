/**
 * 全样本不变量体检：把 lib/audit.js 那套自洽检查，跑到 41 只票上。
 *
 * 为什么要单独一个套件。`auditAnalysis` 早就存在（检查「结论与四种做法是否打架」
 * 「金额能不能由价位反算回来」「概率与期望是否一致」等），但只在两只夹具上跑过。
 * 两只夹具恰好数据干净、恰好不算出边界情况 —— 而这类不变量恰恰在边界上最容易破：
 * 结论判减仓、四种做法却推加仓；金额与价位对不上；概率合计不是 100。
 *
 * 本套件：41 只票 × 空仓/持仓两种状态，逐只跑分析再跑不变量，汇总违反项。
 *
 * 用法：
 *   node tools/test-invariants.mjs            # 全部
 *   node tools/test-invariants.mjs --limit=8
 *
 * @author cai shan
 * @date 2026-10-25 19:10
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';
import { auditAnalysis } from '../lib/audit.js';
import { renderFacts } from '../lib/facts.js';

const args = process.argv.slice(2);
const limitArg = args.find((a) => a.startsWith('--limit='));
const limit = limitArg ? Number(limitArg.split('=')[1]) : 0;

const DIR = 'tools/fixtures/lite';
if (!existsSync(DIR)) { console.log('没有 lite 夹具'); process.exit(2); }
const files = readdirSync(DIR).filter((f) => f.endsWith('.json') && !f.startsWith('_')).sort();
const picked = limit ? files.slice(0, limit) : files;

console.log(`跑 ${picked.length} 只票 × 空仓/持仓两种状态\n`);

const violations = [];
let cases = 0;
let clean = 0;
const byCode = {};

for (const f of picked) {
  const code = f.replace('.json', '');
  const fx = JSON.parse(readFileSync(`${DIR}/${f}`, 'utf8'));
  const last = fx.day?.at(-1)?.close;
  if (!Number.isFinite(last)) continue;

  for (const held of [false, true]) {
    const market = {
      async kline(c, o = {}) {
        if (c === INDEX_CODE) return { ok: true, candles: fx.index ?? [], deepOk: true };
        if (o.period === 'week') return { ok: true, candles: fx.week ?? [] };
        return { ok: true, candles: fx.day ?? [], deepOk: true };
      },
      async session() { return { open: true }; },
      async overview() { return null; },
    };
    const store = {
      async load() {
        return {
          investoday: {},
          positions: held ? { [code]: { held: true, cost: Math.round(last * 1.05 * 100) / 100, shares: 1000 } } : {},
        };
      },
      async save() {},
    };
    let r;
    try {
      // eslint-disable-next-line no-await-in-loop
      r = await collectAnalysis({ market, store, ivSnapshot: async () => ({ ok: false, code: 'FREE' }) }, code, { paid: false });
    } catch (e) {
      violations.push({ code, held, code2: 'THROW', msg: e.message });
      continue;
    }
    if (!r.ok) { violations.push({ code, held, code2: 'NOT_OK', msg: r.error }); continue; }
    cases++;
    const bad = auditAnalysis(r.data) ?? [];
    if (!bad.length) clean++;
    else for (const b of bad) violations.push({ code, held, code2: b.code, msg: b.msg });
    // ── text-hygiene：文本卫生
    // 抓三类：① 原始浮点（46.75324675324675%）② 负零（-0.00）③ 同一行把同一个编号印两遍
    let txt = '';
    try { txt = renderFacts(r.data).join('\n'); } catch (e) { violations.push({ code, held, code2: 'text-throw', msg: e.message }); }
    if (txt) {
      for (const line of txt.split('\n')) {
        const m1 = line.match(/\d\.\d{5,}/);
        if (m1) violations.push({ code, held, code2: 'text-float', msg: `原始浮点 ${m1[0]}：${line.trim().slice(0, 70)}` });
        if (/-0\.00(?![0-9])/.test(line)) violations.push({ code, held, code2: 'text-negzero', msg: `负零 −0.00：${line.trim().slice(0, 70)}` });
        const ids2 = line.match(/[A-Z]{2,}(?:\.[A-Za-z0-9_]+)+/g) ?? [];
        const seenLine = new Set();
        for (const id of ids2) {
          if (seenLine.has(id)) { violations.push({ code, held, code2: 'text-dup-id', msg: `同一行印了两遍 ${id}：${line.trim().slice(0, 70)}` }); break; }
          seenLine.add(id);
        }
      }
    }
  }
}

// ── 付费档也要跑：免费档只有价位，付费档才会印出 IV.* / BUY.* / PD.* 这些编号，
//    白名单漏放行只在付费档暴露（实测 601127 漏了 6 个）。
const PAID_CASES = [
  { code: 'sz002739', fixture: 'tools/fixtures/sz002739.json' },
  { code: 'sh600519', fixture: 'tools/fixtures/sh600519.json' },
  { code: 'sh601127', fixture: 'tools/fixtures/paid/sh601127.json', lite: 'tools/fixtures/lite/sh601127.json' },
];
for (const pc of PAID_CASES) {
  if (!existsSync(pc.fixture)) continue;
  const snap = JSON.parse(readFileSync(pc.fixture, 'utf8'));
  let day; let week; let index;
  if (pc.lite) {
    if (!existsSync(pc.lite)) continue;
    const l = JSON.parse(readFileSync(pc.lite, 'utf8'));
    day = l.day; week = l.week; index = l.index;
  } else {
    day = snap.day?.candles ?? snap.day;
    week = snap.week?.candles ?? snap.week;
    index = snap.index?.candles ?? snap.index;
  }
  const paid = snap.paid?.data ?? snap.paid ?? (snap.valuation || snap.fin ? snap : null);
  if (!paid || !Array.isArray(day) || !day.length) continue;
  const market = {
    async kline(c, o = {}) {
      if (c === INDEX_CODE) return { ok: true, candles: index ?? [], deepOk: true };
      if (o.period === 'week') return { ok: true, candles: week ?? [] };
      return { ok: true, candles: day, deepOk: true };
    },
    async session() { return { open: true }; },
    async overview() { return null; },
  };
  const store = {
    async load() { return { investoday: { enabled: true, apiKey: 'fixture' }, positions: {} }; },
    async save() {},
  };
  let r;
  try {
    // eslint-disable-next-line no-await-in-loop
    r = await collectAnalysis({ market, store, ivSnapshot: async () => ({ ok: true, data: paid, quota: 0, cached: true }) }, pc.code, { paid: true });
  } catch (e) {
    violations.push({ code: pc.code, held: false, code2: 'THROW', msg: `付费档：${e.message}` });
    continue;
  }
  if (!r.ok) { violations.push({ code: pc.code, held: false, code2: 'NOT_OK', msg: `付费档：${r.error}` }); continue; }
  cases++;
  const bad = auditAnalysis(r.data) ?? [];
  if (!bad.length) clean++;
  else for (const b of bad) violations.push({ code: `${pc.code}（付费）`, held: false, code2: b.code, msg: b.msg });
  { // 付费档文本卫生：付费节的原始浮点最多（PE 分位、增速、目标价）
    let txt = '';
    try { txt = renderFacts(r.data).join('\n'); } catch (e) { violations.push({ code: `${pc.code}（付费）`, held: false, code2: 'text-throw', msg: e.message }); }
    for (const line of txt.split('\n')) {
      const m1 = line.match(/\d\.\d{5,}/);
      if (m1) violations.push({ code: `${pc.code}（付费）`, held: false, code2: 'text-float', msg: `原始浮点 ${m1[0]}：${line.trim().slice(0, 70)}` });
      if (/-0\.00(?![0-9])/.test(line)) violations.push({ code: `${pc.code}（付费）`, held: false, code2: 'text-negzero', msg: `负零 −0.00：${line.trim().slice(0, 70)}` });
    }
  }
}

console.log(`跑了 ${cases} 个用例（空仓 + 持仓 + 付费），完全自洽 ${clean} 个\n`);

if (!violations.length) {
  console.log('没有违反项。');
} else {
  const groups = {};
  for (const v of violations) (groups[`${v.code2}`] ??= []).push(v);
  console.log(`违反 ${violations.length} 条，按类型：`);
  for (const [k, list] of Object.entries(groups)) {
    console.log(`\n【${k}】${list.length} 条`);
    for (const v of list.slice(0, 4)) console.log(`  ${v.code}${v.held ? '（持仓）' : '（空仓）'}：${v.msg}`);
    if (list.length > 4) console.log(`  …… 还有 ${list.length - 4} 条`);
    byCode[k] = list.length;
  }
}

const total = Object.values(byCode).reduce((a, b) => a + b, 0);
if (total) process.exit(1);
