/**
 * 一屏之内，同一个量只能有一个数。
 *
 * 为什么单开一套：现在一屏上有八九张表（三条走法、到期分布、四种做法、什么情况做什么、
 * 止损对照、大盘分档、持有期曲线、相似过去），每张表都是**各自一次**首达判定。
 * 只要有一张表的参数与决策层不一致（上方幅度少传一位、下方取了绝对值、起点不同），
 * 用户就会在同一屏上看到两个「先到上方的机会」——而且他没有任何办法判断哪个对。
 *
 * 这不是假想：`stopsens` 第一版就自己算了一遍上方幅度，印出 3.9%，决策层印 3.86%。
 * 那次的教训写进了 docs §110.3，这一套把那条教训变成机器判定。
 *
 * 口径：用两份夹具 × 空仓/持仓四种组合，走真实的 collectAnalysis，然后逐项对帐。
 * 用法：node tools/test-consistency.mjs
 */

import { readFileSync } from 'node:fs';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';
import { renderFacts } from '../lib/facts.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};
// 容差收到千分位：0.11 等于允许「四舍五入后差一点」，那正好盖住取整造成的不一致
const near = (a, b, tol = 0.0001) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol;

const marketFor = (fx) => ({
  async kline(c, o = {}) {
    if (c === INDEX_CODE) return { ok: true, candles: fx.index.candles, deepOk: true, name: '上证指数' };
    if (o.period === 'week') return { ok: true, candles: fx.week.candles };
    return { ok: true, candles: fx.day.candles, deepOk: true };
  },
  async session() { return fx.session ?? { open: true }; },
  async overview() { return null; },
});
const storeFor = (positions) => ({
  async load() { return { investoday: { apiKey: 'k', enabled: true }, positions }; },
  async save() {},
});

for (const code of ['sz002739', 'sh600519']) {
  const fx = JSON.parse(readFileSync(`tools/fixtures/${code}.json`, 'utf8'));
  const last = fx.day.candles.at(-1).close;
  for (const [label, positions] of [['空仓', {}], ['持仓', { [code]: { held: true, cost: last, shares: 2000 } }]]) {
    console.log(`\n── ${code} / ${label}`);
    // eslint-disable-next-line no-await-in-loop
    const r = await collectAnalysis({
      market: marketFor(fx),
      store: storeFor(positions),
      ivSnapshot: async () => (fx.paid ? { ok: true, cached: true, quota: 0, data: fx.paid.data } : { ok: false, code: 'FREE' }),
    }, code, {});
    if (!r.ok) { check('算得出来', false, r.error); continue; }
    const A = r.data;
    const d = A.decision;
    const tree = (d.trees ?? []).find((x) => x.horizon === d.primaryHorizon);
    if (!tree) { check('有主口径那一棵树', false, String(d.primaryHorizon)); continue; }
    const text = renderFacts(A).join('\n');

    // ① 持有期曲线在决策层那一档，必须与三条走法是同一个数（同一个 firstPassage 调用）
    const hcRow = A.hcurve?.rows?.find((x) => x.h === d.primaryHorizon);
    check('持有期曲线与三条走法同数（同一天）', hcRow && near(hcRow.pUp, tree.pUp), `${hcRow?.pUp} vs ${tree.pUp}`);

    // ② 止损对照的「上方目标」必须就是决策层那个数
    check('止损对照的上方幅度 = 决策层', A.stopSens?.rows?.length
      ? near(A.stopSens.upPct, d.up.pct, 0.001) : true, `${A.stopSens?.upPct} vs ${d.up.pct}`);

    // ③ 大盘分档：三档样本 + 采样点里缺数据的个数 **等于** 三条走法的样本。
    // 这条以前写成了恒真式（同时写 >= 与 <= 再取与），等于没断言 —— 对帐套件自己的断言也要对帐。
    const msN = (A.mstate?.rows ?? []).reduce((a, b) => a + b.n, 0);
    check('大盘分档样本 + 缺数据 = 三条走法样本', A.mstate?.rows?.length
      ? msN + (A.mstate.missingSamples ?? -1) === tree.n : true,
      `${msN}+${A.mstate?.missingSamples ?? '—'} vs ${tree.n}`);

    // ④ 四种做法里的概率必须就是三条走法那一组（做法只放大下注，不改胜率）
    const opt = A.options?.rows?.[0];
    check('四种做法的概率 = 三条走法', opt ? near(opt.pUp, tree.pUp) && near(opt.pDown, tree.pDown) : true,
      opt ? `${opt.pUp}/${opt.pDown} vs ${tree.pUp}/${tree.pDown}` : '没有这一节');

    // ⑤ 到期分布那三行也是同一组概率
    const dist = (A.dist?.rows ?? []).find((x) => x.horizon === d.primaryHorizon);
    check('到期分布的概率 = 三条走法', dist ? near(dist.pUp, tree.pUp) : true,
      dist ? `${dist.pUp} vs ${tree.pUp}` : '没有这一节');

    // ⑥ 什么情况做什么：每一行的概率来自主口径那棵树
    const pbUp = (A.playbook?.rows ?? []).find((x) => x.id === 'PB.up');
    check('什么情况做什么的概率 = 三条走法', pbUp?.odds?.p != null ? near(pbUp.odds.p, tree.pUp) : true,
      pbUp?.odds?.p != null ? `${pbUp.odds.p} vs ${tree.pUp}` : '没有这一节');

    // ⑦ 相似过去用的持有期就是决策层那一档（否则「之后十天」与实际口径不符）
    check('相似过去的持有期 = 决策层持有期', A.analog ? A.analog.horizon === d.primaryHorizon : true,
      `${A.analog?.horizon} vs ${d.primaryHorizon}`);

    // ⑧ 印出来的数与算出来的数一致（事实表不许自己再算一遍）
    const shown = (tree.pUp ?? 0).toFixed(1);
    check('事实表印出来的胜率 = 决策层的胜率', text.includes(`${shown}%`), `找 ${shown}%`);

    // ⑨ 结论与四种做法不许打架：动作是 wait 时不给「加仓」的金额
    if (d.stance?.side === 'wait' && !d.position?.held) {
      const add = (A.options?.rows ?? []).find((x) => x.key === 'add');
      check('空仓等待时四种做法里没有「加一半」', !add, add ? '有' : '没有');
    }
  }
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
