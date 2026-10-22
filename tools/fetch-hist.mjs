/**
 * 下载历史 K 线成本地夹具（只为复盘用）。
 *
 * 为什么需要它：复盘脚本目前只有两只票的夹具，样本量上不去，
 * 而「结论有没有区分度」这个问题在 25 个样本上什么都定不了。
 * 复盘只用日线、周线、指数这三样，所以这里只存这三样，不存报价、不存付费数据。
 *
 * 用法：
 *   node tools/fetch-hist.mjs sz002739 sh600519 ...     # 指定代码
 *   node tools/fetch-hist.mjs --watch                    # 用自选（跳过指数）
 *
 * 输出：tools/fixtures/lite/<code>.json，字段 { code, fetchedAt, day, week, index }
 *
 * @author cai shan
 * @date 2026-10-24 09:20
 */

import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { createStore } from '../lib/store.js';
import { INDEX_CODE } from '../lib/analysis.js';

const args = process.argv.slice(2);
const useWatch = args.includes('--watch');
let codes = args.filter((a) => !a.startsWith('--'));

/** 从宿主读自选：本进程没有 DSH_PROFILE_DIR，本地 store 会落回默认配置 */
const readWatchFromHost = async (host) => {
  try {
    const res = await fetch(`${host}/api/stock-desk/state`);
    const body = await res.json();
    const groups = body?.data?.config?.groups ?? [];
    return groups
      .filter((g) => g.id !== 'index' && !/指数/.test(g.name ?? ''))
      .flatMap((g) => g.items ?? []);
  } catch { return []; }
};

if (useWatch || !codes.length) {
  // 先问宿主；宿主拿不到再退回本地 store
  const HOST0 = process.env.DSH_HOST ?? 'http://127.0.0.1:7725';
  codes = await readWatchFromHost(HOST0);
  if (!codes.length) {
    const cfg = await createStore().load();
    codes = (cfg.groups ?? [])
      .filter((g) => g.id !== 'index' && !/指数/.test(g.name ?? ''))
      .flatMap((g) => g.items ?? []);
  }
}
if (!codes.length) {
  console.log('没有要下载的代码。用法：node tools/fetch-hist.mjs sz002739 sh600519');
  process.exit(1);
}

const HOST = process.env.DSH_HOST ?? 'http://127.0.0.1:7725';
/** 通过宿主取 K 线：本机直连行情域名会被 WAF 拦，宿主那条路是通的 */
const kline = async (code, period, limit) => {
  const url = `${HOST}/api/stock-desk/kline?code=${encodeURIComponent(code)}&period=${period}&limit=${limit}`;
  const res = await fetch(url);
  if (!res.ok) return { ok: false, error: `宿主 HTTP ${res.status}` };
  const body = await res.json();
  if (!body?.ok) return { ok: false, error: body?.error ?? '宿主返回失败' };
  return { ok: true, name: body.data?.name ?? null, candles: body.data?.candles ?? [] };
};
const dir = 'tools/fixtures/lite';
mkdirSync(dir, { recursive: true });

// 指数只要一份，所有票共用
let index = null;
const idx = await kline(INDEX_CODE, 'day', 1200);
if (idx.ok) index = idx.candles.map((b) => ({ date: b.date, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume }));
else console.log(`上证指数取不到：${idx.error}（复盘会缺「大盘分档」，其他照跑）`);

let okCount = 0;
let skip = 0;
for (const code of codes) {
  const out = `${dir}/${code}.json`;
  if (existsSync(out) && !args.includes('--force')) {
    console.log(`  ${code} 已有夹具，跳过（要重下加 --force）`);
    skip++;
    continue;
  }
  // eslint-disable-next-line no-await-in-loop
  const day = await kline(code, 'day', 1200);
  if (!day.ok) {
    console.log(`  ${code} 日线取不到：${String(day.error).slice(0, 80)}`);
    continue;
  }
  // eslint-disable-next-line no-await-in-loop
  const week = await kline(code, 'week', 400);
  const slim = (list) => (list ?? []).map((b) => ({ date: b.date, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume }));
  const payload = {
    code,
    name: day.name ?? null,
    fetchedAt: new Date().toISOString(),
    day: slim(day.candles),
    week: week.ok ? slim(week.candles) : [],
    index,
  };
  writeFileSync(out, JSON.stringify(payload));
  okCount++;
  console.log(`  ${code} ${payload.day.length} 根日线 / ${payload.week.length} 根周线 / 指数 ${index?.length ?? 0} 根`);
}

console.log(`\n下载 ${okCount} 只，跳过 ${skip} 只（已有）`);
