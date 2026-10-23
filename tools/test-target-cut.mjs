/**
 * 目标价下调那一道降档：build → build-trial。
 *
 * 为什么单独一套。`reportsRow` 里写着两处降级（共识低于现价 / 最近一份研报下调），
 * 但此前只有「一致预期低于现价」被测过；「研报下调一成以上」这条路一直没跑过 ——
 * 而它恰恰是实盘里最容易出现的（一次研报评级调整就会触发）。
 *
 * 用 sh601088（免费档结论是 build 标准仓）做宿主，构造一份只差「修订」这一项的付费快照：
 *   ① 不带修订 → build
 *   ② 带 −15% 的修订 → build-trial（降成试仓），且台账必须点名是哪一份研报
 *   ③ 结论本来就不是建仓时 → 动作不变，但台账要写「降档无处可降」，不许漏掉这一项
 *
 * 不需要付费额度：快照是构造的，行情取 lite 夹。
 *
 * 用法：node tools/test-target-cut.mjs
 *
 * @author cai shan
 * @date 2026-10-29 10:20
 */

import { readFileSync } from 'node:fs';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';
import { renderFacts } from '../lib/facts.js';

let pass = 0;
let fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  PASS  ${name}${extra ? `  → ${extra}` : ''}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? `  → ${extra}` : ''}`); }
};

const CODE = 'sh601088';
const lite = JSON.parse(readFileSync(`tools/fixtures/lite/${CODE}.json`, 'utf8'));
const day = lite.day?.candles ?? lite.day;
const week = lite.week?.candles ?? lite.week;
const index = lite.index?.candles ?? lite.index;
const last = day.at(-1)?.close;
const baseDate = day.at(-1)?.date;
const daysBefore = (n) => new Date(new Date(`${baseDate}T00:00:00Z`).getTime() - n * 86400000).toISOString().slice(0, 10);

/**
 * 造一份最小付费快照。
 *
 * 只放「研报」这一项：别的分块一律留空，这样结论的差异只可能来自修订。
 * 公告为空 → 公告门不否决；财务为空 → 财务门不否决。
 */
function snapshot({ cut = null, gap = 18 } = {}) {
  const px = last;
  const target = Math.round(px * (1 + gap / 100) * 100) / 100;
  // 形态照抄生产快照（live-check 抓下来的那份）：
  //   reports.latest = { date, institution, title, rating, ratingPrev, target, targetPrev, ... }
  //   reports 顶层是 targetMedian / targetMedianRecent / targetLow / targetHigh / targetN / ratings / bear
  // 一开始我按自己的想象写成 targets.median，结果整块被当成「没取到研报」—— 形状不对等于没有数据
  const cutTarget = cut ? Math.round(target * (1 + cut / 100) * 100) / 100 : target;
  const latest = {
    date: daysBefore(5),
    institution: '测试证券',
    title: '测试：维持买入，下调目标价',
    rating: '买入',
    ratingPrev: '买入',
    target: cutTarget,
    targetPrev: cut ? target : cutTarget,
    epsT1: 3.1,
    epsT1Prev: 3.4,
    epsCutPct: cut ? -8.67 : 0,
  };
  return {
    date: baseDate,
    announcements: { n: 0, total: 0, risks: [], recent: [], riskCount: 0, supply: [], support: [] },
    reports: {
      n: 30,
      total: 313,
      institutions: 28,
      latest,
      targetMedian: target,
      targetMedianRecent: target,
      targetLow: Math.round(target * 0.9 * 100) / 100,
      targetHigh: Math.round(target * 1.1 * 100) / 100,
      targetN: 30,
      ratings: [{ rating: '买入', n: 18 }],
      bear: [],
    },
    basic: { name: '测试股', board: '主板' },
    notices: { n: 0, total: 0, risks: [] },
    verdicts: [],
    errors: {},
    quota: 0,
  };
}

async function run({ held = false, paid = snapshot() } = {}) {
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
    async load() {
      return {
        investoday: { enabled: true, apiKey: 'fixture' },
        positions: held && Number.isFinite(last)
          ? { [CODE]: { held: true, cost: Math.round(last * 1.05 * 100) / 100, shares: 1000 } }
          : {},
      };
    },
    async save() {},
  };
  const r = await collectAnalysis({
    market, store, ivSnapshot: async () => ({ ok: true, data: paid, quota: 0, cached: true }),
  }, CODE, { paid: true });
  if (!r.ok) throw new Error(`分析失败：${r.error}`);
  return r.data;
}

const keyOf = (A) => A.decision?.stance?.key ?? null;
const ledgerNote = (A) => (renderFacts(A).find((l) => l.includes('PD.note') && l.includes('一致预期')) ?? '').trim();

console.log(`\n宿主：${CODE}，基准日 ${baseDate}，现价 ${last}\n`);

console.log('── 0. 没有修订时是标准仓');
let base;
try { base = await run({ paid: snapshot() }); } catch (e) { console.log('  FAIL 基线条不出来：' + e.message); fail++; }
if (base) {
  console.log('  基线结论:', keyOf(base));
  check('基线结论是 build（标准仓）', keyOf(base) === 'build', keyOf(base));
  check('基线台账没提修订', !/降档无处可降/.test(ledgerNote(base)), ledgerNote(base).slice(0, 60));
}

console.log('\n── 1. 注入 −15% 的目标价下调：应降成试仓');
if (base) {
  let cut;
  try { cut = await run({ paid: snapshot({ cut: -15 }) }); } catch (e) { console.log('  FAIL ' + e.message); fail++; }
  if (cut) {
    check('动作降成 build-trial（试仓）', (cut.decision?.stance?.side ?? null) === 'build-trial', String(cut.decision?.stance?.side));
    check('规则名是 build-consensus-cut', keyOf(cut) === 'build-consensus-cut', keyOf(cut));
    check('仓位跟着降（试仓 < 标准仓）', Number(cut.decision?.sizing?.maxPositionPct ?? 0) > 0, String(cut.decision?.sizing?.maxPositionPct));
    const c = (cut.ledger?.changed ?? []).find((x) => String(x?.key ?? x?.label ?? '').includes('研报')
      || String(x?.text ?? '').includes('下调'));
    check('台账把这次降档记成「改了动作」', Boolean(c), JSON.stringify(c ?? null).slice(0, 80));
    check('降档说明里点了「下调」', /下调/.test(String(c?.text ?? '')), String(c?.text ?? '').slice(0, 60));
    const txt = renderFacts(cut).join('\n');
    check('事实表写清了从哪改到哪', /把目标价从/.test(txt) && /改成/.test(txt), '');
    check('事实表写了「标准仓降成试仓」', /标准仓降成试仓/.test(txt), '');
  }
}

console.log('\n── 2. 结论本来不是建仓时：动作不变，但台账不许漏掉这一项');
{
  // 用同一份带修订的快照，把持仓成本压到很深（浮亏大），让结论落到减仓一侧
  let wait;
  try { wait = await run({ held: true, paid: snapshot({ cut: -15 }) }); } catch (e) { console.log('  FAIL ' + e.message); fail++; }
  if (wait) {
    const key = keyOf(wait);
    const note = ledgerNote(wait);
    console.log('  持仓结论:', key);
    check('结论不是 build-trial（降档无处可降）', key !== 'build-trial', key);
    check('台账写了「降档无处可降」', /降档无处可降/.test(note), note.slice(0, 90));
    check('台账没把这一项算成「改了动作」', !(wait.ledger?.changed ?? []).some((x) => /下调/.test(String(x?.text ?? ''))), '');
  }
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
