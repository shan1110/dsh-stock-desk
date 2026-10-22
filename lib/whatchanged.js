/**
 * 「今天和上一交易日比，结论变了没有，为什么变」。
 *
 * 为什么需要这一层。稳定性体检（`tools/stance-stability.mjs`）量出 41 只票平均每 5 个交易日
 * 换一次说法。换说法本身不是错 —— 行情没方向时结论就该摆。但用户看不懂的是**哪一项动了**：
 * 界面上只有「今天：等」，没有「昨天：小仓试；今天变等，因为大盘进了弱档」。
 *
 * 纪律要能执行，前提是它能被解释。这一层只做一件事：把两天的**决策输入**摆在一起，
 * 指出跨过阈值的那一项。它不重新判断对错，也不改今天的结论。
 *
 * 三条纪律：
 * ① 只比「会进决策的输入」，不比文案、不比概率的第三位小数。
 * ② 差异要过容差才算差异（价格 0.5%、R 值 0.02），否则每天都会报「变了」。
 * ③ 找不到原因就明说「输入没有跨阈值的差异」——那时结论变了多半是概率抽样的抖动，
 *    这本身就是一条值得告诉读者的信息。
 *
 * @author cai shan
 * @date 2026-10-26 21:10
 */

/** 各驱动的容差：小于它的差异不算差异 */
const TOL = {
  ev: 0.02,        // R 值
  evLow: 0.02,
  price: 0.005,    // 相对现价的 0.5%
  pos: 1,          // 区间位置的百分点
  regime: 0,
};

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
const pct = (v) => (Number.isFinite(v) ? `${(v * 100).toFixed(2)}%` : '—');

/**
 * 从一份分析结果里抽出「会进决策的输入」。
 *
 * @param {object} A 分析结果（`collectAnalysis` 的 data）
 * @returns {object} 驱动快照
 */
export function driversOf(A) {
  const d = A?.decision ?? null;
  return {
    date: A?.date ?? null,
    close: num(A?.close),
    key: d?.stance?.key ?? null,
    side: d?.stance?.side ?? null,
    ev: num(d?.ev?.point),
    evLow: num(d?.ev?.low),
    upPx: num(d?.up?.price),
    upPct: num(d?.up?.pct),
    downPx: num(d?.down?.price),
    downPct: num(d?.down?.pct),
    pos60: num(A?.ind?.pos?.d60 ?? A?.pos60),
    regime: d?.regime?.now ?? null,
    regimeVeto: Boolean(d?.regime?.veto),
    riskVeto: Boolean(A?.riskVeto),
    financeBlock: Boolean(A?.financeBlock),
    supply: Boolean(A?.supplyHit),
    rating: Boolean(A?.ratingHit),
    consensusCut: num(d?.consensus?.revision?.cut ? d.consensus.revision.pct : null),
  };
}

/**
 * 比两天的驱动，指出跨过阈值的那些项。
 *
 * @param {object} today `driversOf` 的今天
 * @param {object} prev `driversOf` 的上一交易日
 * @returns {{changed:boolean, from:string|null, to:string|null, diffs:object[], note:string}}
 */
export function whatChanged(today, prev) {
  if (!today || !prev) return { changed: false, from: null, to: null, diffs: [], note: '没有上一交易日的结果可比' };
  const diffs = [];
  const push = (key, label, a, b, text) => diffs.push({ key, label, from: a, to: b, text });

  // 布尔门：只报「打开 / 关闭」，这是最容易被读者理解的差异
  const gates = [
    ['riskVeto', '公告硬风险'],
    ['financeBlock', '财报两条硬伤'],
    ['supply', '解禁或减持'],
    ['rating', '券商看空评级'],
    ['regimeVeto', '大盘档位否决'],
  ];
  for (const [key, label] of gates) {
    if (Boolean(today[key]) !== Boolean(prev[key])) {
      push(key, label, prev[key] ? '命中' : '未命中', today[key] ? '命中' : '未命中',
        `${label}：${prev[key] ? '昨天命中' : '昨天未命中'} → 今天${today[key] ? '命中' : '未命中'}`);
    }
  }

  // 期望与它的区间下沿：结论在 0 附近摆动的主要来源
  if (Number.isFinite(today.ev) && Number.isFinite(prev.ev) && Math.abs(today.ev - prev.ev) >= TOL.ev) {
    const crossZero = (prev.ev <= 0 && today.ev > 0) || (prev.ev > 0 && today.ev <= 0);
    push('ev', '期望', prev.ev, today.ev,
      `期望 ${prev.ev.toFixed(3)}R → ${today.ev.toFixed(3)}R${crossZero ? '（跨过 0，方向变了）' : ''}`);
  }
  if (Number.isFinite(today.evLow) && Number.isFinite(prev.evLow) && Math.abs(today.evLow - prev.evLow) >= TOL.evLow) {
    const crossZero = (prev.evLow <= 0 && today.evLow > 0) || (prev.evLow > 0 && today.evLow <= 0);
    push('evLow', '区间下沿', prev.evLow, today.evLow,
      `区间下沿 ${prev.evLow.toFixed(3)}R → ${today.evLow.toFixed(3)}R${crossZero ? '（跨过 0）' : ''}`);
  }

  // 价位：上下沿本身就是止损与压力位，移动超过 0.5% 才算
  if (Number.isFinite(today.close) && Number.isFinite(prev.close) && prev.close > 0
    && Math.abs(today.close - prev.close) / prev.close >= TOL.price) {
    push('close', '现价', prev.close, today.close, `现价 ${prev.close} → ${today.close}（${pct((today.close - prev.close) / prev.close)}）`);
  }
  for (const side of ['down', 'up']) {
    const a = prev[`${side}Px`];
    const b = today[`${side}Px`];
    if (Number.isFinite(a) && Number.isFinite(b) && prev.close > 0 && Math.abs(b - a) / prev.close >= TOL.price) {
      push(`${side}Px`, side === 'down' ? '下沿（止损位）' : '上沿（压力位）', a, b,
        `${side === 'down' ? '下沿' : '上沿'} ${a} → ${b}`);
    }
  }

  if (Number.isFinite(today.pos60) && Number.isFinite(prev.pos60) && Math.abs(today.pos60 - prev.pos60) >= TOL.pos) {
    push('pos60', '区间位置', prev.pos60, today.pos60, `60 日区间位置 ${prev.pos60.toFixed(0)}% → ${today.pos60.toFixed(0)}%`);
  }

  if (today.regime !== prev.regime) {
    push('regime', '大盘档位', prev.regime, today.regime, `大盘档位 ${prev.regime ?? '—'} → ${today.regime ?? '—'}`);
  }

  const changed = today.key !== prev.key;
  const note = !changed
    ? '结论没变'
    : diffs.length === 0
      ? '输入没有跨过阈值的差异 —— 结论变了，但按今天的输入找不到一条跨线的理由，这种情况下更该按纪律执行而不是猜'
      : `结论从「${prev.key}」变成「${today.key}」，主要因为：${diffs.map((x) => x.text).join('；')}`;
  return { changed, from: prev.key, to: today.key, diffs, note };
}
