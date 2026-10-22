import { collectAnalysis } from '../lib/analysis.js';
import { renderFacts } from '../lib/facts.js';
import { createStore } from '../lib/store.js';
import { createMarket } from '../lib/market.js';

delete process.env.DSH_PROFILE_DIR;
delete process.env.DSH_PROFILE;

const store = createStore();
const market = createMarket();
const code = process.argv[2] ?? 'sh601127';
const got = await collectAnalysis({ market, store }, code, { paid: false });
if (!got.ok) { console.error('collect failed:', got.error); process.exit(1); }
const A = got.data;
const lines = renderFacts(A);
const text = lines.join('\n');
console.log('code:', code, '| 收盘:', A.exit?.cost ?? A.ind?.days?.at(-1)?.close, '| 涨跌:', A.chgPct?.toFixed?.(2));
console.log('行数:', lines.length);
console.log('首行:', lines[0]);
console.log('含止损位:', /止损位/.test(text), '| 含加仓触发:', /加仓/.test(text));
