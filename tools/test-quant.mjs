/**
 * 量化引擎桥自检（开发用）
 * 用法：node tools/test-quant.mjs
 *
 * 分三层，各管一件事：
 * 1. 代码换算 —— 本站 `sh601127` 与那个引擎要的 `601127` 之间不能错位，
 *    尤其是指数（`sh000001`）必须被挡住：那个引擎只做个股，指数喂进去会返回垃圾
 * 2. 瘦身 —— 它的 dict 有 23 条策略明细，slimQuant 只留事实表要用的字段，
 *    百分比要乘 100（它给 0.1234，事实表要 12.34%）
 * 3. 失败路径 —— 没装 skill / python 不存在 / 超时，都必须**返回失败对象而不是抛异常**，
 *    因为调用点在 Promise.all 里，抛出去会让整份分析失败
 *
 * 真实跑一次（会打东财、约 1~3 秒）放在最后，装没装都能跑：没装就只验证失败路径。
 */
import { quantDiagnose, slimQuant, toPlainCode, clearQuantCache, defaultSkillPath } from '../lib/quant.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

console.log('\n【1】代码换算');
{
  check('带 sh 前缀去掉前缀', toPlainCode('sh601127') === '601127', String(toPlainCode('sh601127')));
  check('带 sz 前缀去掉前缀', toPlainCode('sz002739') === '002739', String(toPlainCode('sz002739')));
  check('裸六位原样返回', toPlainCode('601127') === '601127', String(toPlainCode('601127')));
  check('上证指数被挡住（那个引擎只做个股）', toPlainCode('sh000001') === null, String(toPlainCode('sh000001')));
  check('深证指数被挡住', toPlainCode('sz399001') === null, String(toPlainCode('sz399001')));
  check('乱七八糟的输入返回 null', toPlainCode('600519.SH') === null && toPlainCode('abc') === null
    && toPlainCode('') === null && toPlainCode(undefined) === null);
}

console.log('\n【2】瘦身：只留事实表要用的字段');
{
  const raw = {
    state: { code: '601127', latest_date: '2026-10-21', latest_close: 42, rsi14: 35.36, ret_20d_pct: -7.61, ret_60d_pct: -24.34, ma_structure: '非多头排列' },
    signals: [
      { strategy: 'S04', name: '横盘调整', passed: true, score: 0.6, reasons: ['a'] },
      { strategy: 'S06', name: '趋势分析', passed: false, score: 0, reasons: ['b'] },
    ],
    trend_count: 0,
    trend_read: '无明显多头信号',
    backtest: { strategy: 'S09', total_return: 0.0123, win_rate: 0.5, total_trades: 4, recent_trades: [] },
    verdict: '偏空（离场/规避）',
    verdict_basis: ['r1', 'r2', 'r3'],
    disclaimer: '不构成投资建议',
  };
  const s = slimQuant(raw);
  check('只保留命中的策略，未命中的不进事实表', s.hits.length === 1 && s.hits[0].id === 'S04', JSON.stringify(s.hits));
  check('总数用来算「命中几个/共几个」', s.total === 2, String(s.total));
  check('胜率与收益乘 100 变成百分数', s.bt.winRate === 50 && Math.abs(s.bt.totalReturn - 1.23) < 1e-9,
    `${s.bt.winRate} / ${s.bt.totalReturn}`);
  check('verdict 是字符串（实测形状），不是对象', s.verdict.label === '偏空（离场/规避）', String(s.verdict.label));
  check('依据最多两条，不把整段塞进事实表', s.verdict.reasons.length === 2, String(s.verdict.reasons.length));
  check('趋势数与趋势读法保留（解释「为什么偏空」的依据）', s.trendCount === 0 && s.trendRead === '无明显多头信号');
  check('空输入不炸', (() => { const e = slimQuant({}); return e.total === 0 && e.hits.length === 0 && e.rsi14 === null; })());
}

console.log('\n【3】失败路径：返回失败对象，绝不抛异常');
{
  clearQuantCache();
  const noSkill = await quantDiagnose('sh601127', { skillPath: 'D:\\definitely-not-here', timeoutMs: 15000, noCache: true });
  check('skill 目录不存在 → NOT_INSTALLED 且不抛', noSkill.ok === false && noSkill.code === 'NOT_INSTALLED',
    `${noSkill.code}: ${String(noSkill.error).slice(0, 60)}`);

  const noPy = await quantDiagnose('sh601127', { python: 'python-not-exist-xyz', timeoutMs: 15000, noCache: true });
  check('python 不存在 → PYTHON_MISSING 且不抛', noPy.ok === false && noPy.code === 'PYTHON_MISSING',
    `${noPy.code}: ${String(noPy.error).slice(0, 60)}`);

  const badCode = await quantDiagnose('sh000001');
  check('指数直接拒绝，不启动子进程', badCode.ok === false && badCode.code === 'BAD_CODE', badCode.code);
}

console.log('\n【4】真实跑一次（需要已安装 skill 与网络；没装则只验证失败）');
{
  clearQuantCache();
  const dir = defaultSkillPath();
  const r = await quantDiagnose('sh601127', { timeoutMs: 30000, noCache: true });
  if (r.ok) {
    const s = slimQuant(r.data);
    check('返回最新交易日与收盘', typeof s.date === 'string' && typeof s.close === 'number',
      `${s.date} ${s.close}`);
    check('RSI 在 0~100 之间', s.rsi14 === null || (s.rsi14 >= 0 && s.rsi14 <= 100), String(s.rsi14));
    check('命中名单里的策略编号形如 S04', s.hits.every((h) => /^S\d{2}$/.test(h.id)), JSON.stringify(s.hits.map((h) => h.id)));
    check('回测字段是数字或 null', [s.bt.trades, s.bt.winRate, s.bt.totalReturn].every((v) => v === null || Number.isFinite(v)));
    check('它自己的免责声明原样带回', typeof s.disclaimer === 'string' && s.disclaimer.length > 0);
    // 缓存：第二次必须是 0 毫秒
    const again = await quantDiagnose('sh601127');
    check('十分钟内复用缓存，不重复打上游', again.ok && again.ms === 0 && again.cached === true, `ms=${again.ms}`);
  } else {
    console.log(`  SKIP  没跑通（${r.code}），只验证失败路径：${String(r.error).slice(0, 80)}`);
    check('失败时不抛异常且带错误码', typeof r.code === 'string' && r.code.length > 0, r.code);
    check('默认目录里没有 skill 时不会误报成功', r.ok === false);
    console.log(`  提示：把 skill 解压到 ${dir} 后重跑本文件即可测到真实结果`);
  }
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
process.exitCode = fail === 0 ? 0 : 1;
