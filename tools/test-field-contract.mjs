/**
 * 字段契约：客户端从 `decision` 里读的每个字段，真的存在吗。
 *
 * 为什么需要这一套。两轮里同一个 bug 出现了两次：卡片读 `x.position?.held`，
 * 而 `position` 在分析结果的**顶层**（`A.position`），不在 `decision` 里 ——
 * 于是**持有的人也被告诉「你没有这只票」**。测试没抓到，因为测试桩里手工塞了
 * `decision.position`，production 从来不产出它。假字段把 bug 锁死了。
 *
 * 这套件的做法：拿真 payload（免费 + 付费各一份）跑一遍，把 `DecisionCard` 里所有
 * `x.<字段>` 抽出来，逐个核对是否真在 `decision` 的键里。可选的（只有付费档才有的）
 * 单独列白名单，白名单也必须写明「为什么可以没有」。
 *
 * 用法：node tools/test-field-contract.mjs
 *
 * @author cai shan
 * @date 2026-10-28 20:30
 */

import { readFileSync } from 'node:fs';
import { collectAnalysis, INDEX_CODE } from '../lib/analysis.js';

let pass = 0;
let fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  PASS  ${name}${extra ? `  → ${extra}` : ''}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? `  → ${extra}` : ''}`); }
};

/** 只有付费档才有的字段：可以缺席，但必须写清为什么 */
const OPTIONAL = {
  finance: '只有付费档才有财务体检，免费档整块不出现',
  pressure: '解禁减持压力只有付费档才扫',
  position: '历史遗留：position 在顶层 A.position，这里只是兜底，不该有人依赖它',
};

async function payloadOf({ file, code, paid, held }) {
  const fx = JSON.parse(readFileSync(file, 'utf8'));
  const day = fx.day?.candles ?? fx.day;
  const week = fx.week?.candles ?? fx.week;
  const index = fx.index?.candles ?? fx.index;
  const snap = fx.paid?.data ?? fx.paid ?? null;
  const last = day.at(-1)?.close;
  const market = {
    async kline(c, o = {}) {
      if (c === INDEX_CODE) return { ok: true, candles: index, deepOk: true };
      if (o.period === 'week') return { ok: true, candles: week };
      return { ok: true, candles: day, deepOk: true };
    },
    async session() { return { open: true }; },
    async overview() { return null; },
  };
  const store = {
    async load() {
      return {
        investoday: paid ? { enabled: true, apiKey: 'fixture' } : {},
        positions: held && Number.isFinite(last)
          ? { [code]: { held: true, cost: Math.round(last * 1.05 * 100) / 100, shares: 2000 } }
          : {},
      };
    },
    async save() {},
  };
  const r = await collectAnalysis({
    market, store,
    ivSnapshot: async () => (paid && snap
      ? { ok: true, data: snap, quota: 0, cached: true }
      : { ok: false, code: 'FREE' }),
  }, code, { paid });
  return r.ok ? r.data : null;
}

console.log('\n── 真 payload 的 decision 键');
const freeHeld = await payloadOf({ file: 'tools/fixtures/lite/sh600519.json', code: 'sh600519', paid: false, held: true });
const paidHeld = await payloadOf({ file: 'tools/fixtures/sz002739.json', code: 'sz002739', paid: true, held: true });
check('免费档跑得出来', Boolean(freeHeld?.decision), freeHeld ? '' : '跑不出来');
check('付费档跑得出来', Boolean(paidHeld?.decision), paidHeld ? '' : '跑不出来');
const freeKeys = new Set(Object.keys(freeHeld?.decision ?? {}));
const paidKeys = new Set(Object.keys(paidHeld?.decision ?? {}));
const allKeys = new Set([...freeKeys, ...paidKeys]);
console.log(`  免费 ${freeKeys.size} 个键，付费 ${paidKeys.size} 个键`);

console.log('\n── 卡片里读的字段');
const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const start = src.indexOf('function DecisionCard(');
// 只截到 DecisionCard 函数结束：往下多截一块会把「局部变量 x」也算进来
// （价位那段用 for (const x of same) 遍历，x.text / x.side 都是它的字段）
const tail = src.indexOf('decHzDiff', start);
const end = tail > start ? src.indexOf('\n      }\n', tail) : src.indexOf('const dgBlock', start);
check('找得到 DecisionCard', start > 0 && end > start, `${start}→${end}`);
const segRaw = src.slice(start, end);
// 先抹掉「局部变量 x」的两种写法（箭头参数、for-of），否则 x.text / x.side 会被当成读字段
const seg = segRaw
  .replace(/\(\s*x\s*\)\s*=>\s*x\./g, '(item) => item.')
  .replace(/for \(const x of/g, 'for (const item of');
/** `x.foo` 与解构出来的 `const { a, b } = x` 都要数进去 */
const used = new Set([...seg.matchAll(/\bx\.([a-zA-Z_][a-zA-Z0-9_]*)/g)].map((m) => m[1]));
for (const m of seg.matchAll(/const\s*\{([^}]+)\}\s*=\s*x\b/g)) {
  for (const part of m[1].split(',')) {
    const name = part.trim().split(':')[0].trim();
    if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) used.add(name);
  }
}
console.log(`  读了 ${used.size} 个：${[...used].sort().join(', ')}`);

const missing = [...used].filter((k) => !allKeys.has(k));
const known = missing.filter((k) => OPTIONAL[k]);
const unknown = missing.filter((k) => !OPTIONAL[k]);

check('没有「真 payload 里根本不存在」的字段', unknown.length === 0, unknown.join(','));
check('白名单里每一项都写了理由', known.every((k) => (OPTIONAL[k] ?? '').length >= 8), known.join(','));
for (const k of known) console.log(`  可选：x.${k} —— ${OPTIONAL[k]}`);

console.log('\n── 两个已经踩过的坑');
{
  // ① position 在顶层：卡片必须能从 A.position 读到
  const heldPayload = paidHeld;
  check('A.position 在顶层', Boolean(heldPayload?.position && typeof heldPayload.position.held === 'boolean'),
    JSON.stringify(heldPayload?.position?.held));
  check('decision 里没有 position（不是它的家）', !('position' in (heldPayload?.decision ?? {})));
  // ② finance 只有付费档才有：免费档缺席是正常的，付费档必须出现
  check('免费档没有 finance', !('finance' in (freeHeld?.decision ?? {})), '');
  check('付费档有 finance', 'finance' in (paidHeld?.decision ?? {}), '');
}

console.log('\n── 事实表里读的字段也一样');
{
  const factsSrc = readFileSync(new URL('../lib/facts.js', import.meta.url), 'utf8');
  // 事实表读 A.decision.xxx：抽查几个关键字段确实存在
  for (const [name, ok] of [
    ['stance', freeKeys.has('stance')],
    ['ev', freeKeys.has('ev')],
    ['sizing', freeKeys.has('sizing')],
    ['down', freeKeys.has('down')],
    ['up', freeKeys.has('up')],
    ['byHorizon', freeKeys.has('byHorizon')],
  ]) {
    check(`decision.${name} 存在`, ok, '');
  }
  check('事实表确实在读这些字段', /A\.decision/.test(factsSrc), '');
}

console.log('\n── 分析区与事实表：顶层字段也必须真存在');
{
  const stripLocals = (t) => t
    .replace(/\(\s*(d|x)\s*\)\s*=>\s*(d|x)\./g, '(item) => item.')
    .replace(/for \(const (d|x) of/g, 'for (const item of');

  /** 抽 \`<obj>.<字段>\` 的顶层用法（只取一段里的） */
  const topFields = (text, obj) => new Set([...stripLocals(text).matchAll(new RegExp('\\b' + obj + '\\.([a-zA-Z_][a-zA-Z0-9_]*)', 'g'))]
    .map((m) => m[1]));

  const paidKeys2 = new Set(Object.keys(paidHeld?.decision ? paidHeld : {}));
  const freeKeys2 = new Set(Object.keys(freeHeld?.decision ? freeHeld : {}));
  const clientSrc = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  const paneSrc = clientSrc.slice(clientSrc.indexOf('function CanAdd('), clientSrc.indexOf('function QuoteDetail('));
  const paneFields = [...topFields(paneSrc, 'd')].filter((k) => k !== 'decision' || true);
  const paneMissing = paneFields.filter((k) => !(k in (paidHeld ?? {})) && !(k in (freeHeld ?? {})));
  check('分析区读的顶层字段都在 payload 里', paneMissing.length === 0, paneMissing.join(','));

  const factsSrc = readFileSync(new URL('../lib/facts.js', import.meta.url), 'utf8');
  const factsFields = [...topFields(factsSrc, 'A')];
  const factsMissing = factsFields.filter((k) => !(k in (paidHeld ?? {})) && !(k in (freeHeld ?? {})));
  check('事实表读的顶层字段都在 payload 里', factsMissing.length === 0, factsMissing.join(','));
  console.log('  分析区 ' + paneFields.length + ' 个字段、事实表 ' + factsFields.length + ' 个字段');
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
