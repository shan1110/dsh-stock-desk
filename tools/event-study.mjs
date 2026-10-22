/**
 * 事件研究：付费接口里的「事件」到底有没有方向。
 * 用法：node tools/event-study.mjs [--codes=sz002739,sh600519] [--horizons=5,10,20] [--live]
 *
 * 为什么要做这件事。付费档给了公告、研报评级、调研、特别提示四类事件，
 * 产品里它们被当成「门」（解禁就不建仓、评级下调就降级），却从来没被检验过：
 * 这些事件之后 N 天，股价到底有没有可分辨的差异？
 *
 * 不检验就加权，等于把「听起来专业」当证据。这个脚本就是那道检验：
 * ① 每个事件按其首个交易日取前向 N 日收益；
 * ② 同一类型相邻事件若落在同一持有期内，只留第一个（不重叠）；
 * ③ 与「全样本任意一天的前向收益」比，算超额与 t 值；
 * ④ 报「要检测 1 个百分点的超额，需要多少个事件」—— 事件不够就明确说不够。
 *
 * 默认离线（用 tools/fixtures 里记录过的事件数据），加 --live 才打付费接口。
 */

import { readFileSync, existsSync } from 'node:fs';
import { investodayEvents } from '../lib/investoday.js';
import { createMarket } from '../lib/market.js';

const args = process.argv.slice(2);
const arg = (n, d) => {
  const hit = args.find((x) => x.startsWith(`--${n}=`));
  return hit ? hit.split('=')[1] : d;
};
const live = args.includes('--live');
const horizons = arg('horizons', '5,10,20').split(',').map(Number).filter((x) => x > 0);
const codes = arg('codes', 'sz002739,sh600519,sz000712,sz300750,sh601318,sh600036').split(',').map((x) => x.trim()).filter(Boolean);

/** 从 fixtures 读事件；没有就返回 null */
const offlineEvents = (code) => {
  const p = `tools/fixtures/${code}.json`;
  if (!existsSync(p)) return null;
  const fx = JSON.parse(readFileSync(p, 'utf8'));
  const p2 = fx.paid?.data;
  if (!p2) return null;
  const ann = p2.announcements ?? {};
  const rows = (ann.recent ?? []).map((r) => ({ date: r.date, title: r.title, kind: null }));
  const risks = (ann.risks ?? []).map((r) => ({ date: r.date, title: r.title, kind: r.risk ?? null }));
  const reports = [];
  // 注意：slimSnapshot 之后的 ratings 是「评级分布」（{买入:16,...}），不是逐条研报。
  // 离线只有最新那一条研报带日期；逐条研报要走 --live。
  if (p2.reports?.latest?.date) reports.push(p2.reports.latest);
  return { announcements: [...rows, ...risks], ratings: reports, research: p2.inst?.date ? [{ date: p2.inst.date, instCount: p2.inst.instCount ?? null }] : [], notices: [] };
};

const apiKey = (() => {
  try {
    const cfg = JSON.parse(readFileSync(`${process.env.USERPROFILE}/.dsh/stock-desk/config.json`, 'utf8'));
    return String(cfg.investoday?.apiKey ?? '');
  } catch { return ''; }
})();

const market = createMarket({});

/** 事件日 → 该日或之后第一根 K 线的下标 */
const idxOfDate = (candles, date) => candles.findIndex((c) => String(c.date) >= String(date));

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const sd = (xs) => {
  if (xs.length < 2) return null;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};

/** 前向 h 日收益（%），算不出来返回 null */
const fwd = (candles, i, h) => {
  const a = candles[i]?.close;
  const b = candles[i + h]?.close;
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0) return null;
  return ((b - a) / a) * 100;
};

/** 全样本基准：每一天的前向收益（重叠也留着 —— 基准要的是分布，不是独立样本） */
const baseline = (candles, h) => {
  const out = [];
  for (let i = 0; i + h < candles.length; i++) {
    const v = fwd(candles, i, h);
    if (Number.isFinite(v)) out.push(v);
  }
  return out;
};

const tStat = (xs, base) => {
  if (xs.length < 3) return null;
  const m = mean(xs);
  const s = sd(xs);
  const bm = mean(base);
  const bs = sd(base);
  if (!Number.isFinite(s) || !Number.isFinite(bs) || s === 0) return null;
  // 两组均值差的近似 t：分母用事件组的标准误（基准样本远大于事件组）
  return (m - bm) / (s / Math.sqrt(xs.length));
};

/** 检测 delta 个百分点超额、双侧 α=0.05、功效 80% 需要的事件数（近似：n ≈ 15.7·σ²/δ²） */
const powerN = (sigma, delta = 1) => (Number.isFinite(sigma) && sigma > 0 ? Math.ceil((15.7 * sigma * sigma) / (delta * delta)) : null);

const results = [];
for (const code of codes) {
  // eslint-disable-next-line no-await-in-loop
  const k = await market.kline(code, { period: 'day', limit: 800 });
  const candles = k?.candles ?? [];
  if (candles.length < 120) { console.log(`${code}: K 线不够（${candles.length} 根），跳过`); continue; }

  let ev = offlineEvents(code);
  if (live && apiKey) {
    // eslint-disable-next-line no-await-in-loop
    const r = await investodayEvents(code, { apiKey });
    if (r.ok) ev = r.events;
    else console.log(`${code}: 事件取失败 ${r.error ?? ''}`);
  } else if (!ev && live) {
    console.log(`${code}: 没有 API Key，跳过事件`);
  }
  if (!ev) continue;

  const types = [];
  if (ev.announcements?.length) {
    const byKind = new Map();
    for (const a of ev.announcements) {
      const kind = a.kind ?? (a.risk ? a.risk : null);
      if (!kind) continue;
      if (!byKind.has(kind)) byKind.set(kind, []);
      byKind.get(kind).push(a);
    }
    for (const [kind, list] of byKind) types.push({ name: `公告·${kind}`, rows: list });
  }
  if (ev.ratings?.length) {
    const cuts = ev.ratings.filter((r) => Number.isFinite(r.target) && Number.isFinite(r.targetPrev) && r.target < r.targetPrev);
    const ups = ev.ratings.filter((r) => Number.isFinite(r.target) && Number.isFinite(r.targetPrev) && r.target > r.targetPrev);
    if (cuts.length) types.push({ name: '研报·目标价下调', rows: cuts });
    if (ups.length) types.push({ name: '研报·目标价上调', rows: ups });
  }
  if (ev.research?.length) types.push({ name: '机构调研', rows: ev.research });
  if (ev.notices?.length) types.push({ name: '特别提示', rows: ev.notices });

  for (const t of types) {
    // 事件按日期排序、去重
    const seen = new Set();
    const rows = t.rows
      .filter((r) => r.date && !seen.has(r.date) && seen.add(r.date))
      .sort((a, b) => String(a.date).localeCompare(String(b.date)))
      .map((r) => ({ ...r, i: idxOfDate(candles, r.date) }))
      .filter((r) => r.i >= 0);
    if (!rows.length) continue;

    for (const h of horizons) {
      const base = baseline(candles, h);
      const used = [];
      const rets = [];
      for (const r of rows) {
        if (r.i + h >= candles.length) continue;
        // 不重叠：与上一个已用事件相隔不足 h 根的跳过
        if (used.length && r.i - used[used.length - 1] < h) continue;
        const v = fwd(candles, r.i, h);
        if (!Number.isFinite(v)) continue;
        used.push(r.i);
        rets.push(v);
      }
      results.push({
        code,
        type: t.name,
        horizon: h,
        n: rets.length,
        mean: mean(rets),
        baseMean: mean(base),
        excess: Number.isFinite(mean(rets)) && Number.isFinite(mean(base)) ? mean(rets) - mean(base) : null,
        t: tStat(rets, base),
        sd: sd(rets),
        rets,
        baseMeanAll: mean(base),
        power: powerN(sd(rets)),
      });
    }
  }
}


/** 跨票合并：同一类型同一持有期的事件合在一起看 */
const pooled = new Map();
for (const r of results) {
  const key = `${r.type}|${r.horizon}`;
  if (!pooled.has(key)) pooled.set(key, { type: r.type, horizon: r.horizon, rets: [], bases: [] });
  const p = pooled.get(key);
  p.rets.push(...r.rets);
  p.bases.push(...r.rets.map(() => r.baseMeanAll));
}
const fmt = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');
console.log('\n事件研究（前向收益，单位 %；超额 = 事件组均值 − 全样本均值）');
console.log('类型'.padEnd(22) + 'N'.padStart(4) + '均值'.padStart(9) + '基准'.padStart(9) + '超额'.padStart(9) + 't值'.padStart(7) + '需要N'.padStart(7));
for (const r of results.filter((x) => x.horizon === horizons[0])) {
  console.log(`${(r.type).slice(0, 20).padEnd(22)}${String(r.n).padStart(4)}${fmt(r.mean).padStart(9)}${fmt(r.baseMean).padStart(9)}${fmt(r.excess).padStart(9)}${fmt(r.t, 2).padStart(7)}${String(r.power ?? '—').padStart(7)}`);
}
console.log(`\n（只看 ${horizons[0]} 日这一档；「需要N」= 检测 1 个百分点超额、80% 功效所需的事件数）`);

console.log('跨票合并（同一类型、同一持有期的事件合在一起）：');
console.log('类型'.padEnd(22) + 'N'.padStart(5) + '均值'.padStart(9) + '基准'.padStart(9) + '超额'.padStart(9) + 't值'.padStart(7) + '需要N'.padStart(7));
for (const h of horizons) {
  for (const p of [...pooled.values()].filter((x) => x.horizon === h).sort((a, b) => b.rets.length - a.rets.length)) {
    if (p.rets.length < 3) continue;
    const m = mean(p.rets);
    const bm = mean(p.bases);
    const t = tStat(p.rets, p.bases);
    console.log(`${(p.type).slice(0, 20).padEnd(22)}${String(p.rets.length).padStart(5)}${fmt(m).padStart(9)}${fmt(bm).padStart(9)}${fmt(m - bm).padStart(9)}${fmt(t, 2).padStart(7)}${String(powerN(sd(p.rets)) ?? '—').padStart(7)}`);
  }
}

const usable = results.filter((r) => r.n >= 8 && Number.isFinite(r.t) && Math.abs(r.t) >= 2);
if (!usable.length) console.log('结论：没有任何一类的超额达到 2 个标准误，不能据此加权。');
else {
  console.log('结论：以下类型达到 2 个标准误（仍需在更多票上复核）：');
  for (const r of usable) console.log(`  ${r.code} ${r.type} ${r.horizon}日：超额 ${fmt(r.excess)}%，t=${fmt(r.t)}，N=${r.n}`);
}
console.log('');
