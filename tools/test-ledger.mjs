/**
 * 付费台账：只验一件事 —— 「命中门」与「改变动作」不是一回事。
 *
 * 为什么单独测。台账存在的意义是回答「付费数据到底做了什么」。如果它把
 * 「财务门命中」写成「改了动作」，用户就会以为不买是财报挡的；而真实情况可能是
 * 赔率本来就算不过账，财报只是同一件事的另一种说法。这一层写错，比不写更糟：
 * 它给了一个可核对的假因果。
 *
 * 四组输入：
 * ① 结论由财务门挡下（wait-finance）→ 记为「改动作」；
 * ② 结论由赔率挡下（wait-ev），同时财务门也命中 → 记为「只做参照」并说明；
 * ③ 没有财报 → 「没取到财报」；
 * ④ 付费取数失败 → failed: true，且所有项列进 absent。
 *
 * 用法：node tools/test-ledger.mjs
 *
 * @author cai shan
 * @date 2026-10-25 17:20
 */

import { paidLedger } from '../lib/paidledger.js';

let pass = 0;
let fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  PASS  ${name}${extra ? `  → ${extra}` : ''}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? `  → ${extra}` : ''}`); }
};

const gate = { verdict: '不行', hard: 2, hits: [{ code: 'z', text: '破产风险分数 0.74' }] };

console.log('\n── ① 结论是财务门挡下的');
{
  const led = paidLedger({
    iv: { ok: true, data: { buyGate: gate, announcements: { n: 3 } } },
    decision: { stance: { side: 'wait', key: 'wait-finance' }, finance: { verdict: '不行', hard: 2 } },
  });
  const hit = (led.changed ?? []).find((x) => /报表硬伤/.test(x.text ?? ''));
  check('财务门被记成「改了动作」', Boolean(hit), hit?.text ?? '（没记）');
  check('「只做参照」里不再重复财务体检', !(led.observe ?? []).includes('财务体检'), (led.observe ?? []).join(','));
}

console.log('\n── ② 结论由赔率挡下，财务门也命中');
{
  const led = paidLedger({
    iv: { ok: true, data: { buyGate: gate, announcements: { n: 3 } } },
    decision: { stance: { side: 'wait', key: 'wait-ev' }, finance: { verdict: '不行', hard: 2 } },
  });
  check('没有把它记成「改了动作」', !(led.changed ?? []).some((x) => /报表硬伤/.test(x.text ?? '')), JSON.stringify(led.changed ?? []));
  check('仍进「只做参照」（要说清命中过）', (led.observe ?? []).includes('财务体检'), (led.observe ?? []).join(','));
}

console.log('\n── ③ 没有财报');
{
  const led = paidLedger({
    iv: { ok: true, data: { announcements: { n: 1 } } },
    decision: { stance: { side: 'wait', key: 'wait-ev' } },
  });
  check('财务体检归到「只做参照」', (led.observe ?? []).includes('财务体检'), (led.observe ?? []).join(','));
  check('没有硬编一条「改了动作」', (led.changed ?? []).length === 0, String((led.changed ?? []).length));
}

console.log('\n── ④ 付费取数失败');
{
  const led = paidLedger({ iv: { ok: false, code: 'WAF' }, decision: { stance: { side: 'wait', key: 'wait-ev' } } });
  check('标成 failed', led.failed === true, String(led.failed));
  check('每一项都列进 absent', (led.absent ?? []).length >= 10, String((led.absent ?? []).length));
  check('没有把失败说成「没改变动作」', (led.changed ?? []).length === 0);
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
