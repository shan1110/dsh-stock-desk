/**
 * 生成《接口明细》文档（Markdown + 单文件 HTML 两份）。
 *
 * 为什么用脚本生成而不是手写：字段清单动辄五六十个（估值接口光是 f2250 系列就 40 多个），
 * 手抄一定会漏、会串行。这份文档的唯一价值是「字段名与它自己的中文解释一字不差」，
 * 所以必须从官方 openapi.json 直接出。
 *
 * 用法（openapi.json 来自 npm 包 @investoday/investoday-api，不在本仓库里）：
 *   npm pack @investoday/investoday-api && tar -xzf investoday-api-*.tgz
 *   node tools/gen-api-spec.mjs <openapi.json> <输出 .md> <输出 .html>
 *
 * @author cai shan
 * @date 2026-10-21 21:45
 */

import fs from 'node:fs';

const openapiPath = process.argv[2];
if (!openapiPath) {
  console.error('用法: node tools/gen-api-spec.mjs <openapi.json> [out.md] [out.html]');
  process.exit(1);
}
const api = JSON.parse(fs.readFileSync(openapiPath, 'utf8'));

/** 本次要接的接口：method / path / 决策 / 理由 */
const PLAN = [
  ['POST', '/stock/basic-info', '必接', '行业、主营、股本、上市板块 —— 异动归因与同行对比都要它'],
  ['POST', '/stock/special-notices', '必接', 'stStatus 枚举整数（正常/ST/*ST/PT/退市整理）+ 摘帽日期，做一票否决门'],
  ['POST', '/stock/holder-cnt', '已接', '股东户数环比 —— 筹码在集中还是在分散，但要配户均持股股数读'],
  ['POST', '/stock/val-indicators', '已接', '日频 PE/PB/PS/扣非 PE/股息率/总市值，用来自己算历史分位'],
  ['GET', '/stock/finance/valuation', '必接', 'PEG + 行业排名 + 历史行业排名 + 大师估值综合得分'],
  ['GET', '/stock/finance/valuation-hist', '不接', '实测 type=2 返回负 PE、type=1 与 type=3 完全相同，val-indicators 的 2513 个交易日更好'],
  ['GET', '/stock/finance/profit-ability', '必接', 'ROE／毛利率／净利率 + 行业排名 + 盈利能力综合得分'],
  ['GET', '/stock/finance/growth-ability', '必接', '三年 EPS／收入／自由现金流增速 + 排名 + 成长能力综合得分'],
  ['GET', '/stock/finance/financial-strength', '必接', '利息保障倍数、现金负债率、股东权益比率 —— 财务安全性'],
  ['GET', '/stock/finance/industry-compare', '可选', '实测返回整个同行列表（327 行），要自己算位次；type=indu1/2/3，key=f2030 这类字段码'],
  ['POST', '/stock/income-statements', '可选', '利润表：营收、毛利、费用、净利（判断增长质量）'],
  ['POST', '/stock/cash-flows', '可选', '现金流表：经营／投资／筹资净额（利润有没有现金支撑）'],
  ['POST', '/stock/balance-sheets', '可选', '资产负债表：应收、存货、有息负债、商誉'],
  ['POST', '/stock/daily-fund-flows', '已接', '主力／大单／超大单净流入与控盘比例'],
  ['POST', '/stock/margin-trades', '必接', '个股融资融券：融资余额与买入偿还（杠杆盘在加还是在撤）'],
  ['POST', '/stock/dt-details', '可选', '龙虎榜：谁在买谁在卖（异动归因的硬证据）'],
  ['GET', '/report/stock-forecast-ratings', '已接', '研报预测：目标价、EPS／净利预测、评级与前次对比'],
  ['POST', '/research/sentiment', '必接', '研报舆情：核心内容／观点／机会／风险／情绪分(-5~5)／关联度'],
  ['POST', '/stock/institutional-research', '必接', '机构调研问答原文 —— 唯一能拿到「管理层自己怎么解释业绩」的接口（实测 2004~4191 字）'],
  ['POST', '/report/vector-search', '不接', '实测三种参数组合都返回 0 行，参数校验却通过 —— 索引侧问题，不是调用姿势'],
  ['GET', '/announcements', '已接', '公告标题 + 风险类型（解禁／减持／立案／质押…）'],
  ['GET', '/stock-quote/realtime-merge', '不接', '实时行情 + 所属板块表现 —— 本站已有且更快（×5）'],
  ['POST', '/index-quote/realtime', '不接', '指数实时行情 —— 本站已有（×5）'],
];

/** 时效标签：回答「盘中能不能用」时唯一重要的那张表。
 *  实时 = 盘中每秒在变；T-1 = 收盘后入库，盘中拿到的是昨天；季度 = 随财报；
 *  事件 = 研报/公告发布后才新增，与盘中无关。 */
const SESSION = {
  '/stock/basic-info': ['低频', '上市即固定，盘中盘后一样'],
  '/stock/special-notices': ['事件', '公告后更新，盘中也可能新增'],
  '/stock/holder-cnt': ['季度', '随定期报告披露'],
  '/stock/val-indicators': ['盘后', '当日收盘后入库：16:37 取还是 10-20，17:35 取已是 10-21'],
  '/stock/finance/valuation': ['T-1', '实测入库比 val-indicators 更晚：17:35 还是前一日，18:30 已跟上'],
  '/stock/finance/valuation-hist': ['季度', '年度/季度快照'],
  '/stock/finance/profit-ability': ['季度', '按最近一期财报'],
  '/stock/finance/growth-ability': ['季度', '按最近一期财报'],
  '/stock/finance/financial-strength': ['季度', '按最近一期财报'],
  '/stock/finance/industry-compare': ['季度', '按最近一期财报'],
  '/stock/income-statements': ['季度', '按报告期'],
  '/stock/cash-flows': ['季度', '按报告期'],
  '/stock/balance-sheets': ['季度', '按报告期'],
  '/stock/daily-fund-flows': ['盘后', '与 val-indicators 同步：17:35 已有当日行'],
  '/stock/margin-trades': ['T-1', '交易所次日披露，17:35 最好一条仍是前一日'],
  '/stock/dt-details': ['事件', '事件型稀疏数据：601127 最近一条是 2024-06-25'],
  '/stock/institutional-research': ['事件', '调研记录发布后新增'],
  '/report/stock-forecast-ratings': ['事件', '研报发布后新增'],
  '/research/sentiment': ['事件', '研报发布后新增'],
  '/report/vector-search': ['事件', '研报发布后新增'],
  '/announcements': ['事件', '盘中也会发公告'],
  '/stock-quote/realtime-merge': ['实时', '唯一盘中实时的一类，×5'],
  '/index-quote/realtime': ['实时', '指数实时，×5'],
};

/** 等级与倍率：来自文档索引（openapi 不含计价信息） */
const LEVEL = {
  '/stock/basic-info': [1, 1], '/stock/special-notices': [1, 1], '/stock/holder-cnt': [1, 1],
  '/stock/val-indicators': [2, 2], '/stock/finance/valuation': [2, 2], '/stock/finance/valuation-hist': [2, 2],
  '/stock/finance/profit-ability': [2, 2], '/stock/finance/growth-ability': [2, 2],
  '/stock/finance/financial-strength': [2, 2], '/stock/finance/industry-compare': [2, 2],
  '/stock/income-statements': [2, 2], '/stock/cash-flows': [2, 2], '/stock/balance-sheets': [2, 2],
  '/stock/daily-fund-flows': [2, 2], '/stock/margin-trades': [2, 2], '/stock/dt-details': [2, 2],
  '/report/stock-forecast-ratings': [4, 10], '/research/sentiment': [4, 10],
  '/stock/institutional-research': [2, 2],
  '/report/vector-search': [4, 10], '/announcements': [4, 10],
  '/stock-quote/realtime-merge': [3, 5], '/index-quote/realtime': [3, 5],
};

const resolve = (schema, seen = new Set()) => {
  if (!schema || typeof schema !== 'object') return {};
  let out = {};
  if (schema.$ref && !seen.has(schema.$ref)) {
    const nxt = new Set(seen).add(schema.$ref);
    const ref = schema.$ref.slice(2).split('/').reduce((v, k) => (v ? v[k] : null), api) || {};
    out = resolve(ref, nxt);
  }
  for (const it of schema.allOf ?? []) out = { ...out, ...resolve(it, seen) };
  return { ...out, ...schema };
};

const typeOf = (s) => {
  const r = resolve(s);
  if (r.type) return r.type === 'array' ? `${resolve(r.items).type ?? 'object'}[]` : r.type;
  if (r.properties) return 'object';
  return '—';
};
const descOf = (s) => String(resolve(s).description ?? '').replace(/\s+/g, ' ').trim();

const dataSchemaOf = (op) => {
  const root = resolve(op.responses?.['200']?.content?.['application/json']?.schema ?? {});
  const props = root.properties ?? {};
  if (props.data) {
    const d = resolve(props.data);
    return d.items ? resolve(d.items) : d;
  }
  return root;
};

/** 把要写的东西先算成数据，Markdown 与 HTML 共用同一份，避免两份文档字段不一致 */
const rows = PLAN.map(([method, path, decision, why]) => {
  const op = api.paths[path]?.[method.toLowerCase()] ?? {};
  const [lv, mult] = LEVEL[path] ?? ['?', 0];
  const bodySchema = resolve(op.requestBody?.content?.['application/json']?.schema ?? {});
  const requiredBody = bodySchema.required ?? [];
  const params = [
    ...(op.parameters ?? []).map((p) => ({
      name: p.name, required: Boolean(p.required), type: typeOf(p.schema ?? p), desc: descOf(p.schema ?? p), where: 'query',
    })),
    ...Object.entries(bodySchema.properties ?? {}).map(([k, v]) => ({
      name: k, required: requiredBody.includes(k), type: typeOf(v), desc: descOf(v), where: 'body',
    })),
  ];
  const d = dataSchemaOf(op);
  const fields = Object.entries(d.properties ?? {})
    .filter(([k]) => !['code', 'message', 'responseSchema'].includes(k))
    .map(([k, v]) => ({ name: k, type: typeOf(v), desc: descOf(v) || '—' }));
  const [sess, sessNote] = SESSION[path] ?? ['—', '—'];
  return { method, path, decision, why, level: lv, mult, params, fields, summary: op.summary ?? '—', sess, sessNote };
});

const planned = rows.filter((r) => r.decision !== '不接' && r.decision !== '待验');
const totalQuota = planned.reduce((a, r) => a + r.mult, 0);
/** 用户实际买的包：¥28.9 / 10000 次 = 0.00289 元/额度（另有过 ¥12.9/5000 的体验包，单价 0.00258） */
const UNIT = 28.9 / 10000;
const PACK = 10000;
const money = (mult) => (mult * UNIT).toFixed(4);
/** 一包 10000 次能点几次 */
const clicks = (q) => (q > 0 ? Math.floor(PACK / q) : 0);

/** 成本汇总：按「用到哪些决策」累加，全部由上面的 rows 算出来，不手填 */
const sumOf = (decisions) => rows.filter((r) => decisions.includes(r.decision)).reduce((a, r) => a + r.mult, 0);
const TIERS = [
  ['只跑必接', sumOf(['必接']), '估值/财务强度/同行排名/融资融券 + 研报预测 + 舆情 + 机构调研'],
  ['必接 + 已接', sumOf(['必接', '已接']), '再加上估值指标、资金流、股东户数、公告'],
  ['必接 + 已接 + 可选', sumOf(['必接', '已接', '可选']), '再加上三表、龙虎榜、全行业横截面'],
  ['连不接的也跑', sumOf(['必接', '已接', '可选', '待验', '不接']), '把实测确认拿不到数据的也打一遍（只为看清失败原因）'],
];
/**
 * 两个「看着可省、其实有讲究」的接口的取舍记录。
 *
 * 为什么单开一节而不是写进 PLAN 的理由列：理由列只放得下一句话，而这两条的判断
 * 取决于「基率 / 边际成本 / 字段结构是否可替代」，删掉会让人下次又重问一遍。
 */
const DECISIONS = [
  {
    path: '/stock/special-notices',
    title: '留着，但改用途：从「评级项」降为「一票否决门 + 摘帽线索」',
    lines: [
      '基率确实低：全市场每年新增风险警示 30~40 家，占比不到 1%，挑有盈利的中大盘更碰不着 —— 这个直觉是对的。',
      '但边际成本不一样：它支持 `stockCodes` 数组批量，**一次调用就能覆盖整个自选股**，价格是 1 次调用 1 个额度（¥0.0026），'
        + '在「只跑必接」的 34 次里占 2.9%。花钱的单位是「次/整个自选股」，不是「次/只」。',
      '不可替代的是字段结构：`stStatus` 是枚举整数（1 正常 / 2 ST / 3 *ST / 4 PT / 6 退市整理 / 7 不适用），'
        + '`listStatus` 里有 `7 撤销特别处理`，还有 `stCancelAnnounceDate`。公告接口只给标题文本，'
        + '而「撤销退市风险警示」（利好）与「被实施退市风险警示」（利空）在字符串层面几乎一样，靠关键词匹配会把方向做反。',
      '所以定位改成：① 一票否决门 —— 命中才写进事实表，没命中就一行「无特别处理」；② 近 90 天摘帽当正向事件线索，不当风险项。',
      '若仍决定去掉：把上面 PLAN 里的决策改成「可选」即不跑，省 1 个额度，代码不用动。',
    ],
  },
  {
    path: '/stock/holder-cnt',
    title: '有用，但现在只用了 15 个字段里的 1 个',
    lines: [
      '它反映的是**筹码在集中还是分散**：户数减少 = 每户平均拿得更多（有人在不计价格地收）；户数增加 = 散户在接。',
      '三个限制必须一起说，否则这个数会被误读：① **落后指标** —— 随定期报告披露，拿到的最多是 3 个月前的持仓结构，'
        + '等它出来行情往往已经走完；② 户数没有绝对标准，61 万户和 2 万户的票不能横向比，只能和自己历史比；'
        + '③ 送转除权、限售解禁、指数调入调出、可转债转股都会让户数跳变，那不是真实的筹码变化。',
      '所以只能配股价位置读：低位户数↓ = 吸筹；高位户数↑ = 派发。单独一个「户数减少」不能买。',
      '升级方案（下一版做）：`户均持股股数 = sharesFloat ÷ floatShareHolderCount`。分子是股数，不被股价影响，跨期可比；'
        + '再叠加同期涨跌幅，能分出四种情况 —— 户数↓且股价↓ = 低位吸筹（最值得看）；户数↓且股价↑ = 筹码锁定；'
        + '户数↑且股价↑ = 散户接盘（警惕）；户数↑且股价↓ = 套牢盘在扩大。`sharesFloat` 取自 `stock/basic-info`。',
      '剩下 14 个字段暂不接：`legalPersonHolder` 写的是「法人股东（股）」、`executiveHolderRatio` 是百分比、'
        + '`stateHolder` 是户数，单位口径混着来，且一次真实返回里这些字段是否真有值**未实测**。',
    ],
  },
];

/** 单只票「全档 + 新闻 + 营业部明细」这类加项的边际成本 */
const EXTRAS = [
  ['机构调研 stock/institutional-research', 2, '已算进「必接」—— 唯一能看管理层原话的接口'],
  ['龙虎榜营业部明细 stock/dt-broker-det', 2, '可选，但实测有空营业部名与买卖金额混填，质量待查'],
];

// ---------------- Markdown ----------------
const md = [];
md.push('# 接口明细：行情台要接的每一个接口（路径 / 方法 / 参数 / 返回字段 / 价格）', '');
md.push('生成时间：2026-10-21 21:45。**字段名与中文解释全部出自官方 `openapi.json`**，不是我抄的：');
md.push('`npm pack @investoday/investoday-api` → `package/data/openapi.json`；等级与倍率出自文档索引（openapi 不含计价）。');
md.push('重新生成：`node tools/gen-api-spec.mjs <openapi.json> docs/接口明细-今日投资.md docs/接口明细-今日投资.html`', '');
md.push('价格口径：一次调用扣 `倍率` 次额度。按 ¥28.9 / 10000 次折算，1 次额度 ≈ 0.00289 元。');
md.push('**缓存**：同一只票 6 小时内重复点不重复扣。', '');
md.push('价格从哪儿来的（可核对）：');
md.push('1. **倍率**：文档索引里每个接口都标着 `API等级 L2(x2)` 这类字样，`(x2)` 就是该接口的倍率；');
md.push('2. **档位**：L1×1 / L2×2 / L3×5 / L4×10 / L5×10（定价页 §计费规则）；');
md.push('3. **单价**：¥28.9 包 10000 次 → 0.00289 元/次（本人已购）；早先的 ¥12.9 体验包 5000 次单价 0.00258，但每人限购一次。', '');
md.push('## 1. 总表', '');
md.push('| # | 接口 | 决策 | 等级 | 倍率 | 单次额度 | 单次约 ¥ | 取什么 |');
md.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
rows.forEach((r, i) => {
  md.push(`| ${i + 1} | \`${r.method} ${r.path}\` | ${r.decision} | L${r.level} | ×${r.mult} | ${r.mult} | ${money(r.mult)} | ${r.why} |`);
});
md.push('');
md.push(`「必接 + 已接 + 可选」全跑一次 = **${totalQuota} 次额度**（约 ¥${(totalQuota * UNIT).toFixed(3)}）；`
  + `去掉「可选」的三表与龙虎榜与全行业横截面是 **${TIERS[1][1]}** 次，只跑必接是 **${TIERS[0][1]}** 次。`, '');

md.push('## 2. 逐个接口明细', '');
for (const r of rows) {
  md.push(`### \`${r.method} ${r.path}\``, '');
  md.push(`- 名字：${r.summary}`);
  md.push(`- 决策：**${r.decision}** —— ${r.why}`);
  md.push(`- 价格：L${r.level} ×${r.mult}，一次 ${r.mult} 次额度（约 ¥${money(r.mult)}）`);
  if (r.params.length) {
    md.push('- 参数：');
    for (const p of r.params) {
      md.push(`  - ${p.where === 'body' ? '`body.`' : ''}\`${p.name}\`${p.required ? '（必填）' : ''} ${p.type}${p.desc ? '：' + p.desc : ''}`);
    }
  }
  md.push(`- 返回字段（${r.fields.length} 个）：`, '');
  md.push('| 字段 | 类型 | 含义 |', '| --- | --- | --- |');
  for (const f of r.fields) md.push(`| \`${f.name}\` | ${f.type} | ${f.desc} |`);
  md.push('');
}
md.push('## 3. 成本：从「只跑必接」到「全都跑一遍」', '');
md.push('| 组合 | 额度/次点击 | 每次约 ¥ | 10000 次包可点 | 说明 |');
md.push('| --- | --- | --- | --- | --- |');
for (const [label, q, note] of TIERS) {
  md.push(`| ${label} | **${q}** | ¥${(q * UNIT).toFixed(3)} | ${clicks(q)} 次 | ${note} |`);
}
md.push('');
md.push('单只票再加两样（边际成本）：', '');
md.push('| 加项 | 额度 | 为什么 |', '| --- | --- | --- |');
for (const [label, q, why] of EXTRAS) md.push(`| ${label} | +${q} | ${why} |`);
md.push('');
md.push('换算口径：¥28.9 / 10000 次 = 0.00289 元/额度。一天看 3 只票的话，'
  + `「必接+已接+可选」(${TIERS[2][1]} 次/只 × 3 只 = ${TIERS[2][1] * 3} 次/天) 能撑 ${Math.floor(clicks(TIERS[2][1]) / 3)} 个交易日。`, '');

md.push('## 4. 盘中能不能分析：能，但要分清「此刻」和「昨天收盘」', '');
md.push('**今日投资这一整套里，没有一个是盘中实时的。** 唯一的实时接口 `index-quote/realtime` 是给指数用的，'
  + '个股实时本站已有更快更细的；`stock-quote/realtime-merge` 在本账号根本不存在（`code:40001 无效的接口`）。');
md.push('实测依据（同一天取两次）：2026-10-21 **16:37** 取「估值指标」与「日资金流向」，最新一条都是 **2026-10-20**；');
md.push('**17:35** 再取，最新一条已是 **2026-10-21**（`pe` 56.3216，与腾讯当时 TTM 一致）。');
md.push('所以不是「永远 T-1」，而是**当日收盘后由批处理入库**，入库时点在 16:37 之后、17:35 之前。', '');
md.push('| 时效 | 含义 | 接口 |');
md.push('| --- | --- | --- |');
for (const tag of ['实时', '盘后', 'T-1', '季度', '事件', '低频']) {
  // 「不接」的路径不进这张矩阵：矩阵回答的是「接进来的这些，盘中各是什么时效」
  const list = rows.filter((r) => r.sess === tag && r.decision !== '不接').map((r) => `\`${r.path}\``);
  if (!list.length) continue;
  const meaning = {
    实时: '盘中每秒在变（本站已有，不需要它）',
    盘后: '当日收盘后入库（约 17 点后）；**盘中拿到的仍是上一个交易日**',
    'T-1': '交易所次日披露，或比盘后接口再慢一天',
    季度: '随财报，与盘中无关',
    事件: '研报/公告发布后才新增',
    低频: '上市即固定',
  }[tag];
  md.push(`| ${tag} | ${meaning} | ${list.join(' ')} |`);
}
md.push('');
md.push('**所以盘中的正确用法是分三层**：');
md.push('1. **此刻的价格/位置/形态** → 本站自己的腾讯+东财，秒级，不花钱；');
md.push('2. **昨天的估值与资金** → 今日投资，但要把 PE/PB 用 `现价 ÷ 昨收` 折算成「此刻」的；');
md.push('   PE 的分母是每股收益，一天之内不变，所以这条折算是线性的、可直接算 —— 我们核对口径时就是这么算的（它 58.722 × 42.00/43.79 = 腾讯的 56.32）。');
md.push('3. **财报与机构观点** → 与盘中无关，什么时候取都一样。');
md.push('');
md.push('**一个必须防的坑**：6 小时缓存是按「日期」而不是按「报价」缓存的。盘中缓存命中的是昨天的 PE，'
  + '如果直接显示，用户会以为那是此刻的估值。所以缓存只能缓存「原始事实」，折算必须发生在渲染那一刻。');
md.push('');
md.push('另一个坑来自本站：盘中最后那根 K 线还没走完（`partialDay`），形态命中与量比会失真，'
  + '现有事实表已经有这个标记；盘中出的结论要连同这个标记一起给，不能当成收盘结论。', '');
md.push('**已实测确认的部分**：16:37 取是 10-20、17:35 取是 10-21，所以「盘后入库」这条已经坐实；'
  + '但盘中 9:30~15:00 具体表现仍未单点实测。', '');

md.push('## 5. 计价规则（它自己的口径）', '');
md.push('| 等级 | 倍率 | 本方案用了几个 |', '| --- | --- | --- |');
for (const [lv, mult] of [[1, 1], [2, 2], [3, 5], [4, 10], [5, 10]]) {
  const n = rows.filter((r) => r.level === lv).length;
  md.push(`| L${lv} | ×${mult} | ${n} |`);
}
md.push('');
md.push('- 额度按「次」计，不按返回条数计：一个接口一次返回 500 行和 1 行，价格一样。');
md.push('- 失败调用是否扣额度：**未验证**（额度耗尽时全是 400，没有对照实验）。');
md.push('- 同一只票重复调用不减免，只有本插件的 6 小时缓存能省。');
md.push('');

md.push('## 6. 两个接口的取舍', '');
for (const d of DECISIONS) {
  md.push(`### \`${d.path}\` —— ${d.title}`, '');
  for (const line of d.lines) md.push(`- ${line}`);
  md.push('');
}

fs.writeFileSync(process.argv[3] ?? 'docs/接口明细-今日投资.md', md.join('\n'), 'utf8');

// ---------------- HTML ----------------
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const badge = (d) => {
  const tone = d === '必接' ? 'ok' : d === '已接' ? 'done' : d === '可选' ? 'opt' : d === '待验' ? 'warn' : 'off';
  return `<span class="b ${tone}">${esc(d)}</span>`;
};

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>接口明细 · 今日投资 → 行情台</title>
<style>
  :root{--bg:#fbfbfa;--fg:#1c1c1a;--dim:#6b6b66;--line:#e3e3df;--card:#fff;--ok:#1a7f4b;--warn:#a15c00;--off:#8a8a86;--acc:#2563eb}
  @media (prefers-color-scheme:dark){:root{--bg:#141413;--fg:#ececea;--dim:#9a9a95;--line:#2c2c2a;--card:#1c1c1a;--ok:#4ade80;--warn:#fbbf24;--off:#8a8a86;--acc:#7aa2ff}}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.65 -apple-system,"Segoe UI",system-ui,"Microsoft YaHei",sans-serif}
  .wrap{max-width:1180px;margin:0 auto;padding:28px 20px 80px}
  h1{font-size:20px;margin:0 0 6px}
  .meta{color:var(--dim);font-size:12px;margin-bottom:18px}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin:14px 0 22px}
  .kpi{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 12px}
  .kpi b{display:block;font-size:19px;line-height:1.3}
  .kpi span{color:var(--dim);font-size:11px}
  table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:10px;overflow:hidden}
  th,td{text-align:left;padding:7px 10px;border-bottom:1px solid var(--line);vertical-align:top}
  th{font-size:11px;color:var(--dim);font-weight:600;background:color-mix(in srgb,var(--card) 80%,var(--line))}
  tr:last-child td{border-bottom:0}
  td.num,th.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
  code{font-family:ui-monospace,Consolas,monospace;font-size:12.5px}
  .b{display:inline-block;padding:0 6px;border-radius:4px;font-size:11px;border:1px solid currentColor;white-space:nowrap}
  .b.ok{color:var(--ok)}.b.done{color:var(--acc)}.b.opt{color:var(--dim)}.b.warn{color:var(--warn)}.b.off{color:var(--off);opacity:.8}
  details{background:var(--card);border:1px solid var(--line);border-radius:10px;margin:10px 0;overflow:hidden}
  details>summary{cursor:pointer;padding:10px 12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;list-style:none}
  details>summary::-webkit-details-marker{display:none}
  details>summary .p{font-family:ui-monospace,Consolas,monospace;font-size:12.5px}
  details>summary .t{margin-left:auto;color:var(--dim);font-size:12px;white-space:nowrap}
  .body{border-top:1px solid var(--line);padding:10px 12px}
  .row{display:flex;gap:8px;font-size:12px;color:var(--dim);margin-bottom:8px;flex-wrap:wrap}
  .flds{display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:2px 16px;max-height:420px;overflow:auto;padding-right:6px}
  .f{display:flex;gap:8px;border-bottom:1px dotted var(--line);padding:3px 0;font-size:12.5px}
  .f code{color:var(--acc);min-width:120px;flex:none}
  .f span{color:var(--dim)}
  .note{font-size:12px;color:var(--dim);margin-top:10px}
  input[type=search]{width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg);margin:6px 0 14px}
</style></head><body><div class="wrap">
<h1>接口明细 · 今日投资 → 行情台</h1>
<div class="meta">字段名与中文解释全部来自官方 <code>openapi.json</code>（<code>@investoday/investoday-api@1.9.66</code>）；等级与倍率来自文档索引。<br>
价格按 ¥28.9 / 10000 次折算，1 次额度 ≈ ¥0.00289；同一只票 6 小时内重复点不重复扣。</div>
<div class="grid">
  <div class="kpi"><b>${rows.length}</b><span>候选接口</span></div>
  <div class="kpi"><b>${totalQuota}</b><span>全跑一次额度</span></div>
  <div class="kpi"><b>¥${(totalQuota * UNIT).toFixed(3)}</b><span>全跑一次成本</span></div>
  <div class="kpi"><b>${Math.floor(PACK / totalQuota)}</b><span>10000 次包可点次数</span></div>
</div>
<input type="search" id="q" placeholder="筛接口或字段，例如 排名 / margin / 增速">
<table id="tot"><thead><tr><th>接口</th><th>决策</th><th class="num">等级</th><th class="num">倍率</th><th class="num">额度</th><th class="num">¥/次</th><th>取什么</th></tr></thead><tbody>
${rows.map((r) => `<!-- ${esc(r.path)} -->
<tr><td><code>${esc(r.method)} ${esc(r.path)}</code></td><td>${badge(r.decision)}</td><td class="num">L${r.level}</td><td class="num">×${r.mult}</td><td class="num">${r.mult}</td><td class="num">${money(r.mult)}</td><td>${esc(r.why)}</td></tr>`).join('\n')}
</tbody></table>
<div class="note">「必接 + 已接 + 可选」= ${totalQuota} 次/点击（¥${(totalQuota * UNIT).toFixed(3)}）；去掉可选的三表与龙虎榜与全行业横截面是 ${TIERS[1][1]} 次，只跑必接是 ${TIERS[0][1]} 次。</div>
<h2 style="font-size:16px;margin:26px 0 8px">成本：从「只跑必接」到「全都跑一遍」</h2>
<table><thead><tr><th>组合</th><th class="num">额度/次</th><th class="num">每次约 ¥</th><th class="num">10000 次包可点</th><th>说明</th></tr></thead><tbody>
${TIERS.map(([label, q, note]) => `<tr><td><b>${esc(label)}</b></td><td class="num">${q}</td><td class="num">¥${(q * UNIT).toFixed(3)}</td><td class="num">${clicks(q)}</td><td>${esc(note)}</td></tr>`).join('')}
</tbody></table>
<div class="note">加项：${EXTRAS.map(([l, q]) => `${esc(l)} +${q}`).join('；')}。</div>
<h2 style="font-size:16px;margin:26px 0 8px">盘中能不能分析</h2>
<div class="note" style="margin:0 0 10px">今日投资这一整套里，除了我们决定不接的两个 ×5 实时行情接口，<b>没有一个是盘中实时的</b>。
实测（同一天两次）：16:37 取估值与资金流，最新一条都是 2026-10-20；17:35 再取，已是 2026-10-21。
所以不是「永远昨天」，而是<b>当日收盘后由批处理入库</b>，入库时点在 16:37 之后、17:35 之前 —— 盘中拿到的仍是上一个交易日。</div>
<table><thead><tr><th>时效</th><th>含义</th><th>接口</th></tr></thead><tbody>
${['实时', '盘后', 'T-1', '季度', '事件', '低频'].map((tag) => {
  const list = rows.filter((r) => r.sess === tag && r.decision !== '不接');
  if (!list.length) return '';
  const meaning = { 实时: '盘中每秒在变（本站已有）', 盘后: '当日收盘后入库（约 17 点后）；盘中拿到的仍是上一个交易日', 'T-1': '交易所次日披露，或比盘后接口再慢一天', 季度: '随财报，与盘中无关', 事件: '研报/公告发布后新增', 低频: '上市即固定' }[tag];
  return `<tr><td><b>${tag}</b></td><td>${esc(meaning)}</td><td>${list.map((r) => `<code>${esc(r.path)}</code>`).join(' ')}</td></tr>`;
}).join('')}
</tbody></table>
<div class="note">盘中分三层：① 此刻的价格/位置/形态用本站（秒级、免费）；② 昨天的估值与资金用今日投资，但要按 <code>现价 ÷ 昨收</code> 折算成此刻的（PE 分母是 EPS，一天内不变，折算线性）；③ 财报与机构观点与盘中无关。<br>
坑：6 小时缓存按日期缓存的是「昨天的事实」，折算必须发生在渲染那一刻；本站的 <code>partialDay</code>（盘中最后一根 K 线没走完）也要一起带上，否则形态与量比会失真。</div>
<h2 style="font-size:16px;margin:26px 0 8px">两个接口的取舍</h2>
${DECISIONS.map((d) => `<details><summary><code class="p">${esc(d.path)}</code><span class="t">${esc(d.title)}</span></summary>
<div class="body"><ul style="margin:0;padding-left:18px">${d.lines.map((l) => `<li style="margin-bottom:6px">${esc(l).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')}</li>`).join('')}</ul></div></details>`).join('\n')}
<h2 style="font-size:16px;margin:26px 0 8px">逐个接口：参数与返回字段</h2>
${rows.map((r) => `<details>
<summary><code class="p">${esc(r.method)} ${esc(r.path)}</code>${badge(r.decision)}<span class="t">L${r.level} ×${r.mult} · ${r.fields.length} 字段</span></summary>
<div class="body">
<div class="row"><span>${esc(r.summary)}</span>·<span>${esc(r.why)}</span>·<span>约 ¥${money(r.mult)}/次</span></div>
${r.params.length ? `<div style="font-size:12px;margin-bottom:8px"><b>参数</b>：${r.params.map((p) => `<code>${p.where === 'body' ? 'body.' : ''}${esc(p.name)}</code>${p.required ? '*' : ''} ${esc(p.type)}${p.desc ? ' — ' + esc(p.desc) : ''}`).join('；')}</div>` : ''}
<div class="flds">${r.fields.map((f) => `<div class="f"><code>${esc(f.name)}</code><span>${esc(f.desc)}</span></div>`).join('')}</div>
</div></details>`).join('\n')}
<div class="note">倍率：L1×1 / L2×2 / L3×5 / L4×10 / L5×10。额度按「次」计，不按返回行数计。<br>
失败调用是否扣额度未验证；同一只票重复调用不减免，只有插件的 6 小时缓存能省。</div>
</div>
<script>
  const q = document.getElementById('q');
  q.addEventListener('input', () => {
    const v = q.value.trim().toLowerCase();
    for (const tr of document.querySelectorAll('#tot tbody tr')) {
      tr.style.display = !v || tr.textContent.toLowerCase().includes(v) ? '' : 'none';
    }
    for (const d of document.querySelectorAll('details')) {
      const hit = !v || d.textContent.toLowerCase().includes(v);
      d.style.display = hit ? '' : 'none';
      // 搜索命中的直接展开，省得再点一次
      if (hit && v) d.open = true;
    }
  });
</script>
</body></html>`;

fs.writeFileSync(process.argv[4] ?? 'docs/接口明细-今日投资.html', html, 'utf8');
console.log(`已写出：${rows.length} 个接口，${totalQuota} 次/点击`);
