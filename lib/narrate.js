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

/**
 * 默认输出上限。
 *
 * 为什么给到 3000 而不是「一段人话用不了多少」的 700：这个模型开了 reasoning，
 * 思考 token 与正文共用 maxTokens。实测探针（只让回一个 JSON`{"summary":"好"}`）
 * 就吃掉 227 个输出 token；给 700 时真实事实表跑下来正文一个字都没吐出来，
 * 全被思考用完 —— 表现是 end_turn 前就被截断，界面只看到「没有返回任何文本」。
 */
const MAX_OUTPUT_TOKENS = 3000;

/** 默认超时。deepseek 这类模型带上 reasoningEffort 后首字延迟可能十几秒 */
const DEFAULT_TIMEOUT_MS = 45_000;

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
 * 系统提示词。
 *
 * 逐条对着设计文档 §6.1 的八条硬规则写，改动前先想清楚是哪一条被放宽了 ——
 * 这套规则每一条都对应一个具体的失败样本，删掉一条就会重新出现那类输出。
 */
export const SYSTEM_PROMPT = [
  '你是 A 股盘面解读助手。你的唯一工作是把给定的数字翻译成人话。',
  '',
  '硬规则，违反任何一条都算失败：',
  '1. 只能引用【事实表】里已有的数值与编号。不得引入任何未给出的价格、涨跌幅、财务数据、新闻、传闻、机构观点。',
  '2. 不得输出任何自行计算的数字。需要引用数值时只写编号（如 S.lo20、C2.5d），数值由程序填充。',
  '3. 你写的自由文本里不允许出现阿拉伯数字（0-9 与全角０-９）。需要说“三”就写中文数字。',
  '4. 不得给出买入、卖出、加仓、减仓、清仓这类指令。只描述条件、概率、位置。',
  '5. 不得预测点位或涨跌幅。只描述「在什么条件下会怎样」。',
  '6. 【历史形态频率】里每行都带非重叠样本量 n。引用某一行的胜率时，必须在同一句里说明样本量大小：'
    + '表格已给出判定的直接引用判定词；判定为「样本不足」的行不得引用胜率，只能说样本不足。',
  '7. 判定列写着「矛盾」或两种口径结论相反时，不得挑一个方向说，只能写「全历史和当前公司口径结论相反」。',
  '8. 如果事实表里没有值得说的东西，就直说「今天没有明显信号」。不要为了填满格式而编造。',
  '9. 用户是散户，术语第一次出现时用一句大白话解释。',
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
  "summary": "一句话结论，40 字内，不写数字",
  "why": ["一条理由，必须带编号，最多 4 条", "..."],
  "observations": ["接下来观察什么，最多 3 条", "..."],
  "glossary": { "术语": "一句大白话解释；只解释用户可能不懂的，最多 3 条" },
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
  for (const r of A.rows ?? []) if (r?.id) ids.add(r.id);
  for (const b of A.baselines ?? []) if (b?.id) ids.add(b.id);
  // 四条件与形态键也允许被提到：它们是人话里最常见的指代
  for (const b of A.plan?.addWhy ?? []) ids.add(b);
  return ids;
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
 * 校验并清洗模型的返回。
 *
 * 六条规则（设计 §7）在这里落地：
 * ① 入参里的 program 一律不读，调用方用服务端那份；
 * ② 编号必须在事实表里，不存在的整条丢弃；
 * ③ 自由文本含阿拉伯数字 → 打标，界面上降级显示；
 * ④ 空对象不算成功，返回 null 让界面显示「生成失败，可重试」；
 * ⑤ 字段类型不对（比如 why 给了字符串）按空处理，不把脏数据往界面传；
 * ⑥ 任何一条都不过 → 其余字段照常保留。宁可少显示一条理由，也不要整块消失。
 *
 * @param {unknown} raw 模型返回的 JSON 文本或对象
 * @param {Set<string>} ids 合法编号
 * @returns {{narration: object|null, dropped: number, uncheckedNumbers: boolean, parseError: boolean}}
 */
export function validateNarration(raw, ids) {
  let obj = raw;
  let parseError = false;
  if (typeof raw === 'string') {
    try {
      // 模型偶尔会带 ```json 围栏，先剥掉再解析，不要因为围栏就判整次失败
      obj = JSON.parse(raw.replace(/^\s*```(?:json)?\s*/i, '').replace(/```\s*$/, ''));
    } catch {
      return { narration: null, dropped: 0, uncheckedNumbers: false, parseError: true };
    }
  }
  if (!obj || typeof obj !== 'object') {
    return { narration: null, dropped: 0, uncheckedNumbers: false, parseError: true };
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

  const narration = { summary, why, observations, glossary, caveat };
  const empty = !summary && why.length === 0 && observations.length === 0;
  return { narration: empty ? null : narration, dropped, uncheckedNumbers, parseError };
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
 * @param {AbortSignal} [args.signal] 调用方取消（用户关掉卡片）
 * @param {number} [args.timeoutMs] 覆盖默认超时
 * @returns {Promise<object>} 见下方返回值注释
 */
export async function narrate({ llm, provider, model, factsText, ids, signal, timeoutMs = DEFAULT_TIMEOUT_MS }) {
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
      maxTokens: MAX_OUTPUT_TOKENS,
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

    const checked = validateNarration(text, ids);
    return {
      ok: true,
      code: checked.parseError ? 'BAD_JSON' : 'OK',
      narration: checked.narration,
      dropped: checked.dropped,
      uncheckedNumbers: checked.uncheckedNumbers,
      raw: text,
      usage,
      ms,
    };
  } catch (err) {
    const aborted = ctl.signal.aborted;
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
