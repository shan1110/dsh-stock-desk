/**
 * 结论复盘：把历史切成一天一天，看当时给出的结论后来怎么样。
 *
 * 为什么要做这件事。整套方法论的前提是「结论有区分度」—— 说建仓的那些日子，
 * 之后应该比说等待的那些日子更好。这个前提一直只是**假设**：每一节的概率都验过，
 * 但「结论本身管不管用」从来没验过。没有这一步，所有精细的概率都架在一个没检验的假设上。
 *
 * 做法：沿着历史每 20 个交易日取一个点，只用**那一天之前**的数据重算一次结论，
 * 记下结论与之后 10 个交易日的收益，最后按结论分组看。
 *
 * 三条规矩：
 *
 * ① 只用当天之前的数据。截断 K 线是唯一的办法，绝不能把未来的K线喂进去 —— 那是最常见的作弊。
 * ② 样本少就直说。一个结论若只有 3 次，不给平均收益。
 * ③ 不因为结果难看就改口径。这份脚本先跑出来，再谈要不要改方法论。
 *
 * 用法：
 *   node tools/stance-audit.mjs                 # 默认 sz002739 夹具，每 20 天取一点
 *   node tools/stance-audit.mjs sh600519 10     # 指定夹具与步长
 *
 * @author cai shan
 * @date 2026-10-23 15:40
 */

import { readFileSync } from 'node:fs';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';

const code = process.argv[2] ?? 'sz002739';
const step = Math.max(5, Number(process.argv[3]) || 20);
const HORIZON = 10;
const MIN_N = 5;

const fx = JSON.parse(readFileSync(`tools/fixtures/${code}.json`, 'utf8'));
const day = fx.day.candles;
const idx = fx.index.candles;

const marketFor = (cut) => ({
  async kline(c, o = {}) {
    if (c === INDEX_CODE) {
      // 指数也截到当天：否则就是拿未来的大盘去判断过去
      const date = day[cut - 1]?.date;
      const upto = idx.filter((x) => !date || x.date <= date);
      return { ok: true, candles: upto, deepOk: true, name: '上证指数' };
    }
    if (o.period === 'week') {
      const date = day[cut - 1]?.date;
      return { ok: true, candles: fx.week.candles.filter((x) => !date || x.date <= date) };
    }
    return { ok: true, candles: day.slice(0, cut), deepOk: true };
  },
  async session() { return { open: true }; },
  async overview() { return null; },
});
const store = {
  async load() { return { investoday: { apiKey: 'k', enabled: true }, positions: {} }; },
  async save() {},
};

const rows = [];
for (let cut = 120; cut + HORIZON <= day.length; cut += step) {
  // eslint-disable-next-line no-await-in-loop
  const r = await collectAnalysis({
    market: marketFor(cut), store, ivSnapshot: async () => ({ ok: false, code: 'FREE' }),
  }, code, { paid: false });
  if (!r.ok) { rows.push({ cut, error: r.error }); continue; }
  const side = r.data?.decision?.stance?.side ?? null;
  const c0 = day[cut - 1].close;
  const c1 = day[cut - 1 + HORIZON].close;
  const ret = Number.isFinite(c0) && c0 > 0 && Number.isFinite(c1) ? ((c1 - c0) / c0) * 100 : null;
  const d = r.data?.decision;
  const upPx = d?.up?.price;
  const downPx = d?.down?.price;
  // 首达：窗口内先碰到哪一边。同一天两边都碰到，按「先到下沿」算 ——
  // 这是保守约定，也是决策层 R 的口径（同一天双触时不能假装先到上面）
  let path = null;
  if (Number.isFinite(upPx) && Number.isFinite(downPx)) {
    for (let k = 0; k < HORIZON && cut + k < day.length; k++) {
      const b = day[cut + k];
      const hitUp = b.high >= upPx;
      const hitDown = b.low <= downPx;
      if (hitDown) { path = 'down'; break; }
      if (hitUp) { path = 'up'; break; }
    }
    if (!path) path = 'flat';
  }
  const tree = (d?.trees ?? []).find((t) => t.horizon === (d?.primaryHorizon ?? 10));
  // 实际 R 用的规则与决策层一致：先到上沿 +赔率 R，先到下沿 -1 R，两边都没碰按期末收盘折算
  const ratio = Number.isFinite(upPx) && Number.isFinite(downPx) && downPx > 0 && Number.isFinite(d?.close)
    ? (upPx - d.close) / (d.close - downPx) : null;
  let realizedR = null;
  if (Number.isFinite(ratio) && path) {
    const endIdx = Math.min(day.length - 1, cut + HORIZON - 1);
    const endClose = day[endIdx].close;
    const downDist = d.close - downPx;
    if (path === 'up') realizedR = ratio;
    else if (path === 'down') realizedR = -1;
    else realizedR = downDist > 0 ? (endClose - d.close) / downDist : null;
  }
  const claimedEv = Number.isFinite(d?.ev?.point) ? d.ev.point : null;
  // 路上最深浮亏 / 浮盈（从决策那天的收盘算起，按窗口内最低价、最高价）
  let maePct = null;
  let mfePct = null;
  if (Number.isFinite(d?.close) && d.close > 0) {
    const win = day.slice(cut, Math.min(day.length, cut + HORIZON));
    if (win.length) {
      const low = Math.min(...win.map((b) => b.low));
      const high = Math.max(...win.map((b) => b.high));
      maePct = ((low - d.close) / d.close) * 100;
      mfePct = ((high - d.close) / d.close) * 100;
    }
  }
  rows.push({ cut, date: day[cut - 1].date, side, ret, path, pUpSaid: tree?.pUp ?? null, realizedR, claimedEv, maePct, mfePct });
}

const ok = rows.filter((x) => x.side && Number.isFinite(x.ret));
const bySide = new Map();
for (const x of ok) {
  if (!bySide.has(x.side)) bySide.set(x.side, []);
  bySide.get(x.side).push(x.ret);
}
const stats = (a) => {
  const n = a.length;
  const avg = a.reduce((x, y) => x + y, 0) / n;
  if (n > 1) {
    const v = a.reduce((x, y) => x + (y - avg) ** 2, 0) / (n - 1);
    const se = Math.sqrt(v / n);
    return { n, avg, se, t: se > 0 ? avg / se : null };
  }
  return { n, avg, se: null, t: null };
};
const med = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
};

console.log(`\n${code}　每 ${step} 个交易日取一点　共 ${rows.length} 个采样日　算得出来 ${ok.length} 个　后续 ${HORIZON} 日收益口径`);
console.log('结论'.padEnd(12) + '次数'.padStart(6) + '中位收益'.padStart(12) + '平均收益'.padStart(12) + '涨的比例'.padStart(12) + 't 值'.padStart(9));
for (const [side, list] of [...bySide.entries()].sort((a, b) => b[1].length - a[1].length)) {
  const avg = list.reduce((a, b) => a + b, 0) / list.length;
  const up = (list.filter((x) => x > 0).length / list.length) * 100;
  const thin = list.length < MIN_N;
  console.log(`${side.padEnd(12)}${String(list.length).padStart(6)}`
    + `${(thin ? '样本不够' : `${med(list).toFixed(2)}%`).padStart(12)}`
    + `${(thin ? '—' : `${avg >= 0 ? '+' : ''}${avg.toFixed(2)}%`).padStart(12)}`
    + `${(thin ? '—' : `${up.toFixed(0)}%`).padStart(12)}`
    + `${(thin || stats(list).t === null ? '—' : stats(list).t.toFixed(2)).padStart(9)}`);
}
// ---- 首达口径：与产品说的一致（三个价位、先碰哪边），而不是 N 日后收盘
const paths = rows.filter((x) => x.side && x.path);
if (paths.length >= MIN_N * 2) {
  console.log(`\n【首达口径】窗口 ${HORIZON} 个交易日，同一天双触按先到下沿算`);
  console.log('结论'.padEnd(12) + '次数'.padStart(6) + '先碰上沿'.padStart(12) + '先碰下沿'.padStart(12) + '两边都没碰'.padStart(14) + '当时说的胜率'.padStart(16));
  const line = (label, list) => {
    const n = list.length;
    const u = (list.filter((x) => x.path === 'up').length / n) * 100;
    const dn = (list.filter((x) => x.path === 'down').length / n) * 100;
    const f = 100 - u - dn;
    const said = list.filter((x) => Number.isFinite(x.pUpSaid));
    const saidAvg = said.length ? said.reduce((a, b) => a + b.pUpSaid, 0) / said.length : null;
    const thin = n < MIN_N;
    console.log(`${label.padEnd(12)}${String(n).padStart(6)}`
      + `${(thin ? '样本不够' : `${u.toFixed(1)}%`).padStart(12)}`
      + `${(thin ? '—' : `${dn.toFixed(1)}%`).padStart(12)}`
      + `${(thin ? '—' : `${f.toFixed(1)}%`).padStart(14)}`
      + `${(thin || saidAvg === null ? '—' : `${saidAvg.toFixed(1)}%`).padStart(16)}`);
    return thin ? null : { n, u, dn };
  };
  for (const [side, list] of [...new Set(paths.map((x) => x.side))].map((z) => [z, paths.filter((x) => x.side === z)])) line(side, list);
  line('全部样本', paths);
  // 关键：把「当时说的胜率」与「实际先碰上沿的比例」并排，差多少一目了然
  console.log('  （最后一列是当天决策层自己说的「先到上方」概率；与实测并排才知道它准不准）');
}

// ---- 期望 R：当时说的与事后按同一规则算出来的
const rs = rows.filter((x) => Number.isFinite(x.realizedR) && Number.isFinite(x.claimedEv));
if (rs.length >= MIN_N) {
  const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  const se = (a) => {
    const m = avg(a);
    if (a.length < 2) return null;
    return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1) / a.length);
  };
  console.log(`\n【期望 R】按同一套规则事后算：先到上沿 +赔率、先到下沿 −1R、都没碰按期末收盘折算`);
  console.log('结论'.padEnd(12) + '次数'.padStart(6) + '当时说的'.padStart(12) + '实际平均'.padStart(12) + '差'.padStart(10) + '实际的标准误'.padStart(14));
  const lineR = (label, list) => {
    const n = list.length;
    if (n < MIN_N) { console.log(`${label.padEnd(12)}${String(n).padStart(6)}  样本不够`); return; }
    const said = avg(list.map((x) => x.claimedEv));
    const real = avg(list.map((x) => x.realizedR));
    const e = se(list.map((x) => x.realizedR));
    console.log(`${label.padEnd(12)}${String(n).padStart(6)}`
      + `${`${said >= 0 ? '+' : ''}${said.toFixed(2)}`.padStart(12)}`
      + `${`${real >= 0 ? '+' : ''}${real.toFixed(2)}`.padStart(12)}`
      + `${`${real - said >= 0 ? '+' : ''}${(real - said).toFixed(2)}`.padStart(10)}`
      + `${(e === null ? '—' : `±${(e * 1.96).toFixed(2)}`).padStart(14)}`);
  };
  for (const side of [...new Set(rs.map((x) => x.side))]) lineR(side, rs.filter((x) => x.side === side));
  lineR('全部样本', rs);
  const allReal = rs.map((x) => x.realizedR);
  const allSaid = rs.map((x) => x.claimedEv);
  const diff = avg(allReal) - avg(allSaid);
  const seD = Math.sqrt((se(allReal) ?? 0) ** 2 + (se(allSaid) ?? 0) ** 2);
  console.log(`  总体：实际比当时说的 ${diff >= 0 ? '+' : ''}${diff.toFixed(2)} R，差的标准误 ±${seD.toFixed(2)}，`
    + `t ≈ ${seD > 0 ? (diff / seD).toFixed(2) : '—'}`);
  console.log('  （最后一列是实际平均值的 95% 区间半径；它跨过 0 就说明「这条路径本身赚不赚」判不了）');
}

// ---- 路上要扛多深：最大浮亏的中位与最差一成。这一栏对「该走的时候走」才有话
const mm = rows.filter((x) => Number.isFinite(x.maePct));
if (mm.length >= MIN_N) {
  const q = (a, p) => {
    const s2 = [...a].sort((x, y) => x - y);
    const i = Math.min(s2.length - 1, Math.max(0, Math.floor((s2.length - 1) * p)));
    return s2[i];
  };
  console.log(`\n【路上要扛多深】窗口 ${HORIZON} 个交易日，从决策那天的收盘算起`);
  console.log('结论'.padEnd(12) + '次数'.padStart(6) + '浮亏中位'.padStart(12) + '最差一成'.padStart(12) + '浮盈中位'.padStart(12));
  const lineM = (label, list) => {
    const n = list.length;
    if (n < MIN_N) { console.log(`${label.padEnd(12)}${String(n).padStart(6)}  样本不够`); return; }
    const mae = list.map((x) => x.maePct);
    const mfe = list.map((x) => x.mfePct);
    console.log(`${label.padEnd(12)}${String(n).padStart(6)}`
      + `${`${q(mae, 0.5).toFixed(2)}%`.padStart(12)}`
      + `${`${q(mae, 0.1).toFixed(2)}%`.padStart(12)}`
      + `${`${q(mfe, 0.5).toFixed(2)}%`.padStart(12)}`);
  };
  for (const side of [...new Set(mm.map((x) => x.side))]) lineM(side, mm.filter((x) => x.side === side));
  lineM('全部样本', mm);
  console.log('  （最差一成 = 第 10 百分位：十次里最难受的那一次大概要扛多深）');
}

const errs = rows.filter((x) => x.error);
if (errs.length) console.log(`\n算不出来的 ${errs.length} 个（第一个：${errs[0].error}）`);

// 「动作型结论」与「等待」的对比：方法论的核心claim 就在这里
const act = ok.filter((x) => ['build', 'build-trial', 'add'].includes(x.side)).map((x) => x.ret);
const wait = ok.filter((x) => x.side === 'wait').map((x) => x.ret);
if (act.length >= MIN_N && wait.length >= MIN_N) {
  const d = (act.reduce((a, b) => a + b, 0) / act.length) - (wait.reduce((a, b) => a + b, 0) / wait.length);
  const sa = stats(act);
  const sw = stats(wait);
  console.log(`\n动手类（建仓/试仓/加仓）${act.length} 次平均 ${(act.reduce((a, b) => a + b, 0) / act.length).toFixed(2)}%，`
    + `等待 ${wait.length} 次平均 ${(wait.reduce((a, b) => a + b, 0) / wait.length).toFixed(2)}%，差 ${d >= 0 ? '+' : ''}${d.toFixed(2)} 个百分点`);
  const seD = Math.sqrt((sa.se ?? 0) ** 2 + (sw.se ?? 0) ** 2);
  console.log(`  两者的差 ±${seD.toFixed(2)}（1 个标准误）；t ≈ ${seD > 0 ? (d / seD).toFixed(2) : '—'}`
    + `　—— 不到 2 就是「还不能说它有区分度」`);
} else {
  console.log(`\n动手类 ${act.length} 次、等待 ${wait.length} 次：样本不足 ${MIN_N} 次，不给对比结论`);
}
