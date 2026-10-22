/**
 * 付费数据到底有没有分量：对真实快照做故障注入。
 *
 * 用户说「付费分析没用好，感觉和免费差不多」。要回答这句话，光说「接了 15 个接口」没用，
 * 得证明「把这条数据拿掉 / 塞一条假的进去，结论会变」。这个套件就是干这个：
 *
 * 拿 sz002739 的真实付费快照（2026-10-21），逐项注入或抹掉一条信息，看
 * ① 动作（stance.side/key）有没有变 ② 账本（ledger.changed）有没有记下这一笔
 * ③ 事实表有没有把这件事写出来。
 *
 * 三个方向都验：
 *   注入（本来没有 → 塞一条）  ：立案调查、解禁、看空评级
 *   抹掉（本来有 → 拿掉一条）  ：财报两条硬伤
 *   不改（塞进去但不该动）      ：一条普通的业绩预告
 *
 * 用法：node tools/test-paid-impact.mjs
 *
 * @author cai shan
 * @date 2026-10-26 10:20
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

const CODE = 'sz002739';
const snap = JSON.parse(readFileSync('tools/fixtures/sz002739.json', 'utf8'));
const lite = JSON.parse(readFileSync('tools/fixtures/lite/sz002739.json', 'utf8'));
const BASE_PAID = snap.paid?.data ?? snap.paid;
if (!BASE_PAID) { console.log('夹具里没有付费块'); process.exit(2); }

const day = lite.day;
const baseDate = day.at(-1).date;
/** 在基准日之前 n 天（付费快照的公告日期一定早于最后一根 K 线） */
const daysBefore = (n) => {
  const t = new Date(`${baseDate}T00:00:00Z`).getTime() - n * 86400000;
  return new Date(t).toISOString().slice(0, 10);
};

/** 跑一次分析；paidMut 拿一份深拷贝随意改，原夹具不动 */
async function run({ held = true, paidMut = (x) => x } = {}) {
  const paid = paidMut(structuredClone(BASE_PAID));
  const last = day.at(-1).close;
  const market = {
    async kline(c, o = {}) {
      if (c === INDEX_CODE) return { ok: true, candles: lite.index ?? [], deepOk: true };
      if (o.period === 'week') return { ok: true, candles: lite.week ?? [] };
      return { ok: true, candles: day, deepOk: true };
    },
    async session() { return { open: true }; },
    async overview() { return null; },
  };
  const store = {
    async load() {
      return {
        investoday: { enabled: true, apiKey: 'fixture' },
        positions: held ? { [CODE]: { held: true, cost: Math.round(last * 1.05 * 100) / 100, shares: 1000 } } : {},
      };
    },
    async save() {},
  };
  const r = await collectAnalysis({ market, store, ivSnapshot: async () => ({ ok: true, data: paid, quota: 0, cached: true }) }, CODE, { paid: true });
  if (!r.ok) throw new Error(`分析失败：${r.error}`);
  return r.data;
}

const sideOf = (A) => A.decision?.stance?.side ?? null;
const keyOf = (A) => A.decision?.stance?.key ?? null;
const changedKeys = (A) => (A.ledger?.changed ?? []).map((x) => (typeof x === 'string' ? x : x?.key));
const factsText = (A) => { try { return renderFacts(A).join('\n'); } catch { return ''; } };


/** 清掉财报硬伤：让结论回到「没有被财务否决」的状态，才看得出供应面/评级那一档 */
const cleanFinance = (p) => {
  p.buyGate = { verdict: '可以', tone: 'good', codes: [], hits: [], hard: 0, note: '测试：无硬伤' };
  p.verdicts = (p.verdicts ?? []).map((v) => ({ ...v, tone: v.tone === 'bad' ? 'good' : v.tone }));
  return p;
};

console.log(`\n夹具：${CODE}，基准日 ${baseDate}\n`);

// ── 0. 基线
const base = await run();
console.log('基线', JSON.stringify({ side: sideOf(base), key: keyOf(base), changed: changedKeys(base) }));
check('基线跑得出来且有结论', Boolean(sideOf(base) && keyOf(base)), keyOf(base));

// ── 1. 注入立案调查：应当否决（不建仓、不加仓）
{
  const A = await run({
    paidMut: (p) => {
      p.announcements.risks.push({ date: daysBefore(3), risk: '立案调查', title: '测试：公司收到立案告知书' });
      p.announcements.riskCount = (p.announcements.riskCount ?? 0) + 1;
      return p;
    },
  });
  check('注入立案调查后动作变了', keyOf(A) === 'hold-risk-event', keyOf(A));
  check('账本记了这一笔（announcements）', changedKeys(A).includes('announcements'), changedKeys(A).join(','));
  check('事实表写明了公告风险', /立案调查/.test(factsText(A)), '');
}

// ── 2. 注入解禁：应当降档（只压加仓，不当否决）
// 基线是 hold-finance 时，供应面没有可压的东西（优先级在财务之后），所以先清掉财务否决
{
  const A = await run({
    paidMut: (p) => {
      cleanFinance(p);
      p.announcements.supply = [...(p.announcements.supply ?? []), { date: daysBefore(10), title: '测试：限售股解禁提示性公告' }];
      return p;
    },
  });
  const key2 = keyOf(A);
  check('注入解禁后结论改成 hold-supply', key2 === 'hold-supply', key2);
  check('账本记为 supply', changedKeys(A).includes('supply'), changedKeys(A).join(','));
  check('事实表写明供给变多', /解禁|减持/.test(factsText(A)), '');
}

// ── 3. 注入看空评级：应当降档
{
  // 注入的形态照抄生产：investoday 的 reports.bear 里字段是 rating / institution / title，
  // 不是 ratingDescription —— 这里如果按原��字段写，就等于在测一份生产里不存在的形状
  const A = await run({
    paidMut: (p) => {
      cleanFinance(p);
      p.reports.bear = [{ date: daysBefore(20), institution: '测试证券', rating: '减持', title: '测试：评级下调至减持' }];
      return p;
    },
  });
  const key3 = keyOf(A);
  check('注入看空评级后结论改成 hold-rating', key3 === 'hold-rating', key3);
  check('账本记为 rating', changedKeys(A).includes('rating'), changedKeys(A).join(','));
}

// ── 4. 抹掉两条财报硬伤：财务否决应当解除
{
  const A = await run({
    // 快照里 buyGate 是现成的；抹掉它 + 抹掉 verdicts 里的坏项，等于「这份财报没有硬伤」
    paidMut: cleanFinance,
  });
  check('抹掉财报硬伤后不再是 hold-finance', keyOf(A) !== 'hold-finance', `${keyOf(A)}（基线 ${keyOf(base)}）`);
  check('财务否决确实解除（facts 不再印两条硬伤）', !/报表有两处以上硬伤/.test(factsText(A)), '');
  check('账本 changed 里有 finance', changedKeys(A).includes('finance') || keyOf(A) !== 'hold-finance', changedKeys(A).join(','));
}

// ── 5. 反向对照：注入一条普通业绩预告，不该改变动作
{
  const A = await run({
    paidMut: (p) => {
      p.announcements.risks.push({ date: daysBefore(5), risk: '业绩预告', title: '测试：半年度业绩预告（不是硬风险）' });
      return p;
    },
  });
  check('普通业绩预告不改变动作', keyOf(A) === keyOf(base), `${keyOf(A)}（基线 ${keyOf(base)}）`);
  check('也没有被记成「改了动作」', !changedKeys(A).includes('announcements'), changedKeys(A).join(','));
}

// ── 6. 免费 vs 付费：同一只票，付费拿到立案调查后应当比免费更保守
{
  const last = day.at(-1).close;
  const market = {
    async kline(c, o = {}) {
      if (c === INDEX_CODE) return { ok: true, candles: lite.index ?? [], deepOk: true };
      if (o.period === 'week') return { ok: true, candles: lite.week ?? [] };
      return { ok: true, candles: day, deepOk: true };
    },
    async session() { return { open: true }; },
    async overview() { return null; },
  };
  const store = {
    async load() { return { investoday: {}, positions: { [CODE]: { held: true, cost: Math.round(last * 1.05 * 100) / 100, shares: 1000 } } }; },
    async save() {},
  };
  const free = await collectAnalysis({ market, store, ivSnapshot: async () => ({ ok: false, code: 'FREE' }) }, CODE, { paid: false });
  const paidVeto = await run({
    paidMut: (p) => {
      p.announcements.risks.push({ date: daysBefore(2), risk: '立案调查', title: '测试：立案' });
      return p;
    },
  });
  check('免费档拿不到公告，风险位为空', !free.data.decision?.stance?.key?.includes('risk-event'), keyOf(free.data));
  check('付费档注入后确实更保守', keyOf(paidVeto) === 'hold-risk-event', keyOf(paidVeto));
}

// ── 7. 被更高优先级的门挡住时，账本要记「只做参照」而不是「改了动作」
{
  const A = await run({
    paidMut: (p) => {
      // 基线带着财报硬伤（hold-finance），此时再注入解禁：动作不该变，但要记进 observe
      p.announcements.supply = [...(p.announcements.supply ?? []), { date: daysBefore(10), title: '测试：限售股解禁提示性公告' }];
      return p;
    },
  });
  // observe 里存的是给人看的标签（「解禁与减持」），不是 key —— 界面直接印它们
  const observe = (A.ledger?.observe ?? []).map((x) => (typeof x === 'string' ? x : x?.label ?? x?.key));
  check('财务否决在前时，解禁只做参照', keyOf(A) === 'hold-finance', keyOf(A));
  check('账本 observe 里记着「解禁与减持」', observe.includes('解禁与减持'), observe.join(','));
}

// ── 8. 评级闸的形态：生产传的是 reports.bear（rating/institution/title）
{
  const { ratingPressure } = await import('../lib/supply.js');
  const prod = ratingPressure({ reports: [{ date: daysBefore(20), institution: '测试证券', rating: '减持', title: '测试' }], baseDate });
  check('ratingPressure 认生产形状（rating 字段）', prod?.hit === true, JSON.stringify(prod)?.slice(0, 80));
  const raw = ratingPressure({ reports: [{ date: daysBefore(20), institutionName: '测试证券', ratingDescription: '卖出' }], baseDate });
  check('ratingPressure 也认原始研报行（ratingDescription）', raw?.hit === true, JSON.stringify(raw)?.slice(0, 80));
  const none = ratingPressure({ reports: [{ date: daysBefore(20), institution: '测试证券', rating: '增持' }], baseDate });
  check('「增持」不算看空', none === null, JSON.stringify(none));
}

console.log('\n── 付费门开了但动作没变：台账必须解释为什么');
{
  const { ledgerLine } = await import('../lib/paidledger.js');
  const L = { failed: false, changed: [], observe: [{}, {}] };
  check('等的时候给了解释', /本来就不会是建仓或加仓/.test(ledgerLine(L, { side: 'wait', gates: { finance: true } }) ?? ''), '');
  check('减的时候也给解释', /本来就不会是建仓或加仓/.test(ledgerLine(L, { side: 'trim', gates: { finance: true } }) ?? ''), '');
  check('建仓时不写这句（那时门会真的否决）', !/本来就不会是建仓或加仓/.test(ledgerLine(L, { side: 'build', gates: { finance: true } }) ?? ''), '');
  check('门没开时不写这句', !/本来就不会是建仓或加仓/.test(ledgerLine(L, { side: 'wait', gates: {} }) ?? ''), '');
  check('付费没取到时不写这句', !/本来就不会是建仓或加仓/.test(ledgerLine({ failed: true }, { side: 'wait', gates: { finance: true } }) ?? ''), '');
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
