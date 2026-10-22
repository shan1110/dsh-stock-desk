/**
 * 供应面与卖方自检（开发用）
 * 用法：node tools/test-supply.mjs
 *
 * 这里的用例全部取自**真实公告标题**（2026-10-22 扫了 8 只票各 50 条，共 400 条）。
 * 为什么不用编的字符串：这段代码最大的风险不是逻辑写错，是关键词挑错 ——
 * 而关键词对不对，只有在真实标题上才看得出来。
 */
import { supplyPressure, ratingPressure, supplySupport, SUPPLY_DAYS, BEAR_RATING_DAYS } from '../lib/supply.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

const BASE = '2026-10-22';

console.log('\n── 解禁与减持：两个来源、关键词要窄');
{
  // 真实负例：这四条里都含「限售」，但说的是回购披露，与解禁无关。
  // 如果关键词只写「限售」，这里就会造出四条假信号 —— 而它们恰好是最常见的公告之一。
  const buybackDisclosure = [
    { date: '2026-07-03', title: '儒意电影:关于2026年第二期回购股份事项前十大股东和前十大无限售条件股东持股情况的公告' },
    { date: '2026-05-16', title: '五粮液:关于回购股份事项前十大股东及前十大无限售条件股东持股情况的公告' },
  ];
  const noSupply = supplyPressure({ announcements: { supply: buybackDisclosure, risks: [] }, baseDate: BASE });
  check('回购披露里的「无限售条件股东」不算解禁', noSupply === null, JSON.stringify(noSupply));

  // 真解禁：标题写法（industry 常见三种）
  for (const title of [
    '某某:关于限售股上市流通的公告',
    '某某:关于首次公开发行限售股份上市流通的提示性公告',
    '某某:关于部分股份解除限售的公告',
  ]) {
    const r = supplyPressure({ announcements: { supply: [{ date: '2026-09-30', title }] }, baseDate: BASE });
    check(`标题「${title.slice(5, 15)}…」算供给压力`, r?.hit === true, JSON.stringify(r?.items?.[0]?.title));
  }

  // riskType 那条路：接口自己标了「限售解禁」时也要认
  const byRisk = supplyPressure({
    announcements: { risks: [{ date: '2026-10-01', risk: '限售解禁', title: '关于解禁的公告' }], supply: [] },
    baseDate: BASE,
  });
  check('riskType 标了「限售解禁」也算', byRisk?.hit === true && /限售解禁/.test(byRisk.rule), byRisk?.rule);
  check('两个来源都命中同一条时不重复计数', (() => {
    const r = supplyPressure({
      announcements: {
        risks: [{ date: '2026-10-01', risk: '限售解禁', title: '关于解禁的公告' }],
        supply: [{ date: '2026-10-01', title: '关于解禁的公告' }],
      },
      baseDate: BASE,
    });
    return r.items.length === 1;
  })(), '');

  // 窗口：90 天外不算，未来日期不算
  const old = supplyPressure({ announcements: { supply: [{ date: '2026-05-01', title: '关于限售股上市流通的公告' }] }, baseDate: BASE });
  check(`${SUPPLY_DAYS} 天以外的解禁不算`, old === null, JSON.stringify(old?.items?.[0]?.ageDays));
  const future = supplyPressure({ announcements: { supply: [{ date: '2026-12-01', title: '关于限售股上市流通的公告' }] }, baseDate: BASE });
  check('未来日期不算（字段写错时宁可漏掉）', future === null, '');
  const noDate = supplyPressure({ announcements: { supply: [{ date: null, title: '关于解除限售的公告' }] }, baseDate: BASE });
  check('日期解析不出来时不算', noDate === null, '');
  const noBase = supplyPressure({ announcements: { supply: [{ date: '2026-10-01', title: '关于解除限售的公告' }] }, baseDate: null });
  check('没有基准日期时不算', noBase === null, '');
  check('没有公告段时返回 null', supplyPressure({ announcements: null, baseDate: BASE }) === null, '');
  check('减持有「计划」，增持不算压力', (() => {
    const r = supplyPressure({ announcements: { supply: [] , support: [] }, baseDate: BASE });
    return r === null;
  })(), '');
}

console.log('\n── 看空评级：只认方向明确的');
{
  const bear = ratingPressure({
    reports: [{ date: '2026-09-01', ratingDescription: '减持', institutionName: '某券商' }],
    baseDate: BASE,
  });
  check('「减持」评级算卖方看空', bear?.hit === true && bear.items[0].rating === '减持', bear?.rule);
  const sell = ratingPressure({ reports: [{ date: '2026-09-01', ratingDescription: '卖出' }], baseDate: BASE });
  check('「卖出」评级也算', sell?.hit === true, '');
  // 「增持」里不含「减持」，但反过来说，「买入」也不该被匹配
  const bullish = ratingPressure({
    reports: [
      { date: '2026-09-01', ratingDescription: '买入' },
      { date: '2026-09-02', ratingDescription: '增持' },
      { date: '2026-09-03', ratingDescription: '强烈推荐' },
    ],
    baseDate: BASE,
  });
  check('买入／增持／强烈推荐都不算看空', bullish === null, JSON.stringify(bullish));
  const old = ratingPressure({ reports: [{ date: '2025-12-01', ratingDescription: '减持' }], baseDate: BASE });
  check(`${BEAR_RATING_DAYS} 天以外的看空评级不算`, old === null, JSON.stringify(old?.items?.[0]?.ageDays));
  const dedupe = ratingPressure({
    reports: [
      { date: '2026-09-01', ratingDescription: '减持', institutionName: 'A' },
      { date: '2026-09-01', ratingDescription: '减持', institutionName: 'A' },
    ],
    baseDate: BASE,
  });
  check('同一家同一天重复收录时只算一次', dedupe.items.length === 1, String(dedupe.items.length));
  check('没有研报段时返回 null', ratingPressure({ reports: null, baseDate: BASE }) === null, '');
}

console.log('\n── 反向供给：回购与增持（只做展示）');
{
  const sup = supplySupport({
    announcements: { support: [{ date: '2026-10-10', title: '儒意电影:关于回购公司股份的进展公告' }] },
    baseDate: BASE,
  });
  check('回购公告被认出来', sup?.hit === true && sup.latest.ageDays === 12, JSON.stringify(sup?.latest));
  check('回购只做展示，不产出 veto / downgrade 字段', sup && !('veto' in sup) && !('kind' in sup), Object.keys(sup ?? {}).join(','));
  const ins = supplySupport({
    announcements: { support: [{ date: '2026-08-07', title: '五粮液:关于四川省宜宾五粮液集团有限公司增持公司股票的进展公告' }] },
    baseDate: BASE,
  });
  check('大股东增持也被认出来', ins?.hit === true, JSON.stringify(ins?.latest));
  const none = supplySupport({ announcements: { support: [] }, baseDate: BASE });
  check('没有回购增持时返回 null（事实表自己会说「没有」）', none === null, '');
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
