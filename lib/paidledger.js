/**
 * 付费数据台账：这一天，每一样付费数据到底做了什么。
 *
 * 为什么要有它。用户的原话是「付费分析感觉和免费差不多」。这句话有两种可能：
 * 一是付费数据真的没用上，二是用上了但用户看不见 —— 界面上每一项付费数据都有自己的
 * 一小块（诊断、估值、资金流、龙虎榜…），可「它有没有改变今天的动作」这件事，
 * 从哪一块都看不出来。这一层就是把这件事摊开：谁改了动作、谁只做参照、谁没取到。
 *
 * 三条纪律：
 * ① 只写代码里**真的**接进结论的东西。这里不是营销页，标「改了动作」的必须能在
 *    `lib/decision.js` 里找到对应的那道门或那一档降级；找不到的一律归「只做参照」。
 * ② 免费档要能答「差在哪」：付费没开时，台账说清哪几项根本不存在，而不是假装为零。
 * ③ 不给金额、不给评分。这一层只说「用没用上」，数值在各自的小块里。
 */

/**
 * 台账里的每一行。
 *
 * `role` 是**代码里的实际角色**，不是宣传口径：
 * - `gate` 会否决动作（`wait-*`／`hold-*`）——对应 `lib/decision.js` 的 `riskVeto` / `financeBlock`
 * - `downgrade` 会把标准仓降成试仓 ——对应 `build-consensus` / `build-consensus-cut`
 * - `observe` 只出现在页面上与事实表里，不参与动作
 */
export const LEDGER_ROWS = [
  { key: 'announcements', label: '公告风险', role: 'gate' },
  // 解禁／减持也来自公告，但角色是「降档」不是「否决」—— 台账必须跟代码一致
  { key: 'supply', label: '解禁与减持', role: 'downgrade' },
  { key: 'finance', label: '财务体检', role: 'gate' },
  { key: 'reports', label: '一致预期', role: 'downgrade' },
  { key: 'rating', label: '看空评级', role: 'downgrade' },
  { key: 'diagnosis', label: '个股诊断', role: 'observe' },
  { key: 'valuation', label: '估值分位', role: 'observe' },
  { key: 'flow', label: '资金流', role: 'observe' },
  { key: 'margin', label: '融资融券', role: 'observe' },
  { key: 'dtBoard', label: '龙虎榜', role: 'observe' },
  { key: 'holders', label: '股东户数', role: 'observe' },
  { key: 'sentiment', label: '舆情', role: 'observe' },
  { key: 'inst', label: '机构调研', role: 'observe' },
];

/** 付费档里哪些字段算「有数据」。空对象/空数组都算没有 —— 接口会把失败的项塞成 {} */
const has = (v) => {
  if (v === null || v === undefined) return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.keys(v).length > 0;
  return true;
};

/**
 * 把「公告风险」这一项翻译成一句话。
 *
 * 只有 `decision.risk.veto` 为真时才算「改了动作」—— 有公告不等于有风险，
 * 把「发了 20 条公告」写成「挡住买入」是吓人，不是描述。
 */
function annRow(iv, dec) {
  if (dec?.risk?.veto) {
    const it = dec.risk.items?.[0] ?? null;
    const tail = it ? `${it.date} 的「${it.risk}」` : '有硬风险';
    // 台账记的是「有没有改变动作」。结论已经是「等」的时候，这道门只是把同一件事又说了一遍 ——
    // sz002739 就是一个例子：财务门命中 2 条硬伤，但结论本来是 wait-ev（赔率算不过账），
    // 动作一个字都没变。写成「改了动作」会让用户以为不买是财报挡的。
    const own = /risk-event|finance|supply|rating/.test(String(dec?.stance?.key ?? ''));
    return own
      ? { effect: 'veto', text: `${tail} → 不建仓、不加仓` }
      : { effect: 'observe', text: `${tail}，但结论本来就是「${dec?.stance?.note ? '按赔率算不过账' : '不动手'}」—— 这道门没有额外改变动作` };
  }
  const n = iv.announcements?.n ?? 0;
  if (!n) return { effect: 'observe', text: '没取到公告' };
  return { effect: 'observe', text: `${n} 条公告里没有硬风险` };
}

/**
 * 财务体检这一项。
 *
 * 「等一下」不算改动作：它混着「估值 85 分位偏贵」，按规则只压解读的语气、不动程序的动作
 * （见 `lib/analysis.js` 里那段注释）。台账必须跟代码一致，不能把「压语气」说成「改动作」。
 */
function financeRow(iv, dec) {
  const g = iv.buyGate;
  if (!g) return { effect: 'observe', text: '没取到财报' };
  // 条数以决策层那一份为准：`decision.finance` 是真正进门时用的那个数。
  // 两边不一致时（例如快照被复用、buyGate 后来重算过），台账必须跟门走，否则会出现
  // 「判了不行，但台账写 0 条硬伤」这种自打嘴巴的句子
  if (dec?.finance) {
    const n = Number.isFinite(dec.finance.hard) ? dec.finance.hard : (g.hard ?? 0);
    const key = String(dec?.stance?.key ?? '');
    if (key.includes('finance')) return { effect: 'veto', text: `${n} 条报表硬伤 → 不买、不加仓` };
    return {
      effect: 'observe',
      text: `命中 ${n} 条报表硬伤，但结论是「${dec?.stance?.side === 'wait' ? '等' : key || '按别的规则'}」—— 这道门没有额外改变动作`,
    };
  }
  if (g.verdict === '等一下') return { effect: 'observe', text: '判「等一下」，只压解读语气，不改动作' };
  return { effect: 'observe', text: `判「${g.verdict}」` };
}

/**
 * 一致预期这一项：两处降级都算「改了动作」，但必须分清是哪一处 ——
 * 一个说「目标价在现价下面」，一个说「最近一份研报在下调」，用户会问「凭什么」。
 */
function reportsRow(iv, dec) {
  const c = dec?.consensus;
  if (!c) return { effect: 'observe', text: '没取到研报' };
  const key = dec?.stance?.key ?? '';
  if (key === 'build-consensus') return { effect: 'downgrade', text: `目标价低于现价 ${Math.abs(c.gapPct)}% → 降成试仓` };
  if (key === 'build-consensus-cut') {
    const rv = c.revision ?? null;
    return { effect: 'downgrade', text: `最新研报下调目标价 ${Math.abs(rv?.pct ?? 0)}% → 降成试仓` };
  }
  if (!c.usable) {
    return { effect: 'observe', text: c.stale ? '研报过期，按规则不参与' : `只有 ${c.n} 家，按噪声处理` };
  }
  // 目标价被下调过、但结论本来就不是建仓：降档无处可降。
  // 不写这一句，台账就只会说「目标价比现价高 24.9%，不改结论」——
  // 而事实表里明明印着「最新一份研报下调 15.2%」，两处对不上，读者会以为台账漏了一条
  const rv = c.revision ?? null;
  if (rv?.cut) {
    return {
      effect: 'observe',
      text: `目标价比现价高 ${c.gapPct}%；最新一份研报下调 ${Math.abs(rv.pct)}%，`
        + '但今天的动作不是建仓，降档无处可降 —— 这一步没有改变动作',
    };
  }
  return { effect: 'observe', text: `目标价比现价高 ${c.gapPct}%，不改结论` };
}

/**
 * 解禁与减持：只有真降了档才算「改了动作」。
 *
 * 注意与「公告风险」分开：同一批公告里，立案调查是否决、解禁是降档，
 * 合并成一行会让用户以为所有公告都在挡他买。
 */
function supplyRow(iv, dec) {
  const p = dec?.pressure?.supply ?? null;
  const key = dec?.stance?.key ?? '';
  if (key === 'build-supply') {
    const it = p?.items?.[0] ?? null;
    return { effect: 'downgrade', text: it ? `${it.date} 的「${it.risk}」→ 降成试仓` : '有解禁或减持 → 降成试仓' };
  }
  if (key === 'hold-supply') return { effect: 'downgrade', text: '有解禁或减持 → 不加仓' };
  if (p?.hit) return { effect: 'observe', text: '有解禁或减持，但结论本来就不是买方向' };
  return { effect: 'observe', text: '公告里没有解禁或减持' };
}

/** 看空评级：同上，只有真降了档才算改了动作 */
function ratingRow(iv, dec) {
  const p = dec?.pressure?.rating ?? null;
  const key = dec?.stance?.key ?? '';
  if (key === 'build-rating') {
    const it = p?.items?.[0] ?? null;
    return { effect: 'downgrade', text: it ? `${it.institution ?? '某券商'}给「${it.rating}」→ 降成试仓` : '有看空评级 → 降成试仓' };
  }
  if (key === 'hold-rating') return { effect: 'downgrade', text: '有看空评级 → 不加仓' };
  if (p?.hit) return { effect: 'observe', text: '有看空评级，但结论本来就不是买方向' };
  return { effect: 'observe', text: '研报里没有减持或卖出评级' };
}

/**
 * 生成台账。
 *
 * @param {object} A `collectAnalysis()` 的返回（只需要 `iv` 与 `decision`）
 * @returns {{changed:Array<{key:string,label:string,effect:string,text:string}>,
 *   observe:Array<string>, absent:Array<string>, free:boolean}|null}
 *   付费没开时返回 null —— 免费档不该有「付费数据一项都没用上」这种句子，
 *   那读起来像「付费没用」，而事实是「没付费」
 */
export function paidLedger(A = {}) {
  const iv = A.iv;
  if (!iv || iv.ok === false) {
    // 配置了付费但取数失败：这也是要说的，且和「没付费」不是一回事
    return iv && iv.ok === false
      ? { changed: [], observe: [], absent: LEDGER_ROWS.map((r) => r.label), failed: true }
      : null;
  }
  // `A.iv` 是**数据本身**（`collectAnalysis` 里存的是 `iv.data`），不是外层快照对象。
  // 这里曾经写成 `iv.data ?? {}`，于是永远拿到空对象 —— 台账在真实付费数据上也只会说
  // 「3 项只做参照」，把「付费没改变动作」变成了一句写死的话。两种形状都接住。
  const d = (iv.ok === true || iv.ok === false ? iv.data : null) ?? (iv.data ?? iv);
  const dec = A.decision ?? null;
  // details 保留每一行自己的说明（含「命中但没改变动作」这种），
  // observe 仍然只放标签：界面拿标签就够，事实表要文字时才读 details
  const out = { changed: [], observe: [], absent: [], details: [] };
  for (const row of LEDGER_ROWS) {
    let r = null;
    if (row.key === 'announcements') r = annRow(d, dec);
    else if (row.key === 'finance') r = financeRow(d, dec);
    else if (row.key === 'reports') r = reportsRow(d, dec);
    else if (row.key === 'supply') r = supplyRow(d, dec);
    else if (row.key === 'rating') r = ratingRow(d, dec);
    else if (!has(d[row.key])) { out.absent.push(row.label); continue; }
    else r = { effect: 'observe', text: '' };

    out.details.push({ key: row.key, label: row.label, effect: r.effect, text: r.text ?? '' });
    if (r.effect === 'veto' || r.effect === 'downgrade') {
      out.changed.push({ key: row.key, label: row.label, effect: r.effect, text: r.text });
    } else {
      out.observe.push(row.label);
    }
  }
  return out;
}

/**
 * 一句话总结，给界面与事实表共用。
 *
 * 为什么单独抽出来：界面、事实表、文案三处都要这句，各写一遍必然三处不一致 ——
 * 而「付费到底做了什么」恰恰是最不该自相矛盾的一句话。
 */
/**
 * 「门开了、动作却没变」时补一句为什么。
 *
 * 场景：财务门判了「不行」，但今天的结论本来就不是建仓/加仓（等、减、清都在禁止的那一侧）。
 * 只写「没有改变动作」会让读者以为付费数据白拿了 —— 实际是**这道门与当前方向重合**。
 * 反过来，若结论是建仓/加仓，这道门会真的否决，那时 `changed` 非空，不会走到这里。
 */
function overlapNote({ side, gates } = {}) {
  const fired = [];
  if (gates?.finance) fired.push('财务体检');
  if (gates?.risk) fired.push('公告硬风险');
  if (!fired.length) return '';
  if (!['wait', 'trim', 'exit'].includes(side)) return '';
  return `；${fired.join('与')}判了「不行」，而今天的结论本来就不会是建仓或加仓 —— `
    + '它与当前方向重合，所以动作没变。这不是这条数据没用，是它没有改变本来该做的事';
}

export function ledgerLine(L, opts = {}) {
  if (!L) return null;
  if (L.failed) return '付费数据这次没取到，所以今天这一屏与免费档相同';
  const n = L.changed.length;
  if (!n) {
    return (L.observe.length
      ? `付费数据今天没有改变动作（${L.observe.length} 项只做参照）`
      : '付费数据今天没有可取的内容，这一屏与免费档相同') + overlapNote(opts);
  }
  return `付费数据今天改了 ${n} 处动作：${L.changed.map((c) => `${c.label}（${c.text}）`).join('；')}`;
}
