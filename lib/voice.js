/**
 * 语气与句式：同一个结论，不同的处境该说的话不一样。
 *
 * 为什么要有这一层。用户的原话是「文案上太局限」。翻一遍提示词就能看出问题：
 * 34 条规则里**没有一条**按结论类型换说法 —— 于是「可以建仓」和「暂时不动手」
 * 用的是同一套句式，读起来像同一份模版换了个动作词。
 *
 * 这一层的做法：把「该说清什么」和「不许说什么」按七种结论分别写死，由程序挑，
 * 模型只负责把事实填进去。
 *
 * 三条纪律：
 * ① **每条结论都有自己的必答项**。建仓必须落到「什么价、买多少、什么情况放弃」；
 *    「等」必须落到「什么条件才动手、现在为什么不是」。缺一项就是要重写的那种缺。
 * ② **禁语要具体到词**。「谨慎乐观」「关注为主」「注意风险」这类话在任何一条结论下都不该出现 ——
 *    它们看起来在说事，实际什么都没让人做。禁语写成可判定的字符串，不是写「不要空话」。
 * ③ 只判**能判定**的：句子短、词表命中、必答项里有没有编号 —— 这些机器能查。
 *    「有没有洞察」查不了，不写进规则里假装能查。
 */

/** 结论类型 → 该怎么说 */
export const VOICE = {
  build: {
    label: '建仓',
    frame: '说清三件事：在哪个价位动手、分几批、什么情况立刻放弃这笔交易',
    mustSay: ['price', 'size', 'abort'],
    forbid: ['谨慎乐观', '关注为主', '注意风险', '逢低吸纳', '择机'],
    example: '收盘站上 K.entry 就分两批建；跌回 K.stop 以内当天不动，跌破 K.stop 这笔作废',
    idsUsed: ['K.entry', 'K.stop'],
  },
  'build-trial': {
    label: '试仓',
    frame: '说清两件事：为什么只能小仓、什么条件才能加到标准仓',
    mustSay: ['price', 'abort'],
    forbid: ['可以放心', '重仓', '满仓', '确定性'],
    example: '只在 K.entry 附近用试仓，等它站回 S.ma20 再谈标准仓；跌破 K.stop 直接出',
    idsUsed: ['K.entry', 'S.ma20', 'K.stop'],
  },
  add: {
    label: '加仓',
    frame: '说清三件事：加到哪、加多少、什么情况下不再加',
    mustSay: ['price', 'size', 'abort'],
    forbid: ['摊薄成本', '越跌越买', '补仓'],
    example: '突破 K.target1 且收盘站稳，再补一档；跌回 S.ma20 以下就不再加',
    idsUsed: ['K.target1', 'S.ma20'],
  },
  hold: {
    label: '持有',
    frame: '说清三件事：继续拿的条件、什么情况改主意、最坏要扛到哪',
    mustSay: ['trigger', 'abort'],
    forbid: ['拿住就好', '长期看好', '不用管'],
    example: '收盘不破 S.lo20 就拿着；破了先减一半，K.stop 以内不再加',
    idsUsed: ['S.lo20', 'K.stop'],
  },
  trim: {
    label: '减仓',
    frame: '说清三件事：减多少、留多少、什么情况全出',
    mustSay: ['size', 'abort'],
    forbid: ['回调再买回', '等反弹', '不甘心'],
    example: '按 OP.trim 那档先减一半，剩下的一档跌破 K.stop 全出',
    idsUsed: ['OP.trim', 'K.stop'],
  },
  exit: {
    label: '离场',
    frame: '说清两件事：为什么现在走、什么条件下才重新看它',
    mustSay: ['abort'],
    forbid: ['再等一天', '看看再说', '补仓'],
    example: '收盘已破 K.stop，按纪律先走；要重新看它，等它站回 S.ma20 之后再说',
    idsUsed: ['K.stop', 'S.ma20'],
  },
  wait: {
    label: '等',
    frame: '说清两件事：什么条件下才动手（一个价或一个数）、现在为什么不是',
    mustSay: ['trigger'],
    forbid: ['关注为主', '留意机会', '逢低吸纳', '择机', '等待时机', '静待'],
    example: '收盘站上 K.entry 再谈买；现在的价位离 K.entry 还差一截，急着进等于赌',
    // 例子里的编号必须是事实表里真的会出现的：模型照着例子抄，会抄出一个不存在的编号
    idsUsed: ['K.entry'],
  },
};

/** 通用禁语：任何结论下都不许出现 —— 它们看起来在说事，实际什么都没让人做 */
export const BANNED_ALWAYS = ['值得关注', '密切关注', '谨慎乐观', '注意风险', '合理配置', '控制仓位', '高抛低吸'];

/** 结论里带「价」类必答项时，句子至少要出现一个编号（K./S./LD. 之类） */
const PRICE_IDS = /\b(?:K|S|LD|W|PE)\.[A-Za-z0-9]+/;

/**
 * 这个结论该用哪一套说法。
 *
 * @param {{stance?: {side?: string}, trees?: object[]}|null} decision
 * @returns {object|null}
 */
export function voiceOf(decision) {
  const side = decision?.stance?.side ?? null;
  if (!side) return null;
  const v = VOICE[side] ?? VOICE.wait;
  return { side, ...v, banned: BANNED_ALWAYS };
}

/**
 * 按「说什么、不许说什么」检查一段解读。
 *
 * 只返回**能判定**的问题：命中禁语、必答项缺编号、句子过短。
 * 不判「写得好不好」—— 那件事没有可判定的标准，写进规则里只会自欺。
 *
 * @param {object|null} narr `validateNarration()` 的 narration
 * @param {object|null} voice `voiceOf()` 的返回
 * @returns {{issues: Array<{code:string, where:string, detail:string}>, ok:boolean}}
 */
export function checkVoice(narr, voice) {
  const issues = [];
  if (!narr || !voice) return { issues, ok: true };
  const texts = [
    ['summary', narr.summary],
    ['decision', narr.decision?.text],
    ['caveat', narr.caveat],
    ...(narr.why ?? []).map((t, i) => [`why.${i}`, t]),
  ].filter(([, t]) => typeof t === 'string' && t);

  // ① 禁语：结论专属 + 通用，两批都查
  const banned = [...new Set([...(voice.forbid ?? []), ...BANNED_ALWAYS])];
  for (const [where, text] of texts) {
    for (const w of banned) {
      if (text.includes(w)) issues.push({ code: 'banned-word', where, detail: w });
    }
  }

  // ② 必答项：带价的那几条要有编号，否则读者拿不到能挂单的数
  const wantsPrice = (voice.mustSay ?? []).some((k) => k === 'price' || k === 'trigger');
  if (wantsPrice) {
    const all = texts.map(([, t]) => t).join(' ');
    if (!PRICE_IDS.test(all)) issues.push({ code: 'no-price-id', where: 'summary', detail: voice.label });
  }

  // ③ 过短的句子等于没说：summary 少于 12 个字符时，它不可能是「动作 + 条件」
  if (typeof narr.summary === 'string' && narr.summary.trim().length < 12) {
    issues.push({ code: 'too-short', where: 'summary', detail: `${narr.summary.trim().length} 字` });
  }

  return { issues, ok: issues.length === 0 };
}

/**
 * 给提示词用的一段：这套结论下该怎么写。
 *
 * @param {object|null} voice
 * @returns {string} 空字符串表示没有结论（指数、样本不足）
 */
export function voiceBlock(voice) {
  if (!voice) return '';
  return [
    `这一屏的结论是「${voice.label}」，所以这段解读按下面的要求写：`,
    `- 该说清：${voice.frame}`,
    `- 不许出现：${(voice.forbid ?? []).join('、')}${voice.forbid?.length ? '；' : ''}以及 ${BANNED_ALWAYS.slice(0, 3).join('、')} 这类话`,
    `- 参考写法（不要照抄，价与条件都用编号）：${voice.example}`,
  ].join('\n');
}
