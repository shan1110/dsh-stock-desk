/**
 * 把「分析卡片」渲成一张静态 HTML，用来人眼看版式。
 *
 * 为什么需要它。宿主根路径要鉴权、`/client.js` 在浏览器外取不到、会话里没有浏览器 ——
 * 于是「可点击的概率条到底长什么样」只能靠断言证明结构，证明不了观感。
 * 这个脚本用真组件（`client.js` 的 `__test.optTable` / `scenarioChart`）配真数据
 * （`lib/analysis.js` 跑夹具）生成一张自包含 HTML，双击就能看。
 *
 * 它**不是** mock：组件是客户端那一份，数据是分析模块那一份，CSS 是从 client.js 里抽出来的原样。
 * 它**不保证**交互（onClick 只落成 `__clickable` 标记），也不保证主题色（宿主没注入时用兜底变量）。
 *
 * 渲染逻辑在 `tools/preview-render.mjs`（体检套件要一次渲几十只票，不能每只起一个进程）。
 *
 * 用法：
 *   node tools/preview-card.mjs                        # 默认 sz002739、空仓
 *   node tools/preview-card.mjs --code=sh600519 --held
 *   node tools/preview-card.mjs --out=D:\tmp\card.html
 *   node tools/preview-card.mjs --all                  # 41 只票各一张（体检用）
 *
 * @author cai shan
 * @date 2026-10-27 15:20
 */

import { writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderCard } from './preview-render.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argOf = (name, def) => {
  const a = args.find((x) => x.startsWith(`--${name}=`));
  return a ? a.split('=')[1] : def;
};

if (args.includes('--all')) {
  // 下划线开头的是审计用的辅助文件，不是行情夹具
  const codes = readdirSync(join(ROOT, 'tools/fixtures/lite'))
    .filter((f) => f.endsWith('.json') && !f.startsWith('_'))
    .map((f) => f.replace('.json', ''));
  let ok = 0;
  for (const code of codes) {
    for (const held of [false, true]) {
      const r = await renderCard({ code, held });
      if (!r.ok) { console.log(`  ${code}${held ? '（持仓）' : ''} 失败：${r.error}`); continue; }
      ok++;
    }
  }
  console.log(`--all：${codes.length} 只 × 2 视角，成功 ${ok} 张（不落盘）`);
  process.exit(0);
}

const CODE = argOf('code', 'sz002739');
const HELD = args.includes('--held');
const OUT = argOf('out', join(ROOT, 'docs', `预览-分析卡片-${CODE}${HELD ? '-持仓' : ''}.html`));
const r = await renderCard({ code: CODE, held: HELD });
if (!r.ok) {
  console.log(`渲染失败：${r.error}`);
  const list = readdirSync(join(ROOT, 'tools/fixtures/lite')).filter((f) => f.endsWith('.json')).map((f) => f.replace('.json', ''));
  console.log(`可选：${list.slice(0, 12).join('、')} …`);
  process.exit(1);
}
writeFileSync(OUT, r.html, 'utf8');
console.log(`已生成 ${OUT}`);
console.log(`  数据：${CODE} ${HELD ? '持仓' : '空仓'}，日线 ${r.info.bars} 根，付费 ${r.info.paid ? '有' : '无'}`);
console.log(`  结论 ${r.info.stance ?? '—'}；四种做法 ${r.info.optionRows} 行；页面 ${r.html.length} 字符`);
