/**
 * 真的走一遍 HTTP：起一个进程内的小服务，把 registerRoutes 当成宿主挂上去，
 * 然后用 fetch 打真实路径，断言信封、参数解析、以及新增的 /screen。
 *
 * 为什么值得单开一套：单元测试调用的是函数，浏览器调用的是 HTTP。
 * 两者之间还隔着「路由表有没有这一条」「查询参数叫什么」「信封是不是 {ok,data}」「404 怎么回」。
 * 上一轮 `/screen` 在运行中的宿主上返回 404（宿主还是旧代码），而源码里明明写了这条路由 ——
 * 那类问题只有真的发一次请求才看得见。
 *
 * 不碰网络：行情用夹具喂，模型用桩件喂。
 *
 * 用法：node tools/test-http.mjs
 */

import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { registerRoutes, API_PREFIX } from '../lib/routes.js';
import { INDEX_CODE } from '../lib/analysis.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

const fx = JSON.parse(readFileSync('tools/fixtures/sz002739.json', 'utf8'));
const market = {
  async kline(code, o = {}) {
    if (code === INDEX_CODE || code === 'sh000001') return { ok: true, candles: fx.index.candles, deepOk: true, name: '上证指数' };
    if (o.period === 'week') return { ok: true, candles: fx.week.candles };
    return { ok: true, candles: fx.day.candles, deepOk: true };
  },
  async session() { return { open: true }; },
  async overview() { return null; },
  async quote() { return null; },
  async minute() { return { ok: true, points: [] }; },
  async breadth() { return null; },
};
const store = {
  async load() { return { groups: [{ id: 'watch', name: '自选', items: ['sz002739', 'sh600519'] }], investoday: {}, positions: {} }; },
  async save() {},
};
// 模型桩：吐一段只含编号的合规 JSON，用来验证 /narrate 这一路的信封
const llm = {
  stream() {
    const text = JSON.stringify({
      summary: '今天先别动手，等 SC.up 那一格的变化。',
      decision: { text: 'DEC.action 是等：这笔的代价与收益差不多。' },
      paths: [
        { sc: 'up', text: '先到上方就按止盈处理，引 SC.up。' },
        { sc: 'down', text: '先到下方就按纪律走，引 SC.down。' },
        { sc: 'flat', text: '两边都没碰就继续等，引 SC.flat。' },
      ],
      advice: [
        { q: 'buy', verdict: '等一下', text: '引 DEC.action 与 SC.up。' },
        { q: 'add', verdict: '等一下', text: '现在补仓不划算，引 DEC.ev。' },
        { q: 'sell', verdict: '继续拿', text: '没有跌破 DEC.down。' },
        { q: 'hold', verdict: '一两周', text: '引 HC.line 那一条。' },
        { q: 'risk', verdict: '技术面', text: '引 SC.flat。' },
      ],
      why: ['DEC.action 是等，因为 DEC.ev 不高。'],
      observations: ['SC.flat 那一格说明两边都没碰的机会也不小。'],
      glossary: {},
      caveat: '',
    });
    return (async function* gen() {
      yield { type: 'text-delta', text };
      yield { type: 'usage', usage: { outputTokens: 40 } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    })();
  },
  resolveModelInfo() { return { reasoning: { efforts: [{ id: 'high' }] } }; },
  listProviders() { return [{ id: 'p' }]; },
};

let handler = null;
registerRoutes({
  webServer: { register: (spec) => { handler = spec.handler; return () => {}; } },
}, { market, store, llm, modelSelection: { currentSelection: () => ({ provider: 'p', model: 'm' }) } });

const server = createServer((req, res) => handler(req, res));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}${API_PREFIX}`;

const get = async (path) => {
  const res = await fetch(base + path);
  return { status: res.status, body: await res.json().catch(() => null) };
};
const post = async (path, body) => {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

try {
  console.log('\n── 信封与路由表');
  {
    check('已注册 handler', typeof handler === 'function', typeof handler);
    // /narrate 的 GET 是「解读能力自述」，只需要 llm 桩件，不必铺整套组合层
    const r = await get('/narrate');
    check('/narrate 200 且是 {ok,data} 信封', r.status === 200 && r.body?.ok === true && r.body.data, `${r.status}`);
    check('自述里报了可用的模型路由', r.body?.data?.route?.model === 'm', JSON.stringify(r.body?.data?.route));
    const nf = await get('/nope');
    check('不存在的路径回 404 且带中文说明', nf.status === 404 && /没有这个接口/.test(nf.body?.error ?? ''), nf.body?.error);
  }

  console.log('\n── /analysis（免费档）');
  {
    const r = await get('/analysis?code=sz002739&paid=0');
    const d = r.body?.data;
    check('200', r.status === 200, String(r.status));
    check('有今日结论与三条走法', d?.decision?.stance?.side && Array.isArray(d?.decision?.trees), '');
    // 事实表不由 /analysis 下发：解读在服务端用 renderFacts 现算（避免界面把一份长文本转来转去）
    check('带三个价位', Boolean(d?.decision?.up?.price && d?.decision?.down?.price), `${d?.decision?.up?.price}/${d?.decision?.down?.price}`);
    check('空仓时不画四种做法（options 为 null）', d?.options === null, String(d?.options ?? 'null'));
    check('带「什么情况做什么」', Boolean(d?.playbook?.rows?.length), String(d?.playbook?.rows?.length));
    check('缺 code 时报错而不是空白', (await get('/analysis')).status !== 200, '');
  }

  console.log('\n── /analysis（持仓）');
  {
    // 换个 store：这只票有 2000 股，四种做法就该出现
    const holdStore = {
      async load() { return { groups: [], investoday: {}, positions: { sz002739: { held: true, cost: fx.day.candles.at(-1).close, shares: 2000 } } }; },
      async save() {},
    };
    registerRoutes({ webServer: { register: (spec) => { handler = spec.handler; return () => {}; } } },
      { market, store: holdStore, llm, modelSelection: { currentSelection: () => ({ provider: 'p', model: 'm' }) } });
    const r = await get('/analysis?code=sz002739&paid=0');
    const d = r.body?.data;
    check('持仓时有四种做法', Boolean(d?.options?.rows?.length >= 2), String(d?.options?.rows?.length));
    check('持仓时给出持仓块', Boolean(d?.position?.held), String(d?.position?.held));
    // 切回空仓 store，后面的用例仍按空仓跑
    registerRoutes({ webServer: { register: (spec) => { handler = spec.handler; return () => {}; } } },
      { market, store, llm, modelSelection: { currentSelection: () => ({ provider: 'p', model: 'm' }) } });
  }

  console.log('\n── /screen（这一轮的重点）');
  {
    const r = await get('/screen?codes=sz002739,sh600519&limit=4');
    const d = r.body?.data;
    check('200', r.status === 200, String(r.status));
    check('两只票各一行', Array.isArray(d?.rows) && d.rows.length === 2, String(d?.rows?.length));
    check('每行带结论与胜率', d?.rows?.every((x) => x.ok && x.side && Number.isFinite(x.upPct)), '');
    check('带汇总句', typeof d?.text === 'string' && d.text.length > 5, d?.text?.slice(0, 30));
    check('默认免费档', d?.paid === false, String(d?.paid));
    const one = await get('/screen?codes=sz002739');
    check('只给一只时也只算一只', one.body?.data?.rows?.length === 1, String(one.body?.data?.rows?.length));
  }

  console.log('\n── /narrate（模型桩）');
  {
    const r = await post('/narrate?paid=0', { code: 'sz002739' });
    const d = r.body?.data;
    check('200', r.status === 200, String(r.status));
    check('拿回一段解读', typeof d?.narration?.summary === 'string' && d.narration.summary.length > 0, d?.narration?.summary?.slice(0, 20));
    check('编号已被替换成人话（正文里没有裸编号）', !/[A-Z]{2,}\./.test(d?.narration?.summary ?? ''), d?.narration?.summary);
    check('五问齐全', Array.isArray(d?.narration?.advice) && d.narration.advice.length === 5, String(d?.narration?.advice?.length));
  }
} finally {
  await new Promise((r) => server.close(r));
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
