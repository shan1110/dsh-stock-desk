/**
 * 录真实行情夹具（开发用）
 * 用法：node tools/record-fixture.mjs [--codes=sz002739,sh600519] [--paid]
 *
 * 目的：把「整条链路的真实数据验收」变成一次性成本。录一次，之后 tools\test-e2e.mjs
 * 永久离线可重放 —— 这样数据源被拦的那些天，也不会只剩「每块自己都对、拼起来没验过」。
 *
 * 两条纪律：
 * ① 数据源取不到就以退出码 2 结束，**不写半份夹具**。半份夹具比没有更糟：
 *    重放时它会让一部分断言通过，看起来「验过了」。
 * ② 只录分析真正用到的东西：日线、周线、上证日线。多录只会让夹具过期面积变大。
 *
 * `--paid` 不花钱：它从今天已有的付费缓存里抄一份（缓存命中才有）。没命中就跳过并说明。
 *
 * 退出码：0 已全部写入 / 2 数据源取不到（未录制）
 */

import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { createMarket, INDEX_CODES } from '../lib/market.js';

const here = dirname(fileURLToPath(import.meta.url));
const DIR = resolve(here, 'fixtures');
const INDEX = 'sh000001';

const argv = process.argv.slice(2);
const paid = argv.includes('--paid');
const codesArg = argv.find((a) => a.startsWith('--codes='))?.slice('--codes='.length);
const codes = (codesArg ? codesArg.split(',') : ['sz002739', 'sh600519'])
  .map((x) => x.trim()).filter(Boolean);

const market = createMarket();

/** 取一份 K 线；取不到就返回 null（不抛，让上层统一判「没数据」） */
async function kline(code, opts) {
  try {
    const r = await market.kline(code, opts);
    const candles = r?.candles ?? [];
    if (!Array.isArray(candles) || candles.length === 0) return null;
    return { ok: true, name: r?.name ?? '', deepOk: Boolean(r?.deepOk), candles };
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e).slice(0, 200), candles: [] };
  }
}

/** 从今天的付费缓存里抄一份（不发起请求，不花额度） */
function cachedPaid(code) {
  try {
    const file = resolve(homedir(), '.dsh', 'stock-desk', 'cache.json');
    if (!existsSync(file)) return null;
    const j = JSON.parse(readFileSync(file, 'utf8'));
    const key = Object.keys(j?.entries ?? {}).find((k) => k.includes(`:${code.replace(/^[a-z]{2}/, '')}:`));
    if (!key) return null;
    const e = j.entries[key];
    if (!e?.data) return null;
    return { ok: true, data: e.data, at: e.at ?? null, from: 'cache.json' };
  } catch {
    return null;
  }
}

const sess = await market.session({}).catch(() => null);
const day = await kline(codes[0], { period: 'day', limit: 30 });
if (!day) {
  console.log('数据源取不到，未写任何夹具 —— 退出码 2，别把它当成录好了。');
  process.exit(2);
}

mkdirSync(DIR, { recursive: true });
const idx = await kline(INDEX, { period: 'day', limit: 800, deep: true });
if (!idx) console.log('⚠ 上证日线取不到：夹具里不会有大盘分档，重放时 regime 相关断言会缺一块');

const ok = [];
for (const code of codes) {
  const d = await kline(code, { period: 'day', limit: 800, deep: true });
  const w = await kline(code, { period: 'week', limit: 800 });
  if (!d) {
    console.log(`  ${code} 日线取不到，跳过（不写半份）`);
    continue;
  }
  const one = {
    code,
    savedAt: new Date().toISOString(),
    source: 'tencent-or-eastmoney',
    session: sess ?? null,
    day: d,
    week: w ?? { ok: false, candles: [] },
    index: idx ?? { ok: false, candles: [] },
  };
  if (paid) {
    const p = cachedPaid(code);
    if (p) one.paid = p;
    else console.log(`  ${code} 今天没有付费缓存，跳过付费那一块`);
  }
  const file = resolve(DIR, `${code}.json`);
  writeFileSync(file, JSON.stringify(one, null, 1), 'utf8');
  const kb = Math.round(JSON.stringify(one).length / 1024);
  console.log(`  写入 ${code}.json：日线 ${d.candles.length} 根 / 周线 ${one.week.candles.length} 根 / 约 ${kb} KB`
    + `${one.paid ? ' / 含付费快照' : ''}`);
  ok.push(code);
}

console.log(`\n共写入 ${ok.length} 份：${ok.join(', ') || '无'}`);
console.log('下一步：node tools/test-e2e.mjs（离线重放，不需要网）');
if (!ok.length) process.exitCode = 2;
