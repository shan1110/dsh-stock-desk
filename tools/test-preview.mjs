/**
 * 静态预览的体检：页面能生成，且正文里没有「只在人眼里才看得见」的脏东西。
 *
 * 为什么值得单独一套。148 节里的三个缺陷全是**渲染出来才发现**的：
 * 条宽写成 `45.45454545454545%`、`{a}` 占位符原样漏到界面上、同一屏两处概率一个取整一个不取。
 * 断言当时是绿的，因为它们都在断言结构与数字，没人在看「生成出来的字符串长什么样」。
 *
 * 这一版把口径从「一只票」扩到**41 只票 × 空仓/持仓**：脏文案往往只在个别形态下出现
 * （样本不足、缺口、周线缺失、清仓只有一行），一只票看不全。
 *
 * 用法：
 *   node tools/test-preview.mjs            # 全部 82 张
 *   node tools/test-preview.mjs --quick    # 只跑一只票（改界面时的手感）
 *
 * @author cai shan
 * @date 2026-10-27 16:40
 */

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderCard } from './preview-render.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const QUICK = process.argv.includes('--quick');

let pass = 0;
let fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  PASS  ${name}${extra ? `  → ${extra}` : ''}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? `  → ${extra}` : ''}`); }
};

/** 正文：只看 wrap 之后，样式表里的 `{a}` 之类不算 */
const bodyOf = (h) => h.slice(h.indexOf('<div class="wrap">'));
const textOf = (h) => bodyOf(h).replace(/<[^>]+>/g, ' ').replace(/\s\s+/g, ' ');

/** 一张页的卫生问题；返回字符串数组，空数组表示干净 */
function hygieneOf(html) {
  const out = [];
  const text = textOf(html);
  const stray = ['{a}', '{b}', '{n}'].filter((k) => text.includes(k));
  if (stray.length) out.push(`占位符未替换 ${stray.join('/')}`);
  if (/\bundefined\b/.test(text)) out.push('undefined 漏进正文');
  if (/\bNaN\b/.test(text)) out.push('NaN 漏进正文');
  const longFloat = [...html.matchAll(/\d+\.\d{5,}/g)].map((m) => m[0]);
  if (longFloat.length) out.push(`长小数 ${longFloat.slice(0, 2).join(',')}`);
  const longInt = [...text.matchAll(/\d{7,}/g)].map((m) => m[0]);
  if (longInt.length) out.push(`未格式化的大数 ${longInt.slice(0, 2).join(',')}`);
  if (/<function |=>\s*\{/.test(html)) out.push('函数源码漏进页面');
  if (/：\s*(?=[，。；]|$)/.test(text)) out.push('「：」后面紧跟标点');
  if (/\bnull\b|Infinity/.test(text)) out.push('null/Infinity 漏进正文');
  if (/—%/.test(text)) out.push('「—%」这种半截值');
  return out;
}

const codes = QUICK
  ? ['sz002739']
  : readdirSync(join(ROOT, 'tools/fixtures/lite'))
    .filter((f) => f.endsWith('.json') && !f.startsWith('_'))
    .map((f) => f.replace('.json', ''));

console.log(`\n── 生成 ${codes.length} 只 × 2 视角`);
const pages = [];
{
  let bad = 0;
  let noRows = 0;
  for (const code of codes) {
    for (const held of [false, true]) {
      const r = await renderCard({ code, held });
      if (!r.ok) { bad++; console.log(`  FAIL  ${code}${held ? '（持仓）' : ''} 渲染失败  → ${r.error}`); continue; }
      pages.push({ code, held, html: r.html, info: r.info });
      if (held && r.info.optionRows === 0) noRows++;
    }
  }
  check('全部渲染成功', bad === 0, bad ? `${bad} 张失败` : `${pages.length} 张`);
  if (!QUICK) check('持仓视角都算出了四种做法', noRows === 0, `缺 ${noRows} 张`);
}

console.log('\n── 每张页的正文卫生');
{
  const offenders = [];
  for (const p of pages) {
    const issues = hygieneOf(p.html);
    if (issues.length) offenders.push(`${p.code}${p.held ? '（持）' : ''}: ${issues.join('；')}`);
  }
  check('没有脏文案', offenders.length === 0, offenders.slice(0, 6).join(' | '));
}

console.log('\n── 持仓页该有的块');
{
  const heldPages = pages.filter((p) => p.held);
  const missing = heldPages.filter((p) => {
    const b = bodyOf(p.html);
    return !/data-sc-hz/.test(b) || !/data-op-row/.test(b) || (b.match(/data-op-bar=/g) ?? []).length !== 3;
  });
  const noDec = pages.filter((p) => !/data-dec=/.test(bodyOf(p.html)));
  check('决策卡在每张页上', noDec.length === 0, noDec.slice(0, 4).map((p) => p.code).join(','));
  check('三块都在（走势图 / 四行做法 / 三条可点走法）', missing.length === 0, missing.slice(0, 4).map((p) => p.code).join(','));
  const noClick = heldPages.filter((p) => !/__clickable/.test(p.html));
  check('每张持仓页都有可点元素', noClick.length === 0, noClick.slice(0, 4).map((p) => p.code).join(','));
  const flatRows = pages.filter((p) => !p.held && /data-op-row/.test(bodyOf(p.html)));
  check('空仓页不出现四种做法', flatRows.length === 0, flatRows.slice(0, 4).map((p) => p.code).join(','));
}

console.log('\n── 持仓与空仓的说法不能反');
{
  // 这条断言来自一个真 bug：卡片读 x.position（decision 里没有这个字段），
  // 于是持有的人也被告诉「你没有这只票」
  const heldPages = pages.filter((p) => p.held);
  const flatPages = pages.filter((p) => !p.held);
  const wrongHeld = heldPages.filter((p) => /你没有这只票/.test(textOf(p.html)));
  const wrongFlat = flatPages.filter((p) => /你有这只票/.test(textOf(p.html)));
  check('持仓页说「你有这只票」', wrongHeld.length === 0, wrongHeld.slice(0, 4).map((p) => p.code).join(','));
  check('空仓页说「你没有这只票」', wrongFlat.length === 0, wrongFlat.slice(0, 4).map((p) => p.code).join(','));
}

console.log('\n── 已跌破止损时，期望与清仓并排要解释');
{
  const exits = pages.filter((p) => /data-dec="exit-stop"/.test(p.html));
  const missing = exits.filter((p) => !/data-exit-note/.test(p.html));
  const text = exits.map((p) => textOf(p.html)).join(' ');
  check('有 exit-stop 的页都带说明', exits.length > 0 && missing.length === 0, `${exits.length} 张，缺 ${missing.length} 张`);
  check('说明里点出「不等于继续持有的结果」', !exits.length || text.includes('不等于继续持有的结果'), '');
}

console.log('\n── 样式真的被打包进去');
{
  const one = pages[0]?.html ?? '';
  check('单页至少 20k（CSS 在里面）', one.length > 20000, String(one.length));
  check('概率条样式在', /\.skd-sc-fill\s*\{/.test(one), '');
  check('做法行样式在', /\.skd-op-row/.test(one) || /\.skd-op-bar/.test(one), '');
  check('主题变量有兜底', /--dsw-alias-label-primary:#/.test(one), '');
  const small = pages.filter((p) => p.html.length < 20000);
  check('没有明显偏小的页（少渲染了块）', small.length === 0, small.slice(0, 4).map((p) => `${p.code}:${p.html.length}`).join(','));
  if (!QUICK) {
    const sizes = pages.map((p) => p.html.length).sort((a, b) => a - b);
    console.log(`  页面大小 最小 ${sizes[0]} / 中位 ${sizes[Math.floor(sizes.length / 2)]} / 最大 ${sizes.at(-1)}`);
  }
}

// 留两张给人看：改完界面跑一次，双击就能看
if (!QUICK) {
  for (const [held, name] of [[false, '预览-分析卡片-sz002739.html'], [true, '预览-分析卡片-sz002739-持仓.html']]) {
    const page = pages.find((p) => p.code === 'sz002739' && p.held === held);
    if (page) writeFileSync(join(ROOT, 'docs', name), page.html, 'utf8');
  }
  console.log('  已刷新 docs/ 下两张预览页');
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
