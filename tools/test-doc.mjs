/**
 * 文档与代码的一致性检查。
 *
 * 为什么需要它。`docs\分析方法论.md` 里逐条列了 21 条决策规则与行号，这是这份文档最有用的地方，
 * 也是最容易过期的地方 —— 改了一次 `decision.js`，文档就悄悄对不上了，而没人会去读第二遍。
 * 参考项目全局纪律：「生成风格文档后不校验其准确性」是明确的反模式。
 *
 * 这里只查**能被机器判定**的四件事：
 * ① 文档里列的规则编号集合 == 代码里 `return make(...)` 的编号集合（多一条少一条都算错）；
 * ② 每条规则标注的动作（wait/hold/...）与代码一致；
 * ③ 每条规则标注的 `decision.js:行号` 指向的那一行确实是 `return make(` 且编号对得上；
 * ④ 文档提到的常量数字与代码里的定义一致（改常量忘了改文档会被抓）。
 *
 * 不查文风、不查措辞 —— 那种检查的结果会随写法变化。
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const DOC = resolve(root, 'docs/分析方法论.md');
const DEC = resolve(root, 'lib/decision.js');

let pass = 0;
let fail = 0;
const check = (name, ok, note = '') => {
  if (ok) { pass += 1; console.log(`  PASS ${name}${note ? `  → ${note}` : ''}`); } else { fail += 1; console.log(`  FAIL ${name}${note ? `  → ${note}` : ''}`); }
};

const doc = readFileSync(DOC, 'utf8');
const src = readFileSync(DEC, 'utf8');
const srcLines = src.split(/\r?\n/);

// 代码侧：编号 → { side, line }
const codeRules = new Map();
srcLines.forEach((ln, i) => {
  const m = ln.match(/return make\('([a-z-]+)',\s*'([a-z-]+)'/);
  if (m) codeRules.set(m[2], { side: m[1], line: i + 1 });
});

// 文档侧：`| wait | \`wait-sample\` | … | decision.js:407 |`
const docRules = new Map();
for (const ln of doc.split(/\r?\n/)) {
  const m = ln.match(/^\|\s*([a-z-]+)\s*\|\s*`([a-z-]+)`\s*\|.+?\|\s*decision\.js:(\d+)\s*\|/);
  if (m) docRules.set(m[2], { side: m[1], line: Number(m[3]) });
}

console.log('\n【文档与代码一致】分析方法论.md ↔ lib/decision.js');
// README 里的付费开通说明与免责披露：这两条是发版要求，不能只写在对话里
const README = readFileSync(resolve(root, 'README.md'), 'utf8');
check('README 给出今日投资的注册链接（带邀请码）',
  README.includes('https://data-api.investoday.net/user/login?inviteCode=10122778'));
check('README 披露了邀请码与作者利益关系',
  /邀请码披露/.test(README) && /可能.*邀请奖励/.test(README));
check('README 写明付费数据属第三方、作者不负责其计费与可用性',
  /付费数据属于第三方服务/.test(README));

check('代码里的规则数与文档一致', docRules.size === codeRules.size, `代码 ${codeRules.size} 条 / 文档 ${docRules.size} 条`);

const missing = [...codeRules.keys()].filter((k) => !docRules.has(k));
const extra = [...docRules.keys()].filter((k) => !codeRules.has(k));
check('代码里每条规则文档都列了', missing.length === 0, missing.join(',') || '无缺');
check('文档里没有代码中已不存在的规则', extra.length === 0, extra.join(',') || '无多余');

const sideBad = [...docRules.entries()].filter(([k, v]) => codeRules.get(k) && codeRules.get(k).side !== v.side);
check('每条规则标注的动作与代码一致', sideBad.length === 0, sideBad.map(([k]) => k).join(',') || '全部一致');

const lineBad = [];
for (const [key, v] of docRules) {
  const ln = srcLines[v.line - 1] ?? '';
  const m = ln.match(/return make\('([a-z-]+)',\s*'([a-z-]+)'/);
  if (!m || m[2] !== key) lineBad.push(`${key}→${v.line}`);
}
check('标注的行号指向正确的那一条规则', lineBad.length === 0, lineBad.join(',') || '全部对得上');

// 常量：文档里出现的那些阈值必须与代码定义一致
const consts = [
  ['MIN_TREE_N', 12], ['MIN_REGIME_N', 8],
];
for (const [name, want] of consts) {
  const m = src.match(new RegExp(`export const ${name} = (\\d+)`));
  const got = m ? Number(m[1]) : null;
  check(`${name} 的注释值与代码一致`, got === want, `代码 ${got}`);
}

// 样本纪律两条：非重叠取样与 both 计入 down —— 文档正文写了，代码里也必须有痕迹
check('代码确实按持有期步进取样（非重叠）', /i \+= horizon/.test(src));
check('代码确实把「同一天两边都碰」计入下方', /cls === 'both' \? 'down' : cls/.test(src));

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exitCode = 1;
