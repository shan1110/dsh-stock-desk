/**
 * 量一个付费信号到底有没有用（开发用，不参与产品）
 * 用法：node tools/measure-signal.mjs --signal=flow|val|margin [--codes=...] [--days=1600] [--h=10]
 *
 * 背景。用户反复说「付费分析没用好」。付费侧目前只有两道门（公告、财务）与两次降档（共识、下修），
 * 其余信号只做参照。理由以前写成「没有历史序列，无法证伪」—— 这一轮发现对资金流、估值、融资
 * 都不成立：三个接口都能取到上千个交易日的日频历史。
 *
 * 既然有历史，就别猜。用与整套方法论相同的口径量：
 *
 *   ① 信号（三种，见 SIGNALS）；② 结果：信号日之后第 H 个交易日的涨跌幅；
 *   ③ 基准：同一段里的全部交易日；④ 非重叠取样（步长 = H），与 tree 口径一致；
 *   ⑤ 判据：Welch t 值，不到 2 就当没有。
 *
 * 一个必须写下来的经验：第一批只量 3 只票时 t 到过 −2.34，扩到 225 个条件样本后掉到 −0.51。
 * 样本小的显著性基本不可信 —— 这个脚本默认就要求两只以上、条件样本 8 个起，且汇总才是结论。
 *
 * 退出码：0 量完了 / 2 量不出来（没有 key、取不到、样本不足）
 */

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createMarket } from '../lib/market.js';
import { resolveDataDir } from '../lib/store.js';
import { IV_BASE } from '../lib/investoday.js';

const argv = process.argv.slice(2);
const getArg = (name, dflt) => {
  const v = argv.find((a) => a.startsWith(`--${name}=`));
  return v ? v.slice(name.length + 3) : dflt;
};
const SIGNAL = getArg('signal', 'flow');
const codes = getArg('codes', 'sz002739,sh600519,sh601127,sz000001,sh601398,sz300750,sz002594')
  .split(',').map((x) => x.trim()).filter(Boolean);
const DAYS = Number(getArg('days', '1600'));
const H = Number(getArg('h', '10'));
/** 请求之间的间隔（毫秒）。WAF 对「短时间大量分页」很敏感，实测连续几十个请求后会直接回 HTML。 */
const SLEEP = Number(getArg('sleep', '1200'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 付费 apiKey 从原始 config 读，两个坑：
 * ① `store.load()` 返回脱敏配置，`investoday.apiKey` 被抹掉；
 * ② 当前 profile 目录里常常只有 cache.json、没有 config.json，key 在 fallback 的 ~/.dsh/stock-desk。
 */
function readKey() {
  const cands = [join(resolveDataDir().dir, 'config.json'), join(homedir(), '.dsh', 'stock-desk', 'config.json')];
  for (const p of cands) {
    if (!existsSync(p)) continue;
    try {
      const k = String(JSON.parse(readFileSync(p, 'utf8'))?.investoday?.apiKey ?? '').trim();
      if (k) return k;
    } catch { /* 换下一个 */ }
  }
  return '';
}

const key = readKey();
if (!key) {
  console.log('没有付费 apiKey（config.json 的 investoday.apiKey），量不了 —— 退出码 2');
  process.exit(2);
}

/**
 * 翻页取数。
 *
 * 两种形态：日频接口是 POST + body，页大小上限 500；研报接口是 GET + query，页大小上限 50。
 * 上限不同这件事是实测出来的，不是文档写的 —— 页大小超限时接口只回「不能大于最大值」，不说上限。
 */
async function fetchAll(path, plain, needRows, spec) {
  const out = [];
  const size = spec?.pageSize ?? 500;
  const needPages = Math.ceil(needRows / size);
  for (let page = 1; page <= needPages; page += 1) {
    if (page > 1) await sleep(SLEEP);
    try {
      const url = spec?.mode === 'get'
        ? `${IV_BASE}${path}?stockCode=${encodeURIComponent(plain)}&pageNum=${page}&pageSize=${size}`
        : `${IV_BASE}${path}`;
      // eslint-disable-next-line no-await-in-loop
      const res = await fetch(url, spec?.mode === 'get' ? {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}` },
      } : {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ stockCode: plain, pageNum: page, pageSize: size }),
      });
      // eslint-disable-next-line no-await-in-loop
      const text = await res.text();
      if (!text.trim().startsWith('{')) {
        return { ok: false, error: `被拦了（HTTP ${res.status}，回的是一段 HTML 而不是 JSON）—— 等一会儿再跑，别硬打` };
      }
      const j = JSON.parse(text);
      if (j?.code !== 0 || !Array.isArray(j.data)) {
        return { ok: false, error: String(j?.message ?? res.status).slice(0, 120) };
      }
      out.push(...j.data);
      if (j.data.length < size) break;
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e).slice(0, 120) };
    }
  }
  return { ok: true, rows: out };
}

/**
 * 三个信号。每个返回「与 K 线等长、每格是 true/false/null」的数组：
 * true = 信号成立，false = 不成立，null = 这一段数据缺失（不计入任何一组）。
 */
const SIGNALS = {
  flow: {
    path: '/stock/daily-fund-flows',
    title: '连续净流出 ≥3 日',
    test: (rows, dateOf) => {
      const byDate = new Map();
      for (const r of rows) {
        const v = Number(r.mainNetInflow);
        if (Number.isFinite(v)) byDate.set(dateOf(r), v);
      }
      return (date) => {
        const v = byDate.get(date);
        return v === undefined ? null : v < 0;
      };
    },
    needs: 1600,
  },
  val: {
    path: '/stock/val-indicators',
    title: '市盈率处于近三年 20% 分位以下',
    // 要算分位，所以先把整条 PE 序列拿在手里，逐日算「过去 750 个交易日里比它低的比例」
    test: (rows, dateOf) => {
      const pe = new Map();
      for (const r of rows) {
        const v = Number(r.pe);
        if (Number.isFinite(v) && v > 0) pe.set(dateOf(r), v);
      }
      const dates = [...pe.keys()].sort();
      const rank = new Map();
      const WIN = 750;
      for (let i = 0; i < dates.length; i += 1) {
        if (i < 60) continue;
        const lo = Math.max(0, i - WIN + 1);
        let below = 0;
        let total = 0;
        for (let j = lo; j <= i; j += 1) {
          total += 1;
          if (pe.get(dates[j]) < pe.get(dates[i])) below += 1;
        }
        rank.set(dates[i], total > 0 ? (below / total) * 100 : null);
      }
      return (date) => {
        const p = rank.get(date);
        return p === null || p === undefined ? null : p <= 20;
      };
    },
    needs: 1600,
  },
  /**
   * 研报目标价修订（事件型，不是日频序列）。
   *
   * 为什么单独量：付费侧真正有结构的就是「谁在改预期、改多少」。它已经有两条降档规则在用
   * （共识目标价低于现价、最近一份下调 ≥10%），但那两条是**规则**，没有验证过「修订之后会怎样」。
   * 这里把它当事件研究：报告日 D 出现 ≥5% 的上调/下调，看之后 H 个交易日的涨跌。
   *
   * 样本天然稀疏（单只票一年不过十几份报告），所以判据仍然是「合并 t 到 2 才认」。
   */
  /**
   * 目标价隐含空间（水平型，不是事件型）。
   *
   * 这是「共识门」实际用的那个量：分析师给的目标价与现价差多少。门判的是「目标价低于现价」（保险），
   * 而这里量的是反面 ——「目标价远高于现价」到底预不预示上涨。
   * 数据形态是「每份报告一个目标价」，所以按日期滚动取最近一份，再和当日收盘比。
   */
  'rev-upside': {
    path: '/report/stock-forecast-ratings',
    title: '分析师目标价隐含空间 ≥20%',
    mode: 'get',
    pageSize: 50,
    needs: 400,
    test: (rows, dateOf) => {
      // 日期 → 当日最新目标价（同一天多份取中位数上下都差不多，这里取最近一条非空）
      const byDate = new Map();
      for (const r of rows) {
        const tp = Number(r.targetPriceEx);
        if (!Number.isFinite(tp) || tp <= 0) continue;
        byDate.set(dateOf(r), tp);
      }
      const dates = [...byDate.keys()].sort();
      const carry = new Map();
      let cur = null;
      for (const d of dates) {
        cur = byDate.get(d) ?? cur;
        carry.set(d, cur);
      }
      return (date, close) => {
        // 找「不晚于 date」的最近一个目标价
        let best = null;
        for (const d of dates) {
          if (d > date) break;
          best = carry.get(d);
        }
        if (!Number.isFinite(best) || !Number.isFinite(close) || close <= 0) return null;
        return (best / close - 1) * 100 >= 20;
      };
    },
  },
  'rev-up': {
    path: '/report/stock-forecast-ratings',
    title: '研报目标价上调 ≥5%',
    mode: 'get',
    pageSize: 50,
    needs: 300,
    // 事件型：按事件日取样，不按固定网格（否则事件日对不上网格，样本会被漏成 0）
    event: true,
    test: (rows, dateOf) => {
      const up = new Set();
      for (const r of rows) {
        const a = Number(r.targetPriceExPrev);
        const b = Number(r.targetPriceEx);
        if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) continue;
        if ((b - a) / a >= 0.05) up.add(dateOf(r));
      }
      return (date) => up.has(date);
    },
  },
  'rev-down': {
    path: '/report/stock-forecast-ratings',
    title: '研报目标价下调 ≥5%',
    mode: 'get',
    pageSize: 50,
    needs: 300,
    event: true,
    test: (rows, dateOf) => {
      const dn = new Set();
      for (const r of rows) {
        const a = Number(r.targetPriceExPrev);
        const b = Number(r.targetPriceEx);
        if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) continue;
        if ((b - a) / a <= -0.05) dn.add(dateOf(r));
      }
      return (date) => dn.has(date);
    },
  },
  margin: {
    path: '/stock/margin-trades',
    title: '融资余额五日降幅 ≥3%',
    test: (rows, dateOf) => {
      const bal = new Map();
      for (const r of rows) {
        const v = Number(r.marginBalance);
        if (Number.isFinite(v) && v > 0) bal.set(dateOf(r), v);
      }
      const dates = [...bal.keys()].sort();
      const chg = new Map();
      for (let i = 5; i < dates.length; i += 1) {
        const a = bal.get(dates[i - 5]);
        const b = bal.get(dates[i]);
        if (Number.isFinite(a) && Number.isFinite(b) && a > 0) chg.set(dates[i], ((b - a) / a) * 100);
      }
      return (date) => {
        const c = chg.get(date);
        return c === undefined ? null : c <= -3;
      };
    },
    needs: 1600,
  },
};

const spec = SIGNALS[SIGNAL];
if (!spec) {
  console.log(`不认识的信号：${SIGNAL}（可用的：${Object.keys(SIGNALS).join(' / ')}）—— 退出码 2`);
  process.exit(2);
}

const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const sd = (a) => {
  if (a.length < 2) return null;
  const m = mean(a);
  return Math.sqrt(a.reduce((s2, x) => s2 + (x - m) ** 2, 0) / (a.length - 1));
};
const welch = (a, b) => {
  const sa = sd(a); const sb = sd(b);
  if (!sa || !sb || a.length < 3 || b.length < 3) return null;
  return (mean(a) - mean(b)) / Math.sqrt((sa ** 2) / a.length + (sb ** 2) / b.length);
};
const win = (a) => (a.length ? (a.filter((x) => x > 0).length / a.length) * 100 : null);
const dateOf = (r) => String(r.date).slice(0, 10);

console.log(`信号【${spec.title}】→ 之后 ${H} 个交易日涨跌（非重叠取样，步长 ${H}）\n`);

const market = createMarket();
const rowsOut = [];
for (const code of codes) {
  console.log(`──── ${code}`);
  if (rowsOut.length || codes.indexOf(code) > 0) await sleep(SLEEP);
  // eslint-disable-next-line no-await-in-loop
  const got = await fetchAll(spec.path, code.replace(/^(sh|sz|bj)/, ''), Math.min(DAYS, spec.needs), spec);
  if (!got.ok) { console.log(`  取不到：${got.error}`); continue; }
  // eslint-disable-next-line no-await-in-loop
  const kl = await market.kline(code, { period: 'day', limit: 800, deep: true }).catch(() => null);
  const bars = kl?.candles ?? [];
  if (bars.length < 60) { console.log(`  K 线不足（${bars.length} 根），跳过`); continue; }

  const isSignal = spec.test(got.rows, dateOf);
  const close = bars.map((b) => Number(b.close));
  const fwd = (i) => (Number.isFinite(close[i]) && Number.isFinite(close[i + H]) ? ((close[i + H] - close[i]) / close[i]) * 100 : null);
  const cond = [];
  const base = [];
  /**
   * 两种取样：
   * ① 日频信号 —— 固定网格（步长 = H），信号成立的那些格子进条件组；
   * ② 事件型信号 —— 从事件日里挑，且相邻两次至少隔 H 根（否则同一段行情被算两次）；
   *    基准取「非事件日」的同一网格，两组的时间跨度因此可比。
   */
  if (spec.event) {
    let last = -Infinity;
    for (let i = 20; i + H < bars.length; i += 1) {
      if (isSignal(String(bars[i].date).slice(0, 10), close[i]) !== true) continue;
      if (i - last < H) continue;
      const r = fwd(i);
      if (r === null) continue;
      cond.push(r);
      last = i;
    }
    for (let i = 20; i + H < bars.length; i += H) {
      if (isSignal(String(bars[i].date).slice(0, 10), close[i]) === true) continue;
      const r = fwd(i);
      if (r !== null) base.push(r);
    }
  } else {
    for (let i = 0; i + H < bars.length; i += H) {
      const r = fwd(i);
      if (r === null) continue;
      base.push(r);
      if (isSignal(String(bars[i].date).slice(0, 10), close[i]) === true) cond.push(r);
    }
  }
  if (cond.length < 8) { console.log(`  条件组样本只有 ${cond.length} 个，太少，不判`); continue; }
  const t = welch(cond, base);
  rowsOut.push({ code, cond, base, t });
  console.log(`  条件组：${cond.length} 次，平均 ${mean(cond).toFixed(2)}%，胜率 ${win(cond).toFixed(0)}%`);
  console.log(`  基准　：${base.length} 次，平均 ${mean(base).toFixed(2)}%，胜率 ${win(base).toFixed(0)}%`);
  console.log(`  均值差 ${(mean(cond) - mean(base)).toFixed(2)} 个百分点，t = ${t === null ? '—' : t.toFixed(2)}`);
}

console.log('\n════════ 汇总 ════════');
if (!rowsOut.length) {
  console.log('  没有一只票量得出来（样本不足或取不到）');
  process.exitCode = 2;
} else {
  const poolC = rowsOut.flatMap((r) => r.cond);
  const poolB = rowsOut.flatMap((r) => r.base);
  const t = welch(poolC, poolB);
  console.log(`  合计条件组 ${poolC.length} 次，平均 ${mean(poolC).toFixed(2)}%；基准 ${poolB.length} 次，平均 ${mean(poolB).toFixed(2)}%`);
  console.log(`  合并 t = ${t === null ? '—' : t.toFixed(2)}${Math.abs(t ?? 0) >= 2 ? '（超过 2，值得继续）' : '（不到 2，不能当信号用）'}`);
}
