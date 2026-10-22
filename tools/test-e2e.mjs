/**
 * 端到端重放（开发用）
 * 用法：node tools/test-e2e.mjs [--only=sz002739] [--self-check]
 *
 * 存在理由。十一个离线套件证明的是「每块自己算得对」，证明不了「拼在一起、拿真实数据跑，
 * 一屏是否自洽」。这件事只能靠真实数据验，而数据源被拦时验不了 —— 于是：
 *
 *   ① 数据源可用时先跑 `node tools/record-fixture.mjs` 录一份夹具（一次性成本）；
 *   ② 这个脚本把夹具伪造成 market / ivSnapshot，跑完整 collectAnalysis，
 *      再用 lib\audit.js 查一屏是否自洽，并断言几件与数据无关但必须成立的事。
 *
 * `--self-check` 用一段合成的确定性序列验「重放管道本身没坏」（不伪装成真实行情）：
 * 它只证明夹具→market→分析→断言这条路能跑通，不证明分析方法在真实数据上成立。
 *
 * 退出码：0 全部通过 / 1 有失败 / 2 没有夹具（未录制）
 */

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';
import { auditAnalysis, auditLine } from '../lib/audit.js';
import { renderFacts } from '../lib/facts.js';
import { allowedIds } from '../lib/narrate.js';

const here = dirname(fileURLToPath(import.meta.url));
const DIR = resolve(here, 'fixtures');
const argv = process.argv.slice(2);
const selfCheck = argv.includes('--self-check');
const only = argv.find((a) => a.startsWith('--only='))?.slice('--only='.length) ?? null;

let pass = 0;
let fail = 0;
const check = (name, ok, note = '') => {
  if (ok) { pass += 1; console.log(`    PASS ${name}${note ? `  → ${note}` : ''}`); } else { fail += 1; console.log(`    FAIL ${name}${note ? `  → ${note}` : ''}`); }
};

/** 合成序列：只在 --self-check 里用，确定性（同一个种子永远同一段），不冒充真实行情 */
function synthetic(n = 400, seed = 20261022) {
  let x = seed;
  const rnd = () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
  const bars = [];
  let close = 20;
  for (let i = 0; i < n; i += 1) {
    const drift = 0.0004 + (rnd() - 0.5) * 0.02;
    const open = close;
    close = Math.max(1, close * (1 + drift));
    const hi = Math.max(open, close) * (1 + rnd() * 0.006);
    const lo = Math.min(open, close) * (1 - rnd() * 0.006);
    const day = new Date(Date.UTC(2024, 0, 1) + i * 86400000).toISOString().slice(0, 10);
    bars.push({ date: day, open: +open.toFixed(2), high: +hi.toFixed(2), low: +lo.toFixed(2), close: +close.toFixed(2), volume: Math.round(1e5 + rnd() * 9e5) });
  }
  return { ok: true, candles: bars };
}

/** 把一份夹具折成 market 与 ivSnapshot */
function replayFrom(fx) {
  const day = fx.day?.candles ?? [];
  const week = fx.week?.candles ?? [];
  const idxDay = fx.index?.candles ?? [];
  const market = {
    async kline(code, opts = {}) {
      if (code === INDEX_CODE) return { ok: true, name: '上证指数', candles: idxDay, deepOk: true };
      if (opts.period === 'week') return { ok: true, name: fx.name ?? '', candles: week };
      return { ok: true, name: fx.name ?? '', candles: day, deepOk: Boolean(fx.day?.deepOk) };
    },
    async session() { return fx.session ?? { open: true, ts: null }; },
    async quote() { return { ok: false, error: '夹具不含实时报价' }; },
  };
  const store = { async load() { return fx.settings ?? {}; }, async save() {} };
  const ivSnapshot = async () => (fx.paid
    ? { ok: true, data: fx.paid.data, ms: 0 }
    : { ok: false, code: 'NO_PAID_FIXTURE', ms: 0, error: '夹具里没有付费快照' });
  return { market, store, ivSnapshot, day };
}

/** 跑一份并断言 */
async function runOne(label, fx, paid) {
  const { market, store, ivSnapshot, day } = replayFrom(fx);
  console.log(`\n──── ${label}（${day.length} 根日线${fx.week?.candles?.length ? ` / ${fx.week.candles.length} 根周线` : ''}${fx.paid ? ' / 含付费' : ''}）`);
  const r = await collectAnalysis({ market, store, ivSnapshot }, fx.code, { paid });
  check('分析能跑完', r?.ok === true, r?.ok ? '' : String(r?.error ?? '').slice(0, 90));
  if (!r?.ok) return;
  const A = r.data;

  // ① 与数据无关、但必须成立的几件事
  const last = day[day.length - 1]?.close;
  check('现价 = 最后一根收盘', Number.isFinite(A.decision?.close) && Math.abs(A.decision.close - last) < 0.005,
    `${A.decision?.close} vs ${last}`);
  check('默认持有期是十天', A.decision?.primaryHorizon === 10 || A.isIndex, String(A.decision?.primaryHorizon));
  if (!A.position?.held) check('空仓时不给四种做法', !A.options, Boolean(A.options));
  else check('持仓时给四种做法（有不动的三档金额）', Boolean(A.options?.rows?.length), String(A.options?.rows?.length));
  // 四种做法的概率口径：不动那一行必须与决策层同一棵树，其余三行各有各的口径。
  // 这条断言是「一屏两个数」的守门人：加仓那一行如果偷偷用了 pUp，这里立刻红
  if (A.options?.rows?.length) {
    const hold = A.options.rows.find((r) => r.key === "hold");
    const tree = A.decision?.trees?.find((t) => t.horizon === A.decision.primaryHorizon);
    check("四种做法：不动那一行的概率 = 主持有期那棵树的 pUp",
      !tree || Math.abs(hold.odds.pct - Math.round(tree.pUp * 10) / 10) < 0.05,
      `${hold.odds.pct} vs ${tree?.pUp}`);
    const defs = A.options.rows.map((r) => r.odds.def);
    check("四种做法：每行口径不同", new Set(defs).size === A.options.rows.length, defs.join(" / "));
    const add = A.options.rows.find((r) => r.key === "add");
    check("四种做法：加仓那一行用到期分布，不是首达概率",
      !A.dist || add.odds.pct === A.dist.pPositive, `${add.odds.pct} vs ${A.dist?.pPositive}`);
  }

  // ② 一屏自洽
  const bad = auditAnalysis(A);
  check('一屏自洽', bad.length === 0, auditLine(bad).slice(0, 160));
    // 入场价阶梯：现价那一行就是结论本身，两个数必须一样 ——
    // 两边各用各的采样起点时，同一件事出现过 -0.02 与 -0.03 两个期望
    if (!A.isIndex && A.ladder?.rows?.length) {
      const nowRow = A.ladder.rows.find((x) => x.id === 'now');
      check('阶梯里「现价」那一行的期望 = 结论里的期望',
        !nowRow || !Number.isFinite(A.decision?.ev?.point)
          || Math.abs(nowRow.ev - A.decision.ev.point) < 0.005,
        `${nowRow?.ev} vs ${A.decision?.ev?.point}`);
      const hzMain = A.hz?.rows?.find((x) => x.isPrimary);
      check('持有期里主档那一行 = 结论的期望',
        !hzMain || !Number.isFinite(A.decision?.ev?.point) || Math.abs(hzMain.ev - A.decision.ev.point) < 0.005,
        `${hzMain?.ev} vs ${A.decision?.ev?.point}`);
      check('阶梯里「现价」那一行的样本数 = 结论里的样本数',
        !nowRow || nowRow.n === A.decision?.trees?.find((t) => t.horizon === A.decision.primaryHorizon)?.n,
        `${nowRow?.n} vs ${A.decision?.trees?.find((t) => t.horizon === A.decision.primaryHorizon)?.n}`);
    }

  // ③ 事实表能渲染、每个编号都在白名单里
  const text = renderFacts(A).join('\n');
  check('事实表非空', text.length > 500, `${text.length} 字`);
  const allowed = allowedIds(A);
  check('事实表里没有放行不了的编号', !bad.some((x) => x.code === 'facts-id-not-allowed'),
    bad.filter((x) => x.code === 'facts-id-not-allowed').map((x) => x.msg).join('；').slice(0, 120));
  check('大盘分档这一节在场（夹具含上证日线时）', !fx.index?.candles?.length || /大盘|REG|regime/.test(text) || Boolean(A.decision?.regime), String(Boolean(A.decision?.regime)));
  check('白名单非空', allowed.size > 5, String(allowed.size));
  // 路上最深回撤：树里有了，事实表就得印，且不许是 undefined
  {
    const t = A.decision?.trees?.find((x) => x.horizon === A.decision.primaryHorizon);
    if (t) {
      check('回撤：树里有路上最深回撤', Number.isFinite(t.maeUpMedian) || Number.isFinite(t.maeFlatMedian), `${t.maeUpMedian}/${t.maeFlatMedian}`);
      check('回撤：数值是负数或零（回撤不是浮盈）', !Number.isFinite(t.maeUpMedian) || t.maeUpMedian <= 0, String(t.maeUpMedian));
      check('回撤：事实表印出来了', !A.isIndex || /路上最深回撤/.test(text), '');
      check('回撤：事实表里没有 undefined', !/undefined/.test(text), '');
    }
  }
  // 止损对照：四档都在，且最优那档的期望确实是最高的（不是随便标一个）
  if (A.stopSens?.rows?.length) {
    check('止损对照：四档', A.stopSens.rows.length === 4, String(A.stopSens.rows.length));
    const evs = A.stopSens.rows.map((x) => x.ev).filter((x) => Number.isFinite(x));
    check('止损对照：最优那档期望最高', !A.stopSens.best || A.stopSens.best.ev === Math.max(...evs),
      `${A.stopSens.best?.ev} vs ${Math.max(...evs)}`);
    check('止损对照：目标与决策层的上方边界是同一个数',
      Math.abs(A.stopSens.upPct - A.decision.up.pct) < 0.01, `${A.stopSens.upPct} vs ${A.decision.up.pct}`);
    check('止损对照：事实表里印了 SS.line', /SS\.line/.test(text), '');
  }
  // 情况表与三条走法同源：同一屏两个概率不一致，读者只会挑那个好看的
  if (A.playbook?.rows?.length) {
    const tr = (A.decision?.trees ?? []).find((x) => x.horizon === A.decision?.primaryHorizon) ?? (A.decision?.trees ?? [])[0];
    const pbUp = A.playbook.rows.find((r) => r.id === 'PB.up')?.odds?.p;
    const pbDown = A.playbook.rows.find((r) => r.id === 'PB.down')?.odds?.p;
    check('情况表：上方概率 = 三条走法的上方概率', pbUp === tr?.pUp, `${pbUp} vs ${tr?.pUp}`);
    check('情况表：下方概率 = 三条走法的下方概率', pbDown === tr?.pDown, `${pbDown} vs ${tr?.pDown}`);
    check('情况表：事实表把概率印出来了', /历史上 \d+(\.\d+)?%/.test(text), '');
  }
  // 相似历史日：只能来自今天之前，且必须早于今天至少一个持有期
  if (A.analog?.cases?.length) {
    const today = day[day.length - 1]?.date;
    const dates = A.analog.cases.map((c) => c.date);
    check('相似日：都不是今天', dates.every((x) => x !== today), `${dates.join(',')} vs ${today}`);
    check('相似日：按日期看都在今天之前', dates.every((x) => String(x) < String(today)), `${dates[0]} vs ${today}`);
    const idx = A.analog.cases.map((c) => day.findIndex((k) => k.date === c.date));
    check('相似日：每个案例之后都有足够 K 线', idx.every((i) => i >= 0 && i + A.analog.horizon < day.length), idx.join(','));
    check('相似日：事实表里印了 AN.line', /AN\.line/.test(text), '');
  }
  // 什么情况做什么：三行都在，价格就是决策层那两个价（一屏两个价是老毛病）
  if (A.playbook?.rows?.length) {
    const up = A.playbook.rows.find((r) => r.id === 'PB.up');
    const down = A.playbook.rows.find((r) => r.id === 'PB.down');
    check('情况表：三行', A.playbook.rows.length === 3, String(A.playbook.rows.length));
    check('情况表：上方价 = 决策层的上方边界', !A.decision?.up || up.price === A.decision.up.price,
      `${up.price} vs ${A.decision?.up?.price}`);
    check('情况表：下方价 = 决策层的下方边界', !A.decision?.down || down.price === A.decision.down.price,
      `${down.price} vs ${A.decision?.down?.price}`);
    check('情况表：事实表里印了 PB.line', /PB\.line/.test(text), '');
    check('情况表：持仓时下方那一行股数 = 持仓股数', !A.position?.held || down.shares === A.position.shares,
      `${down.shares} vs ${A.position?.shares}`);
  }
  // 到期收益分布那一行：只有四种做法在场时才印，印了就必须能被引用
  check('四种做法：事实表里印了 DIST.line', !A.options || /DIST\.line/.test(text), String(Boolean(A.options)));
}

if (selfCheck) {
  console.log('【自检】合成序列：只验重放管道，不验方法论在真实数据上的表现');
  await runOne('合成序列（管道自检）', { code: 'sz000000', day: synthetic(), week: { ok: true, candles: [] }, index: synthetic() }, false);
} else {
  const files = existsSync(DIR)
    ? readdirSync(DIR).filter((f) => f.endsWith('.json') && (!only || f.includes(only)))
    : [];
  if (!files.length) {
    console.log('没有夹具。数据源恢复后先跑：node tools/record-fixture.mjs --codes=sz002739');
    console.log('这一轮：未录制（退出码 2），不代表通过。');
    process.exitCode = 2;
  } else {
    for (const f of files) {
      const fx = JSON.parse(readFileSync(resolve(DIR, f), 'utf8'));
      // eslint-disable-next-line no-await-in-loop
      await runOne(f.replace(/\.json$/, '') + (fx.paid ? ' · 付费' : ''), fx, Boolean(fx.paid));
      // 空仓是常态，但「持有能不能加/减」这一问只有持仓才跑得到：
      // 夹具里没有持仓时，四种做法那一整段在验收里等于没执行
      const held = { ...fx, settings: { ...(fx.settings ?? {}), positions: { [fx.code]: { held: true, cost: Math.round((fx.day.candles.at(-1).close * 0.97) * 100) / 100, shares: 2000 } } } };
      await runOne(f.replace(/\.json$/, '') + ' · 持仓' + (fx.paid ? ' · 付费' : ''), held, Boolean(fx.paid));
    }
  }
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exitCode = 1;
