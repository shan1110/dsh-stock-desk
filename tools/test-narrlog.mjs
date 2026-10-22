/**
 * 解读记录（开发用）
 * 用法：node tools/test-narrlog.mjs
 *
 * 这一套盯着三件事：只记编号不记正文、写失败不影响解读、汇总算得对。
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordNarration, readNarrations, summarizeNarrations, narrLogPath } from '../lib/narrlog.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

const dir = mkdtempSync(join(tmpdir(), 'dsh-narrlog-'));

console.log('\n── 落盘与读回');
{
  const r = recordNarration({ code: 'sz002739', side: 'wait', horizon: 10, menu: 96, used: 3, ids: ['DEC.action', 'SC.up', 'DEC.up'] }, { dir });
  check('写成功', r.ok === true, r.path);
  const rows = readNarrations({ dir });
  check('读回一条', rows.length === 1, String(rows.length));
  check('带上了代码与档位', rows[0].code === 'sz002739' && rows[0].horizon === 10, JSON.stringify(rows[0]).slice(0, 60));
  check('带上了菜单大小与实际用量', rows[0].menu === 96 && rows[0].used === 3, `${rows[0].menu}/${rows[0].used}`);
  check('带上了用到的编号', rows[0].ids.join(',') === 'DEC.action,SC.up,DEC.up', rows[0].ids.join(','));
  check('有时间戳', Number.isFinite(rows[0].at), '');
}

console.log('\n── 只记编号，不记正文');
{
  const raw = readFileSync(narrLogPath(dir), 'utf8');
  check('文件里没有正文行（不能出现「元」「股」这类正文词）', !/元|股/.test(raw), '');
  check('文件是 JSONL（每行一个对象）', raw.trim().split('\n').every((l) => { try { JSON.parse(l); return true; } catch { return false; } }), '');
  check('不记录持仓金额字段', !/"money"|"cost"|"shares"/.test(raw), '');
}

console.log('\n── 坏行与空文件');
{
  writeFileSync(narrLogPath(dir), '{"code":"x"}\n不是 JSON\n\n{"code":"y","ids":[]}\n', 'utf8');
  const rows = readNarrations({ dir });
  check('坏行跳过，好行保留', rows.length === 2 && rows[0].code === 'x' && rows[1].code === 'y', String(rows.length));
  const empty = readNarrations({ dir: join(dir, 'nope') });
  check('没有文件时返回空数组', Array.isArray(empty) && empty.length === 0, '');
}

console.log('\n── 写失败不影响调用方');
{
  // 用一个不可能建成的路径（把文件当目录用）
  const bad = join(dir, 'blocker');
  writeFileSync(bad, 'x', 'utf8');
  const r = recordNarration({ code: 'z', ids: [] }, { dir: join(bad, 'sub') });
  check('写失败返回 ok:false 而不是抛异常', r.ok === false, String(r.error ?? '').slice(0, 40));
  check('仍然把尝试路径带回来（便于排查）', typeof r.path === 'string' && r.path.length > 0, '');
}

console.log('\n── 汇总：利用率与「从没被用过」');
{
  const rows = [
    { menu: 10, ids: ['A.1', 'A.2'] },
    { menu: 10, ids: ['A.1'] },
    { menu: 10, ids: ['A.3'] },
  ];
  const s = summarizeNarrations(rows, ['A.1', 'A.2', 'A.3', 'A.4']);
  check('条数', s.n === 3, String(s.n));
  check('平均菜单大小', s.avgMenu === 10, String(s.avgMenu));
  check('平均实际用量', s.avgUsed === 1.3, String(s.avgUsed));
  check('利用率 = 用量 / 菜单', s.util === 13, String(s.util));
  check('列出从没被用过的编号', s.neverUsed.join(',') === 'A.4', s.neverUsed.join(','));
  check('给出最常用的几个', s.top[0][0] === 'A.1' && s.top[0][1] === 2, JSON.stringify(s.top[0]));
  const empty = summarizeNarrations([], ['A.1']);
  check('没有记录时各字段为 null/空，而不是 0（0 会被读成「利用率零」）', empty.n === 0 && empty.util === null && empty.avgUsed === null, JSON.stringify(empty).slice(0, 60));
}

rmSync(dir, { recursive: true, force: true });
console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
