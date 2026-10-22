/**
 * 真实行情一键复核（开发用）
 * 用法：node tools/verify-live.mjs [--codes=sh600519,sz002739] [--paid] [--limit=10]
 *
 * 为什么要有它。十四个自检套件里有四个（工具 / 基准率 / 技术指标 / 组合层）与整条分析链路
 * 都要打真实行情。数据源被拦的那几天，这些都没法验证，恢复后如果还要一条条命令去补，
 * 就会一直拖下去 —— 这个脚本把「恢复当天该做的复核」压成一条命令：
 *
 *   ① 先探数据源，不通就直接退出（退出码 2），不浪费时间；
 *   ② 跑那四个依赖行情的套件；
 *   ③ 逐只票跑一遍完整分析，并用 lib\audit.js 检查一屏是否自洽；
 *   ④ 汇总：哪只票有几处矛盾、分别是什么。
 *
 * 默认免费档：付费档每只票会花额度（实测一次完整付费快照约 73 额度），
 * 复核链路用免费档就够 —— 付费那两道门由 tools/test-investoday.mjs 离线覆盖。
 *
 * 退出码：0 全部通过 / 1 有失败或矛盾 / 2 数据源不通（未验证）
 */

import { spawn } from 'node:child_process';
import { createMarket } from '../lib/market.js';
import { createStore } from '../lib/store.js';
import { collectAnalysis } from '../lib/analysis.js';
import { auditAnalysis } from '../lib/audit.js';

const argv = process.argv.slice(2);
const paid = argv.includes('--paid');
const limit = Number(argv.find((a) => a.startsWith('--limit='))?.slice('--limit='.length)) || 10;
const codeArg = argv.find((a) => a.startsWith('--codes='))?.slice('--codes='.length);

/** 默认覆盖：大盘股、小盘股、ETF、指数、ST 边缘与一只冷门股 —— 不同分支都会走到 */
const DEFAULT_CODES = [
  'sh600519', 'sz000001', 'sz002739', 'sh601398', 'sz300750',
  'sh601127', 'sz000002', 'sh510300', 'sh000001', 'sz399001',
];
const codes = codeArg ? codeArg.split(',').map((x) => x.trim()).filter(Boolean) : DEFAULT_CODES.slice(0, limit);

const run = (name) => new Promise((resolve) => {
  const p = spawn(process.execPath, [`tools/${name}.mjs`], { stdio: 'inherit', cwd: process.cwd() });
  p.on('close', (code) => resolve(code ?? 1));
  p.on('error', () => resolve(1));
});

async function probe(market) {
  try {
    const r = await market.kline('sh600519', { period: 'day', limit: 5 });
    const bars = r?.candles ?? r?.bars ?? r?.data?.candles ?? [];
    return { up: Array.isArray(bars) && bars.length > 0, detail: String(r?.error ?? (bars.length ? `${bars.length} 根` : '没有 K 线')).slice(0, 90) };
  } catch (e) {
    return { up: false, detail: String(e?.message ?? e).slice(0, 90) };
  }
}

const market = createMarket();
const store = createStore();
const net = await probe(market);
console.log(`数据源：${net.up ? '可用' : '取不到'}（${net.detail}）`);
if (!net.up) {
  console.log('\n数据源不通，这一轮复核未进行 —— 退出码 2，别把它当成通过。');
  process.exitCode = 2;
} else {
  let fail = 0;
  for (const suite of ['test-tools', 'test-baserates', 'test-indicators', 'test-market']) {
    console.log(`\n──── ${suite}`);
    // eslint-disable-next-line no-await-in-loop
    const code = await run(suite);
    if (code !== 0) fail += 1;
  }

  console.log(`\n──── 逐只票自查（${paid ? '含付费档，会消耗额度' : '免费档'}，${codes.length} 只）`);
  let totalBad = 0;
  for (const code of codes) {
    let line = '';
    try {
      // eslint-disable-next-line no-await-in-loop
      const r = await collectAnalysis({ market, store }, code, { paid });
      if (!r.ok) {
        console.log(`  ${code.padEnd(9)} 取不到：${String(r.error).slice(0, 70)}`);
        fail += 1;
        continue;
      }
      const A = r.data;
      // eslint-disable-next-line no-await-in-loop
      const bad = auditAnalysis(A);
      totalBad += bad.length;
      const stance = A.decision?.stance ? `${A.decision.stance.side}/${A.decision.stance.key}` : '指数';
      line = `${code.padEnd(9)} ${(A.name ?? '').slice(0, 6).padEnd(7)} ${String(A.bars).padStart(4)} 根  ${stance.padEnd(22)}`;
      if (bad.length) {
        console.log(`  ${line} ✗ ${bad.length} 处矛盾`);
        for (const b of bad) console.log(`      - ${b.code}：${b.msg}`);
      } else {
        console.log(`  ${line} ✓ 自洽`);
      }
    } catch (e) {
      console.log(`  ${code.padEnd(9)} 抛异常：${String(e.message).slice(0, 80)}`);
      fail += 1;
    }
  }

  console.log('\n════════ 复核汇总 ════════');
  console.log(`  依赖行情的套件：${fail ? `${fail} 处失败` : '全部通过'}`);
  console.log(`  逐只票自查：${totalBad ? `${totalBad} 处矛盾` : '全部自洽'}`);
  process.exitCode = fail > 0 || totalBad > 0 ? 1 : 0;
}
