/**
 * 量一下「资金流」这个付费信号到底有没有用（开发用，不参与产品）
 * 用法：node tools/measure-flow.mjs [--codes=sz002739,sh600519] [--days=1200] [--h=10]
 *
 * 为什么要有这个脚本。用户的原话是「付费分析没有很好利用付费接口能力，感觉和免费的差不多」。
 * 付费侧目前只有两道门（公告、财务）与两次降档（共识、下修），其余七个信号只做参照 ——
 * 理由写在方法论文档：**没有历史序列就无法证伪**。
 *
 * 但资金流有历史：`/stock/daily-fund-flows` 实测单只票能取到 1831 个交易日（七年多）。
 * 那就别猜它有没有用，用与整套方法论相同的口径量一遍：
 *
 *   ① 信号：当日主力净流出，且连续流出 ≥3 日（`mainNetInflow < 0`）。
 *   ② 结果：信号日之后第 10 个交易日的涨跌幅，与「所有交易日」这个基准比。
 *   ③ 纪律：非重叠取样（步长 = 持有期），与 tree 的口径一致。
 *
 * t 值不到 2 就当没有 —— 这个项目不许拿「看起来像」的东西当结论。
 *
 * 退出码：0 量完了 / 2 量不出来（没有 key、取不到、样本不足）
 */

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createMarket } from '../lib/market.js';
import { resolveDataDir } from '../lib/store.js';
import { IV_BASE } from '../lib/investoday.js';

const argv = process.argv.slice(2);
const getArg = (name, dflt) => {
  const v = argv.find((a) => a.startsWith(`--${name}=`));
  return v ? v.slice(name.length + 3) : dflt;
};
const codes = getArg('codes', 'sz002739,sh600519,sh601127,sz300750,sh601398,sz000001')
  .split(',').map((x) => x.trim()).filter(Boolean);
const DAYS = Number(getArg('days', '1200'));
const H = Number(getArg('h', '10'));

/**
 * 付费 apiKey 要从原始 config 里读。
 *
 * 两个坑：① `store.load()` 返回的是脱敏后的配置，`investoday.apiKey` 会被抹掉；
 * ② 当前 profile 目录（`DSH_PROFILE_DIR`）里常常只有 cache.json、没有 config.json，
 * 真正的 key 在 fallback 的 `~/.dsh/stock-desk/config.json`。
 */
function readKey() {
  const cands = [join(resolveDataDir().dir, 'config.json'), join(homedir(), '.dsh', 'stock-desk', 'config.json')];
  for (const p of cands) {
    if (!existsSync(p)) continue;
    try {
      const k = String(JSON.parse(readFileSync(p, 'utf8'))?.investoday?.apiKey ?? '').trim();
      if (k) return k;
    } catch { /* 换下一个 */ }
  }
  return '';
}

const market = createMarket();
const key = readKey();
if (!key) {
  console.log('没有付费 apiKey（config.json 的 investoday.apiKey），量不了 —— 退出码 2');
  process.exit(2);
}

/**
 * 取一段资金流历史。
 *
 * `pageSize` 上限是 500（1200 会直接报「pageSize不能大于最大值」），所以要翻页。
 * 单只票 totalCount 实测 1832 —— 七年多的日频，足够做一次像样的条件检验。
 */
async function flows(code, days) {
  const plain = code.replace(/^(sh|sz|bj)/, '');
  const out = [];
  const need = Math.ceil(days / 500);
  for (let page = 1; page <= need; page += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const res = await fetch(`${IV_BASE}/stock/daily-fund-flows`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ stockCode: plain, pageNum: page, pageSize: 500 }),
      });
      // eslint-disable-next-line no-await-in-loop
      const j = await res.json();
      if (j?.code !== 0 || !Array.isArray(j.data)) return { ok: false, error: String(j?.message ?? res.status).slice(0, 120) };
      out.push(...j.data);
      if (j.data.length < 500) break;
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e).slice(0, 120) };
    }
  }
  return { ok: true, rows: out };
}

const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const sd = (a) => {
  if (a.length < 2) return null;
  const m = mean(a);
  return Math.sqrt(a.reduce((s2, x) => s2 + (x - m) ** 2, 0) / (a.length - 1));
};
const welch = (a, b) => {
  const sa = sd(a); const sb = sd(b);
  if (!sa || !sb || a.length < 3 || b.length < 3) return null;
  return (mean(a) - mean(b)) / Math.sqrt((sa ** 2) / a.length + (sb ** 2) / b.length);
};
const win = (a) => (a.length ? (a.filter((x) => x > 0).length / a.length) * 100 : null);

console.log(`量资金流信号：连续净流出 ≥3 日 → 之后 ${H} 个交易日涨跌（非重叠取样，步长 ${H}）\n`);
const rowsOut = [];
for (const code of codes) {
  console.log(`──── ${code}`);
  // eslint-disable-next-line no-await-in-loop
  const fl = await flows(code, DAYS);
  if (!fl.ok) { console.log(`  取不到资金流：${fl.error}`); continue; }
  // eslint-disable-next-line no-await-in-loop
  const kl = await market.kline(code, { period: 'day', limit: 800, deep: true }).catch(() => null);
  const bars = kl?.candles ?? [];
  if (bars.length < 60) { console.log(`  K 线不足（${bars.length} 根），跳过`); continue; }

  const byDate = new Map();
  for (const r of fl.rows) {
    const d = String(r.date).slice(0, 10);
    const v = Number(r.mainNetInflow);
    if (Number.isFinite(v)) byDate.set(d, v);
  }
  const series = bars.map((b) => byDate.get(String(b.date).slice(0, 10)) ?? null);
  const close = bars.map((b) => Number(b.close));

  const streak = [];
  let run = 0;
  for (let i = 0; i < series.length; i += 1) {
    const v = series[i];
    if (v === null) { streak.push(null); run = 0; continue; }
    run = v < 0 ? run + 1 : 0;
    streak.push(run);
  }

  const cond = [];
  const base = [];
  for (let i = 0; i + H < bars.length; i += H) {
    if (!Number.isFinite(close[i]) || !Number.isFinite(close[i + H])) continue;
    const ret = ((close[i + H] - close[i]) / close[i]) * 100;
    base.push(ret);
    if (streak[i] !== null && streak[i] >= 3) cond.push(ret);
  }
  if (cond.length < 8) { console.log(`  条件组样本只有 ${cond.length} 个，太少，不判`); continue; }
  const t = welch(cond, base);
  rowsOut.push({ code, cond, base, t });
  console.log(`  条件组（连续流出≥3日）：${cond.length} 次，平均 ${mean(cond).toFixed(2)}%，胜率 ${win(cond).toFixed(0)}%`);
  console.log(`  基准（全部交易日）  ：${base.length} 次，平均 ${mean(base).toFixed(2)}%，胜率 ${win(base).toFixed(0)}%`);
  console.log(`  均值差 ${(mean(cond) - mean(base)).toFixed(2)} 个百分点，t = ${t === null ? '—' : t.toFixed(2)}`);
}

console.log('\n════════ 汇总 ════════');
if (!rowsOut.length) {
  console.log('  没有一只票量得出来（样本不足或取不到）');
  process.exitCode = 2;
} else {
  const poolC = rowsOut.flatMap((r) => r.cond);
  const poolB = rowsOut.flatMap((r) => r.base);
  const t = welch(poolC, poolB);
  console.log(`  合计条件组 ${poolC.length} 次，平均 ${mean(poolC).toFixed(2)}%；基准 ${poolB.length} 次，平均 ${mean(poolB).toFixed(2)}%`);
  console.log(`  合并 t = ${t === null ? '—' : t.toFixed(2)}${Math.abs(t ?? 0) >= 2 ? '（超过 2，值得继续）' : '（不到 2，不能当信号用）'}`);
}
