/**
 * 止损敏感度（开发用）
 * 用法：node tools/test-stopsens.mjs
 *
 * 盯四件事：目标不许跟着动、同一段样本、四档都算、没有输入就别编。
 */
import { stopSensitivity, stopLine, STOP_MULTS } from '../lib/stopsens.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

/** 造一段有涨有跌的日线：先涨到 target，再跌回 */
const mk = (n = 400, close = 10) => {
  const out = [];
  for (let i = 0; i < n; i++) {
    const wave = Math.sin(i / 7) * 0.8 + Math.sin(i / 23) * 0.5;
    out.push({ date: `2020-${String(1 + Math.floor(i / 28)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`, close: Math.round((close + wave) * 100) / 100, high: close + wave + 0.1, low: close + wave - 0.1 });
  }
  return out;
};

const base = { candles: mk(), close: 10, up: 10.6, atr: 0.25, horizon: 10, from: 20 };

console.log('\n── 四档都在，且目标不动');
{
  const s = stopSensitivity(base);
  check('四档', s?.rows?.length === 4, String(s?.rows?.length));
  check('档位就是默认那四个', s.rows.map((r) => r.mult).join(',') === STOP_MULTS.join(','), s.rows.map((r) => r.mult).join(','));
  check('止损随倍数下降（越松越低）', s.rows.every((r, i) => i === 0 || r.stop < s.rows[i - 1].stop), s.rows.map((r) => r.stop).join(','));
  check('同一档的上方幅度不变（目标没跟着动）', s.upPct > 0 && Math.abs(s.upPct - 6) < 0.01, String(s.upPct));
  check('每档都有样本与概率', s.rows.every((r) => r.n > 0 && Number.isFinite(r.pUp) && Number.isFinite(r.pDown)), '');
}

console.log('\n── 胜率随止损放松上升，赔率随之下降');
{
  const s = stopSensitivity(base);
  const tight = s.rows[0];
  const loose = s.rows[s.rows.length - 1];
  check('越松胜率越高（或相等）', loose.pUp >= tight.pUp, `${tight.pUp} → ${loose.pUp}`);
  check('越松赔率越低', loose.ratio < tight.ratio, `${tight.ratio} → ${loose.ratio}`);
  check('期望都是可比的 R 值', s.rows.every((r) => Number.isFinite(r.ev)), '');
}

console.log('\n── 汇总句说清「换的是什么」');
{
  const line = stopLine(stopSensitivity(base));
  check('有汇总句', typeof line === 'string' && line.length > 30, '');
  check('写明目标不动', /目标不动/.test(line), '');
  check('写明期望差多少', /期望最大只差/.test(line), '');
  check('点明是在换胜率与赔率', /互相换/.test(line), '');
  check('没有输入时返回 null', stopLine(null) === null, '');
}

console.log('\n── 算不出来就别编');
{
  check('没有 ATR 时返回 null', stopSensitivity({ ...base, atr: null }) === null, '');
  check('目标在现价下方时返回 null', stopSensitivity({ ...base, up: 9 }) === null, '');
  check('没有 K 线时返回 null', stopSensitivity({ ...base, candles: [] }) === null, '');
  check('持有期非正时返回 null', stopSensitivity({ ...base, horizon: 0 }) === null, '');
  const tiny = stopSensitivity({ ...base, candles: mk(12) });
  check('样本太少时不给「最优」（best 为 null）', tiny === null || tiny.best === null, String(tiny?.best?.id ?? 'null'));
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
