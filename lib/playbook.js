/**
 * 什么情况做什么：把三条走法翻成三句可执行的话。
 *
 * 为什么另起一层。用户的原话是「都应该在什么情况下做什么操作」。一屏上已经有
 * 【三种走法】（概率）、【四种做法】（金额）、【改口条件】（哪个数变了就改），
 * 但把「情况」翻成「动作 + 多少股 + 多少钱」这件事，一直是**模型**在解读里说
 * （`paths` 那三段）。模型没写完、或那一段被校验丢掉时，这半个问题就空了。
 *
 * 所以这里由程序给一份最小可执行的对应表，且有三条硬规矩：
 *
 * ① **不新算数**。价格取 `decision.up/down`，股数与金额取 `options.rows`，
 *    动作取 `stance.side`。这一层只是把已有的数摆进「如果……就……」的句式里，
 *    它一个数都不生成 —— 否则同一屏又会出现两个价。
 * ② **不越过纪律**。先到下方一律是「按止损走」（有持仓时清仓、空仓时这笔作废），
 *    不因为大盘或研报好看就改成「再等等」。反过来，先到上方也不自动等于加仓：
 *    加仓要有独立门槛，这张表不替它开口子。
 * ③ **没有的东西说没有**。算不出上方边界、没有持仓、股数不是 100 的整数倍，
 *    都直接写出来，不拿「视情况」糊。
 */

/** 动作词：与 facts/narrate 同一套，不另造词 */
const WORD = {
  build: '建仓', 'build-trial': '试仓', add: '加仓', hold: '持有', trim: '减仓', exit: '离场', wait: '等',
};

const asNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const yuan = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);

/**
 * @param {object} input
 * @param {object} input.decision 决策层结果（要 up / down / stance / close）
 * @param {object} [input.position] 持仓（held / shares）
 * @param {object} [input.options] 四种做法（取加/减的股数与金额）
 * @returns {{rows: object[], held: boolean, stanceSide: string}|null}
 *   每行 `{id, when, act, price, shares, money, then}`
 */
export function playbook({ decision, position, options } = {}) {
  const d = decision;
  if (!d?.stance?.side || !d?.close) return null;
  const side = d.stance.side;
  const held = Boolean(position?.held) && asNum(position?.shares) > 0;
  const shares = held ? asNum(position.shares) : 0;
  const upPx = asNum(d.up?.price);
  const downPx = asNum(d.down?.price);
  const rowOf = (k) => options?.rows?.find((r) => r.key === k) ?? null;
  const holdRow = rowOf('hold');
  const trimRow = rowOf('trim');
  const addRow = rowOf('add');
  const trimShares = trimRow ? Math.max(0, shares - trimRow.sharesAfter) : Math.floor(shares / 200) * 100;
  // 概率取「先碰哪一边」的首达频率（与三条走法同一口径），不取到期涨跌 ——
  // 这一节问的是「先到上方怎么办」，那它对应的概率就必须是「先到上方」的比例
  const tree = (d.trees ?? []).find((x) => x.horizon === d.primaryHorizon) ?? (d.trees ?? [])[0] ?? null;
  const oddsOf = (k) => (tree && Number.isFinite(tree[k]) ? { p: tree[k], n: tree.n ?? null } : null);
  const rows = [];

  // ① 先到上方（压力位被消化）
  if (upPx !== null) {
    let act;
    let n = 0;
    if (!held) {
      act = '不追。价格已经走过这一段，这笔交易的机会成本在等你的时候付掉了；追进去是另一笔、另一个赔率';
    } else if (side === 'exit') {
      act = '早就该走了，不等它到上方；到了也不改主意';
    } else if (side === 'trim' || side === 'hold') {
      // 到上沿先按纪律减一部分：这是「先到上方」这一路唯一有数字的动作
      act = `先减 ${trimShares} 股，剩下的继续拿 —— 上方那道压力既然被消化了，就不再是卖它的理由`;
      n = trimShares;
    } else {
      act = '按原计划不动；上方到了不是加仓的理由';
    }
    rows.push({
      id: 'PB.up',
      when: `先到 ${upPx}（${d.up?.id ?? '上方边界'}）`,
      act,
      price: upPx,
      shares: n,
      money: n && trimRow ? yuan(((trimRow.ifUp ?? 0) * n) / Math.max(1, shares - trimRow.sharesAfter)) : null,
      odds: oddsOf('pUp'),
      then: n > 0
        ? '减完之后剩下的仓位，用的是同一个止损；不要在同一个价位上加回来'
        : '不追就不存在「之后」：这一笔没做，就不会有仓位要管',
    });
  } else {
    rows.push({
      id: 'PB.up',
      when: '上方边界算不出来',
      act: '这一路没有可挂单的价 —— 上面没有够远的压力位，也不该编一个。只看下方那一条',
      price: null, shares: 0, money: null, then: '',
    });
  }

  // ② 先到下方（止损位）
  if (downPx !== null) {
    if (held) {
      rows.push({
        id: 'PB.down',
        when: `先到 ${downPx}（${d.down?.id ?? '下方边界'}）`,
        act: `按纪律走：${shares} 股全出。不挪止损、不等反弹、不摊薄`,
        price: downPx,
        shares,
        odds: oddsOf('pDown'),
        money: holdRow ? yuan(holdRow.ifDown ?? null) : null,
        then: '走掉之后重新看它，要重新满足建仓条件才算新的一笔，不是「跌到位了就能买回」',
      });
    } else {
      rows.push({
        id: 'PB.down',
        when: `先到 ${downPx}（${d.down?.id ?? '下方边界'}）`,
        act: '这一笔作废：等来的不是更便宜的买点，而是「这套赔率的前提没了」。要买得重新满足建仓条件',
        price: downPx, shares: 0, odds: oddsOf('pDown'), money: null,
        then: '别把它当「等到更低」的奖励 —— 位置上更便宜，形态往往已经坏了',
      });
    }
  } else {
    rows.push({
      id: 'PB.down',
      when: '下方边界算不出来',
      act: '没有止损位就不能下单 —— 这不是保守，是这笔交易没有可执行的终点',
      price: null, shares: 0, money: null, then: '',
    });
  }

  // ③ 两边都没碰
  rows.push({
    id: 'PB.flat',
    when: '两边都没碰',
    act: held
      ? '拿着不动，等它自己选方向；中间不加、不减'
      : '继续等。中间位置猜方向，赢的是运气、输的是纪律',
    price: null,
    shares: 0,
    odds: oddsOf('pFlat'),
    money: holdRow ? yuan(holdRow.ifFlat ?? null) : null,
    then: '这一档不是「什么都不发生」：到期时的中位涨跌已经算过，钱照样在变',
  });

  return { rows, held, stanceSide: side, word: WORD[side] ?? side, treeN: tree?.n ?? null, horizon: tree?.horizon ?? null, addShares: addRow ? Math.max(0, addRow.sharesAfter - shares) : null };
}

/**
 * 一句话：今天这三条情况分别怎么办。
 *
 * @param {object|null} p playbook 的返回
 * @returns {string|null}
 */
export function playbookLine(p) {
  if (!p?.rows?.length) return null;
  const parts = p.rows.map((r) => `${r.when} → ${r.act.split('；')[0].split('。')[0]}`);
  return `${p.word}这一天，三条情况分别怎么办：${parts.join('；')}`;
}
