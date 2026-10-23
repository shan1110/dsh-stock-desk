/**
 * 配置写入的合并语义（开发用）
 * 用法：node tools/test-config-merge.mjs
 *
 * 为什么要有这一套：2026-10-23 我做样本时只 POST 了 { config: { positions } }，
 * 服务端用 `{ ...incoming }` 当新配置，把 investoday（含 apiKey）、groups、ui、alerts
 * 一起冲成默认值 —— 用户的 key 被一次「只想改持仓」的调用抹掉了。
 * 这里断言：局部写入只改那一部分，其余键与 apiKey 原样保留。
 *
 * 不打网络：用假的 store 走真实的 registerRoutes。
 */
import { registerRoutes } from '../lib/routes.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

const base = {
  version: 3,
  groups: [{ id: 'watch', name: '自选', items: ['sh600519'] }],
  ui: { scheme: 'red-up' },
  pill: { on: true },
  analysis: { horizon: 10 },
  quant: {},
  investoday: { enabled: true, apiKey: 'k'.repeat(32) },
  positions: {},
  alerts: [{ code: 'sh600519', above: 1400 }],
};

let current = JSON.parse(JSON.stringify(base));
let saves = 0;
const store = {
  async load() { return current; },
  async save(next) { saves += 1; current = next; return { config: next, notes: [], at: Date.now() }; },
  info() { return { file: '(测试)', savedAt: Date.now() }; },
};
const market = { async kline() { return { ok: false }; }, async session() { return { open: true }; }, async overview() { return null; } };

let routes = null;
const mkCtx = () => ({ webServer: { register: (spec) => { routes = spec.handler; return () => {}; } } });
registerRoutes(mkCtx(), { market, store });
check('注册出了路由', Boolean(routes));

/** 模拟一次 POST /config */
async function postConfig(body) {
  const chunks = [Buffer.from(JSON.stringify(body), 'utf8')];
  const req = {
    method: 'POST',
    url: '/api/stock-desk/config',
    headers: { host: '127.0.0.1' },
    on(ev, fn) {
      if (ev === 'data') chunks.forEach((c) => fn(c));
      if (ev === 'end') fn();
    },
  };
  let out = null;
  const res = {
    statusCode: 0,
    setHeader() {},
    end(text) { out = { status: this.statusCode, body: JSON.parse(text) }; },
    writeHead(code) { this.statusCode = code; },
  };
  await routes(req, res);
  return out;
}

// 只写 positions —— 这是真实踩过的那次
const r1 = await postConfig({ config: { positions: { sh600519: { held: true, cost: 1200, shares: 100 } } } });
check('局部写入返回 200', r1?.status === 200, String(r1?.status));
check('写入的那一部分生效', current.positions?.sh600519?.cost === 1200, JSON.stringify(current.positions));
check('没传的键没被冲掉（groups）', Array.isArray(current.groups) && current.groups.length === 1, JSON.stringify(current.groups));
check('没传的键没被冲掉（alerts）', Array.isArray(current.alerts) && current.alerts.length === 1);
check('没传的键没被冲掉（ui）', current.ui?.scheme === 'red-up');
check('apiKey 保留', current.investoday?.apiKey === 'k'.repeat(32), `长度 ${String(current.investoday?.apiKey ?? '').length}`);
check('key 不出现在响应里', !JSON.stringify(r1?.body ?? {}).includes('k'.repeat(32)));

// 显式填新 key 时应当覆盖
const r2 = await postConfig({ config: { investoday: { enabled: true, apiKey: 'n'.repeat(32) } } });
check('显式填新 key 时覆盖', current.investoday?.apiKey === 'n'.repeat(32));
check('只写 investoday 时 positions 也没丢', current.positions?.sh600519?.cost === 1200);
check('两次写入都落盘', saves === 2, `save 调用 ${saves} 次`);

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
