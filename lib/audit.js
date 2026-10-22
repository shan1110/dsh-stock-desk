/**
 * 一屏自洽检查：把「同一屏上两处互相矛盾」变成可机器判定的断言。
 *
 * 为什么要这个文件。这一版的分析页已经有十来个块，每块各自算自己的数，而矛盾恰恰出在块与块之间 ——
 * 这不是假设：本项目的三次回归全是这一类：
 *
 * ① 五问里「最大的风险」写「没有明显风险」，而公告门与财务门都判了有事；
 * ② 台账写「0 条硬伤」，而同屏的财务体检判了「不行」；
 * ③ 事实表印了一个编号，解读层的白名单里没有它 —— 界面上那个位置永远显示成编号本身。
 *
 * 每一次都是「每块单独看都对，拼在一起不对」。靠人肉复核这种性质的东西迟早会漏，
 * 所以把它写成函数：给定一份分析结果，返回违反的条目，空数组代表自洽。
 *
 * 只做**可判定**的检查：数值相等、方向一致、编号存在。不做「这段话写得好不好」这种判断 ——
 * 那种检查的结果会随措辞变化，运维价值是负的。
 */

import { allowedIds } from './narrate.js';
import { renderFacts } from './facts.js';

/** 浮点比较：这些数都是四舍五入过的，差 0.011 就是「同一个数写了两遍不同结果」 */
const near = (a, b, tol = 0.011) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol;

/** 事实表里长得像编号的串：`S.lo20`、`DEC.ev`、`K.mkt20`、`OP.add` */
// 三段式（`POS.low.1d`）必须先匹配整段：只匹配前两段的话，一条已放行的编号会被误报成未放行
// —— 端到端重放第一次跑起来时就撞上了这个假阳性，真正的 K.stopCap 反倒夹杂在里面。
// 段数不设上限：真实数据里既有 `S.lo20`（两段），也有 `POS.low.1d`（三段），
// 还有 `REG.low.weak.5d`（四段）。之前按两段、再三段地放宽，每次都把真编号截断一次、
// 于是「已放行的编号」被报成未放行 —— 假阳性比漏报更糟，它会让人开始忽略这条检查。
// 只要求首段是「大写字母开头、最长五个字符」，后面的段允许 1~3 段。
const ID_RE = /\b([A-Z][A-Za-z0-9]{0,4}(?:\.[A-Za-z0-9]{1,14}){1,3})\b/g;

/**
 * 从一段正文里扫出全部编号。
 *
 * 抽成函数是为了能单测：三段式（`POS.low.1d`）与两段式（`K.stopCap`）必须都完整匹配 ——
 * 只匹配前两段时，一条已经放行的三段式编号会被误报成「未放行」，
 * 而那种假阳性会让人开始忽略这条检查（端到端重放第一次跑就撞上过）。
 *
 * @param {string} text
 * @returns {string[]} 去重后的编号
 */
export function idsInText(text) {
  const out = new Set();
  if (typeof text !== "string") return [];
  for (const m of text.matchAll(ID_RE)) out.add(m[1]);
  return [...out];
}

/** 买方向的三个动作：出现门的时候它们都不该出现 */
const BUY_SIDES = new Set(['build', 'build-trial', 'add']);

/**
 * 检查一份分析结果是否自洽。
 *
 * @param {object} A collectAnalysis 的 data
 * @returns {{code:string, msg:string}[]} 违反项；空数组表示通过
 */
export function auditAnalysis(A = {}) {
  const out = [];
  const d = A.decision ?? null;
  const side = d?.stance?.side ?? null;
  const key = d?.stance?.key ?? null;

  // ---- ① 两道门与动作：门判了，买方向的词就不该出现
  if (d) {
    if (d.risk?.veto && BUY_SIDES.has(side)) {
      out.push({ code: 'action-vs-risk', msg: `公告门判了硬风险，动作却是「${side}」` });
    }
    if (d.finance && BUY_SIDES.has(side)) {
      out.push({ code: 'action-vs-finance', msg: `财务体检判了「不行」，动作却是「${side}」（${
        (d.finance.hits ?? []).map((h) => h.id ?? h).join('、')}）` });
    }
    // 门的 key 与 side 必须对上：wait-risk-event 却说可以建仓，就是同一个矛盾的另一半
    if (key === 'wait-risk-event' && !d.risk?.veto) {
      out.push({ code: 'risk-key-without-veto', msg: '结论是「被公告挡着」，但公告门没判否决' });
    }
    if (key === 'wait-finance' && !d.finance) {
      out.push({ code: 'finance-key-without-gate', msg: '结论是「被财务挡着」，但财务门没判不行' });
    }
  }

  // ---- ② 改口条件与动作：改口之后的方向必须与现在这一侧讲得通
  if (d && A.invalidation) {
    const inv = A.invalidation;
    const becomes = String(inv.becomes ?? '');
    const selling = side === 'trim' || side === 'exit';
    if (selling && /建仓|加仓/.test(becomes)) {
      out.push({ code: 'inv-vs-action', msg: `现在判「${side}」，改口条件却说改成「${becomes}」` });
    }
    // 买方向的「改口」本来就是「别买了」：build / build-trial 的下破止损写成「不建仓」是对的，
    // 不构成矛盾。真实数据第一次重放时这条规则误报过 —— 矛盾的判据只能是「改口要往反方向走」，
    // 例如判减仓却说「改成建仓」。
    // 价格型条件必须落在现价的正确一侧：说「跌破」却给了高于现价的数，用户照着挂单会立刻成交
    if (inv.kind === 'price' && Number.isFinite(inv.price) && Number.isFinite(d.close)) {
      if (inv.dir === '下' && inv.price > d.close) {
        out.push({ code: 'inv-price-side', msg: `「跌破 ${inv.price}」高于现价 ${d.close}，一挂就成交` });
      }
      if (inv.dir === '上' && inv.price < d.close) {
        out.push({ code: 'inv-price-side', msg: `「站上 ${inv.price}」低于现价 ${d.close}，等于已经触发` });
      }
    }
  }

  // ---- ③ 十次结果必须与这一档的频率一致（同一个概率写了两遍不同数是最难被发现的错）
  if (d && A.outcome) {
    const tree = (d.trees ?? []).find((t) => t.horizon === d.primaryHorizon) ?? null;
    if (tree) {
      if (!near(A.outcome.pWin, tree.pUp, 0.06)) {
        out.push({ code: 'oc-vs-tree', msg: `十次里用的上涨概率 ${A.outcome.pWin} 与该档 ${tree.pUp} 不一致` });
      }
      if (!near(A.outcome.pLose, tree.pDown, 0.06)) {
        out.push({ code: 'oc-vs-tree', msg: `十次里用的下跌概率 ${A.outcome.pLose} 与该档 ${tree.pDown} 不一致` });
      }
    }
    if (Number.isFinite(d.ev?.point) && !near(A.outcome.evR, d.ev.point, 0.006)) {
      out.push({ code: 'oc-vs-ev', msg: `十次的每次期望 ${A.outcome.evR} 与结论里的 ${d.ev.point} 不一致` });
    }
  }

  // ---- ④ 四种做法与结论：判「减仓/离场」时，「加一半」不该是选中的那一行
  if (d && A.options?.best) {
    if ((side === 'trim' || side === 'exit') && A.options.best === 'add') {
      out.push({ code: 'op-best-vs-action', msg: `结论是「${side}」，但四种做法里按赔率选的是「加一半」` });
    }
    // 金额必须能由价位算回来：改了一处忘了另一处，是这类表格最容易出的错
    const hold = A.options.rows?.find((r) => r.key === 'hold');
    if (hold && Number.isFinite(A.position?.shares) && Number.isFinite(A.close) && Number.isFinite(d.up?.price)) {
      const expect = (d.up.price - A.close) * A.position.shares;
      if (!near(hold.ifUp, expect, 0.02)) {
        out.push({ code: 'op-math', msg: `「不动」的上行金额 ${hold.ifUp} 与 (上沿 − 现价) × 股数 = ${expect.toFixed(2)} 不符` });
      }
    }
  }

  // ---- ④b 账本与结论：同一件事在「支持与反对」和「结论」里必须说同一套
  // 这一块是把「同一个判断写了两遍」变成断言：账本说期望为负、结论却按正期望建仓，就是矛盾
  if (d && A.balance?.items?.length) {
    const at = (key) => A.balance.items.find((x) => x.key === key) ?? null;
    const evItem = at('BB.ev');
    if (evItem && Number.isFinite(d.ev?.point)) {
      const wantBear = d.ev.point <= 0;
      const isBear = evItem.state === 'ok' && evItem.side === 'bear';
      const isBull = evItem.state === 'ok' && evItem.side === 'bull';
      if (wantBear && isBull) out.push({ code: 'bb-vs-decision', msg: `结论里的期望 ${d.ev.point} ≤ 0，账本却把期望列成支持` });
      if (!wantBear && isBear) out.push({ code: 'bb-vs-decision', msg: `结论里的期望 ${d.ev.point} > 0，账本却把期望列成反对` });
    }
    const rgItem = at('BB.regime');
    if (rgItem && d.regime) {
      const verdict = rgItem.state === 'ok' ? rgItem.side : null;
      if (d.regime.veto && verdict === 'bull') out.push({ code: 'bb-vs-decision', msg: '大盘门否决了，账本却把大盘列成支持' });
      if (!d.regime.veto && d.regime.usable !== false && verdict === 'bear') out.push({ code: 'bb-vs-decision', msg: '大盘门没否决，账本却把大盘列成反对' });
    }
    // 门的条目：门判了就只能是反对，不能是「支持」
    for (const [key, gate] of [['BB.risk', d.risk], ['BB.fin', d.finance]]) {
      const it = at(key);
      if (!it || !gate) continue;
      if (it.state === 'ok' && it.side === 'bull') {
        out.push({ code: 'bb-vs-decision', msg: `门判了（${key}），账本却把它列成支持` });
      }
    }
  }

  // ---- ⑤ 事实表里出现的编号，解读层必须能填
  // 这是三次回归里最隐蔽的一次：事实表印 `PD.ledger`，白名单没放行，界面上就永远显示这五个字母
  if (d && !A.isIndex) {
    let text = '';
    try {
      text = renderFacts(A).join('\n');
    } catch {
      out.push({ code: 'facts-throw', msg: '事实表渲染抛异常' });
    }
    if (text) {
      const allowed = allowedIds(A);
      // 只查「本站自己的编号族」。付费数据的正文里会出现 `ADS5.0` 这类字样
      // （某家公司的产品代号），它不是编号，却符合「大写字母.数字」的形状；
      // 不设这道闸，就会为一段别家的文本报「编号未放行」。
      // 判据：该编号的前缀在已放行集合里出现过 —— 出现过说明这是本站的族，
      // 那么它下面任何一个编号都该被检查。
      const families = new Set([...allowed].map((x) => String(x).split('.')[0]));
      const seen = new Set();
      for (const id of idsInText(text)) {
        // 纯小数（如 `8.05`）不会以大写字母开头，这里不必再排；
        // 但 `R.ma20` 这种「字母.字母数字」都要检查
        if (seen.has(id)) continue;
        seen.add(id);
        if (!families.has(String(id).split('.')[0])) continue;
        if (!allowed.has(id)) out.push({ code: 'facts-id-not-allowed', msg: `事实表印了 ${id}，但解读层不放行它` });
      }
    }
  }

  return out;
}

/**
 * 一句话汇总，给测试与开发用。
 *
 * @param {{code:string, msg:string}[]} list `auditAnalysis` 的返回
 * @returns {string}
 */
export function auditLine(list) {
  if (!list?.length) return '自洽：没有发现块与块之间的矛盾';
  return `${list.length} 处矛盾：${list.map((x) => `${x.code}（${x.msg}）`).join('；')}`;
}
