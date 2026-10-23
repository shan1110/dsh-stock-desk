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

const f2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : '—');

/**
 * 一个风险单位 R 折成多少钱（元）。
 *
 * R 的金额 = 每股的止损距离 × 股数。没有份额时返回 null ——
 * 没有股数就没有金额，不能编一个「按 100 股」的默认值糊过去。
 *
 * @param {object} A 分析结果
 * @param {object} d 决策结果
 * @returns {number|null}
 */
function rMoney(A, d) {
  const shares = Number.isFinite(A.position?.shares) ? A.position.shares : null;
  const dist = Number.isFinite(d.down?.price) && Number.isFinite(d.close) ? d.close - d.down.price : null;
  if (shares === null || dist === null || dist <= 0) return null;
  return dist * shares;
}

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

  // T+1：今天买的今天卖不了。
  //
  // 这条约束原来整份文案里没有，于是「今天买、今天该减半」会被写成一条做不到的指令。
  // 它比「做什么」更该先读到 —— 用户是先照做的。
  if (d.t1?.blocked) {
    lines.push({
      id: 'BR.t1',
      text: `先看这条：这笔是今天买的（${d.t1.boughtAt ?? '今天'}），A 股 T+1，今天买的最早明天才能卖 —— `
        + `所以下面那个「${action}」今天做不了，明天开盘仍按同样的条件做，不是取消它。`,
    });
  }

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
    // 减仓 / 离场这两类：挂的是卖单，价格就是止损或上沿，不套用「回踩买」。
    // 用户原来的反馈是「下单是什么意思？」—— 这个词在券商界面里是「挂委托单」，
    // 但整句没有说清「挂什么价、为什么不按市价」，等于只给了个行话。
    // 所以这里把两个价直接写进句子，并用「怎么挂单」代替「下单」。
    const lines2 = [];
    if (side === 'trim') lines2.push(`上沿 ${f2(d.up?.price)} 元、止损 ${f2(d.down?.price)} 元`);
    else lines2.push(`止损 ${f2(d.down?.price)} 元`);
    lines.push({
      id: 'BR.order',
      text: `怎么挂单：别按市价直接砸出去 —— 按下面表里的价挂（${lines2.join('，')}）。`
        + '按市价追着成交，多半卖在当天最差的那一档；挂单没成交就等下一个价，不追。',
    });
  }

  // ① 做什么 + 为什么。理由只取「最硬的那一条」，不罗列：
  //    罗列会把总起句写成一屏的摘要，读者还是得自己挑
  const why = [];
  if (d.risk?.veto) why.push('公告里有硬风险');
  else if (d.regime?.veto) why.push(`大盘档位（${d.regime.label ?? '当前档'}）下这套赔率是负的`);
  else if (d.finance) why.push('财务报表有硬伤');
  // 「这一档的期望值不是正的」原来是这么写的 —— 用户原话「这个话也很模糊」。
  // 模糊在两点：不说「哪一档」、不说「差多少」。两句都补上，并折成钱（有这个数才算说清）
  else if (Number.isFinite(d.ev?.point) && d.ev.point <= 0) {
    const rm = rMoney(A, d);
    why.push(`按 ${d.primaryHorizon ?? '—'} 日这一档的历史算，这么做平均每笔亏 ${Math.abs(d.ev.point).toFixed(2)} 个 R`
      + `${rm === null ? '' : `（1R 约 ${rm.toFixed(0)} 元，合每笔约 ${Math.abs(d.ev.point * rm).toFixed(0)} 元）`}，不是赚`);
  }
  else if (Number.isFinite(d.ratio) && d.ratio < 1) why.push('上方空间还不到下方风险的一倍');
  else if (d.regime?.label) why.push(d.regime.label.includes('大盘') ? d.regime.label : `大盘在${d.regime.label}`);
  lines.push({
    id: 'BR.do',
    text: `${A.name ?? A.code ?? '这只票'} 今天：${action}${why.length ? ` —— ${why[0]}` : ''}。`,
  });

  // ② 改口条件：没有就明说没有，这是最容易被含糊掉的一句。
  //    「没有触发价」与「有一个触发价」是两件事，前者不能伪装成后者
  // 「改口条件」是这套体系里的行话，用户的理解是「除非……」（他问过「改口条件这什么意思？我理解就是除非吧？」）。
  // 那就按「除非」来写：先写「只有一种情况会改主意」，再写改成什么
  if (A.invalidation?.kind === 'none') {
    lines.push({ id: 'BR.flip', text: '什么情况下会改主意：没有这种情况 —— 这次的机会本身就不成立，不用盯着等一个价。' });
  } else {
    lines.push({
      id: 'BR.flip',
      text: A.invalidation
        ? `什么情况下会改主意（只有这一种）：${invalidationLine(A.invalidation, actionWord(side, d.stance.key))}。`
        : '这次算不出「什么情况下改主意」的价（数据不够），所以只能按上面的动作办，不要自己找一个条件。',
    });
  }

  // ③ 照做十次：空仓「等」的时候说清为什么没有这一句
  if (A.outcome) {
    // 用户问过「这里面的 R 就是元吧？」——不是。先给一句换算，再给次数
    const rm = rMoney(A, d);
    lines.push({
      id: 'BR.ten',
      text: `照这么办十次：${outcomeLine(A.outcome)}。`
        + `（R 是「一个风险单位」，不是元：${rm === null
          ? '1R = 每股止损距离 × 股数'
          : `这只票 1R 约 ${rm.toFixed(0)} 元`}，所以 0.97R 就是赚 ${rm === null ? '0.97 个风险单位' : `约 ${(0.97 * rm).toFixed(0)} 元`}）`,
    });
  } else if (side === 'wait') {
    lines.push({ id: 'BR.ten', text: '现在没有要做的交易，所以不给「做十次」的数 —— 那会变成鼓励你现在就买。' });
  }

  // ④ 持有侧的四选一：把「期望最高」与「风险也是最大」放在同一句里
  if (held && A.options?.best) {
    // 金额是「按现有股数算出来的」，不写清股数，用户会问「怎么 +85 元？有这么多？」 —— 100 股 × 0.85 元 = 85 元
    const shares = Number.isFinite(A.position?.shares) ? A.position.shares : null;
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
      text: `四种做法里按赔率选的是「${BEST_WORD[A.options.best] ?? best?.label ?? A.options.best}」（金额都按你现在这 ${shares} 股算）`
        + `${num ? `：${num}` : ''}`
        + `${Number.isFinite(mult) && mult !== 1 ? `，那是「不动」的 ${mult} 倍下注 —— 赚得多、亏得也多` : ''}。`,
    });
  } else if (held) {
    lines.push({ id: 'BR.opts', text: '这只票没有算得出四种做法的对比（缺止损位或上方边界），所以「加不加、减不减」只能按上面的动作办。' });
  }

  return { lines, text: lines.map((x) => x.text).join('') };
}

