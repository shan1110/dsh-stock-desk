/**
 * 阈值探查：结论「太保守」这个猜测，能不能被数据支持。
 *
 * 上一轮汇总里，「动手」那些天之后反而略差（9 只票里 8 只更低，t = −0.81），
 * 同时期望值偏保守（等待那些天被低估 0.116R）。两件事放在一起像是一个说法：
 * 结论太严，把该动手的日子挡在外面了。
 *
 * 检验办法：不重跑分析，直接用已落盘的 701 行明细（tools/fixtures/lite/_audit-rows.json），
 * 按「当时算出来的期望 R」重新划一条线 —— 若把线放宽，被选中的那些日子是否更好？
 *
 * 两件事必须同时看：
 * ① 放松后选中日的实际 R 会不会变好（区分度）；
 * ② 放松后动手的频率会不会高到没有意义（一天到晚在动手）。
 *
 * 口径纪律：
 * - 只读明细，不承诺因果；这是同一批样本上的事后划分；
 * - 按票合并给显著性（同一天的样本不独立）；
 * - 不做「挑一个最好看的阈值」这种事：阈值要事先固定，这里把整条曲线都印出来。
 *
 * 用法：
 *   node tools/ev-sweep.mjs
 *   node tools/ev-sweep.mjs --rows tools/fixtures/lite/_audit-rows.json
 *
 * @author cai shan
 * @date 2026-10-24 15:10
 */

import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const i = args.indexOf('--rows');
const file = i >= 0 ? args[i + 1] : 'tools/fixtures/lite/_audit-rows.json';
const data = JSON.parse(readFileSync(file, 'utf8'));
const rows = (data.rows ?? []).filter((x) => !x.error && !x.error && Number.isFinite(x.realizedR) && Number.isFinite(x.claimedEv));

const AVG = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const SD = (a) => {
  if (a.length < 2) return null;
  const m = AVG(a);
  return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1));
};

// 明细里没有「哪只票」这一列，用日期区间代替：至少能看出是不是集中在某一段行情
console.log(`\n读 ${file}：${rows.length} 个采样日（${data.step ? `步长 ${data.step}` : '步长未知'}，生成于 ${data.genAt ?? '未知'}）`);
console.log(`期望 R 的分布：最低 ${Math.min(...rows.map((x) => x.claimedEv)).toFixed(2)}R，`
  + `中位 ${[...rows.map((x) => x.claimedEv)].sort((a, b) => a - b)[Math.floor((rows.length - 1) / 2)].toFixed(2)}R，`
  + `最高 ${Math.max(...rows.map((x) => x.claimedEv)).toFixed(2)}R`);

// 现成的做法（结论说动手）作为基准
const act = rows.filter((x) => ['build', 'build-trial', 'add'].includes(x.side));
const wait = rows.filter((x) => x.side === 'wait');
const line = (label, list) => {
  if (list.length < 10) return `${label.padEnd(22)}${String(list.length).padStart(5)}  样本不够`;
  const real = AVG(list.map((x) => x.realizedR));
  const up = (list.filter((x) => x.path === 'up').length / list.length) * 100;
  return `${label.padEnd(22)}${String(list.length).padStart(5)}  实际 ${real >= 0 ? '+' : ''}${real.toFixed(3)}R  `
    + `先碰上沿 ${up.toFixed(1)}%  浮亏中位 ${[...list.map((x) => x.maePct)].sort((a, b) => a - b)[Math.floor((list.length - 1) / 2)]?.toFixed(2) ?? '—'}%`;
};

console.log('\n【基准】按现在的做法分');
console.log(line('结论说动手', act));
console.log(line('结论说等待', wait));

// 阈值扫描：只按「当时的期望 R」划线，不看结论说了什么
console.log('\n【阈值扫描】只按当时的期望 R 划线（不看结论说了什么）');
console.log('阈值'.padEnd(10) + '选中'.padStart(6) + '选中比例'.padStart(10) + '选中日实际R'.padStart(16) + '未选中日实际R'.padStart(18) + '差'.padStart(10));
const thresholds = [-0.3, -0.2, -0.1, -0.05, 0, 0.05, 0.1, 0.15, 0.2, 0.3];
const curve = [];
for (const t of thresholds) {
  const sel = rows.filter((x) => x.claimedEv > t);
  const rest = rows.filter((x) => x.claimedEv <= t);
  if (sel.length < 10 || rest.length < 10) { console.log(`${String(t).padEnd(10)}${String(sel.length).padStart(6)}  样本不够`); continue; }
  const a = AVG(sel.map((x) => x.realizedR));
  const b = AVG(rest.map((x) => x.realizedR));
  curve.push({ t, n: sel.length, frac: sel.length / rows.length, a, b, d: a - b });
  console.log(`${String(t).padEnd(10)}${String(sel.length).padStart(6)}`
    + `${`${((sel.length / rows.length) * 100).toFixed(0)}%`.padStart(10)}`
    + `${`${a >= 0 ? '+' : ''}${a.toFixed(3)}`.padStart(16)}`
    + `${`${b >= 0 ? '+' : ''}${b.toFixed(3)}`.padStart(18)}`
    + `${`${a - b >= 0 ? '+' : ''}${(a - b).toFixed(3)}`.padStart(10)}`);
}

// 单调性：如果期望高就真的更好，这条曲线应该一路上行
const upTrend = curve.length >= 4 && curve.every((x, k) => k === 0 || x.a >= curve[k - 1].a - 0.02);
console.log(`\n按阈值看实际 R ${upTrend ? '基本单调上行 —— 期望值本身有区分度' : '并不单调 —— 期望值高低并不能挑出更好的日子'}`);

// 最该看的一组：期望为正、但结论仍说等待的那些天
const posButWait = wait.filter((x) => x.claimedEv > 0);
const negButAct = act.filter((x) => x.claimedEv <= 0);
console.log('\n【「太保守」这个猜测】');
console.log(line('期望为正却说等待', posButWait));
console.log(line('期望为负却说动手', negButAct));
if (posButWait.length >= 10) {
  const r1 = AVG(posButWait.map((x) => x.realizedR));
  const r0 = AVG(wait.filter((x) => x.claimedEv <= 0).map((x) => x.realizedR));
  console.log(`  期望为正的等待日 ${r1 >= 0 ? '+' : ''}${r1.toFixed(3)}R，期望为负的等待日 ${r0 >= 0 ? '+' : ''}${r0.toFixed(3)}R，`
    + `差 ${r1 - r0 >= 0 ? '+' : ''}${(r1 - r0).toFixed(3)}R`);
}

// 分年份看：结论偏负是不是集中在某一年
const byYear = new Map();
for (const x of rows) {
  const y = String(x.date ?? '').slice(0, 4);
  if (!y) continue;
  if (!byYear.has(y)) byYear.set(y, { act: [], wait: [] });
  const b = byYear.get(y);
  (['build', 'build-trial', 'add'].includes(x.side) ? b.act : b.wait).push(x);
}
if (byYear.size > 1) {
  console.log('\n【分年份】动手 − 等待 的实际 R 差（样本薄的年份不给）');
  for (const [y, b] of [...byYear.entries()].sort()) {
    if (b.act.length < 5 || b.wait.length < 5) { console.log(`  ${y}　动手 ${b.act.length} / 等待 ${b.wait.length}　样本不够`); continue; }
    const d = AVG(b.act.map((x) => x.realizedR)) - AVG(b.wait.map((x) => x.realizedR));
    console.log(`  ${y}　动手 ${String(b.act.length).padStart(3)} / 等待 ${String(b.wait.length).padStart(3)}　`
      + `${d >= 0 ? '+' : ''}${d.toFixed(3)}R`);
  }
}
