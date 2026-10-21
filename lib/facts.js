/**
 * 单股事实表渲染
 *
 * 为什么单独一层：这段文本有两个去处 —— agent 工具（stock_analysis 直接把它当输出）
 * 和 P3 的解读接口（喂给模型写人话）。两边各写一遍的话，迟早出现「工具说这条是负边缘、
 * 解读说无信号」这种同源不同话，而用户无法判断该信哪个。
 *
 * 逐字稳定是硬要求：动这段之前先看 tools\test-tools.mjs 里的快照断言。
 * 措辞一改，模型引用的事实（编号、n、区间）就对不上编号表了。
 *
 * @author cai shan
 * @date 2026-10-21 14:40
 */

import { condName } from './baserates.js';
import { alignLabel } from './indicators.js';
import { fmtPct } from './format.js';

/** 四条件的英文键 -> 人话。给用户看的东西不写 edge / ratio 这种键名 */
const WHY_LABEL = { edge: '形态边缘', pos: '位置', trigger: '触发', ratio: '盈亏比' };

/** @param {string} k @returns {string} 条件键的人话说法 */
export function whyLabel(k) { return WHY_LABEL[k] ?? k; }

/**
 * 边缘判定的中文说法。
 *
 * 与 baserates.judge 的四个返回值一一对应：pos / neg 是显著方向，none 是区间跨过基准，
 * unknown 是样本不足（n < 15）。这四档不能合并成「有/没有」，因为「样本不足」和
 * 「测了但没有信号」对用户的含义完全不同。
 *
 * @param {string} j @returns {string}
 */
export function judgeLabel(j) {
  switch (j) {
    case 'pos': return '正边缘';
    case 'neg': return '负边缘';
    case 'none': return '无信号';
    default: return '样本不足';
  }
}

/**
 * 按显示宽度右侧补空格。中文按 2 列算，否则表格列对不齐。
 *
 * @param {string|number} s @param {number} width @returns {string}
 */
export function pad(s, width) {
  const str = String(s ?? '');
  let w = 0;
  for (const ch of str) w += ch.charCodeAt(0) > 0x2e80 ? 2 : 1;
  return str + ' '.repeat(Math.max(0, width - w));
}

/**
 * 把 collectAnalysis 的结果渲染成事实表（一组文本行）。
 *
 * 行序是阅读顺序：标的与均线 → 历史形态频率 → 位置表 → 四条件 → 止损止盈 → 读法。
 * 位置表与频率表的每一行都带编号，模型只能写编号、数值由程序填，
 * 这是「幻觉价格在结构上不可能发生」的那道闸。
 *
 * @param {object} A collectAnalysis 的 data
 * @param {{head?: string}} [opts] head 是要不要在第一行加取数时刻与数据源健康度
 * @returns {string[]} 逐行文本
 */
export function renderFacts(A, opts = {}) {
  const { ind, levels, plan, exit } = A;
  const hitsDay = A.hits.day;
  const hitsWeek = A.hits.week;
  const primaryCond = A.primary;
  // 渲染沿用「按 id 查基准」的写法，这里把数组还原成同形的表
  const table = { rows: A.rows, meta: A.meta, base: Object.fromEntries(A.baselines.map((b) => [b.id, b])) };

  const f2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : '—');
  const pct0 = (v) => (Number.isFinite(v) ? `${Math.round(v)}%` : '—');
  const L = [];
  if (opts.head) L.push(opts.head, '');

  L.push(`【${A.name} ${A.code}】日线 ${A.bars} 根（${A.from} → ${A.to}）  现价 ${f2(ind.close)}`);
  L.push(`  均线 MA5 ${f2(ind.ma.ma5)}  MA10 ${f2(ind.ma.ma10)}  MA20 ${f2(ind.ma.ma20)}  MA60 ${f2(ind.ma.ma60)}  MA120 ${f2(ind.ma.ma120)}  MA250 ${f2(ind.ma.ma250)}`);
  L.push(`  排列 ${alignLabel(ind.align)}   距均线 MA20 ${fmtPct(ind.distMa.ma20)}  MA60 ${fmtPct(ind.distMa.ma60)}  MA250 ${fmtPct(ind.distMa.ma250)}`);
  // 盘中的量按已成交算，必须说明，否则「量比 0.3」会被当成缩量
  const volTag = A.partialDay ? '，盘中未走完，偏低' : '';
  L.push(`  ATR14 ${f2(ind.atr)}（${f2(ind.atrPct)}%）   量比 ${f2(ind.volRatio5)}（末根量 ÷ 前 5 根均量${volTag}）`);
  L.push(`  区间位置 60根 ${f2(ind.pos.d60)}%   120根 ${f2(ind.pos.d120)}%   250根 ${f2(ind.pos.d250)}%`);
  L.push('');

  // ---- 历史频率：只列有方向的格子 + 今日命中形态的所有持有期
  L.push('【历史形态频率】区间为 95% Wilson 区间；n 为非重叠样本；基准与条件用同一段样本');
  const baseLines = Object.values(table.base)
    .filter((b) => b.n > 0)
    .map((b) => `${b.id} ${pct0(b.upPct)}（相位 ${b.phaseRange?.[0]}~${b.phaseRange?.[1]}%）`);
  L.push(`  基准：${baseLines.join('   ')}`);
  L.push('  id          条件      口径      胜率   n     区间        基准   判定');
  const showRows = table.rows.filter((r) => r.judge === 'pos' || r.judge === 'neg'
    || (primaryCond && r.cond === primaryCond));
  if (showRows.length === 0) L.push('  （没有任何一个格子的区间越过基准；也就是说这套形态在这只票上没有可用的边缘）');
  for (const r of showRows) {
    const unit = r.period === 'week' ? '周' : '日';
    L.push(`  ${pad(r.id, 12)}${pad(condName(r.cond), 10)}${pad(`${r.horizon}${unit}`, 9)}${pad(pct0(r.upPct), 6)}${pad(r.n, 7)}${pad(r.ci ? `${Math.round(r.ci[0])}~${Math.round(r.ci[1])}%` : '—', 13)}${pad(pct0(r.base), 7)}${judgeLabel(r.judge)}`);
  }
  if (showRows.length > 0 && showRows.length < table.rows.length) {
    L.push(`  （其余 ${table.rows.length - showRows.length} 个格子的区间都跨过基准，判为无信号，未列出）`);
  }
  const hitTag = A.partialDay ? '（盘中，收盘前会变）' : '';
  L.push(`  今日命中：日线 ${hitsDay.length ? hitsDay.map(condName).join('、') : '无'}；周线 ${hitsWeek.length ? hitsWeek.map(condName).join('、') : '无'}${hitTag}`);
  L.push(`  检验次数 ${table.meta.tests}（条件事先定死，不做事后挑选；多重检验后只能说「有迹象」）`);
  L.push('');

  // ---- 位置表
  L.push('【位置表】现价下方的支撑与上方的压力，都带编号，引用时写编号');
  for (const x of levels.items) {
    L.push(`  ${pad(x.id, 10)}${pad(f2(x.price), 9)}${pad(x.side === 'support' ? '支撑' : x.side === 'resistance' ? '压力' : '持平', 6)}距现价 ${fmtPct(x.distPct)}${Number.isFinite(x.distAtr) ? `（${x.distAtr.toFixed(1)} 倍 ATR）` : ''}  ${x.note}`);
  }
  L.push('');

  // ---- 四条判定
  L.push('【能不能加仓】四条同时成立才给加仓位，否则不给');
  const fourLines = [
    ['形态边缘', plan.four.edge, plan.detail.edge.note],
    ['位置', plan.four.pos, plan.detail.pos.note],
    ['触发', plan.four.trigger, plan.detail.trigger.note],
    ['盈亏比', plan.four.ratio, plan.detail.ratio.note],
  ];
  fourLines.forEach(([name, ok, note], i) => {
    L.push(`  ${i + 1}) ${pad(name, 10)}${ok ? '成立' : '不成立'}  ${note}`);
  });
  L.push(plan.ok
    ? `  → 加仓位 ${f2(plan.addZone)}（${plan.addZoneId}）  止损 ${f2(plan.stop)}  止盈 ${f2(plan.target)}  盈亏比 ${plan.ratio}:1`
    : `  → 当前没有符合条件的加仓位（卡在：${plan.addWhy.map(whyLabel).join('、')}）`);
  L.push('');

  // ---- 止损与止盈
  L.push('【止损与止盈】');
  if (exit.stop !== null) L.push(`  止损 ${f2(exit.stop)}（依据 ${exit.stopId ?? 'ATR 缓冲'}，${exit.stopNote}）`);
  if (exit.target1 !== null) L.push(`  止盈一 ${f2(exit.target1)}（${exit.target1Id}）  止盈二 ${f2(exit.target2)}（${exit.target2Id}）`);
  if (exit.trail) L.push(`  移动止盈：收盘跌破 MA10 ${f2(exit.trail.ma10)} 减半，跌破 MA20 ${f2(exit.trail.ma20)} 清仓`);
  L.push('');
  L.push('【读法】历史频率不等于未来概率；区间跨过基准的格子等于没有信号。'
    + '未覆盖：财报、资金流、龙虎榜、公告。');

  return L;
}
