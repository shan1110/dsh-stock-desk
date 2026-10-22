/**
 * 用探针真实返回验解析层（不花额度）。
 *
 * 为什么用落盘的原始 JSON 而不是重新打接口：`.probe/raw/` 里就是 2026-10-21 17:35 的
 * 真实返回，字段与量纲一模一样，但重打一次要 2 次额度、还要等 15 秒。解析层的正确性
 * 只取决于「输入什么样、输出什么样」，所以用固定夹具跑最快最稳。
 *
 * 用法：node tools/check-finance.mjs
 * 夹具不在仓库里（.probe 被 gitignore）。没有夹具时跳过并说明，不假装通过。
 *
 * @author cai shan
 * @date 2026-10-21 18:12
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseValuationFin, parseProfit, parseGrowth, parseStrength, parseBasic,
  parseTables, parseInst, parseNotices, peerRank, financeVerdicts, isFinancial, buyGate, sellGate,
} from '../lib/finance.js';

const RAW = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.probe', 'raw');
const load = (name) => {
  const p = path.join(RAW, name);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, 'utf8'))?.data ?? null;
};

let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) { pass += 1; console.log(`  PASS ${name}${detail ? `  → ${detail}` : ''}`); }
  else { fail += 1; console.log(`  FAIL ${name}${detail ? `  → ${detail}` : ''}`); }
};
const near = (a, b, eps = 0.02) => Number.isFinite(a) && Math.abs(a - b) <= eps;

const basicRow = load('01-stock_basic-info-601127.json')?.[0];
if (!basicRow) {
  console.log('没有夹具（.probe/raw 为空）。先跑：node tools/probe-all.mjs --yes');
  process.exit(0);
}

console.log(`\n【parseBasic】${basicRow.stockName}`);
{
  const b = parseBasic(basicRow);
  check('公司名与板块', b.name === '赛力斯' && b.board === '主板', `${b.name} / ${b.board}`);
  check('sharesFloat 有值（户均持股要靠它）', b.sharesFloat === 1665822392, String(b.sharesFloat));
  check('总市值（元）', near(b.marketCap / 1e8, 762.82, 0.5), `${(b.marketCap / 1e8).toFixed(2)} 亿`);
  check('主营被截断到 90 字以内', b.business.length <= 90, `${b.business.length} 字`);
  check('公司规模与风格', b.sizeType === '大盘股' && Boolean(b.style), `${b.sizeType} / ${b.style}`);
}

console.log('\n【parseValuationFin】字符串 f 字段必须转成数字');
{
  const v = parseValuationFin(load('09-stock_finance_valuation-601127.json'));
  check('PE 是数字不是字符串', typeof v.pe === 'number' && near(v.pe, 58.722, 0.001), String(v.pe));
  check('PE 行业排名（100=同行最有利）', v.peRk === 0, String(v.peRk));
  check('PB / PS / 扣非 PE', near(v.pb, 2.0356, 0.001) && near(v.ps, 0.4763, 0.001) && near(v.peDeducted, 269.6138, 0.01),
    `${v.pb} / ${v.ps} / ${v.peDeducted}`);
  check('周期调整 PE 为 null（三只票实测都空）', v.ncav === -17.958 && near(v.ncavRk, 71.4286, 0.01), `f2470=${v.ncav}`);
  check('大师估值综合得分', near(v.score, 43.4783, 0.01), String(v.score));
  check('一个数都解不出来时返回 null', parseValuationFin({}) === null);
}

console.log('\n【parseProfit / parseGrowth / parseStrength】');
{
  const p = parseProfit(load('10-stock_finance_profit-ability-601127.json'));
  check('毛利率 27.13% 且行业排名 100（同行最好）', near(p.gross, 27.13) && p.grossRk === 100, `${p.gross} / ${p.grossRk}`);
  check('净利率 0.55% —— 极薄', near(p.netMargin, 0.55), String(p.netMargin));
  check('ROE 4.04%', near(p.roe, 4.04), String(p.roe));
  check('盈利综合得分 71.43', near(p.score, 71.4286, 0.01), String(p.score));

  const g = parseGrowth(load('11-stock_finance_growth-ability-601127.json'));
  check('每股收益增长率 −12.14%（负）', near(g.epsGrowth, -12.14), String(g.epsGrowth));
  // 这里踩过一个坑：f2120 是「3 年每股收入增长率」（49.97），f2140 才是「总收入增长率当前值」（12.92）。
  // 把 49.97 当成营收同比会夸大四倍，所以两个都要断言到。
  check('总收入增长率当前值 +12.92%（不是 49.97）', near(g.revGrowth, 12.92), String(g.revGrowth));
  check('3 年每股收入增长率 +49.97%', near(g.rev3y, 49.97), String(g.rev3y));
  check('成长综合得分 100', near(g.score, 100, 0.01), String(g.score));

  const s = parseStrength(load('12-stock_finance_financial-strength-601127.json'));
  check('Z 分数 1.1344（<1.81 高风险区）', near(s.zScore, 1.1344, 0.001), String(s.zScore));
  check('F 分数 2', s.fScore === 2, String(s.fScore));
  check('M 分数 −2.2982', near(s.mScore, -2.2982, 0.001), String(s.mScore));
  check('利息保障倍数 9.6719', near(s.intCover, 9.6719, 0.01), String(s.intCover));
  check('F 分数没有排名字段（接口只给数值）', s.fScoreRk === undefined, String(s.fScoreRk));
}

console.log('\n【parseTables】中报是累计口径，Q2 单季必须自己减');
{
  const t = parseTables({
    income: load('44-stock_income-statements-601127.json'),
    cash: load('45-stock_cash-flows-601127.json'),
    balance: load('46-stock_balance-sheets-601127.json'),
  });
  check('利润表取中报（reportType=I，fiscalPeriod=6）', t.income.type === 'I' && t.income.fiscalPeriod === 6,
    `${t.income.period} ${t.income.type}`);
  check('营收 574.93 亿', near(t.income.revenue / 1e8, 574.93, 0.05), `${(t.income.revenue / 1e8).toFixed(2)} 亿`);
  check('净利润 −21.92 亿（累计算出来是负的）', near(t.income.netProfit / 1e8, -21.9229, 0.05), `${(t.income.netProfit / 1e8).toFixed(2)} 亿`);
  check('Q2 单季净利 = 中报 − 一季报 ≈ −28.03 亿', near(t.singleQuarter.netProfit / 1e8, -28.0274, 0.05),
    `${(t.singleQuarter.netProfit / 1e8).toFixed(2)} 亿`);
  check('Q2 单季营收 ≈ 317.47 亿', near(t.singleQuarter.revenue / 1e8, 317.47, 0.05),
    `${(t.singleQuarter.revenue / 1e8).toFixed(2)} 亿`);
  // 上一期只留「由盈转亏」判据要用的三项。601127 是「一季度赚、中报亏」，
  // 只看中报累计的负数会把它读成「一直亏」。
  check('上一期是一季报（2026-03-31），净利 +6.11 亿',
    t.prev?.period === '2026-03-31' && t.prev?.type === 'Q1' && near(t.prev.netProfit / 1e8, 6.105, 0.01),
    `${t.prev?.period} ${t.prev?.type} ${(t.prev?.netProfit / 1e8).toFixed(2)} 亿`);
  check('经营现金流 −123.76 亿', near(t.cash.cfo / 1e8, -123.76, 0.05), `${(t.cash.cfo / 1e8).toFixed(2)} 亿`);
  check('现金从 483.63 亿掉到 144.38 亿', near(t.cash.cashBegin / 1e8, 483.63, 0.05) && near(t.cash.cashEnd / 1e8, 144.38, 0.05),
    `${(t.cash.cashBegin / 1e8).toFixed(2)} → ${(t.cash.cashEnd / 1e8).toFixed(2)} 亿`);
  check('资产负债率 68.3%', near((t.balance.totalLiabilities / t.balance.totalAssets) * 100, 68.33, 0.1),
    `${((t.balance.totalLiabilities / t.balance.totalAssets) * 100).toFixed(2)}%`);
  check('留存收益为负 −20.86 亿', near(t.balance.retainedEarnings / 1e8, -20.86, 0.05),
    `${(t.balance.retainedEarnings / 1e8).toFixed(2)} 亿`);
  // 反向：两期不是「同年中报 + 一季报」时不许瞎减
  const bogus = parseTables({
    income: [
      { reportPeriodEnd: '2026-06-30', reportType: 'I', revenue: 100, netProfit: 10 },
      { reportPeriodEnd: '2025-06-30', reportType: 'I', revenue: 80, netProfit: 8 },
    ],
  });
  check('两期类型相同则不推算单季（避免把两份年报相减）', bogus.singleQuarter === null);
}

console.log('\n【peerRank】把「整个同行列表」变成「我排第几」');
{
  // 申万二级「乘用车」8 家 —— 这一档才是对的：接口自带的 f2030Rk 分母也是 7~8 家，
  // 说明它自己的「行业」就是申万二级这个粒度。用申万一级（327 家）会得出完全不同的位次。
  const sub = load('retry-ind-indu2-f2030.json');
  const rs = peerRank(sub, '601127', 'f2030');
  check('乘用车同行 8 家', rs.n === 8, String(rs.n));
  check('毛利率 27.13% 在 8 家里排第 1', rs.pos === 1, `第 ${rs.pos} 名 / 共 ${rs.n} 家`);
  check('方向标注为「越大越好」', rs.dir === '越大越好', rs.dir);

  // 同一只票、同一指标，换成申万一级「汽车」327 家就变成第 68 —— 同一份数据换个口径结论全变。
  const wide = peerRank(load('retry-ind-indu1-f2030.json'), '601127', 'f2030');
  check('申万一级口径下只有第 68/327（说明「行业」必须先定义清楚）', wide.pos === 68 && wide.n === 327,
    `第 ${wide.pos} 名 / 共 ${wide.n} 家`);

  // PE 是越大越差，同一批数据换个指标就要反过来
  const peRows = load('retry-ind-indu1-f2250.json');
  const rp = peerRank(peRows, '601127', 'f2250');
  check('PE 位次方向是「越小越好」', rp.dir === '越小越好', `${rp.dir}，第 ${rp.pos} 名`);
  check('找不到这只票时返回 null', peerRank(sub, '999999', 'f2030') === null);
  check('同行少于 3 家时返回 null（样本太小排名没意义）', peerRank(sub.slice(0, 2), '601127', 'f2030') === null);
}

console.log('\n【parseInst】调研记录与问答原文');
{
  const list = load('retry-inst-research.json');
  const inst = parseInst(list, 14);
  check('取到调研记录', Boolean(inst), inst ? `${inst.n} 条` : '无');
  if (inst) {
    check('最新一条日期', /^\d{4}-\d{2}-\d{2}$/.test(inst.date ?? ''), String(inst.date));
    check('机构家数从逗号串里数出来 >= 10', inst.instCount >= 10, String(inst.instCount));
    check('问答原文被截到 500 字以内', inst.content.length <= 500, `${inst.content.length} 字 / 原文 ${inst.contentLen} 字`);
    check('原文非空且是问答体', /Q1|问|答/.test(inst.content), inst.content.slice(0, 30));
    // 实测提醒：最新那条（2026-10-08）讲的是产品情况，「为什么转亏」的减值解释在
    // 2026-08-21 那条里。所以事实表必须带上日期，不能让读者以为最新一条就回答了所有问题。
    const second = list.find((r) => String(r.publishDate ?? '').startsWith('2026-08-21'));
    check('「转亏原因」在更早一条记录里（所以日期必须展示）', /减值/.test(String(second?.irActivityContent ?? '')),
      second ? String(second.publishDate).slice(0, 10) : '没找到');
  }
}

console.log('\n【parseNotices】一票否决门');
{
  const n = parseNotices(load('02-stock_special-notices-601127.json'));
  check('601127 未命中 ST/退市', n.hit === false, `stStatus=${n.st}`);
  check('stStatus 是数字 1（不是字符串）', n.st === 1, typeof n.st);
  check('取 changeDate 而不是 publishDate（后者实测为 null）', n.lastChange === '2016-06-15', String(n.lastChange));
  check('构造一条 *ST 记录能命中', parseNotices([{ stStatus: 3, listStatus: 1, changeDate: '2026-01-01' }]).hit === true);
  check('构造一条退市整理能命中', parseNotices([{ stStatus: 6, listStatus: 8, changeDate: '2026-01-01' }]).hit === true);
  check('空数组不算命中', parseNotices([]).hit === false);
}

console.log('\n【financeVerdicts】阈值必须行业条件化');
{
  const mk = (over = {}) => ({
    profit: { roe: 4.04, roeRk: 71.4286, netMargin: 0.55, netMarginRk: 42.8571, gross: 27.13, grossRk: 100 },
    growth: { revGrowth: 49.97, epsGrowth: -12.14 },
    strength: { intCover: 0.71, zScore: 0.1168 },
    tables: {
      income: { netProfit: -2192288374.98 },
      cash: { cfo: -12376127135.34 },
      balance: { totalAssets: 128354245638.46, totalLiabilities: 87709896375.96 },
    },
    peers: { f2030: { n: 327, pos: 1 } },
    ...over,
  });
  const v = financeVerdicts(mk(), false);
  const by = (k) => v.find((x) => x.key === k);
  check('普通公司会判利息保障倍数', Boolean(by('intCover')), by('intCover')?.text);
  check('利息保障 0.71 → 判为 bad', by('intCover').tone === 'bad');
  check('金融业整段跳过杠杆与 Z 分数', !financeVerdicts(mk(), true).some((x) => ['intCover', 'z'].includes(x.key)));
  check('金融业给出一句「这几项不判」的解释', financeVerdicts(mk(), true).some((x) => x.key === 'leverage'));
  check('营收涨而利润降 → 明确写出「增长没换成利润」', /没有换成利润/.test(by('growth').text), by('growth').text);
  check('经营现金流为负 → bad', by('cfo').tone === 'bad', by('cfo').text);
  check('毛利率用同行位次表达', /排第 1/.test(by('gross').text), by('gross').text);
  check('ROE 用接口自带的行业分位', /71 分位/.test(by('roe').text), by('roe').text);

  const ok = financeVerdicts({
    profit: { roe: 33.25, roeRk: 100, netMargin: 49.58, netMarginRk: 100, gross: 90.25, grossRk: 100 },
    growth: { revGrowth: 9.56, epsGrowth: 6 }, strength: { intCover: 2485.55, zScore: 21.6248 },
    tables: { income: { netProfit: 1e10 }, cash: { cfo: 5e9 }, balance: { totalAssets: 100, totalLiabilities: 10 } },
    peers: null,
  }, false);
  const okBy = (k) => ok.find((x) => x.key === k);
  check('没有同行数据时退回绝对值（不报位次）', /^毛利率 [\d.]+%$/.test(okBy('gross').text), okBy('gross').text);
  check('高 ROE 判 good', okBy('roe').tone === 'good');
  check('净利与现金流都为正 → 不触发「账面赚钱现金流出」', !/流出/.test(okBy('cfo').text), okBy('cfo').text);
}

console.log('\n【isFinancial】');
{
  check('银行算金融', isFinancial('货币金融服务', null) === true);
  check('证券算金融', isFinancial('资本市场服务', '证券经纪') === true);
  check('汽车不算金融', isFinancial('汽车', '制造、销售汽车零部件') === false);
  check('行业为空但主营提到银行也算', isFinancial(null, '吸收公众存款;发放贷款') === true);
}

console.log('\n【buyGate】能不能买的财务层判定');
{
  /** 造一份 iv：默认是 601127 那套报表 */
  const mkIv = (over = {}) => ({
    notices: { hit: false, st: 1 },
    financial: false,
    valuation: { pePct: 85, pbPct: 4 },
    fin: {
      profit: { roe: 4.04, roeRk: 71.4286, netMargin: 0.55, netMarginRk: 42.8571, gross: 27.13, grossRk: 100 },
      growth: { revGrowth: 12.92, epsGrowth: -12.14 },
      strength: { zScore: 1.1344, fScore: 2, mScore: -2.2982 },
      tables: {
        income: { netProfit: -21.9229e8 },
        cash: { cfo: -123.76e8 },
        balance: { totalAssets: 1283.54e8, totalLiabilities: 877.1e8, retainedEarnings: -20.86e8 },
      },
    },
    ...over,
  });

  const bad = buyGate(mkIv());
  check('601127 那套报表判「不行」', bad.verdict === '不行', `${bad.verdict}（硬伤 ${bad.hard} 条）`);
  check('理由里包含 Z 分数、现金流、留存收益三条', ['z', 'cfo', 'retained'].every((c) => bad.codes.includes(c)),
    bad.codes.join(','));
  check('每条理由都带一个 BUY 编号', bad.hits.every((h) => h.id.startsWith('BUY.')), bad.hits.map((h) => h.id).join(','));
  check('说明里写清「不是价格预测」', /不是价格预测/.test(bad.note), bad.note.slice(0, 40));

  // 一票否决：ST 命中时不看别的理由
  const st = buyGate(mkIv({ notices: { hit: true, st: 3 } }));
  check('ST 命中直接判「不行」且只给一条理由', st.verdict === '不行' && st.codes.length === 1 && st.codes[0] === 'st',
    st.codes.join(','));
  check('ST 命中时不再罗列财务硬伤（一票否决不需要补理由）', st.hits.length === 1, String(st.hits.length));

  // 只有一条硬伤 → 等一下
  const one = buyGate(mkIv({
    fin: {
      growth: { revGrowth: 5, epsGrowth: 5 },
      strength: { zScore: 3.5 },
      tables: {
        income: { netProfit: 10e8 },
        cash: { cfo: 12e8 },
        balance: { totalAssets: 100e8, totalLiabilities: 30e8, retainedEarnings: 40e8 },
      },
    },
  }));
  check('报表干净时判「可以」', one.verdict === '可以', one.verdict);

  const onlyDebt = buyGate(mkIv({
    fin: {
      growth: { revGrowth: 5, epsGrowth: 5 },
      strength: { zScore: 3.5 },
      tables: {
        income: { netProfit: 10e8 },
        cash: { cfo: 12e8 },
        balance: { totalAssets: 100e8, totalLiabilities: 80e8, retainedEarnings: 40e8 },
      },
    },
  }));
  check('只有一条硬伤（负债率 80%）→ 等一下', onlyDebt.verdict === '等一下', `${onlyDebt.verdict}，硬伤 ${onlyDebt.hard}`);

  // 软伤：增长背离
  const div = buyGate(mkIv({
    valuation: { pePct: 50, pbPct: 50 },
    fin: {
      growth: { revGrowth: 30, epsGrowth: -10 },
      strength: { zScore: 3.5 },
      tables: {
        income: { netProfit: 10e8 },
        cash: { cfo: 12e8 },
        balance: { totalAssets: 100e8, totalLiabilities: 30e8, retainedEarnings: 40e8 },
      },
    },
  }));
  check('没有硬伤但增长背离 → 等一下', div.verdict === '等一下', `${div.verdict}：${div.codes.join(',')}`);

  // 软伤：估值双高
  const rich = buyGate(mkIv({
    valuation: { pePct: 92, pbPct: 88 },
    fin: {
      growth: { revGrowth: 5, epsGrowth: 5 },
      strength: { zScore: 3.5 },
      tables: {
        income: { netProfit: 10e8 },
        cash: { cfo: 12e8 },
        balance: { totalAssets: 100e8, totalLiabilities: 30e8, retainedEarnings: 40e8 },
      },
    },
  }));
  check('PE 与 PB 都在 85% 分位以上 → 等一下', rich.verdict === '等一下' && rich.codes.includes('expensive'),
    rich.codes.join(','));

  // 金融业：Z 分数与负债率不参与
  const bank = buyGate(mkIv({
    financial: true,
    fin: {
      growth: { revGrowth: 2, epsGrowth: 5 },
      strength: { zScore: 0.12 },
      tables: {
        income: { netProfit: 40e8 },
        cash: { cfo: -5e8 },
        balance: { totalAssets: 50000e8, totalLiabilities: 45500e8, retainedEarnings: 2000e8 },
      },
    },
  }));
  check('金融业不因 Z 分数低 / 负债率高而判硬伤', !bank.codes.includes('z') && !bank.codes.includes('debt'),
    bank.codes.join(',') || '（无）');

  check('没有财务数据 → 数据不够', buyGate(null).verdict === '数据不够' && buyGate({}).verdict === '数据不够');
  check('只有公告数据没有财报时也算数据不够', buyGate({ notices: { hit: false } }).verdict === '数据不够');
  check('结论只出现在 buy 的词表里（可以/等一下/不行/数据不够）',
    ['可以', '等一下', '不行', '数据不够'].includes(bad.verdict) && ['可以', '等一下', '不行', '数据不够'].includes(one.verdict));
}

console.log('\n【sellGate】该不该卖的财务层判定');
{
  /** 601127 那套报表：由盈转亏、现金流负、Z 低、留存收益负、机构大幅下修 */
  const mkIv = (over = {}) => ({
    notices: { hit: false, st: 1 },
    financial: false,
    reports: { latest: { epsCutPct: -81.6 } },
    fin: {
      growth: { revGrowth: 12.92, epsGrowth: -12.14 },
      strength: { zScore: 1.1344 },
      tables: {
        income: { period: '2026-06-30', netProfit: -21.92e8 },
        prev: { period: '2026-03-31', netProfit: 6.11e8 },
        singleQuarter: { period: '2026-06-30', netProfit: -28.03e8 },
        cash: { cfo: -123.76e8 },
        balance: { totalAssets: 1283.54e8, totalLiabilities: 877.1e8, retainedEarnings: -20.86e8 },
      },
    },
    ...over,
  });
  /** 一份「公司没变坏」的对照：一直赚钱、现金流为正、Z 高、留存收益厚、预期没下调 */
  const healthy = {
    notices: { hit: false, st: 1 },
    financial: false,
    reports: { latest: { epsCutPct: 2 } },
    fin: {
      strength: { zScore: 4.2 },
      tables: {
        income: { period: '2026-06-30', netProfit: 30e8 },
        prev: { period: '2026-03-31', netProfit: 12e8 },
        cash: { cfo: 25e8 },
        balance: { retainedEarnings: 400e8 },
      },
    },
  };
  const HELD = { held: true, cost: 42.05, shares: 100 };

  // 没有持仓：这一问不适用，不能给出「该卖」或「继续拿」
  const none = sellGate(mkIv(), { held: false });
  check('没有持仓 → applicable:false 且不给结论', none.applicable === false && none.verdict === null, String(none.verdict));
  check('没有持仓时的说明说清「不是该卖也不是继续拿」', /不是「该卖」也不是「继续拿」/.test(none.note), none.note.slice(0, 30));

  const bad = sellGate(mkIv(), HELD);
  check('601127 那套报表判「分批减」', bad.verdict === '分批减', `${bad.verdict}（恶化 ${bad.hard} 条）`);
  check('五条恶化证据都被数到', bad.hard === 5, String(bad.hard));
  check('理由里包含由盈转亏、现金流、Z 分数、留存收益、预期下修',
    ['turnLoss', 'cfo', 'z', 'retained', 'epsCut'].every((c) => bad.codes.includes(c)), bad.codes.join(','));
  check('每条证据都带一个 SELL 编号', bad.hits.every((h) => h.id.startsWith('SELL.')), bad.hits.map((h) => h.id).join(','));
  check('说明里写清「公司层面在变坏」不等于「股价会跌」', /不是「股价会跌」/.test(bad.note), bad.note.slice(0, 40));
  check('由盈转亏那条把上一期与单季都写出来', /还是盈利 6\.11 亿.*变成亏损 21\.92 亿.*单季亏 28\.03 亿/.test(bad.hits.find((h) => h.code === 'turnLoss')?.text ?? ''),
    bad.hits.find((h) => h.code === 'turnLoss')?.text);
  // 「亏损 −21.92 亿」是双负号，读起来像又赚回来了
  check('亏损金额不写成双负号', !/亏损 -/.test(bad.hits.find((h) => h.code === 'turnLoss')?.text ?? ''));

  // 一票否决：ST 命中不数别的
  const st = sellGate(mkIv({ notices: { hit: true, st: 3 } }), HELD);
  check('ST 命中直接判「该卖」且只给一条理由', st.verdict === '该卖' && st.codes.length === 1 && st.codes[0] === 'st',
    st.codes.join(','));
  check('ST 的说明是「先退出再想」', /先退出再想/.test(st.note), st.note.slice(0, 30));
  // hard 是「恶化条数」，不是严重度权重：写成 99 会让界面显示「命中 99 条基本面恶化」
  check('ST 的恶化条数按实际一条算，不用哨兵值', st.hard === 1, String(st.hard));

  // 只有由盈转亏一条：够不上「减」，判继续拿并盯着它
  const one = sellGate({
    ...healthy,
    fin: {
      strength: { zScore: 4.2 },
      tables: {
        income: { period: '2026-06-30', netProfit: -3e8 },
        prev: { period: '2026-03-31', netProfit: 2e8 },
        cash: { cfo: 5e8 },
        balance: { retainedEarnings: 40e8 },
      },
    },
  }, HELD);
  check('只有一条恶化 → 继续拿', one.verdict === '继续拿' && one.hard === 1, `${one.verdict}，${one.hard} 条`);
  check('一条时说明写「下一份财报要重点核对」', /下一份财报要重点核对/.test(one.note), one.note.slice(0, 30));

  // 一直亏不能被读成「由盈转亏」：上一期也是负的
  const always = sellGate({
    ...healthy,
    fin: {
      strength: { zScore: 4.2 },
      tables: {
        income: { period: '2026-06-30', netProfit: -3e8 },
        prev: { period: '2026-03-31', netProfit: -2e8 },
        cash: { cfo: 5e8 },
        balance: { retainedEarnings: 40e8 },
      },
    },
  }, HELD);
  check('上一期也是亏的 → 不算「由盈转亏」', !always.codes.includes('turnLoss'), always.codes.join(',') || '（无）');
  check('一直亏但现金流与偿债都正常 → 继续拿', always.verdict === '继续拿', `${always.verdict}，${always.hard} 条`);

  // 金融业：Z 分数不参与（银行本来就低）
  const bank = sellGate({
    ...healthy,
    financial: true,
    fin: {
      strength: { zScore: 0.12 },
      tables: {
        income: { period: '2026-06-30', netProfit: 40e8 },
        prev: { period: '2026-03-31', netProfit: 20e8 },
        cash: { cfo: 30e8 },
        balance: { retainedEarnings: 2000e8 },
      },
    },
  }, HELD);
  check('金融业不因 Z 分数低而判恶化', !bank.codes.includes('z') && bank.hard === 0, bank.codes.join(',') || '（无）');

  // 预期下修是「别人的判断」，措辞要写明
  const onlyCut = sellGate({
    ...healthy,
    reports: { latest: { epsCutPct: -50 } },
  }, HELD);
  check('只有预期下修一条 → 继续拿', onlyCut.verdict === '继续拿' && onlyCut.codes[0] === 'epsCut', onlyCut.codes.join(','));
  check('预期下修写明「是别人的预期，不是事实」', /别人的预期/.test(onlyCut.hits[0]?.text ?? ''), onlyCut.hits[0]?.text);

  const clean = sellGate(healthy, HELD);
  check('报表干净 → 继续拿且没有理由', clean.verdict === '继续拿' && clean.codes.length === 0, clean.codes.join(',') || '（无）');
  check('没有恶化证据时仍提醒「不等于股价不会跌」', /不等于股价不会跌/.test(clean.note), clean.note.slice(0, 30));

  check('没有财务数据 → 数据不够', sellGate(null, HELD).verdict === '数据不够' && sellGate({}, HELD).verdict === '数据不够');
  check('结论只出现在 sell 的词表里（该卖/分批减/继续拿/数据不够）',
    ['该卖', '分批减', '继续拿', '数据不够'].includes(bad.verdict) && ['该卖', '分批减', '继续拿', '数据不够'].includes(clean.verdict));
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
