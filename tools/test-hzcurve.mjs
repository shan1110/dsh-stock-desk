/**
 * 持有期曲线（开发用）
 * 用法：node tools/test-hzcurve.mjs
 *
 * 盯四件事：档数与升序、概率随窗口单调上行的方向、样本量随窗口下降、目标止损不许动。
 */
import { horizonCurve, curveLine, CURVE_CAVEAT, HC_MAX, HC_MIN_N } from '../lib/hzcurve.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

/** 造一段波动温和的日线：让三个窗口都碰得到 */
const mk = (n = 800) => Array.from({ length: n }, (_, i) => {
  const c = 10 + Math.sin(i / 11) * 0.7 + Math.sin(i / 3) * 0.18;
  return {
    date: `2021-${String(1 + Math.floor(i / 30)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`,
    open: c, close: c, high: c + 0.16, low: c - 0.16, volume: 1e6,
  };
});

const base = { candles: mk(), upPct: 4, downPct: 4, from: 0 };

console.log('\n── 档位与顺序');
{
  const c = horizonCurve(base);
  check('默认 1..20 共 20 档', c?.rows?.length === HC_MAX, String(c?.rows?.length));
  check('按天数升序', c.rows.every((r, i) => i === 0 || r.h === c.rows[i - 1].h + 1), '');
  check('每档都有胜率与样本', c.rows.every((r) => Number.isFinite(r.pUp) && r.n > 0), '');
  check('样本量随窗口变长而下降', c.rows[0].n > c.rows[c.rows.length - 1].n, `${c.rows[0].n} → ${c.rows[c.rows.length - 1].n}`);
  check('1 天那档胜率最低（只给一天，很难碰到）', c.rows[0].pUp < c.rows[9].pUp, `${c.rows[0].pUp} vs ${c.rows[9].pUp}`);
}

console.log('\n── 目标与止损都不动');
{
  const wide = horizonCurve({ ...base, upPct: 8 });
  // 方向要写对：上方目标越远，「先碰到上方」越难
  check('上方放宽后胜率更低（说明上方幅度真的被用上了）', wide.rows[9].pUp < horizonCurve(base).rows[9].pUp,
    `${wide.rows[9].pUp} < ${horizonCurve(base).rows[9].pUp}`);
  const tight = horizonCurve({ ...base, downPct: 2 });
  check('下方收紧后胜率更低（说明下方幅度也真的被用上了）', tight.rows[9].pUp < horizonCurve(base).rows[9].pUp,
    `${tight.rows[9].pUp} < ${horizonCurve(base).rows[9].pUp}`);
}

console.log('\n── 汇总句与读法');
{
  const c = horizonCurve(base);
  const line = curveLine(c);
  check('汇总句给出多个档位', /拿 1 天/.test(line) && /拿 20 天/.test(line), line.slice(0, 40));
  check('汇总句点明「碰到」与「赚到」的区别', /碰到/.test(line) || /期望/.test(line), '');
  check('读法说明曲线会抖', /抖/.test(CURVE_CAVEAT), CURVE_CAVEAT.slice(0, 20));
  check('没有数据时不给句子', curveLine(null) === null, '');
}

console.log('\n── 样本不够');
{
  // 非重叠取样的样本数约等于 n / h，所以要让「所有档都不够」得把 K 线压到个位数
  const short = horizonCurve({ ...base, candles: mk(8) });
  check('K 线少到每档都不够时，整条曲线返回 null', short === null, String(short));
  const mid = horizonCurve({ ...base, candles: mk(40) });
  check('只够短窗口时，长窗口那几档样本不足', mid.rows[19].n < HC_MIN_N, String(mid.rows[19].n));
  const thin = (horizonCurve(base)?.rows ?? []).filter((r) => r.n >= HC_MIN_N);
  check('门槛就是 HC_MIN_N', thin.length === 20, String(thin.length));
}

console.log('\n── 输入不全');
{
  check('没有 K 线返回 null', horizonCurve({ ...base, candles: [] }) === null, '');
  check('上方非正返回 null', horizonCurve({ ...base, upPct: 0 }) === null, '');
  check('下方非正返回 null', horizonCurve({ ...base, downPct: 0 }) === null, '');
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
