/**
 * 今日投资数据市场（data-api.investoday.net）客户端。
 *
 * 为什么接它：本站的事实表能回答「这个形态/位置之后历史上怎么样」，但答不了
 * 「这票贵不贵、机构还看不看好、钱在往外跑还是往里进、有没有雷」——这几项本站一条数据都没有
 * （事实表最后一行原来就写着「未覆盖：财报、资金流、龙虎榜、公告」）。它按股票代码查的接口
 * 正好补齐这一半。
 *
 * 只在**需要判断基本面/资金面**时调用，行情与 K 线不走它：那些本站免费且有更细的口径。
 *
 * 实测确认过的事实（2026-10-21，key 已通）：
 * 1. 网关永远回 HTTP 200，成败看 body 的 `code`。**按 `res.ok` 判断会把无权限当成功**，
 *    所以这里的 callApi 只认 `code === 0`。
 * 2. `POST /stock/val-indicators` 单页最大 500 条（501 → `code:451 pageSize不能大于最大值`），
 *    按日期倒序，`totalCount` 2512（≈10 年）。历史分位因此自己算，官方那个「带分位」的说法不成立。
 * 3. 口径与腾讯一致：它 2026-10-20 的 `pe 58.722`、`pb 2.0356`，乘当日 42.00/43.79 的跌幅后
 *    正好等于腾讯 TTM 的 56.32 / 1.95。所以两边的 PE/PB 可以并列展示，不会打架。
 * 4. 计费按接口等级乘倍率（L1×1 / L2×2 / L3×5 / L4×10 / L5×10），所以这里只挑 L1/L2 + 研报，
 *    并给每次调用记账（返回里的 quota），界面要能告诉用户「这一次点掉了多少额度」。
 *
 * @author cai shan
 * @date 2026-10-21 18:58
 */

import { BEAR_RATINGS } from './supply.js';
import { readFile, writeFile, rename, mkdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { toPlainCode } from './quant.js';
import { resolveDataDir } from './store.js';
import {
  parseValuationFin, parseProfit, parseGrowth, parseStrength, parseBasic,
  parseTables, parseInst, parseNotices, peerRank, financeVerdicts, isFinancial, buyGate,
} from './finance.js';

export const IV_BASE = 'https://data-api.investoday.net/data';

/** 日频数据，半天内复用足够；同一天反复点同一只票不该重复扣额度 */
export const IV_TTL = 6 * 60 * 60 * 1000;

/** 单次请求超时。实测单接口 200~600 ms，给 8 秒是留给「页面同时开好几个票」的排队 */
export const IV_TIMEOUT = 8 * 1000;

/**
 * 慢接口的超时。
 *
 * 实测冷启动：`finance/valuation` 15.8 秒、`industry-compare` 15.7 秒、
 * `institutional-research` 14.4 秒。8 秒必超 —— 表现是「第一次点没反应，再点就有了」
 * （第二次命中它自己的服务端缓存），这种错最难查，所以按接口分开给。
 */
export const IV_TIMEOUT_SLOW = 25 * 1000;

/** 需要慢超时的接口（冷启动实测 > 14 秒；实测 `finance/growth-ability` 也超过过 8 秒） */
const SLOW_PATHS = new Set([
  '/stock/finance/valuation',
  '/stock/finance/industry-compare',
  '/stock/institutional-research',
]);

/** 路径前缀级的慢超时：整个 `finance/*` 都是 TTM 重算，冷启动不稳 */
const SLOW_PREFIX = ['/stock/finance/', '/stock/institutional-research'];

/** 实测单页上限 500（501 报 451），多页拼起来算历史分位 */
const VAL_PAGE_MAX = 500;

/**
 * 各接口的额度倍率，用于向用户交代成本。
 *
 * 一次完整体检 = 73 次额度（按 ¥28.9/10000 折算约 ¥0.211）。分层：
 * 便宜层（×1）basic / notices / holders = 3；中价层（×2）估值序列 3 页 + 资金流 + 融资融券
 * + 龙虎榜 + 财务四张 + 三表 + 同行 = 30；昂贵层（×10）研报预测 / 公告 / 研报舆情 = 30。
 *
 * 为什么这一版把三个接口一起接上：原来的付费档只比免费档多了「估值分位 + 一张财务表」，
 * 用户的原话是「付费分析没有很好的利用付费接口的能力，感觉上和免费的分析差不多」。
 * 融资融券是唯一能看到杠杆盘在加还是在撤的接口，龙虎榜是异动归因的硬证据，
 * 研报舆情给的是「机构自己写的风险」，这三样恰好是免费档拿不到的、又是决策要用的。
 */
export const IV_QUOTA = {
  holders: 1, val: 2, flow: 2, reports: 10, ann: 10,
  basic: 1, notices: 1, valuation: 2, profit: 2, growth: 2, strength: 2,
  inst: 2, income: 2, cash: 2, balance: 2, peers: 2,
  margin: 2, dt: 2, sentiment: 10,
  // 股票综合得分属「特色数据」，按 L5 ×10 计价（实测一次 200，不按条数）
  score: 10,
};

/** 公告 riskType 枚举（来自它自己的 responseSchema，不是猜的） */
export const RISK_LABEL = {
  100000: 'ST风险', 110000: '产能收缩', 120000: '终止定增', 130000: '质押数据',
  140000: '平仓风险', 151000: '监管处罚-立案调查', 151100: '监管处罚-其他', 160000: '限售解禁',
  170000: '业绩预告', 180000: '灾害事故', 191000: '减持预披露', 191100: '减持终止',
  191200: '减持进展', 200000: '仲裁', 210000: '重组终止', 220000: '资产减值',
  230000: '上市终止', 999999: '其他',
};

/**
 * 一次完整体检的额度（默认口径：估值 3 页、资金流 20 天、研报 30 条、公告 20 条、
 * 取同行、加融资融券 + 龙虎榜 + 研报舆情）。
 * 界面在点「付费分析」之前用它告诉用户这次要花多少；实际扣多少以 investodaySnapshot 返回的 quota 为准。
 */
export const IV_FULL_QUOTA = 73;

/**
 * 缓存键的参数部分。抽出来是为了让「先问价」与「真取数」用同一套默认值 ——
 * 两处各写一遍的话，界面说 0 额度、点下去却扣 49 次，比不提示更糟。
 */
export function ivCacheParams(opts = {}) {
  return {
    valPages: Math.min(Math.max(Math.round(opts.valPages ?? 3), 1), 6),
    flowDays: Math.min(Math.max(Math.round(opts.flowDays ?? 20), 5), 120),
    reportN: Math.min(Math.max(Math.round(opts.reportN ?? 30), 5), 50),
    annN: Math.min(Math.max(Math.round(opts.annN ?? 20), 5), 50),
    peers: opts.peers === false ? 'np' : 'p',
  };
}

/** 与 investodaySnapshot 里的键逐字一致，改动请两边一起改 */
export function ivCacheKey(plain, opts = {}) {
  const p = ivCacheParams(opts);
  // v4：这一版快照多了「股票综合得分」（个股诊断四维）。
  // v3 那次的教训：不改前缀，旧缓存（没有这一节、quota 还写 63）会被当成命中直接返回，
  // 用户看到的就是「付了新版的钱、拿到旧版的表」。
  return `v4:${plain}:${p.valPages}:${p.flowDays}:${p.reportN}:${p.annN}:${p.peers}`;
}

/**
 * 只查缓存、不取数：界面在「付费分析」之前先问一次这次要不要花钱。
 *
 * 命中判据必须与 investodaySnapshot 相同（TTL + 日期门），否则会出现
 * 「预检说命中、真点下去又取数」。所以这里直接复用 cacheStillFresh。
 *
 * @param {string} code 股票代码
 * @param {object} [opts] 与 investodaySnapshot 相同的缓存参数
 * @returns {Promise<{ok:boolean, cached:boolean, at:number|null, date:string|null}>}
 */
export async function peekIvCache(code, opts = {}) {
  const plain = toPlainCode(code);
  if (!plain) return { ok: false, cached: false, at: null, date: null };
  await hydrate();
  const hit = memo.get(ivCacheKey(plain, opts));
  if (!cacheStillFresh(hit, Date.now())) return { ok: true, cached: false, at: null, date: null };
  return { ok: true, cached: true, at: hit.at, date: hit.data?.date ?? null };
}

/** 带 TTL 的缓存：键 `v2:代码:页数:资金流天数:研报条数:公告条数:是否取同行` */
const memo = new Map();

/**
 * 落盘缓存的结构版本。
 *
 * 内存缓存天然免疫「代码改了、缓存还是旧形状」（重载即清空）；落盘之后不免疫 ——
 * 改了 slimSnapshot 的字段拼装却读到旧结构时**不会报错**，只会安静地少几节。
 * 所以字段拼装逻辑一旦变化就加一，旧文件整体丢弃，不猜字段。
 */
export const IV_CACHE_VERSION = 2;

/** 落盘文件名，与 config.json 同一个数据目录 */
export const IV_CACHE_FILE = 'cache.json';

/**
 * 最多留多少只票的缓存。
 *
 * 一份快照几十 KB，无上限时文件会一直长；80 只够覆盖「自选股 + 当天看过的票」。
 * 超出时按最后写入时间删最旧的 —— 不做真正的 LRU（读命中不改时间），因为
 * 改时间要写盘，为了淘汰顺序付一次写盘不值得。
 */
export const IV_CACHE_MAX = 80;

/** 落盘状态：hydrated 是「已经读过盘」的 promise，chain 把多次写串起来 */
const disk = { hydrated: null, chain: Promise.resolve() };

/** 缓存文件路径（配置目录由 store 的规则决定，测试可用 DSH_PROFILE_DIR 改到临时目录） */
export function ivCacheFilePath() {
  return join(resolveDataDir().dir, IV_CACHE_FILE);
}

/**
 * 读盘。任何异常（没有文件、半截 JSON、版本不符）都当成「没有缓存」。
 *
 * 为什么不让它抛：读缓存失败只该影响命中率，不该让一次可取数的分析直接失败。
 */
async function readDiskCache() {
  try {
    const obj = JSON.parse(await readFile(ivCacheFilePath(), 'utf8'));
    if (obj?.schemaVersion !== IV_CACHE_VERSION) return new Map();
    const m = new Map();
    for (const [k, v] of Object.entries(obj.entries ?? {})) {
      if (k && v && Number.isFinite(v.at) && v.data) m.set(k, { at: v.at, data: v.data });
    }
    return m;
  } catch {
    return new Map();
  }
}

/**
 * 第一次查缓存前把盘上的条目并进内存，整个进程只做一次。
 *
 * 用 promise 而不是布尔：两个分析并发进来时，第二个必须等第一个读完，
 * 否则它会在「盘还没读完」的空内存上判 miss，白扣一遍额度。
 */
function hydrate() {
  if (!disk.hydrated) {
    disk.hydrated = readDiskCache().then((m) => {
      for (const [k, v] of m) if (!memo.has(k)) memo.set(k, v);
    });
  }
  return disk.hydrated;
}

/** 把当前内存整体写盘；失败只影响下次启动的命中率，不影响这次结果 */
function persist() {
  const body = JSON.stringify({
    schemaVersion: IV_CACHE_VERSION,
    savedAt: Date.now(),
    entries: Object.fromEntries(memo),
  });
  // 串行写：两次分析几乎同时成功时，后写的内容必须包含前一次刚加进去的条目，
  // 否则后落盘的旧快照会把另一只票抹掉。临时文件 + rename 保证不会留半截 JSON。
  disk.chain = disk.chain.then(async () => {
    try {
      const file = ivCacheFilePath();
      await mkdir(resolveDataDir().dir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, body, 'utf8');
      await rename(tmp, file);
    } catch { /* 见上：静默失败 */ }
  });
  return disk.chain;
}

/** 淘汰：两倍 TTL 以上的旧条目先删，再按数量上限删最旧的 */
function pruneCache(nowMs) {
  for (const [k, v] of memo) {
    if (nowMs - v.at >= IV_TTL * 2) memo.delete(k);
  }
  if (memo.size > IV_CACHE_MAX) {
    const oldest = [...memo.entries()].sort((a, b) => a[1].at - b[1].at);
    for (const [k] of oldest.slice(0, memo.size - IV_CACHE_MAX)) memo.delete(k);
  }
}

/** 等所有落盘写完（自检用；正常代码路径不需要） */
export function flushIvCache() {
  return disk.chain;
}

/**
 * 自检用：只清内存、保留落盘文件，下一次调用会重新从盘里加载 ——
 * 等价于「插件重载，但磁盘还在」。生产代码不要调用它。
 */
export function resetInvestodayMemory() {
  memo.clear();
  disk.hydrated = null;
}

/**
 * 数据商把当天数据入库的时点（分钟）。
 *
 * 实测（2026-10-21）：16:37 取到的还是前一日，17:35 取到当日。所以定 17:30。
 * 这个常数决定「按日期失效」什么时候才有意义 —— 在此之前数据商手里根本没有今天的数据。
 */
export const IV_DATA_READY_MIN = 17 * 60 + 30;

/**
 * 缓存里的数据是不是「已经该有新的一份了」。
 *
 * 判据不是「缓存了多久」，而是**数据的日期比今天旧、而今天已经过了数据商入库时点**。
 *
 * 为什么门槛是 17:30 而不是开盘后的 09:15：这条以前写的是 09:15，实盘发现是错的 ——
 * 盘中 09:15~17:30 数据商给的最新日期仍是前一日，按日期判「旧」会让**同一只票
 * 每点一次都重取**，缓存等于不存在。一次 49 次额度，点时正在烧钱。
 *
 * 周末直接放行：那两天本来就不会有新数据，按日期判会变成「每点一次都重取」。
 * 节假日没有交易日历可用，会多取一次 —— 一年几次，可以接受；换来的是
 * 工作日晚上的缓存不会把前一天的 PE 一直顶到第二天开盘。
 *
 * @param {object|null} data 缓存的快照
 * @param {number} nowMs 现在
 * @returns {boolean} true = 该重取
 */
export function isStaleByDate(data, nowMs) {
  const d = String(data?.date ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const now = new Date(nowMs);
  const day = now.getDay();
  if (day === 0 || day === 6) return false;
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  if (d === today) return false;
  // 只有「已经过了数据商入库时点」才认为可能有新数据
  return now.getHours() * 60 + now.getMinutes() >= IV_DATA_READY_MIN;
}

/**
 * 缓存条目还能不能直接用。两道门：时间没过期，而且数据的日期不是「今天该有新的了」。
 *
 * 抽成函数是为了能单独测「一分钟内点两次该不该第二次还花钱」——
 * 这正是实盘踩到的坑：日期门写错时，TTL 那一道形同虚设。
 *
 * @param {{at:number,data:object}|undefined} hit 缓存条目
 * @param {number} nowMs 现在
 * @returns {boolean} true = 可以直接用
 */
export function cacheStillFresh(hit, nowMs) {
  if (!hit || !Number.isFinite(hit.at)) return false;
  if (nowMs - hit.at >= IV_TTL) return false;
  return !isStaleByDate(hit.data, nowMs);
}

/**
 * 单次请求。
 *
 * 注意：**HTTP 200 不等于成功**。它把业务错误也放在 200 里（`{code:40008,message:"认证参数apiKey不能为空"}`），
 * 这里是唯一一处判定成败的地方，别在外面再写一遍 `res.ok`。
 *
 * @param {string} path 文档里的 path，如 `/stock/val-indicators`
 * @param {object} opts
 * @param {'GET'|'POST'} [opts.method]
 * @param {object} [opts.query] GET 参数
 * @param {object} [opts.body] POST 的 JSON
 * @param {string} opts.apiKey
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<{ok:boolean, code:string, message?:string, data?:any, totalCount?:number, ms:number}>}
 *   code 取值：OK / AUTH（key 无效或没权限）/ PARAM（参数不对）/ ENDPOINT（接口没了或方法错）
 *   / API（其它业务码）/ NETWORK / TIMEOUT / BAD_JSON
 */
async function callApi(path, opts) {
  const { method = 'GET', query, body, apiKey, timeoutMs = (SLOW_PATHS.has(path) || SLOW_PREFIX.some((p) => path.startsWith(p))) ? IV_TIMEOUT_SLOW : IV_TIMEOUT } = opts;
  const started = Date.now();
  const url = new URL(IV_BASE + path);
  if (query) for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        apiKey,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: ctl.signal,
    });
  } catch (err) {
    const ms = Date.now() - started;
    const timedOut = err?.name === 'AbortError';
    return { ok: false, code: timedOut ? 'TIMEOUT' : 'NETWORK', ms, message: `请求失败：${err?.message ?? err}` };
  } finally {
    clearTimeout(timer);
  }

  let json;
  try {
    json = await res.json();
  } catch {
    return { ok: false, code: 'BAD_JSON', ms: Date.now() - started, message: `返回不是 JSON（HTTP ${res.status}）` };
  }
  const ms = Date.now() - started;
  const bizCode = json?.code;
  if (bizCode === 0) {
    return { ok: true, code: 'OK', data: json.data, totalCount: json.totalCount, schema: json.responseSchema, ms };
  }
  const message = String(json?.message ?? `HTTP ${res.status}`).trim();
  return { ok: false, code: classifyError(bizCode, message), ms, message, bizCode };
}

/**
 * 业务码/文案 → 我们自己的错误码。
 *
 * 单独抽出来是为了能测：这套映射是本模块唯一靠「文案认得出来」的地方（它没有公开错误码表），
 * 认错一次的代价是把「额度用尽」显示成「参数错误」—— 用户会去改参数，永远改不好。
 * 实测额度用尽是 HTTP 400 + body `{code:400, message:"您无可用的资源包…"}`，
 * 与参数错共用 400，所以只能靠文案区分。
 *
 * @param {number|undefined} bizCode 它返回的 code
 * @param {string} message 它返回的 message
 * @returns {'QUOTA'|'AUTH'|'ENDPOINT'|'PARAM'|'API'}
 */
export function classifyError(bizCode, message) {
  const m = String(message ?? '');
  if (/资源包|额度|quota/i.test(m)) return 'QUOTA';
  if (bizCode === 40008 || bizCode === 460001) return 'AUTH';
  if (bizCode === 40001 || bizCode === 460002) return 'ENDPOINT';
  if (bizCode === 451 || bizCode === 41000 || bizCode === 41008) return 'PARAM';
  return 'API';
}

/** 百分位：`values` 里小于等于 `v` 的比例。坏值一律剔除，避免被负 PE 拉偏 */
export function pctRank(values, v) {
  const nums = (Array.isArray(values) ? values : []).filter((x) => Number.isFinite(x) && x > 0);
  if (!Number.isFinite(v) || v <= 0 || nums.length < 20) return null;
  let below = 0;
  for (const x of nums) if (x <= v) below += 1;
  return (below / nums.length) * 100;
}

/** 中位数；空数组返回 null，不返回 0（0 会被读成「目标价 0 元」） */
export function median(list) {
  const nums = (Array.isArray(list) ? list : []).filter((x) => Number.isFinite(x));
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** 估值序列：多页拼起来，按日期倒序 */
async function fetchValuation(plain, apiKey, pages) {
  const results = await Promise.all(
    Array.from({ length: pages }, (_, i) => callApi('/stock/val-indicators', {
      method: 'POST',
      body: { stockCode: plain, pageNum: i + 1, pageSize: VAL_PAGE_MAX },
      apiKey,
    })),
  );
  const failed = results.find((r) => !r.ok);
  if (failed) return failed;
  const rows = results.flatMap((r) => (Array.isArray(r.data) ? r.data : []));
  return { ok: true, rows, totalCount: results[0].totalCount, quota: IV_QUOTA.val * pages };
}

/**
 * 取一只票的基本面快照。
 *
 * 顺序有讲究：先用最便宜的接口（股东户数，L1×1）验 key，key 有效再并行打其余四个。
 * 反过来的话，key 填错会一次打五个接口、把额度烧在必然会失败的请求上。
 *
 * @param {string} code sh601127 / 601127
 * @param {object} opts
 * @param {string} opts.apiKey
 * @param {number} [opts.valPages] 取几页估值（每页 500 个交易日 ≈ 2 年），默认 3 页 ≈ 6 年
 * @param {number} [opts.flowDays] 资金流取几天，默认 20
 * @param {number} [opts.reportN] 研报取几条，默认 10
 * @param {number} [opts.annN] 公告取几条，默认 15
 * @param {boolean} [opts.noCache]
 * @returns {Promise<{ok:boolean, code?:string, error?:string, ms?:number, cached?:boolean, quota?:number, data?:object}>}
 */
export async function investodaySnapshot(code, opts = {}) {
  const plain = toPlainCode(code);
  if (!plain) return { ok: false, code: 'BAD_CODE', error: '只支持 A 股个股代码（指数不做基本面）' };

  const apiKey = String(opts.apiKey ?? '').trim();
  if (!apiKey) return { ok: false, code: 'NO_KEY', error: '还没配置今日投资的 API Key' };

  const { valPages, flowDays, reportN, annN } = ivCacheParams(opts);
  const key = ivCacheKey(plain, opts);

  await hydrate();
  if (!opts.noCache) {
    const hit = memo.get(key);
    // 两道门：时间没过期，而且数据的日期不是「今天该有新的了」
    if (cacheStillFresh(hit, Date.now())) {
      return { ok: true, ms: 0, cached: true, quota: 0, data: hit.data };
    }
  }

  const started = Date.now();
  const probe = await callApi('/stock/holder-cnt', {
    method: 'POST',
    body: { stockCode: plain, pageNum: 1, pageSize: 6 },
    apiKey,
  });
  if (!probe.ok) return { ok: false, code: probe.code, error: probe.message ?? '取股东户数失败', ms: Date.now() - started };

  const tableBody = (stockCode) => ({ stockCode, pageNum: 1, pageSize: 3 });
  // 融资融券要 20 行才能算「余额比 20 个交易日前」。它按次计价，取 20 行与取 5 行同价，
  // 所以直接要够 21 行（今日 + 20 个交易日前）；龙虎榜只取最近的，5 行足够看「最近有没有上榜」；舆情 5 条够算了。
  const [val, flow, reports, anns, basic, notices, valFin, profit, growth, strength, inst, income, cash, balance, margin, dtBoard, sent, score] = await Promise.all([
    fetchValuation(plain, apiKey, valPages),
    callApi('/stock/daily-fund-flows', { method: 'POST', body: { stockCode: plain, pageNum: 1, pageSize: flowDays }, apiKey }),
    callApi('/report/stock-forecast-ratings', { query: { stockCode: plain, pageNum: 1, pageSize: reportN }, apiKey }),
    callApi('/announcements', { query: { stockCode: plain, pageNum: 1, pageSize: annN }, apiKey }),
    callApi('/stock/basic-info', { method: 'POST', body: { stockCode: plain }, apiKey }),
    callApi('/stock/special-notices', { method: 'POST', body: { stockCode: plain, pageNum: 1, pageSize: 5 }, apiKey }),
    callApi('/stock/finance/valuation', { query: { stockCode: plain }, apiKey }),
    callApi('/stock/finance/profit-ability', { query: { stockCode: plain }, apiKey }),
    callApi('/stock/finance/growth-ability', { query: { stockCode: plain }, apiKey }),
    callApi('/stock/finance/financial-strength', { query: { stockCode: plain }, apiKey }),
    callApi('/stock/institutional-research', { method: 'POST', body: { stockCode: plain, pageNum: 1, pageSize: 5 }, apiKey }),
    callApi('/stock/income-statements', { method: 'POST', body: tableBody(plain), apiKey }),
    callApi('/stock/cash-flows', { method: 'POST', body: tableBody(plain), apiKey }),
    callApi('/stock/balance-sheets', { method: 'POST', body: tableBody(plain), apiKey }),
    callApi('/stock/margin-trades', { method: 'POST', body: { stockCode: plain, pageNum: 1, pageSize: 21 }, apiKey }),
    callApi('/stock/dt-details', { method: 'POST', body: { stockCode: plain, pageNum: 1, pageSize: 5 }, apiKey }),
    callApi('/research/sentiment', { method: 'POST', body: { stockCode: plain, pageNum: 1, pageSize: 5 }, apiKey }),
    // 个股诊断：一次调用拿到情绪/财务/赛道/技术四维得分与各自的参照值，外加申万三级行业名。
    // 免费数据源给不出「相对同行强还是弱」，这是付费档唯一不可替代的一节（详见 docs §58）
    callApi('/stock/score', { query: { stockCode: plain }, apiKey }),
  ]);

  // 各块独立成败：某一块挂了只让那一节落空，不能整段不显示 —— 用户至少要看得到能拿到的那半
  const errors = {};
  if (!val.ok) errors.valuation = `${val.code}：${val.message ?? ''}`;
  if (!flow.ok) errors.flow = `${flow.code}：${flow.message ?? ''}`;
  if (!reports.ok) errors.reports = `${reports.code}：${reports.message ?? ''}`;
  if (!anns.ok) errors.announcements = `${anns.code}：${anns.message ?? ''}`;
  if (!basic.ok) errors.basic = `${basic.code}：${basic.message ?? ''}`;
  if (!notices.ok) errors.notices = `${notices.code}：${notices.message ?? ''}`;
  if (!valFin.ok) errors.finValuation = `${valFin.code}：${valFin.message ?? ''}`;
  if (!profit.ok) errors.profit = `${profit.code}：${profit.message ?? ''}`;
  if (!growth.ok) errors.growth = `${growth.code}：${growth.message ?? ''}`;
  if (!strength.ok) errors.strength = `${strength.code}：${strength.message ?? ''}`;
  if (!inst.ok) errors.inst = `${inst.code}：${inst.message ?? ''}`;
  if (!income.ok || !cash.ok || !balance.ok) {
    errors.tables = `${!income.ok ? '利润表' : ''}${!cash.ok ? '现金流表' : ''}${!balance.ok ? '资产负债表' : ''} 取失败`;
  }
  if (!margin.ok) errors.margin = `${margin.code}：${margin.message ?? ''}`;
  if (!dtBoard.ok) errors.dtBoard = `${dtBoard.code}：${dtBoard.message ?? ''}`;
  if (!sent.ok) errors.sentiment = `${sent.code}：${sent.message ?? ''}`;
  if (!score.ok) errors.score = `${score.code}：${score.message ?? ''}`;

  const ok1 = (r) => (r.ok ? 1 : 0);
  // 用 let：下面同行横截面成功时还要再加 2
  let quota = IV_QUOTA.holders
    + (val.ok ? val.quota : 0)
    + IV_QUOTA.flow * ok1(flow)
    + IV_QUOTA.reports * ok1(reports)
    + IV_QUOTA.ann * ok1(anns)
    + IV_QUOTA.basic * ok1(basic)
    + IV_QUOTA.notices * ok1(notices)
    + IV_QUOTA.valuation * ok1(valFin)
    + IV_QUOTA.profit * ok1(profit)
    + IV_QUOTA.growth * ok1(growth)
    + IV_QUOTA.strength * ok1(strength)
    + IV_QUOTA.inst * ok1(inst)
    // 三表各自记账：挂掉一张只少扣那一张，不整组归零
    + IV_QUOTA.income * ok1(income)
    + IV_QUOTA.cash * ok1(cash)
    + IV_QUOTA.balance * ok1(balance)
    + IV_QUOTA.margin * ok1(margin)
    + IV_QUOTA.dt * ok1(dtBoard)
    + IV_QUOTA.sentiment * ok1(sent)
    + IV_QUOTA.score * ok1(score);

  // 同行横截面必须两阶段：industry-compare 的 type 是申万行业级别、key 是字段码，
  // 但「这只票属于哪个申万行业」接口不接受传入，只能先拿到同行列表再找自己。
  // 它是第 4 步「按行业分位判财务」的唯一数据源，所以宁可多一次串行请求。
  let peers = null;
  if (opts.peers !== false) {
    const want = String(opts.peerKey ?? 'f2030');
    const r = await callApi('/stock/finance/industry-compare', {
      query: { stockCode: plain, type: opts.peerType ?? 'indu2', key: want },
      apiKey,
    });
    if (r.ok) {
      const rank = peerRank(r.data, plain, want);
      const row0 = Array.isArray(r.data) ? r.data[0] : null;
      peers = {
        ...(rank ?? {}),
        key: want,
        label: PEER_LABEL_LOCAL[want] ?? want,
        industry: row0?.industryName ?? null,
        industryCode: row0?.industryCode ?? null,
      };
      if (!rank) errors.peers = '拿到同行列表但没找到这只票（或同行少于 3 家）';
    } else {
      errors.peers = `${r.code}：${r.message ?? ''}`;
    }
    if (r.ok) quota += IV_QUOTA.peers;
  }

  const data = slimSnapshot({
    plain,
    valuationRows: val.ok ? val.rows : [],
    valTotal: val.ok ? val.totalCount : 0,
    flowRows: flow.ok ? flow.data : [],
    holderRows: probe.data ?? [],
    reportRows: reports.ok ? reports.data : [],
    reportTotal: reports.ok ? reports.totalCount : 0,
    annRows: anns.ok ? anns.data : [],
    annTotal: anns.ok ? anns.totalCount : 0,
    basicRow: basic.ok ? (Array.isArray(basic.data) ? basic.data[0] : basic.data) : null,
    noticeRows: notices.ok ? notices.data : [],
    valFinRow: valFin.ok ? valFin.data : null,
    profitRow: profit.ok ? profit.data : null,
    growthRow: growth.ok ? growth.data : null,
    strengthRow: strength.ok ? strength.data : null,
    instRows: inst.ok ? inst.data : [],
    instTotal: inst.ok ? inst.totalCount : 0,
    incomeRows: income.ok ? income.data : [],
    cashRows: cash.ok ? cash.data : [],
    balanceRows: balance.ok ? balance.data : [],
    marginRows: margin.ok ? margin.data : [],
    dtRows: dtBoard.ok ? dtBoard.data : [],
    sentRows: sent.ok ? sent.data : [],
    scoreRow: score.ok ? score.data : null,
    peers,
  }, { errors, quota });

  if (!data) return { ok: false, code: 'EMPTY', error: '接口通了但没有任何一条可用数据', ms: Date.now() - started };

  /**
   * 有分块失败时**不进缓存**。
   *
   * 这条以前是反的：只要 data 拼出来了就 memo.set，于是某个接口挂掉的那一次会把
   * 「少一节」的快照锁 6 小时 —— 用户重试十次都是空的，还会以为接口坏了。
   * 现在宁可让用户多点一次（多花 49 次额度），也不给他一份残缺且固定的结果。
   */
  if (Object.keys(errors).length === 0) {
    // 顺手清掉过期条目并落盘：关掉 DSH 再打开时，当天已经取过的票不再重复扣额度
    const now = Date.now();
    memo.set(key, { at: now, data });
    pruneCache(now);
    persist();
  }
  return { ok: true, ms: Date.now() - started, quota, data, partial: Object.keys(errors).length > 0 || undefined };
}

/** 同行位次要用到的指标名，和 `finance.js` 的 PEER_LABEL 同源，避免两处各写一份 */
const PEER_LABEL_LOCAL = {
  f2030: '毛利率', f2040: '营业利润率', f2050: '净利率', f2060: '净资产收益率',
  f2250: '市盈率', f2280: '市销率', f2290: '市净率', f2230: 'Z 分数', f2200: '股东权益比率',
};

/**
 * 把十几个接口的原始行压成事实表要用的形状。
 *
 * 只留会被引用的字段：原始研报一条就有 40 个字段、公告带 PDF 链接，全塞进事实表只会让
 * 模型把「营收预测 T+2」也念一遍。**这里不做的计算，事实表里就没有** —— 保持「事实表即事实」。
 *
 * @param {object} raw 各接口的原始行
 * @param {{errors?:object, quota?:number}} [meta]
 * @returns {object|null} 一条都拼不出来时返回 null
 */

/**
 * 只取「带日期的事件」：公告、研报评级、调研、特别提示。
 *
 * 为什么单独开一个入口。完整体检一次 73 额度，而事件研究要横向比很多只票，
 * 用整份快照等于为四个字段付 19 个接口的钱。这里只取这四类：公告 10 + 研报 10 +
 * 调研 2 + 特别提示 1 = 23 额度一只票，横向 6 只票不到 140 额度。
 *
 * 返回的是「事件行」，不是已经解释过的结论 —— 解释在各层自己做，这一层只保证日期与类型可用。
 *
 * @param {string} code 股票代码
 * @param {object} opts `{ apiKey, annN, reportN, instN }`
 * @returns {Promise<{ok:boolean, quota:number, error?:string, events?:object}>}
 */
export async function investodayEvents(code, opts = {}) {
  const plain = toPlainCode(code);
  if (!plain) return { ok: false, quota: 0, error: '只支持 A 股个股代码' };
  const apiKey = String(opts.apiKey ?? '').trim();
  if (!apiKey) return { ok: false, quota: 0, error: '还没配置今日投资的 API Key' };
  const annN = Math.max(10, Math.min(200, Number(opts.annN ?? 200) || 200));
  const reportN = Math.max(10, Math.min(50, Number(opts.reportN ?? 50) || 50));
  const instN = Math.max(5, Math.min(50, Number(opts.instN ?? 30) || 30));

  const [anns, reports, inst, notices] = await Promise.all([
    callApi('/announcements', { query: { stockCode: plain, pageNum: 1, pageSize: annN }, apiKey }),
    callApi('/report/stock-forecast-ratings', { query: { stockCode: plain, pageNum: 1, pageSize: reportN }, apiKey }),
    callApi('/stock/institutional-research', { method: 'POST', body: { stockCode: plain, pageNum: 1, pageSize: instN }, apiKey }),
    callApi('/stock/special-notices', { method: 'POST', body: { stockCode: plain, pageNum: 1, pageSize: 10 }, apiKey }),
  ]);

  const rows = (r) => (Array.isArray(r?.data) ? r.data : Array.isArray(r?.data?.list) ? r.data.list : []);
  const quota = IV_QUOTA.ann * (anns.ok ? 1 : 0) + IV_QUOTA.reports * (reports.ok ? 1 : 0)
    + IV_QUOTA.inst * (inst.ok ? 1 : 0) + IV_QUOTA.notices * (notices.ok ? 1 : 0);
  if (!anns.ok && !reports.ok) {
    return { ok: false, quota, error: `${anns.code ?? ''}/${reports.code ?? ''}: ${anns.message ?? reports.message ?? '取不到事件'}` };
  }

  // 公告类型：标题关键词 + riskType 两条路都走。riskType 里「解禁/减持」几乎不出现（见 slimSnapshot 注释），
  // 只信 riskType 会漏掉大半，所以标题关键词是主力
  const kindOf = (r) => {
    const title = String(r.title ?? '');
    const rt = Number(r.riskType ?? 0);
    if (rt === 151000) return '立案调查';
    if (/解除限售|限售股上市流通|限售股份上市流通/.test(title)) return '解禁';
    if (/减持计划|减持股份|减持预披露|拟减持/.test(title)) return '减持';
    if (/增持计划|拟增持|增持股份/.test(title)) return '增持';
    if (/回购/.test(title)) return '回购';
    if (/业绩预告|业绩快报/.test(title)) return '业绩预告';
    if (/重大合同|中标/.test(title)) return '订单';
    if (rt === 170000) return '业绩预告';
    return null;
  };

  return {
    ok: true,
    quota,
    events: {
      announcements: rows(anns).map((r) => ({ date: r.date ?? r.announcementDate ?? null, title: r.title ?? '', kind: kindOf(r) }))
        .filter((r) => r.date),
      ratings: rows(reports).map((r) => ({
        date: r.date ?? null,
        institution: r.institution ?? '',
        rating: r.rating ?? null,
        ratingPrev: r.ratingPrev ?? null,
        target: Number.isFinite(Number(r.target)) ? Number(r.target) : null,
        targetPrev: Number.isFinite(Number(r.targetPrev)) ? Number(r.targetPrev) : null,
      })).filter((r) => r.date),
      research: rows(inst).map((r) => ({ date: r.date ?? r.startDate ?? null, instCount: Number(r.instCount ?? 0) || null }))
        .filter((r) => r.date),
      notices: rows(notices).map((r) => ({ date: r.date ?? r.lastChange ?? null, title: r.title ?? r.reason ?? '' })).filter((r) => r.date),
    },
  };
}
export function slimSnapshot(raw, meta = {}) {
  // 按日期倒序排一遍再取第一条：实测这几个接口今天是倒序返回的，但「谁在前面」
  // 是上游的实现细节，不能让它决定「最新一期资产负债率」取到哪一条。
  const byDateDesc = (k) => (a, b) => String(b?.[k] ?? '').localeCompare(String(a?.[k] ?? ''));
  const val = (raw.valuationRows ?? []).filter((r) => r && r.date).sort(byDateDesc('date'));
  const flow = (raw.flowRows ?? []).filter((r) => r && r.date).sort(byDateDesc('date'));
  const holders = (raw.holderRows ?? []).filter((r) => r && r.publishDate).sort(byDateDesc('publishDate'));
  const reports = (raw.reportRows ?? []).filter((r) => r && r.date).sort(byDateDesc('date'));
  const anns = (raw.annRows ?? []).filter((r) => r && r.date).sort(byDateDesc('date'));
  if (!val.length && !flow.length && !holders.length && !reports.length && !anns.length
    && !raw.basicRow && !raw.valFinRow && !raw.instRows?.length
    // 融资融券与舆情也能单独撑起一份快照：别的接口全挂了时，这两节仍然能给出结论
    && !raw.marginRows?.length && !raw.sentRows?.length
    // 个股诊断同理：四维得分本身就是一份可读的结论
    && !raw.scoreRow) return null;

  // ---- 估值：最新一行 + 自算分位（它的文档说「带历史分位」，实际只给原始值）
  const v0 = val[0] ?? null;
  const peList = val.map((r) => r.pe);
  const pbList = val.map((r) => r.pb);
  const valuation = v0 ? {
    date: dayOf(v0.date),
    name: v0.stockName ?? null,
    pe: num(v0.pe),
    pePct: pctRank(peList, v0.pe),
    pb: num(v0.pb),
    pbPct: pctRank(pbList, v0.pb),
    ps: num(v0.ps),
    peDeducted: num(v0.peDeducted),
    divYield: num(v0.dividendYield),
    mcap: num(v0.marketCap),
    // 分位区间说清是哪一段：6 年分位与 2 年分位结论可能相反
    span: val.length > 1 ? { from: dayOf(val[val.length - 1].date), to: dayOf(v0.date), n: val.length, all: raw.valTotal ?? val.length } : null,
  } : null;

  // ---- 资金流：近 5 / 20 日主力净流入（万元）
  const flowSlim = flow.length ? {
    date: dayOf(flow[0].date),
    main1: num(flow[0].mainNetInflow),
    main5: sum(flow.slice(0, 5).map((r) => r.mainNetInflow)),
    main20: sum(flow.slice(0, 20).map((r) => r.mainNetInflow)),
    control: num(flow[0].controlRatio),
    bidAsk: num(flow[0].bidAskVolumeDiff),
    days: flow.length,
  } : null;

  // ---- 股东户数：最近一期 + 相对上一期的变化（季度数据，变化才是信息）
  const h0 = holders[0] ?? null;
  const h1 = holders[1] ?? null;
  const holderSlim = h0 && Number.isFinite(num(h0.holderCount)) ? {
    count: num(h0.holderCount),
    endDate: dayOf(h0.endDate),
    publishDate: dayOf(h0.publishDate),
    source: h0.source ?? null,
    prevCount: h1 ? num(h1.holderCount) : null,
    prevEndDate: h1 ? dayOf(h1.endDate) : null,
    chgPct: h1 && Number.isFinite(num(h1.holderCount)) && num(h1.holderCount) > 0
      ? ((num(h0.holderCount) - num(h1.holderCount)) / num(h1.holderCount)) * 100 : null,
  } : null;

  // ---- 研报：最新一篇 + 目标价分布 + 评级分布 + 盈利预测下修幅度
  const latestReport = reports[0] ?? null;
  const targets = reports.map((r) => num(r.targetPrice) ?? num(r.targetPriceEx)).filter((x) => Number.isFinite(x) && x > 0);
  // 目标价会「挂」很久：一只票从 118 跌到 42，半年前的 118 元目标价还在库里。
  // 所以除了全样本中位，再给一个「最近 5 篇有目标价的研报」的中位 —— 两个数差很多时，
  // 说明这份乐观是旧的，事实表要把日期一起写出来。
  const recentTargets = reports
    .filter((r) => (num(r.targetPrice) ?? num(r.targetPriceEx)) !== null)
    .slice(0, 5)
    .map((r) => num(r.targetPrice) ?? num(r.targetPriceEx))
    .filter((x) => Number.isFinite(x) && x > 0);
  const ratings = {};
  for (const r of reports) {
    const k = String(r.ratingDescription ?? '').trim();
    if (k) ratings[k] = (ratings[k] ?? 0) + 1;
  }
  const epsNow = latestReport ? num(latestReport.epsForecastT1) : null;
  const epsPrev = latestReport ? num(latestReport.epsForecastT1Prev) : null;
  const reportSlim = reports.length ? {
    n: reports.length,
    total: raw.reportTotal ?? reports.length,
    institutions: new Set(reports.map((r) => r.institutionName).filter(Boolean)).size,
    latest: latestReport ? {
      date: dayOf(latestReport.date),
      institution: latestReport.institutionName ?? null,
      title: trimTitle(latestReport.reportTitle),
      rating: latestReport.ratingDescription ?? null,
      ratingPrev: latestReport.ratingDescriptionPrev ?? null,
      target: num(latestReport.targetPrice) ?? num(latestReport.targetPriceEx),
      targetPrev: num(latestReport.targetPriceExPrev),
      epsT1: epsNow,
      epsT1Prev: epsPrev,
      epsCutPct: epsNow !== null && epsPrev !== null && epsPrev > 0 ? ((epsNow - epsPrev) / epsPrev) * 100 : null,
      netProfitT1: num(latestReport.netProfitForecastT1),
      peFwdT1: num(latestReport.peForwardT1),
      peFwdT2: num(latestReport.peForwardT2),
      peFwdT3: num(latestReport.peForwardT3),
    } : null,
    targetMedian: median(targets),
    targetMedianRecent: median(recentTargets),
    targetLow: targets.length ? Math.min(...targets) : null,
    targetHigh: targets.length ? Math.max(...targets) : null,
    targetN: targets.length,
    ratings,
    /**
     * 看空评级：把「减持／卖出」这类反向评级单独留一份（最多 5 篇）。
     *
     * 为什么要单独留：`ratings` 只有计数、没有日期，判断「最近四个月有没有人看空」
     * 就无从下手；而 A 股卖方评级九成是买入，把整份列表传下去又太重。
     * 这里只留方向明确的那几篇，日期与机构都在 —— 足够让决策层降一档。
     */
    bear: reports
      .filter((r) => BEAR_RATINGS.some((k) => String(r?.ratingDescription ?? "").includes(k)))
      .slice(0, 5)
      .map((r) => ({
        date: dayOf(r.date),
        institution: r.institutionName ?? null,
        rating: r.ratingDescription ?? null,
        title: trimTitle(r.reportTitle),
      })),
  } : null;

  // ---- 公告：只留「有风险类型」的 + 最近几条标题，PDF 链接不进事实表
  const annSlim = anns.length ? {
    n: anns.length,
    total: raw.annTotal ?? anns.length,
    risks: anns.filter((r) => r.riskType && r.riskType !== 999999)
      .slice(0, 5)
      .map((r) => ({ date: dayOf(r.date), risk: RISK_LABEL[r.riskType] ?? `类型 ${r.riskType}`, title: trimTitle(r.title) })),
    recent: anns.slice(0, 4).map((r) => ({ date: dayOf(r.date), title: trimTitle(r.title) })),
    // 有事件（解禁/减持/立案）与只有例行公告是两种局面，事实表要能说清是哪种
    riskCount: anns.filter((r) => r.riskType && r.riskType !== 999999).length,
    /**
     * 供给侧的标题匹配。为什么不能只靠 riskType：
     *
     * 实测 2026-10-22 扫了 8 只票各 50 条公告（共 400 条），**只有 1 条**带风险类型，
     * 其余全是 999999（无风险类型）—— 也就是说「解禁」「减持」这两件事在 riskType 里几乎不出现。
     * 但它们**会出现在标题里**。所以按标题再匹配一遍，同时用 riskType 兜底。
     *
     * 关键词必须够窄：那 400 条里有 4 条含「限售」，全部是「前十大无限售条件股东持股情况」
     * （回购的披露要求），跟解禁毫无关系。用「限售」当关键词会造出 4 条假信号。
     */
    supply: anns
      .filter((r) => /解除限售|限售股上市流通|限售股份上市流通|减持计划|减持股份/.test(String(r.title ?? '')))
      .slice(0, 5)
      .map((r) => ({ date: dayOf(r.date), title: trimTitle(r.title) })),
    /**
     * 反向的供给：公司在回购、大股东在增持。
     *
     * 同一批 400 条公告里，「回购」出现 26 次、「增持」3 次 —— 这是最常见的两类正面供给信号，
     * 而它们在旧版里被 riskType 过滤掉，连事实表都看不到。
     * 只做展示、不改动作：按不对称原则，弱证据只能往保守方向用，不能因为「公司在回购」就加仓。
     */
    support: anns
      .filter((r) => /回购|增持/.test(String(r.title ?? '')))
      .slice(0, 5)
      .map((r) => ({ date: dayOf(r.date), title: trimTitle(r.title) })),
  } : null;

  // ---- 融资融券：杠杆盘在加还是在撤。
  // 余额的变化比余额本身有用得多（余额 30 亿只是「大」，比 20 日前多了 18% 才是「在加杠杆」），
  // 所以三个窗口的变动率都算出来。买入减偿还是净增，正=杠杆盘在加。
  const marginRows = (raw.marginRows ?? []).filter((r) => r && r.date).sort(byDateDesc('date'));
  const m0 = marginRows[0] ?? null;
  // 逐行配对再求和：某一行的买入或偿还缺一个时，用 0 补会伪造出「净卖出」，
  // 两个都缺就整行不计入，而不是记成 0
  const netOf = (rows) => {
    const v = rows.map((r) => {
      const b = num(r?.marginBuyAmount);
      const p = num(r?.marginRepayAmount);
      return b === null && p === null ? null : (b ?? 0) - (p ?? 0);
    }).filter((x) => x !== null);
    return v.length ? v.reduce((a, c) => a + c, 0) : null;
  };
  const balShift = (k) => {
    const a = num(m0?.marginBalance);
    const b = num(marginRows[k]?.marginBalance);
    return Number.isFinite(a) && Number.isFinite(b) && b > 0 ? ((a - b) / b) * 100 : null;
  };
  const marginSlim = m0 && Number.isFinite(num(m0.marginBalance)) ? {
    date: dayOf(m0.date),
    balance: num(m0.marginBalance),
    net: netOf([m0]),
    net5: netOf(marginRows.slice(0, 5)),
    net20: netOf(marginRows.slice(0, 20)),
    chg1: balShift(1),
    chg5: balShift(5),
    chg20: balShift(20),
    shortVol: num(m0.shortBalanceVolume),
    days: marginRows.length,
    from: dayOf(marginRows[marginRows.length - 1].date),
  } : null;

  // ---- 龙虎榜：只有上榜那天才有数据，所以「空」本身就是一条信息（近期没异动）。
  // 同一个上榜日会返回多条：一只票当天可能同时触发「跌幅偏离 7%」与「三天累计偏离 20%」，
  // 实测 sz002739 一次给出 5 条记录却只有 1 个上榜日。所以先按「日期 + 类型」去重，
  // 再把「上榜日数」与「记录条数」分开说 —— 把 5 条写成「5 次上榜」是错的。
  const dtAll = (raw.dtRows ?? []).filter((r) => r && r.date).sort(byDateDesc('date'));
  const seenDt = new Set();
  const dtRows = dtAll.filter((r) => {
    const k = `${dayOf(r.date)}|${r.abnormalType ?? ''}`;
    if (seenDt.has(k)) return false;
    seenDt.add(k);
    return true;
  });
  const dtSlim = dtRows.length ? {
    n: dtRows.length,
    days: new Set(dtRows.map((r) => dayOf(r.date))).size,
    latest: {
      date: dayOf(dtRows[0].date),
      type: dtRows[0].abnormalType ?? null,
      dev: num(dtRows[0].deviationPct),
      amount: num(dtRows[0].amount),
    },
    recent: dtRows.slice(0, 3).map((r) => ({
      date: dayOf(r.date), type: r.abnormalType ?? null, dev: num(r.deviationPct),
    })),
  } : null;

  // ---- 研报舆情：机构自己写的「机会」与「风险」，附一个 -5~5 的情绪分。
  // 这个分数是它的口径，不是本站判定，事实表里必须写明出处，否则会被当成我们的结论。
  const sentRows = (raw.sentRows ?? []).filter((r) => r && r.date).sort(byDateDesc('date'));
  const s0 = sentRows[0] ?? null;
  const scores = sentRows.map((r) => num(r.comScore)).filter((x) => x !== null);
  const sentSlim = s0 ? {
    n: sentRows.length,
    latest: {
      date: dayOf(s0.date),
      title: clip(s0.title, 40),
      score: num(s0.comScore),
      sentiment: num(s0.sentiment),
      keyReason: clip(s0.keyReason, 60),
      opportunity: clip(s0.investmentOpportunity, 80),
      risk: clip(s0.investmentRisk, 80),
      relevance: num(s0.minRelevance),
    },
    avgScore: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null,
    pos: scores.filter((x) => x > 0).length,
    neg: scores.filter((x) => x < 0).length,
    scored: scores.length,
    from: dayOf(sentRows[sentRows.length - 1].date),
  } : null;

  // ---- 个股诊断（股票综合得分）：四维得分 + 各自参照值 + 申万三级行业名。
  //
  // 为什么要有这一节：本站的财务判定是「按报表算的绝对好坏」，它不知道这只票在同行里
  // 算强还是弱 —— 毛利率 30% 在白酒里垫底、在钢铁里第一。这一节补的就是横截面。
  //
  // 参照值有个坑（实测，见 docs §58.2）：`industryScoreAvg` 在传媒、食品饮料、银行、
  // 电力设备四家上都是 53.0644，说明它不是同行均值而是固定基准；`financeScoreAvg` 也
  // 都落在 59.8~60.2。所以这里**不写「同行平均」**，只写「参照」，并在事实表里交代来源。
  const scoreRow = raw.scoreRow && typeof raw.scoreRow === 'object' ? raw.scoreRow : null;
  const scoreSlim = scoreRow ? (() => {
    const item = (key, label, sKey, aKey) => {
      const s = num(scoreRow[sKey]);
      const a = num(scoreRow[aKey]);
      return {
        key,
        label,
        score: s,
        ref: a,
        // 差值由代码算：符号决定「高于/低于」，绝对值决定「差多少分」。
        // 设阈值判「强/弱」需要一条人为的分界线，这里不设 —— 只说差多少分，判断留给读者
        delta: (s !== null && a !== null) ? s - a : null,
      };
    };
    const items = [
      item('fin', '财务面', 'financeScore', 'financeScoreAvg'),
      item('tech', '技术面', 'skillScore', 'skillScoreAvg'),
      item('emotion', '情绪面', 'emotionScore', 'emotionScoreAvg'),
      item('ind', '赛道', 'industryScore', 'industryScoreAvg'),
    ].filter((x) => x.score !== null);
    if (!items.length) return null;
    const ranked = items.filter((x) => x.delta !== null).sort((a, b) => b.delta - a.delta);
    // 「最上面一格 / 最下面一格」两个名次，代码算；只有一个有差值时就不说「对比」
    const best = ranked[0] ?? null;
    const worst = ranked.length > 1 ? ranked[ranked.length - 1] : null;
    return {
      total: num(scoreRow.score),
      totalRef: num(scoreRow.scoreAvg),
      items,
      best: best ? { label: best.label, delta: best.delta } : null,
      worst: worst ? { label: worst.label, delta: worst.delta } : null,
      industry: {
        lv1: scoreRow.idu4Lv1Name ?? null,
        lv2: scoreRow.idu4Lv2Name ?? null,
        lv3: scoreRow.idu4Lv3Name ?? null,
      },
    };
  })() : null;
  const basic = parseBasic(raw.basicRow);
  const notices = parseNotices(raw.noticeRows);
  const tables = parseTables({ income: raw.incomeRows, cash: raw.cashRows, balance: raw.balanceRows });
  const fin = {
    valuation: parseValuationFin(raw.valFinRow),
    profit: parseProfit(raw.profitRow),
    growth: parseGrowth(raw.growthRow),
    strength: parseStrength(raw.strengthRow),
    tables,
    // peers 按指标码存一层：判定函数要知道「这个位次是哪个指标的」
    peers: raw.peers?.key ? { [raw.peers.key]: raw.peers } : null,
  };
  // 金融业判定要看行业名或主营：实测平安银行的利息保障 0.71、Z 分 0.12，
  // 用实业阈值会把所有银行判成「偿债危险 + 破产区」
  const financial = isFinancial(raw.peers?.industry, basic?.business);
  const verdicts = (fin.profit || fin.growth || fin.strength || tables) ? financeVerdicts(fin, financial) : [];
  const inst = parseInst(raw.instRows, raw.instTotal);
  // 「能不能买」的财务层结论在这里算一次、存进快照：事实表与解读层都读同一个对象，
  // 两边各算一遍迟早会出现「事实表说不行、解读说可以」。
  const gate = buyGate({ notices, fin, financial, valuation });

  return {
    date: valuation?.date ?? flowSlim?.date ?? null,
    valuation,
    flow: flowSlim,
    holders: holderSlim,
    reports: reportSlim,
    announcements: annSlim,
    margin: marginSlim,
    dtBoard: dtSlim,
    sentiment: sentSlim,
    diagnosis: scoreSlim,
    basic,
    notices,
    fin,
    verdicts,
    financial,
    buyGate: gate,
    inst,
    errors: meta.errors ?? {},
    quota: meta.quota ?? 0,
  };
}

/**
 * 数值化。
 *
 * 为什么必须先挡 null：`Number(null)` 是 **0**，会让「没有目标价」变成「目标价 0 元」——
 * 实测最新那篇研报的 `targetPrice` 就是 null，第一版直接显示成 0，属于最危险的一类静默错误。
 */
function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** 累加；全空返回 null，避免把「没数据」写成 0 元净流入 */
function sum(list) {
  const nums = (list ?? []).map(num).filter((x) => x !== null);
  if (!nums.length) return null;
  return nums.reduce((a, b) => a + b, 0);
}

/** 它给的是 `2026-10-20 00:00:00`，事实表只要日期 */
function dayOf(v) {
  const s = String(v ?? '');
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : null;
}

/** 研报标题常带冒号与空格，截断到 40 字，避免事实表一行被标题撑爆 */
function trimTitle(v) {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return s.length > 40 ? `${s.slice(0, 40)}…` : s;
}

/**
 * 按字数截断并压成一行。
 *
 * 舆情那三条（核心内容 / 机会 / 风险）实测每条几百字、自带换行，而且带 markdown 与 `<br/>`：
 * 原样进事实表会把一节撑成十行，模型还会照着念「星号 智能复利 星号」。
 * 所以先剥标签与加粗标记、把列表符号换成空格，再截断。
 */
function clip(v, n) {
  const s = String(v ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\*\*|__/g, '')
    .replace(/(^|\s)[-*•·]\s+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

/**
 * 清缓存（内存 + 落盘）。
 *
 * 必须连盘一起清：只清内存的话，下一次调用会立刻从盘里把刚「清掉」的条目读回来，
 * 用户点「重新取数」却还是旧数据，这比没有按钮更让人怀疑数据有问题。
 *
 * @returns {Promise<void>} 落盘文件删除完成的 promise（调用方可以不 await）
 */
export function clearInvestodayCache() {
  memo.clear();
  // 置成已读空：删除是异步的，若此时马上来一次分析，不能让它在 unlink 完成前
  // 又把旧文件读回内存
  disk.hydrated = Promise.resolve();
  disk.chain = disk.chain.then(() => unlink(ivCacheFilePath()).catch(() => {}));
  return disk.chain;
}


