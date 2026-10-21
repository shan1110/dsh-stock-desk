/**
 * 解读层自检（开发用）
 * 用法：node tools/test-narrate.mjs
 *
 * 不打网络、不调模型：llm 用假的 stream 替身，事实表用最小样例。
 * 这样跑一次不到一秒，改校验规则时能反复跑。
 */
import {
  SYSTEM_PROMPT, buildPrompt, allowedIds, checkText, validateNarration, narrate,
} from '../lib/narrate.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

/** 最小事实表数据：只放 allowedIds 用到的字段 */
const A = {
  levels: { items: [{ id: 'S.lo20' }, { id: 'R.ma20' }, { id: 'R.ma60' }, { id: 'P.cost' }, { id: 'S.atr1' }] },
  rows: [{ id: 'C2.1d' }, { id: 'C2.1w.A' }],
  baselines: [{ id: 'BASE.1d' }],
  plan: { addWhy: ['edge', 'pos'] },
};
const ids = allowedIds(A);

// ------------------------------------------------ 编号集合
{
  check('allowedIds 收齐位置表与频率表编号', ids.has('S.lo20') && ids.has('C2.1w.A') && ids.has('BASE.1d'));
  check('allowedIds 不含派生词', !ids.has('S.lo30'));
}

// ------------------------------------------------ 数字规则
{
  // 这条是踩过的坑：编号自带数字（R.ma20、C2.1d、S.atr1），
  // 早期实现直接对原文查数字，把四条合法理由全判成违规
  check('编号里的数字不算违规', checkText('现价在 R.ma20 下方，参照 C2.1d 与 S.atr1', ids).ok);
  check('指标名里的数字不算违规', checkText('MA20 与 ATR14 都朝下', ids).ok);
  check('裸价格算违规', !checkText('现价大概 10.90 元', ids).ok);
  check('百分比算违规', !checkText('涨了 2.5%', ids).ok);
  check('裸数字但仍给出正确编号不算豁免', !checkText('样本 30 例，见 C2.1w.A', ids).ok);
  check('中文数字合法', checkText('样本三十例，量能偏低', ids).ok);
  check('事实表里没有的编号算违规', !checkText('支撑在 S.lo30', ids).ok,
    JSON.stringify(checkText('支撑在 S.lo30', ids).badIds));
}

// ------------------------------------------------ 输出校验
{
  // 一条完全合规的输出：数字全部藏在编号里
  const good = {
    summary: '缩量回踩没有优势，等信号更清楚',
    why: ['现价在 R.ma20 与 R.ma60 下方，均线空头排列', '今日命中 C2.1d，判定无信号'],
    observations: ['能不能站回 R.ma20 上方'],
    glossary: { 空头排列: '短期均线排在长期均线下面' },
    caveat: '未覆盖财报与资金流',
  };
  const r1 = validateNarration(JSON.stringify(good), ids);
  check('合规输出整条通过', r1.narration && r1.dropped === 0 && !r1.uncheckedNumbers);
  check('why 与 observations 条数保留', r1.narration.why.length === 2 && r1.narration.observations.length === 1);

  // 单条带数字：只丢那一条，其余照常显示 —— 整块消失比少一条理由更糟
  const partly = { ...good, why: [...good.why, '量比只有 0.3，偏低'] };
  const r2 = validateNarration(JSON.stringify(partly), ids);
  check('带数字的那条被丢弃', r2.narration.why.length === 2 && r2.dropped === 1, JSON.stringify(r2.dropped));
  check('含数字时打标给界面', r2.uncheckedNumbers === true);

  // 编造编号：整条丢弃
  const fake = { ...good, why: ['支撑在 S.lo30 一带'] };
  const r3 = validateNarration(JSON.stringify(fake), ids);
  check('编造编号的那条被丢弃', r3.narration.why.length === 0 && r3.dropped === 1);

  // 围栏：模型爱在 JSON 外面套 ```json
  const fenced = '```json\n' + JSON.stringify(good) + '\n```';
  check('代码围栏能被剥掉', validateNarration(fenced, ids).narration !== null);

  check('坏 JSON 判 parseError', validateNarration('{不是 json', ids).parseError === true);
  check('空对象不算成功', validateNarration('{}', ids).narration === null);
  check('字段类型不对按空处理', validateNarration(JSON.stringify({ ...good, why: '一句话' }), ids).narration.why.length === 0);
}

// ------------------------------------------------ 提示词
{
  const p = buildPrompt('【事实表】\n现价 10.90');
  check('提示词带事实表', p.includes('【事实表】'));
  check('提示词带输出骨架', p.includes('"summary"') && p.includes('"glossary"'));
  check('系统提示词禁数字与禁指令', SYSTEM_PROMPT.includes('阿拉伯数字') && SYSTEM_PROMPT.includes('买入'));
}

// ------------------------------------------------ 调用链路
{
  /** 假 llm：记录入参，按给定文本吐块 */
  const mkLlm = (text, { finish = { kind: 'stop' }, usage = { inputTokens: 10, outputTokens: 20 } } = {}) => {
    const seen = {};
    return {
      seen,
      stream(opts) {
        Object.assign(seen, opts);
        return (async function* gen() {
          yield { type: 'text-delta', text };
          yield { type: 'usage', usage };
          yield { type: 'finish', reason: finish };
        })();
      },
    };
  };

  const llm = mkLlm(JSON.stringify({
    summary: '缩量回踩没有优势',
    why: ['现价在 R.ma20 下方'],
    observations: [],
    glossary: {},
    caveat: '未覆盖财报',
  }));
  const r = await narrate({ llm, provider: 'gy', model: 'm', factsText: '表', ids });
  check('跑通一次调用', r.ok && r.code === 'OK', JSON.stringify(r.code));
  check('用量回传', r.usage.outputTokens === 20);
  check('转出来的 why 保留编号', r.narration.why[0].includes('R.ma20'));
  // 不带 sessionId 是刻意的：这不是某次对话的一部分，写进会话历史是污染
  check('调用没带 sessionId', llm.seen.sessionId === undefined);
  check('调用带了 output 上限', llm.seen.maxTokens > 0, String(llm.seen.maxTokens));
  check('调用消息是 user 文本块', llm.seen.messages[0].role === 'user' && llm.seen.messages[0].content[0].type === 'text');

  const emptyLlm = mkLlm('');
  const r2 = await narrate({ llm: emptyLlm, provider: 'gy', model: 'm', factsText: '表', ids });
  check('空文本判 EMPTY', !r2.ok && r2.code === 'EMPTY', JSON.stringify(r2.error));

  const errLlm = mkLlm('', { finish: { kind: 'error', failure: { message: '额度用完了' } } });
  const r3 = await narrate({ llm: errLlm, provider: 'gy', model: 'm', factsText: '表', ids });
  check('流里报错判 LLM_ERROR', !r3.ok && r3.code === 'LLM_ERROR' && r3.error.includes('额度'));

  // 超时：流一直不结束，timeoutMs 到点后必须返回而不是挂着。
  // 替身必须自己听 signal —— 真实适配器 abort 时会抛错；一个只会 sleep 的假流
  // 测出的不是「我们超时退出了」，而是「我们陪它睡满了五秒」
  const hangLlm = {
    stream(opts) {
      return (async function* gen() {
        yield { type: 'text-delta', text: '一半' };
        await new Promise((_, rej) => {
          opts.signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true });
        });
      })();
    },
  };
  const t0 = Date.now();
  const r4 = await narrate({ llm: hangLlm, provider: 'gy', model: 'm', factsText: '表', ids, timeoutMs: 60 });
  check('超时能返回', !r4.ok && r4.code === 'TIMEOUT', JSON.stringify(r4.code));
  check('超时不会挂满 5 秒', Date.now() - t0 < 3000, `${Date.now() - t0}ms`);
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);

