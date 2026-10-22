/**
 * 市场情绪：全市场涨停/跌停/炸板的家数，用来回答「今天是个什么日子」。
 *
 * 为什么要有这一块。用户的原话是「没有参考当前大盘形式」。此前的大盘参考只有一条 ——
 * 上证自己在近六十日区间里的位置（弱档/不弱档）。但那一条只描述指数，描述不了
 * 「今天是个一刀切的日子」：指数跌 1.5%，可能是权重在跌、八成的票在涨，也可能是全场普跌。
 * 两种局面下做同一笔交易的后果完全不一样。
 *
 * 三个口径都来自同花顺涨停池（`同花顺涨停池` 数据源），一次调用就够，不扫全市场：
 * ① 涨停家数与封板率：热度；② 跌停家数：恐慌的强度；③ 炸板家数：接力失败的程度。
 *
 * 纪律：这一块只做两件事 —— 摆出数（事实表）与在极端偏空时降档（决策层）。
 * **不做「热/冷」这类档位标签**：没有历史序列可以校准阈值，编一个档位就是把
 * 主观刻度伪装成统计结论。
 */

/** 跌停家数至少是涨停的这么多倍，才算「一刀切的日子」 */
const WEAK_RATIO = 2;
/** 跌停家数的绝对下限：一天只有三五个跌停时，两倍关系没有意义 */
const WEAK_MIN_DOWN = 20;

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
const pct = (v) => (Number.isFinite(v) ? Math.round(v * 1000) / 10 : null);

/**
 * @param {{overview?: object|null}} input 同花顺 overview 的原始返回
 * @returns {{ok: boolean, date: string|null, limitUp: number|null, limitDown: number|null,
 *   burst: number|null, sealRate: number|null, prevLimitUp: number|null, ratio: number|null,
 *   weak: boolean, items: Array<{id: string, text: string}>}}
 */
export function marketMood({ overview } = {}) {
  const o = overview ?? null;
  const today = o?.limitUp?.today ?? null;
  const down = o?.limitDown?.today ?? null;
  const limitUp = num(today?.num);
  const limitDown = num(down?.num);
  const burst = num(today?.openNum);
  const sealRate = num(today?.rate);
  const prevLimitUp = num(o?.limitUp?.yesterday?.num);
  const ok = limitUp !== null && limitDown !== null;

  // 比值只在两个数都拿得到时才算：缺一个就明说缺，不补 0
  const ratio = ok && limitUp > 0 ? Math.round((limitDown / limitUp) * 100) / 100 : null;
  const weak = ok
    && limitDown >= WEAK_MIN_DOWN
    && (limitUp === 0 || limitDown >= limitUp * WEAK_RATIO);

  const items = [];
  if (!ok) {
    items.push({ id: 'MK.mood', text: '没取到全市场的涨跌停家数（同花顺涨停池取不到），这一条不参与' });
    return { ok: false, date: o?.date ?? null, limitUp, limitDown, burst, sealRate, prevLimitUp, ratio: null, weak: false, items };
  }

  const seal = pct(sealRate);
  const parts = [`涨停 ${limitUp} 家`, `跌停 ${limitDown} 家`];
  if (burst !== null) parts.push(`炸板 ${burst} 家`);
  if (seal !== null) parts.push(`封板率 ${seal}%`);
  if (prevLimitUp !== null) parts.push(`昨日涨停 ${prevLimitUp} 家`);
  items.push({ id: 'MK.mood', text: `${parts.join(' · ')}（同花顺口径）` });

  if (ratio !== null) {
    items.push({
      id: 'MK.ratio',
      text: limitDown >= limitUp
        ? `跌停比涨停多 ${limitDown - limitUp} 家（${ratio} 倍）—— 今天不是个别票的问题，是整片在跌`
        : `涨停比跌停多 ${limitUp - limitDown} 家（${ratio} 倍）—— 今天弱的是指数，不是全市场`,
    });
  }
  if (weak) {
    items.push({ id: 'MK.weak', text: `跌停家数达到涨停的 ${WEAK_RATIO} 倍以上、且超过 ${WEAK_MIN_DOWN} 家：这种日子建仓等于逆着整片下跌走` });
  }
  return { ok: true, date: o?.date ?? null, limitUp, limitDown, burst, sealRate: seal, prevLimitUp, ratio, weak, items };
}

/** 一行结论句，给事实表与解读共用 */
export function moodLine(m) {
  if (!m) return null;
  if (!m.ok) return '全市场涨跌停家数没取到';
  return `涨停 ${m.limitUp} 家、跌停 ${m.limitDown} 家${m.weak ? '（极端偏空）' : ''}`;
}

export const MOOD_RULE = { WEAK_RATIO, WEAK_MIN_DOWN };
