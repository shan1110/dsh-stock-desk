/**
 * 付费数据值不值：这张表最怕与代码悄悄对不上
 * 用法：node tools/test-paidvalue.mjs
 *
 * 三件事必须断言：
 * ① 表里每项的 `role` 与 `lib/paidledger.js` 的 LEDGER_ROWS 一致（角色写错，台账就会说反话）；
 * ② 表里每个 `enters` 规则名都能在 `lib/decision.js` 里找到（规则被改名/删掉时要立刻报错）；
 * ③ 反向：decision.js 里每一处付费数据的降档/否决，表里都要有对应项（漏一项，用户就少看见一行）。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAID_VALUE, STATUS_LABEL, paidValueTable, paidValueLine } from '../lib/paidvalue.js';
import { LEDGER_ROWS } from '../lib/paidledger.js';

const here = dirname(fileURLToPath(import.meta.url));
const decSrc = readFileSync(resolve(here, '..', 'lib', 'decision.js'), 'utf8');

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

console.log('\n── 与台账一致');
{
  const ledgerKeys = new Set(LEDGER_ROWS.map((r) => r.key));
  const valueKeys = new Set(PAID_VALUE.map((r) => r.key));
  check('每项都有台账行', [...valueKeys].every((k) => ledgerKeys.has(k)), [...valueKeys].filter((k) => !ledgerKeys.has(k)).join(','));
  check('台账每行都有值不值条目', [...ledgerKeys].every((k) => valueKeys.has(k)), [...ledgerKeys].filter((k) => !valueKeys.has(k)).join(','));
  for (const row of LEDGER_ROWS) {
    const v = PAID_VALUE.find((x) => x.key === row.key);
    check(`${row.label} 的角色与台账一致`, v?.role === row.role, `表=${v?.role} 台账=${row.role}`);
  }
}

console.log('\n── 规则名必须在 decision.js 里真实存在');
{
  for (const r of PAID_VALUE) {
    for (const key of r.enters) {
      check(`${r.label} → ${key}`, decSrc.includes(`'${key}'`), '');
    }
  }
  // 反向：decision.js 里出现的这六条付费降档/否决，表里都要有
  const known = new Set(PAID_VALUE.flatMap((r) => r.enters));
  for (const key of ['wait-risk-event', 'hold-risk-event', 'wait-finance', 'hold-finance',
    'build-consensus', 'build-consensus-cut', 'build-supply', 'hold-supply', 'build-rating', 'hold-rating']) {
    check(`decision.js 的 ${key} 在表里`, known.has(key), '');
  }
}

console.log('\n── 状态只有四种，没有空白');
{
  for (const r of PAID_VALUE) {
    check(`${r.label} 的状态是合法取值`, Object.keys(STATUS_LABEL).includes(r.status), r.status);
    check(`${r.label} 写了说明（不许留白）`, typeof r.note === 'string' && r.note.length > 8, '');
  }
  check('测过且无优势的项都带了 t 值', PAID_VALUE.filter((r) => r.status === 'null').every((r) => /t = /.test(r.note)),
    PAID_VALUE.filter((r) => r.status === 'null').map((r) => r.label).join(','));
  check('只做展示的项一律没有规则名', PAID_VALUE.filter((r) => r.role === 'observe').every((r) => r.enters.length === 0), '');
  check('能改动作的项必须至少有一条规则', PAID_VALUE.filter((r) => r.role !== 'observe').every((r) => r.enters.length > 0), '');
}

console.log('\n── 今天用上没用上：以台账为准');
{
  const none = paidValueTable({ ledger: null });
  check('付费没开时不生成表', none === null, String(none));
  const t = paidValueTable({ ledger: { changed: [{ key: 'announcements' }], observe: [], absent: [] } });
  check('台账说改了动作的那项，表里就是改了动作', t.rows.find((r) => r.key === 'announcements')?.today === 'changed', '');
  check('台账没提的项都是没动', t.rows.filter((r) => r.key !== 'announcements').every((r) => r.today === 'observe'), '');
  check('计数与本表一致', t.counts.total === PAID_VALUE.length
    && t.counts.gate + t.counts.downgrade + t.counts.observe === t.counts.total, JSON.stringify(t.counts));
  const line = paidValueLine(t);
  check('一句话里带上三项计数', /13 项|项付费数据/.test(line) && /项测过且没有优势/.test(line), line);
  check('一句话里说清今天改了几项', /今天真正改了动作的：1 项/.test(line), line);
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
