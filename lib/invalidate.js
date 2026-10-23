/**
 * 改口条件：哪一个数变了，今天这个结论就该改。
 *
 * 为什么单独算。用户的问法是「都应该在什么情况下做什么操作」，而一屏分析里最容易缺的
 * 恰好是这一句 —— 结论给了，但「什么情况下它不再成立」散在【三种走法】【观察什么】
 * 【关键价位】三处，谁也不会去拼。缺了它，用户只能每天重看一遍，而不是「挂着条件等触发」。
 *
 * 三条规矩：
 * ① 只给**一个**条件。给三个等于没给 —— 任何时刻总有一个快触发了，看起来永远「快了」。
 * ② 必须是可判定的：一个价格（收盘还是盘中要写清）、或一件有日期的事（财报、公告）。
 *    不写「放量突破」「站上均线」这种没有阈值的说法。
 * ③ 价格一律由代码算：能复用已有的（止损位、加仓触发价、边界）就复用，
 *    需要推的（让期望值转正的那个价）按事实表里已经用的那套口径推 —— 不另造一套。
 */

/**
 * 四舍五入到两位小数。这个文件里每个价都要过它：
 * 改口条件会被用户盯盘时直接拿去挂单，留六位小数只会让人以为有精度。
 */
const r2 = (x) => Math.round(x * 100) / 100;

/** 动作词：结论那一侧用 side，这里只把「改成什么」说清楚 */
const ACTION_WORD = {
  build: '建仓', 'build-trial': '试仓', add: '加仓', hold: '继续持有', trim: '减仓', exit: '离场', wait: '继续等',
};

/**
 * 算今天的改口条件。
 *
 * @param {object} input
 * @param {string} input.side 当前动作的那一侧（decision.stance.side）
 * @param {string} input.key  当前动作的规则名（决定「为什么需要条件」）
 * @param {number} input.close 现价
 * @param {number} [input.up] 上方边界价（先碰到它算赢）
 * @param {number} [input.down] 下方边界价（先碰到它算输）
 * @param {number} [input.pUp] 上方边界先被碰到的概率（百分数，同一档）
 * @param {object} [input.exit] `A.exit`：止损位 stop / stopId
 * @param {object[]} [input.keys] `A.keys`：K.entry / K.stop / K.mkt20 等
 * @param {object} [input.regime] `A.decision.regime`：大盘档位与是否否决
 * @returns {{kind:string, price:number|null, id:string|null, dir:string|null,
 *   becomes:string, why:string}|null}
 *   `kind`：`price` 股票价格、`index` 指数位置、`event` 公告事件、`finance` 财报。
 *   拿不到足够的数据时返回 null —— 界面上宁可没有这一块，也不要给一条假的触发条件
 */
export function invalidationFor(input = {}) {
  const {
    side, key, close, up, down, pUp, exit, keys, regime,
  } = input;
  const px = Number(close);
  if (!Number.isFinite(px)) return null;
  const kOf = (id) => (Array.isArray(keys) ? keys.find((k) => k?.id === id) ?? null : null);
  const stop = Number(exit?.stop);
  const stopOk = Number.isFinite(stop) && stop > 0;

  // 空仓这一侧：两种完全不同的局面 ——「已经说可以建仓」和「还在等」
  if (side === 'build' || side === 'build-trial') {
    if (!stopOk) return null;
    return {
      kind: 'price',
      price: r2(stop),
      id: exit?.stopId ? 'K.stop' : null,
      dir: '下',
      becomes: '不建仓',
      // 为什么是止损位而不是别的：这条结论本身就是在「下方这个价有人接」的前提下成立的，
      // 破了它，赔率那套算法的前提就没了，不是「再等等」的问题
      why: `收盘跌破 ${r2(stop)} 元，这套赔率的前提就不成立（下方承接位破了），不是「再等等」的问题`,
    };
  }

  if (side === 'wait') {
    // 事件门：没有价格能表达它，只能等事情有结论 —— 但必须给判据，不写「等它过去」
    if (key === 'wait-risk-event') {
      return {
        kind: 'event', price: null, id: null, dir: null, becomes: '可以建仓',
        why: '公告那件事有了结论（披露、澄清，或满三十天窗口过去）之后才重新考虑；'
          + '在那之前赔率再好也不动手',
      };
    }
    // 财务门：下一次财报是唯一可能改掉它的东西
    if (key === 'wait-finance') {
      return {
        kind: 'finance', price: null, id: null, dir: null, becomes: '可以建仓',
        why: '下一次财报把报表硬伤改掉（现金流、留存收益、杠杆里至少两条转正）之后才重新考虑；'
          + '技术面反弹不改变这一条',
      };
    }
    // 大盘门：它挂在指数上，不挂在这只票的价格上 —— 拿本票的价去当条件是错的
    if (key === 'wait-regime') {
      const mkt20 = kOf('K.mkt20');
      const mktPx = Number(mkt20?.price) ?? Number(regime?.mktMa20);
      if (!Number.isFinite(mktPx)) {
        return {
          kind: 'event', price: null, id: null, dir: null, becomes: '可以建仓',
          why: '等大盘档位不再是否决态（历史上这一档下的同一套赔率是负的）',
        };
      }
      return {
        kind: 'index', price: r2(mktPx), id: 'K.mkt20', dir: '上',
        becomes: '可以建仓',
        why: `上证收盘站回 ${r2(mktPx)} 点（二十日均价）之上，大盘档位才可能不再否决这套赔率`,
      };
    }
    // 期望值门：解出「期望刚好为 0」的那个价。
    //
    // 口径与事实表一致：期望值是按 R 算的，R = 现价到止损的距离。
    // 记上方距离 u = 上方边界 − 现价、下方距离 d = 现价 − 下方边界，则
    //   EV = p × (u/d) − (1 − p)
    // 现价 p 未知时可以从已有的 EV 反解：p = (1 + EV) / (1 + u/d)。
    // 这样算出来的价与「事实表里那个 EV」严格自洽，不会出现「EV 为负但按公式解出来还能涨」。
    if (key === 'wait-ev') {
      const u = Number(up);
      const d = Number(down);
      const evPoint = Number(input.evPoint);
      if (!Number.isFinite(u) || !Number.isFinite(d) || d >= px || u <= px) {
        return { kind: 'event', price: null, id: null, dir: null, becomes: '可以建仓', why: '等赔率算得过来（先碰到上方的机会明显高于下方）' };
      }
      const rUp = (u - px) / (px - d);
      const p = Number.isFinite(evPoint) && rUp > -1
        ? (1 + evPoint) / (1 + rUp)
        : Number(pUp) / 100;
      if (!Number.isFinite(p) || p <= 0 || p >= 1) return null;
      // EV 随价格下降而上升：解出来的价就是「再低一点才划算」的那个数
      const pxStar = p * u + (1 - p) * d;
      if (!(pxStar > 0) || pxStar > px) return null;
      // 只差一丁点时不给价：那种「差一分钱」的条件是假精度，照着挂单只会被来回打
      if ((px - pxStar) / px < 0.003) {
        /*
         * 转正的价几乎贴着现价 —— 这只票的期望就是**打平**（差 0.3% 以内）。
         *
         * 这种情况下给一个「跌 0.1% 就买」的触发价是误导：那种幅度不该改变任何判断。
         * 诚实的说法是「这次没优势」，而不是「等一个更好的价」——「等」与「没优势」
         * 对用户的含义完全不同：前者要盯盘，后者可以走开。
         */
        return {
          kind: 'none', price: null, id: null, dir: null,
          becomes: '不建仓（不是等信号）',
          why: `期望只有 ${Number.isFinite(evPoint) ? `${evPoint.toFixed(2)} R` : '接近零'}，实质是打平：`
            + '这次就是没优势，不要为千分之几的回落找理由；换个标的，或等结构变了再看',
        };
      }
      return {
        kind: 'price', price: r2(pxStar), id: null, dir: '下',
        becomes: '可以建仓',
        why: `价格回到 ${r2(pxStar)} 元以下时，按这一档现有的概率算期望才转正（现在离上方太远，不值得动手）`,
      };
    }
    // 止损太近：唯一的改法是价格往上拉开，让下方距离至少到可接受的最小比例
    if (stopOk) {
      return {
        kind: 'price', price: r2(stop), id: 'K.stop', dir: '下',
        becomes: '继续等（不是买点）',
        why: `跌破 ${r2(stop)} 元就是另一回事了；眼下不动手的原因与这个价无关`,
      };
    }
    return null;
  }

  // 持有这一侧：加仓与持有都以止损为失效点；减仓与离场则要给出「什么价买回来」
  if (side === 'add' || side === 'hold') {
    if (!stopOk) return null;
    return {
      kind: 'price', price: r2(stop), id: 'K.stop', dir: '下',
      becomes: '离场',
      why: `收盘跌破 ${r2(stop)} 元就按纪律走完 —— 这是「纪律线」（跌破即执行），不是「改口线」（站上并放量才反手）；两件事别混`,
    };
  }
  if (side === 'trim' || side === 'exit') {
    const entry = kOf('K.entry');
    const entryPx = Number(entry?.price);
    if (!Number.isFinite(entryPx) || entryPx <= 0) return null;
    return {
      kind: 'price', price: r2(entryPx), id: 'K.entry', dir: '上',
      becomes: '可以再买回来',
      why: `收盘站上 ${r2(entryPx)} 元并且放量，才谈得上买回来；在这之前反弹只是反弹`,
    };
  }
  return null;
}

/**
 * 一句话说完：界面、事实表、文案三处共用。
 *
 * 三处各写一遍必然三处不一致，而这一句恰恰是用户要拿去挂单的 —— 不一致的代价最大。
 *
 * @param {object|null} inv `invalidationFor` 的返回
 * @param {string} [fromWord] 现在是什么动作（中文词，如「试仓」）
 * @returns {string|null}
 */
export function invalidationLine(inv, fromWord) {
  if (!inv) return null;
  const from = fromWord ?? null;
  const to = inv.becomes;
  if (inv.kind === 'price') {
    const dirWord = inv.dir === '上' ? '站上' : '跌破';
    return `${dirWord} ${inv.price} 元 → ${from ? `由「${from}」改为「${to}」` : `改为「${to}」`}`;
  }
  if (inv.kind === 'none') return '没有触发价 —— 这次就是没优势，不用盯';
  if (inv.kind === 'index') {
    return `上证站上 ${inv.price} 点 → ${from ? `由「${from}」改为「${to}」` : `改为「${to}」`}`;
  }
  return `${to}（${inv.kind === 'finance' ? '下一次财报' : '公告那件事有结论'}）`;
}

/** 动作词（中文），给上面那句拼「由「x」改为「y」」用 */
export function actionWord(side, key) {
  return ACTION_WORD[key] ?? ACTION_WORD[side] ?? null;
}


