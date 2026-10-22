/**
 * 自选一屏接口（开发用）
 * 用法：node tools/test-screen-route.mjs
 *
 * 不打网络：用假的 market / store 走真实的 registerRoutes + 真实的 collectAnalysis，
 * 断言这条接口把「算不出来的票也要留一行」与「排序按今天该看谁」真正落到了响应里。
 */
import { registerRoutes } from '../lib/routes.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

/** 造一段日线：够分析用它就行 */
const candles = (n = 400, base = 10) => Array.from({ length: n }, (_, i) => ({
  date: `2024-${String(1 + Math.floor(i / 28)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`,
  open: base + Math.sin(i / 9) * 0.3,
  close: base + Math.sin(i / 9) * 0.3 + Math.sin(i / 4) * 0.05,
  high: base + Math.sin(i / 9) * 0.3 + 0.2,
  low: base + Math.sin(i / 9) * 0.3 - 0.2,
  volume: 1_000_000,
}));

const market = {
  async kline(code) {
    if (code === 'sh000001') return { ok: true, candles: candles(200, 3000) };
    if (code === 'bad') return { ok: false, error: '取不到' };
    return { ok: true, candles: candles() };
  },
  async session() { return { open: true }; },
  async overview() { return null; },
};
const store = {
  async load() { return { groups: [{ id: 'watch', name: '自选', items: ['sz000001', 'bad'] }], investoday: {} }; },
  async save() {},
};

let routes = null;
const mkCtx = () => ({ webServer: { register: (spec) => { routes = spec.handler; return () => {}; } } });
registerRoutes(mkCtx(), { market, store });
check('注册出了路由', Boolean(routes), typeof routes);

/** 模拟一次 GET：把 URLSearchParams 与假 res 拼起来 */
const call = async (pathWithQuery) => {
  const u = new URL(`http://x${pathWithQuery}`);
  let payload = null;
  let status = 200;
  const res = {
    writeHead: (s) => { status = s; },
    end: (body) => { try { payload = JSON.parse(body); } catch { payload = body; } },
  };
  await routes({ method: 'GET', url: `/api/stock-desk${pathWithQuery}`, headers: {} }, res, u.searchParams);
  return { status, payload };
};

console.log('\n── 默认取自有分组，且跳过指数');
{
  const r = await call('/screen?limit=5');
  check('200', r.status === 200, String(r.status));
  check('返回 rows 与一句话', Array.isArray(r.payload?.data?.rows) && typeof r.payload?.data?.text === 'string', Object.keys(r.payload?.data ?? {}).join(','));
  const rows = r.payload?.data?.rows ?? [];
  check('两只票各一行（算不出来的也留着）', rows.length === 2, String(rows.length));
  check('算不出来的那只带原因', rows.some((x) => x.code === 'bad' && x.ok === false && x.error), '');
  check('算出来的那只带结论与胜率', rows.some((x) => x.ok && x.side && Number.isFinite(x.upPct)), '');
  check('排序把能算的放前面', rows[0].ok === true && rows[rows.length - 1].ok === false, rows.map((x) => `${x.code}:${x.ok}`).join(','));
  check('默认不是付费档', r.payload?.data?.paid === false, String(r.payload?.data?.paid));
  check('一句话里报了没算出来的数量', /1 只没算出来/.test(r.payload?.data?.text ?? ''), r.payload?.data?.text);
}

console.log('\n── 指定代码');
{
  const r = await call('/screen?codes=sz000001');
  const rows = r.payload?.data?.rows ?? [];
  check('只算指定的那只', rows.length === 1 && rows[0].code === 'sz000001', JSON.stringify(rows.map((x) => x.code)));
}

console.log('\n── 空自选');
{
  const emptyStore = { async load() { return { groups: [], investoday: {} }; }, async save() {} };
  registerRoutes(mkCtx(), { market, store: emptyStore });
  const r = await call('/screen');
  check('没有票时 rows 为空并给出说明', Array.isArray(r.payload?.data?.rows) && r.payload.data.rows.length === 0 && /没有可分析/.test(r.payload?.data?.text ?? ''), r.payload?.data?.text);
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
