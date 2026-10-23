/**
 * alertplan 的自检：提醒阈值的候选与「AI 只做选择题」这条边界。
 *
 * 为什么必须能机器判：提醒会真的弹，用户照着它决定看不看盘。
 * 一条「模型自己编出来的 8.88」在图上找不到对应位置，而界面上它和真实支撑位长得一模一样。
 * 所以这里盯的是四件事 —— 候选只能来自代码算的位、默认取最近那一档、
 * 模型编造的编号必须被拒、没有模型时退回代码并且明说 source=code。
 */
import { buildAlertCandidates, pickDefault, validatePick, suggestAlerts, MIN_ATR, MAX_PCT } from '../lib/alertplan.js';

let pass = 0; let fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass += 1; console.log(`  PASS  ${name}${detail ? `  → ${detail}` : ''}`); }
  else { fail += 1; console.log(`  FAIL  ${name}${detail ? `  → ${detail}` : ''}`); }
}

/** 造一份位置表：现价 10，ATR 0.5，两条支撑两条压力 */
function levelsOf(extra = {}) {
  return {
    close: 10, atr: 0.5,
    support: [
      { id: 'S.ma20', price: 9.8, distPct: -2, distAtr: -0.4, note: 'MA20' },
      { id: 'S.lo20', price: 9.5, distPct: -5, distAtr: -1, note: '20 期最低' },
      { id: 'S.lo60', price: 8.8, distPct: -12, distAtr: -2.4, note: '60 期最低' },
    ],
    resistance: [
      { id: 'R.ma20', price: 10.2, distPct: 2, distAtr: 0.4, note: 'MA20' },
      { id: 'R.hi60', price: 11, distPct: 10, distAtr: 2, note: '60 期最高' },
      { id: 'R.far', price: 14, distPct: 40, distAtr: 8, note: '太远' },
    ],
    ...extra,
  };
}

console.log('\n【提醒阈值建议】候选只能来自代码算出来的位\n');

{
  const c = buildAlertCandidates({ levels: levelsOf(), close: 10 });
  check('比 1 个 ATR 更近的支撑被剔掉（那是噪音）',
    !c.low.some((x) => x.id === 'S.ma20'), c.low.map((x) => x.id).join(','));
  check('够远的支撑留下，且按从近到远排',
    c.low.map((x) => x.id).join(',') === 'S.lo20,S.lo60', c.low.map((x) => x.id).join(','));
  check('超过 12% 的压力被剔掉（太远的提醒等于没有）',
    !c.high.some((x) => x.id === 'R.far'), c.high.map((x) => x.id).join(','));
  check('压力按从近到远排', c.high.map((x) => x.id).join(',') === 'R.hi60', c.high.map((x) => x.id).join(','));
  check('候选最多 3 条', c.low.length <= 3 && c.high.length <= 3, `${c.low.length}/${c.high.length}`);
  check('候选里的价格是取整后的数（和图上印的一致）',
    c.low.every((x) => Number(x.price.toFixed(2)) === x.price), JSON.stringify(c.low));
  check('常量就是文档里写的那个（1 个 ATR、12%）', MIN_ATR === 1 && MAX_PCT === 12);

  // 默认：最近那一档，且幅度提醒与价位提醒同源
  const d = pickDefault(c);
  check('默认低价取最近的那档支撑', d.low === 9.5, String(d.low));
  check('默认高价取最近的那档压力', d.high === 11, String(d.high));
  check('跌幅幅度与低价同源（-5% → pctDown 5）', d.pctDown === 5, String(d.pctDown));
  check('涨幅幅度与高价同源（+10% → pctUp 10）', d.pctUp === 10, String(d.pctUp));
  check('没有持仓成本时不自动勾回本', d.back === false);

  // 回本只在亏着的时候有意义
  check('成本高于现价才建议回本提醒',
    pickDefault(buildAlertCandidates({ levels: levelsOf(), close: 10, cost: 10.5 })).back === true);
  check('已经赚着时不建议回本提醒（它永远不会触发）',
    pickDefault(buildAlertCandidates({ levels: levelsOf(), close: 10, cost: 9 })).back === false);

  // 一条候选都没有时按 ATR 兜底，而不是返回 null 让界面空着
  const bare = buildAlertCandidates({ levels: { close: 10, atr: 0.5, support: [], resistance: [] }, close: 10 });
  check('没有任何位时用 2 倍 ATR 兜底', bare.low.length === 1 && bare.high.length === 1,
    JSON.stringify({ low: bare.low, high: bare.high }));
  check('兜底价也是算出来的（10 ∓ 2×0.5）', bare.low[0].price === 9 && bare.high[0].price === 11,
    `${bare.low[0].price}/${bare.high[0].price}`);
  check('K 线全空时干脆不给候选（而不是编一个）',
    buildAlertCandidates({ levels: { support: [], resistance: [] }, close: null }).low.length === 0);
}

console.log('\n【提醒阈值建议】模型只能做选择题\n');

{
  const c = buildAlertCandidates({ levels: levelsOf(), close: 10 });
  check('候选里存在的编号通过校验', validatePick({ low: 'S.lo60', high: 'R.hi60' }, c).ok === true);
  check('模型编造的编号被拒',
    validatePick({ low: 'S.support1', high: 'R.hi60' }, c).ok === false,
    JSON.stringify(validatePick({ low: 'S.support1', high: 'R.hi60' }, c)));
  check('编号大小写不同也算没挑到（不做模糊匹配）',
    validatePick({ low: 's.lo20', high: 'R.hi60' }, c).ok === false);
  check('上下方向反了被拒（低价必须低于现价）',
    validatePick({ low: 'S.lo20', high: 'S.lo60' }, c).ok === false);
  check('不是对象时被拒', validatePick(null, c).ok === false && validatePick('x', c).ok === false);

  // 假模型：按内容返回不同的文本
  const fakeLlm = (text) => ({
    stream: () => (async function* gen() { yield { type: 'text-delta', text }; }()),
  });

  const ok = await suggestAlerts({
    llm: fakeLlm('```json\n{"low":"S.lo60","high":"R.hi60","reason":"下面有 60 期低点撑着"}\n```'),
    provider: 'p', model: 'm', cand: c,
  });
  check('模型挑的档位被采用，source 标 ai', ok.source === 'ai' && ok.low === 8.8 && ok.high === 11,
    JSON.stringify({ source: ok.source, low: ok.low, high: ok.high }));
  check('幅度跟着挑中的档位走（-12% → 12）', ok.pctDown === 12 && ok.pctUp === 10,
    `${ok.pctDown}/${ok.pctUp}`);
  check('理由原样带出，供界面显示「为什么是这两档」', ok.reason === '下面有 60 期低点撑着', ok.reason);

  const junk = await suggestAlerts({ llm: fakeLlm('这两档都挺好'), provider: 'p', model: 'm', cand: c });
  check('模型不吐 JSON 时退回代码默认值', junk.source === 'code' && junk.low === 9.5, JSON.stringify(junk));

  const madeUp = await suggestAlerts({
    llm: fakeLlm('{"low":"S.abc","high":"R.hi60"}'), provider: 'p', model: 'm', cand: c,
  });
  check('模型编造编号时退回代码默认值，并把错误写清楚',
    madeUp.source === 'code' && String(madeUp.error).includes('S.abc'), JSON.stringify(madeUp.error));

  const empty = await suggestAlerts({ llm: fakeLlm(''), provider: 'p', model: 'm', cand: c });
  check('模型空回时退回代码默认值', empty.source === 'code' && empty.low === 9.5);

  const boom = await suggestAlerts({
    llm: { stream: () => (async function* gen() { throw new Error('连不上'); }()) },
    provider: 'p', model: 'm', cand: c,
  });
  check('模型抛错时退回代码默认值，不把整件事弄崩',
    boom.source === 'code' && boom.low === 9.5 && String(boom.error).includes('连不上'), JSON.stringify(boom.error));

  const noModel = await suggestAlerts({ llm: null, provider: null, model: null, cand: c });
  check('没有模型时不调用任何东西，source 直接是 code',
    noModel.source === 'code' && noModel.low === 9.5 && noModel.error === undefined);
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败\n`);
if (fail > 0) process.exitCode = 1;
