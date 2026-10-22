/**
 * 单股解读：把事实表交给宿主配置的模型，拿回一段人话
 *
 * 边界（设计文档 §3、§6、§7）：模型只做「翻译」，不做计算、不做决策。
 * 事实表里的数字全部由 lib\facts.js 算好，模型的自由文本里连阿拉伯数字都不许出现 ——
 * 需要引用数值时只写编号（S.lo20、C2.1w.A），数值由界面在旁边填。
 * 这样「幻觉出一个价格」在结构上就不可能发生，而不是靠提示词求它别编。
 *
 * 为什么模型那一半可以整块丢掉：卡片上的结论、位置、概率、止损位全部来自
 * collectAnalysis 的 program 部分，模型返回的 program 一律不读。所以它写坏了，
 * 用户看到的仍然是程序算的结论，只是少了一段人话。
 *
 * @author cai shan
 * @date 2026-10-21 14:52
 */

import { condName } from './baserates.js';

/**
 * 默认输出上限。
 *
 * 为什么给到 3000 而不是「一段人话用不了多少」的 700：这个模型开了 reasoning，
 * 思考 token 与正文共用 maxTokens。实测探针（只让回一个 JSON`{"summary":"好"}`）
 * 就吃掉 227 个输出 token；给 700 时真实事实表跑下来正文一个字都没吐出来，
 * 全被思考用完 —— 表现是 max-tokens 截断，界面只看到「没有返回任何文本」。
 * 后来事实表变长（含持仓块）后 3000 也不够：实测 sz159558 一次把 3000 全花在思考上，
 * 正文为空直接返回 EMPTY。抬到 6000 后同一只票能正常出结果。
 *
 * 2026-10-22 又不够了：事实表加了「关键价位」「今日涨跌/跌停」两段后，同一只票
 * 一次把 6000 全花在思考上（finish=max-tokens、正文为空），另一次吐出 6000 token 的
 * 半截 JSON（界面显示「模型这次没给出可用的内容」）。
 *
 * 处理方式是把输出额度抬上去，而不是压低思考：用户明确要求「必须最大思考强度」，
 * 宁可多花 token 也要让模型想透。deepseek-flash 的 maxTokens 上限是 384000，
 * 这里取 32000 —— 足够容纳「最大档思考 + 一份完整 JSON」，又不至于让一次解读
 * 跑到几分钟。见 maxReasoningEffort。
 */
const MAX_OUTPUT_TOKENS = 32000;

/** 默认超时。最大档思考下首字可能等半分钟以上，超时给足，但别无限等 */
const DEFAULT_TIMEOUT_MS = 150_000;

/**
 * 从模型自述的能力里挑最强推理档。
 *
 * 为什么固定要最强：用户明确要求「必须最大思考强度」——他宁可多花 token 也要模型
 * 把数字想透。所以这里只接受 max / xhigh / high，拿不到就返回 undefined，
 * 退回宿主默认档（本机配置是 high）；绝不悄悄降到 low。
 *
 * @param info `llm.resolveModelInfo()` 的返回值
 * @returns 档位 id，或 undefined（表示不传，用宿主默认）
 */
export function maxReasoningEffort(info) {
  const ids = (info?.reasoning?.efforts ?? []).map((e) => String(e?.id ?? '')).filter(Boolean);
  if (!ids.length) return undefined;
  for (const prefer of ['max', 'xhigh', 'high']) {
    const hit = ids.find((id) => id.toLowerCase() === prefer);
    if (hit) return hit;
  }
  return undefined;
}

/** 阿拉伯数字（含全角）。规则 3 要求自由文本里一个都不许有 */
const DIGIT_RE = /[0-9０-９]/;

/**
 * 编号的正则：`S.lo20`、`C2.1w.A`、`BASE.1d` 这种「大写开头 + 点 + 后面带点或数字」。
 *
 * 允许中间再出现点，是因为频率表的编号是 `C2.1w.A` 三段式；
 * 不允许下划线或空格，是因为它们在中文里不构成编号，匹配进来只会把正常句子判成引用。
 */
const ID_RE = /\b[A-Z][A-Za-z0-9]*\.[A-Za-z0-9][A-Za-z0-9.]*/g;

/**
 * 五问的固定键与固定说法。
 *
 * 键用英文（程序内部寻址），说法与顺序由界面决定（见 ADVICE_LABEL）。
 * 每问的 verdict 单独一张词表：五个问题问的不是一回事 —— 「该不该卖」的答案只有
 * 卖/不卖，「该持有多久」的答案是一个时间档，「注意什么」的答案是一个方向。
 * 共用一张「可以/不行」的表，会让 hold 那一行变成「等一下」，等于没回答。
 */
const ADVICE_Q = new Set(['buy', 'add', 'sell', 'hold', 'risk']);

/** 每问的 verdict 词表；最后一项是兜底（模型给了词表外的值时退回它） */
export const ADVICE_VERDICT = {
  buy: ['可以', '等一下', '不行', '数据不够'],
  add: ['可以', '等一下', '不行', '数据不够'],
  sell: ['该卖', '继续拿', '分批减', '数据不够'],
  hold: ['几天', '一两周', '一个月以上', '数据不够'],
  risk: ['没有明显风险', '资金面', '公告面', '估值面', '数据不够'],
};

/** 五问的中文名，顺序就是界面上从上到下的顺序 */
export const ADVICE_LABEL = {
  buy: '能不能买',
  add: '能不能加仓',
  sell: '该不该卖',
  hold: '该持有多久',
  risk: '要注意什么',
};

/** 固定的五问顺序：界面上少一行比顺序乱掉更容易发现 */
export const ADVICE_ORDER = ['buy', 'add', 'sell', 'hold', 'risk'];

/**
 * 系统提示词。
 *
 * 逐条对着设计文档 §6.1 的八条硬规则写，改动前先想清楚是哪一条被放宽了 ——
 * 这套规则每一条都对应一个具体的失败样本，删掉一条就会重新出现那类输出。
 */
export const SYSTEM_PROMPT = [
  '你是 A 股盘面解读助手。你的唯一工作是把给定的数字翻译成人话。',
  '读者是刚入市的散户：没学过技术分析，看不懂术语，最想知道「我自己这只票现在什么情况」。',
  '',
  '硬规则，违反任何一条都算失败：',
  '1. 只能引用【事实表】里已有的数值与编号。不得引入任何未给出的价格、涨跌幅、财务数据、新闻、传闻、机构观点。',
  '2. 不得输出任何自行计算的数字。需要引用数值时只写编号（如 S.lo20、C2.5d），程序会把编号换成「数值 + 它是什么」。',
  '3. 你写的自由文本里不允许出现阿拉伯数字（0-9 与全角０-９）。需要说“三”就写中文数字。',
  '4. 不得给出买入、卖出、加仓、减仓、清仓这类指令。只描述条件、概率、位置。',
  '5. 不得预测点位或涨跌幅。只描述「在什么条件下会怎样」。',
  '6. 【历史形态频率】里每行都带非重叠样本量 n。引用某一行的胜率时，必须在同一句里说明样本量大小：'
    + '表格已给出判定的直接引用判定词；判定为「样本不足」的行不得引用胜率，只能说样本不足。',
  '7. 判定列写着「矛盾」或两种口径结论相反时，不得挑一个方向说，只能写「全历史和当前公司口径结论相反」。',
  '8. 如果事实表里没有值得说的东西，就直说「今天没有明显信号」。不要为了填满格式而编造。',
  '',
  '语言要求（这是这一版最重要的一条，用户明确说「术语太多，对小白不友好」）：',
  '9. 不许裸用术语。写「最近二十天买入的平均成本」而不是「MA20」；'
    + '写「一天通常能波动多少钱」而不是「ATR」；写「今天的成交量比平时少」而不是「缩量」；'
    + '写「赚的空间比亏的空间大」而不是「盈亏比」；写「短期价格走在长期价格下面，一路往下」而不是「空头排列」；'
    + '写「跌到某个价位附近又站住」而不是「回踩」；写「跌到这里容易有人接盘」而不是「支撑」；'
    + '写「涨到这里容易有人卖」而不是「压力」。',
  '10. 能不用术语就不用。实在绕不开的词，同句内用一句大白话解释，并且必须把它写进 glossary；'
    + 'glossary 里每条解释都要能让没学过股票的人看懂，不要用术语解释术语。',
  '11. 句子短，一句只说一件事。不要写「综上所述」「值得注意的是」这类空话。',
  // 用户反馈里最刺眼的那一类是「代码原样抄进正文」：MA10、ATR14 是事实表的列名，
  // 不是人话。模型对表格里的字符串有很强的照抄倾向，必须在规则里点名禁止。
  '12. 事实表里的 MA20、MA60、ATR14、ATR 通道、量比、P.cost 这些写法是给程序看的，不要原样抄进正文；'
    + '要提就说「二十天平均成本」「一天通常波动多少钱」。',
  '13. 事实表里有【我的持仓】时，必须结合它回答：先说清「有没有持有这只票」；'
    + '持有时要说成本、现在浮盈还是浮亏、这笔钱大概多少；未持有时要明确说没有仓位，'
    + '不许写「你的成本」「你的持仓」这类假设。持仓信息放在 summary 或 why 的第一条。',
  '',
  '背景要求（用户明确说「没有结合大盘环境、没有看历史情况，分析太片面」）：',
  '14. 事实表里有【大盘环境】时，why 里必须有一条讲大盘：上证指数当天涨跌、它自己在什么位置、'
    + '本票近二十日是跑赢还是跑输它。不许只讲这只票。',
  '15. 事实表里有【位置历史】时，必须回答用户最关心的那个问题：'
    + '「历史上同样处在低位（或高位）之后，第二天、一周、两周、三周、四周分别是什么行情」。'
    + '至少引用其中两个持有期的编号，并用「第二天 / 一周 / 两周 / 三周 / 四周」说明是哪一档，'
    + '不要只写「长期」「短期」；同时说明判定（有优势 / 没优势 / 样本太少）。'
    + '判定是「无信号」时必须说「历史上这种情况没有明显优势」，不许说成「大概率会涨」或「大概率会跌」。'
    + '如果现价既不在低位也不在高位（区间位置在 10~90 之间），要明说「现在不在这两档，这两组历史只能当参考」，'
    + '最多引一条，不许把低位那几格当成本票当前处境的证据。',
  '16. 平均涨跌与中位数差得很大时，点一句「平均数被少数极端情况拉着」，不要只报平均数。',
  '17. 事实表里有「当时大盘」那几行时，必须说清这次的低位（或高位）与历史那批可不可比：'
    + '这些历史低位日大多发生在什么大盘环境（表头给了中位数与弱档占比）、今天是不是落在同一档。'
    + '今天大盘也在弱势档时，要指出「与大盘也弱的那一档更可比」，并引用那一档的一格编号；'
    + '两边样本都只有十几二十次时明说样本太少，不许把 8 次的 38% 说成经验规律。',
  '18. 事实表里有【量化引擎】时，用一句话说清它和本站的关系：它按「23 个策略命中几个」打分，'
    + '没有样本量、没有置信区间；本站的判定有非重叠样本与区间。两边结论不一致时并列说'
    + '（「另一个引擎判偏空，本站的低位统计是看不出偏向」），不许合并成一个结论、不许挑一个当总判。'
    + '最多引用一个 Q 编号；它没跑通时只写「那个引擎这次没跑通」，不许猜它的结论。',
  '',
  '五问要求（用户明确说：他要的是「这个股票在这个位置能不能买、能不能加仓、该不该卖、'
  + '应该持有多久、应该注意什么」，像基金经理给他讲一遍）：',
  '19. advice 必须正好五条，q 依次是 buy / add / sell / hold / risk，一个都不许省。'
    + '某问确实没法答时，verdict 写「数据不够」，text 里说清缺哪一样数据；不许用空话占位。',
  '20. 每问先给 verdict，再用一句话说依据；有具体价位或样本就写编号（程序会换成数值）。'
    + 'verdict 只能用该问允许的那几个词（见输出结构），不许自创「谨慎乐观」「中性偏多」这类词。'
    + 'hold 的 verdict 是一个时间档：样本显示这类位置通常要等一段时间才见效就写「一两周」或「一个月以上」，'
    + '样本看不出差别就写「数据不够」并在 text 里说明哪几个持有期的区间跨过了基准。',
  '21. 五问怎么答：'
    + 'buy 看位置与形态边缘（有没有样本支撑）＋贵不贵，答「这个价位值不值得动手」；'
    + 'add 看用户已持有多少、成本离现价多远、加仓后摊薄到哪、以及形态与触发成不成立，答「现在补仓划不划算」；'
    + 'sell 看有没有跌破止损位、浮盈是否已破移动止盈、以及机构目标价与现价的差，答「该走还是该拿」；'
    + 'hold 看【持有期研究】：同一档位置、拿 5/10/20/60 个交易日的终点中位与途中回撤，'
    + '答「历史上这类位置通常要等多久才见效、路上要扛多深」，样本多少要一起说；'
    + '只有【位置历史】没有【持有期研究】时，就按那一组答并说明缺了回撤这一段。',
    + 'risk 看公告里的风险类型、资金是否持续流出、股东户数变化、盈利预测是否被下修，答「最可能从哪里出事」。',
  '22. 五问的顺序不能变，答案之间不许互相矛盾：buy 说「等一下」而 add 说「可以」时，必须在 add 里说明'
    + '「为什么不让你现在买、却让你补仓」（例如成本在更上方、补仓是为了摊薄）。',
  '23. 【估值】【机构预期】【资金与筹码】【近期公告】这四节是外部数据源给的，'
    + '引用时用 IV 编号；研报的目标价与评级必须写成「某些机构认为」，不许写成本站的判断；'
    + 'PE 分位只说明「历史上多少时间比现在便宜」，不许说成「贵了会跌」。',
  '24. 事实表里那节标着「没拿到」时，五问里凡是要靠它的那几问，verdict 一律写「数据不够」并说明缺什么，'
    + '不许拿别的东西顶替，也不许猜那边的数字。',
  '25. buy 这一问有**结论下限**：【能不能买·财务层】那一节给出的是代码按报表算出的结论'
    + '（可以 / 等一下 / 不行 / 数据不够），buy 的 verdict **不许比它更乐观** —— '
    + '它写「不行」，buy 只能写「不行」；它写「等一下」，buy 不许写「可以」；它写「数据不够」，buy 只能写「数据不够」。'
    + '可以更保守（它说可以、你判定时机不好，写「等一下」没问题）。'
    + 'text 里要用 BUY 编号说清是哪些报表问题拦住了它，再把技术面（位置、形态边缘、触发）作为「时机」补充一句；'
    + '不许把报表结论改写成价格预测，也不许用「业绩差所以会跌」这种因果句。'
    + '财务层有硬伤时，risk 那一问必须至少引用一条 BUY 编号 —— 报表问题是「最可能从哪里出事」'
    + '里最实在的一条，只讲公告与资金面会漏掉它。',
  '26. 【能不能买·财务层】与【能不能加仓】回答的是两件事：前者是「该不该用买这个动作」，'
    + '后者是「已经持有时要不要补」。财务层判「不行」时，add 也不许写「可以」—— 同一只票不能一边说不能买、'
    + '一边说可以补；add 想要例外，必须先说清「为什么明知报表有问题还要补」。',
  '27. sell 这一问也有结论下限：【该不该卖·财务层】给的是「公司有没有实质变坏」'
    + '（该卖 / 分批减 / 继续拿 / 数据不够），sell 的 verdict **不许比它更乐观** —— '
    + '它写「分批减」，sell 不许写「继续拿」；它写「该卖」，sell 只能写「该卖」。'
    + 'text 里要分开说两件事：① 公司层面（用 SELL 编号）；② 价格层面（止损位、移动止盈、成本）。'
    + '**不许把两者混成一句「业绩差所以卖」** —— 财务变坏不等于明天跌，跌破止损位也不等于公司出问题。'
    + '事实表里没有【该不该卖·财务层】那一节时（没有持仓，或这一屏没取到报表），'
    + 'sell 就答「数据不够」；确实没有持仓时说明「你没有这只票，这问不适用」。'
    + '不许凭空给一个「该卖」，也不许假装你持有它。',
  '28. 提到任何一条线（十天/二十天/六十天平均成本、二十周平均成本、止损位、止盈位、加仓触发价）都必须带上数值，'
    + '并说清现价在它上方还是下方、差多少；这些数在【关键价位】里都有编号（K.xxx），写编号即可。'
    + '只写「跌破二十天平均成本」而不写是多少，等于没答。',
  '29. 不许只写「等信号」「看能不能站回去」。要写清条件里的数与方向，'
    + '例如「收盘价站到 K.entry 上面，并且当天成交量至少是前五天平均的一点五倍」；'
    + '事实表【能不能加仓】里「触发条件」那行就是标准写法。表里说这类下跌形态本身没有入场条件时，'
    + '就明说「这种形态没有入场条件，要等它自己先走出放量站上二十天线的样子」，不许自己编一个门槛。',
  '30. observations 每条都要落到一个具体价位或阈值（写 K 编号）；落不到具体数的观察不要写。',
  '31. 事实表说「收盘价已经跌破止损」时，sell 与 risk 必须按既定纪律说「该减仓或离场」，'
    + '不许写「再观察」「等它站稳」。同时看当天的涨跌停：跌停收盘时要说清「今天卖不出去，'
    + '执行放到下一个交易日开盘」，不许写「今天收盘卖出」；涨停时同理，不许写「今天买入」。'
    + '止损位低于当日跌停价时，要明说这条今天不可能成交，不能把它当成今天能执行的规则。',
  '',
  '输出必须是一个 JSON 对象，不要加代码围栏，不要加解释性前后缀。',
].join('\n');

/**
 * 输出骨架。
 *
 * 字段名与设计文档 §7 的 `model` 一半完全一致 —— 界面按这些键渲染，
 * 键名改了要同步改 client.js，否则解读块会静默变空。
 *
 * 条数上限写进骨架而不是只写在系统提示词里：实测不限条数时模型会写满五条理由、
 * 五条观察、八条术语，输出近两千 token、十几秒，卡片上没人读得完。
 */
const OUTPUT_SHAPE = `{
  "summary": "一句话结论，40 字内，不写数字；有持仓时必须点明有没有持有这只票",
  "advice": [
    {"q": "buy",  "verdict": "可以|等一下|不行|数据不够", "text": "这问的答案，一句话；有具体依据就写编号"},
    {"q": "add",  "verdict": "可以|等一下|不行|数据不够", "text": "..."},
    {"q": "sell", "verdict": "该卖|继续拿|分批减|数据不够", "text": "..."},
    {"q": "hold", "verdict": "几天|一两周|一个月以上|数据不够", "text": "..."},
    {"q": "risk", "verdict": "没有明显风险|资金面|公告面|估值面|数据不够", "text": "..."}
  ],
  "why": ["一条理由：报出具体价位或形态时写编号（程序换成数值与名称），没有具体数字可说的别硬塞编号；
    持有时第一条必须结合成本与盈亏；其中一条必须讲大盘；其中一条必须讲位置历史；
    事实表里有【量化引擎】时，其中一条说明它与本站的关系（不一致就并列，不合并）；
    最多 4 条", "..."],
  "observations": ["接下来观察什么，最多 3 条，用大白话，每条带一个 K 编号的价位或阈值", "..."],
  "glossary": { "术语原词": "一句大白话解释，别用术语解释术语；键最多六个字，最多 6 条" },
  "caveat": "未覆盖哪些数据，一句话"
}`;

/**
 * 拼用户消息：事实表 + 输出要求。
 *
 * 事实表整段喂进去，不做裁剪 —— 裁剪会让模型引用到「表里没有但好像该有」的编号。
 *
 * @param {string} factsText lib\facts.js 渲染的整段文本
 * @returns {string}
 */
export function buildPrompt(factsText) {
  return [
    '【事实表】',
    factsText,
    '',
    '请按下面的 JSON 结构输出解读，只输出 JSON：',
    OUTPUT_SHAPE,
  ].join('\n');
}

/**
 * 事实表里出现过的全部编号。
 *
 * 校验模型引用的编号时必须用这个集合：模型会编出 `S.lo30` 这种「格式对、表里没有」的编号，
 * 只校验格式是拦不住的。
 *
 * @param {object} A collectAnalysis 的 data
 * @returns {Set<string>}
 */
export function allowedIds(A) {
  const ids = new Set();
  for (const x of A.levels?.items ?? []) if (x?.id) ids.add(x.id);
  // 关键价位（均线、加仓触发价、止损止盈、上证均线）：用户点名的「这个成本多少」「信号是什么」
  // 都要靠这组编号才能在正文里落成具体数字
  for (const k of A.keys ?? []) if (k?.id) ids.add(k.id);
  for (const r of A.rows ?? []) if (r?.id) ids.add(r.id);
  for (const b of A.baselines ?? []) if (b?.id) ids.add(b.id);
  // 四条件与形态键也允许被提到：它们是人话里最常见的指代
  for (const b of A.plan?.addWhy ?? []) ids.add(b);
  // 位置历史：用户问的就是「同样在最低价之后 1/2/3/4 周分别什么行情」，
  // 不给这组编号，模型只能含糊说「历史上不一定」，等于没回答
  for (const r of A.pos?.rows ?? []) if (r?.id) ids.add(r.id);
  // 「当时大盘什么情况」那几格：模型要能指代「大盘也弱的那一档」才说得清可比性
  for (const r of A.regime?.rows ?? []) if (r?.id) ids.add(r.id);
  // 持有期那几格：hold 那一问要能说清「拿多久、路上要扛多深」，没有编号就只能含糊说「长期」
  for (const r of A.holding?.rows ?? []) if (r?.id) ids.add(r.id);
  // 量化引擎那几个数字：它是另一套口径，模型要能引用但必须标清来源
  if (A.quant) for (const k of ['Q.rsi14', 'Q.ret20', 'Q.hit', 'Q.trades', 'Q.win']) ids.add(k);
  // 持仓编号：用户问「结合我的持仓」，模型就得能指代成本、份额、浮盈 ——
  // 不给这些编号，它只能写「你的成本」而说不出具体数字，等于没结合。
  if (A.position) {
    for (const id of ['P.cost', 'P.shares', 'P.floatPct', 'P.floatAmt', 'P.todayPnl', 'P.prevClose']) ids.add(id);
  }
  // 大盘编号：没有它们，「大盘也在跌」这句话就只能空口说，说不出跌多少、在什么位置
  if (A.mkt) for (const id of ['MKT.chg', 'MKT.pos60', 'MKT.rs20']) ids.add(id);
  // 今日投资那几节：估值 / 机构预期 / 资金筹码 / 公告。
  // 只在真的取到对应数据时才放行编号 —— 放一批「事实表里不存在的编号」进白名单，
  // 等于给模型开了引用空气的口子。
  const iv = A.iv;
  if (iv) {
    if (iv.valuation) for (const id of ['IV.pe', 'IV.pb', 'IV.mcap']) ids.add(id);
    if (iv.reports?.latest) for (const id of ['IV.rn', 'IV.target', 'IV.rating', 'IV.latest', 'IV.eps', 'IV.fwd', 'IV.title']) ids.add(id);
    if (iv.flow) for (const id of ['IV.flow', 'IV.ctrl']) ids.add(id);
    if (iv.holders) ids.add('IV.holder');
    if (iv.announcements) {
      ids.add('IV.risk');
      if (iv.announcements.risks?.length) ids.add('IV.an');
    }
    // 特别处理与公司属性：ST 是一票否决门，命中与不命中都要能引用
    if (iv.notices) {
      ids.add('IV.st');
      if (iv.basic?.business) ids.add('IV.biz');
    }
    if (iv.holders && Number.isFinite(iv.basic?.sharesFloat)) ids.add('IV.avgHold');
    // 财务体检：只放行真的拼出来的那几行 —— 事实表没有的编号不能进白名单，
    // 否则模型可以「引用」一个根本不存在的数字
    if (iv.fin) {
      if (iv.fin.tables?.income) { ids.add('FIN.rev'); ids.add('FIN.net'); }
      if (iv.fin.tables?.singleQuarter) ids.add('FIN.q2');
      // 原始三项现金流与判定里的 `FIN.cfo` 是两个编号：后者带解释（「两头都在失血」），
      // 前者只是三个数字。同名会让正文引到两种不同的说法。
      if (iv.fin.tables?.cash) ids.add('FIN.cashflow');
      if (Number.isFinite(iv.fin.tables?.cash?.cashBegin)) ids.add('FIN.cash');
      if (Number.isFinite(iv.fin.strength?.zScore)) ids.add('FIN.riskScore');
      if ([iv.fin.profit?.score, iv.fin.growth?.score, iv.fin.strength?.score].some((x) => Number.isFinite(x))) {
        ids.add('FIN.score');
      }
      for (const v of iv.verdicts ?? []) ids.add(`FIN.${v.key}`);
    }
    if (iv.inst) {
      ids.add('IR.date');
      if (iv.inst.instNames?.length) ids.add('IR.inst');
      if (iv.inst.content) ids.add('IR.content');
    }
    // 「能不能买·财务层」：结论与每一条硬伤都是一个编号，buy 那问要能引用它们
    if (iv.buyGate) {
      ids.add('BUY.verdict');
      if (iv.buyGate.hard >= 2) ids.add('BUY.count');
      for (const h of iv.buyGate.hits ?? []) ids.add(h.id);
    }
  }
  // 「该不该卖·财务层」：它挂在 A 上而不是 A.iv 上 —— 里面含「有没有持仓」这个用户维度的信息，
  // 不能跟着快照走（同一份快照会被不同持仓的用户复用）
  const sg = A.sellGate;
  if (sg?.applicable) {
    ids.add('SELL.verdict');
    if (sg.hard >= 2) ids.add('SELL.count');
    for (const h of sg.hits ?? []) ids.add(h.id);
  }
  return ids;
}

/**
 * 术语 → 大白话。
 *
 * 为什么程序也要有一份：提示词要求模型自己解释术语，但这件事只有「模型照做」时才成立。
 * 用户反馈「术语还是太多，对小白不友好」就是模型没照做的样子 ——
 * 于是这里再兜一层：模型正文里出现的术语，如果它没在 glossary 里解释，就用这份填上。
 * 这些解释是程序写的固定文本，不含数字，所以不会突破「不许出现裸数字」那条闸。
 */
export const TERMS = {
  '均线': '把最近若干天的收盘价平均出来的线，可以理解成这段时间买入者的平均成本',
  'MA': '移动平均线，最近若干天收盘价的平均值连成的线',
  'ATR': '这只票一天通常能波动多少钱，用来衡量风险大小',
  '量比': '今天的成交量和最近几天平均相比；大于一说明买卖比平时活跃',
  '缩量': '买卖的人比平时少，说明关注这只票的人不多',
  '放量': '买卖的人比平时多，说明有大笔资金在进或出',
  '盈亏比': '赚的空间是亏的空间的几倍；太小说明这笔不划算',
  '空头排列': '短期价格走在长期价格下面、一路往下，说明卖方占上风',
  '多头排列': '短期价格走在长期价格上面、一路往上，说明买方占上风',
  '回踩': '涨上去之后又跌回某个价位附近',
  '支撑': '跌到这个价位附近容易有人买，价格常在这里停一下',
  '压力': '涨到这个价位附近容易有人卖，价格常在这里卡一下',
  '止损': '提前定好的认亏离场价位',
  '止盈': '提前定好的卖出落袋价位',
  '胜率': '历史上出现同样形态之后，上涨的次数占比',
  '正边缘': '历史上出现同样情形后，上涨的比例明显比随便哪天买要高',
  '负边缘': '历史上出现同样情形后，上涨的比例明显比随便哪天买要低',
  '无信号': '历史数据里看不出偏向，涨跌和随便哪天差不多',
  '样本不足': '历史上出现同样情形的次数太少，结论不敢当真',
  '浮亏': '现在卖出会比买入时亏一笔钱',
  '浮盈': '现在卖出会比买入时赚一笔钱',
  '基准': '随便挑一天买入也上涨的比例，用来对比形态到底有没有优势',
  '样本': '历史上出现同样情况的次数；次数越少，结论越不可靠',
  '形态': '价格和成交量走出来的一种固定样子',
  '加仓位': '如果还要买，按纪律该动手的价位',
  '移动止盈': '赚着的时候把止盈线跟着抬高，跌破就先减一部分',
  '测距': '用这只票平时的波动幅度去量一段空间有多远',
  // 基本面那一节会带来的词：不解释的话，五问的答案会变成一串术语
  '市盈率': '股价相当于公司一年赚的钱的多少倍，倍数是市场愿意为这份盈利付的价钱',
  '市净率': '股价相当于公司每股净资产的多少倍',
  '扣非': '把卖资产、补贴这类一次性的收益剔掉，只看主业赚的钱',
  '分位': '把过去几年的数值从小到大排队，现在这个数排在第几个位置',
  '目标价': '研究机构认为未来能到的价格，是那家机构的判断，不是保证',
  '评级': '研究机构给的推荐等级，各家标准不一样，不能直接相加',
  '研报': '证券公司研究部门出的分析报告',
  '主力资金': '单笔金额大的那些成交，通常被当成大资金的动向',
  '控盘比例': '大单成交占总成交的比例，比例高说明筹码集中在少数人手里',
  '股东户数': '有多少个账户持有这只票，户数变少说明筹码在向少数人集中',
  '股息率': '一年分红相对股价的比例',
  '前瞻市盈率': '用未来几年的盈利预测倒算出来的市盈率，预测错了这个数也跟着错',
  '解禁': '原本不能卖的股份到了可以卖的日子，可能带来抛压',
};

/** 术语在正文里出现但没被解释时，最多补这么多条 */
const GLOSSARY_MAX = 6;

/**
 * 从正文里找出「模型提了但没解释」的术语，用程序写的解释补进 glossary。
 *
 * @param {{summary?: string|null, why?: string[], observations?: string[], glossary?: Record<string,string>}} narration
 * @returns {Record<string,string>} 补全后的 glossary
 */
export function explainTerms(narration, max = GLOSSARY_MAX) {
  const out = {};
  const given = narration?.glossary ?? {};
  const body = [
    narration?.summary ?? '',
    ...(narration?.why ?? []),
    ...(narration?.observations ?? []),
    // 五问的答案也是最容易被术语塞满的地方（「前瞻市盈率」「控盘比例」都出在这里），
    // 不并进 body 就会出现「正文解释了、五问里没解释」
    ...(narration?.advice ?? []).map((a) => a?.text ?? ''),
  ].join(' ');
  for (const [k, v] of Object.entries(given)) {
    if (Object.keys(out).length >= max) break;
    // 只留正文里真的出现过的词：模型常顺手解释「ATR 通道」这类它根本没写进正文的说法，
    // 用户读到一条「解释一个没出现过的词」，观感就是「又在堆术语」
    if (body.includes(k)) out[k] = v;
  }
  for (const [term, plain] of Object.entries(TERMS)) {
    if (Object.keys(out).length >= max) break;
    // 已经解释过（键名就是这个词，或解释里已经提到）就不重复
    if (body.includes(term) && !(term in out)) out[term] = plain;
  }
  return out;
}

/** 中文数字：人话里写「一天」比写「1天」自然，而编号替换出来的文本是给人读的 */
const ZH = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
// 均线周期就这几个，全列出来比实现一套通用中文数字转换划算
const ZH_BIG = { 20: '二十', 30: '三十', 60: '六十', 120: '一百二十', 250: '二百五十' };
const zhNum = (n) => (Number.isInteger(n) && n >= 0 && n <= 10 ? ZH[n] : (ZH_BIG[n] ?? String(n)));

/**
 * 持有期的人话：用户问的是「第二天、一周、两周、三周、四周」，
 * 统计表里写的是 1/5/10/15/20 个交易日 —— 换个说法，两边指的是同一件事。
 * 只有 5 的整数倍才换成周，其他天数直说「几个交易日」，不硬凑。
 */
function posHorizonText(h) {
  if (h === 1) return '第二天';
  if (h > 0 && h % 5 === 0) return `${zhNum(h / 5)}周（${zhNum(h)}个交易日）`;
  return `${zhNum(h)}个交易日`;
}

/**
 * 位置表里的 note 是写给程序看的（`MA20`、`1 倍 ATR 通道`、`20 期最低`）。
 *
 * 这些串会被原样塞进模型文本的括号里，于是「术语气质」从缺口漏回界面 ——
 * 实测一句「现价上方最近的压力是 8.38 元（MA20）」里 MA20 就是这么来的。
 * 翻译只做这一个方向：note 是程序生成的固定几种，认不出就原样保留。
 */
function plainNote(note) {
  const n = String(note ?? '').trim();
  if (!n) return '';
  const ma = /^MA(\d+)$/.exec(n);
  if (ma) return `${zhNum(Number(ma[1]))}个交易日的平均成本`;
  const lo = /^(\d+)\s*期最低$/.exec(n);
  if (lo) return `近${zhNum(Number(lo[1]))}个交易日的最低价`;
  const hi = /^(\d+)\s*期最高$/.exec(n);
  if (hi) return `近${zhNum(Number(hi[1]))}个交易日的最高价`;
  const atr = /^(\d+)\s*倍\s*ATR\s*通道$/.exec(n);
  if (atr) return `一天平均波动幅度的${zhNum(Number(atr[1]))}倍位置`;
  if (n.startsWith('成交密集带')) return '多数成交发生在这里';
  // 成本价那一格括号里再写「你的成本」会变成「买入成本（8.545 元（你的成本））」两层括号
  if (n === '你的成本') return '';
  return n;
}

/**
 * 形态名也可能带术语：C3 的名字就叫「跌破 MA20」。
 *
 * 这里只在「换给人读的文本」时改写，不改 baserates 里的名字 ——
 * 那个名字同时用于事实表与工具输出，改了会让测试快照与 agent 的既有输出一起漂移。
 */
function condPlain(cond) {
  return condName(cond).replace(/\s*MA(\d+)/g, (_, n) => `${zhNum(Number(n))}天平均成本线`);
}

/**
 * 编号 -> 人话（含它代表的数值）。
 *
 * 用户看到 `C1.1d`、`S.lo20` 这种代码时的反应是「这什么东西」。
 * 编号对模型是必要的护栏（不许自己写数字），但对人不该原样露出，
 * 所以返回给界面之前在这里换掉：数值仍然只来自事实表，位置由程序指定。
 *
 * @param {object} A collectAnalysis 的 data
 * @returns {Map<string,string>}
 */
export function idLabels(A) {
  const m = new Map();
  const price = (v) => (Number.isFinite(v) ? String(Number(v.toFixed(3))) : '—');
  for (const x of A.levels?.items ?? []) {
    if (!x?.id) continue;
    // 成本用配置里的原始值（8.545），不用位置表里已四舍五入到两位的 round2 结果，
    // 否则同一份解读里成本一会儿 8.55 一会儿 8.54
    const p = x.personal && Number.isFinite(A.position?.cost) ? A.position.cost : x.price;
    const note = plainNote(x.note);
    // 用「·」而不是括号：模型常把编号再包进自己的括号，两层括号会变成「（0.87 元（最低价））」
    m.set(x.id, `${price(p)} 元${note ? ` · ${note}` : ''}`);
  }
  // 关键价位：标签写成「数值 + 单位 · 这是什么」，接在「现价在 K.ma20 下方」这种句式里
  // 读出来就是「现价在 9.42 元 · 二十日均价（日线） 下方」
  for (const k of A.keys ?? []) {
    if (!k?.id) continue;
    m.set(k.id, `${price(k.price)} ${k.unit ?? '元'} · ${k.label}`);
  }
  for (const r of A.rows ?? []) {
    if (!r?.id) continue;
    const unit = r.period === 'week' ? '周' : '天';
    // 只留「形态名 + 口径」，判定与样本量都不放：模型自己就会说「判定偏弱」，
    // 标签再带一遍会读成「判定偏弱（判为历史上偏弱）」。判定本身在事实表的判定列里，
    // 界面上还有形态频率表，不靠这句话传达。
    m.set(r.id, `「${condPlain(r.cond)}」这种形态（看${zhNum(r.horizon)}${unit}）`);
  }
  for (const b of A.baselines ?? []) {
    if (!b?.id) continue;
    const unit = b.period === 'week' ? '周' : '天';
    m.set(b.id, `随便挑一天，看${zhNum(b.horizon)}${unit}的基准`);
  }
  // 位置历史的编号要能直接接在「历史上同样处在低位之后，……」这种句式后面，
  // 所以标签只写「看多久 + 关键数字」，观测对象由模型的前半句交代 ——
  // 之前把「历史上同样在最低一带之后」也写进标签，正文就出现同一句被说两遍。
  // 持有期用周来说：用户问的是「第二天 / 一周 / 两周 / 三周 / 四周」，
  // 表格里写「五个交易日」，人话那一层写「一周」，两边对得上才不会被当成两件事。
  for (const r of A.pos?.rows ?? []) {
    if (!r?.id) continue;
    const up = Number.isFinite(r.upPct) ? `${Math.round(r.upPct)}%` : '—';
    const avg = Number.isFinite(r.avg) ? `${r.avg > 0 ? '+' : ''}${r.avg.toFixed(2)}%` : '—';
    // 编号只补「看多久 + 数字」之外的空白，持有期由正文自己说（第二天/一周/…），
    // 标签里再写一遍会变成「第二天（看第二天，上涨的比例…）」这种自我复读
    m.set(r.id, `上涨的比例 ${up}（样本 ${r.n} 次，平均涨跌 ${avg}）`);
  }
  // 当时大盘那几格：标签说明「历史上大盘也弱/不弱的那一档」，数字与位置历史同一套写法
  for (const r of A.regime?.rows ?? []) {
    if (!r?.id) continue;
    const up = Number.isFinite(r.upPct) ? `${Math.round(r.upPct)}%` : '—';
    const avg = Number.isFinite(r.avg) ? `${r.avg > 0 ? '+' : ''}${r.avg.toFixed(2)}%` : '—';
    m.set(r.id, `当时大盘${r.weak ? '也在弱势档' : '不算弱'}的那一档，上涨的比例 ${up}（样本 ${r.n} 次，平均涨跌 ${avg}）`);
  }
  // 持有期那几格：标签里必须同时出现「终点」与「路上」，否则模型只念其中一个，
  // 用户就只看到「历史上涨的占一半」这种没有信息量的话
  for (const r of A.holding?.rows ?? []) {
    if (!r?.id) continue;
    const pct = (v) => (Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(1)}%` : '—');
    const span = r.horizon === 60 ? '拿约三个月' : `拿 ${r.horizon} 个交易日`;
    m.set(r.id, `${span}：历史上上涨的比例 ${Number.isFinite(r.upPct) ? Math.round(r.upPct) : '—'}%（样本 ${r.n} 次）、`
      + `终点中位 ${pct(r.median)}，但路上中位要扛 ${pct(r.ddMedian)} 的回撤，最差的一成要扛 ${pct(r.ddWorstDecile)}`);
  }
  // 量化引擎：标签必须带「另一个引擎」这层身份，否则读起来像本站自己的判断
  if (A.quant) {
    const q = A.quant;
    const num = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '—');
    m.set('Q.rsi14', `RSI14 ${num(q.rsi14)}（另一个引擎的强弱刻度）`);
    if (Number.isFinite(q.ret20)) m.set('Q.ret20', `那个引擎算的近二十日涨跌 ${q.ret20 > 0 ? '+' : ''}${q.ret20.toFixed(2)}%`);
    m.set('Q.hit', `那个引擎今天命中 ${q.hits.length} 个策略（共 ${q.total} 个）`);
    const bt = q.bt ?? {};
    if (Number.isFinite(bt.trades)) m.set('Q.trades', `那个引擎回测里交易 ${bt.trades} 次`);
    m.set('Q.win', Number.isFinite(bt.winRate) && Number.isFinite(bt.trades) && bt.trades > 0
      ? `那个引擎回测胜率 ${Math.round(bt.winRate)}%`
      : '那个引擎回测没有交易，胜率无从计算');
  }
  const P = A.position ?? null;
  if (P) {
    // P.cost 已经在位置表那一步处理（用户成本是位置表里的一格）
    if (Number.isFinite(P.shares)) m.set('P.shares', `${P.shares} 股`);
    if (Number.isFinite(A.floatPct)) m.set('P.floatPct', `浮动盈亏 ${A.floatPct > 0 ? '+' : ''}${A.floatPct.toFixed(2)}%`);
    if (Number.isFinite(P.floatAmt)) m.set('P.floatAmt', `浮动金额 ${P.floatAmt > 0 ? '+' : ''}${P.floatAmt.toFixed(2)} 元`);
    if (Number.isFinite(P.todayPnl)) m.set('P.todayPnl', `今天这笔 ${P.todayPnl > 0 ? '+' : ''}${P.todayPnl.toFixed(2)} 元`);
    if (Number.isFinite(P.prevClose)) m.set('P.prevClose', `昨收 ${price(P.prevClose)} 元`);
  }
  // 大盘编号：模型引用「大盘也在低位」时需要能带上指数位置与当日涨跌
  const mk = A.mkt ?? null;
  if (mk) {
    if (Number.isFinite(mk.chgPct)) m.set('MKT.chg', `上证指数当天 ${mk.chgPct > 0 ? '+' : ''}${mk.chgPct.toFixed(2)}%`);
    if (Number.isFinite(mk.pos60)) m.set('MKT.pos60', `上证指数在近六十日区间的 ${mk.pos60.toFixed(1)}% 位置`);
    if (Number.isFinite(mk.rs20)) {
      m.set('MKT.rs20', `近二十个交易日本票${mk.rs20 >= 0 ? '跑赢' : '跑输'}上证指数 ${Math.abs(mk.rs20).toFixed(2)} 个百分点`);
    }
  }
  // 今日投资：标签必须自带「这是谁的数据/谁的预期」。研报目标价尤其关键 ——
  // 不写「别人给的」，模型那句「目标价八十元」会被读成本站的预测。
  const iv = A.iv ?? null;
  if (iv) {
    const p2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : '—');
    const v = iv.valuation;
    if (v) {
      if (Number.isFinite(v.pe)) {
        m.set('IV.pe', `市盈率 ${p2(v.pe)}${Number.isFinite(v.pePct) ? `，处在最近几年的 ${Math.round(v.pePct)}% 分位` : ''}`
          + `${Number.isFinite(v.peDeducted) ? `，扣掉非经常性损益后的市盈率 ${p2(v.peDeducted)}` : ''}`);
      }
      if (Number.isFinite(v.pb)) {
        m.set('IV.pb', `市净率 ${p2(v.pb)}${Number.isFinite(v.pbPct) ? `，处在最近几年的 ${Math.round(v.pbPct)}% 分位` : ''}`);
      }
      if (Number.isFinite(v.mcap)) m.set('IV.mcap', `总市值 ${(v.mcap / 1e8).toFixed(2)} 亿元`);
    }
    const r = iv.reports;
    if (r?.latest) {
      m.set('IV.rn', `最近取了 ${r.n} 篇研报，来自 ${r.institutions} 家机构`);
      if (Number.isFinite(r.targetMedian)) {
        m.set('IV.target', `这些研报给的目标价中位数 ${p2(r.targetMedian)} 元`
          + `${Number.isFinite(r.targetMedianRecent) ? `，最近五篇的中位数 ${p2(r.targetMedianRecent)} 元` : ''}`);
      }
      const top = Object.entries(r.ratings ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 2)
        .map(([k, n]) => `${k} ${n} 家`).join('、');
      m.set('IV.rating', `评级分布是 ${top || '无'}（各家口径不统一）`);
      m.set('IV.latest', `最新一篇是 ${r.latest.date} ${r.latest.institution ?? '某机构'}给的「${r.latest.rating ?? '未标'}」，`
        + `目标价 ${p2(r.latest.target)} 元${Number.isFinite(r.latest.targetPrev) ? `，上一次还给到 ${p2(r.latest.targetPrev)} 元` : ''}`);
      if (Number.isFinite(r.latest.epsT1)) {
        m.set('IV.eps', `对明年的每股收益预测是 ${r.latest.epsT1.toFixed(2)} 元`
          + `${Number.isFinite(r.latest.epsCutPct) ? `，比上一次的预测${r.latest.epsCutPct > 0 ? '上调' : '下修'}了 ${Math.abs(r.latest.epsCutPct).toFixed(1)}%` : ''}`);
      }
      const fwd = [['明年', r.latest.peFwdT1], ['后年', r.latest.peFwdT2], ['第三年', r.latest.peFwdT3]]
        .filter(([, x]) => Number.isFinite(x)).map(([k, x]) => `${k} ${p2(x)} 倍`);
      if (fwd.length) m.set('IV.fwd', `按这些预测算的前瞻市盈率是 ${fwd.join('、')}`);
      if (r.latest.title) m.set('IV.title', `最新研报的标题是「${r.latest.title}」`);
    }
    const fl = iv.flow;
    if (fl) {
      const yi = (x) => (Number.isFinite(x) ? `${x < 0 ? '净流出' : '净流入'} ${Math.abs(x / 10000).toFixed(2)} 亿元` : '—');
      // 标签不以「主力资金」开头：正文里模型几乎总会先写一句「主力资金在往外走」，
      // 标签再重复一遍就成了「…主力资金一直在往外走 主力资金当天…」
      m.set('IV.flow', `当天 ${yi(fl.main1)}，近五天 ${yi(fl.main5)}，近二十天 ${yi(fl.main20)}`);
      if (Number.isFinite(fl.control)) m.set('IV.ctrl', `控盘比例 ${fl.control.toFixed(2)}（那个数据源的口径，按大单成交占比算）`);
    }
    const h = iv.holders;
    if (h) {
      m.set('IV.holder', `股东户数 ${h.count} 户（截至 ${h.endDate ?? '—'}）`
        + `${Number.isFinite(h.chgPct) ? `，比上一期${h.chgPct < 0 ? '减少' : '增加'} ${Math.abs(h.chgPct).toFixed(2)}%` : ''}`);
      const sf = iv.basic?.sharesFloat;
      if (Number.isFinite(sf) && h.count > 0) {
        m.set('IV.avgHold', `平均每户持有流通股 ${Math.round(sf / h.count)} 股`
          + '（用股数而不是金额：金额会跟着股价涨，分不清是筹码集中了还是股价涨了）');
      }
    }
    const nt = iv.notices;
    if (nt) {
      m.set('IV.st', nt.hit
        ? `命中风险警示（特别处理状态 ${nt.st ?? '—'}，最近变动 ${nt.lastChange ?? '—'}「${nt.reason ?? '—'}」）`
        : `没有 ST 或退市风险（特别处理状态 ${nt.st ?? '—'}，正常上市）`);
      if (iv.basic?.business) {
        m.set('IV.biz', `${iv.basic.name ?? ''}做的是：${iv.basic.business}`
          + `${iv.basic.sizeType ? `（${iv.basic.sizeType}、${iv.basic.style ?? '—'}）` : ''}`);
      }
    }
    // ---- 财务体检与调研：标签只搬事实表里已有的数字，不重算
    const fin = iv.fin;
    if (fin) {
      const yi = (x) => (Number.isFinite(x) ? `${(x / 1e8).toFixed(2)} 亿元` : '—');
      const inc = fin.tables?.income;
      const cfl = fin.tables?.cash;
      if (inc) {
        const g = fin.growth ?? {};
        m.set('FIN.rev', `营业收入 ${yi(inc.revenue)}`
          + `${Number.isFinite(g.revGrowth) ? `，总收入增速 ${g.revGrowth.toFixed(2)}%` : ''}`);
        m.set('FIN.net', `净利润 ${yi(inc.netProfit)}，归属于母公司 ${yi(inc.netProfitParent)}`);
      }
      if (fin.tables?.singleQuarter) {
        const q = fin.tables.singleQuarter;
        m.set('FIN.q2', `最近一个单季营业收入 ${yi(q.revenue)}、净利润 ${yi(q.netProfit)}`
          + '（这是用本报告期累计减去上一期累计算出来的单季数，不是公司单独披露的）');
      }
      if (cfl) {
        m.set('FIN.cashflow', `经营现金流 ${yi(cfl.cfo)}、投资 ${yi(cfl.cfi)}、筹资 ${yi(cfl.cff)}`);
        if (Number.isFinite(cfl.cashBegin) && Number.isFinite(cfl.cashEnd)) {
          m.set('FIN.cash', `账面现金从 ${yi(cfl.cashBegin)} 变成 ${yi(cfl.cashEnd)}`);
        }
      }
      const s = fin.strength;
      if (s && Number.isFinite(s.zScore)) {
        m.set('FIN.riskScore', `破产风险分数 ${s.zScore.toFixed(2)}（低于一点八一属高风险区）`
          + `${Number.isFinite(s.fScore) ? `，基本面趋势分数 ${s.fScore}` : ''}`);
      }
      const scores = [fin.profit?.score, fin.growth?.score, s?.score].filter((x) => Number.isFinite(x));
      if (scores.length) {
        m.set('FIN.score', `同行里的相对位置打分：盈利 ${p2(fin.profit?.score)}、成长 ${p2(fin.growth?.score)}、财务实力 ${p2(s?.score)}（满分一百）`);
      }
      // 每个判定一条：事实表里 FIN.<key> 的说法就是给人读的那句，这里原样搬
      for (const v of iv.verdicts ?? []) m.set(`FIN.${v.key}`, v.text);
    }
    if (iv.inst) {
      const x = iv.inst;
      m.set('IR.date', `最近一次机构调研是 ${x.date ?? '—'}`
        + `${Number.isFinite(x.instCount) ? `，${x.instCount} 家机构到场` : ''}`);
      if (x.instNames?.length) m.set('IR.inst', `到场的机构包括 ${x.instNames.slice(0, 6).join('、')} 等`);
      if (x.content) {
        m.set('IR.content', `公司在调研中的原话是「${x.content.slice(0, 120)}……」`
          + '（这是公司自己的说法，不是我们的判断）');
      }
    }
    // 财务层的买点判定：标签写清「这是报表层的结论」，别让它被读成价格预测
    const bg = iv.buyGate;
    if (bg) {
      m.set('BUY.verdict', `按报表这一层的结论是「${bg.verdict}」`
        + `${bg.hits.length ? `，因为${bg.hits.map((h) => h.text.split('，')[0]).join('；')}` : ''}`);
      for (const h of bg.hits ?? []) m.set(h.id, h.text);
      if (bg.hard >= 2) m.set('BUY.count', `命中了 ${bg.hard} 条报表硬伤`);
    }
    const a = iv.announcements;
    if (a) {
      m.set('IV.risk', a.risks?.length
        ? `最近公告里有 ${a.risks.length} 条属于解禁、减持、处罚这类风险类型`
        : `最近 ${a.n} 条公告里没有解禁、减持、立案这类风险类型`);
      if (a.risks?.length) m.set('IV.an', `其中一条是 ${a.risks[0].date} 的「${a.risks[0].title}」`);
    }
  }
  // 卖点：挂在 A 上（含「有没有持仓」这个用户维度），不在 iv 里面
  const sg = A.sellGate;
  if (sg?.applicable) {
    m.set('SELL.verdict', `按「公司是否在变坏」这一层，结论是「${sg.verdict}」`
      + `${sg.hits.length ? `，因为${sg.hits.map((h) => h.text.split('，')[0]).join('；')}` : ''}`);
    for (const h of sg.hits ?? []) m.set(h.id, h.text);
    if (sg.hard >= 2) m.set('SELL.count', `命中了 ${sg.hard} 条基本面恶化的证据`);
  }
  return m;
}

/**
 * 把程序词汇换成大白话。
 *
 * 「正边缘 / 负边缘 / 形态边缘 / 样本不足」是程序与事实表里的固定词，
 * 模型会原样搬进正文，用户读到的就是「判定是负边缘」这种半截术语。
 * 判定词本身不能改（事实表、工具输出、界面徽标都用它），所以只在给人读的这一层换。
 *
 * 顺序放在 humanize 之后：编号换出来的标签里也带「判为负边缘」。
 */
export function plainWords(text) {
  if (typeof text !== 'string') return text;
  return text
    .replace(/形态边缘/g, '形态上的历史优势')
    .replace(/负边缘/g, '历史上偏弱')
    .replace(/正边缘/g, '历史上偏强')
    .replace(/无信号/g, '看不出偏向')
    .replace(/样本不足/g, '样本太少');
}

/**
 * 把模型文本里的编号换成「数值 + 它是什么」。
 *
 * 为什么不在校验前做：校验要求「文本里不许有裸数字」，而替换后的文本一定含数字。
 * 顺序错了两件事会互相打架 —— 先校验（此时只有编号），再替换（此时只有程序给的数字）。
 *
 * @param {string} text
 * @param {Map<string,string>} labels
 */
export function humanize(text, labels) {
  // labels 可能没传（工具侧只要文本、不需要替换）：这里必须容错，
  // 否则一个可选参数会让整次调用落进 catch 被当成模型返回错误（LLM_ERROR）
  if (typeof text !== 'string' || !labels || labels.size === 0) return text;
  return text.replace(ID_RE, (id) => labels.get(id) ?? id);
}

/**
 * 校验一段自由文本。
 *
 * 数字检查必须先摘掉编号，否则规则自相矛盾：编号本身就带数字（`R.ma20`、`C2.1d`、`S.atr1`），
 * 而规则又要求「引用数值就写编号」。实测按裸文本查一遍，六条理由里有四条是被自己的编号误杀。
 * 指标名 `MA20`、`ATR14` 同理 —— 它们是名字不是数值。
 *
 * @param {unknown} text 模型写的文本
 * @param {Set<string>} ids 事实表里的合法编号
 * @returns {{ok: boolean, badIds: string[], hasDigits: boolean}}
 */
export function checkText(text, ids) {
  const s = typeof text === 'string' ? text : '';
  const found = s.match(ID_RE) ?? [];
  const badIds = found.filter((id) => !ids.has(id));
  const bare = s.replace(ID_RE, ' ').replace(/\b(?:MA|ATR|VOL)\d+\b/gi, ' ');
  return { ok: badIds.length === 0 && !DIGIT_RE.test(bare), badIds, hasDigits: DIGIT_RE.test(bare) };
}

/**
 * 校验并裁剪模型输出。
 *
 * 六条规则（设计 §7）在这里落地：
 * ① 入参里的 program 一律不读，调用方用服务端那份；
 * ② 编号必须在事实表里，不存在的整条丢弃；
 * ③ 自由文本含阿拉伯数字 → 打标，界面上降级显示；
 * ④ 空对象不算成功，返回 null 让界面显示「生成失败，可重试」；
 * ⑤ 字段类型不对（比如 why 给了字符串）按空处理，不把脏数据往界面传；
 * ⑥ 任何一条都不过 → 其余字段照常保留。宁可少显示一条理由，也不要整块消失。
 *
 * @param {string|object} raw 模型原文
 * @param {Set<string>} ids 合法编号
 * @param {{buyGate?:string}} [opts] `buyGate` 是代码算出的财务层结论；给了就压 buy 的上限
 * @returns {{narration: object|null, dropped: number, uncheckedNumbers: boolean, parseError: boolean, downgraded: number}}
 */
export function validateNarration(raw, ids, opts = {}) {
  let obj = raw;
  let parseError = false;
  if (typeof raw === 'string') {
    try {
      // 模型偶尔会带 ```json 围栏，先剥掉再解析，不要因为围栏就判整次失败
      obj = JSON.parse(raw.replace(/^\s*```(?:json)?\s*/i, '').replace(/```\s*$/, ''));
    } catch {
      return { narration: null, dropped: 0, uncheckedNumbers: false, parseError: true, downgraded: 0 };
    }
  }
  if (!obj || typeof obj !== 'object') {
    return { narration: null, dropped: 0, uncheckedNumbers: false, parseError: true, downgraded: 0 };
  }

  let dropped = 0;
  let uncheckedNumbers = false;
  const keep = (v) => {
    // 非字符串一律不认：模型漏字段时会给出 undefined，早期实现 String(undefined)
    // 得到字面量 "undefined"，界面上就显示成一屏 "undefined"
    if (typeof v !== 'string') { dropped += 1; return null; }
    const r = checkText(v, ids);
    if (r.hasDigits) uncheckedNumbers = true;
    if (!r.ok) {
      dropped += 1;
      return null;
    }
    return v;
  };

  const summary = keep(obj.summary);
  const why = Array.isArray(obj.why) ? obj.why.map(keep).filter(Boolean) : [];
  const observations = Array.isArray(obj.observations) ? obj.observations.map(keep).filter(Boolean) : [];
  const caveat = keep(obj.caveat);

  // 五问：固定的五个位置，缺一个就是没答完。
  // 为什么用固定键而不是让模型自由发挥：用户要的是「像基金经理那样一条条答」，
  // 自由发挥时它总会漏掉最不好答的那问（通常是「该卖还是该拿」）。
  // 答不上来也要占位 —— 「数据不够，这问没法答」是一个有效答案，凭空省掉不是。
  const advice = [];
  let downgraded = 0;
  // 卖点单独计数：界面上的两条脚注要各说各的「被下调」，混用一个数会把
  // 「买点被压」说成「公司层面被压」，读起来像是同一件事
  let downgradedSell = 0;
  /**
   * 乐观程度：可以 > 等一下 > 不行。buy 的结论不许比代码算的财务层更乐观。
   *
   * 为什么要压：财务层的判定是可判定的（有门槛、有实测值），而模型看到「43 家机构调研」
   * 「毛利率同行第一」这类材料时很容易写「可以买」。两边打架时以代码为准 ——
   * 这与整个项目「所有判定由代码给出」的口径一致。
   */
  const RANK = { 可以: 0, 等一下: 1, 不行: 2 };
  /** 卖点的乐观程度：继续拿 > 分批减 > 该卖 */
  const RANK_SELL = { 继续拿: 0, 分批减: 1, 该卖: 2 };
  const gate = opts.buyGate;
  const sgate = opts.sellGate;
  if (Array.isArray(obj.advice)) {
    for (const item of obj.advice) {
      const q = String(item?.q ?? '').toLowerCase();
      if (!ADVICE_Q.has(q)) { dropped += 1; continue; }
      if (advice.some((x) => x.q === q)) { dropped += 1; continue; }
      const text = keep(item?.text);
      // verdict 是固定词表里的一个词，不含数字，所以不走 checkText；
      // 给了词表外的值就退回该问的兜底词，不猜它想说哪个
      const allow = ADVICE_VERDICT[q] ?? [];
      let verdict = allow.includes(item?.verdict) ? item.verdict : allow[allow.length - 1];
      if (!text) { dropped += 1; continue; }
      // 财务层压上限。数据不够不在 RANK 里：它表示「没数据可判」，不参与比较，
      // 让模型的判断保留（此时事实表也没有 BUY 编号可引）。
      if (q === 'buy' && RANK[gate] !== undefined && RANK[verdict] !== undefined && RANK[verdict] < RANK[gate]) {
        verdict = gate;
        downgraded += 1;
      }
      // 同一只票不能一边说不能买、一边说可以补
      if (q === 'add' && gate === '不行' && (verdict === '可以')) {
        verdict = '等一下';
        downgraded += 1;
      }
      // 公司已经在实质变坏时，不许说「继续拿」—— 更保守（该卖）是允许的
      if (q === 'sell' && RANK_SELL[sgate] !== undefined && RANK_SELL[verdict] !== undefined
        && RANK_SELL[verdict] < RANK_SELL[sgate]) {
        verdict = sgate;
        downgraded += 1;
        downgradedSell += 1;
      }
      advice.push({ q, verdict, text });
    }
    // 顺序按固定表排：模型偶尔会打乱，「该不该卖」跑到「能不能买」前面会让人读错判断链
    advice.sort((a, b) => ADVICE_ORDER.indexOf(a.q) - ADVICE_ORDER.indexOf(b.q));
  }

  /** @type {Record<string,string>} */
  const glossary = {};
  if (obj.glossary && typeof obj.glossary === 'object') {
    for (const [k, v] of Object.entries(obj.glossary)) {
      // 术语本身是中文、不含数字；解释也走同一套检查
      if (DIGIT_RE.test(k) || checkText(k, ids).badIds.length) { dropped += 1; continue; }
      const hit = keep(v);
      if (hit) glossary[k] = hit;
    }
  }

  const narration = {
    summary,
    advice,
    why,
    observations,
    // 模型漏解释的术语由程序补齐（正文里出现过才补），见 TERMS 的说明
    glossary: explainTerms({ summary, why, observations, advice, glossary }),
    caveat,
  };
  const empty = !summary && why.length === 0 && observations.length === 0 && advice.length === 0;
  return { narration: empty ? null : narration, dropped, uncheckedNumbers, parseError, downgraded, downgradedSell };
}

/**
 * 一次解读调用。
 *
 * 不传 sessionId：这是界面上的按钮，不属于任何一次对话，写进会话历史反而是污染。
 * 会话标题插件传 sessionId 是因为它读的就是会话内容；这里读的是一份事实表。
 *
 * @param {object} args
 * @param {object} args.llm 宿主 llm 服务，取不到时调用方传 undefined
 * @param {string} args.provider 模型路由
 * @param {string} args.model 模型 id
 * @param {string} args.factsText 事实表全文
 * @param {Set<string>} args.ids 合法编号
 * @param {Map<string,string>} [args.labels] 编号 -> 人话，返回前替换；不传就保留编号
 * @param {AbortSignal} [args.signal] 调用方取消（用户关掉卡片）
 * @param {string} [args.buyGate] 代码算出的财务层「能不能买」结论，用来压 buy 的上限
 * @param {string} [args.sellGate] 代码算出的「公司有没有变坏」结论，用来压 sell 的上限
 * @param {number} [args.timeoutMs] 覆盖默认超时
 * @returns {Promise<object>} 见下方返回值注释
 */
export async function narrate({ llm, provider, model, factsText, ids, labels, signal, buyGate: gate, sellGate: sgate, timeoutMs = DEFAULT_TIMEOUT_MS, reasoningEffort = undefined, maxTokens = MAX_OUTPUT_TOKENS }) {
  const started = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new Error('timeout')), timeoutMs);
  const onOuterAbort = () => ctl.abort(signal?.reason);
  signal?.addEventListener('abort', onOuterAbort, { once: true });

  try {
    const chunks = llm.stream({
      provider,
      model,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: [{ type: 'text', text: buildPrompt(factsText) }] }],
      maxTokens,
      // 用户要求最大思考强度：high/max 档会把 maxTokens 大量花在思考上，
      // 所以额度必须给够（见 MAX_OUTPUT_TOKENS）。调用方传模型支持的最强档
      ...(reasoningEffort ? { reasoningEffort } : {}),
      signal: ctl.signal,
    });

    let text = '';
    let usage = null;
    let finish = null;
    for await (const ch of chunks) {
      if (ch.type === 'text-delta') text += ch.text;
      else if (ch.type === 'usage') usage = ch.usage;
      else if (ch.type === 'finish') finish = ch.reason;
      // 流里带 error/aborted 的 finish 时，text 可能是空的；交给下面统一判
    }

    const ms = Date.now() - started;
    if (finish?.kind === 'error') {
      return { ok: false, code: 'LLM_ERROR', error: finish.failure?.message ?? '模型返回错误', ms, usage };
    }
    if (finish?.kind === 'aborted' && !text) {
      return { ok: false, code: 'ABORTED', error: '生成被取消', ms, usage };
    }
    if (!text.trim()) {
      // 把 finish 与用量带出去：这两种信息是判断「被 token 上限截断」还是「模型真的空回」
      // 的唯一依据，丢掉了就只能靠猜
      return {
        ok: false,
        code: 'EMPTY',
        error: `模型没有返回文本（finish=${finish?.kind ?? 'none'}，输出 ${usage?.outputTokens ?? '未知'} token）`,
        ms,
        usage,
        finish,
      };
    }

    const checked = validateNarration(text, ids, { buyGate: gate, sellGate: sgate });
    /**
     * 被长度截断时给一个能看懂的原因。
     *
     * 不区分的话，截断的 JSON 解析失败会返回 ok:true + narration:null，界面只能写
     * 「模型这次没给出可用的内容」——用户第一反应是「上下文太大了？」，但真正的原因
     * 是输出额度被思考吃光。截断时直接把 finish 与用量带回去，别让人猜。
     */
    if (!checked.narration && finish?.kind === 'max-tokens') {
      return {
        ok: false,
        code: 'TRUNCATED',
        error: `模型输出被长度上限截断（输出 ${usage?.outputTokens ?? '未知'} token，`
          + `上限 ${maxTokens}；思考与正文共用这个额度），可以重试；`
          + '若经常截断，说明这个模型在最大思考档下需要的额度比现在更高',
        ms,
        usage,
        finish,
      };
    }
    // 编号换成人话放在校验之后：校验时正文里只该有编号，替换后一定会出现数字，
    // 顺序反过来会把程序自己填的数值当成模型编的数值。
    // 换完编号再过一遍程序词汇（正边缘 / 形态边缘），编号标签里也带这些词。
    const nh = (s) => plainWords(humanize(s, labels));
    const n = checked.narration
      ? {
        ...checked.narration,
        summary: nh(checked.narration.summary),
        advice: (checked.narration.advice ?? []).map((a) => ({ ...a, text: nh(a.text) })),
        why: checked.narration.why.map(nh),
        observations: checked.narration.observations.map(nh),
      }
      : checked.narration;
    return {
      ok: true,
      code: checked.parseError ? 'BAD_JSON' : 'OK',
      narration: n,
      dropped: checked.dropped,
      uncheckedNumbers: checked.uncheckedNumbers,
      // 被代码压下来的条数：界面上不显示，但排查「模型说可以、结果显示不行」时要能看到原因
      downgraded: checked.downgraded,
      // 其中卖点被压的条数：界面用它决定要不要在「公司层面」那条脚注后面补一句
      downgradedSell: checked.downgradedSell ?? 0,
      raw: text,
      usage,
      ms,
    };
  } catch (err) {
    const aborted = ctl.signal.aborted;
    // 宿主若不认识 reasoningEffort 这个选项，会在建流阶段直接抛错。
    // 那不是「模型出错」，只是我们多传了一个它不认的档位：退回默认档重试一次，
    // 不能让整块解读因为一个优化项而挂掉。
    if (!aborted && reasoningEffort) {
      const left = Math.max(5_000, timeoutMs - (Date.now() - started));
      return narrate({
        llm, provider, model, factsText, ids, labels, signal,
        buyGate: gate, sellGate: sgate, timeoutMs: left, reasoningEffort: undefined, maxTokens,
      });
    }
    return {
      ok: false,
      code: aborted ? 'TIMEOUT' : 'LLM_ERROR',
      error: err instanceof Error ? err.message : String(err),
      ms: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onOuterAbort);
  }
}
