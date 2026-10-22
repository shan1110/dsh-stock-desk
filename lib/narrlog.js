/**
 * 解读记录：每次解读成功后落一行，用来回答「文案到底有没有变宽」。
 *
 * 为什么需要记录，而不能靠看。上一轮把 47 条「算出来却没说法」的编号补进了提示词，
 * 但「模型是不是真的用了」这件事，只能从真实输出里数。没有记录，就只能靠感觉说
 * 「好像丰富了一点」—— 那不是证据。
 *
 * 落盘位置与配置同目录（`resolveDataDir`），文件名 `narrations.jsonl`，一行一条：
 *
 * ```
 * {"at":1782962075597,"code":"sz002739","side":"wait","horizon":10,"menu":96,"used":14,"ids":["DEC.action",...]}
 * ```
 *
 * 三条规矩：
 * ① **只记编号与计数，不记正文**。正文里有用户的持仓金额，落盘就是多一处泄漏面；
 *    而利用率这件事只需要「用了哪些编号」。
 * ② **写失败不影响解读**。这是一条旁路：磁盘满、目录只读、并发写，全都不该让用户看不到解读。
 * ③ **不自动清理**。文件按需长，一条约 300 字节；一天几十条也就几十 KB。
 */

import { appendFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDataDir } from './store.js';

export const NARR_LOG_FILE = 'narrations.jsonl';

/** 记录文件路径 */
export function narrLogPath(dir = null) {
  const d = dir ?? resolveDataDir().dir;
  return join(d, NARR_LOG_FILE);
}

/**
 * 追加一条记录。
 *
 * @param {object} row `{ code, side, horizon, menu, used, ids }`
 * @param {object} [opts] `{ dir }`：测试用，默认走 resolveDataDir
 * @returns {{ok:boolean, path:string, error?:string}} 写失败不抛
 */
export function recordNarration(row = {}, opts = {}) {
  const path = narrLogPath(opts.dir ?? null);
  try {
    const dir = opts.dir ?? resolveDataDir().dir;
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const line = JSON.stringify({
      at: Date.now(),
      code: row.code ?? null,
      side: row.side ?? null,
      horizon: Number.isFinite(row.horizon) ? row.horizon : null,
      menu: Number.isFinite(row.menu) ? row.menu : null,
      used: Number.isFinite(row.used) ? row.used : null,
      ids: Array.isArray(row.ids) ? row.ids.slice(0, 200) : [],
    });
    appendFileSync(path, line + '\n', 'utf8');
    return { ok: true, path };
  } catch (err) {
    // 旁路：记录失败绝不能让解读失败
    return { ok: false, path, error: String(err?.message ?? err).slice(0, 120) };
  }
}

/**
 * 读回记录。坏行跳过（手改、截断都能遇到）。
 *
 * @param {object} [opts] `{ dir, limit }`
 * @returns {object[]}
 */
export function readNarrations(opts = {}) {
  const path = narrLogPath(opts.dir ?? null);
  if (!existsSync(path)) return [];
  const out = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row && typeof row === 'object') out.push(row);
    } catch { /* 坏行跳过 */ }
  }
  const limit = Number(opts.limit ?? 0);
  return limit > 0 ? out.slice(-limit) : out;
}

/**
 * 汇总：菜单利用率。
 *
 * 利用率 = 实际用到的「菜单里的编号」/ 每次可用的菜单编号数（取平均）。
 * 另有「哪些可用编号从没被用过」—— 那才是下一轮该动提示词的地方。
 *
 * @param {object[]} rows readNarrations 的结果
 * @param {Set<string>|string[]} [menuIds] 当前菜单可用编号（用来判断「从没被用过」）
 * @returns {object}
 */
export function summarizeNarrations(rows = [], menuIds = []) {
  const list = rows.filter((r) => r && typeof r === 'object');
  if (!list.length) {
    return { n: 0, avgMenu: null, avgUsed: null, util: null, neverUsed: [], bySide: {}, top: [] };
  }
  const usedCounts = new Map();
  let menuSum = 0;
  let menuN = 0;
  let usedSum = 0;
  const bySide = new Map();
  for (const r of list) {
    const used = Array.isArray(r.ids) ? r.ids : [];
    usedSum += used.length;
    for (const id of used) usedCounts.set(id, (usedCounts.get(id) ?? 0) + 1);
    if (Number.isFinite(r.menu)) { menuSum += r.menu; menuN += 1; }
    const side = r.side ?? '—';
    if (!bySide.has(side)) bySide.set(side, { n: 0, used: 0 });
    const b = bySide.get(side);
    b.n += 1;
    b.used += used.length;
  }
  const avgMenu = menuN ? Math.round((menuSum / menuN) * 10) / 10 : null;
  const avgUsed = Math.round((usedSum / list.length) * 10) / 10;
  const menuList = [...menuIds];
  return {
    n: list.length,
    avgMenu,
    avgUsed,
    util: avgMenu ? Math.round((avgUsed / avgMenu) * 1000) / 10 : null,
    neverUsed: menuList.filter((id) => !usedCounts.has(id)).sort(),
    bySide: Object.fromEntries([...bySide].map(([k, v]) => [k, { n: v.n, avgUsed: Math.round((v.used / v.n) * 10) / 10 }])),
    top: [...usedCounts].sort((a, b) => b[1] - a[1]).slice(0, 12),
  };
}
