/**
 * 付费信号的「契约」：规则里写的类型，接口真的会产出吗。
 *
 * 为什么单独一套。上一轮抓到 `ratingPressure` 只认 `ratingDescription`、而生产传的是 `rating`，
 * 于是「看空评级」这道门永远不命中。同类毛病还有一处：`HARD_RISK_KINDS` 里写着「退市风险」，
 * 可接口的风险标签里压根没有这个词 —— 规则写着，门开不了。
 *
 * 这类错的特点是：**测试全绿、日志全空、看代码也像对的**。只有在「规则词汇」与
 * 「接口词汇」之间做一次显式对账，才能发现。本套件就是把这张对账表写成断言。
 *
 * 用法：node tools/test-paid-contracts.mjs
 *
 * @author cai shan
 * @date 2026-10-26 14:05
 */

import { readFileSync } from 'node:fs';
import { HARD_RISK_KINDS } from '../lib/risk.js';
import { SUPPLY_KINDS, BEAR_RATINGS, supplyPressure, ratingPressure } from '../lib/supply.js';
import { RISK_LABEL } from '../lib/investoday.js';
import { riskEvent } from '../lib/risk.js';

let pass = 0;
let fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  PASS  ${name}${extra ? `  → ${extra}` : ''}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? `  → ${extra}` : ''}`); }
};

const labels = Object.values(RISK_LABEL);
const canProduce = (kind) => labels.some((l) => String(l).includes(kind));

console.log('\n── 否决类：每条规则都要能在接口标签里找到出处');
for (const k of HARD_RISK_KINDS) {
  check(`「${k}」有对应标签`, canProduce(k), labels.filter((l) => String(l).includes(k)).join('/') || '没有任何标签含这个词');
}

console.log('\n── 降档类：解禁与减持');
for (const k of SUPPLY_KINDS) {
  check(`「${k}」有对应标签`, canProduce(k), labels.filter((l) => String(l).includes(k)).join('/') || '无');
}

console.log('\n── 两类不能重叠（同一件事不能既否决又降档）');
for (const k of SUPPLY_KINDS) {
  const overlap = HARD_RISK_KINDS.some((h) => String(k).includes(h) || String(h).includes(k));
  check(`「${k}」不在否决清单里`, !overlap, '');
}

console.log('\n── 标签表本身');
check('标签不重复', new Set(labels).size === labels.length, `${labels.length} 个`);
check('标签都是中文可读文本', labels.every((l) => /[\u4e00-\u9fa5]/.test(String(l))), '');
// 999999 是「其他」，它不该出现在风险判定里（investoday 已经把 999999 过滤掉）
check('「其他」不作为风险类型参与判定', RISK_LABEL[999999] === '其他', '');

console.log('\n── 真实快照里的风险类型都得能翻译成标签');
{
  const files = ['tools/fixtures/sz002739.json', 'tools/fixtures/paid/sh601127.json'];
  for (const f of files) {
    let p;
    try {
      const snap = JSON.parse(readFileSync(f, 'utf8'));
      p = snap.paid?.data ?? snap.paid ?? (snap.valuation || snap.fin ? snap : null);
    } catch { p = null; }
    if (!p) continue;
    const risks = p.announcements?.risks ?? [];
    const bad = risks.filter((r) => !r?.risk || /^类型 \d+$/.test(String(r.risk)));
    check(`${f} 的 ${risks.length} 条风险都翻译成标签`, bad.length === 0, bad.map((r) => r?.risk).join(','));
    // 没有「其他」这类判不出来的风险：investoday 已经把 999999 过滤掉，
    // 留一条在这里是为了防止过滤条件被改坏（改坏了决策层就悄悄少看一类风险）
    check(`${f} 没有判不出的风险类型`, risks.every((r) => r?.risk && r.risk !== '其他'),
      risks.map((r) => r.risk).join(','));
    // 软信号（如业绩预告）本来就该「看见但不改动作」：这里只要求它没有被误当成硬风险
    const softActed = risks.filter((r) => !HARD_RISK_KINDS.some((k) => String(r.risk).includes(k))
      && !SUPPLY_KINDS.some((k) => String(r.risk).includes(k)));
    check(`${f} 的软信号不被误判成硬风险`, softActed.every((r) => !['ST风险', '上市终止'].includes(String(r.risk))), '');
  }
}

console.log('\n── 生产形状必须能被识别（上一轮的教训）');
{
  const baseDate = '2026-10-22';
  const prodBear = [{ date: '2026-10-02', institution: '测试证券', rating: '减持', title: '测试' }];
  check('评级：reports.bear 形状能命中', ratingPressure({ reports: prodBear, baseDate })?.hit === true);
  const prodSupply = [{ date: '2026-10-12', title: '关于限售股解禁的提示性公告' }];
  check('供给：announcements.supply 形状能命中',
    supplyPressure({ announcements: { supply: prodSupply }, baseDate })?.hit === true);
  const prodRisk = [{ date: '2026-10-20', risk: '监管处罚-立案调查', title: '测试' }];
  check('否决：announcements.risks 的标签能命中',
    riskEvent({ announcements: { risks: prodRisk }, baseDate })?.veto === true);
  // 反过来：不该命中的别命中
  check('「减持终止」不算供给压力',
    supplyPressure({ announcements: { risks: [{ date: '2026-10-12', risk: '减持终止', title: 'x' }] }, baseDate }) === null);
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
