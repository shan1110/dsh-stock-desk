/**
 * 一句话总起：今天干什么、什么价位改口、照做十次大概什么样。
 *
 * 为什么需要它。到这一版为止，一屏上已经有四块**各自回答一个问**的东西：
 * 【今日结论】（买/卖/等）、【改口条件】（哪个数变了就改）、【照着做十次】（概率换成次数）、
 * 【四种做法】（持有侧加不加、减不减）。四块都对，但它们排在四个地方，
 * 用户得自己按顺序读、自己在脑子里合成一句「那我今天到底做什么」。
 * 这一轮补的就是这一句 —— 由程序按固定句子拼，不由模型写。
 *
 * 三条规矩：
 * ① 只复述上面已经算好的数，不新算任何东西。总起句与细节块出现两个不同的数，
 *    是这类「摘要」最典型的错法。
 * ② 每一句都必须能单独读：用户经常会只看第一句。所以第一句自带「做什么 + 为什么」。
 * ③ 没有的东西就诚实说没有（没算出来的触发价、空仓时不该有的「做十次」），
 *    不留空、也不用「视情况」糊过去。
 */

import { ACTION_LABEL } from './facts.js';
import { invalidationLine, actionWord } from './invalidate.js';
import { outcomeLine } from './outcome.js';
import { optionLine } from './options.js';

/** 期望最高的那一行在中文里叫什么 */
const BEST_WORD = { hold: '不动', add: '加一半', trim: '减一半', exit: '清仓' };

/**
 * 拼总起句。
 *
 * @param {object} A collectAnalysis 的 data
 * @returns {{lines: ({id:string, text:string})[], text: string}|null}
 *   指数或没有结论时返回 null —— 那种情况下「今天干什么」本身就是「不适用」，
 *   与其印一句含混的话，不如让界面只显示【今日结论】里那句明确的「不适用」
 */
export function briefing(A = {}) {
  if (A.isIndex) return null;
  const d = A.decision;
  if (!d?.stance) return null;
  const side = d.stance.side;
  const action = ACTION_LABEL[side] ?? side;
  const held = Boolean(A.position?.held);
  const lines = [];

  // ⓪ 先给「单子挂在哪」，再谈做什么。
  //
  // 依据：41 只票、2741 个采样日的复盘里，「动手 vs 等待」没有稳定优势（按票合并 t ≈ −1.5），
  // 而「在计划价挂单等回踩」比「按收盘价买」好 0.71 个百分点（1975 笔成交、配对 t = 19.6、
  // 41 只票全部为正）。所以总起第一句该说的是下单方式，而不是「今天该不该动手」。
  const ma20 = Number.isFinite(A.entry?.ma20) ? A.entry.ma20 : null;
  const isActing = ['build', 'build-trial', 'add'].includes(side);
  if (isActing) {
    if (ma20 === null) {
      lines.push({ id: 'BR.order', text: '下单：这次算不出一个可以挂单的价（缺均线或数据不够），只能按下面的动作办。' });
    } else {
      const dist = Number.isFinite(A.entry?.distPct) ? Math.abs(A.entry.distPct).toFixed(2) : null;
      lines.push({
        id: 'BR.order',
        text: `下单：在 ${ma20} 附近挂买单等回踩（现价在它${(A.entry?.distPct ?? 0) >= 0 ? '上方' : '下方'}`
          + `${dist === null ? '' : ` ${dist}%`}）—— 复盘里这样比按收盘价买好 0.7 个百分点；挂不到就不做，别追收盘。`,
      });
    }
  } else if (side === 'wait') {
    // 等待这一类本来就没有「挂单价」——不能把它写成「算不出」，那是两件事
    lines.push({
      id: 'BR.order',
      text: ma20 === null
        ? '下单：今天不挂单。要动手先得有触发：日线收盘站回 MA20、且当日成交量 ≥ 前 5 日均量的 1.5 倍，两条同时成立才算。'
        : `下单：今天不挂单。要动手先得有一个价 —— 站上 ${ma20} 且量比过 ${A.entry?.volRatio ?? 1.5}，`
          + `或者回踩到 ${ma20} 附近再看。`,
    });
  } else {
    // 减仓 / 离场这两类：挂的是卖单，价格就是止损或上沿，不套用「回踩买」
    lines.push({
      id: 'BR.order',
      text: ma20 === null
        ? '下单：要减或要走，价就在下面那张表里 —— 照着挂，不要按市价追。'
        : `下单：要减或要走，价就在下面那张表里（${ma20} 是均线，不是卖点）—— 照着挂，不要按市价追。`,
    });
  }

  // ① 做什么 + 为什么。理由只取「最硬的那一条」，不罗列：
  //    罗列会把总起句写成一屏的摘要，读者还是得自己挑
  const why = [];
  if (d.risk?.veto) why.push('公告里有硬风险');
  else if (d.regime?.veto) why.push(`大盘档位（${d.regime.label ?? '当前档'}）下这套赔率是负的`);
  else if (d.finance) why.push('财务报表有硬伤');
  else if (Number.isFinite(d.ev?.point) && d.ev.point <= 0) why.push('这一档的期望值不是正的');
  else if (Number.isFinite(d.ratio) && d.ratio < 1) why.push('上方空间还不到下方风险的一倍');
  else if (d.regime?.label) why.push(d.regime.label.includes('大盘') ? d.regime.label : `大盘在${d.regime.label}`);
  lines.push({
    id: 'BR.do',
    text: `${A.name ?? A.code ?? '这只票'} 今天：${action}${why.length ? ` —— ${why[0]}` : ''}。`,
  });

  // ② 改口条件：没有就明说没有，这是最容易被含糊掉的一句。
  //    「没有触发价」与「有一个触发价」是两件事，前者不能伪装成后者
  if (A.invalidation?.kind === 'none') {
    lines.push({ id: 'BR.flip', text: '改口：这次没有触发价 —— 就是没优势，不用盯着等一个价。' });
  } else {
    lines.push({
      id: 'BR.flip',
      text: A.invalidation
        ? `改口只有一个条件：${invalidationLine(A.invalidation, actionWord(side, d.stance.key))}。`
        : '这次给不出一个能改动作的触发价（数据不够算），所以只能按上面的动作办，不要自己找一个条件。',
    });
  }

  // ③ 照做十次：空仓「等」的时候说清为什么没有这一句
  if (A.outcome) {
    lines.push({ id: 'BR.ten', text: `照这么办十次：${outcomeLine(A.outcome)}。` });
  } else if (side === 'wait') {
    lines.push({ id: 'BR.ten', text: '现在没有要做的交易，所以不给「做十次」的数 —— 那会变成鼓励你现在就买。' });
  }

  // ④ 持有侧的四选一：把「期望最高」与「风险也是最大」放在同一句里
  if (held && A.options?.best) {
    const best = A.options.rows.find((r) => r.key === A.options.best);
    const hold = A.options.rows.find((r) => r.key === 'hold');
    const mult = hold && hold.ev !== 0 && best ? Math.round((best.ev / hold.ev) * 100) / 100 : null;
    const num = best
      ? `先到上方 ${best.ifUp > 0 ? '+' : ''}${best.ifUp} 元、先到下方 ${best.ifDown} 元、期望 ${best.ev > 0 ? '+' : ''}${best.ev} 元`
      : '';
    // 「期望最高」这个说法要改掉：四种做法的期望与股数严格成比例，比期望等于比谁下注多。
    // 现在按「每股期望 ÷ 每股风险」判，说的是这一笔下注值不值。
    lines.push({
      id: 'BR.opts',
      text: `四种做法里按赔率选的是「${BEST_WORD[A.options.best] ?? best?.label ?? A.options.best}」`
        + `${num ? `：${num}` : ''}`
        + `${Number.isFinite(mult) && mult !== 1 ? `，那是「不动」的 ${mult} 倍下注 —— 赚得多、亏得也多` : ''}。`,
    });
  } else if (held) {
    lines.push({ id: 'BR.opts', text: '这只票没有算得出四种做法的对比（缺止损位或上方边界），所以「加不加、减不减」只能按上面的动作办。' });
  }

  return { lines, text: lines.map((x) => x.text).join('') };
}

