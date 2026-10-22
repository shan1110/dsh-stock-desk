/**
 * 多只票的结论复盘汇总。
 *
 * 为什么要合并：单只票的样本只有几十到两百个，「动手类 vs 等待」的差在这么小的样本上
 * 什么都定不了（标准误 1 个百分点以上）。把二十来只票的采样日并在一起，才有资格谈方向。
 *
 * 但合并有个陷阱：同一天、同一段行情里的样本不是独立的（同一波上涨会让很多票同时「动手」）。
 * 所以这里两套都给：**按样本合并**（数字大、但标准误偏小）与**按票合并**（每票一个均值，
 * 自由度等于票数）—— 后者更保守，谈显著性只认后者。
 *
 * 用法：
 *   node tools/stance-pool.mjs                     # 读 tools/fixtures/lite/*.json
 *   node tools/stance-pool.mjs --step 10 --dir tools/fixtures/lite
 *
 * 每只票的采样由 tools/stance-audit.mjs --json 完成（同一份代码，不复制逻辑）。
 *
 * @author cai shan
 * @date 2026-10-24 10:40
 */

import { readdirSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const STEP = String(Number(args[args.indexOf('--step') + 1]) || 10);
const dir = (() => {
  const i = args.indexOf('--dir');
  return i >= 0 ? args[i + 1] : 'tools/fixtures/lite';
})();

const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
if (!files.length) {
  console.log(`${dir} 里没有夹具。先跑 node tools/fetch-hist.mjs --watch`);
  process.exit(1);
}

// 折好形状的夹具放到临时目录：直接写 tools/fixtures/<code>.json 会把原夹具覆盖掉
const TMP = 'tools/fixtures/.audit-tmp';
if (existsSync(TMP)) rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });

const AVG = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const SD = (a) => {
  if (a.length < 2) return null;
  const m = AVG(a);
  return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1));
};

const perStock = [];
const all = [];
for (const f of files) {
  const code = f.replace(/\.json$/, '');
  // 夹具可能是老格式（{code, day:{candles}}）或 lite 格式（{day:[...]}）：
  // 审计脚本读 `tools/fixtures/<code>.json`，所以这里把 lite 转成它认的形状
  const raw = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'));
  if (Array.isArray(raw.day)) {
    const shaped = { code, day: { candles: raw.day }, week: { candles: raw.week ?? [] }, index: { candles: raw.index ?? [] } };
    writeFileSync(`${TMP}/${code}.json`, JSON.stringify(shaped));
  }
  // eslint-disable-next-line no-await-in-loop
  const r = spawnSync(process.execPath, ['tools/stance-audit.mjs', code, STEP, '--json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, AUDIT_FIXTURES: TMP } });
  const line = (r.stdout ?? '').split('\n').find((x) => x.startsWith('AUDIT_JSON '));
  if (!line) { console.log(`  ${code} 没跑出结果：${(r.stderr ?? '').split('\n')[0]}`); continue; }
  const got = JSON.parse(line.slice('AUDIT_JSON '.length));
  const rows = got.rows.filter((x) => !x.error && x.side);
  perStock.push({ code, rows });
  all.push(...rows);
  const acts = rows.filter((x) => ['build', 'build-trial', 'add'].includes(x.side));
  const waits = rows.filter((x) => x.side === 'wait');
  const upRate = (list) => (list.length ? (list.filter((x) => x.path === 'up').length / list.length) * 100 : null);
  console.log(`  ${code.padEnd(9)} 采样 ${String(rows.length).padStart(3)}　动手 ${String(acts.length).padStart(3)}　`
    + `先碰上沿：动手 ${upRate(acts)?.toFixed(0) ?? '—'}% / 等待 ${upRate(waits)?.toFixed(0) ?? '—'}%`);
}

console.log(`\n合计 ${perStock.length} 只票、${all.length} 个采样日（步长 ${STEP}）`);

// 落一份明细：跑一次要几分钟，而且以后要按别的口径看（分行业、分年份）都得有原始行
rmSync(TMP, { recursive: true, force: true });
writeFileSync(`${dir}/_audit-rows.json`, JSON.stringify({ step: STEP, genAt: new Date().toISOString(), rows: all }));

const bySide = new Map();
for (const x of all) {
  if (!bySide.has(x.side)) bySide.set(x.side, []);
  bySide.get(x.side).push(x);
}
const up = (list) => (list.filter((x) => x.path === 'up').length / list.length) * 100;
const dn = (list) => (list.filter((x) => x.path === 'down').length / list.length) * 100;

console.log('\n【首达口径】按样本合并');
console.log('结论'.padEnd(12) + '次数'.padStart(6) + '先碰上沿'.padStart(12) + '先碰下沿'.padStart(12) + '两边都没碰'.padStart(14) + '当时说的'.padStart(10));
for (const [side, list] of [...bySide.entries()].sort((a, b) => b[1].length - a[1].length)) {
  if (list.length < 5) { console.log(`${side.padEnd(12)}${String(list.length).padStart(6)}  样本不够`); continue; }
  const said = list.filter((x) => Number.isFinite(x.pUpSaid));
  console.log(`${side.padEnd(12)}${String(list.length).padStart(6)}`
    + `${`${up(list).toFixed(1)}%`.padStart(12)}`
    + `${`${dn(list).toFixed(1)}%`.padStart(12)}`
    + `${`${(100 - up(list) - dn(list)).toFixed(1)}%`.padStart(14)}`
    + `${(said.length ? `${AVG(said.map((x) => x.pUpSaid)).toFixed(1)}%` : '—').padStart(10)}`);
}

// ---- 按票合并：每票一个均值，自由度 = 票数。谈显著性只认这一套
const act = all.filter((x) => ['build', 'build-trial', 'add'].includes(x.side) && x.path);
const wait = all.filter((x) => x.side === 'wait' && x.path);
const perStockUp = [];
for (const s of perStock) {
  const a = s.rows.filter((x) => ['build', 'build-trial', 'add'].includes(x.side) && x.path);
  const w = s.rows.filter((x) => x.side === 'wait' && x.path);
  if (a.length >= 5 && w.length >= 5) perStockUp.push({ code: s.code, d: up(a) - up(w), n: a.length + w.length });
}
if (perStockUp.length >= 3) {
  const ds = perStockUp.map((x) => x.d);
  const m = AVG(ds);
  const sd = SD(ds);
  const se = sd / Math.sqrt(ds.length);
  console.log(`\n【动手 − 等待：先碰上沿】按票合并，${ds.length} 只票各一个差`);
  console.log(`  平均差 ${m >= 0 ? '+' : ''}${m.toFixed(1)} 个百分点（票间标准差 ${sd.toFixed(1)}，标准误 ±${se.toFixed(1)}，t ≈ ${(m / se).toFixed(2)}）`);
  console.log('  （按样本合并会把标准误算小：同一天的样本并不独立。谈显著性只认上面这一行）');
  const better = perStockUp.filter((x) => x.d > 0).length;
  console.log(`  方向：${better} 只票动手类更高、${perStockUp.length - better} 只更低`);
}

// ---- 期望 R：实际 vs 当时说的
const rs = all.filter((x) => Number.isFinite(x.realizedR) && Number.isFinite(x.claimedEv));
if (rs.length >= 20) {
  const real = rs.map((x) => x.realizedR);
  const said = rs.map((x) => x.claimedEv);
  const diff = AVG(real) - AVG(said);
  const seD = Math.sqrt(((SD(real) ?? 0) ** 2 + (SD(said) ?? 0) ** 2) / real.length);
  console.log(`\n【期望 R】${rs.length} 个采样日：当时说 ${AVG(said) >= 0 ? '+' : ''}${AVG(said).toFixed(3)}R，实际 ${AVG(real) >= 0 ? '+' : ''}${AVG(real).toFixed(3)}R，`
    + `差 ${diff >= 0 ? '+' : ''}${diff.toFixed(3)}R（±${(seD * 1.96).toFixed(3)}，t ≈ ${(diff / seD).toFixed(2)}）`);
}

console.log('\n【期望 R：按结论分】');
console.log('结论'.padEnd(12) + '次数'.padStart(6) + '当时说的'.padStart(12) + '实际平均'.padStart(12) + '差'.padStart(10));
for (const [side, list] of [...bySide.entries()].sort((a, b) => b[1].length - a[1].length)) {
  const ok = list.filter((x) => Number.isFinite(x.realizedR) && Number.isFinite(x.claimedEv));
  if (ok.length < 10) { console.log(`${side.padEnd(12)}${String(ok.length).padStart(6)}  样本不够`); continue; }
  const said = AVG(ok.map((x) => x.claimedEv));
  const real = AVG(ok.map((x) => x.realizedR));
  console.log(`${side.padEnd(12)}${String(ok.length).padStart(6)}`
    + `${`${said >= 0 ? '+' : ''}${said.toFixed(3)}`.padStart(12)}`
    + `${`${real >= 0 ? '+' : ''}${real.toFixed(3)}`.padStart(12)}`
    + `${`${real - said >= 0 ? '+' : ''}${(real - said).toFixed(3)}`.padStart(10)}`);
}

// ---- 回踩进场 vs 收盘进场（配对，只取成交的）
const pbs = all.filter((x) => x.pbFilled && Number.isFinite(x.pbFillRet) && Number.isFinite(x.pbCloseRet));
if (pbs.length >= 20) {
  const diffs = pbs.map((x) => x.pbFillRet - x.pbCloseRet);
  const m = AVG(diffs);
  const sd = SD(diffs);
  const se = sd / Math.sqrt(diffs.length);
  console.log(`\n【回踩进场 − 收盘进场】${pbs.length} 笔成交：平均 ${m >= 0 ? '+' : ''}${m.toFixed(2)} 个百分点`
    + `（配对 ±${(se * 1.96).toFixed(2)}，t ≈ ${(m / se).toFixed(2)}）`);
  const perStockPb = [];
  for (const s of perStock) {
    const list = s.rows.filter((x) => x.pbFilled && Number.isFinite(x.pbFillRet) && Number.isFinite(x.pbCloseRet));
    if (list.length >= 10) perStockPb.push({ code: s.code, d: AVG(list.map((x) => x.pbFillRet - x.pbCloseRet)) });
  }
  if (perStockPb.length >= 3) {
    const ds2 = perStockPb.map((x) => x.d);
    const m2 = AVG(ds2);
    const se2 = SD(ds2) / Math.sqrt(ds2.length);
    console.log(`  按票合并：${ds2.length} 只票平均 ${m2 >= 0 ? '+' : ''}${m2.toFixed(2)} 个百分点`
      + `（标准误 ±${se2.toFixed(2)}，t ≈ ${(m2 / se2).toFixed(2)}；${perStockPb.filter((x) => x.d > 0).length} 只为正）`);
  }
}

const errs = all.filter((x) => x.error);
if (errs.length) console.log(`\n算不出来的 ${errs.length} 个（第一个：${errs[0].error}）`);
