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
import { ACTION_LABEL } from './facts.js';
import { invalidationLine, actionWord } from './invalidate.js';
import { outcomeLine } from './outcome.js';
import { optionLine } from './options.js';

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

/**
 * 每问的 verdict 词表；最后一项是兜底（模型给了词表外的值时退回它）。
 *
 * 为什么每个答案要给到三个词而不是一个：用户原话「文案上太局限」。旧词表里 buy 和 add
 * 共用「可以 / 等一下 / 不行」，于是每天的结论都是同一句「等一下」—— 三种完全不同的
 * 处境（要等回落、要等放量确认、就只是时候没到）被压成同一个词，用户读完不知道该干什么。
 * 词表按「乐观程度」分档，同档的词只是说法不同（RANK 里同分），跨档才代表判断不同。
 *
 * 顺序按档从乐观到悲观，兜底「数据不够」永远放最后：
 * `allow[allow.length - 1]` 就是词表外的值退回的那个词。
 */
export const ADVICE_VERDICT = {
  buy: ['可以', '小仓可以', '等放量确认', '等回踩', '等一下', '不行', '数据不够'],
  add: ['可以', '小仓可以', '等放量确认', '等回踩', '等一下', '不行', '数据不够'],
  sell: ['继续拿', '分批减', '先减一半', '该卖', '清仓', '数据不够'],
  hold: ['几天', '一两周', '一个月以上', '三个月以上', '数据不够'],
  risk: ['没有明显风险', '资金面', '公告面', '估值面', '财务面', '数据不够'],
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

/** 三条走法的键与顺序：界面按这个顺序从上到下画 */
export const SC_ORDER = ['up', 'down', 'flat'];

/**
 * 动作词表。
 *
 * 为什么动作由程序定、而不是让模型选：这是整份分析唯一的「结论」。
 * 让模型选，它就会在「形态好」与「赔率差」之间挑一个它觉得顺耳的说法，
 * 而这两个方向的判断权重是我们事先定死的。模型能改的只有解释，不能改动作。
 * 界面上这个字段直接读 A.decision.stance，连模型的话都不需要。
 */
export const ACTION_KEYS = new Set(['build', 'build-trial', 'add', 'hold', 'trim', 'exit', 'wait']);

/**
 * 系统提示词。
 *
 * 2026-10-22 这一版改动最大的一处是**第 4 条**：以前写「不得给出买入、卖出、加仓这类指令」，
 * 因为那时结论由模型自己拿主意，拦着它别乱说才是对的。现在结论文由代码按固定规则算好
 * （见 lib/decision.js），模型只负责讲清楚，所以反过来要求它**必须把动作说出来**、
 * 而且不许改方向。指令的出处从模型换成了程序，这是这一版与上一版在方法论上的分界。
 *
 * 其余规则大部分原样保留：每一条都对应一个具体的失败样本，删掉就会重新出现那类输出。
 */
export const SYSTEM_PROMPT = [
  '你是 A 股盘面解读助手。程序已经把这一屏的数字与结论算完了，你的工作是把它们讲成一个能照着做的计划。',
  '读者是刚入市的散户：没学过技术分析，看不懂术语。他要的不是一份研究报告，而是「今天这只票我该做什么、'
    + '什么情况下做什么、每种情况各有多大可能」。',
  '',
  '硬规则，违反任何一条都算失败：',
  '1. 只能引用【事实表】里已有的数值与编号。不得引入任何未给出的价格、涨跌幅、财务数据、新闻、传闻、机构观点。',
  '2. 不得输出任何自行计算的数字。需要引用数值时只写编号（如 S.lo20、SC.up、DEC.ev），程序会把编号换成「数值 + 它是什么」。',
  '3. 你写的自由文本里不允许出现阿拉伯数字（0-9 与全角０-９）。需要说“三”就写中文数字。',
  '4. 结论不能改方向。【今日结论】里的 DEC.action 是程序按固定规则算出来的动作，'
    + '你可以直说「该减一半」「先别动手」「可以分批买」这类话，但**不许把它改成另一个动作**，'
    + '也不许加一句「其实也可以先看看」把方向拉回去。空仓与持仓的动作不同，按【我的持仓】那节说的来。'
    // 指数没有动作：不写这一句，「必须说出 DEC.action」这条规则会把模型逼着编一个
    + '如果【今日结论】写着「指数不做买卖动作」（分析对象是指数），就照它说：买、加、卖三问一律写「数据不够」'
    + '并说明「指数不能交易」，不要自己给它一个动作，也不要说「可以定投」「可以买指数基金」这类替代方案。',
  '5. 不得预测点位或涨跌幅。只描述「在什么条件下会怎样」；概率只能引事实表给出的频率，不许自己换算或加总。',
  '6. 【历史形态频率】与【三种走法与概率】里每个数都带非重叠样本量。引用任何一格时，必须在同一句里说明样本量大小；'
    + '判定为「样本不足」或区间很宽时，要说「样本太少，别当规律」。',
  '7. 判定列写着「矛盾」或两种口径结论相反时，不得挑一个方向说，只能写「全历史和当前公司口径结论相反」。',
  '8. 如果事实表里没有值得说的东西，就直说「今天没有明显信号」。不要为了填满格式而编造。',
  '',
  '语言要求（用户明确说「术语太多，对小白不友好」「文案太局限」）：',
  '9. 不许裸用术语。写「最近二十天买入的平均成本」而不是「MA20」；'
    + '写「一天通常能波动多少钱」而不是「ATR」；写「今天的成交量比平时少」而不是「缩量」；'
    + '写「赚的空间比起亏的空间有多少倍」而不是「盈亏比」；写「短期价格走在长期价格下面，一路往下」而不是「空头排列」；'
    + '写「跌到某个价位附近又站住」而不是「回踩」；写「跌到这里容易有人接盘」而不是「支撑」；'
    + '写「涨到这里容易有人卖」而不是「压力」。',
  '10. 能不用术语就不用。实在绕不开的词，同句内用一句大白话解释，并且必须把它写进 glossary；'
    + 'glossary 里每条解释都要能让没学过股票的人看懂，不要用术语解释术语。',
  '11. 句子短，一句只说一件事。不要写「综上所述」「值得注意的是」这类空话。',
  // 用户反馈里最刺眼的那一类是「代码原样抄进正文」：MA10、ATR14 是事实表的列名，
  // 不是人话。模型对表格里的字符串有很强的照抄倾向，必须在规则里点名禁止。
  '12. 事实表里的 MA20、MA60、ATR14、ATR 通道、量比、P.cost、DEC.xxx 这些写法是给程序看的，'
    + '不要原样抄进正文；要提就说「二十天平均成本」「一天通常波动多少钱」。',
  '13. 事实表里有【我的持仓】时，必须结合它回答：先说清「有没有持有这只票」；'
    + '持有时要说成本、现在浮盈还是浮亏、这笔钱大概多少；未持有时要明确说没有仓位，'
    + '不许写「你的成本」「你的持仓」这类假设。持仓信息放在 summary 或 why 的第一条。',
  '13b. 文案不要写成同一个模子。不要每一段都以「注意」开头，不要每一句都用「如果……就……」对齐；'
    + '可以短句、可以打比方、可以直接说「这事儿不值得做」。同一件事在四个字段里不重复说三遍 ——'
    + 'summary 说结论，decision 说代价，paths 说三种走法各怎么办，why 说依据。',
  '',
  '背景要求（用户明确说「没有结合大盘环境、没有看历史情况，分析太片面」）：',
  '14. 事实表里有【大盘环境】时，why 里必须有一条讲大盘：上证指数当天涨跌、它自己在什么位置、'
    + '本票近二十日是跑赢还是跑输它；【大盘环境】里还有一段「分档」，写了同类操作在大盘弱档与不弱档下'
    + '先碰上沿的比例差多少，必须把它讲出来，不许只说「大盘不好要谨慎」。',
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
    + '两边样本都只有十几二十次时明说样本太少，不许把八次的四成说成经验规律。',
  '18. 事实表里有【量化引擎】时，用一句话说清它和本站的关系：它按「二十三个策略命中几个」打分，'
    + '没有样本量、没有置信区间；本站的判定有非重叠样本与区间。两边结论不一致时并列说'
    + '（「另一个引擎判偏空，本站的低位统计是看不出偏向」），不许合并成一个结论、不许挑一个当总判。'
    + '最多引用一个 Q 编号；它没跑通时只写「那个引擎这次没跑通」，不许猜它的结论。',
  '',
  '结论要求（这一版的核心，用户要的是「指导我今天买还是卖、能不能加仓、什么情况下做什么」）：',
  '19. decision.text 要把 DEC.action 这个动作讲成一句人话：为什么是它、代价是什么、什么时候这条结论会失效。'
    + '不要复述【今日结论】那几行数字，把数字留给 paths 与 why。',
  '20. paths 必须正好三条，sc 依次是 up / down / flat，一条都不许省：'
    + 'up 讲「价格先去上方目标」时该做什么、之后多半怎样（引 SC.up 与 SC.upAfter）；'
    + 'down 讲「先去下方」时该做什么（引 SC.down 与 SC.downAfter）；'
    + 'flat 讲「两边都没碰」时该做什么、这段时间的成本是什么（引 SC.flat）。'
    + '三条都是「如果……那就在……做什么」，不许写成三段行情预测。',
  '21. advice 必须正好五条，q 依次是 buy / add / sell / hold / risk，一个都不许省。'
    + '某问确实没法答时，verdict 写「数据不够」，text 里说清缺哪一样数据；不许用空话占位。',
  '22. 每问先给 verdict，再用一句话说依据；有具体价位或样本就写编号（程序会换成数值）。'
    + 'verdict 只能用该问允许的那几个词（见输出结构），不许自创「谨慎乐观」「中性偏多」这类词。'
    + '同一问里还有几个词时，选**最具体**的那个：能说出卡在哪一条（回踩、放量、减多少）就不要用笼统的「等一下」。'
    + 'hold 的 verdict 是一个时间档：样本显示这类位置通常要等一段时间才见效就写「一两周」或「一个月以上」，'
    + '只有【持有期研究】里出现「约三个月」那一行且它的样本够时才可以写「三个月以上」；'
    + '样本看不出差别就写「数据不够」并在 text 里说明哪几个持有期的区间跨过了基准。',
  '23. 五问怎么答：'
    + 'buy 看【今日结论】的动作与【三种走法与概率】，再加贵不贵，答「这个价位值不值得动手」；'
    + 'add 看用户已持有多少、成本离现价多远、加仓后摊薄到哪、以及形态与触发成不成立，答「现在补仓划不划算」；'
    + 'sell 看有没有跌破止损位、浮盈是否已破移动止盈、以及机构目标价与现价的差，答「该走还是该拿」；'
    + 'hold 看【持有期研究】：同一档位置、拿五个交易日、两周、四周、三个月之后的终点中位与途中回撤，'
    + '答「历史上这类位置通常要等多久才见效、路上要扛多深」，样本多少要一起说；'
    + '只有【位置历史】没有【持有期研究】时，就按那一组答并说明缺了回撤这一段。'
    + 'risk 看公告里的风险类型、资金是否持续流出、股东户数变化、盈利预测是否被下修，答「最可能从哪里出事」。',
  '24. 五问的顺序不能变，答案之间不许互相矛盾：buy 说「等一下」而 add 说「可以」时，必须在 add 里说明'
    + '「为什么不让你现在买、却让你补仓」（例如成本在更上方、补仓是为了摊薄）。'
    + '程序已经按 DEC.action 给这三问设了上下限，超出去会被改回来，所以直接把理由讲对即可。',
  '25. 【估值】【机构预期】【研报舆情】【资金与筹码】【近期公告】这几节是外部数据源给的，'
    + '引用时用 IV 编号；研报的目标价与评级必须写成「某些机构认为」，不许写成本站的判断；'
    + 'PE 分位只说明「历史上多少时间比现在便宜」，不许说成「贵了会跌」。',
  '25b. 【资金与筹码】里的三样钱不是一回事，不许合并成一句「资金在流入」：'
    + '主力净流入只算大单成交；融资余额与融资净买入是杠杆盘，可以用小单一点点买；'
    + '龙虎榜只是「那天被交易所点名了」，这个数据源没有席位明细，所以不许写「某营业部在买」。'
    + '说的时候要分开说：大单怎么样、杠杆盘在加还是在撤、有没有上榜。',
  '25c. 【研报舆情】与【机构预期】是同一批卖方写的，不能当成两条独立证据来「互相印证」；'
    + '它给的「机会」是卖方眼里的机会，不许直接说成本站建议你买。'
    + '这一节真正的用处是 IV.sentRisk —— 免费档拿不到「机构自己写明的风险是什么」，'
    + 'risk 那一问优先引它，再用公告与资金面补。',
  '26. 事实表里那节标着「没拿到」时，五问里凡是要靠它的那几问，verdict 一律写「数据不够」并说明缺什么，'
    + '不许拿别的东西顶替，也不许猜那边的数字。',
  '26b. 【个股诊断】给的是外部机构的四维得分（财务面/技术面/情绪面/赛道）与各自的参照值，'
    + '它补的是本站缺的那一格：这只票在同行里算强还是弱（本站的财务判定只说绝对值好坏）。三条纪律：'
    + '① 它不参与任何判定，不许因为它分数高就说「可以买」，也不许因为它分数低就改止损位或边界；'
    + '② 参照值不是同行平均值（事实表里写了实测），所以只能说「高出/低于参照多少分」，不许写成「强于同行」；'
    + '③ 它和【能不能买·财务层】/【该不该卖·财务层】的结论相反时，必须并列写出来（「报表层说 X，外部评分说 Y」），'
    + '不许挑一个说、也不许把两边合并成一句。',
  '27. buy 这一问有结论下限：【能不能买·财务层】那一节给出的是代码按报表算出的结论'
    + '（可以 / 等一下 / 不行 / 数据不够），buy 的 verdict 不许比它更乐观 —— '
    + '它写「不行」，buy 只能写「不行」；它写「等一下」，buy 不许写「可以」「小仓可以」「等回踩」「等放量确认」。'
    // 词表分档之后，模型的自由度在「同一档里换说法」：档位由代码定，说法由它定
    + '「等回踩」「等放量确认」与「等一下」是同一档的三种说法，要按事实表里卡住的是哪一条来选：'
    + '卡在价格离支撑太远就写「等回踩」，卡在量能不够就写「等放量确认」，两条都不成立只是时候没到才写「等一下」。'
    + 'text 里要用 BUY 编号说清是哪些报表问题拦住了它，再把技术面（位置、形态边缘、触发）作为「时机」补充一句；'
    + '不许把报表结论改写成价格预测，也不许用「业绩差所以会跌」这种因果句。'
    + '财务层有硬伤时，risk 那一问必须至少引用一条 BUY 编号。',
  '28. 【能不能买·财务层】与【能不能加仓】回答的是两件事：前者是「该不该用买这个动作」，'
    + '后者是「已经持有时要不要补」。财务层判「不行」时，add 也不许写「可以」。',
  '29. sell 这一问也有结论下限：【该不该卖·财务层】给的是「公司有没有实质变坏」'
    + '（该卖 / 分批减 / 继续拿 / 数据不够），sell 的 verdict 不许比它更乐观；'
    // 「先减一半」与「分批减」同档但更具体：用户要的是「减多少」，不是一个方向
    + '要减就尽量写清减多少：「先减一半」比「分批减」具体，能定出比例时用它；清仓写「清仓」而不是「该卖」的加强版。'
    + 'text 里要分开说两件事：公司层面（用 SELL 编号）与价格层面（止损位、移动止盈、成本）。'
    + '不许把两者混成一句「业绩差所以卖」。没有【该不该卖·财务层】那一节时（没有持仓，或这一屏没取到报表），'
    + 'sell 就答「数据不够」；确实没有持仓时说明「你没有这只票，这问不适用」。'
    + '不许凭空给一个「该卖」，也不许假装你持有它。',
  '29b. 被套回本：【被套回本概率】只在「确实持有 + 现在是浮亏」时才出现（空仓或浮盈都没有）。'
    + '用户最常问的就是套住了要不要等回本，sell 与 hold 两问要用它：答案是 REC.20d 这类编号。三条纪律：'
    + '① 说的是「历史上同样的浮亏处境下、回本的比例」，不是「你这只票一定会 / 一定不会回本」，'
    + '措辞必须带「历史上」三个字；② 回本率低不等于「必须卖」—— 走的理由是止损位与财务层，'
    + '回本率只说明「拿着等要付多少机会成本」，两者不许合并成一句；'
    + '③ 各档持有期的样本量不同，引用时必须带样本数，样本偏少的那一档要说清「样本偏少」。',
  '29c. 钱数：【照结论做，钱会变成什么样】给的是「按你自己填的股数与成本算出来的金额」（ACT 编号）。'
    + '五问里凡是说「走了会怎样」「加了会怎样」「减一半会怎样」，金额一律引 ACT 编号，不许自己乘除。四条纪律：'
    + '① 这是「按你填的股数算的」，不是建议你买多少 —— 措辞不许写成「建议加 500 股」；'
    + '② 每条都要把两种走法都念出来（先到上方少赚多少、先到下方少亏多少），只报坏的一面等于用金额吓人；'
    + '③ 金额不是保证，它只是「历史上这个概率作用在你这个仓位上」的结果；'
    + '④ 「减半的期望代价接近 0」不等于减半不花钱，它买到的是波动更小、睡得着 —— 这个区别必须写出来。'
    + '加仓被门槛挡住时（ACT.addNo），不许给出任何加仓的金额，只说清是哪几条没凑齐。',
  '29d. 仓位折扣：建仓那一问里，`DEC.size` 报的是**已经按大盘缩过**的仓位，'
    + '`DEC.sizeWhy` 才是折扣的来源（当前大盘档位下同一套赔率的期望 ÷ 全样本期望，以及那一档的样本数）。'
    + '三条纪律：① 只说一个仓位数字，就是 `DEC.size`；不要把它乘出来、也不要拿 `DEC.sizeWhy` 里的「不缩是多少」当建议；'
    + '② 折扣是「可以买，但仓要小」，不许说成「大盘不好所以别买」—— 后者是另一条结论，事实表没给；'
    + '③ 只在事实表里真有 `DEC.sizeWhy` 那一行时才解释折扣；没有那一行就说明当前没有折扣，不许自己编理由。',
  '29e. 持有期：`DEC.byHz` 给出 5/10/20 日三档各自的结论（同一组价位，差别只来自频率）。'
    + '结论一律按事实表里标了「本次采用这一档」或「默认按这一档说」的那一档说 —— 前者是用户自己选的，'
    + '后者是默认的 10 日（它兼顾样本量与操作周期，这一点要讲明）。三条纪律：'
    + '① 三档不一致时必须把不一致说出来，并说清哪一档对应哪种持有习惯（做几天的人看 5 日、做一两个月的人看 20 日），'
    + '不许只报采用的那一档；② 别的档不能说成「也可以」或「顺便说一下」，要说成「如果你本来就打算做那么久」；'
    + '③ 三档一致时一句话带过即可，不许为了显得全面把三个数字念一遍。',
  '29f. 事件否决：`DEC.riskVeto` 存在时，说明结论里有一道「不是因为价格、而是因为事情」的门。'
  + '必须用一两句话说清三件事：是哪一条公告（日期＋类型）、规则是什么（最近多少天内出现这类事件就不建仓/不加仓）、'
  + '以及它只压「加」不压「减」。不许写成「因为基本面不好」（那是推测，事实表里没有），'
  + '也不许把它和 `DEC.veto`（大盘档位）混成一句 —— 一个说事情，一个说环境。',
  '29g. 一致预期：`DEC.consensus` 是卖方目标价与现价的差距，它只有一种情况会改结论 —— '
  + '「共识看不到上行空间」（差距 ≤ 0）时把标准仓降成试仓。四条纪律：'
  + '① 必须带上基准是哪一个（「最近一次预期」还是「全部历史目标价的中位」），两个数常常差得很远；'
  + '② 差距为正时不许说成加仓或买入理由，规则里它不参与，说了就是把软证据当硬证据；'
  + '③ 过期（最近一份报告太久）或家数不够时，照实说「有这份数据，但按规则不用」，不许假装没取到；'
  + '④ `DEC.revision` 是另一件事（同一家把目标价从甲改到乙），只说「哪家、从多少改到多少、降了多少」，'
  + '不到一成时明说它不改结论 —— 别把修订和差距混成一句。',
  '29h. 财务否决：`DEC.financeBlock` 存在时，说明报表有两处以上硬伤，程序已经把动作压成「等」或「不加仓」。'
  + '说清三条：① 是几条、哪一条（用标签里给的那条原文，别自己编）；② 它管的是「买」与「加」，不管「卖」——'
  + '已经持有的要不要减，仍看止损与赔率；③ 不许说成「这票不会涨」：硬伤说的是生意，技术上完全可能有反弹。',
  '29i. 付费台账：`PD.ledger` 回答的是「今天付费数据有没有改变动作」，不是「付费数据好不好」。'
  + '说它的时候必须分清三件事：改了动作（点名哪一项、怎么改的）、只做参照（页面有但结论不用它）、没取到。'
  + '不许把「有数据」说成「支持买入」，也不许把「只做参照」说成「没用上」—— 两者都不符合事实表。',
  '29j. 五问里「最大的风险」那一问必须与两道门一致：事实表里【公告风险】有硬风险时写「公告面」，'
  + '【财务体检】判「不行」时写「财务面」，两者都有时写更急的那一个（公告在先）。'
  + '写「没有明显风险」而门里明明有东西，就是同一屏上一个说有事、一个说没事 —— 程序会把这一问改回门里的那一类。',
  '29k. 改口条件（`INV.line`）是这一屏唯一需要用户盯着的数：它写着哪个价、哪个方向、改成什么动作。'
  + '用它时必须把「动作 + 这一个数」说在一起，例如「跌破某某元就按减仓办」；'
  + '不许再加第二个条件（加了等于没条件），也不许把它说成「观察项」—— 观察项只是留意，这一条出现就改动作。'
  + '没有 `INV.line` 时（数据不够算不出来）就明说「这次给不出触发价」，不要自己编一个。',
  '29o. 【支持与反对】是一张账本（`BB.edge` / `BB.pos` / `BB.ratio` / `BB.ev` / `BB.regime` / `BB.risk` / `BB.fin`），'
  + '七条成不成立都列着。讲「凭什么」时按编号引用，不许只挑支持那几条讲 —— 那是印象管理，不是分析。'
  + '判不了的条目（判不了：…）要么不提、要么原样说判不了，不许改写成「没问题」。',
  '29n. 开头那句总起（`BR.do` / `BR.flip` / `BR.ten` / `BR.opts`）是程序拼好的，四条各回答一问，'
  + '引用时按编号写，不许自己另写一句摘要 —— 两处摘要必然有一处与细节对不上。'
  + '它出现的顺序就是阅读顺序：先做什么、再什么价位改口、然后照做十次什么样、最后四种做法的比较。',
  '29m. 持有侧的「能不能加、能不能减」只有一个答案来源，就是那张对比表（`OP.hold` / `OP.add` / `OP.trim` / `OP.exit`）：'
  + '每个编号都带着「先到上方多少、先到下方多少、期望多少」，引用时三个数一起说，不要只挑好看的。'
  + '不许自己拿股数再乘一遍（会得出与表里不同的第二个答案），也不许把「期望更高」说成「更值得做」——'
  + '加一半的期望与风险是同一倍数，表里那句注就是给这个用的。',
  '29l. 「十次里赚几次」这个数只能用 `OC.ten`，不许自己拿胜率乘一遍 —— 你会算出与表里期望值不一致的第二个答案。'
  + '讲它的时候必须带上「这不是十只票」这一句：同一只票的连续交易高度相关，真实连亏会比独立假设更集中；'
  + '也不许把它说成「稳赚」或「胜率过半就行」，因为合计那个数已经把白跑的亏算进去了。',
  '30. 提到任何一条线（十天/二十天/六十天平均成本、二十周平均成本、止损位、止盈位、加仓触发价、今天盯的那几个价）'
    + '都必须带上数值，并说清现价在它上方还是下方、差多少；这些数在【关键价位】与【今天盯这几个价】里有编号'
    + '（K.xxx 与 W.xxx），写编号即可。'
    + '只写「跌破二十天平均成本」而不写是多少，等于没答。',
  '31. 不许只写「等信号」「看能不能站回去」。要写清条件里的数与方向，'
    + '例如「收盘价站到 K.entry 上面，并且当天成交量至少是前五天平均的一点五倍」；'
    + '事实表【能不能加仓】里「触发条件」那行就是标准写法。',
  '32. observations 每条都要落到一个具体价位或阈值（写 K 或 W 编号）；落不到具体数的观察不要写。',
  '33. 事实表说「收盘价已经跌破止损」时，sell 与 risk 必须按既定纪律说「该减仓或离场」，'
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
  "summary": "一句话结论，40 字内，不写数字；先说今天该做什么，再说为什么；有持仓时必须点明有没有持有这只票",
  "decision": {"text": "把 DEC.action 讲成人话：为什么是它、代价是什么、什么时候这条结论会失效；一两句，不复述数字"},
  "paths": [
    {"sc": "up",   "text": "如果价格先去上方目标：这时该做什么、之后多半会怎样（引 SC.up 与 SC.upAfter）"},
    {"sc": "down", "text": "如果先去下方：该做什么、之后多半会怎样（引 SC.down 与 SC.downAfter）"},
    {"sc": "flat", "text": "如果两边都没碰：该做什么、这段时间的成本是什么（引 SC.flat）"}
  ],
  "advice": [
    {"q": "buy",  "verdict": "可以|小仓可以|等放量确认|等回踩|等一下|不行|数据不够", "text": "这问的答案，一句话；有具体依据就写编号"},
    {"q": "add",  "verdict": "可以|小仓可以|等放量确认|等回踩|等一下|不行|数据不够", "text": "..."},
    {"q": "sell", "verdict": "继续拿|分批减|先减一半|该卖|清仓|数据不够", "text": "..."},
    {"q": "hold", "verdict": "几天|一两周|一个月以上|三个月以上|数据不够", "text": "..."},
    {"q": "risk", "verdict": "没有明显风险|资金面|公告面|估值面|财务面|数据不够", "text": "最大的风险在哪一类，一句话说清是什么；报表有硬伤时用「财务面」，公告有硬风险时用「公告面」（程序会按两道门修正）"}
  ],
  "why": ["一条理由：报出具体价位或形态时写编号（程序换成数值与名称），没有具体数字可说的别硬塞编号；
    持有时第一条必须结合成本与盈亏；其中一条必须讲大盘（含分档）；其中一条必须讲位置历史；
    事实表里有【量化引擎】时，其中一条说明它与本站的关系（不一致就并列，不合并）；
    最多 4 条", "..."],
  "observations": ["接下来观察什么，最多 3 条，用大白话，每条带一个 K 或 W 编号的价位或阈值", "..."],
  "glossary": { "术语原词": "一句大白话解释，别用术语解释术语；键最多六个字，最多 6 条" },
  "caveat": "未覆盖哪些数据，一句话"
}`;

/**
 * 今天这个局面的回答要点：骨架跟着动作走。
 *
 * 为什么要有这一段。用户的原话是「文案上太局限」和「看完还是不知道该干什么」。
 * 旧提示词只有一份固定骨架：无论程序说「建仓」「等」还是「清仓」，模型收到的
 * 任务描述一模一样 —— 于是每天每只票的解读都长成一个样子，而「今天最该回答的那一问」
 * 恰恰随动作变化：说「等」的时候用户要的是「什么条件下你改口」，
 * 说「建仓」的时候要的是「分几笔、第一笔多少、什么价位算看错」，
 * 说「减」的时候要的是「卖飞了怎么办」。
 *
 * 键用动作那一侧（`stance.side`），不是具体的规则名：规则名会一直增加，
 * 而回答要点只随动作变。
 */
export const SITUATION_BRIEF = {
  wait: [
    '今天程序说**先不要动手**。所以这一屏必须回答的只有一件事：什么情况下你会改口。',
    '① 改口条件写成可判定的：价格到哪个数、当日收盘还是盘中、要不要量能配合；',
    '② 说明「等」的代价是什么（机会成本、可能错过的那一段），不许说成「稳一点总没错」；',
    '③ 不许用「继续观察」占位 —— 观察什么、看到什么就动手，必须写出来。',
  ],
  build: [
    '今天程序说**可以建仓**（标准仓与试仓都用这个要点，仓位数看事实表的仓位上限）。',
    '① 分几笔、第一笔多少，直接用事实表给的仓位上限，不要自己另算一个数；',
    '② 什么价位算看错（止损），以及跌破它之后「不再补」这件事要说清；',
    '③ 建完之后第一个检查点是什么（哪一天、看什么）。',
  ],
  add: [
    '今天程序说**可以加仓**。这一屏要回答的是「加多少、加在哪、加到什么程度停」。',
    '① 加仓价与触发条件用事实表的加仓触发那一条，不另设；',
    '② 加完之后总仓位的上限是多少、为什么是这个数；',
    '③ 加上去之后如果立刻回落，止损位会不会跟着变（摊薄成本的代价）。',
  ],
  hold: [
    '今天程序说**拿着别动**。要回答的是「不动到什么时候、什么信号出现就动」。',
    '① 上方到哪个价位该开始考虑减，下方到哪个价位必须走；',
    '② 为什么现在不动（是赔率、是大盘、还是公告/财务的门），一句话说清；',
    '③ 下一件会改变这件事的公告或财报大概在什么时候（表里有就给日期，没有就说没有）。',
  ],
  trim: [
    '今天程序说**减仓**。要回答的是「减多少、之后怎么办」。',
    '① 减的比例与理由（是止盈、是赔率不够、还是公司层面变坏），三种理由的后果不同；',
    '② 减完之后剩下的部分靠什么管（止损位、还是再看一段）；',
    '③ 如果减完它继续涨，不要安慰自己，说清「这属于计划内的代价」。',
  ],
  exit: [
    '今天程序说**离场**。这一屏要说清「为什么现在、以及什么条件下回来」。',
    '① 离场的依据是哪一个（跌破止损、还是赔率转负），不要罗列一堆；',
    '② 什么价格重新站回来才考虑买回来 —— 这一条必须给数；',
    '③ 不许写「等它走好再看」这种没有判据的话。',
  ],
};

/** 骨架的最后一段：让每一步都是可执行的，而不是把数字读一遍 */
const DECISIVE_RULE = [
  '【这个局面下的要求】',
  'summary 的第一个词必须是动作本身（建仓／加仓／减仓／清仓／不动 之一），先说做什么，再说为什么；',
  '全文只给**一个**改口条件，并写成可判定的（价格 + 时间 + 量能里的至少一项）；',
  '不许出现「可能」「也许」「视情况」这类不落到判据上的词；不许把事实表里的数字再抄一遍。',
];

/**
 * 拼用户消息：事实表 + 局面要点 + 输出要求。
 *
 * 事实表整段喂进去，不做裁剪 —— 裁剪会让模型引用到「表里没有但好像该有」的编号。
 *
 * @param {string} factsText lib\facts.js 渲染的整段文本
 * @param {{side?:string}} [ctx] 今天动作的那一侧（wait/build/add/hold/trim/exit）。
 *   不传时退回旧行为（只有通用要求），老调用方与测试不需要改
 * @returns {string}
 */
export function buildPrompt(factsText, ctx = {}) {
  const brief = SITUATION_BRIEF[ctx?.side] ?? null;
  return [
    '【事实表】',
    factsText,
    '',
    // 局面要点放在输出结构之前：先告诉它「今天这一屏必须回答什么」，
    // 再给结构。顺序反过来，它会先按结构填满，再顺手把要点塞在最后
    ...(brief ? ['【今天这个局面】', ...brief, ''] : []),
    ...DECISIVE_RULE,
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
  // 止损/止盈的「依据编号」：事实表在【止损与止盈】里直接写 `R.ma60` 这种依据，
  // 但位置表只取前几格，依据不一定在里面。不放行的话那一行的依据就成了死字。
  // 只收长得像编号的（`cost×0.95` 这种依据不是编号，不进白名单）。
  for (const id of [A.exit?.stopId, A.exit?.target1Id, A.exit?.target2Id]) {
    if (typeof id === 'string' && /^[A-Z][A-Za-z0-9]*\./.test(id)) ids.add(id);
  }
  for (const r of A.rows ?? []) if (r?.id) ids.add(r.id);
  for (const b of A.baselines ?? []) if (b?.id) ids.add(b.id);
  // 门槛名（edge / pos / trigger / ratio）曾经被当成编号放进白名单。它们没有标签，
  // 于是模型可以写一个字面量 "edge"，而替换环节找不到标签就原样留在正文里 ——
  // 读者看到的是内部命名。门槛中文名（形态边缘／位置／触发／赔率比）在事实表里是散文，
  // 模型直接用中文写就行，不需要编号。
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
  // 条件必须是「持有」而不是「有 position 对象」：空仓时 A.position 也存在（字段为 null），
  // 于是 6 个编号进了白名单却没有标签，模型一写就原样漏到正文里（实测 600519 就是这种）。
  if (A.position?.held) {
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
    // 融资融券 / 龙虎榜 / 研报舆情（2026-10-22 接入的三节）
    if (iv.margin) for (const id of ['IV.margin', 'IV.mnet']) ids.add(id);
    if (iv.dtBoard) ids.add('IV.dt');
    if (iv.diagnosis) {
      const dg = iv.diagnosis;
      if (Number.isFinite(dg.total)) ids.add('IV.score');
      const ID = { fin: 'IV.scoreFin', tech: 'IV.scoreTech', emotion: 'IV.scoreEmotion', ind: 'IV.scoreInd' };
      for (const it of dg.items ?? []) ids.add(ID[it.key] ?? 'IV.scoreItem');
      if (dg.best && dg.worst) ids.add('IV.scoreDiag');
    }
    if (iv.sentiment) {
      for (const id of ['IV.sent']) ids.add(id);
      if (iv.sentiment.latest?.keyReason) ids.add('IV.sentKey');
      if (iv.sentiment.latest?.opportunity) ids.add('IV.sentOpp');
      if (iv.sentiment.latest?.risk) ids.add('IV.sentRisk');
    }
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
  // 付费数据台账：只有真的付了费、且台账算出来时才有这一句。
  // 它回答的是「付费到底有没有改变动作」，与具体哪一项的编号不重叠
  if (A.ledger) ids.add('PD.ledger');
  // 改口条件：算得出来才放行。它是「出现就改动作」的那一个数，与观察项、关键价位都不是一回事
  if (A.invalidation) ids.add('INV.line');
  // 十次结果：把概率换成次数。它提供的数（赚几次、连亏几次）在别处都没有
  if (A.outcome) ids.add('OC.ten');
  // 四种做法的对比：持有侧的「能不能加/减」只有一个答案来源，就是这张表
  if (A.options) for (const r of A.options.rows ?? []) ids.add(`OP.${r.key}`);
  // 支持与反对：七条判据，成不成立的都算「表里有的编号」
  if (A.balance?.items?.length) for (const it of A.balance.items) ids.add(it.key);
  // 总起句：它是一屏的入口，正文如果要复述「今天做什么」，只能引用它，不许自己再写一句
  if (A.brief?.lines?.length) for (const it of A.brief.lines) ids.add(it.id);
  // 「该不该卖·财务层」：它挂在 A 上而不是 A.iv 上 —— 里面含「有没有持仓」这个用户维度的信息，
  // 不能跟着快照走（同一份快照会被不同持仓的用户复用）
  const sg = A.sellGate;
  if (sg?.applicable) {
    ids.add('SELL.verdict');
    if (sg.hard >= 2) ids.add('SELL.count');
    for (const h of sg.hits ?? []) ids.add(h.id);
  }
  /**
   * 今日决策那一组。
   *
   * 为什么给这些编号：decision 与 paths 两段要讲的正是「多大可能、赚多少亏多少」，
   * 而那些数全在这几个编号里。不给编号，模型只能写「概率约五成」「赔率一般」这种
   * 看着像分析、其实什么都没说的话 —— 用户对上一版最不满的正是这一类。
   */
  const dec = A.decision;
  if (dec) {
    for (const id of ['DEC.action', 'DEC.r', 'DEC.up', 'DEC.down', 'DEC.ratio', 'DEC.beWin',
      'DEC.ev', 'DEC.win', 'DEC.size', 'DEC.h']) ids.add(id);
    // 大盘折扣那一行只在真被折扣时才有
    if (Number.isFinite(dec.sizing?.regimeScale) && dec.sizing.regimeScale < 1) ids.add('DEC.sizeWhy');
    // 事件否决：只有真被否决时才有这一行
    if (dec.risk?.veto) ids.add('DEC.riskVeto');
    // 财务否决：报表两处以上硬伤时才有。它与事件否决并列 —— 一个说事情，一个说生意
    if (dec.finance) ids.add('DEC.financeBlock');
    // 一致预期：拿到目标价才有这一行。过期、家数不够的也照实说，所以不按 usable 过滤 ——
    // 「数据有了但按规则不用」本身就是要讲清楚的事，藏起来用户会以为没取到
    if (dec.consensus) ids.add('DEC.consensus');
    // 修订方向是同一段数据里的另一件事：「从 X 改到 Y」，独立成编号
    if (Number.isFinite(dec.consensus?.revision?.pct)) ids.add('DEC.revision');
    // 三档持有期各自的结论：两档以上算出来才放行
    if (Array.isArray(dec.byHorizon) && dec.byHorizon.filter((x) => x?.ok).length >= 2) ids.add('DEC.byHz');
    // 止损已被跌破时，事实表把下边界写成 `D.atr`（ATR 兜的临时尺度）——
    // 印了却不放行，模型就只能绕开这个数，那一行的解释等于白写
    if (dec.down?.synthetic) ids.add('D.atr');
    for (const id of ['SC.up', 'SC.down', 'SC.flat', 'SC.both', 'SC.upAfter', 'SC.downAfter']) ids.add(id);
    // 下沿那一档的光靠「到期末仍低于起点」不足以说清止损的后果，这一条才给得出
    if (Number.isFinite(dec.trees?.[0]?.downWorseMedian)) ids.add('SC.downWorse');
    // 另外两档持有期：模型要说「拿得越久、先到上方的机会越大」时才引得到数
    for (const t of dec.trees ?? []) {
      if (t.horizon === dec.primaryHorizon) continue;
      ids.add(`SC${t.horizon}.up`);
      ids.add(`SC${t.horizon}.down`);
    }
    if (dec.regime?.now) { ids.add('REG.p'); ids.add('REG.veto'); }
    if (dec.regime?.veto) ids.add('DEC.veto');
    for (const w of dec.watch ?? []) if (w.role) ids.add(`W.${w.role}`);
  }
  // 被套回本：套住了才有。sell 与 hold 两问的答案要有它才落得下去
  const rc = A.recovery;
  if (rc?.rows?.length) {
    for (const r of rc.rows) if (r.id) ids.add(r.id);
    ids.add('REC.days');
    ids.add('REC.dd');
  }
  // 加仓与减仓的后果（钱数）：只放行真的算出来那几条。
  // 没用上的编号一律不放行 —— 否则模型会引用事实表里根本不存在的数字
  const act = A.acts;
  if (act) {
    if (act.out) ids.add('ACT.out');
    // trimCut 也要放行：它讲的是「全卖」与「只减一半」两条路的差额，五问里最常被问到
    // trimCut 也要放行：它讲的是「全卖」与「只减一半」两条路的差额，五问里最常被问到
    // trimEv 只在非清仓那一屏印（清仓时减半只是备选，不谈期望代价），所以按同一条件放行
    if (act.trim) {
      ids.add('ACT.trim');
      ids.add('ACT.trimCut');
      if (A.decision?.stance?.side !== 'exit') ids.add('ACT.trimEv');
    }
    if (act.add) { ids.add('ACT.add'); ids.add('ACT.addProb'); }
    if (act.addBlocked) ids.add('ACT.addNo');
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
  // 止损/止盈的依据编号（R.ma60 这类）：位置表与关键价位有更贴切的说法时用那个，
  // 没有才在这里补一个，否则正文里会剩下一个没被替换的编号
  {
    const put = (id, px, what) => {
      if (typeof id !== 'string' || !/^[A-Z][A-Za-z0-9]*\./.test(id)) return;
      if (m.get(id) || !Number.isFinite(px)) return;
      m.set(id, `${price(px)} 元 · ${what}`);
    };
    put(A.exit?.stopId, A.exit?.stop, '止损依据');
    put(A.exit?.target1Id, A.exit?.target1, '第一道止盈的依据');
    put(A.exit?.target2Id, A.exit?.target2, '第二道止盈的依据');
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
    // P.cost 通常在位置表那一步已经处理（用户成本是位置表里的一格）。
    // 但位置表不一定含 P.cost（例如成本离现价太远，不在取的前几格里），
    // 那时白名单里仍放行了 P.cost，标签却是空的 —— 替换环节会把它原样留在正文里。
    // 所以这里补一个兜底标签。
    if (!m.get('P.cost') && Number.isFinite(P.cost)) m.set('P.cost', `${price(P.cost)} 元 · 你的成本`);
    if (Number.isFinite(P.shares)) m.set('P.shares', `${P.shares} 股`);
    if (Number.isFinite(A.floatPct)) m.set('P.floatPct', `浮动盈亏 ${A.floatPct > 0 ? '+' : ''}${A.floatPct.toFixed(2)}%`);
    if (Number.isFinite(P.floatAmt)) m.set('P.floatAmt', `浮动金额 ${P.floatAmt > 0 ? '+' : ''}${P.floatAmt.toFixed(2)} 元`);
    if (Number.isFinite(P.todayPnl)) m.set('P.todayPnl', `今天这笔 ${P.todayPnl > 0 ? '+' : ''}${P.todayPnl.toFixed(2)} 元`);
    if (Number.isFinite(P.prevClose)) m.set('P.prevClose', `昨收 ${price(P.prevClose)} 元`);
  }
  // 改口条件：标签 = 一句话条件 + 为什么它能改动作。放给模型时不能只说「有个条件」，
  // 它必须能把这个价与动作说得和后文一致
  if (A.invalidation) {
    const inv = A.invalidation;
    const fromWord = actionWord(A.decision?.stance?.side, A.decision?.stance?.key);
    m.set('INV.line', `${invalidationLine(inv, fromWord)} —— ${inv.why ?? ''}`);
  }
  // 十次结果：标签把「赚几次亏几次」与「合计多少 R」写全。只给「胜率 50%」模型会自己乘，
  // 乘出来的数与表里的期望值对不上 —— 这里是它唯一的合法来源
  if (A.outcome) {
    const o = A.outcome;
    m.set('OC.ten', `${outcomeLine(o)}（假设：先碰到上下边界就按计划处理，都没碰按到期平仓；`
      + `十次是同一套条件的重复抽样，不是十只票）`);
  }
  // 四种做法：每种一行，标签里带三个数（上沿、下沿、期望）。只写「可以加」不写数，
  // 用户没法比较；而比较才是这一问的答案
  if (A.options) {
    for (const r of A.options.rows ?? []) m.set(`OP.${r.key}`, optionLine(A.options, r.key));
  }
  // 总起句：与事实表【一句话】那一节逐字一致 —— 两处不一致时，用户会以为看到了两个结论
  if (A.brief?.lines?.length) for (const it of A.brief.lines) m.set(it.id, it.text);
  // 支持与反对：标签 = 状态 + 依据，模型引用时不用再自己判断这一条站哪边
  if (A.balance?.items?.length) {
    for (const it of A.balance.items) {
      const st = it.state === 'ok' ? (it.side === 'bull' ? '支持' : '反对') : '判不了';
      m.set(it.key, `${st}：${it.text}`);
    }
  }
  // 付费数据台账：一句「今天哪一条改变了动作」。标签里把「改了 / 只做参照」分开写，
  // 否则模型会把「资金流有数据」说成「资金流支持买入」
  if (A.ledger) {
    const L = A.ledger;
    m.set('PD.ledger', L.failed
      ? '这一次付费数据没取到，所以今天这一屏与免费档相同（是没拿到，不是没用）'
      : (L.changed.length
        ? `改了 ${L.changed.length} 处动作：${L.changed.map((c) => `${c.label}（${c.text}）`).join('；')}；`
          + `另有 ${L.observe.length} 项只做参照（页面有、结论不用它）`
        : `没有改变动作（${L.observe.length} 项只做参照）`));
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
    const mg = iv.margin;
    if (mg) {
      const yiY = (x) => (Number.isFinite(x) ? `${x < 0 ? '净流出' : '净流入'} ${Math.abs(x / 1e8).toFixed(2)} 亿元` : '—');
      const bal = Number.isFinite(mg.balance) ? `${(mg.balance / 1e8).toFixed(2)} 亿元` : '—';
      m.set('IV.margin', `融资余额 ${bal}（${mg.date ?? '—'}）`
        + `${Number.isFinite(mg.chg1) ? `，比前一日${mg.chg1 < 0 ? '减少' : '增加'} ${Math.abs(mg.chg1).toFixed(2)}%` : ''}`
        + `${Number.isFinite(mg.chg5) ? `，比五日前${mg.chg5 < 0 ? '减少' : '增加'} ${Math.abs(mg.chg5).toFixed(2)}%` : ''}`
        + `${Number.isFinite(mg.chg20) ? `，比二十日前${mg.chg20 < 0 ? '减少' : '增加'} ${Math.abs(mg.chg20).toFixed(2)}%` : ''}`);
      m.set('IV.mnet', `融资净买入：当天 ${yiY(mg.net)}，近五天 ${yiY(mg.net5)}，近二十天 ${yiY(mg.net20)}`);
    }
    const dts = iv.dtBoard;
    if (dts) {
      const one = dts.recent?.[0] ?? dts.latest;
      m.set('IV.dt', `最近一次上龙虎榜是 ${one.date ?? '—'}${one.type ? `（${one.type}）` : ''}`
        + `${Number.isFinite(one.dev) ? `，披露值 ${one.dev.toFixed(2)}%` : ''}`
        + '；这个接口没有席位明细，只能说明那天被交易所点名了');
    }
    const se = iv.sentiment;
    if (se) {
      const q = se.latest;
      m.set('IV.sent', `机构研报的情绪分最新是 ${Number.isFinite(q.score) ? q.score.toFixed(2) : '—'}（范围 -5 到 5）`
        + `${Number.isFinite(se.avgScore) ? `，这几篇的均值 ${se.avgScore.toFixed(2)}` : ''}`
        + `${se.scored ? `，其中 ${se.pos} 篇偏正面、${se.neg} 篇偏负面` : ''}`);
      if (q.keyReason) m.set('IV.sentKey', `它给的关键事由是「${q.keyReason}」`);
      if (q.opportunity) m.set('IV.sentOpp', `它认为的机会是「${q.opportunity}」`);
      if (q.risk) m.set('IV.sentRisk', `它写明的风险是「${q.risk}」`);
    }
    // 个股诊断：四维得分与参照值的差。「相对同行强还是弱」是免费档拿不到的那一格
    const dg = iv.diagnosis;
    if (dg) {
      const dd = (v) => (Number.isFinite(v)
        ? (Math.abs(v) < 0.05 ? '与参照持平' : `${v > 0 ? '高于' : '低于'}参照 ${Math.abs(v).toFixed(1)} 分`)
        : '差值算不出');
      if (Number.isFinite(dg.total)) {
        m.set('IV.score', `综合得分 ${dg.total.toFixed(1)}`
          + `${Number.isFinite(dg.totalRef) ? `，参照 ${dg.totalRef.toFixed(1)}，${dd(dg.total - dg.totalRef)}` : ''}`);
      }
      const ID = { fin: 'IV.scoreFin', tech: 'IV.scoreTech', emotion: 'IV.scoreEmotion', ind: 'IV.scoreInd' };
      for (const it of dg.items) {
        m.set(ID[it.key] ?? 'IV.scoreItem', `${it.label}得分 ${it.score.toFixed(1)}`
          + `${Number.isFinite(it.ref) ? `，参照 ${it.ref.toFixed(1)}，${dd(it.delta)}` : ''}`);
      }
      if (dg.best && dg.worst) {
        m.set('IV.scoreDiag', `四维里最靠上的是${dg.best.label}（${dd(dg.best.delta)}），最靠下的是${dg.worst.label}（${dd(dg.worst.delta)}）`);
      }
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
  // 被套回本：挂在 A 上（含「有没有持仓、套多深」这两个用户维度），不在 iv 里面 ——
  // 免费档也算得出来（用的是本地 K 线），放进 iv 会让免费档的人拿到一串没换过的编号
  const rcA = A.recovery;
  if (rcA?.rows?.length) {
    for (const r of rcA.rows) {
      m.set(r.id, `${r.horizon} 个交易日内回到成本之上的比例 ${Number.isFinite(r.rate) ? r.rate.toFixed(1) : '—'}%`
        + `${r.ci ? `（区间 ${Math.round(r.ci[0])}~${Math.round(r.ci[1])}%，样本 ${r.n} 次）` : ''}`);
    }
    const refRc = rcA.rows.find((r) => r.horizon === 20) ?? rcA.rows.at(-1);
    if (refRc) {
      m.set('REC.days', Number.isFinite(refRc.medianDays)
        ? `回本的那些里中位第 ${refRc.medianDays} 天（${refRc.horizon} 日这一档）`
        : `这 ${refRc.n} 次样本在 ${refRc.horizon} 个交易日内一次都没回到成本之上`);
      if (Number.isFinite(refRc.ddMedian)) {
        m.set('REC.dd', `没回本的那些期间还要再扛：中位再跌 ${Math.abs(refRc.ddMedian).toFixed(1)}%，最差一成再跌 ${Math.abs(refRc.ddWorstDecile).toFixed(1)}%`);
      }
    }
  }
  // 加仓与减仓的后果（钱数）。标签只搬事实表里的数，不重算 —— 重算就可能出现
  // 「事实表说多亏 350、正文说多亏 400」这种自相矛盾（§48 的老毛病）
  const actA = A.acts;
  if (actA) {
    const y = (v) => (Number.isFinite(v) ? `${v < 0 ? '-' : ''}${Math.abs(v).toFixed(2)} 元` : '—');
    if (actA.out) {
      m.set('ACT.out', `全卖 ${actA.out.shares} 股会立刻兑现 ${y(actA.out.realized)}`
        + `${Number.isFinite(actA.out.savedDown) ? `；若之后先到下方，这些股少亏 ${Math.abs(actA.out.savedDown).toFixed(2)} 元` : ''}`
        + `${Number.isFinite(actA.out.forgoUp) ? `；若先到上方，少赚 ${Math.abs(actA.out.forgoUp).toFixed(2)} 元` : ''}`);
    }
    if (actA.trim) {
      m.set('ACT.trim', `减一半（${actA.trim.trimShares} 股）立刻兑现 ${y(actA.trim.realized)}`
        + `${Number.isFinite(actA.trim.totalIfStopped) ? `，剩 ${actA.trim.left} 股若也按纪律走合计 ${y(actA.trim.totalIfStopped)}` : ''}`);
      // 「两条路的差额」：清仓那一屏才有，非清仓时不设这个标签（白名单里也不放行）
      if (actA.out && Number.isFinite(actA.trim.totalIfStopped) && Number.isFinite(actA.out.realized)) {
        const gap = actA.out.realized - actA.trim.totalIfStopped;
        m.set('ACT.trimCut', `全卖与只减一半的差额 ${Math.abs(gap).toFixed(2)} 元`
          + `（减半这条路${gap > 0 ? '多亏' : '少亏'}这么多，留着的半仓是在赌反弹）`);
      }
      if (Number.isFinite(actA.trim.evCost)) {
        m.set('ACT.trimEv', `减半的期望代价 ${y(actA.trim.evCost)}（正数是放弃的期望收益，负数是躲掉的期望亏损）`);
      }
    }
    if (actA.add) {
      m.set('ACT.add', `在 ${actA.add.addPx.toFixed(2)} 元加 ${actA.add.addShares} 股，成本变成 ${actA.add.newCost.toFixed(2)} 元，`
        + `若之后止损，总亏损从 ${y(actA.add.lossBefore)} 变成 ${y(actA.add.lossAfter)}`);
      m.set('ACT.addProb', `加仓不改变「先到止损」的概率${Number.isFinite(actA.add.pDown) ? `（${actA.add.pDown.toFixed(1)}%）` : ''}，它改变的是那一天亏多少`);
    }
    if (actA.addBlocked) {
      m.set('ACT.addNo', '现在不给加仓的钱数，因为加仓四条门槛没凑齐');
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

  /**
   * 今日决策那一组标签。
   *
   * 写标签的原则与前面几组一致：接在「……是 DEC.ev」这种句式里要读得通，所以标签本身
   * 不是一句完整的话，而是「数值 + 单位/含义」。动作那一条特殊 —— 它是一个词，
   * 标签写成带引号的词，正文里读出来就是「今天该做的是「暂时不动手」」。
   */
  const dec = A.decision;
  if (dec) {
    const p2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : '—');
    const rr = (v) => (Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(2)} 个风险单位` : '—');
    const ci = (c) => (Array.isArray(c) ? `${Math.round(c[0])}% 到 ${Math.round(c[1])}%` : '—');
    m.set('DEC.action', `「${ACTION_LABEL[dec.stance?.side] ?? dec.stance?.side ?? '—'}」`);
    m.set('DEC.r', `一个风险单位约 ${p2(dec.close - dec.down.price)} 元，也就是 ${Math.abs(dec.down.pct).toFixed(2)}% 的跌幅`);
    m.set('DEC.down', dec.down.synthetic
      // 止损已跌破时这里是 ATR 兜出来的临时尺度：不写清，正文里「跌破就走」会和
      // 【我的持仓】那句「已跌破止损位」直接打架 —— 同一屏两个止损，用户没法执行
      ? `${p2(dec.down.price)} 元（这是按 ATR 兜的临时尺度，不是你原本的止损位，原来那道已经跌破了）`
      : `${p2(dec.down.price)} 元，跌破就走`);
    m.set('DEC.up', `${p2(dec.up.price)} 元，上方那道压力（比现价高 ${dec.up.pct.toFixed(2)}%）`);
    // 这条只在「止损已跌破」时出现：它顶替止损位当「往下还有多远」的尺子，
    // 措辞必须自带身份，不能让人读成「你的止损又变了一个数」
    if (dec.down?.synthetic) {
      m.set('D.atr', `${p2(dec.down.price)} 元，按一天平均波动幅度的一点五倍兜出来的临时尺度`);
    }
    m.set('DEC.ratio', `赚的空间是亏的空间的 ${p2(dec.ratio)} 倍`);
    m.set('DEC.beWin', `${p2(dec.ev.beWin)}%`);
    m.set('DEC.ev', `平均 ${rr(dec.ev.point)}，区间 ${rr(dec.ev.low)} 到 ${rr(dec.ev.high)}`);
    // 三档持有期各自的结论：只在两档以上算出来时才设标签
    {
      const rows = Array.isArray(dec.byHorizon) ? dec.byHorizon.filter((x) => x?.ok) : [];
      if (rows.length >= 2) {
        const short = { wait: '等', 'build-trial': '小仓试', build: '可以建仓', add: '可以加', hold: '拿着', trim: '减半', exit: '清仓' };
        const same = rows.every((x) => x.stance?.side === rows[0].stance?.side);
        m.set('DEC.byHz', `${same ? '三档结论一致' : '三档结论不一致'}：`
          + rows.map((x) => `${x.horizon} 日档${short[x.stance?.side] ?? x.stance?.side}${x.isPrimary ? '（默认）' : ''}`).join('、')
          + `${same ? '' : `；差别只来自频率，价位是同一组`}`);
      }
    }
    m.set('DEC.win', `${Number.isFinite(dec.trees?.find((t) => t.horizon === dec.primaryHorizon)?.winShare)
      ? Math.round(dec.trees.find((t) => t.horizon === dec.primaryHorizon).winShare) : '—'}%`);
    m.set('DEC.size', `最多 ${p2(dec.sizing?.maxPositionPct)}% 的仓位`);
    // 大盘折扣那一行：指代的是「为什么这个数比算式小」，没有它模型只能说「仓位被调整过」，说不出为什么
    if (Number.isFinite(dec.sizing?.regimeScale) && dec.sizing.regimeScale < 1) {
      const s = dec.sizing;
      // 仓位与比例都已经是 1~2 位小数，按原样印：15.50% 这种写法在事实表里是 15.5%，
      // 同一屏两种写法会让人以为不是同一个数
      const nz = (v) => (Number.isFinite(v) ? String(Math.round(v * 100) / 100) : '—');
      m.set('DEC.sizeWhy', s.regimeCapped
        ? `${s.regimeLabel ?? '当前大盘档'}下这一档的期望只有全样本的 ${nz(s.regimeRatio)} 倍（${s.regimeN} 次样本），`
          + `缩仓最多缩一半，所以按 ${nz(s.regimeScale)} 倍缩到 ${nz(s.maxPositionPct)}%，不缩是 ${nz(s.basePositionPct)}%`
        : `${s.regimeLabel ?? '当前大盘档'}下同一套赔率的期望是全样本的 ${nz(s.regimeRatio)} 倍（${s.regimeN} 次样本），`
          + `仓位据此缩到 ${nz(s.maxPositionPct)}%，不缩是 ${nz(s.basePositionPct)}%`);
    }
    m.set('DEC.h', `${dec.primaryHorizon} 个交易日`);
    if (dec.regime?.veto) m.set('DEC.veto', '当前大盘档位下这套赔率是负的');
    // 一致预期：标签必须带上基准（最近一次 vs 全部中位）与「会不会改结论」，
    // 否则模型会把「+36% 空间」说成加仓理由，而规则里它根本不参与
    if (dec.consensus) {
      const c = dec.consensus;
      const basis = c.basis === 'recent' ? '最近一次预期' : '全部目标价的中位';
      m.set('DEC.consensus', `${c.target} 元（${basis}，${c.n} 家，最新 ${c.latestDate ?? '日期不详'}），`
        + `比现价${c.gapPct > 0 ? '高' : '低'} ${Math.abs(c.gapPct)}%；`
        + (!c.usable
          ? (c.stale ? `最近一份报告已过 ${c.ageDays ?? '?'} 天，按过期处理，不参与结论` : `只有 ${c.n} 家给过目标价，按噪声处理，不参与结论`)
          : (c.gapPct <= 0
            ? '共识看不到上行空间，所以标准仓降成试仓；它只降这一档，不否决买入'
            : '这一条不改结论：机构看到空间不构成加仓理由')));
    }
    // 财务否决：标签要带「几条硬伤、哪一条」，否则模型只能说「财务不行」而说不出是什么
    if (dec.finance) {
      const f1 = dec.finance.hits?.[0] ?? null;
      m.set('DEC.financeBlock', `${dec.finance.hard} 条报表硬伤${f1 ? `（例如「${f1.text}」）` : ''}`
        + '—— 规则是两条以上就不买、不加仓；它说的是这门生意，不是价格，所以技术上反弹不代表该买，'
        + '而已经持有的要不要减仍看止损与赔率');
    }
    // 修订方向：写明是谁、从多少改到多少、会不会改结论
    const rv = dec.consensus?.revision;
    if (rv && Number.isFinite(rv.pct)) {
      m.set('DEC.revision', `${rv.institution ? `${rv.institution} ` : ''}${rv.date ?? '日期不详'} 那份研报把目标价从 ${rv.from} 改成 ${rv.to} 元，`
        + `${rv.pct > 0 ? '上调' : '下调'} ${Math.abs(rv.pct)}%；`
        + (rv.cut ? '下调超过一成，所以标准仓降成试仓' : '幅度不到一成，不改结论'));
    }
    // 事件否决：标签要带「哪一条、几天前」，否则模型只能说「因为公告」而说不出是什么事
    if (dec.risk?.veto) {
      const it = dec.risk.items?.[0] ?? null;
      m.set('DEC.riskVeto', `${it ? `${it.date} 的「${it.risk}」（${it.ageDays} 天前）` : `${dec.risk.days} 天内的硬风险`}`
        + `—— 规则是最近 ${dec.risk.days} 天内有立案调查／平仓风险／退市风险就不建仓、不加仓；`
        + '它说的是事情，不是价格，所以要不要减仍看止损与赔率');
    }
    const tree = dec.trees?.find((t) => t.horizon === dec.primaryHorizon);
    if (tree) {
      const sc = (t) => `先到上方的机会 ${Number.isFinite(t.pUp) ? t.pUp.toFixed(1) : '—'}%`
        + `（区间 ${ci(t.ciUp)}，样本 ${t.n} 次）`;
      m.set('SC.up', sc(tree));
      m.set('SC.down', `先到下方的机会 ${Number.isFinite(tree.pDown) ? tree.pDown.toFixed(1) : '—'}%`
        + `（区间 ${ci(tree.ciDown)}，样本 ${tree.n} 次）`);
      m.set('SC.flat', `两边都没碰的机会 ${Number.isFinite(tree.pFlat) ? tree.pFlat.toFixed(1) : '—'}%`);
      m.set('SC.both', `同一天两条线都碰到的有 ${tree.both} 次`);
      m.set('SC.upAfter', `先到上方的那些里，到期末仍高于起点的占 ${Number.isFinite(tree.upHoldPct) ? Math.round(tree.upHoldPct) : '—'}%`);
      m.set('SC.downAfter', `先到下方的那些里，到期末仍在起点之下的占 ${Number.isFinite(tree.downHoldPct) ? Math.round(tree.downHoldPct) : '—'}%`);
      if (Number.isFinite(tree.downWorseMedian)) {
        m.set('SC.downWorse', `止损之后到期末，最低收盘价中位还在止损价下方 ${Math.abs(tree.downWorseMedian).toFixed(1)}%`
          + `（最差一成还在下方 ${Math.abs(tree.downWorseWorst ?? 0).toFixed(1)}%）；另有 ${Number.isFinite(tree.downHoldPct) ? Math.round(100 - tree.downHoldPct) : '—'}% 砍完又收回起点之上`);
      }
    }
    for (const t of dec.trees ?? []) {
      if (t.horizon === dec.primaryHorizon) continue;
      m.set(`SC${t.horizon}.up`, `拿 ${t.horizon} 个交易日，先到上方的机会 ${Number.isFinite(t.pUp) ? t.pUp.toFixed(1) : '—'}%（样本 ${t.n} 次）`);
      m.set(`SC${t.horizon}.down`, `拿 ${t.horizon} 个交易日，先到下方的机会 ${Number.isFinite(t.pDown) ? t.pDown.toFixed(1) : '—'}%`);
    }
    if (dec.regime?.now) {
      m.set('REG.p', `历史上${dec.regime.label}时，同样的两个距离先到上方的机会 ${Number.isFinite(dec.regime.pUp) ? dec.regime.pUp.toFixed(1) : '—'}%`
        + `（样本 ${dec.regime.n} 次）`);
      m.set('REG.veto', dec.regime.veto ? '这一档把结论降了一档' : '这一档没有推翻结论');
    }
    for (const w of dec.watch ?? []) {
      if (!w.role) continue;
      m.set(`W.${w.role}`, `${p2(w.price)} 元`);
    }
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
 * @param {{buyGate?:string, sellGate?:string, stance?:{side:string,key:string}}} [opts]
 *   `buyGate` 是代码算出的财务层结论；`sellGate` 是公司层面的结论；`stance` 是今日决策的动作。
 *   给了就把 buy / add / sell 三问压回与它一致的范围内 —— 只压不改文字。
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
  // caveat 是可选的：模型没写不该算「丢了东西」。以前无条件走 keep()，
  // 于是每一份没带 caveat 的合规输出都被记一次丢弃，dropped 就失去了「模型漏答」这个含义
  const caveat = typeof obj.caveat === 'string' ? keep(obj.caveat) : null;

  /**
   * 结论段与三条走法。
   *
   * 动作本身不在这里收：它来自 A.decision.stance，是程序按固定规则算出来的。
   * 模型这一层只写「为什么是它」与「三条走法各怎么办」—— 它写成什么样都不会改掉动作，
   * 所以这里只做文本校验，不做判定。
   */
  // 没给 decision 时不要走 keep()：它会按「给了一个非字符串」记一次丢弃，
  // 于是老格式（没有这一段的模型输出）会被算成丢了东西，测试里表现为 dropped 多一
  const decisionText = typeof obj.decision?.text === 'string' ? keep(obj.decision.text) : null;
  const decision = decisionText ? { text: decisionText } : null;
  const paths = [];
  if (Array.isArray(obj.paths)) {
    for (const item of obj.paths) {
      const sc = String(item?.sc ?? '').toLowerCase();
      if (!SC_ORDER.includes(sc) || paths.some((x) => x.sc === sc)) { dropped += 1; continue; }
      // 非字符串的文本由 keep() 记一次丢弃，这里不能再记一遍，
      // 否则同一条错内容会被算成「丢了两样东西」
      if (typeof item?.text !== 'string') { keep(item?.text); continue; }
      const text = keep(item.text);
      if (!text) continue;
      paths.push({ sc, text });
    }
    // 顺序固定：上、下、平三行在界面上是并排的三张卡，顺序变了就没法跟概率图对齐
    paths.sort((a, b) => SC_ORDER.indexOf(a.sc) - SC_ORDER.indexOf(b.sc));
  }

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
  // 档次表必须覆盖 ADVICE_VERDICT 里的每一个词：漏一个，RANK[x] 就是 undefined，
  // 上下限会被静默跳过（模型说「可以」也拦不住）。docs/P3 §57 与 test-narrate 都有这条不变式。
  // 同档的词只是说法不同 —— 「等回踩」与「等放量确认」都是等，跨档才代表判断变了。
  const RANK = { 可以: 0, 小仓可以: 0.5, 等放量确认: 1, 等回踩: 1, 等一下: 1.5, 不行: 2 };
  /** 卖点的乐观程度：继续拿 > 分批减 > 该卖 */
  const RANK_SELL = { 继续拿: 0, 分批减: 1, 先减一半: 1, 该卖: 2, 清仓: 2 };
  /**
   * 程序结论给 buy / add / sell 三问设的上下限。
   *
   * 为什么这三问要跟【今日结论】对齐：一份解读里最刺眼的矛盾是「summary 说先别动手，
   * buy 说可以」。以前只拦财务层那一侧（buy 不许比报表更乐观），而技术面的结论
   * 那时由模型自己拿主意，拦不住。现在结论由 decision.js 算出，就能一并拦。
   * 只设上下限、不改文字：模型仍然可以更保守（说「不行」永远比说「可以」安全）。
   *
   * `build-trial`（只肯冒一次小错）的上限是「小仓可以」而不是「等一下」：
   * 程序说可以小仓试，正文却说「等一下」，用户读到的是自相矛盾。
   */
  const BUY_CEIL = {
    build: '可以', 'build-trial': '小仓可以', add: '可以', hold: '等一下', wait: '等一下', trim: '不行', exit: '不行',
  };
  const ADD_CEIL = {
    build: '可以', 'build-trial': '小仓可以', add: '可以', hold: '等一下', wait: '等一下', trim: '不行', exit: '不行',
  };
  const SELL_FLOOR = { exit: '该卖', trim: '分批减' };
  const side = opts.stance?.side ?? null;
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
      // 同一只票不能一边说不能买、一边说可以补。
      // 判据用档次而不是某个具体的词：词表里「可以」「小仓可以」都比「等一下」乐观，
      // 写死 `verdict === '可以'` 的话，「小仓可以」就从这条闸门底下溜过去了
      if (q === 'add' && gate === '不行' && RANK[verdict] !== undefined && RANK[verdict] < RANK['等一下']) {
        verdict = '等一下';
        downgraded += 1;
      }
      // 与【今日结论】对齐：动作说别动手，buy 就不许写「可以」
      const ceil = q === 'buy' ? BUY_CEIL[side] : q === 'add' ? ADD_CEIL[side] : null;
      if (ceil && RANK[verdict] !== undefined && RANK[verdict] < RANK[ceil]) {
        verdict = ceil;
        downgraded += 1;
      }
      // 公司已经在实质变坏时，不许说「继续拿」—— 更保守（该卖）是允许的
      if (q === 'sell' && RANK_SELL[sgate] !== undefined && RANK_SELL[verdict] !== undefined
        && RANK_SELL[verdict] < RANK_SELL[sgate]) {
        verdict = sgate;
        downgraded += 1;
        downgradedSell += 1;
      }
      // 结论说要减或要走时，sell 不许说「继续拿」
      const floorSell = SELL_FLOOR[side];
      if (q === 'sell' && floorSell && RANK_SELL[verdict] !== undefined && RANK_SELL[verdict] < RANK_SELL[floorSell]) {
        verdict = floorSell;
        downgraded += 1;
        downgradedSell += 1;
      }
      /**
       * 「最大的风险在哪一问」也要跟两道门对齐。
       *
       * 不改的后果很具体：程序判了「公告有立案调查」或「报表两处硬伤」，
       * 五问里风险那一行却写「没有明显风险」—— 同一屏上一个说有事、一个说没事。
       * 这道门以前不存在，因为它是唯一一问「不回答问题、只报告环境」的。
       *
       * 只在这一问上强制：门是代码判的，词表里那几个面是互斥的单选，
       * 让模型保留「估值面」会把门遮掉；它想补的解释写在 text 里。
       */
      const forcedRisk = opts.riskVeto ? '公告面' : (opts.financeBlock ? '财务面' : null);
      if (q === 'risk' && forcedRisk && verdict !== forcedRisk) {
        verdict = forcedRisk;
        downgraded += 1;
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
    // 结论与三条走法：动作只由程序给，模型这两段只是解释
    decision,
    paths,
    advice,
    why,
    observations,
    // 模型漏解释的术语由程序补齐（正文里出现过才补），见 TERMS 的说明
    glossary: explainTerms({ summary, why, observations, advice, glossary }),
    caveat,
  };
  const empty = !summary && why.length === 0 && observations.length === 0 && advice.length === 0
    && !decision && paths.length === 0;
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
export async function narrate({ llm, provider, model, factsText, ids, labels, signal, buyGate: gate, sellGate: sgate, stance = null, riskVeto = false, financeBlock = false, timeoutMs = DEFAULT_TIMEOUT_MS, reasoningEffort = undefined, maxTokens = MAX_OUTPUT_TOKENS }) {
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
      messages: [{ role: 'user', content: [{ type: 'text', text: buildPrompt(factsText, { side: stance?.side ?? null }) }] }],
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

    const checked = validateNarration(text, ids, { buyGate: gate, sellGate: sgate, stance, riskVeto, financeBlock });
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
        decision: checked.narration.decision ? { text: nh(checked.narration.decision.text) } : null,
        paths: (checked.narration.paths ?? []).map((p) => ({ ...p, text: nh(p.text) })),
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












