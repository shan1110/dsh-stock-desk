/**
 * 按大盘状态分组：这套结论是不是只在某些行情阶段有效。
 *
 * 起因：分年份看，「动手 − 等待」的实际 R 在 2025 是 +0.205R，在 2026 变成 −0.114R。
 * 年份只是时间的代称，真正变的很可能是行情阶段。而大盘分档（指数在近 60 日区间的分位）
 * 正是我们给每只票、每一天都算过的那个变量 —— 若按它分组能分开，那它就有资格当门槛，
 * 而不只是现在这样「降一档」。
 *
 * 口径：只读已落盘的明细（stance-audit 已把 mktState 写进去），不重跑分析。
 *
 * 用法：node tools/regime-split.mjs
 *
 * @author cai shan
 * @date 2026-10-24 16:05
 */

import { readFileSync } from 'node:fs';

const data = JSON.parse(readFileSync('tools/fixtures/lite/_audit-rows.json', 'utf8'));
const rows = (data.rows ?? []).filter((x) => !x.error && Number.isFinite(x.realizedR));
const AVG = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const SD = (a) => {
  if (a.length < 2) return null;
  const m = AVG(a);
  return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1));
};
const isAct = (x) => ['build', 'build-trial', 'add'].includes(x.side);

const withState = rows.filter((x) => x.mktState);
console.log(`\n${rows.length} 个采样日里，${withState.length} 个带大盘分档（其余是当天的指数数据不够）`);

const states = ['weak', 'mid', 'strong'];
console.log('\n【按大盘状态】动手 vs 等待 的实际 R');
console.log('状态'.padEnd(8) + '动手'.padStart(6) + '等待'.padStart(6) + '动手实际R'.padStart(14) + '等待实际R'.padStart(14) + '差'.padStart(10) + '动手浮亏中位'.padStart(16));
for (const st of states) {
  const list = withState.filter((x) => x.mktState === st);
  const a = list.filter(isAct);
  const w = list.filter((x) => x.side === 'wait');
  if (a.length < 5 || w.length < 5) {
    console.log(`${st.padEnd(8)}${String(a.length).padStart(6)}${String(w.length).padStart(6)}  样本不够`);
    continue;
  }
  const ra = AVG(a.map((x) => x.realizedR));
  const rw = AVG(w.map((x) => x.realizedR));
  const mae = [...a.map((x) => x.maePct)].sort((x, y) => x - y)[Math.floor((a.length - 1) / 2)];
  console.log(`${st.padEnd(8)}${String(a.length).padStart(6)}${String(w.length).padStart(6)}`
    + `${`${ra >= 0 ? '+' : ''}${ra.toFixed(3)}`.padStart(14)}`
    + `${`${rw >= 0 ? '+' : ''}${rw.toFixed(3)}`.padStart(14)}`
    + `${`${ra - rw >= 0 ? '+' : ''}${(ra - rw).toFixed(3)}`.padStart(10)}`
    + `${`${mae?.toFixed(2) ?? '—'}%`.padStart(16)}`);
}

// 按票合并：同一天的样本不独立，谈显著性只认这一套
const perStockKeys = new Map();
for (const x of withState) {
  const k = String(x.date ?? '').slice(0, 4) + '|' + x.mktState;
  if (!perStockKeys.has(k)) perStockKeys.set(k, []);
  perStockKeys.get(k).push(x);
}

console.log('\n【按大盘状态看「先碰上沿」】');
console.log('状态'.padEnd(8) + '动手'.padStart(6) + '动手先碰上沿'.padStart(16) + '等待先碰上沿'.padStart(16) + '当时说的'.padStart(12));
for (const st of states) {
  const list = withState.filter((x) => x.mktState === st);
  const a = list.filter((x) => isAct(x) && x.path);
  const w = list.filter((x) => x.side === 'wait' && x.path);
  if (a.length < 5 || w.length < 5) { console.log(`${st.padEnd(8)}  样本不够`); continue; }
  const upA = (a.filter((x) => x.path === 'up').length / a.length) * 100;
  const upW = (w.filter((x) => x.path === 'up').length / w.length) * 100;
  const said = AVG(a.filter((x) => Number.isFinite(x.pUpSaid)).map((x) => x.pUpSaid));
  console.log(`${st.padEnd(8)}${String(a.length).padStart(6)}${`${upA.toFixed(1)}%`.padStart(16)}${`${upW.toFixed(1)}%`.padStart(16)}`
    + `${(said === null ? '—' : `${said.toFixed(1)}%`).padStart(12)}`);
}

// 强弱两档直接对比：差值与标准误
const weak = withState.filter((x) => x.mktState === 'weak' && isAct(x)).map((x) => x.realizedR);
const strong = withState.filter((x) => x.mktState === 'strong' && isAct(x)).map((x) => x.realizedR);
if (weak.length >= 10 && strong.length >= 10) {
  const d = AVG(strong) - AVG(weak);
  const se = Math.sqrt(((SD(weak) ?? 0) ** 2) / weak.length + ((SD(strong) ?? 0) ** 2) / strong.length);
  console.log(`\n动手类：强档 ${AVG(strong) >= 0 ? '+' : ''}${AVG(strong).toFixed(3)}R（${strong.length} 次）`
    + ` 对 弱档 ${AVG(weak) >= 0 ? '+' : ''}${AVG(weak).toFixed(3)}R（${weak.length} 次），`
    + `差 ${d >= 0 ? '+' : ''}${d.toFixed(3)}R（标准误 ±${se.toFixed(3)}，t ≈ ${(d / se).toFixed(2)}）`);
} else {
  console.log('\n强弱两档的动手样本不够，不给对比');
}
