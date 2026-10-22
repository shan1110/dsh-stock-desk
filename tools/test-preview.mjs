/**
 * 静态预览的体检：页面能生成，且正文里没有「只在人眼里才看得见」的脏东西。
 *
 * 为什么值得单独一套。148 节里的三个缺陷全是**渲染出来才发现**的：
 * 条宽写成 `45.45454545454545%`、`{a}` 占位符原样漏到界面上、同一屏两处概率一个取整一个不取。
 * 断言当时是绿的，因为它们都在断言结构与数字，没人在看「生成出来的字符串长什么样」。
 * 这套件就是把「长什么样」变成可判定条件。
 *
 * 用法：node tools/test-preview.mjs
 *
 * @author cai shan
 * @date 2026-10-27 16:40
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, rmSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let pass = 0;
let fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  PASS  ${name}${extra ? `  → ${extra}` : ''}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? `  → ${extra}` : ''}`); }
};

const dir = mkdtempSync(join(tmpdir(), 'skd-preview-'));
const flat = join(dir, 'flat.html');
const held = join(dir, 'held.html');
const run = (out, extra = []) => execFileSync(process.execPath, [
  'tools/preview-card.mjs', `--out=${out}`, ...extra,
], { stdio: 'pipe' }).toString();

console.log('\n── 生成');
{
  let err = null;
  try { run(flat); } catch (e) { err = e; }
  check('空仓页生成成功', !err, err ? String(err.stderr ?? err).slice(0, 160) : '');
  let err2 = null;
  try { run(held, ['--held', '--code=sz002739']); } catch (e) { err2 = e; }
  check('持仓页生成成功', !err2, err2 ? String(err2.stderr ?? err2).slice(0, 160) : '');
  check('两个文件都在', existsSync(flat) && existsSync(held));
}

const flatHtml = existsSync(flat) ? readFileSync(flat, 'utf8') : '';
const heldHtml = existsSync(held) ? readFileSync(held, 'utf8') : '';
/** 只看正文：样式表里出现 `{a}` 这类是正常的（CSS 没有占位符，但注释里可能有说明） */
const bodyOf = (h) => h.slice(h.indexOf('<div class="wrap">'));

console.log('\n── 该有的块都在');
{
  const b = bodyOf(heldHtml);
  check('三种走法与概率的图在', /data-sc-hz/.test(b) && /data-sc="up"/.test(b) && /data-sc="down"/.test(b), '');
  check('四种做法四行', (b.match(/data-op-row/g) ?? []).length === 4, String((b.match(/data-op-row/g) ?? []).length));
  check('展开那一行有三条可点的走法', (b.match(/data-op-bar=/g) ?? []).length === 3, String((b.match(/data-op-bar=/g) ?? []).length));
  check('有可点元素标记', /__clickable/.test(b), '');
  check('空仓页没有四种做法（无持仓就没有这四行）', !/data-op-row/.test(bodyOf(flatHtml)), '');
}

console.log('\n── 正文卫生：这些是只有人眼能发现的');
{
  const b = bodyOf(heldHtml);
  const text = b.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const stray = ['{a}', '{b}', '{n}'].filter((k) => text.includes(k));
  check('没有没替换的占位符', stray.length === 0, stray.join(','));
  check('没有 undefined / NaN', !/\bundefined\b|\bNaN\b/.test(text), (text.match(/.{0,20}(undefined|NaN).{0,20}/) ?? [''])[0]);
  // 长小数：正文与 style 里都不该出现 5 位以上小数（1.23457%）
  const longFloat = [...heldHtml.matchAll(/\d+\.\d{5,}/g)].map((m) => m[0]);
  check('没有长小数（成串的 45.45454545）', longFloat.length === 0, longFloat.slice(0, 3).join(','));
  const longNum = [...heldHtml.matchAll(/>[^<]*\d{7,}[^<]*</g)].map((m) => m[0].slice(0, 40));
  check('正文里没有 7 位以上的整数（未格式化的大数）', longNum.length === 0, longNum.slice(0, 2).join(' | '));
  // 函数组件的源码漏进 HTML：这是第一版序列化器真犯过的错
  check('没有函数源码漏进页面', !/<function |=>\s*\{/.test(heldHtml), (heldHtml.match(/<function [^>]{0,40}/) ?? [''])[0]);
  const empties = [...text.matchAll(/：\s*(?=[，。；]|$)/g)].length;
  check('没有「：」后面紧跟标点的空值', empties === 0, String(empties));
}

console.log('\n── 布局依赖的样式真的被打包进去');
{
  check('CSS 至少 20k', heldHtml.length > 20000, String(heldHtml.length));
  check('概率条的样式在', /\.skd-sc-fill\s*\{/.test(heldHtml), '');
  check('四种做法的样式在', /\.skd-op-row/.test(heldHtml) || /\.skd-op-bar/.test(heldHtml), '');
  check('主题变量有兜底', /--dsw-alias-label-primary:#/.test(heldHtml), '');
}

rmSync(dir, { recursive: true, force: true });
console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
