/**
 * 提醒阈值的建议器。
 *
 * 用户的原话：「可以配置一些提醒项，最好可以介入 ai，让 ai 填写提醒项的值，我再进行微调」。
 *
 * 这里的分工刻意定成这样：
 * ① 价位候选全部由代码算（`buildLevels` 的支撑/压力 + ATR 通道），模型不许自己造数；
 * ② 模型只做一件事：从候选里挑「哪一档支撑当下方的低价提醒、哪一档压力当上方的高价提醒」，
 *    并给一句理由；
 * ③ 模型挑不出来 / 调不通 / 挑回来的编号不在候选里，就退回「最近且至少 1 个 ATR」的那一档，
 *    并把 source 标成 code —— 界面据此显示「按位置自动填的」而不是假装模型给过建议。
 *
 * 为什么不让模型直接给数字：提醒是**会被执行**的东西（弹了就该看一眼），
 * 一个模型拍出来的 8.66 与图表上真实存在的支撑位没有任何关系，用户微调时也无从判断该信谁。
 */
// levels.js 里的 round2 是模块私有的：不为了一个取整函数去改它的导出面
const round2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);

/** ATR 距离下限：比这更近的位不是「位」，是噪音 */
export const MIN_ATR = 1;
/** 百分比上限：太远的提醒（-25%）对盯盘没用，反而每天占着一个不响的配置 */
export const MAX_PCT = 12;
/** 候选最多给几条：给模型三个选项足够了，给多了它就挑中间那个 */
export const MAX_CANDIDATES = 3;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const round1 = (v) => (isNum(v) ? Math.round(v * 10) / 10 : null);

/**
 * 从位置表里挑出可以当提醒的候选。
 *
 * @param {{levels: object, close: number, cost?: number|null}} args
 *   levels  buildLevels() 的返回（含 support / resistance / atr）
 * @returns {{low: Array, high: Array, back: boolean, atr: number|null, close: number|null}}
 *   每一条候选是 `{ id, price, distPct, note }`，价格与距离都是代码算的
 */
export function buildAlertCandidates({ levels, close, cost = null } = {}) {
  const c = isNum(close) ? close : (isNum(levels?.close) ? levels.close : null);
  if (!isNum(c) || c <= 0) return { low: [], high: [], back: false, atr: null, close: null };
  const atr = isNum(levels?.atr) && levels.atr > 0 ? levels.atr : null;

  /** 距离够不够远：有 ATR 就按 ATR 判，没有就按百分比判 */
  const farEnough = (dAtr, dPct, side) => {
    if (atr !== null) {
      if (dAtr === null) return Math.abs(dPct) >= 2;
      return side === 'down' ? dAtr <= -MIN_ATR : dAtr >= MIN_ATR;
    }
    return side === 'down' ? dPct <= -2 : dPct >= 2;
  };
  const inRange = (dPct, side) => (side === 'down' ? dPct >= -MAX_PCT : dPct <= MAX_PCT);

  const pick = (list, side) => (Array.isArray(list) ? list : [])
    .filter((x) => isNum(x.price) && x.price > 0 && isNum(x.distPct))
    .filter((x) => farEnough(x.distAtr, x.distPct, side) && inRange(x.distPct, side))
    .slice(0, MAX_CANDIDATES)
    .map((x) => ({ id: x.id, price: round2(x.price), distPct: round1(x.distPct), note: x.note ?? '' }));

  let low = pick(levels?.support, 'down');
  let high = pick(levels?.resistance, 'up');

  // 一条候选都没有（比如刚上市、K 线不够）时用 ATR 通道兜底。
  // 兜底值同样是算出来的，不是拍出来的 —— 界面会标「按波动算的」。
  if (atr !== null) {
    if (low.length === 0) {
      low = [{ id: 'S.atr2', price: round2(c - 2 * atr), distPct: round1((-2 * atr / c) * 100), note: '2 倍 ATR 通道' }];
    }
    if (high.length === 0) {
      high = [{ id: 'R.atr2', price: round2(c + 2 * atr), distPct: round1((2 * atr / c) * 100), note: '2 倍 ATR 通道' }];
    }
  }

  // 回本提醒只在「现在亏着、成本高于现价」时有意义：已经赚着的时候它永远不会触发
  const back = isNum(cost) && cost > c;
  return { low, high, back, atr: atr === null ? null : round2(atr), close: round2(c) };
}

/**
 * 代码的默认选择：最近的那一档。
 *
 * 为什么默认是最近而不是最远：提醒的用途是「到了我看一眼」，不是「到了我抄底」。
 * 太远的档位等于没有提醒。
 *
 * @param {object} cand buildAlertCandidates() 的返回
 * @returns {{low: number|null, high: number|null, pctDown: number|null, pctUp: number|null, back: boolean}}
 */
export function pickDefault(cand) {
  const low = cand?.low?.[0] ?? null;
  const high = cand?.high?.[0] ?? null;
  return {
    low: low ? low.price : null,
    high: high ? high.price : null,
    // 幅度提醒与价位提醒同源：-3% 就是那一档支撑的距离，不会出现「价位说 -2%、幅度说 -5%」
    pctDown: low ? Math.max(0.1, round1(Math.abs(low.distPct))) : null,
    pctUp: high ? Math.max(0.1, round1(Math.abs(high.distPct))) : null,
    back: Boolean(cand?.back),
  };
}

/**
 * 校验模型挑的两个编号。
 *
 * 只认候选里真实存在的 id：模型偶尔会把 `S.ma20` 写成 `S.MA20`，
 * 或者直接编一个 `S.support1`。后者必须当失败处理，否则界面会拿到一个
 * 候选表里不存在的价位，用户看到的「AI 填的 8.88」在图上找不到。
 *
 * @param {any} pick 模型输出的对象
 * @param {object} cand buildAlertCandidates() 的返回
 * @returns {{ok: boolean, low?: object, high?: object, reason?: string, error?: string}}
 */
export function validatePick(pick, cand) {
  if (!pick || typeof pick !== 'object') return { ok: false, error: '模型没有返回对象' };
  const find = (list, id) => (Array.isArray(list) ? list.find((x) => x.id === id) : undefined);
  const low = find(cand?.low, String(pick.low ?? ''));
  const high = find(cand?.high, String(pick.high ?? ''));
  if (!low) return { ok: false, error: `低价候选里没有「${pick.low}」` };
  if (!high) return { ok: false, error: `高价候选里没有「${pick.high}」` };
  // 上下搞反也算失败：低价必须真的低于现价，否则这条提醒一设上就立刻触发
  if (!(low.price < cand.close) || !(high.price > cand.close)) {
    return { ok: false, error: '挑出来的价格与现价方向不一致' };
  }
  return { ok: true, low, high, reason: typeof pick.reason === 'string' ? pick.reason.slice(0, 80) : '' };
}

/**
 * 让模型从候选里挑，失败就用代码默认值。
 *
 * @param {object} args
 * @param {object} args.llm 宿主 llm 服务（没有就只走代码）
 * @param {string} args.provider
 * @param {string} args.model
 * @param {object} args.cand buildAlertCandidates() 的返回
 * @param {number} [args.cost] 持仓成本
 * @param {number} [args.timeoutMs]
 * @returns {Promise<{low: number|null, high: number|null, pctDown: number|null, pctUp: number|null,
 *   back: boolean, source: 'ai'|'code', reason: string|null, error?: string}>}
 */
export async function suggestAlerts({ llm, provider, model, cand, cost = null, timeoutMs = 45_000, maxTokens = 400 }) {
  const base = pickDefault(cand);
  const canAsk = Boolean(llm && provider && model && (cand?.low?.length || cand?.high?.length));
  if (!canAsk) return { ...base, source: 'code', reason: null };

  const fmt = (list) => list.map((x) => `${x.id} ${x.price}（${x.distPct > 0 ? '+' : ''}${x.distPct}%，${x.note}）`).join('；');
  const prompt = [
    `现价 ${cand.close}。${isNum(cost) && cost > 0 ? `你的成本 ${round2(cost)}（当前${cost > cand.close ? '亏' : '赚'}）。` : '没有持仓成本。'}`,
    `下方的候选支撑（低价提醒只能从这里挑）：${cand.low.length ? fmt(cand.low) : '无'}`,
    `上方的候选压力（高价提醒只能从这里挑）：${cand.high.length ? fmt(cand.high) : '无'}`,
    '',
    '只输出一个 JSON 对象，不要解释、不要代码块：',
    '{"low":"候选编号","high":"候选编号","reason":"一句话说明为什么挑这两档（不超过 40 字）"}',
    '挑选原则：离现价最近的那一档通常最该提醒；距离不到 1 个 ATR 的噪音位不要挑。',
  ].join('\n');

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new Error('timeout')), timeoutMs);
  try {
    const chunks = llm.stream({
      provider,
      model,
      system: '你是一个只做选择题的助手。你只能从给定的候选编号里挑两个，不能自己编价格。',
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      maxTokens,
      signal: ctl.signal,
    });
    let text = '';
    for await (const ch of chunks) if (ch.type === 'text-delta') text += ch.text;
    if (!text.trim()) return { ...base, source: 'code', reason: null, error: '模型没有返回文本' };

    // 模型常常包一层 ```json，或者前面加一句「好的」。只取第一个 { 到最后一个 }
    const a = text.indexOf('{');
    const b = text.lastIndexOf('}');
    if (a < 0 || b <= a) return { ...base, source: 'code', reason: null, error: '模型没有给出 JSON' };
    let parsed = null;
    try { parsed = JSON.parse(text.slice(a, b + 1)); } catch { parsed = null; }
    const v = validatePick(parsed, cand);
    if (!v.ok) return { ...base, source: 'code', reason: null, error: v.error };
    return {
      low: v.low.price,
      high: v.high.price,
      pctDown: Math.max(0.1, round1(Math.abs(v.low.distPct))),
      pctUp: Math.max(0.1, round1(Math.abs(v.high.distPct))),
      back: Boolean(cand.back),
      source: 'ai',
      reason: v.reason || null,
    };
  } catch (err) {
    return { ...base, source: 'code', reason: null, error: String(err?.message ?? err) };
  } finally {
    clearTimeout(timer);
  }
}
