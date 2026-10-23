/**
 * 全量自检跑一遍（开发用）
 * 用法：node tools/sweep.mjs [--force] [--only=名字]
 *
 * 为什么要有这一层。
 *
 * 十四个套件里有五个（取数、基准率、指标、组合、工具）要打真实行情接口。腾讯的三台主机
 * 与东财会拦人：WAF 一开，这五个套件的断言全红，而红的是「外部今天不给数据」，不是代码回归。
 * 结果是我每改一处都要先花十几分钟分辨「哪些红是真的」—— 分辨成本高到会让真正的回归被漏掉
 * （这个教训已经在一个测试块上应验过：取不到数被读成产品 bug）。
 *
 * 所以：开跑前先探一次数据源。探不通就把这五个标成「未运行」并写明原因，其余九个照跑。
 * 未运行 ≠ 通过：汇总里单独一栏，退出码不因此变绿（只有全部跑完且零失败才返回 0）。
 *
 * --force：即使探不通也硬跑（用来复现「被拦时表现如何」，那是另一类断言）。
 * --only=X：只跑名字含 X 的套件，调试用。
 */

import { spawn } from 'node:child_process';
import { createMarket } from '../lib/market.js';

/** 依赖真实行情接口的套件：数据源不可用时标为「未运行」，而不是判失败 */
const NEEDS_NET = new Set(['test-tools', 'test-baserates', 'test-indicators', 'test-market']);

const SUITES = [
  ['test-decision', '决策层'],
  ['test-narrate', '解读层'],
  ['test-briefing', '一句话总起'],
  ['test-facts', '事实表'],
  ['test-analysis', '单股分析'],
  ['test-client', '界面'],
  ['test-css', '样式覆盖'],
  ['test-corpus', '41 只票通跑'],
  ['test-invariants', '全样本不变量'],
  ['test-liquidity', '可执行性'],
  ['test-paid-impact', '付费数据分量（故障注入）'],
  ['test-paid-contracts', '付费信号契约'],
  ['test-whatchanged', '改口对比'],
  ['test-history', '长期位置'],
  ['test-field-contract', '字段契约'],
  ['test-target-cut', '目标价下调降档'],
  ['test-preview', '静态预览卫生'],
  ['test-actions', '交易动作'],
  ['test-investoday', '付费接口'],
  ['check-finance', '财务判定'],
  ['test-ocr', '截图识别'],
  ['test-tools', '工具'],
  ['test-levels', '关键价位'],
  ['test-alertplan', '提醒阈值建议'],
  ['test-baserates', '基准率'],
  ['test-indicators', '技术指标'],
  ['test-market', '组合层'],
  ['test-supply', '供应面'],
  ['test-paidvalue', '付费值不值'],
  ['test-voice', '语气与句式'],
  ['test-basedist', '到期分布'],
  ['test-playbook', '什么情况做什么'],
  ['test-analog', '相似历史日'],
  ['test-narrlog', '解读记录'],
  ['test-stopsens', '止损对照'],
  ['test-marketstate', '大盘分档'],
  ['test-hzcurve', '持有期曲线'],
  ['test-consistency', '一屏对帐'],
  ['test-http', 'HTTP 接口'],
  ['test-paid-live', '付费真实快照'],
  ['test-ledger', '付费台账语义'],
  ['test-missing', '缺数据降级'],
  ['test-screen', '自选一屏'],
  ['test-screen-route', '一屏接口'],
  ['test-config-merge', '配置写入合并'],
  ['test-doc', '文档一致'],
  ['test-e2e', '端到端'],
];

const argv = process.argv.slice(2);
const force = argv.includes('--force');
const only = argv.find((a) => a.startsWith('--only='))?.slice('--only='.length) ?? null;

/**
 * 探一次数据源：拿 5 根日线就够。取不到就是不可用，不做第二次重试 ——
 * 重试只会让「被拦」这件事更严重（本机就是因为反复翻页把 WAF 惹开的）。
 */
async function probe() {
  const m = createMarket();
  try {
    const r = await m.kline('sh600519', { period: 'day', limit: 5 });
    const bars = r?.candles ?? r?.bars ?? r?.data?.candles ?? [];
    if (Array.isArray(bars) && bars.length > 0) return { up: true, detail: `${bars.length} 根` };
    return { up: false, detail: String(r?.error ?? '返回里没有 K 线').slice(0, 80) };
  } catch (e) {
    return { up: false, detail: String(e?.message ?? e).slice(0, 80) };
  }
}

function run(name) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [`tools/${name}.mjs`], { stdio: 'inherit', cwd: process.cwd() });
    p.on('close', (code) => resolve(code ?? 1));
    p.on('error', () => resolve(1));
  });
}

const net = await probe();
console.log(`数据源：${net.up ? '可用' : '取不到'}（${net.detail}）${net.up ? '' : ' —— 依赖行情的套件将标为「未运行」'}`);

const results = [];
for (const [name, label] of SUITES) {
  if (only && !name.includes(only)) continue;
  if (!net.up && NEEDS_NET.has(name) && !force) {
    results.push({ name, label, status: 'skipped' });
    console.log(`\n──── ${label}（${name}）：未运行，数据源取不到`);
    continue;
  }
  console.log(`\n──── ${label}（${name}）`);
  // eslint-disable-next-line no-await-in-loop
  const code = await run(name);
  // 端到端重放没有夹具时用退出码 2 明说「没验证」—— 这里要照实记成未运行，不能算失败也不能算通过
  const status = code === 0 ? 'pass' : (name === 'test-e2e' && code === 2 ? 'nofix' : 'fail');
  results.push({ name, label, status, code });
}

const pass = results.filter((r) => r.status === 'pass').length;
const fail = results.filter((r) => r.status === 'fail').length;
const skipped = results.filter((r) => r.status === 'skipped' || r.status === 'nofix').length;
console.log('\n════════ 汇总 ════════');
for (const r of results) {
  const mark = r.status === 'pass' ? '通过'
    : r.status === 'fail' ? `失败（exit ${r.code}）`
      : r.status === 'nofix' ? '未运行（没有夹具）' : '未运行（数据源取不到）';
  console.log(`  ${r.label.padEnd(8, '　')} ${mark}`);
}
console.log(`\n${pass} 套通过 / ${fail} 套失败 / ${skipped} 套未运行`);
// 0 = 全部跑完且零失败；1 = 有失败；2 = 有套件没跑（数据源取不到）—— 三种结果分开，避免「没跑」被当成「通过」
process.exitCode = fail > 0 ? 1 : (skipped > 0 ? 2 : 0);
