/**
 * 付费 vs 免费：同一只票、同一天，两份结论差在哪。
 *
 * 用户的第二句抱怨是「付费和免费差不多」。这句话只能用同一天的对照来回答：
 * 把行情固定，只切换「有没有付费快照」，看结论、动作、价位、四种做法各自变没变。
 *
 * 为什么不做成「付费一定更好」的检验：那是另一个问题（涨不涨），而这里问的是
 * 「它到底有没有改变屏幕上那个决定」。两件事分开说，才不会拿行情涨跌替付费洗地。
 *
 * 用法：
 *   node tools/paid-ablation.mjs            # 三只带付费快照的夹具
 *   node tools/paid-ablation.mjs --json
 *
 * @author cai shan
 * @date 2026-10-25 16:40
 */

import { readFileSync, existsSync } from 'node:fs';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';

const args = process.argv.slice(2);
const JSON_OUT = args.includes('--json');
const FIX = [
  { code: 'sz002739', file: 'tools/fixtures/sz002739.json' },
  { code: 'sh600519', file: 'tools/fixtures/sh600519.json' },
  { code: 'sh601127', file: 'tools/fixtures/paid/sh601127.json', lite: 'tools/fixtures/lite/sh601127.json' },
];

const rows = [];
for (const f of FIX) {
  if (!existsSync(f.file)) continue;
  const snap = JSON.parse(readFileSync(f.file, 'utf8'));
  // 两种夹具：完整录制（day/week/index 都在顶层）与只有付费快照 + lite 行情
  let day; let week; let index;
  if (f.lite) {
    if (!existsSync(f.lite)) continue;
    const l = JSON.parse(readFileSync(f.lite, 'utf8'));
    day = l.day; week = l.week; index = l.index;
  } else {
    day = snap.day?.candles ?? snap.day;
    week = snap.week?.candles ?? snap.week;
    index = snap.index?.candles ?? snap.index;
  }
  // 两种夹具形状：整份录制里付费快照在 .paid.data；paid/ 目录下那份本身就是快照
  const paid = snap.paid?.data ?? snap.paid ?? (snap.valuation || snap.fin ? snap : null);
  if (!Array.isArray(day) || !day.length) continue;

  const runOnce = async (withPaid) => {
    const market = {
      async kline(c, o = {}) {
        if (c === INDEX_CODE) return { ok: true, candles: index ?? [], deepOk: true };
        if (o.period === 'week') return { ok: true, candles: week ?? [] };
        return { ok: true, candles: day, deepOk: true };
      },
      async session() { return { open: true }; },
      async overview() { return null; },
    };
    const store = { async load() { return { investoday: { enabled: withPaid, apiKey: 'fixture' }, positions: {} }; }, async save() {} };
    const iv = withPaid
      ? async () => ({ ok: Boolean(paid), data: paid, quota: 0, cached: true })
      : async () => ({ ok: false, code: 'OFF' });
    return collectAnalysis({ market, store, ivSnapshot: iv }, f.code, { paid: withPaid });
  };

  const [free, pay] = await Promise.all([runOnce(false), runOnce(true)]);
  if (!free.ok || !pay.ok) { rows.push({ code: f.code, error: free.error ?? pay.error }); continue; }

  const A = free.data; const B = pay.data;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  rows.push({
    code: f.code,
    name: B.name ?? A.name,
    stance: { free: A.decision?.stance?.side, paid: B.decision?.stance?.side },
    up: { free: A.decision?.up?.price, paid: B.decision?.up?.price },
    down: { free: A.decision?.down?.price, paid: B.decision?.down?.price },
    stop: { free: A.levels?.items?.find((x) => x.id === 'K.stop')?.price, paid: B.levels?.items?.find((x) => x.id === 'K.stop')?.price },
    finance: { free: A.decision?.finance?.verdict ?? null, paid: B.decision?.finance?.verdict ?? null },
    riskVeto: { free: Boolean(A.decision?.risk?.veto), paid: Boolean(B.decision?.risk?.veto) },
    regimeVeto: { free: Boolean(A.decision?.regime?.veto), paid: Boolean(B.decision?.regime?.veto) },
    // 记账：付费数据里到底哪一条改变了动作
    ledger: {
      changed: (B.ledger?.changed ?? []).map((x) => `${x.label ?? ''}：${x.text ?? ''}`),
      observe: (B.ledger?.observe ?? []).map((x) => (typeof x === 'string' ? x : `${x.label ?? ''}：${x.text ?? ''}`)),
      absent: B.ledger?.absent ?? [],
    },
    ledgerChanged: (B.ledger?.changed ?? []).length,
    factsLen: { free: 0, paid: 0, same: false },
    optionsSame: same(A.options?.best, B.options?.best),
    best: { free: A.options?.best ?? null, paid: B.options?.best ?? null },
  });
}

const out = [];
for (const r of rows) {
  if (r.error) { out.push(`${r.code} 跑不动：${r.error}`); continue; }
  out.push(`\n${r.code} ${r.name ?? ''}`);
  out.push(`  结论     免费 ${r.stance.free}  →  付费 ${r.stance.paid}${r.stance.free === r.stance.paid ? '（不变）' : '（变了）'}`);
  out.push(`  上方边界  免费 ${r.up.free ?? '—'}  →  付费 ${r.up.paid ?? '—'}`);
  out.push(`  下方边界  免费 ${r.down.free ?? '—'}  →  付费 ${r.down.paid ?? '—'}`);
  out.push(`  财务门槛  免费 ${r.finance.free ?? '（没算）'}  →  付费 ${r.finance.paid ?? '（没算）'}`);
  out.push(`  风险否决  免费 ${r.riskVeto.free ? '有' : '无'}  →  付费 ${r.riskVeto.paid ? '有' : '无'}`);
  out.push(`  最优做法  免费 ${r.best.free ?? '—'}  →  付费 ${r.best.paid ?? '—'}`);
  out.push('  付费数据做了什么：');
  if (r.ledger.changed.length) for (const x of r.ledger.changed) out.push(`    【改了动作】${x}`);
  const obs = r.ledger.observe;
  if (obs.length) out.push(`    只做参照   ${obs.join('、')}`);
  if (r.ledger.absent.length) out.push(`    没有取到   ${r.ledger.absent.join('、')}`);
  if (!r.ledger.changed.length && !r.ledger.observe.length) out.push('    （账本为空：付费快照里没有任何一项被接上）');
}

const changed = rows.filter((r) => !r.error && r.stance.free !== r.stance.paid).length;
out.push(`\n三只票里，付费把结论改掉的有 ${changed} 只；付费账本记为「改变动作」的条目共 ${rows.reduce((a, r) => a + (r.ledgerChanged ?? 0), 0)} 条。`);

if (JSON_OUT) console.log('ABLATION_JSON ' + JSON.stringify(rows));
for (const l of out) console.log(l);
