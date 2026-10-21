/**
 * 量化引擎桥：把「多策略量化研究」skill（第三方 Python 程序）的单股诊断接进分析链路。
 *
 * 为什么值得接：本站的事实表回答「历史上这类形态/位置之后怎么样」，用的是非重叠样本与
 * 95% 区间；那个引擎回答的是「23 个策略今天命中几个、某策略在这只票上回测胜率多少」。
 * 前者是频率统计，后者是规则命中历史，**两层信息不重叠**，缺了后者就看不出「规则派怎么读今天」。
 *
 * 为什么放在宿主侧 spawn 子进程，而不是翻译一遍它的算法：
 * 它的策略库有 23 个策略 + 47 因子，翻译等于重写，且两边会慢慢分叉；spawn 的代价只有进程启动。
 *
 * 设计约束（三条，都是踩过或预见到会踩的）：
 * 1. **绝不阻塞主链路**。它超时/没装/报错，都只让【量化引擎】这一段落空，其余照常。
 * 2. **有缓存**。单股诊断一次 1~3 秒且会打东财，页面轮询时不能每次都跑。
 * 3. **不猜路径**。skill 目录、python 解释器都可配；找不到就明确返回 NOT_INSTALLED，
 *    不静默降级成「没有这一节」，否则用户永远不知道它其实没生效。
 *
 * @author cai shan
 * @date 2026-10-21 17:52
 */

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** 默认回测天数：与它自己的默认值一致，改小会让「交易次数」更少、更容易出「无完整买卖配对」 */
export const QUANT_DAYS = 250;
/** 同一只票多久内复用结果。诊断是日线级，十分钟足够，也让连点几次不重复打上游 */
export const QUANT_TTL = 10 * 60 * 1000;
/** 子进程超时。实测一次 1~3 秒，给到 20 秒是留给东财慢响应，再久就当它挂了 */
export const QUANT_TIMEOUT = 20 * 1000;

const bridgePath = fileURLToPath(new URL('./quant-bridge.py', import.meta.url));

/** 带 TTL 的小缓存。键是六位代码，值是 {at, data} */
const memo = new Map();

/**
 * 把本站的带前缀代码转成它要的六位代码。
 *
 * @param {string} code sh601127 / sz002739 / 601127
 * @returns {string|null} 六位代码；指数（sh000001）返回 null —— 那个引擎只做个股
 */
export function toPlainCode(code) {
  const m = /^(sh|sz|bj)?(\d{6})$/i.exec(String(code ?? '').trim());
  if (!m) return null;
  const plain = m[2];
  const prefix = (m[1] ?? '').toLowerCase();
  // 指数必须挡住，否则会把「上证指数」当成「平安银行」去跑策略：
  // sh000001/sh000300/sh000905 是沪市指数，sz399001/sz399006 是深市指数
  if (prefix === 'sh' && /^000/.test(plain)) return null;
  if (prefix === 'sz' && /^399/.test(plain)) return null;
  // 没有前缀的 000001 按个股（平安银行）处理：用户的代码基本都带前缀，
  // 裸写六位时按股票理解更符合预期
  return plain;
}

/** 默认 skill 目录：装在本插件的配置目录下，随配置一起备份 */
export function defaultSkillPath() {
  const dir = process.env.DSH_PROFILE_DIR || process.env.DSH_PROFILE
    || `${process.env.USERPROFILE || ''}\\.dsh\\stock-desk`;
  return `${dir}\\quant-skill`;
}

/**
 * 跑一次单股诊断。
 *
 * @param {string} code 本站代码（带不带前缀都行）
 * @param {object} [opts]
 * @param {string} [opts.skillPath] skill 目录，默认 defaultSkillPath()
 * @param {string} [opts.python] python 可执行文件，默认 'python'
 * @param {number} [opts.days] 回测天数
 * @param {number} [opts.timeoutMs] 超时
 * @param {boolean} [opts.noCache] 跳过缓存
 * @returns {Promise<{ok:boolean, ms:number, data?:object, error?:string, code?:string}>}
 *   code 取值：BAD_CODE / NOT_INSTALLED / PYTHON_MISSING / TIMEOUT / FAILED / BAD_JSON
 */
export async function quantDiagnose(code, opts = {}) {
  const plain = toPlainCode(code);
  if (!plain) return { ok: false, code: 'BAD_CODE', ms: 0, error: '只支持 A 股个股代码（指数不跑量化引擎）' };

  const skillPath = opts.skillPath || defaultSkillPath();
  const python = opts.python || 'python';
  const days = opts.days ?? QUANT_DAYS;
  const timeoutMs = opts.timeoutMs ?? QUANT_TIMEOUT;
  const key = `${plain}:${days}`;

  if (!opts.noCache) {
    const hit = memo.get(key);
    if (hit && Date.now() - hit.at < QUANT_TTL) return { ok: true, ms: 0, data: hit.data, cached: true };
  }

  const started = Date.now();
  const res = await new Promise((resolve) => {
    let out = '';
    let err = '';
    let child;
    try {
      child = spawn(python, ['-X', 'utf8', bridgePath, skillPath, plain, String(days)], {
        windowsHide: true,
        // 中文输出必须显式指定，否则 Windows 上按 GBK 解码、整段 JSON 变乱码
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
      });
    } catch (e) {
      // 插件宿主若禁止 spawn，会在这里炸，而不是在 await 里 —— 必须两条路都接住
      resolve({ ok: false, code: 'PYTHON_MISSING', error: `无法启动 python：${e?.message ?? e}` });
      return;
    }

    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* 已经退出 */ }
      resolve({ ok: false, code: 'TIMEOUT', error: `量化引擎超过 ${Math.round(timeoutMs / 1000)} 秒没返回` });
    }, timeoutMs);

    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ ok: false, code: 'PYTHON_MISSING', error: `无法启动 python（${python}）：${e?.message ?? e}` });
    });
    child.on('close', (exit) => {
      clearTimeout(timer);
      const text = out.trim();
      if (!text) {
        resolve({
          ok: false,
          code: 'FAILED',
          error: `量化引擎没有输出（exit=${exit}）${err ? `：${err.trim().slice(0, 300)}` : ''}`,
        });
        return;
      }
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        resolve({ ok: false, code: 'BAD_JSON', error: `量化引擎输出不是 JSON：${text.slice(0, 200)}` });
        return;
      }
      if (data?.error) {
        resolve({ ok: false, code: 'FAILED', error: String(data.error) });
        return;
      }
      resolve({ ok: true, data });
    });
  });

  const ms = Date.now() - started;
  if (!res.ok) {
    // 目录不存在是最常见的失败，单独给一个可判定的错误码，界面才能提示「去装」
    const notInstalled = /No such file|找不到|没有 scripts|can't open file/i.test(res.error ?? '');
    return { ...res, ok: false, code: notInstalled ? 'NOT_INSTALLED' : (res.code ?? 'FAILED'), ms };
  }
  memo.set(key, { at: Date.now(), data: res.data });
  return { ok: true, ms, data: res.data };
}

/**
 * 把引擎的原始 dict 压成事实表要用的形状。
 *
 * 只留事实表会引用到的字段：全量 dict 有 23 条策略明细，塞进事实表只会让模型把
 * 二十多行「未通过原因」念一遍。**未通过的不进事实表**，只报命中数与命中名单。
 *
 * @param {object} d run_diagnose 的返回
 * @returns {object} 可直接进 data.quant 的瘦身结果
 */
export function slimQuant(d) {
  const state = d?.state ?? {};
  const signals = Array.isArray(d?.signals) ? d.signals : [];
  const passed = signals.filter((s) => s?.passed);
  const bt = d?.backtest ?? {};
  // verdict 是字符串、verdict_basis 才是依据数组：早期版本按对象读，这里以实测输出为准
  const verdictText = typeof d?.verdict === 'string' ? d.verdict : (d?.verdict?.label ?? null);
  const basis = Array.isArray(d?.verdict_basis) ? d.verdict_basis
    : (Array.isArray(d?.verdict?.reasons) ? d.verdict.reasons : []);
  return {
    date: state.latest_date ?? null,
    close: typeof state.latest_close === 'number' ? state.latest_close : null,
    rsi14: typeof state.rsi14 === 'number' ? state.rsi14 : null,
    ret20: typeof state.ret_20d_pct === 'number' ? state.ret_20d_pct : null,
    ret60: typeof state.ret_60d_pct === 'number' ? state.ret_60d_pct : null,
    maStructure: state.ma_structure ?? null,
    // 命中名单带中文名：模型要能说「S04 横盘调整」，只给编号它就会自己编名字
    hits: passed.map((s) => ({ id: s.strategy, name: s.name, score: s.score })),
    total: signals.length,
    // 趋势类通过数决定它的综合判断，一并给出来，模型才有「为什么偏空」的依据
    trendCount: Number.isFinite(d?.trend_count) ? d.trend_count : (Number.isFinite(d?.trendCount) ? d.trendCount : null),
    trendRead: d?.trend_read ?? d?.trendRead ?? null,
    // 回测：交易 0 次时胜率没有意义，保留 null 让渲染层写「—」
    bt: {
      strategy: bt.strategy ?? null,
      trades: Number.isFinite(bt.total_trades) ? bt.total_trades : null,
      winRate: Number.isFinite(bt.win_rate) ? bt.win_rate * 100 : null,
      totalReturn: Number.isFinite(bt.total_return) ? bt.total_return * 100 : null,
      error: bt.error ?? null,
    },
    // 依据只留两条：三条会把事实表这一行撑成一段话，而模型本来也只该引一条
    verdict: { label: verdictText, reasons: basis.slice(0, 2) },
    disclaimer: typeof d?.disclaimer === 'string' ? d.disclaimer : null,
  };
}

/** 测试用：清掉缓存 */
export function clearQuantCache() {
  memo.clear();
}
