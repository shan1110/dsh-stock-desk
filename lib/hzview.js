/**
 * 换个持有期看：同一套止损与目标，只改「拿多久」，结论会不会变。
 *
 * 为什么要有。实测八只票里六只的结论是「等」，而决策层内部其实把 5 / 10 / 20 三档都算过了 ——
 * 那三档的结论、期望、区间、样本都在 `decision.byHorizon` 里，但屏幕上一直按 10 日那一档说，
 * 另外两档只当成一行「三档一致」的注脚。
 *
 * 于是出现一个浪费：如果五天那一档的区间下沿是正的、而十天那一档是负的，
 * 那不是「这只票不能做」，而是「这只票只值得做短的」—— 这是一条能执行的指导，
 * 现在它被埋在一行注脚里。
 *
 * 三条纪律：
 * ① **只挑区间下沿为正的**（与判「可以建仓」同一条线），点估计为正不算；
 * ② **必须承认三档都试过**。挑最好的一档，本身就是一次多重比较；不说清楚，
 *    读者会把它当成「这只票有优势」；
 * ③ 短档的代价要写出来：同样的优势，拿得更短意味着一年要进出更多次，手续费与滑点更多。
 */

import { MIN_TREE_N } from './decision.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
/** 买方向的动作：只有这几个才值得拿出来说「换个持有期就能做」 */
const BUY_SIDES = new Set(['build', 'build-trial', 'add']);

const HZ_LABEL = {
  5: '五天',
  10: '十天',
  20: '二十天',
};

/**
 * @param {object} decision `buildDecision()` 的返回
 * @returns {{rows: Array<object>, alt: object|null, primaryWait: boolean, tried: number}|null}
 */
export function horizonView(decision) {
  const by = Array.isArray(decision?.byHorizon) ? decision.byHorizon : [];
  if (!by.length) return null;
  const rows = by.map((x) => {
    const enough = Boolean(x.ok) && Number(x.n ?? 0) >= MIN_TREE_N;
    const ev = isNum(x.ev?.point) ? x.ev.point : null;
    const low = isNum(x.ev?.low) ? x.ev.low : null;
    const side = x.stance?.side ?? null;
    /**
     * 三档判定，与决策层的动作一一对应：
     * build = 点估计与区间下沿都为正（配得上标准仓）；
     * trial = 只有点估计为正（只配小仓试）；
     * none = 点估计为负；thin = 样本不够。
     *
     * 为什么必须分三档：实测 sh600519 三档的结论都是「只配小仓试」，
     * 而原先的判定列只写「不划算」—— 同一屏上「结论：可以试」与「判定：不划算」
     * 打架，读者只能挑一个信。
     */
    const grade = !enough ? 'thin'
      : !isNum(ev) ? 'thin'
        : !(ev > 0) ? 'none'
          : isNum(low) && low > 0 ? 'build' : 'trial';
    return {
      horizon: x.horizon,
      label: HZ_LABEL[x.horizon] ?? `${x.horizon} 天`,
      isPrimary: Boolean(x.isPrimary),
      side,
      key: x.stance?.key ?? null,
      ev,
      low,
      n: Number(x.n ?? 0) || 0,
      enough,
      grade,
      // 「这一档能不能做」：买方向 + 点估计为正 + 样本够（能不能上标准仓看 grade）
      actionable: BUY_SIDES.has(side) && (grade === 'build' || grade === 'trial'),
    };
  });

  const primary = rows.find((x) => x.isPrimary) ?? rows[0];
  const primaryWait = primary ? !BUY_SIDES.has(primary.side) : false;
  // 只在「主口径不能做」时，才去找一个能做的那一档：主口径能做时说另一个档更好，
  // 那是在鼓励用户挑一个更好看的数字
  const alt = primaryWait ? (rows.find((x) => x.actionable && !x.isPrimary) ?? null) : null;
  return { rows, alt, primaryWait, tried: rows.length, primary };
}

/**
 * 一句话结论。
 *
 * @param {object|null} v horizonView 的返回
 * @returns {string|null}
 */
export function horizonLine(v) {
  if (!v?.rows?.length) return null;
  if (!v.primaryWait) {
    const how = v.primary?.grade === 'build' ? '配得上标准仓' : '只配小仓试';
    return `主口径（${v.primary.label}）已经是买方向、${how}，不需要靠换档位去找理由`;
  }
  if (!v.alt) {
    return '三档持有期都算过了，没有哪一档能把区间下沿做正 —— 换档位救不了这个结构';
  }
  const short = v.alt.horizon < (v.primary?.horizon ?? 10);
  const how = v.alt.grade === 'build' ? '区间下沿是正的、配得上标准仓' : '点估计是正的、但区间下沿还负着，只配小仓试';
  return `三档都算过：${v.primary.label}这一档不划算，${v.alt.label}这一档${how}（${v.alt.ev > 0 ? '+' : ''}${v.alt.ev} R，下沿 ${v.alt.low} R，样本 ${v.alt.n} 次）`
    + (short ? ' —— 也就是说这只票只值得做短的，代价是一年要进出更多次，手续费与滑点也跟着涨' : ' —— 也就是说这只票要拿得更久才划算，占用的资金时间更长');
}
