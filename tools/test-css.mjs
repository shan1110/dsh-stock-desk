/**
 * 样式覆盖：每个用到的 class 都必须有对应的 CSS 规则。
 *
 * 为什么需要它。界面这半边一直没有浏览器可用（刷新页面才生效，而这会打断用户），
 * 所以「类名写了、样式没写」这种错在源码里看不出来，在测试里也看不出来 ——
 * 元素照常渲染，只是没有样式：宽度塌成 0、颜色用默认值、可点的区域看不见。
 * 这一类问题最像「插件坏了」，而它只是少了一条 CSS。
 *
 * 做法：从 client.js 里抽出 CSS 片段与所有 className，两边对账。
 * 只查静态可判定的部分：模板串里的变量部分（`skd-op-seg ${cls}`）按前缀算，
 * 由 `SKD_*` 常量拼出来的不查。
 *
 * 用法：node tools/test-css.mjs
 *
 * @author cai shan
 * @date 2026-10-25 09:40
 */

import { readFileSync, readdirSync } from 'node:fs';

const src = readFileSync('client.js', 'utf8');

let pass = 0;
let fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  PASS  ${name}${extra ? `  → ${extra}` : ''}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? `  → ${extra}` : ''}`); }
};

// ---- CSS 片段：从 `const CSS = ` 到对应的结束反引号
const cssStart = src.indexOf('const CSS = `');
if (cssStart < 0) { console.log('找不到 CSS 段落'); process.exit(1); }
const cssEnd = src.indexOf('`;', cssStart);
const css = src.slice(cssStart, cssEnd);
console.log(`CSS 片段 ${(css.length / 1024).toFixed(1)} KB`);

const cssClasses = new Set();
for (const m of css.matchAll(/\.(skd-[a-z0-9-]+)/gi)) cssClasses.add(m[1]);
console.log(`CSS 里定义了 ${cssClasses.size} 个 skd- 类`);

// ---- 渲染代码里用到的 className
const used = new Map(); // class -> 首次出现的行号
const lines = src.split('\n');
const codePart = src.slice(cssEnd); // CSS 之后才是渲染代码
const codeLines = codePart.split('\n');
const cssLineCount = src.slice(0, cssEnd).split('\n').length;
codeLines.forEach((line, i) => {
  const lineNo = cssLineCount + i;
  // 只取 className 附近的内容，避免把 data-* 属性、注释也当成类名
  const hits = line.match(/className:\s*["'`]([^"'`]+)["'`]/g) ?? [];
  for (const h of hits) {
    const val = h.replace(/^className:\s*["'`]/, '').replace(/["'`]$/, '');
    for (const tok of val.split(/\s+/)) {
      // 模板串里的 ${...} 片段跳过（那是变量，静态判不了）
      if (!tok || tok.includes('${')) continue;
      if (!tok.startsWith('skd-')) continue;
      if (!used.has(tok)) used.set(tok, lineNo);
    }
  }
});
console.log(`渲染代码里用到 ${used.size} 个 skd- 类（静态可判部分）`);

const testSrc = readdirSync('tools').filter((f) => f.endsWith('.mjs'))
  .map((f) => readFileSync(`tools/${f}`, 'utf8')).join('\n');
const missing = [...used.entries()].filter(([c]) => !cssClasses.has(c));
// 分两类：钩子（测试靠它定位元素，没有样式是正常的）与真孤儿（既没样式也没人引用，
// 多半是写了却忘了接 —— 这类在界面上就是「渲染了但看不见」）
const hooks = missing.filter(([c]) => testSrc.includes(c));
const orphans = missing.filter(([c]) => !testSrc.includes(c));

console.log(`\n── 用了但没有样式的类：${missing.length} 个`);
console.log('\n── 其中是测试钩子（没有样式正常）');
if (!hooks.length) console.log('  （没有）');
else for (const [c, n] of hooks.slice(0, 40)) console.log(`  ${c}  （第 ${n} 行）`);

console.log('\n── 真孤儿：既没有样式，也没有任何测试引用（不判失败，但要睁眼看着它们的增量）');
if (!orphans.length) console.log('  （没有）');
else for (const [c, n] of orphans) console.log(`  ${c}  （第 ${n} 行）`);

// 真正该判死的一条：**可点的东西必须有样式**。
// 依据：界面上 `skd-pb-row` / `skd-op-bar-row` 一直带着 role="button"、tabIndex、title，
// 却一条 CSS 都没有 —— 点下去什么都不变，看起来就像不可点。功能明明在，被样式藏了。
const clickable = [];
lines.forEach((line, i) => {
  // role="button" 与 onClick 都算「可点」：代码里 className 总写在前面，
  // 所以从这一行往回找 8 行
  if (!/role:\s*"button"|onClick:/.test(line)) return;
  for (let k = i; k >= Math.max(0, i - 8); k--) {
    const m = lines[k].match(/className:\s*["'`]([^"'`]+)["'`]/);
    if (!m) continue;
    for (const tok of m[1].split(/\s+/)) {
      if (tok.startsWith('skd-') && !tok.includes('${')) clickable.push([tok, k + 1]);
    }
    break;
  }
});
// 每个可点元素收集自己的类集合，只要其中任意一个类有样式，它就看得见
const byElement = new Map();
lines.forEach((line, i) => {
  if (!/role:\s*"button"|onClick:/.test(line)) return;
  for (let k = i; k >= Math.max(0, i - 8); k--) {
    const m = lines[k].match(/className:\s*["'`]([^"'`]+)["'`]/);
    if (!m) continue;
    const toks = m[1].split(/\s+/).filter((x) => x.startsWith('skd-') && !x.includes('${'));
    if (toks.length) byElement.set(k + 1, toks);
    break;
  }
});
const unstyledClickable = [...byElement.entries()]
  .filter(([, toks]) => !toks.some((x) => cssClasses.has(x)))
  .map(([n, toks]) => [toks.join(' '), n]);
console.log(`\n── 可点元素 ${byElement.size} 个，共用到 ${new Set(clickable.map(([c]) => c)).size} 个类`);
if (!unstyledClickable.length) console.log('  全部有样式');
else for (const [c, n] of unstyledClickable) console.log(`  没有样式：${c}（第 ${n} 行）`);
check('可点的元素都有样式（看得见能点）', unstyledClickable.length === 0, `${unstyledClickable.length} 个元素一类样式都没有`);


// ---- 反向：定义了但没人用的类。这不是错，但长时间留着说明有死样式
const dead = [...cssClasses].filter((c) => !used.has(c));
console.log(`\n── 定义了但没在 className 里出现的类：${dead.length} 个（可能是组合选择器或动态拼接，仅供参考）`);

// ---- 主题令牌：硬编码颜色在浅色主题下会翻车，这条以前抓到过 #fff
const cssNoComment = css.replace(/\/\*[\s\S]*?\*\//g, '');
const hard = [...cssNoComment.matchAll(/#[0-9a-fA-F]{3,6}\b/g)].map((m) => m[0]);
check('CSS 里没有硬编码颜色', hard.length === 0, hard.slice(0, 5).join(' '));

// ---- 可点击元素必须有 role/tabIndex/title 三件套之一，否则键盘用户点不到
const clickables = codeLines.filter((l) => /onClick:/.test(l)).length;
const roles = codeLines.filter((l) => /role: "button"/.test(l)).length;
console.log(`\n可点击绑定 ${clickables} 处，显式 role="button" ${roles} 处`);

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
