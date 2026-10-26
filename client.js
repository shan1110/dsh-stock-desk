/**
 * dsh-stock-desk —— A 股行情工作台（浏览器侧）
 *
 * 三个槽位各自承担一件事：
 * 1. sidebar.panellist 的 id 与 main 的 key 成对，侧边栏按钮点开就是那一整页 —— 这是本插件
 *    替代旧插件的关键：旧插件只挂 shell.overlay 一个浮动面板，宽度被 400px 卡死。
 * 2. main 出整页看盘。
 * 3. shell.overlay 出常驻药丸，不切页面也能看到上证点位。
 *
 * 数据一律走宿主 /api/stock-desk（lib/routes.js）。浏览器不直接打腾讯/东财/同花顺，
 * 这样界面与 agent 工具共用同一份缓存与健康度，也避免把上游的限流打到用户 IP 上。
 *
 * @author cai shan
 * @date 2026-10-19 16:48
 */
window.__ModuleLoader__.load({
  id: "dsh-stock-desk",
  factory: (require) => {
    const React = require("react");
    const h = React.createElement;

    const NS = "stock-desk";
    const API = "/api/stock-desk";

    /**
     * 今日投资的注册入口（官网首页，**不带**邀请码）。
     *
     * 带邀请码的那个链接只放在 README 里，并在免责声明里写明「作者可能拿到邀请奖励」——
     * 软件界面里塞推广码会让用户分不清这是功能还是广告。
     */
    const IV_REG_URL = "https://data-api.investoday.net";

    /** 旧插件把自选股存在这个 localStorage 键下，迁移时读它 */
    const LEGACY_KEY = "stocking.config.v1";

    /**
     * 「离开行情台时看到哪儿」。
     *
     * 为什么不放在组件里：行情台是 main 槽位里的一个面板，用户点进会话再点回来时，
     * 宿主把 DeskPage 整个卸载重建（不是 display:none 藏起来），useState 全部丢失 ——
     * 标签页跳回「大盘」、选中的票没了、自选表排序复位、K 线退回分时、滚动回到顶部。
     * 用户的原话是「从行情台点到我们的会话后，再回到行情台，他感觉就刷新了，
     * 没有保持我离开时的样子」。
     *
     * 放在模块作用域：模块在插件生命周期内只加载一次，卸载重建动不到它。
     * 故意不写 localStorage —— 这是「这台浏览器上刚才看到哪儿」，整页刷新后就该从大盘重新开始，
     * 否则第二天打开还停在一只早已忘记为什么点开的票上。
     */
    const viewMemo = {
      tab: "board", sel: null, focusAna: null, idxPeek: null, scrollTop: 0,
      sort: { key: "held", dir: "desc" }, klinePeriod: "min",
    };

    //#region 语言包
    const zh = {
      title: "行情台",
      loading: "正在取数…",
      unavailable: "拿不到",
      unavailableHint: "该数据源暂时不可用，不会显示陈旧数据顶替。",
      watchlist: "自选",
      indices: "大盘指数",
      breadth: "涨跌家数",
      limitUp: "涨停",
      limitDown: "跌停",
      burst: "炸板",
      firstBoard: "首板",
      sectors: "板块",
      // 板块格子的三个维度。名字按「用户脑子里怎么问」写，不按数据源字段名写
      boardUp: "涨最狠",
      boardDown: "跌最狠",
      constituents: "成分股",
      drillHint: "点格子看该板块成分股",
      prevPage: "上一页",
      nextPage: "下一页",
      leader: "领涨",
      upDown: "涨/跌",
      boardNoDrill: "该板块没有可下钻的成分股数据",
      pages: "页",
      hintSort: "点一下排序，再点一次换方向；没数据的行排最后",
      freeLimit: "同花顺免费只开放前 5 页，更多需登录",
      // 跌停池没有现成接口，走本地全市场扫描，口径与同花顺不同，必须标出来
      localScan: "本地扫描",
      estimated: "推算",
      // 每个术语后面那个小问号的说明。用大白话，不写行话
      hintLimitUp: "当日收盘价达到涨停价、并且封住的个股家数。",
      hintBroke: "炸板：盘中曾经触及涨停价、但到收盘又没封住的个股。这个数越大，说明当天的涨停越不牢靠，追高容易吃面。",
      hintLimitDown: "当日收盘价跌到跌停价的个股家数。",
      hintFirstBoard: "首板：今天涨停、但之前没有连续涨停的个股。首板 = 涨停家数 − 连板家数。",
      hintLadder: "连板梯队：连续多个交易日都涨停的个股，按连续天数分组。3 板 = 已经连续 3 个交易日涨停。",
      hintBoardUp: "今天涨幅最大的 10 个行业板块，按板块整体涨跌幅排序。",
      hintBoardDown: "今天跌幅最大的 10 个行业板块，按板块整体涨跌幅排序。",
      peekHint: "点开看明细与 K 线",
      timeout: "请求超时",
      retry: "重试",
      quoteMissing: "拿不到这只票的报价（可能腾讯不覆盖它的代码）",
      change: "涨跌额",
      changePct: "涨跌幅",
      // ——— 明细字段的问号说明 ———
      hintPrice: "最新成交价。收盘后是当日最后一笔成交价。",
      hintChange: "涨跌额 = 现价 − 昨收。",
      hintChangePct: "涨跌幅 = 涨跌额 ÷ 昨收。判断涨跌幅度用这个，不是用涨跌额。",
      hintPrevClose: "昨日收盘价，也是今天算涨跌幅的基准。",
      hintOpen: "今天第一笔成交价。",
      hintHigh: "今天出现过的最高成交价。",
      hintLow: "今天出现过的最低成交价。",
      hintAvgPrice: "成交额 ÷ 成交量，即当日成交加权平均价。现价高于它，说明今天买入的人整体是浮盈的。",
      hintAmplitude: "振幅 =（最高 − 最低）÷ 昨收。衡量当天波动大小，与涨跌方向无关。",
      hintVolume: "今天成交的股数，按手计（1 手 = 100 股）。",
      hintStockAmount: "今天成交的金额。要和成交量一起看，才知道是放量还是缩量。",
      hintVolRatio: "量比 = 当日每分钟平均成交量 ÷ 过去 5 日每分钟平均成交量。大于 1 说明今天在放量。",
      hintTurnover: "换手率 = 成交量 ÷ 流通股本。反映筹码换手有多活跃。",
      hintPe: "市盈率(TTM) = 股价 ÷ 最近 12 个月每股收益。",
      hintPeDyn: "市盈率(动) = 用当期利润年化算出的市盈率，比 TTM 更超前。",
      hintPeStatic: "市盈率(静) = 用上一年度利润算出的市盈率。",
      hintPb: "市净率 = 股价 ÷ 每股净资产。银行、地产这类重资产行业通常偏低。",
      hintTotalCap: "总市值 = 股价 × 总股本。",
      hintFloatCap: "流通市值 = 股价 × 可流通股本。实际能买卖的盘子看这个。",
      hintOrderDiff: "委差 = 委买前五档总量 − 委卖前五档总量。正数说明挂着的买盘更厚。",
      hintOuter: "外盘 = 主动买入的成交量，即买方吃掉卖单。",
      hintInner: "内盘 = 主动卖出的成交量，即卖方砸向买单。",
      hintLimitUpPrice: "今日涨停价。到达后一般无法再涨。",
      hintLimitDownPrice: "今日跌停价。到达后一般无法再跌。",
      hintFromHigh: "现价距当日最高价还差多少。负值表示已经低于最高。",
      hintFromLow: "现价高于当日最低价的幅度。",
      hintToLimitUp: "现价再涨多少才到涨停价。",
      hintToLimitDown: "现价再跌多少才到跌停价。",
      hintVsAvg: "现价相对当日均价的偏离。正数说明比今天的平均成本更高。",
      hintOrderRatio: "委比 =（委买 − 委卖）÷（委买 + 委卖），范围 -100% 到 +100%。",
      hintBids: "买五档：挂在那里的买价与委托量。量大的价位往往是支撑。",
      hintAsks: "卖五档：挂在那里的卖价与委托量。量大的价位往往是压力。",
      hintRange: "当日区间位置：现价在「最低—最高」之间的相对位置，0% 是最低、100% 是最高。",
      fundTag: "基金",
      searchHint: "可搜股票代码/名称，也可搜场内基金（ETF/LOF），例如 510300、创业板ETF。",
      fromImage: "图片解析股票",
      hintFromImage: "从截图里认股票：把券商的持仓/自选截图贴进来，自动认出代码与名称，勾选后加入自选，不用手打。持仓截图可以顺手把右边「持有」一起勾上。",
      imgDrop: "粘贴截图（Ctrl+V）、把图片拖到这里，或点这里选文件",
      imgBusy: "正在识别…",
      imgOff: "本机没有中文 OCR：识别用的是 Windows 自带 OCR，需要在系统设置里装中文（简体）语言包。",
      imgNone: "图里没认出股票。可以试试只截自选列表那一块，别带太多无关文字。",
      imgFound: "认出 {n} 只",
      imgUnmatched: "另有 {n} 行没对上股票",
      imgAdd: "加入自选（{n}）",
      imgAdding: "加入中…",
      imgAdded: "已加入 {n} 只",
      imgAddedHeld: "，其中 {n} 只标为持有",
      imgAllPresent: "这些已在自选里，只补了持有标记",
      imgClose: "收起",
      imgHintCode: "按代码命中",
      imgHintName: "按名称命中",
      cost: "成本价",
      shares: "份额",
      mv: "市值",
      weight: "占比",
      totalRow: "合计",
      hintMv: "市值 = 份额 × 现价。它是一块仓位现在值多少钱，不是赚了多少。",
      hintWeight: "占比 = 这只的市值 ÷ 全部持仓市值。分母只算勾了「持有」的票。",
      todayPnl: "今日盈亏",
      holdPnl: "持仓盈亏",
      alertLow: "低价提醒",
      alertHigh: "高价提醒",
      // 两个提醒列合成一列之后，这一列叫「提醒」；编辑态里是一次配完的五个项
      alertCol: "提醒",
      hintAlertCol: "设置这只票的价格提醒（低价 / 高价 / 涨跌幅 / 回本）。点开在行下方展开，可让 AI 先填一套再改",
      aiFill: "AI 填",
      aiFilling: "AI 填…",
      hintAiFill: "按这只票的支撑位与压力位自动填一套提醒值，填进编辑框后你可以再改；不会直接保存",
      aiPickAi: "AI 从支撑/压力里挑的",
      aiPickCode: "按离现价最近的位置自动填的（没连上模型）",
      aiFillFailed: "AI 没填成",
      todayBuyShort: "今买",
      held: "持有",
      heldTag: "持",
      hintHeld: "标记这只股票当前是否持有。它只是给人看的标记，用来把已持仓的票和只观察的票分开；盈亏只按成本价和份额算，不受它影响。",
      staleTag: "昨收",
      hintStale: "这条行情还是上一个交易日的（今天还没开盘或该品种今天没成交），所以今日盈亏不显示 —— 免得把昨天的涨跌当成今天的。",
      nextRefresh: "刷新",
      hintMeter: "左边是距离下一次自动刷新的秒数；右边是从服务器取到这批数据的时间。数字在动就说明它是活的。",
      hintTodayBuy: "今天才买入的仓位勾上。勾了以后「今日盈亏」改用你的成本价当基准，而不是昨收 —— 否则会显示一笔按昨收算、其实没发生的亏损。",
      pollSec: "刷新间隔",
      seconds: "秒",
      hintPoll: "整页数据的自动刷新间隔。行情接口有缓存，设得比 3 秒还短没意义。",
      enableNotify: "开启电脑通知",
      notifyOn: "电脑通知已开启",
      notifyDenied: "通知被拒绝，需在浏览器地址栏左侧的站点设置里允许",
      notifyTradingOnly: "仅交易时段",
      notifyHint: "价格提醒只在开盘期间弹。收盘后价格不再变化，此时弹出来的只会是几小时前的旧穿越，所以收盘、午休、周末与节假日都不提醒。",
      notifyUnsupported: "这个环境不支持系统通知",
      holdingsHint: "点每一行末尾的「编辑」即可填成本价、份额、持有标记和价格提醒；填完点「保存」才生效，点「取消」全部丢弃。",
      notifyTitleLow: "跌破低价",
      notifyTitleHigh: "涨过高价",
      notifyTitleUp: "涨过提醒幅度",
      notifyTitleDown: "跌过提醒幅度",
      notifyTitleBack: "回到成本价之上",
      alertPctUp: "涨幅提醒",
      alertPctDown: "跌幅提醒",
      alertBack: "回本提醒",
      hintAlertPct: "按今日涨跌幅触发，单位是百分点：填 7 表示涨/跌到 7% 时提醒",
      hintAlertBack: "现价回到成本价之上时提醒一次；没填成本价的票不会触发",
      hintAlertHit: "这条提醒现在处于触发状态（已弹过通知）",
      edit: "编辑",
      saveEdit: "保存",
      cancelEdit: "取消",
      holdingsEditing: "这一行正在编辑：改完点「保存」才生效，点「取消」全部丢弃。",
      analyzeFree: "免费分析",
      anaBarTitle: "分析",
      anaBarHint: "从上面选一只自选股，再选免费或付费档；结论与图都出在这一栏里",
      anaPickPlaceholder: "选一只自选股…",
      anaBarClose: "收起",
      analyzePaid: "付费分析",
      analyzeFreeHint: "只用本站数据（行情、K 线、形态统计、位置、大盘、量化引擎），不取今日投资，0 额度。估值、机构预期、资金、公告、财务体检、那只票相对参照的四维得分这一档没有。",
      analyzePaidHint: "加上今日投资的估值分位、机构预期、资金筹码、公告、财务体检与买卖点下限，还有只有它给得出的「个股诊断四维得分」（这只票相对参照在同行里算强还是弱），一次约 73 次额度（≈¥0.21）；当天已经取过则命中缓存，0 额度。",
      anaModeFree: "免费档",
      anaModePaid: "付费档",
      anaModePaidCached: "付费档 · 命中缓存",
      anaConfirmPaid: "付费分析要向今日投资取一次数：约 {n} 次额度（≈¥0.14）。这只票今天还没有缓存，取完当天再点就是 0。",
      anaConfirmYes: "继续（扣 {n} 次额度）",
      anaConfirmFree: "改用免费分析",
      // 用户原话：「能不能加仓感觉这个标题太局限，应该展示今天的操作」——
      // 这张卡片给的是「今天做什么」（减仓 / 持有 / 加仓 + 多少），加仓只是其中一种
      anaTitle: "今天该做什么",
      anaLoading: "正在算…",
      anaRecalc: "正在按 {a} 日这一档重算，下面显示的还是上一档的数 —— 等它换过来再动手",
      anaNarratingWait: "数字已经算好了，正在让模型逐条解读…已等 {n} 秒（最大思考档通常一两分钟）",
      anaShowNumbersEarly: "先看数字（模型回来再补文字）",
      anaFail: "算不出来",
      anaTimeoutHint: "付费档第一次取数实测要 19.5~23.5 秒（要 73 额度，十几个上游分块），所以这一屏单独放宽到 60 秒。"
        + "等到这一步还没回，多半是上游卡住了：过一两分钟再点。免费档只用本站行情，一秒内就该回来",
      anaShort: "历史太短，算不出形态频率（至少要 30 根日线）",
      anaIndexNote: "指数不能买卖：这一屏只给位置与形态，不给买卖动作，也没有止损位",
      anaActExit: "今天：清仓（全部走）",
      anaActTrim: "今天：减一半（先卖 1/2）",
      anaActHold: "今天：拿着不动",
      anaActWait: "今天：先不动（等）",
      anaActNoAdd: "今天：先不加（门槛没凑齐）",
      anaActAdd: "今天：可加一档",
      anaActBuild: "今天：可试仓",
      anaT1Badge: "今天买的，明天才能卖",
      hintT1: "A 股 T+1：今天买入的股份今天不能卖。这个动作要等明天开盘再做，不是取消",
      anaGates: "四条门槛",
      anaWhere: "位置",
      anaColWhat: "形态",
      intradayTitle: "盘中：今天这根还没走完",
      intradayNote: "历史上那些次数不受影响（它们都是走完的 K 线）。但两处会变：①「今天命中什么形态」收盘前可能变，因为量还没走完 ② 量比按已成交量算，上午会明显偏低。结论请以收盘后为准。",
      anaWinCol: "涨的概率",
      anaNCol: "样本次数",
      // ---- 模型解读（P3）。措辞刻意与「计算」区分：这一块是模型写的，不是算出来的
      narrTitle: "模型解读",
      narrHistory: "历史解读",
      hintNarrHistory: "同一只票以前几天的判断，只存摘要；每天每档留一条",
      narrBadge: "模型生成 · 非计算",
      narrHint: "由模型把这一屏的数字翻译成人话。结论、位置、概率都来自代码，这一段只解释它们，不参与判断。",
      narrMake: "生成解读",
      narrRetry: "重新生成",
      narrRefetch: "重新取数",
      narrRefetchHint: "忽略今日已经缓存的取数结果，重新向数据商取一次（约 73 次额度，≈¥0.21），并重新生成解读。数据看着不对时再用。",
      narrPaidNote: "下面这段不是付费数据，是你本机的模型写的解读：它读的事实表里有付费那几节，但这段文字本身不扣今日投资的额度"
        + "（额度只花在取数上，一次 73 次）。程序算的结论在上面，模型只负责把它讲成人话。",
      narrFreeNote: "这一档是免费分析：只用了本站行情与历史统计，没有买估值、机构预期、资金、公告、财务体检，也没有那只票相对参照的四维得分。所以「贵不贵」「机构怎么看」「有没有雷」这类问题会答「数据不够」—— 想要答案，点「付费分析」。",
      narrLoading: "正在生成…（十几秒）",
      narrNoModel: "当前 profile 没有配置默认模型，无法生成",
      narrFailed: "生成失败",
      narrEmpty: "模型这次没给出可用的内容，可以重试",
      narrSkipped: "有 {n} 句含数字或引用了表里没有的编号，已略过",
      narrVoice: "语气检查：{a} 处没照这一档的写法来（{b}）",
      narrDecT: "这条结论的代价与什么时候失效",
      narrPathsT: "三种走法各怎么办",
      narrWhyT: "为什么",
      narrAdvT: "五问",
      advWhy: "理由",
      narrGateHead: "报表层判定",
      narrDowngraded: "模型原本写得更乐观，已按报表层下调",
      // 卖点的脚注与买点分开：两者判的不是同一件事（「贵到不该买」不等于「公司变坏」）
      narrSellGateHead: "公司层面判定",
      narrSellDowngraded: "模型原本写得更乐观，已按公司层面下调",
      narrSellGateHits: "命中 {n} 条基本面恶化",
      advBuy: "能不能买",
      advAdd: "能不能加仓",
      advSell: "该不该卖",
      advHold: "该持有多久",
      advRisk: "要注意什么",
      narrObsT: "接下来看什么",
      narrGlossT: "术语",
      narrMeta: "用时 {a}s · {b}",
      narrIvQuota: " · 取数消耗 {n} 次额度",
      narrIvCached: " · 命中当日缓存，未消耗额度",
      narrIvPartial: " · 这次有数据块没取到，本次结果不进缓存，再点会重新扣额度",
      narrIvNoKey: " · 未配置数据源 Key，基本面几节为空",
      narrIvQuotaGone: " · 数据源额度已用完，基本面几节为空",
      anaCICol: "浮动范围",
      anaBaseCol: "随便哪天买",
      hintAnaWin: "这个形态出现过之后，往上走的那几次占多少。单看它没用，要和右二列「随便哪天买」比。",
      hintAnaN: "样本次数 = 去掉前后重叠之后，真正独立的次数。同一个形态连着出现好几天，只算一次。次数少于 15 不给结论。",
      hintAnaCI: "统计上的浮动范围（95% 置信区间）。这个范围跨过了「随便哪天买」那一列，就说明这个形态跟瞎买分不开。",
      hintAnaBase: "这只票在同样长的时间里，随便哪一天买进去往上走的比例。这是对照组 —— 不跟它比，任何「涨的概率」都是废话。",
      lvLo20: "20 交易日最低",
      lvLo60: "60 交易日最低",
      lvHi60: "60 交易日最高",
      lvMa20: "20 日均线",
      lvMa60: "60 日均线",
      lvAtr1: "现价下方 1 个平均波动",
      lvAtr2: "现价下方 2 个平均波动",
      lvVp: "成交最密集的价位",
      lvCost: "你的成本价",
      lvAtr3: "3 个 ATR 上方（没有更近的压力）",
      lvAtrDown: "1 个 ATR 下方",
      lvStop: "止损位",
      lvStopCap: "止损（已收窄）",
      lvEntry: "加仓触发价",
      lvCostLine: "你的成本价（买入价，不是市场位置）",
      lvBelow: "现价下方（跌到这里可能有承接）",
      lvAbove: "现价上方（涨到这里可能受阻）",
      anaHold: "持有",
      anaColVerdict: "结论",
      anaHideRaw: "收起数据",
      anaShowRaw: "看全部数据",
      gateEdge: "形态有优势",
      gatePos: "价位够低",
      gateTrigger: "有触发信号",
      gateRatio: "盈亏比够 2:1",
      judgePos: "有优势",
      judgeNeg: "是个坑",
      judgeNone: "分不开",
      judgeTiny: "样本不足",
      eraAll: "·全历史",
      eraRecent: "·近 3 年",
      holdTitle: "拿着还是走",
      anaColWhy: "依据",
      anaPattern: "形态",
      anaRule: "规则",
      anaHistory: "历史",
      holdHold: "拿着不动",
      holdTrim: "该减半",
      holdStop: "该走了",
      holdWhyHoldA: "只要收盘不跌破",
      holdWhyHoldB: "就拿着；跌破再走",
      holdWhyStopA: "收盘已经跌破止损位",
      holdWhyStopB: "，按规则该走",
      holdWhyTrimA: "有浮盈且收盘跌破 MA10",
      holdWhyTrimB: "，按移动止盈减半",
      costA: "你的成本",
      floatLoss: "浮亏",
      floatGain: "浮盈",
      unlockTitle: "什么条件下才能加",
      unlockCaveat: "补齐一条之后，其余三条要在那天重新算 —— 今天成立不代表那天也成立。",
      pathTitle: "历史上这种样子之后，中位涨跌幅",
      pathWhy: "这是历史的路径形状，不是「该拿几天」的建议。",
      unitD: "日",
      unitW: "周",
      afterD: "个交易日后",
      afterW: "周后",
      ruleC1: "收盘站上 20 日均线，成交量放大到前 5 天的 1.5 倍以上，当天涨 2% 以上。",
      ruleC2: "收盘贴着 20 日均线（上下 2% 以内），成交量不到前 5 天均量的 0.8 倍。",
      ruleC3: "前一天还在 20 日均线上方，当天跌破。",
      ruleC4: "20 个持有期里跌了 15% 以上（周线口径是 20%）。",
      reasonNoSample: "命中的形态在这只票上的历史样本太少，算不出方向。",
      reasonTinyA: "这种样子在这只票上只出现过",
      reasonTinyB: "次，太少，说不准——样本不足时不给方向，也不给加仓位。",
      reasonSeenA: "这种样子在这只票上出现过",
      reasonSeenB: "次，其中",
      reasonSeenC: "次在",
      reasonSeenD: "是涨的，占",
      reasonCmpNone: "两者分不开，这个形态没有优势",
      reasonCmpPos: "这个形态明显好于随便买，算一个优势",
      reasonCmpNeg: "这个形态明显差于随便买，别在它身上加仓",
      gEdgeNone: "和随便买没有区别",
      gEdgePos: "明显好于随便买",
      gEdgeNeg: "明显差于随便买",
      gNoSample: "没有命中的形态",
      gTiny: "只有几次样本，说不准（n=",
      gPosOk: "比现价低，且距离超过 1 个 ATR",
      gPosNo: "还没有跌到够远的支撑位",
      gTrigOk: "今天成立",
      anaNoHit: "今天没有命中任何形态",
      anaStuck: "卡在",
      anaAddZone: "加仓位",
      anaStop: "止损",
      anaTarget: "止盈",
      anaNoZone: "当前没有符合条件的加仓位",
      anaExpand: "展开全部",
      anaCollapse: "收起",
      anaHist: "历史形态频率",
      anaBarLegend: "柱长＝上涨占比　竖线＝基准",
      hintAnaBar: "柱长比竖线长多少，就是这条形态相对基准高出的部分；短多少就是劣势。样本量与区间在下面表里。",
      anaLevels: "位置表",
      anaBaseShort: "基准",
      anaWhy: "历史频率不等于未来概率；区间跨过基准的格子等于没有信号。",
      hintAna: "四条同时成立才给加仓位：① 这个形态在这只票历史上显著好于基准 ② 支撑离现价够远（≥1 个 ATR）③ 有触发而不是挂死单 ④ 盈亏比 ≥ 2:1。任一条不成立就不给位置 —— 位置对、形态错是最常见的亏钱路径。",
      // ---- 今日决策与三种走法（2026-10-22）
      decTitle: "今日结论",
      decAction: "今天该做的",
      exitStopNote: "这个期望按今天的收盘价重算，不等于继续持有的结果；止损已破，按纪律先离场",
      histLine: "长期位置：近 {a}，现在的价高于 {b}% 的收盘价",
      histFromHigh: "距那段最高",
      liqLine: "能不能卖得掉：日均成交 {a}，你这笔占日均成交量的 {b}（占比越小越不会自己把价格砸下去）",
      liqLineNoPos: "可执行性：日均 {a}（填上股数才能算占比）",
      wcChanged: "改口：{a} → {b}，原因见右",
      wcSame: "没改口：仍是 {a}（{b} 也是这样）",
      decRisk: "一个风险单位",
      decMore: "这五个数怎么来的（算式与出处）",
      statRisk: "每股风险 1R",
      statRatio: "赔率（赚÷亏）",
      statBeWin: "不亏要的胜率",
      statEv: "平均每笔",
      statSize: "仓位上限",
      rulerStop: "止损",
      rulerCost: "你的成本",
      rulerNow: "现价",
      rulerUp: "上沿",
      decRiskNote: "这 {a} 就是「一个风险单位（1R）」：跌破 {b} 元按纪律离场，每股亏的就是它。下面「赚 0.97R / 期望 -0.02R」都以它为单位 —— 不同价位的票只有换成 R 才比得了",
      decRatio: "赔率",
      decBeWin: "盈亏平衡胜率（已扣掉两边都没碰那一档）",
      decEv: "期望值",
      decSize: "仓位上限",
      decSizeDisc: "已按大盘缩",
      decHeld: "你有这只票：上面的动作是对已有仓位说的。",
      decEmpty: "你没有这只票：上面的动作是「要不要建仓」说的。",
      decVeto: "全样本算出来是正，但当前大盘档位下是负的，所以结论降了一档。",
      decRiskVeto: "公告挡了一道：{a}出现过{b}，这段时间不建仓、不加仓 —— 它说的是事情，不是价格。",
      decConsensus: "机构一致目标价 {a} 元，比现价低 {b}% —— 共识看不到上行空间，所以标准仓降成试仓。",
      decRevision: "最新研报把目标价{a}，{b} —— 卖方在下修预期，标准仓降成试仓。",
      decFinanceBlock: "报表有 {a} 处硬伤（{b}），所以这一步先不动 —— 它说的是生意，不是价格。",
      ocCounts: "十次里约 {a} 次赚 {b} R",
      ocDotWin: "赚",
      ocDotLose: "亏",
      ocDotFlat: "平",
      bulletAct: "实际先碰上沿",
      bulletGap: "差",
      bulletPoint: "个百分点",
      bulletAria: "实际先碰上沿 {a}%，不亏本要 {b}%",
      ocTotal: "合计 {n} R",
      ocMoney: "按单笔亏 {b}% 总资金算约 {a}%",
      ocStreak: "最坏要能扛住连亏 {a} 次（概率 {b}%）",
      ocNote: "假设：先碰到上下边界就按计划处理，都没碰按到期平仓；十次是同一套条件的重复抽样，不是十只票 —— 同一只票的连续交易高度相关，真实连亏会更集中",
      brTitle: "一句话",
      bbTitle: "支持与反对（成不成立的都列）",
      pnTitle: "持有体验（过程，不是预测）",
      wtTitle: "等的代价（等不是免费的）",
      bbBull: "支持",
      bbFlat: "中性",
      bbBear: "反对",
      bbUnk: "样本不够",
      bbNoData: "这次没查",
      bbNote: "支持 {a} 条、反对 {b} 条 —— 条数不代表结论，分量不同：公告与财务是门，其余是参考",
      opTitle: "四种做法放在一起",
      opXAxis: "柱向左是亏、向右是赚（元）",
      ssNearest: "最接近现在",
      opOdds: "先碰上方的频率",
      opJourney: "中位第 {a} 天到 · 路上最深 {b}%",
      opCardP: "{n} 的概率",
      opCardMoney: "真发生了：这一行 {n} 元",
      opCardDo: "该做什么：{n}",
      opCardNoText: "这次没有解读文本，按事实表里这几条的规则执行",
      opCardHint: "点下面任意一条，看它的概率、金额、路上要扛什么、真发生了怎么办",
      opJourneyFlat: "路上最深 {a}%",
      opOddsHint: "每行的概率口径不同，跟着数字看：",
      opMae: "过程中的中位最深浮亏",
      opWhat: "做法",
      opUp: "先到上方（元）",
      opDown: "先到下方（元）",
      opEv: "期望（元）",
      opClick: "点这一行看这种做法下的三种走法",
      opDetail: "{a}：期望 {b} 元，下面三条就是它的三种走法",
      opBarUp: "先到上方",
      opBarDown: "先到下方",
      opBarFlat: "两边都没碰",
      opFlatUnknown: "这一档「都没碰」的中位涨跌没有样本，第三档按 0 计 —— 期望因此偏高一点，别当成精确值",
      ocTitle: "照着做十次会怎样",
      invTitle: "改口条件（只有一条）",
      invPrice: "{a} → 改成「{b}」",
      invIndex: "上证站上 {a} 点 → 改成「{b}」",
      invWhen: "{a} → 改成「{b}」",
      invNone: "没有触发价 —— 这次就是没优势，不用盯",
      invFinance: "下一次财报改掉硬伤",
      invEvent: "公告那件事有结论",
      invUp: "站上",
      invDown: "跌破",
      ledgerTitle: "付费数据今天做了什么",
      ledgerChanged: "{a} 处改了动作（{b}），其余只做参照",
      ledgerNoChange: "没有改变动作 —— {a} 项只做参照，结论与免费档相同",
      ledgerFailed: "这次付费数据没取到，所以这一屏与免费档相同（是没拿到，不是没用）",
      ledgerObserve: "只做参照（页面有、结论不用它）",
      ledgerVeto: "否决",
      ledgerDown: "降档",
      pvTitle: "付费数据值不值",
      pbTitle: "什么情况做什么",
      pbClick: "点这一行，上面那张条图跟着切到这一种情况",
      anTitle: "类似的过去",
      edgeNote: "结论站在边缘：",
      scrBtn: "扫一眼今天",
      scrLoading: "正在扫…",
      scrHint: "按「今天该看谁」把自选排一遍：建仓/试仓在前，结论在边缘的提前。只用本站数据，0 额度。",
      scrEdge: "边缘",
      scrNoResult: "没算出",
      scrFailed: "这次没扫成：",
      ssTitle: "止损放多远更划算",
      ssUp: "上方目标",
      ssFixed: "不动，只挪下方止损",
      ssStop: "止损位",
      ssWin: "先到上方",
      ssRatio: "赔率",
      ssEv: "期望",
      ssN: "样本",
      ssNote: "先看第一列：止损位后面那个「几倍 ATR」是指离现价几个 ATR —— ATR 就是这只票一天的平均波动幅度，倍数越大、止损越松。"
        + "挪止损主要在换胜率与赔率：放松止损胜率变高、赔率变低，期望往往几乎不变。差得很少时，按能睡得着的那一档选。",
      anNote: "这是案例，不是概率 —— 几个样本撑不起比例；要谈概率看上面那三条走法",
      anHead: "日期",
      anAfter: "之后 {n} 个交易日",
      anGap: "形态与今天差 {n}（越小越像）",
      pvGate: "会否决动作",
      pvDown: "会降一档",
      pvObserve: "只做展示",
      pvNull: "测过：无优势",
      pvLogic: "未测：靠逻辑",
      pvUnmeasured: "未测：只做展示",
      pvChanged: "今天改了动作",
      pvFoot: "{a} 项数据里 {b} 项能改动作，其余只做展示",
      pvFoot2: "{a} 项测过且没有优势，{b} 项还没测",
      decHzDiff: "换持有期结论会变：",
      scTitle: "三种走法与概率",
      hintSc: "把「上方多少、下方多少」这两个距离套到历史上每一个收盘价上，看那一天之后先碰到哪一边。非重叠取样，所以样本量比 K 线根数少。",
      scUp: "先到上方",
      scDown: "先到下方",
      scFlat: "两边都没碰",
      scBoth: "同日双触",
      scProb: "机会",
      scAfterUp: "先到之后，到期末仍高于起点的占",
      scDownWorse: "止损之后还会低多少",
      scDownWorseV: "到期末的最低收盘价中位还在止损价下方 {n}",
      scDownBack: "砍掉的那些里有 {n} 后来又收回了起点之上（纪律的成本，不是纪律错了）",
      scAfterDown: "先到之后，到期末仍在起点之下的占",
      dgTitle: "个股诊断 —— 外部机构给的四维得分，不是本站判定",
      dgTotal: "综合",
      dgFin: "财务面",
      dgTech: "技术面",
      dgEmotion: "情绪面",
      dgInd: "赛道",
      dgRef: "参照",
      dgUp: "高 {n} 分",
      dgDown: "低 {n} 分",
      dgFlat: "持平",
      dgDiag: "最靠上的是{a}，最靠下的是{b}",
      dgNote: "参照值不是同行平均值（实测传媒、食品饮料、银行、电力设备四个行业的「赛道」参照都是 53.06，财务都在 60 附近），只能当刻度用",
      recTitle: "多久能回到成本之上",
      scSynK: "这个价位是什么",
      scSynV: "按 ATR 兜的临时尺度，不是你原本的止损位 —— 原来那道已经跌破了，所以在现价上方，没法再当「往下还有多远」的尺子",
      recIn10: "10 个交易日内",
      recIn20: "20 个交易日内",
      recN: "（历史样本 {n} 次）",
      recTiny: "样本偏少 ",
      actRealize: "立刻兑现",
      actSaveDown: "少亏",
      actForgoUp: "少赚",
      actOutK: "全卖 {n} 股",
      actTrimK: "只减一半（{n} 股）",
      actTotalK: "按纪律走合计 {n} 元",
      actAddK: "加 {n} 股",
      actCostK: "成本变成 {n}",
      actLossK: "止损时亏 {n} 元",
      actAddNoK: "加仓",
      actAddNoV: "四条门槛没凑齐，先看【能不能加仓】",
      scDays: "中位第 {n} 天到",
      scFlatRet: "这一档到期末涨跌中位",
      scClick: "点一行看处理方式与后果",
      scActHeld: "该做什么",
      scActUpHeld: "到这儿按止盈处理：先减一半，剩下的一半交给移动止盈。不要在这里加。",
      scActUpEmpty: "上方那道压力被消化了。但这时追进去是另一笔交易，不是现在这笔 —— 现在这笔的入场条件已经过去了。",
      scActDownHeld: "止损离场，不要再往下挪止损。挪一次，这套纪律就废了。",
      scActDownEmpty: "这正好是「等到更低再看」的那种情况。到底之后要看形态还在不在，不要提前挂单。",
      scActFlatHeld: "拿着不动，让价格自己选方向。这段时间的成本是你被锁住的资金。",
      scActFlatEmpty: "继续等。在中间位置猜方向，是赔率最差的一种做法。",
      scRegime: "大盘档位",
      scRegimeHint: "这一档只用来把结论降一档，不用来抬高：样本只有几十个，没资格说服你动手，有资格劝你住手。",
      scNoTree: "这只票的历史样本不够，这一节算不出来。",
      scSample: "样本",
      scNeed: "这个赔率要 {n} 的胜率才不亏",
      scHzCall: "这一档（{n} 日）的结论",
      scHzEv: "期望",
      scHzN: "样本",
      scHzDiffers: "与默认的 {n} 日不同",
      scHzSameAsDefault: "与默认一致",
      decBuild: "建仓（分批买）",
      decTrial: "只用小仓位试",
      decAdd: "加仓（补一档）",
      decHold: "持有不动",
      decTrim: "减半",
      decExit: "清仓",
      decWait: "暂时不动手",
      c1Name: "放量突破",
      c2Name: "缩量回踩",
      c3Name: "跌破均线",
      c4Name: "超跌",
      crashTitle: "行情台渲染出错",
      crashHint: "把这段报错发给开发者即可定位。行情数据本身没问题，是界面这一层挂了。",
      crashWhere: "出错位置：",
      blockCrash: "这块渲染出错",

      pagePrev: "上一页",
      pageNext: "下一页",
      marketAmount: "全市场成交额",
      hintAmount: "全市场所有个股当日成交金额合计（只算个股，不含指数与 ETF）。\n用来判断市场整体是放量还是缩量。",
      hintBreadth: "全市场个股的涨跌家数分布。上涨家数远多于下跌说明普涨。",
      // 服务端只开放前 5 页的成分股表（第 6 页起跳登录），
      // 所以分页器不能承诺更多 —— 这里给用户一句实话
      kline: "K 线",
      minute: "分时",
      kMin: "分时",
      minPrice: "价",
      minAvg: "均",
      minBase: "昨收",
      minOpen: "开",
      minNoon: "午",
      minPm: "午后",
      minClose: "收",
      kOpen: "开",
      kHigh: "高",
      kLow: "低",
      kClose: "收",
      zoomHint: "Ctrl+滚轮缩放 · 按住拖动平移",
      kDay: "日K",
      kWeek: "周K",
      kMonth: "月K",
      trading: "交易中",
      closed: "已收盘",
      breakTime: "休市",
      preOpen: "未开盘",
      up: "上涨",
      down: "下跌",
      flat: "平盘",
      sources: "数据源",
      settings: "设置",
      empty: "还没有自选股，上面搜一个加进来。",
      colorScheme: "涨跌配色",
      auto: "跟随主题",
      redUp: "红涨绿跌",
      greenUp: "绿涨红跌",
      density: "行高",
      anaTrailMode: "移动止盈口径",
      anaTrailProfit: "只管浮盈（默认）",
      anaTrailAlways: "不看盈亏，破 MA10 就减半",
      anaStopBase: "止损口径",
      anaStopCost: "成本与 20 日低点取更近的（默认）",
      anaStopLevel: "只看 20 日低点（纯技术位）",
      anaRuleTag: "当前口径",
      ruleTagProfit: "移动止盈只管浮盈",
      ruleTagAlways: "移动止盈不看盈亏",
      ruleTagCost: "止损取成本与低点更近者",
      ruleTagLevel: "止损只看技术位",
      hintAnaTrail: "移动止盈本来是给浮盈仓位用的。改成「不看盈亏」之后，亏着的时候破 MA10 也会要求减半 —— 更严格，但等于放弃「不割肉」这条人为约束。",
      hintAnaStop: "默认取 max(20 日低点, 成本×0.95) 再减一个 ATR：先被破的那个才算真止损。改成纯技术位后不看成本，更贴合盘面，也更容易被正常波动打掉。",
      comfortable: "宽松",
      compact: "紧凑",
      pillIndex: "药丸显示指数",
      pillShow: "显示药丸",
      hintPillShow: "关掉药丸后回到这里重新打开。药丸是页面右上角那个可拖动的小条，显示一个指数和自选涨跌家数。",
      hidePill: "隐藏药丸（可在设置页重新打开）",
      pillResetPos: "药丸回到默认位置",
      hintPillReset: "药丸被拖到屏幕外面时点这里：清掉记住的坐标，让它回到右下角。换过显示器或缩过窗口后最常见。",
      pillOpen: "点一下展开：持有股的涨跌 + 换指数；按住拖动改位置",
      pillHeld: "持有",
      pillUnit: "只",
      pillTotal: "合计",
      pillNoHeld: "自选里还没有勾「持有」的票 —— 在自选表里勾上「持有」，这里就会列出来",
      pillWatch: "自选",
      pillNoWatch: "自选里只有这些已持有的票，没有别的",
      pillWatchMore: "还有 {n} 只没列出（去行情台看全部）",
      pillNotInList: "只不在自选，未计入",
      pillPrev: "上一个指数（←）",
      pillNext: "下一个指数（→）",
      pillFoot: "左右滑动或 ← → 换指数 · 点药丸收起",
      save: "保存",
      saved: "已保存",
      remove: "移除",
      clearPos: "已清仓",
      clearPosConfirm: "确认清仓？",
      clearPosHint: "清空这只票的成本、份额、今日盈亏、持仓盈亏与低价/高价提醒；股票仍留在自选里。再点一次确认。",
      migrate: "从旧插件迁移自选股",
      configPath: "配置文件",
      ivKey: "今日投资 API Key（付费档，可选）",
      hintIvKey: "付费分析要用它。留空就只走免费分析（0 额度）；钥匙只存在本机配置里，界面不回显",
      ivKeySet: "已配置",
      ivKeyUnset: "未配置",
      ivKeyPh: "粘贴 Key（只写不读）",
      ivKeySave: "保存 Key",
      ivKeyReg: "没有 Key？去注册 ↗",
      newGroup: "新建分组",
      delGroup: "删除分组",
      delGroupConfirm: "确认删除？",
      delGroupWatch: "「全部」不能删：它是所有分组的汇总，药丸和持仓合计都按它找",
      watchLocked: "「全部」不能改名：它把所有分组里出现过的票汇总在一起",
      hintNewGroup: "建一个空分组；建好后用上面的搜索框往里加股票",
      renameGroup: "改名",
      hintRename: "回车保存，Esc 放弃",
      hintDblRename: "双击可改名",
      renameEmpty: "名字不能为空 —— 空标签点不中，等于把这一组藏起来了",
      hintDelGroup: "只删分组本身，成本、份额、提醒都保留；点两次才生效",
      diagTitle: "数据源状态",
      diagSnapshot: "最近快照",
      diagOk: "正常",
      diagBad: "不可用",
      diagFails: "次失败",
      diagRetryUnit: " 秒后重试",
      diagClient: "客户端接入",
      diagWired: "已在启动图里",
      diagNotWired: "不在启动图：刷新也没用，先查 package.json 的 dsh.client",
      hintDiag: "每个数据源独立记健康度：连续失败到阈值会熔断，冷却后自动重试。数字不对时先看这里。",
      snapshot: "快照",
      height: "最高板",
      stale: "陈旧",
      stock: "名称",
      price: "现价",
      pct: "涨跌",
      turnover: "换手",
      amount: "成交额",
      avgDay: "日均价",
      avgWeek: "周均价",
      avgMonth: "月均价",
      hintAvgDay: "今天的成交额加权均价（成交额 ÷ 成交量），腾讯直接给。现价高于它就是今天买的人平均还在赚。",
      hintAvgWeek: "本周（周一起，含今天）各交易日收盘价按成交量加权。不是 K 线上的「周线」——周线一根只有开高低收和量，没有均价这一项。",
      hintAvgMonth: "本月（1 号起，含今天）各交易日收盘价按成交量加权。口径同周均价。",
      avgUnavailable: "周/月均价取不到（日 K 没返回），不是 0",
      // 名称后面那个小字标签：只写行业名，地域与概念放进 title
      hintSector: "所属板块（东财行业分类）。ETF 没有行业归属，所以不标。",
      sectorIndustry: "行业",
      sectorArea: "地域",
      sectorConcept: "概念",
      volume: "成交量",
      prevClose: "昨收",
      open: "今开",
      high: "最高",
      low: "最低",
      avgPrice: "均价",
      amplitude: "振幅",
      volRatio: "量比",
      orderDiff: "委差",
      peDyn: "市盈率(动)",
      peStatic: "市盈率(静)",
      pb: "市净率",
      totalCap: "总市值",
      floatCap: "流通市值",
      outer: "外盘",
      inner: "内盘",
      gPrice: "价格",
      gVolume: "成交",
      gValuation: "估值",
      gOrderbook: "盘口",
      bids: "买五档",
      asks: "卖五档",
      gLimit: "涨跌停",
      close: "收起",
      pe: "市盈率(TTM)",
      gPosition: "位置",
      fromHigh: "距最高",
      fromLow: "距最低",
      toLimitUp: "距涨停",
      toLimitDown: "距跌停",
      vsAvg: "较均价",
      orderRatio: "委比",
    };
    const en = {
      title: "Quote Desk",
      loading: "Fetching…",
      unavailable: "Unavailable",
      unavailableHint: "This source is temporarily down; stale values are never shown in place of live ones.",
      watchlist: "Watchlist",
      indices: "Indices",
      breadth: "Advancers / decliners",
      limitUp: "Limit up",
      limitDown: "Limit down",
      burst: "Broke limit",
      firstBoard: "First board",
      sectors: "Sectors",
      boardUp: "Top gainers",
      boardDown: "Top losers",
      constituents: "Constituents",
      drillHint: "Click a tile to see that sector's constituents",
      prevPage: "Prev",
      nextPage: "Next",
      leader: "Leader",
      upDown: "Up/Down",
      boardNoDrill: "No constituent data available for this sector",
      pages: "pages",
      hintSort: "Click to sort, click again to reverse; empty rows go last",
      freeLimit: "THS exposes only the first 5 pages anonymously; sign in for the rest",
      localScan: "local scan",
      estimated: "est.",
      hintLimitUp: "Number of stocks that closed at their upper price limit and stayed sealed.",
      hintBroke: "Broke limit: stocks that touched the upper limit intraday but failed to close sealed. A larger number means limit-ups were weaker.",
      hintLimitDown: "Number of stocks that closed at their lower price limit.",
      hintFirstBoard: "First board: limit-up today with no preceding consecutive limit-up days. Equals limit-ups minus consecutive boards.",
      hintLadder: "Consecutive boards: limit-up stocks grouped by how many sessions in a row they have hit the limit. 3 boards = three consecutive sessions.",
      hintBoardUp: "The 10 industry sectors with the largest gains today, ranked by sector change.",
      hintBoardDown: "The 10 industry sectors with the largest losses today, ranked by sector change.",
      peekHint: "Open detail and chart",
      timeout: "Request timed out",
      retry: "Retry",
      quoteMissing: "No quote available for this stock (Tencent may not cover its code)",
      change: "Change",
      changePct: "Change %",
      hintPrice: "Latest traded price. After close, the last trade of the day.",
      hintChange: "Change = last − previous close.",
      hintChangePct: "Change % = change ÷ previous close. Use this, not the absolute change.",
      hintPrevClose: "Previous close, also the base for today's change percentage.",
      hintOpen: "First traded price today.",
      hintHigh: "Highest traded price today.",
      hintLow: "Lowest traded price today.",
      hintAvgPrice: "Amount ÷ volume: today's volume-weighted average price.",
      hintAmplitude: "Amplitude = (high − low) ÷ previous close. Measures intraday range, not direction.",
      hintVolume: "Shares traded today, in lots (1 lot = 100 shares).",
      hintStockAmount: "Value traded today. Read alongside volume.",
      hintVolRatio: "Volume ratio = today's per-minute volume ÷ the 5-day average per-minute volume. Above 1 means heavier volume.",
      hintTurnover: "Turnover = volume ÷ free float. How actively the float changed hands.",
      hintPe: "P/E (TTM) = price ÷ trailing twelve-month EPS.",
      hintPeDyn: "Forward P/E, annualized from current-period earnings.",
      hintPeStatic: "Static P/E, based on last year's earnings.",
      hintPb: "P/B = price ÷ book value per share.",
      hintTotalCap: "Total market cap = price × total shares.",
      hintFloatCap: "Float market cap = price × tradable shares.",
      hintOrderDiff: "Order imbalance = top-5 bid volume − top-5 ask volume.",
      hintOuter: "Outer volume: aggressive buys that hit the ask.",
      hintInner: "Inner volume: aggressive sells that hit the bid.",
      hintLimitUpPrice: "Today's upper price limit.",
      hintLimitDownPrice: "Today's lower price limit.",
      hintFromHigh: "How far the last price is below today's high.",
      hintFromLow: "How far the last price is above today's low.",
      hintToLimitUp: "How much more it must rise to reach the upper limit.",
      hintToLimitDown: "How much more it must fall to reach the lower limit.",
      hintVsAvg: "Last price relative to today's average price.",
      hintOrderRatio: "Order ratio = (bids − asks) ÷ (bids + asks), from -100% to +100%.",
      hintBids: "Top-5 bids: resting buy prices and sizes. Large sizes often act as support.",
      hintAsks: "Top-5 asks: resting sell prices and sizes. Large sizes often act as resistance.",
      hintRange: "Intraday position: where the last price sits between today's low (0%) and high (100%).",
      fundTag: "Fund",
      searchHint: "Search stocks by code or name, or on-exchange funds (ETF/LOF) such as 510300.",
      fromImage: "Read a screenshot",
      hintFromImage: "Read a broker screenshot: paste it in, get the codes and names back, tick the ones you want and add them without typing. For a holdings screenshot, tick 持有 on the right as well.",
      imgDrop: "Paste a screenshot (Ctrl+V), drop it here, or click to pick a file",
      imgBusy: "Reading the image…",
      imgOff: "No Chinese OCR on this machine: it uses the built-in Windows OCR, which needs the Chinese (Simplified) language pack.",
      imgNone: "No stocks found in that image. Try cropping to just the watchlist rows.",
      imgFound: "Found {n}",
      imgUnmatched: "{n} more lines matched nothing",
      imgAdd: "Add to watchlist ({n})",
      imgAdding: "Adding…",
      imgAdded: "Added {n}",
      imgAddedHeld: ", {n} marked as held",
      imgAllPresent: "Already in the watchlist; only the held mark was added",
      imgClose: "Hide",
      imgHintCode: "matched by code",
      imgHintName: "matched by name",
      cost: "Cost",
      shares: "Shares",
      mv: "Value",
      weight: "Weight",
      totalRow: "Total",
      hintMv: "Value = shares × price. It is what the position is worth, not what it earned.",
      hintWeight: "Weight = this position's value ÷ all held positions' value. Only rows marked held are counted.",
      todayPnl: "Today P/L",
      holdPnl: "Total P/L",
      alertLow: "Low alert",
      alertHigh: "High alert",
      alertCol: "Alerts",
      hintAlertCol: "Set price alerts for this stock (low / high / change % / back to cost). Opens under the row; AI can prefill a set for you to adjust",
      aiFill: "AI fill",
      aiFilling: "AI filling…",
      hintAiFill: "Fill alert levels from this stock's support and resistance; values land in the edit fields for you to adjust, not saved directly",
      aiPickAi: "Picked by AI from support/resistance",
      aiPickCode: "Filled from the nearest level (no model available)",
      aiFillFailed: "AI fill failed",
      todayBuyShort: "bought today",
      held: "Held",
      heldTag: "held",
      hintHeld: "Marks whether you currently hold this stock, to separate positions from names you only watch. P/L uses cost and shares only; this flag does not affect it.",
      staleTag: "prev close",
      hintStale: "This quote is from the previous trading day, so today's P/L is hidden instead of showing yesterday's move.",
      nextRefresh: "refresh",
      hintMeter: "Seconds until the next automatic refresh; the time on the right is when this data was fetched.",
      hintTodayBuy: "Tick if this position was opened today. Today's P/L will then be measured from your cost, not yesterday's close.",
      pollSec: "Refresh",
      seconds: "s",
      hintPoll: "Auto-refresh interval for the whole page.",
      enableNotify: "Enable desktop alerts",
      notifyOn: "Desktop alerts on",
      notifyDenied: "Notifications blocked; allow them in the site settings",
      notifyTradingOnly: "trading hours only",
      notifyHint: "Price alerts only fire while the market is open. After the close the price no longer moves, so an alert then could only report a crossing from hours ago — hence no alerts at the close, over lunch, at weekends or on holidays.",
      notifyUnsupported: "This environment does not support notifications",
      holdingsHint: "Press Edit at the end of a row to fill cost, shares, the held flag and price alerts; nothing is saved until you press Save.",
      notifyTitleLow: "below low alert",
      notifyTitleHigh: "above high alert",
      notifyTitleUp: "up past the alert %",
      notifyTitleDown: "down past the alert %",
      notifyTitleBack: "back above cost",
      alertPctUp: "Up % alert",
      alertPctDown: "Down % alert",
      alertBack: "Back to cost",
      hintAlertPct: "Triggers on today's change, in percentage points: 7 means alert at +7% or -7%",
      hintAlertBack: "Alerts once when the price returns above your cost; needs a cost price",
      hintAlertHit: "This alert is currently triggered (the notification has fired)",
      edit: "Edit",
      saveEdit: "Save",
      cancelEdit: "Cancel",
      holdingsEditing: "Editing this row: nothing is saved until you press Save.",
      analyzeFree: "Free analysis",
      anaBarTitle: "Analysis",
      anaBarHint: "Pick a watchlist stock above, then choose the free or paid tier — the verdict and charts appear here",
      anaPickPlaceholder: "Pick a stock…",
      anaBarClose: "Collapse",
      analyzePaid: "Paid analysis",
      analyzeFreeHint: "Local data only (quotes, bars, pattern stats, levels, market, quant engine). No Investoday call, 0 credits. Valuation, consensus, flows, filings, financial checks and the relative scorecard are not in this tier.",
      analyzePaidHint: "Adds Investoday valuation percentiles, consensus, flows, filings, financial checks, the buy/sell floors, and the four-dimension scorecard (how this stock ranks against its reference) that only they provide. ~73 credits (≈¥0.21) once; 0 when today's cache is already warm.",
      anaModeFree: "Free",
      anaModePaid: "Paid",
      anaModePaidCached: "Paid · cached",
      anaConfirmPaid: "Paid analysis fetches from Investoday once: about {n} credits (≈¥0.14). Nothing cached for this stock today; later clicks that day are 0.",
      anaConfirmYes: "Continue ({n} credits)",
      anaConfirmFree: "Switch to free analysis",
      anaTitle: "What to do today",
      anaLoading: "Calculating…",
      anaRecalc: "Recomputing for the {a}-day window; the numbers below are still the previous window — wait for them to swap",
      anaNarratingWait: "Numbers are ready; the model is reading this screen… {n}s elapsed (max thinking usually takes 1-2 minutes)",
      anaShowNumbersEarly: "Show the numbers now (model text follows)",
      anaFail: "Cannot compute",
      anaTimeoutHint: "A cold paid run measured 19.5–23.5s (73 credits, a dozen upstream blocks), so this pane waits up to 60s. "
        + "If it still times out the upstream is stuck — retry in a minute. The free pane only uses local market data and returns within a second",
      anaShort: "History too short for pattern frequencies (needs 30 daily bars)",
      anaIndexNote: "An index cannot be traded: this pane only gives position and pattern, no buy/sell action and no stop",
      anaActExit: "Today: exit all",
      anaActTrim: "Today: trim half",
      anaActHold: "Today: hold",
      anaActWait: "Today: wait",
      anaActNoAdd: "Today: do not add (gates not met)",
      anaActAdd: "Today: can add one step",
      anaActBuild: "Today: can open a trial",
      anaT1Badge: "Bought today — sellable tomorrow",
      hintT1: "A-share T+1: shares bought today cannot be sold today. Do this at tomorrow's open; it is not cancelled",
      anaYesAdd: "You can add now",
      anaNoAdd: "Do not add now",
      anaGates: "Four gates",
      anaWhere: "Levels",
      anaColWhat: "Pattern",
      intradayTitle: "Intraday: today's bar is not finished",
      intradayNote: "Historical counts are unaffected (those bars are complete). Two things still move: the pattern that hits today may change before the close because volume is incomplete, and the volume ratio is understated in the morning. Treat the verdict as final only after the close.",
      anaWinCol: "Chance up",
      anaNCol: "Samples",
      // ---- model narration (P3). Wording keeps it apart from anything computed
      narrTitle: "Model read",
      narrHistory: "Past reads",
      hintNarrHistory: "Earlier verdicts for this stock, summary only; one per day per tier",
      narrBadge: "Model-written · not computed",
      narrHint: "A model translating this screen's numbers into plain words. Verdicts, levels and odds all come from code; this section only explains them.",
      narrMake: "Generate",
      narrRetry: "Regenerate",
      narrRefetch: "Refetch data",
      narrRefetchHint: "Ignore today's cached data, fetch once more from the vendor (about 49 quota, ≈¥0.14), and regenerate the note. Use it only when the numbers look wrong.",
      narrPaidNote: "The text below is not paid data — it is written by your local model. It reads the paid sections in the facts table, "
        + "but this text does not consume investoday credits (only data fetching does, 73 per run). The code-computed verdict is above.",
      narrFreeNote: "Free mode: only local quotes and historical statistics. Valuation, consensus, flows, filings and financial checks were not purchased, so questions like \"is it expensive\", \"what do institutions think\" or \"any accounting red flags\" will answer \"not enough data\". Use Paid analysis for those.",
      narrLoading: "Generating… (about ten seconds)",
      narrNoModel: "No default model is configured in this profile",
      narrFailed: "Failed",
      narrEmpty: "The model returned nothing usable this time; try again",
      narrSkipped: "{n} line(s) skipped: they contained digits or ids absent from the table",
      narrVoice: "Tone check: {a} spot(s) did not follow this verdict's wording ({b})",
      narrDecT: "What this call costs and when it stops holding",
      narrPathsT: "What to do on each path",
      narrWhyT: "Why",
      narrAdvT: "Five questions",
      advWhy: "Why",
      narrGateHead: "Statement-level gate",
      narrDowngraded: "model was more optimistic; lowered to match the statements",
      narrSellGateHead: "Business-level gate",
      narrSellDowngraded: "model was more optimistic; lowered to match the business",
      narrSellGateHits: "{n} signs of deterioration",
      advBuy: "Buy at this price?",
      advAdd: "Add to it?",
      advSell: "Sell or hold?",
      advHold: "How long to hold?",
      advRisk: "What to watch",
      narrObsT: "What to watch",
      narrGlossT: "Terms",
      narrMeta: "{a}s · {b}",
      narrIvQuota: " · {n} quota used",
      narrIvCached: " · cached today, no quota used",
      narrIvPartial: " · some blocks failed, this result is not cached; retrying will charge again",
      narrIvNoKey: " · no data-vendor key, fundamentals omitted",
      narrIvQuotaGone: " · data-vendor quota exhausted, fundamentals omitted",
      anaCICol: "Range",
      anaBaseCol: "Random day",
      hintAnaWin: "How often it went up after this pattern. Meaningless unless compared with the Random day column.",
      hintAnaN: "Independent samples after removing overlap; several consecutive hits count once. Below 15 no verdict is given.",
      hintAnaCI: "95% confidence interval. If it straddles the Random day column, the pattern is indistinguishable from buying at random.",
      hintAnaBase: "How often this stock went up from a random day over the same horizon. The control group.",
      lvLo20: "20-bar low",
      lvLo60: "60-bar low",
      lvHi60: "60-bar high",
      lvMa20: "20-day average",
      lvMa60: "60-day average",
      lvAtr1: "1 average swing below price",
      lvAtr2: "2 average swings below price",
      lvVp: "densest traded price",
      lvCost: "your cost",
      lvAtr3: "3 ATR above (no closer resistance)",
      lvAtrDown: "1 ATR below",
      lvStop: "stop level",
      lvStopCap: "stop (tightened)",
      lvEntry: "add trigger",
      lvCostLine: "your cost (entry price, not a market level)",
      lvBelow: "Below price (possible support)",
      lvAbove: "Above price (possible resistance)",
      anaHold: "hold",
      anaColVerdict: "Verdict",
      anaHideRaw: "Hide data",
      anaShowRaw: "Show all data",
      gateEdge: "Edge over base rate",
      gatePos: "Level far enough",
      gateTrigger: "Trigger present",
      gateRatio: "R:R >= 2:1",
      judgePos: "edge",
      judgeNeg: "trap",
      judgeNone: "no difference",
      judgeTiny: "too few",
      eraAll: " · all history",
      eraRecent: " · recent 3y",
      holdTitle: "Hold or exit",
      anaColWhy: "Trigger",
      anaPattern: "Pattern",
      anaRule: "Rule",
      anaHistory: "History",
      holdHold: "Keep holding",
      holdTrim: "Trim half",
      holdStop: "Exit now",
      holdWhyHoldA: "Hold while the close stays above",
      holdWhyHoldB: "; exit if it breaks",
      holdWhyStopA: "Close is below the stop at",
      holdWhyStopB: ", the rule says exit",
      holdWhyTrimA: "In profit and the close broke MA10 at",
      holdWhyTrimB: ", trailing rule says trim half",
      costA: "Your cost",
      floatLoss: "down",
      floatGain: "up",
      unlockTitle: "What would unlock an add",
      unlockCaveat: "If one gate flips, the other three must be recomputed that day — being true today does not carry over.",
      pathTitle: "Median move after this pattern, by horizon",
      pathWhy: "This is the historical path shape, not advice on how many days to hold.",
      unitD: "d",
      unitW: "w",
      afterD: " trading days later",
      afterW: " weeks later",
      ruleC1: "Closes above MA20, volume above 1.5x the prior 5-day average, and up more than 2%.",
      ruleC2: "Closes within 2% of MA20 with volume below 0.8x the prior 5-day average.",
      ruleC3: "Closed above MA20 the day before and closes below it today.",
      ruleC4: "Down more than 15% over 20 bars (20% on weekly).",
      reasonNoSample: "Too few historical samples for the pattern that hit today.",
      reasonTinyA: "This pattern appeared only",
      reasonTinyB: "times here — too few to call a direction, so no add zone either.",
      reasonSeenA: "This pattern appeared",
      reasonSeenB: "times here;",
      reasonSeenC: "of them were up",
      reasonSeenD: " later, at",
      reasonCmpNone: "no difference, so no edge",
      reasonCmpPos: "clearly better than random, so it is an edge",
      reasonCmpNeg: "clearly worse than random, do not add on it",
      gEdgeNone: "same as random",
      gEdgePos: "clearly better than random",
      gEdgeNeg: "clearly worse than random",
      gNoSample: "no pattern hit",
      gTiny: "too few samples (n=",
      gPosOk: "below price, more than 1 ATR away",
      gPosNo: "no support far enough below",
      gTrigOk: "holds today",
      anaNoHit: "no pattern hit today",
      anaStuck: "blocked by",
      anaAddZone: "Add zone",
      anaStop: "Stop",
      anaTarget: "Target",
      anaNoZone: "No add zone qualifies now",
      anaExpand: "Show all",
      anaCollapse: "Collapse",
      anaHist: "Pattern frequencies",
      anaBarLegend: "Bar = up share　Line = baseline",
      hintAnaBar: "How far the bar passes the line is the edge over baseline; shorter means a disadvantage. Sample size and interval are in the table below.",
      anaLevels: "Levels",
      anaBaseShort: "base",
      anaWhy: "Frequency is not probability; a CI that straddles the base rate is no signal.",
      hintAna: "All four must hold: edge better than base, level at least 1 ATR away, a trigger, and R:R >= 2:1. If any fails, no zone is returned.",
      // ---- Today's decision and the three paths (2026-10-22)
      decTitle: "Today's call",
      decAction: "What to do",
      exitStopNote: "This EV is recomputed from today close; it is not what holding would have returned",
      histLine: "Long-term: last {a}, price above {b}% of closes",
      histFromHigh: "From that high",
      liqLine: "Can it absorb your order: {a} of volume per day; your order is {b} of that (smaller is safer)",
      liqLineNoPos: "Tradability: avg {a}/day (add share count for the ratio)",
      wcChanged: "Changed: {a} → {b}",
      wcSame: "Unchanged: still {a} (also {b})",
      decRisk: "Risk unit",
      decMore: "Where these five numbers come from",
      statRisk: "Risk per share (1R)",
      statRatio: "Odds (gain ÷ loss)",
      statBeWin: "Break-even win rate",
      statEv: "Average per trade",
      statSize: "Max position",
      rulerStop: "Stop",
      rulerCost: "Your cost",
      rulerNow: "Last",
      rulerUp: "Target",
      decRiskNote: "This {a} is one risk unit (1R): if the stop at {b} is hit, that is the per-share loss. Every “0.97R / -0.02R” below is measured in it",
      decRatio: "Reward / risk",
      decBeWin: "Break-even win rate (net of the neither-barrier branch)",
      decEv: "Expected value",
      decSize: "Position cap",
      decSizeDisc: "shrunk for the index",
      decHeld: "You hold this stock: the action above is about the existing position.",
      decEmpty: "You do not hold this stock: the action above is about whether to build one.",
      decVeto: "Positive on the full sample, negative in the current market bucket, so the call was downgraded one step.",
      decRiskVeto: "Blocked by an announcement: {b} in {a}. No entries or adds while that holds. It is about the event, not the price.",
      decConsensus: "Consensus target {a} is {b}% below the price: no upside seen, so a standard position becomes a trial position.",
      decRevision: "The latest note moved its target {a}, {b}: the sell side is cutting, so a standard position becomes a trial position.",
      decFinanceBlock: "The statements carry {a} hard defects ({b}), so this step waits. It is about the business, not the price.",
      ocCounts: "About {a} of 10 win {b} R",
      ocDotWin: "W",
      ocDotLose: "L",
      ocDotFlat: "F",
      bulletAct: "Hit upper first",
      bulletGap: "gap",
      bulletPoint: "pt",
      bulletAria: "Hit upper first {a}% vs break-even {b}%",
      ocTotal: "Net {n} R",
      ocMoney: "about {a}% of capital at {b}% risk per trade",
      ocStreak: "You must survive a {a}-trade losing streak (chance {b}%)",
      ocNote: "Assumes you act at the barriers and exit at the horizon otherwise; these are ten repeats of one setup, not ten different stocks — trades on the same stock are correlated, so real streaks are lumpier",
      brTitle: "In one line",
      bbTitle: "For and against (including what failed)",
      pnTitle: "What holding feels like (the path, not a forecast)",
      wtTitle: "What waiting costs",
      bbBull: "For",
      bbFlat: "Neutral",
      bbBear: "Against",
      bbUnk: "Not enough samples",
      bbNoData: "Not checked",
      bbNote: "{a} for, {b} against — counts do not decide anything: the filing and financials are gates, the rest is context",
      opTitle: "Four ways side by side",
      opXAxis: "Left is loss, right is gain (CNY)",
      ssNearest: "Closest to now",
      opOdds: "Odds",
      opJourney: "中位第 {a} 天到 · 路上最深 {b}%",
      opCardP: "Odds of {n}",
      opCardMoney: "If it happens: {n} for this row",
      opCardDo: "What to do: {n}",
      opCardNoText: "No narration this time — follow the rules in the fact sheet",
      opCardHint: "Click any path below to see its odds, its money, the ride there, and what to do",
      opJourneyFlat: "路上最深 {a}%",
      opOddsHint: "Each row measures a different thing — read the definition with the number:",
      opMae: "Median worst drawdown along the way",
      opWhat: "Action",
      opUp: "If up first (CNY)",
      opDown: "If down first (CNY)",
      opEv: "Expected (CNY)",
      opClick: "Click a row to see its three paths",
      opDetail: "{a}: expected {b} yuan; the bars below are its three paths",
      opBarUp: "Hits the top first",
      opBarDown: "Hits the bottom first",
      opBarFlat: "Hits neither",
      opFlatUnknown: "No sample for the neither bucket; that path counts as zero, so the expected value reads a bit high",
      ocTitle: "If you did this ten times",
      invTitle: "One thing that changes the call",
      invPrice: "{a} → the call becomes {b}",
      invIndex: "SSE above {a} → the call becomes {b}",
      invWhen: "{a} → the call becomes {b}",
      invNone: "No trigger price — there is no edge here, nothing to watch",
      invFinance: "the next report fixes the defects",
      invEvent: "the announcement is resolved",
      invUp: "above",
      invDown: "below",
      ledgerTitle: "What the paid data did today",
      ledgerChanged: "{a} item(s) changed the call ({b}); the rest are reference only",
      ledgerNoChange: "Nothing changed the call here — {a} item(s) are reference only, so the verdict matches the free tier",
      ledgerFailed: "Paid data was not fetched this time, so this pane matches the free tier (missing, not useless)",
      ledgerObserve: "Reference only (shown, not used in the call)",
      ledgerVeto: "Veto",
      ledgerDown: "Downgrade",
      pvTitle: "Is the paid data worth it",
      pbTitle: "What to do in each case",
      pbClick: "Click to see this case on the bars above",
      anTitle: "类似的过去",
      edgeNote: "结论站在边缘：",
      scrBtn: "Scan today",
      scrLoading: "Scanning…",
      scrHint: "Ranks the watchlist by what deserves a look today. Site data only, no paid quota.",
      scrEdge: "edge",
      scrNoResult: "no result",
      scrFailed: "Scan failed: ",
      ssTitle: "Where to put the stop",
      ssUp: "Upside target",
      ssFixed: "fixed; only the stop moves",
      ssStop: "Stop",
      ssWin: "Hit up first",
      ssRatio: "Ratio",
      ssEv: "Expectancy",
      ssN: "N",
      ssNote: "Moving the stop mostly trades win-rate for ratio; expectancy barely moves. When the gap is small, pick the stop you can sleep with.",
      anNote: "这是案例，不是概率 —— 几个样本撑不起比例；要谈概率看上面那三条走法",
      anHead: "日期",
      anAfter: "之后 {n} 个交易日",
      anGap: "pattern distance {n} (smaller = closer)",
      pvGate: "Can veto",
      pvDown: "Can downgrade",
      pvObserve: "Display only",
      pvNull: "Measured: no edge",
      pvLogic: "Unmeasured: logic-based",
      pvUnmeasured: "Unmeasured: display only",
      pvChanged: "changed the call today",
      pvFoot: "{a} items: {b} can change the call, the rest are display only",
      pvFoot2: "{a} measured with no edge, {b} still unmeasured",
      decHzDiff: "The call changes with the holding period:",
      scTitle: "Three paths and their odds",
      hintSc: "The current up and down distances are applied to every historical close, counting which side was touched first. Windows do not overlap, so n is smaller than the bar count.",
      scUp: "High first",
      scDown: "Low first",
      scFlat: "Neither",
      scBoth: "Same-day both",
      scProb: "Odds",
      scAfterUp: "Of those that hit the high, still above the start at the end",
      scDownWorse: "How much lower after the stop",
      scDownWorseV: "median lowest close before the end is {n} below the stop",
      scDownBack: "{n} of the stop-outs later recovered above the start (the cost of discipline, not a mistake)",
      scAfterDown: "Of those that hit the low, still below the start at the end",
      dgTitle: "Stock scorecard — four scores from an outside provider, not our own verdict",
      dgTotal: "Overall",
      dgFin: "Fundamentals",
      dgTech: "Technicals",
      dgEmotion: "Sentiment",
      dgInd: "Theme",
      dgRef: "ref",
      dgUp: "{n} above",
      dgDown: "{n} below",
      dgFlat: "on par",
      dgDiag: "Highest is {a}, lowest is {b}",
      dgNote: "the reference is not a peer average (measured: the \"theme\" reference is 53.06 for media, food & beverage, banks and power equipment alike, and fundamentals all sit near 60), so read it as a scale only",
      recTitle: "Time to get back to your cost",
      scSynK: "What this price is",
      scSynV: "An ATR stand-in, not your original stop: that one is already broken and now sits above the price, so it can no longer measure how far down the next leg goes",
      recIn10: "within 10 sessions",
      recIn20: "within 20 sessions",
      recN: "(over {n} historical samples)",
      recTiny: "small sample ",
      actRealize: "realize",
      actSaveDown: "save",
      actForgoUp: "forgo",
      actOutK: "sell all {n} sh",
      actTrimK: "trim half ({n} sh)",
      actTotalK: "total by the stop {n}",
      actAddK: "add {n} sh",
      actCostK: "cost becomes {n}",
      actLossK: "loss at the stop {n}",
      actAddNoK: "adding",
      actAddNoV: "the four gates are not met - see the add section",
      scDays: "median day {n}",
      scFlatRet: "Median move by the end in this path",
      scClick: "Click a row for the action and what follows",
      scActHeld: "What to do",
      scActUpHeld: "Take the profit here: cut half, let the trailing stop manage the rest. Do not add at this price.",
      scActUpEmpty: "The overhead supply got absorbed. Chasing here is a different trade than this one; this trade's entry has already passed.",
      scActDownHeld: "Stop out. Do not move the stop lower; do it once and the whole rule set is dead.",
      scActDownEmpty: "This is the 'wait for a lower price' case. Check whether the setup still exists when it gets there; do not pre-place the order.",
      scActFlatHeld: "Hold and let price choose. The cost of this path is your capital staying locked up.",
      scActFlatEmpty: "Keep waiting. Guessing direction in the middle of the range has the worst odds.",
      scRegime: "Market bucket",
      scRegimeHint: "This bucket can only downgrade the call, never upgrade it: a few dozen samples cannot argue you into a trade, only out of one.",
      scNoTree: "Not enough history for this stock to compute this section.",
      scSample: "n",
      scNeed: "Break-even win rate for this reward/risk: {n}",
      scHzCall: "Call for the {n}-day window",
      scHzEv: "expectancy",
      scHzN: "samples",
      scHzDiffers: "differs from the {n}-day default",
      scHzSameAsDefault: "same as the default",
      decBuild: "Build (in parts)",
      decTrial: "Probe size only",
      decAdd: "Add one tranche",
      decHold: "Hold",
      decTrim: "Cut half",
      decExit: "Exit",
      decWait: "Do nothing for now",
      c1Name: "Breakout",
      c2Name: "Pullback",
      c3Name: "Break below MA",
      c4Name: "Oversold",
      crashTitle: "Quote desk render error",
      crashHint: "Send this message to the developer. The data is fine; the UI layer failed.",
      crashWhere: "Failed at: ",
      blockCrash: " failed to render",

      pagePrev: "Prev",
      pageNext: "Next",
      marketAmount: "Market turnover",
      hintAmount: "Total traded value of all stocks today (stocks only, excluding indices and ETFs).",
      hintBreadth: "Distribution of advancing and declining stocks across the whole market.",
      kline: "Chart",
      minute: "Intraday",
      kMin: "Intraday",
      minPrice: "P",
      minAvg: "Avg",
      minBase: "Prev",
      minOpen: "Open",
      minNoon: "Noon",
      minPm: "PM",
      minClose: "Close",
      kOpen: "O",
      kHigh: "H",
      kLow: "L",
      kClose: "C",
      zoomHint: "Ctrl+wheel to zoom · drag to pan",
      kDay: "Daily",
      kWeek: "Weekly",
      kMonth: "Monthly",
      trading: "Trading",
      closed: "Closed",
      breakTime: "Market closed",
      preOpen: "Pre-open",
      up: "Up",
      down: "Down",
      flat: "Flat",
      sources: "Sources",
      settings: "Settings",
      empty: "No symbols yet — search above to add one.",
      colorScheme: "Up/down colors",
      auto: "Follow theme",
      redUp: "Red up",
      greenUp: "Green up",
      density: "Row height",
      anaTrailMode: "Trailing exit rule",
      anaTrailProfit: "Profitable positions only (default)",
      anaTrailAlways: "Regardless of P&L, trim when MA10 breaks",
      anaStopBase: "Stop basis",
      anaStopCost: "Nearer of cost and 20-bar low (default)",
      anaStopLevel: "20-bar low only (technical)",
      anaRuleTag: "Rules in use",
      ruleTagProfit: "trailing only on profit",
      ruleTagAlways: "trailing ignores P&L",
      ruleTagCost: "stop near cost or low",
      ruleTagLevel: "stop technical only",
      hintAnaTrail: "Trailing exits are meant for positions in profit. Switching to regardless-of-P&L makes a losing position trim on an MA10 break too: stricter, but you give up the no-cut-loss constraint.",
      hintAnaStop: "By default the stop is max(20-bar low, cost x 0.95) minus one ATR; whichever breaks first is the real stop. Technical-only ignores cost: closer to the chart, easier to get shaken out.",
      comfortable: "Comfortable",
      compact: "Compact",
      pillIndex: "Pill index",
      pillShow: "Show the pill",
      hintPillShow: "Turn it back on here after closing it. The pill is the draggable strip in the top-right corner showing one index plus the watchlist up/down counts.",
      hidePill: "Hide the pill (turn it back on in settings)",
      pillResetPos: "Reset pill position",
      hintPillReset: "Use this when the pill was dragged off screen: it clears the saved coordinates so the pill returns to the bottom-right corner.",
      pillOpen: "Click to expand: holdings today's move and index switch; press and drag to move it",
      pillHeld: "Holding",
      pillUnit: "",
      pillTotal: "Total",
      pillNoHeld: "No watchlist stock is marked as held yet — tick \"held\" in the watchlist and it shows up here",
      pillWatch: "Watchlist",
      pillNoWatch: "Nothing else in the watchlist besides the held ones",
      pillWatchMore: "{n} more not listed (see the desk page for all)",
      pillNotInList: "held stock(s) not in the watchlist, not counted",
      pillPrev: "Previous index (←)",
      pillNext: "Next index (→)",
      pillFoot: "Swipe left/right or ← → to switch index · click the pill to close",
      save: "Save",
      saved: "Saved",
      remove: "Remove",
      clearPos: "Cleared",
      clearPosConfirm: "Confirm?",
      clearPosHint: "Clear cost, shares, today's and holding P&L, and the low/high price alerts for this stock; it stays in the watchlist. Click again to confirm.",
      migrate: "Import watchlist from the old plugin",
      configPath: "Config file",
      ivKey: "Investoday API key (paid tier, optional)",
      hintIvKey: "Needed for paid analysis. Leave empty to stay free (0 credits). The key lives in your local config and is never echoed back",
      ivKeySet: "set",
      ivKeyUnset: "not set",
      ivKeyPh: "Paste key (write-only)",
      ivKeySave: "Save key",
      ivKeyReg: "No key? Sign up ↗",
      newGroup: "New group",
      delGroup: "Delete group",
      delGroupConfirm: "Confirm delete?",
      delGroupWatch: "\"All\" cannot be deleted: it aggregates every group, and the pill and P&L totals look it up",
      watchLocked: "\"All\" cannot be renamed: it aggregates every stock that appears in any group",
      hintNewGroup: "Creates an empty group; add stocks to it with the search box above",
      renameGroup: "Rename",
      hintRename: "Enter saves, Esc discards",
      hintDblRename: "Double-click to rename",
      renameEmpty: "The name cannot be empty — an empty tab cannot be clicked",
      hintDelGroup: "Deletes the group only — cost, shares and alerts stay. Click twice.",
      diagTitle: "Data sources",
      diagSnapshot: "Last snapshot",
      diagOk: "OK",
      diagBad: "Down",
      diagFails: "failures",
      diagRetryUnit: "s to retry",
      diagClient: "Client entry",
      diagWired: "in the boot graph",
      diagNotWired: "not in the boot graph — check dsh.client in package.json",
      hintDiag: "Each source tracks its own health: repeated failures trip a cooldown, then it retries. Check here first when numbers look wrong.",
      snapshot: "snapshot",
      height: "Top board",
      stale: "stale",
      stock: "Name",
      price: "Last",
      pct: "Chg",
      turnover: "Turn",
      amount: "Amount",
      avgDay: "Day avg",
      avgWeek: "Week avg",
      avgMonth: "Month avg",
      hintAvgDay: "Today's volume-weighted average price (amount ÷ volume), straight from Tencent. A last price above it means today's buyers are, on average, still in profit.",
      hintAvgWeek: "This week (from Monday, including today): each day's close weighted by that day's volume. Not the weekly candle — a weekly bar only carries open/high/low/close and volume, no average.",
      hintAvgMonth: "Same rule as the weekly average, from the 1st of this month.",
      avgUnavailable: "Weekly/monthly average unavailable (no daily bars returned), not zero",
      hintSector: "Industry of this stock (Eastmoney classification). ETFs have no industry, so none is shown.",
      sectorIndustry: "Industry",
      sectorArea: "Region",
      sectorConcept: "Concepts",
      volume: "Volume",
      prevClose: "Prev close",
      open: "Open",
      high: "High",
      low: "Low",
      avgPrice: "Avg",
      amplitude: "Amplitude",
      volRatio: "Vol ratio",
      orderDiff: "Order diff",
      peDyn: "P/E (dyn)",
      peStatic: "P/E (static)",
      pb: "P/B",
      totalCap: "Market cap",
      floatCap: "Float cap",
      outer: "Outer",
      inner: "Inner",
      gPrice: "Price",
      gVolume: "Turnover",
      gValuation: "Valuation",
      gOrderbook: "Order book",
      bids: "Bid 5",
      asks: "Ask 5",
      gLimit: "Limits",
      close: "Collapse",
      pe: "P/E (TTM)",
      gPosition: "Position",
      fromHigh: "From high",
      fromLow: "From low",
      toLimitUp: "To limit up",
      toLimitDown: "To limit down",
      vsAvg: "Vs avg",
      orderRatio: "Bid/ask ratio",
    };
    //#endregion

    //#region 样式
    // 只用 --dsw-alias-* 主题变量，不写字面色值：深浅色切换不需要用户手动操作。
    // 涨跌色是行情刚需（红涨绿跌是 A 股惯例），所以单列两个自定义属性，
    // 由 data-up 属性在根节点上切换，而不是散落在各处写死。
    const CSS = `
/* 涨跌色走 state 令牌而不是写死十六进制：写死的话切到深色主题会偏暗看不清。
   语义上红=error、绿=success 是凑巧对上，真正的好处是这两个令牌 requiresLightAndDark，
   由 DSH 按当前主题换值。A 股习惯红涨绿跌，所以默认 up 取 error、down 取 success。 */
.skd-root{--skd-dim:var(--dsw-alias-label-secondary);--skd-up:var(--dsw-alias-state-error-primary);--skd-down:var(--dsw-alias-state-success-primary);--skd-flat:var(--skd-dim);
  color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5}
.skd-root[data-scheme="green-up"]{--skd-up:var(--dsw-alias-state-success-primary);--skd-down:var(--dsw-alias-state-error-primary)}
.skd-up{color:var(--skd-up)}.skd-down{color:var(--skd-down)}.skd-flat{color:var(--skd-flat)}
.skd-num{font-variant-numeric:tabular-nums;font-feature-settings:"tnum"}
.skd-page{display:flex;flex-direction:column;gap:14px;padding:16px 18px 28px;min-width:0;
  height:100%;box-sizing:border-box;overflow-y:auto;overscroll-behavior:contain}
.skd-head{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
.skd-h1{font-size:16px;font-weight:600;margin:0}
.skd-meta{font-size:12px;color:var(--skd-dim)}
.skd-card{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.skd-card-h{display:flex;align-items:center;gap:8px;padding:9px 12px;border-bottom:1px solid var(--dsw-alias-border-l1);
  font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.skd-card-b{padding:6px 0}
.skd-tbl{width:100%;border-collapse:collapse}
/* 换手/成交额换成三条均价后自选表变宽了：窄窗口下横向滚动，
   而不是让最右边那列「编辑」被挤出可视区、点不到 */
.skd-tblwrap{overflow-x:auto}
    /* 自选表：固定高度的窗口，表格在里面上下滚 —— 不再「左右翻页」。
       高度按 8 行算（行 28px × 8 + 表头 26px + 合计 30px），矮屏用 48vh 兜住：
       既不会把整页撑长，也不会在笔记本上半屏就看不着合计。 */
    /* 高度取 8 行左右：10 行在笔记本上会把下面的按钮挤走，用户反馈「有点太长」 */
    .skd-htblwrap{max-height:min(300px,48vh);overflow:auto;overscroll-behavior:contain}
    /* 表头吸顶、合计行贴底：滚动时这两个参照物不能跟着跑，否则滚到第 20 行
       就不知道自己在看哪一列、也算不了总账 */
    .skd-htblwrap thead th{position:sticky;top:0;z-index:2;background:var(--dsw-alias-bg-layer-1);
      box-shadow:inset 0 -1px 0 var(--dsw-alias-border-l2)}
    .skd-htblwrap tfoot td{position:sticky;bottom:0;z-index:2}
    /* 行尾操作列（编辑 / 保存 / 清仓 / 移除）钉在右边：
       表格比左栏宽是常态，横着滚到别处时这几个键也得点得到 ——
       用户反馈「点击编辑后看不到操作栏」，根因就是它跟着横向滚动跑掉了 */
    .skd-htbl thead th:last-child,.skd-htbl tbody td:last-child,.skd-htbl tfoot td:last-child{
      position:sticky;right:0;z-index:3;background:var(--dsw-alias-bg-layer-1);
      box-shadow:inset 1px 0 0 var(--dsw-alias-border-l2)}
    .skd-htbl thead th:last-child{z-index:4}
/* 表头可点排序。按钮长在 th 里，去掉边框背景只留文字，
   否则每个表头都会变成一个方框，比表头本身还显眼 */
.skd-th-sort{appearance:none;border:0;background:none;padding:0;margin:0;font:inherit;
  color:var(--skd-dim);cursor:pointer;white-space:nowrap}
.skd-th-sort:hover{color:var(--dsw-alias-label-primary)}
.skd-th-sort[data-dir="asc"],.skd-th-sort[data-dir="desc"]{color:var(--dsw-alias-label-primary);font-weight:600}
.skd-tbl th{font-weight:400;font-size:11px;color:var(--skd-dim);text-align:right;
  padding:4px 10px;white-space:nowrap}
.skd-tbl th:first-child{text-align:left}
.skd-tbl td{padding:5px 10px;text-align:right;white-space:nowrap;border-top:1px solid var(--dsw-alias-border-l1)}
.skd-tbl td:first-child{text-align:left}
.skd-tbl tbody tr:hover{background:var(--dsw-alias-bg-layer-2)}
/* 合计行：贴在表底，比数据行重一档，且只加一条上边框把它和数据分开 */
.skd-tbl tfoot td{padding:6px 10px;text-align:right;white-space:nowrap;font-weight:600;
  border-top:2px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.skd-tbl tfoot td:first-child{text-align:left}
.skd-dim{color:var(--skd-dim)}
.skd-root[data-density="compact"] .skd-tbl td{padding:2px 10px}
.skd-root[data-density="compact"] .skd-card-b{padding:2px 0}
.skd-name{display:flex;align-items:center;gap:6px;min-width:0}
.skd-code{font-size:11px;color:var(--skd-dim)}
.skd-tag{font-size:10px;padding:0 5px;border-radius:4px;background:var(--dsw-alias-bg-layer-2);
  color:var(--skd-dim);line-height:16px}
/* 付费档标成品牌色：免费/付费两个按钮长得一样，只有这枚标签能在面板里区分它们 */
.skd-tag[data-paid="1"]{color:var(--dsw-alias-brand-primary);background:transparent;
  box-shadow:inset 0 0 0 1px var(--dsw-alias-brand-primary)}
/* 所属板块：比 .skd-code 再淡一点，不让它跟股票名抢注意力；不换行，
   否则「半导体设备」这种四字行业名会被挤成两行把行高顶开 */
.skd-sector{font-size:10px;color:var(--skd-dim);opacity:.85;white-space:nowrap;
  max-width:6.5em;overflow:hidden;text-overflow:ellipsis}
/* 名称做成按钮：整行挂 onClick 键盘用户永远聚焦不到 */
.skd-name-btn{appearance:none;border:0;background:none;padding:0;font:inherit;color:inherit;
  cursor:pointer;text-align:left;border-radius:5px}
.skd-name-btn:hover{color:var(--dsw-alias-brand-primary)}
.skd-stock{padding:0 3px;font-size:inherit;font-weight:400;line-height:inherit}
.skd-d{margin:10px 10px 6px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;
  background:var(--dsw-alias-bg-layer-1);overflow:hidden}
.skd-d-hd{display:flex;align-items:center;gap:8px;padding:9px 12px;flex-wrap:wrap;
  border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2)}
.skd-d-name{font-weight:600}
.skd-d-stamp{font-size:11px;color:var(--skd-dim);margin-left:auto}
.skd-d-groups{display:flex;flex-wrap:wrap}
.skd-d-g{flex:1 1 176px;min-width:176px;padding:9px 12px;
  border-right:1px solid var(--dsw-alias-border-l1);border-bottom:1px solid var(--dsw-alias-border-l1)}
.skd-d-gt{font-size:11px;color:var(--skd-dim);margin-bottom:6px}
.skd-d-r{display:flex;justify-content:space-between;gap:10px;font-size:12px;line-height:19px}
.skd-d-k{color:var(--dsw-alias-label-secondary)}
.skd-d-board{padding:9px 12px}
.skd-d-ratio{display:flex;justify-content:space-between;gap:10px;font-size:12px;
  line-height:19px;margin-bottom:6px}
.skd-d-pos{padding:9px 12px;border-top:1px solid var(--dsw-alias-border-l1)}
/* 位置条用品牌色而不是红绿：它表示「处在当日区间的哪个位置」，不表示涨跌 */
.skd-rng{height:6px;border-radius:3px;background:var(--dsw-alias-bg-layer-2);margin:4px 0 8px;overflow:hidden}
.skd-rng-f{height:100%;background:var(--dsw-alias-brand-primary);border-radius:3px}
.skd-d-lv{display:inline-block;vertical-align:top;min-width:132px;margin-right:22px}
.skd-d-lvt{font-size:11px;color:var(--skd-dim);margin-bottom:5px}
.skd-d-lvr{display:flex;justify-content:space-between;gap:10px;font-size:12px;line-height:18px}
.skd-d-lvv{color:var(--dsw-alias-label-secondary)}
.skd-idx{display:flex;flex-wrap:wrap;gap:6px}
.skd-idx-i{flex:1 1 138px;min-width:138px;border:1px solid var(--dsw-alias-border-l1);border-radius:9px;
  padding:8px 11px;background:var(--dsw-alias-bg-layer-1);
  /* 它是一个 button：把这几个 UA 默认值复位，否则会出现灰底和居中文字 */
  appearance:none;font:inherit;text-align:left;color:inherit;cursor:pointer;min-width:138px}
.skd-idx-i:hover{border-color:var(--dsw-alias-brand-primary)}
.skd-idx-i:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.skd-idx-i[data-active="1"]{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 1px var(--dsw-alias-brand-primary) inset}
.skd-idx-n{font-size:12px;color:var(--dsw-alias-label-secondary);display:flex;justify-content:space-between;gap:8px}
.skd-idx-v{font-size:18px;font-weight:600;margin-top:2px}
.skd-idx-s{font-size:12px;margin-top:1px}
.skd-breadth{display:flex;flex-direction:column;gap:7px;padding:11px 12px}
.skd-bar{display:flex;height:8px;border-radius:4px;overflow:hidden;background:var(--dsw-alias-bg-layer-2)}
.skd-bar-u{background:var(--skd-up)}.skd-bar-d{background:var(--skd-down)}.skd-bar-f{background:var(--dsw-alias-state-idle-primary)}
.skd-legend{display:flex;gap:14px;font-size:12px;flex-wrap:wrap}
/* 涨跌家数 + 全市场成交额：两段，比原来省一行 */
.skd-breadth{padding:9px 12px;display:flex;flex-direction:column;gap:8px}
.skd-bar-slim{height:6px}
.skd-brow{display:flex;gap:12px;align-items:baseline;justify-content:space-between;flex-wrap:wrap;font-size:12px}
.skd-brow-h{white-space:nowrap}
.skd-brow-h b{font-weight:700;font-variant-numeric:tabular-nums}
.skd-bamt{white-space:nowrap;color:var(--dsw-alias-label-primary)}
.skd-bamt b{font-size:14px;font-weight:700;font-variant-numeric:tabular-nums;margin:0 1px}
/* 大盘指数 + 涨跌家数一行：左宽右窄 */
.skd-row2{display:grid;grid-template-columns:minmax(0,1fr) minmax(240px,300px);gap:14px;align-items:start}
/* 点开指数明细时切单列：K 线挤在左半边不如让它占满 */
.skd-row2[data-peek="1"]{grid-template-columns:minmax(0,1fr)}
@media (max-width:760px){.skd-row2{grid-template-columns:minmax(0,1fr)}}
.skd-rows{padding:8px 12px;display:flex;flex-direction:column;gap:6px}
.skd-row{display:grid;grid-template-columns:1fr auto auto;gap:8px;align-items:baseline;font-size:12.5px}
.skd-row-r{text-align:right;white-space:nowrap}
/* 板块格子：一屏能看到十几个板块，强弱靠底色与数字大小直接读出来，不用逐行比数字 */
.skd-btabs{display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:8px 12px 2px}
.skd-btab{appearance:none;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;
  background:var(--dsw-alias-bg-layer-1);color:var(--skd-dim);
  font:inherit;font-size:12px;padding:4px 11px;cursor:pointer;display:inline-flex;align-items:center;gap:5px}
/* 选中态刻意不用 brand-primary 填底 + #fff 文字：这个主题没有 on-brand 前景色令牌，
   而 brand-primary 在大面积填充时偏浅，白字压上去就是白底白字（用户报的「选谁谁白」）。
   跟 .skd-tab[data-on="1"] 一样，把强调色只用在描边上，文字仍取 label-primary。 */
.skd-btab[data-on="1"]{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-brand-primary);
  color:var(--dsw-alias-label-primary);font-weight:600}
.skd-btab:disabled{opacity:.45;cursor:not-allowed}
.skd-btab-n{font-size:10.5px;opacity:.75}
.skd-bhint{margin-left:auto;font-size:11px}
.skd-bgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:8px;padding:10px 12px}
.skd-bcell{appearance:none;text-align:left;display:flex;flex-direction:column;gap:2px;
  border:1px solid var(--dsw-alias-border-l1);border-radius:9px;padding:8px 9px;
  background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);
  font:inherit;cursor:pointer;min-width:0;overflow:hidden}
/* 底色只有浏览器支持 color-mix 时才生效，不支持就退回上面的 layer-1，不会变成透明块 */
/* 底色与数字颜色只依赖 data-d，取值必须是 up/down/flat 三个纯值（见 dirKey 的注释） */
.skd-bcell[data-d="up"]{background:color-mix(in srgb, var(--skd-up) 18%, var(--dsw-alias-bg-layer-1))}
.skd-bcell[data-d="down"]{background:color-mix(in srgb, var(--skd-down) 18%, var(--dsw-alias-bg-layer-1))}
/* 炸板既不是涨也不是跌：用警示色，别让人把它误读成红/绿 */
.skd-bcell[data-d="warn"]{background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 15%, var(--dsw-alias-bg-layer-1))}
.skd-bcell[data-d="flat"]{background:var(--dsw-alias-bg-layer-2)}
.skd-bcell:hover{border-color:var(--dsw-alias-brand-primary)}
.skd-bcell:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.skd-bcell[data-active="1"]{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 1px var(--dsw-alias-brand-primary) inset}
.skd-bcell:disabled{cursor:not-allowed;opacity:.55}
.skd-bcell-n{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.skd-bcell-v{font-size:16px;font-weight:600;font-variant-numeric:tabular-nums;line-height:1.15}
.skd-bcell[data-d="up"] .skd-bcell-v{color:var(--skd-up)}
.skd-bcell[data-d="down"] .skd-bcell-v{color:var(--skd-down)}
.skd-bcell[data-d="warn"] .skd-bcell-v{color:var(--dsw-alias-state-warn-primary)}
.skd-bcell-s{font-size:10.5px;color:var(--skd-dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 上市板块标记。创业板用警示色描边：用户明确说过买不了创业板，必须第一眼分出来 */
.skd-mkt{display:inline-block;margin-left:5px;padding:0 4px;border-radius:3px;font-size:10px;line-height:1.5;
  border:1px solid var(--dsw-alias-border-l2);color:var(--skd-dim);vertical-align:1px;white-space:nowrap}
.skd-mkt[data-mkt="创业板"]{border-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-primary)}
.skd-mkt[data-mkt="科创板"]{border-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-primary)}
.skd-peek{margin:0 10px 10px}
/* 持仓表的可编辑单元格：窄一点，别把表撑爆 */
.skd-htbl .skd-hcell{width:86px;padding:2px 6px;font-size:12px;text-align:right}
.skd-hold-hint{padding:6px 12px}
.skd-htbl .skd-hval{display:inline-block;min-width:40px;color:var(--dsw-alias-label-primary)}
.skd-htbl td:empty::after{content:"—";color:var(--skd-dim)}
/* 成本价格子里附一个「今买」勾选框 */
.skd-costcell{display:inline-flex;align-items:center;gap:5px}
/* 持有标记列。窄列，不跟行情数字抢宽度 */
.skd-htbl .skd-heldcol{width:44px;text-align:center;padding:2px 4px}
/* 持有标记用品牌色描边而不是填充：填充色在这套主题里只能当描边用，
   填满再配白字正是之前「点上去按钮变全白」那个坑 */
.skd-tag-held{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.skd-heldedit{display:inline-flex;align-items:center;justify-content:center;cursor:pointer}
/* 「能不能加仓」块：默认只占两行结论，展开后才长成表。
   右栏最窄时约 300px，所以表格不给固定列宽，靠内容自己挤 */
.skd-ana { margin-top: 12px; border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 10px; }
.skd-ana-hd { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
/* 付费前的确认条：用品牌色描边，跟普通提示区分开，别让人以为是又一段说明文字 */
.skd-ana-confirm{border:1px solid var(--dsw-alias-brand-primary);border-radius:6px;
  padding:8px 10px;margin:8px 0;background:var(--dsw-alias-bg-layer-2)}
.skd-ana-confirm-t{font-size:12px;line-height:1.6;margin-bottom:6px}
/* 换档重算的提示：一条，不占一块，也不挡下面的数 */
.skd-recalc{color:var(--dsw-alias-state-warn-primary)}
.skd-ana-confirm-b{display:flex;gap:8px;flex-wrap:wrap}
.skd-ana-t { font-weight: 600; }
.skd-ana-verdict { font-size: 12px; color: var(--dsw-alias-state-error-primary); }
.skd-ana-verdict.skd-ana-pass { color: var(--dsw-alias-state-success-primary); }
.skd-ana-four { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.skd-ana-chip { font-size: 12px; padding: 1px 6px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l1); }
.skd-ana-yes { color: var(--dsw-alias-state-success-primary); border-color: currentColor; }
.skd-ana-no { color: var(--dsw-alias-state-error-primary); border-color: currentColor; }
.skd-ana-warn { color: var(--dsw-alias-state-warn-primary); }
.skd-ana-intraday { margin: 6px 0 2px; padding: 6px 8px; border-radius: 6px; border: 1px solid var(--dsw-alias-state-warn-primary); }
.skd-ana-intraday-t { font-size: 12px; color: var(--dsw-alias-state-warn-primary); font-weight: 600; }
.skd-ana-intraday-n { font-size: 11px; color: var(--dsw-alias-label-secondary); line-height: 1.6; margin-top: 2px; }
.skd-ana-reason { font-size: 12px; line-height: 1.65; margin-top: 8px; color: var(--dsw-alias-label-primary); }
.skd-ana-kv { display: grid; grid-template-columns: 58px 1fr; gap: 2px 8px; font-size: 12px; padding: 2px 0; }
.skd-ana-k { color: var(--dsw-alias-label-secondary); }
.skd-ana-v { line-height: 1.6; }
/* 依据那一行：它是一句话而不是一个数，颜色压一档才不会跟数值混成同一层。
   这个类之前在持仓块里用过却没定义，等于写了不生效 */
.skd-ana-rule { color: var(--dsw-alias-label-secondary); font-size: 11.5px; line-height: 1.6; }
.skd-ana-gate { display: grid; grid-template-columns: 12px 76px 1fr; align-items: baseline; gap: 6px; font-size: 12px; padding: 3px 0; }
.skd-ana-mark { width: 12px; flex: none; }
.skd-ana-gname { flex: none; min-width: 88px; }
.skd-ana-gwhy { color: var(--dsw-alias-label-secondary); }.skd-ana-line { font-size: 12px; color: var(--dsw-alias-label-secondary); margin-top: 6px; }
.skd-ana-sec { margin-top: 10px; }
/* 模型解读：整块用虚线边框圈起来，视觉上把「模型写的」与「代码算的」隔开 */
.skd-narr { border: 1px dashed var(--dsw-alias-border-l1); border-radius: 6px; padding: 6px 8px; }
.skd-narr-hd { display: flex; align-items: center; gap: 6px; }
.skd-narr-sp { flex: 1; }
.skd-narr-badge { font-size: 10px; padding: 1px 5px; border-radius: 3px; color: var(--dsw-alias-label-secondary); border: 1px solid var(--dsw-alias-border-l1); }
.skd-narr-body { margin-top: 4px; }
.skd-narr-sum { font-size: 13px; line-height: 1.6; margin-top: 2px; }
.skd-narr-g { margin-top: 6px; }
.skd-narr-gt { font-size: 11px; color: var(--dsw-alias-label-secondary); }
/* 五问五格：答案占一行大字，理由折进 details（原型 440 行那一段的排法） */
.skd-adv-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px 10px;margin:4px 0 6px}
.skd-adv-cell{padding:6px 8px;border-radius:3px;background:var(--dsw-alias-bg-layer-1);
  border:1px solid var(--dsw-alias-border-l1)}
.skd-adv-cell .skd-adv-q{font-size:10.5px;letter-spacing:.06em;color:var(--skd-dim)}
.skd-adv-cell .skd-adv-v{font-size:17px;line-height:1.25;margin:1px 0 2px}
.skd-adv-why{font-size:11px}
.skd-adv-why > summary{cursor:pointer;color:var(--skd-dim);list-style:none}
.skd-adv-why > summary::-webkit-details-marker{display:none}
.skd-adv-why > summary::before{content:"▸ ";font-size:9px}
.skd-adv-why[open] > summary::before{content:"▾ "}
.skd-adv-why p{margin:3px 0 0;line-height:1.5;color:var(--dsw-alias-label-primary)}
.skd-narr-li { font-size: 11.5px; line-height: 1.55; color: var(--dsw-alias-label-primary); padding-left: 10px; position: relative; }
.skd-narr-li::before { content: "·"; position: absolute; left: 2px; color: var(--dsw-alias-label-secondary); }
/* 结论的代价那一段：它紧跟在摘要下面，是「同一件事的另一半」，所以加一条左边线把它压成附注 */
.skd-narr-dec { margin-top: 6px; padding-left: 6px; border-left: 2px solid var(--dsw-alias-border-l1); }
/* 三种走法：每行「走法 + 该怎么办」，概率在它上面那张概率图上，这里不重复数字 */
.skd-narr-paths { margin-top: 6px; }
.skd-path-row { display: grid; grid-template-columns: 62px 1fr; gap: 6px; align-items: baseline; padding: 1px 0; }
.skd-path-sc { font-size: 11px; color: var(--dsw-alias-label-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.skd-psc-up { color: var(--dsw-alias-state-success-primary); }
.skd-psc-down { color: var(--dsw-alias-state-error-primary); }
.skd-path-t { font-size: 12px; line-height: 1.6; }
.skd-narr-term { font-weight: 600; }
.skd-narr-cav { margin-top: 6px; }
/* 历史留档：一行一天，只显示日期与一句话结论 */
.skd-narr-hist { margin-top: 8px; border-top: 1px dotted var(--dsw-alias-border-l1); padding-top: 6px; }
.skd-narr-hi { display: flex; gap: 8px; align-items: baseline; font-size: 11.5px; padding: 2px 0; }
.skd-narr-hs { color: var(--dsw-alias-label-secondary); flex: 0 0 auto; font-variant-numeric: tabular-nums; }
.skd-narr-hq { color: var(--dsw-alias-label-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 五问：一行一问，问题名 + 结论徽标 + 一句话依据。徽标只说方向，
   不给「强烈/一般」这种程度词 —— 程度由正文里的样本与编号交代 */
.skd-adv { margin-top: 8px; display: flex; flex-direction: column; gap: 6px; }
.skd-adv-row { border-top: 1px solid var(--dsw-alias-border-l1); padding-top: 6px; }
.skd-adv-hd { display: flex; align-items: center; gap: 6px; }
.skd-adv-q { font-size: 12px; font-weight: 600; }
.skd-adv-v { font-size: 10px; padding: 1px 6px; border-radius: 3px; border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); }
.skd-adv-v-ok { color: var(--dsw-alias-state-success-primary); border-color: var(--dsw-alias-state-success-primary); }
.skd-adv-v-warn { color: var(--dsw-alias-state-warn-primary); border-color: var(--dsw-alias-state-warn-primary); }
/* 「不行」「清仓」是答案里最重的一档，不能和「数据不够」一样只是一块淡灰 —— 以前就这样，越重的结论越看不见 */
.skd-adv-v-no { color: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-primary); }
.skd-adv-v-muted { opacity: .75; }
/* 一句话：整屏的入口，用户原话「应该更加清晰，可以加点边框呀、颜色」。
   它原来只是几行灰字，和下面的明细混在一起 —— 加了左边一道竖条与浅底，
   扫一眼就能认出「这是结论」，不必先读字 */
.skd-brief { border: 1px solid var(--dsw-alias-border-l1); border-left: 3px solid var(--dsw-alias-brand-primary);
  border-radius: 6px; background: var(--dsw-alias-bg-layer-2); padding: 8px 10px; margin-bottom: 10px; }
.skd-brief .skd-d-gt { font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-primary); }
/* 每句一行，句前一个小圆点：句子之间是并列的，不是段落 */
.skd-brief-l { position: relative; padding-left: 10px; line-height: 1.55; }
.skd-brief-l::before { content: ""; position: absolute; left: 2px; top: .62em; width: 4px; height: 4px;
  border-radius: 50%; background: var(--dsw-alias-label-secondary); }
/* T+1 那一句要能一眼撞上：它是「这条动作今天做不了」的提醒 */
.skd-brief-l[data-br="BR.t1"] { color: var(--dsw-alias-state-warn-primary); font-weight: 600; }
.skd-brief-l[data-br="BR.t1"]::before { background: var(--dsw-alias-state-warn-primary); }
/* 动作徽标：减 / 清仓用红，可买可加用绿，持有等用默认色 */
/* 支持与反对的彩条：四段比例，段里不写字（与概率图同一套规矩） */
.skd-bb-bar{display:flex;height:10px;margin:2px 0 8px;border-radius:2px;overflow:hidden;
  border:1px solid var(--dsw-alias-border-l1)}
.skd-bb-seg-u{background:var(--skd-up)}
.skd-bb-seg-d{background:var(--skd-down)}
.skd-bb-seg-f{background:var(--dsw-alias-state-idle-primary)}
.skd-bb-seg-u-unk{background:var(--dsw-alias-border-l2)}
.skd-ana-bear { color: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-primary); }
.skd-ana-t1 { margin-left: 6px; font-size: 10px; font-weight: 400; padding: 0 4px; border-radius: 3px;
  border: 1px solid var(--dsw-alias-state-warn-primary); color: var(--dsw-alias-state-warn-primary); }
/* 个股诊断：四条「本股得分 vs 参照值」对照条。参照是一条竖线，填色条比它长就是高于参照 */
.skd-dg-row { display: grid; grid-template-columns: 56px 1fr 84px 62px; gap: 6px; align-items: center; padding: 2px 0; }
.skd-dg-k { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.skd-dg-bar { position: relative; height: 8px; border-radius: 4px; background: var(--dsw-alias-bg-layer-2); overflow: hidden; }
.skd-dg-fill { position: absolute; left: 0; top: 0; bottom: 0; background: currentColor; opacity: .55; border-radius: 4px; }
.skd-dg-ref { position: absolute; top: -1px; bottom: -1px; width: 1px; background: var(--dsw-alias-label-secondary); opacity: .9; }
.skd-dg-total { display: flex; align-items: baseline; gap: 6px; font-size: 12px; margin: 2px 0 6px; }
.skd-dg-total b { font-size: 15px; font-variant-numeric: tabular-nums; }
.skd-dg-v { font-size: 11px; font-variant-numeric: tabular-nums; }
.skd-dg-v b { font-size: 12px; }
.skd-dg-r { font-size: 10px; color: var(--skd-dim); margin-left: 4px; }
.skd-dg-d { font-size: 11px; text-align: right; font-variant-numeric: tabular-nums; }
.skd-adv-v-info { color: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); }
.skd-adv-t { font-size: 12px; line-height: 1.65; margin-top: 2px; color: var(--dsw-alias-label-primary); }
/* 报表层判定那一行：虚线分隔，让它看起来像「脚注」而不是第六问 */
.skd-adv-gate { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 8px;
  padding-top: 6px; border-top: 1px dashed var(--dsw-alias-border-l1);
  font-size: 11px; color: var(--dsw-alias-label-secondary); }
.skd-adv-gate-n { opacity: .9; }
.skd-ana-tbl { width: 100%; border-collapse: collapse; font-size: 11px; font-variant-numeric: tabular-nums; }
.skd-ana-tbl th { text-align: right; font-weight: 500; color: var(--dsw-alias-label-secondary); padding: 2px 4px; }
.skd-ana-tbl th:first-child { text-align: left; }
.skd-ana-tbl td { text-align: right; padding: 2px 4px; border-top: 1px solid var(--dsw-alias-border-l1); }
.skd-ana-tbl td:first-child { text-align: left; }
/* 频率柱状图：柱子按结论上色；基准竖线用虚线，避免和柱子的边混成一条 */
.skd-bars { margin: 4px 0 6px; }
.skd-bars-hd { font-size: 10.5px; color: var(--dsw-alias-label-secondary); padding-bottom: 3px; }
.skd-bar-row { display: grid; grid-template-columns: 118px 1fr 46px; align-items: center; gap: 6px; padding: 1px 0; }
.skd-bar-name { font-size: 11px; color: var(--dsw-alias-label-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.skd-bar-track { position: relative; height: 10px; border-radius: 3px; background: var(--dsw-alias-bg-layer-2); }
.skd-bar-fill { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 3px; background: var(--dsw-alias-label-secondary); }
.skd-bar-row[data-judge="pos"] .skd-bar-fill { background: var(--dsw-alias-state-success-primary); }
.skd-bar-row[data-judge="neg"] .skd-bar-fill { background: var(--dsw-alias-state-error-primary); }
.skd-bar-base { position: absolute; top: -2px; bottom: -2px; width: 0; border-left: 1px dashed var(--dsw-alias-label-secondary); }
.skd-bar-val { font-size: 10.5px; text-align: right; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
/* 今日决策：动作那一行要比其它行显眼，它是整屏唯一的「结论」 */
.skd-dec .skd-ana-kv { align-items: baseline; }
/* 头条：动作是这一屏唯一需要一眼看到的东西，字号比正文大三倍
   版面顺序照原型：动作 → 一句话 → T+1 → 价位尺 → 五个数 → 折叠的算式 */
.skd-hero{position:relative;padding-left:10px;margin-bottom:8px}
.skd-hero-tone{position:absolute;left:0;top:2px;bottom:2px;width:3px;border-radius:2px;background:var(--dsw-alias-border-l2)}
.skd-hero-tone.skd-ana-yes{background:var(--skd-up)}
.skd-hero-tone.skd-ana-no{background:var(--skd-down)}
.skd-hero-tone.skd-ana-warn{background:var(--dsw-alias-state-warn-primary)}
.skd-hero-k{font-size:11px;letter-spacing:.16em;color:var(--skd-dim)}
.skd-hero-act{font-size:32px;line-height:1.1;margin:4px 0 6px;font-weight:600;display:flex;align-items:baseline;gap:10px}
.skd-hero-act small{font-size:12px;font-weight:400;color:var(--skd-dim);letter-spacing:0}
.skd-hero-note{margin:0;font-size:12.5px;color:var(--dsw-alias-label-secondary);line-height:1.55}
.skd-hero-t1{display:inline-block;margin-top:7px;padding:1px 7px;border:1px solid var(--dsw-alias-state-warn-primary);
  color:var(--dsw-alias-state-warn-primary);border-radius:3px;font-size:11px;cursor:help}
/* 价位尺：图上不写字，号码在图例里 */
.skd-ruler{margin:12px 0 2px}
.skd-ruler-svg{width:100%;height:auto;display:block}
.skd-ruler-axis{stroke:var(--dsw-alias-border-l2);stroke-width:1}
.skd-ruler-down{fill:var(--skd-down);opacity:.16}
.skd-ruler-up{fill:var(--skd-up);opacity:.16}
.skd-ruler-stop{stroke:var(--skd-down);stroke-width:1.4}
.skd-ruler-upmark{stroke:var(--skd-up);stroke-width:1.4}
.skd-ruler-cost{stroke:var(--skd-dim);stroke-width:1;stroke-dasharray:3 3}
.skd-ruler-now{fill:var(--dsw-alias-label-primary)}
.skd-ruler-lg{display:flex;flex-wrap:wrap;gap:2px 12px;margin-top:4px;font-size:11px;color:var(--skd-dim)}
.skd-ruler-k{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
.skd-ruler-k i{width:8px;height:8px;border-radius:1px;display:inline-block;flex:none}
.skd-ruler-k i.u-stop{background:var(--skd-down)}
.skd-ruler-k i.u-cost{width:0;height:10px;border-radius:0;border-left:2px dashed var(--skd-dim)}
.skd-ruler-k i.u-now{background:var(--dsw-alias-label-primary);border-radius:50%}
.skd-ruler-k i.u-up{background:var(--skd-up)}
/* 五个数：一行五格，格线分开，扫一眼是一排数字而不是一段话 */
/* 十个小方块：一行放得下，块里只写一个字，颜色即方向 */
/* 四种做法的双向柱：中线是 0，左亏右赚，右侧一列写期望 */
.skd-opt-x{margin:6px 0 8px}
.skd-opt-x-hd{display:flex;justify-content:space-between;font-size:10.5px;color:var(--skd-dim);margin-bottom:3px}
.skd-opt-x-row{display:grid;grid-template-columns:64px 1fr 62px;align-items:center;gap:8px;
  padding:3px 2px;border-radius:3px;cursor:pointer}
.skd-opt-x-on{background:var(--dsw-alias-bg-layer-2)}
.skd-opt-x-name{font-size:11.5px;color:var(--dsw-alias-label-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.skd-opt-x-track{position:relative;height:14px;background:var(--dsw-alias-bg-layer-1);
  border:1px solid var(--dsw-alias-border-l1);border-radius:2px;overflow:hidden}
.skd-opt-x-zero{position:absolute;left:50%;top:0;bottom:0;width:1px;background:var(--dsw-alias-border-l2)}
.skd-opt-x-up{position:absolute;left:50%;top:0;bottom:0;background:var(--skd-up);opacity:.55}
.skd-opt-x-down{position:absolute;right:50%;top:0;bottom:0;background:var(--skd-down);opacity:.55}
.skd-opt-x-num{position:absolute;top:50%;transform:translateY(-50%);font-size:10px;
  font-family:ui-monospace;text-decoration:none}
.skd-opt-x-num-up{left:calc(50% + 4px);color:var(--skd-up)}
.skd-opt-x-num-down{right:calc(50% + 4px);color:var(--skd-down)}
.skd-opt-x-ev{font-size:11.5px;text-align:right}
/* 止损对照的迷你条：同一列里比大小，不给绝对刻度 */
.skd-ss-cell{display:inline-flex;align-items:center;gap:6px;justify-content:flex-end;width:100%}
.skd-ss-mini{display:inline-block;height:5px;min-width:1px;border-radius:1px;background:var(--dsw-alias-brand-primary);opacity:.45}
.skd-ss-mini-dim{background:var(--dsw-alias-label-secondary);opacity:.45}
.skd-ss-chip{margin-left:6px;font-size:10px;padding:0 4px;border-radius:2px;
  border:1px solid var(--dsw-alias-border-l2);color:var(--skd-dim)}
.skd-oc-dots{display:grid;grid-template-columns:repeat(10,1fr);gap:4px;margin:6px 0 4px}
.skd-oc-dot{display:flex;align-items:center;justify-content:center;height:24px;border-radius:2px;
  font-size:11px;border:1px solid var(--dsw-alias-border-l2);color:var(--skd-dim);background:transparent}
.skd-oc-dot-win{color:var(--skd-up);border-color:var(--skd-up)}
.skd-oc-dot-lose{color:var(--skd-down);border-color:var(--skd-down)}
/* 门槛子弹图：一根轨道、一条门槛线，不画第二根轴 */
.skd-bullet{margin:8px 0 2px}
.skd-bullet-track{position:relative;height:14px;border-radius:2px;
  background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1)}
.skd-bullet-fill{position:absolute;left:0;top:0;bottom:0;background:var(--dsw-alias-brand-primary);opacity:.35;border-radius:2px}
.skd-bullet-need{position:absolute;top:-4px;bottom:-4px;width:2px;background:var(--dsw-alias-state-warn-primary);
  border-radius:1px;transform:translateX(-1px)}
.skd-bullet-lg{display:flex;gap:14px;flex-wrap:wrap;font-size:11px;color:var(--skd-dim);margin-top:5px}
/* 两栏网格：宽的时候两张图并排，窄的时候自己落成一列 */
.skd-ana-body{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));
  gap:10px 14px;align-items:start}
.skd-ana-body > *{min-width:0}
.skd-ana-body > .skd-dec,.skd-ana-body > .skd-brief,.skd-ana-body > .skd-pv,
.skd-ana-body > .skd-narr,.skd-ana-body > .skd-ana-why,.skd-ana-body > .skd-ana-more,
.skd-ana-body > .skd-recalc,.skd-ana-body > .skd-ana-idx{grid-column:1/-1}
.skd-stats{display:flex;margin:10px 0 2px;border-top:1px solid var(--dsw-alias-border-l1);border-bottom:1px solid var(--dsw-alias-border-l1)}
.skd-stat{flex:1 1 0;min-width:0;padding:6px 8px;border-right:1px solid var(--dsw-alias-border-l1)}
.skd-stat:last-child{border-right:none}
.skd-stat b{display:block;font-size:15px;line-height:1.25;font-variant-numeric:tabular-nums}
.skd-stat span{display:block;font-size:10px;color:var(--skd-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* 折叠区：算式与出处都在这里，默认收起 */
.skd-ana-more{margin-top:10px;font-size:12px}
.skd-ana-more>summary{cursor:pointer;color:var(--skd-dim);font-size:11px}
.skd-ana-more[open]>summary{margin-bottom:4px}

/* 改口行：与其它 skd-meta 同字号，次要信息只靠 skd-dim 区分 */
.skd-wc { display: flex; flex-wrap: wrap; gap: 2px 6px; }
.skd-wc[data-wc="1"] { color: var(--dsw-alias-label-primary); }
/* 三种走法：可点的概率条。行本身是按钮，选中态用底色 + 内描边，
   不用边框 —— 加边框会让三行的宽度差一像素，条的长度就不能横向比了 */
.skd-sc { margin-top: 8px; }
.skd-sc-hd { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
/* 三种走法合成一根 100% 的条：一眼看出「哪一边的份量大」，点哪段看哪段 */
.skd-op-stack { display: flex; height: 22px; border-radius: 3px; overflow: hidden; margin: 2px 0 6px; }
.skd-op-seg { display: flex; align-items: center; justify-content: center; font-size: 10.5px; color: var(--dsw-alias-label-primary);
  cursor: pointer; border: 0; padding: 0; min-width: 2px; font-variant-numeric: tabular-nums;
  transition: filter .12s; }
.skd-op-seg:hover { filter: brightness(1.12); }
.skd-op-seg[data-on="1"] { box-shadow: inset 0 0 0 2px var(--dsw-alias-label-primary); }
.skd-op-seg-up { background: var(--dsw-alias-state-success-primary); }
.skd-op-seg-flat { background: var(--dsw-alias-label-secondary); }
.skd-op-seg-down { background: var(--dsw-alias-state-error-primary); }
/* 可点的两处以前完全没有样式：点下去什么都没变，看起来就像不可点。
   这不是美观问题 —— 界面上明明能点、却没有可点的样子，等于把功能藏起来了。
   统一用「悬停变底色 + 选中描边」这一套，与 .skd-sc-row 的选中态一致。 */
/* 筛选结果行同理：能点、但没有可点的样子 */
.skd-scr-row { cursor: pointer; border-radius: 3px; padding: 2px 4px; }
/* 一行两段：上面是数，下面是「凭什么」。理由折行时缩进对齐，不顶到代码列下面 */
.skd-scr-main { display: flex; flex-wrap: wrap; gap: 6px; align-items: baseline; }
.skd-scr-why { font-size: 11px; line-height: 1.5; padding-left: 2px; margin-top: 1px; }
.skd-scr-row:hover { background: var(--dsw-alias-bg-layer-2); }
.skd-pb-row, .skd-op-bar-row { border-radius: 3px; transition: background .12s; }
.skd-pb-click { cursor: pointer; }
.skd-pb-click:hover, .skd-op-bar-row:hover { background: var(--dsw-alias-bg-layer-2); }
.skd-pb-on, .skd-op-bar-on { background: var(--dsw-alias-bg-layer-2); box-shadow: inset 0 0 0 1px var(--dsw-alias-brand-primary); }
/* 状态直接挂在 data-* 上：以后改选中态只要改属性，样式自动跟上，不会出现「属性变了、样式没变」 */
.skd-op-bar-row[data-op-bar-on="1"], .skd-pb-row[data-pb-sel="1"] {
  background: var(--dsw-alias-bg-layer-2); box-shadow: inset 0 0 0 1px var(--dsw-alias-brand-primary); }
/* 三格条的选中态：属性名是 data-op-seg-on，选择器必须照着它写，
   写错就成了「点了没反应」—— 上一版 CSS 用 [data-on] 就是这么错的，已改 */
.skd-op-seg[data-op-seg-on="1"] { box-shadow: inset 0 0 0 2px var(--dsw-alias-label-primary); }
/* 概率详情块：以前没有底色，与上面的三格条糊在一起 */
.skd-op-detail { margin-top: 6px; padding: 6px; border-radius: 3px; background: var(--dsw-alias-bg-layer-2); }
.skd-op-odds { font-variant-numeric: tabular-nums; }
.skd-sc-tabs { display: flex; gap: 4px; margin-left: auto; }
.skd-sc-tabs .skd-btn[data-on="1"] { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
.skd-sc-rows { margin-top: 6px; display: flex; flex-direction: column; gap: 2px; }
/* 堆叠条：三档概率合成一根 100% 的条，段内写字，段外靠悬停 */
.skd-sc-stack{display:flex;height:22px;margin:8px 0 10px;border-radius:2px;overflow:hidden;
  border:1px solid var(--dsw-alias-border-l1)}
.skd-sc-seg{cursor:pointer;transition:filter .16s}
.skd-sc-seg:hover{filter:brightness(1.1)}
.skd-sc-seg-up{background:var(--skd-up)}
.skd-sc-seg-flat{background:var(--dsw-alias-state-idle-primary)}
.skd-sc-seg-down{background:var(--skd-down)}
.skd-sc-row { display: grid; grid-template-columns: 62px 1fr 96px; align-items: center; gap: 6px;
  padding: 3px 4px; border-radius: 3px; cursor: pointer; }
.skd-sc-row:hover { background: var(--dsw-alias-bg-layer-2); }
.skd-sc-row[data-sel="1"] { background: var(--dsw-alias-bg-layer-2); box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l1); }
.skd-sc-name { font-size: 11.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.skd-sc-track { position: relative; height: 14px; border-radius: 3px; background: var(--dsw-alias-bg-layer-2); }
.skd-sc-fill { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 3px; background: var(--dsw-alias-label-secondary); }
.skd-sc-row[data-sc="up"] .skd-sc-fill { background: var(--dsw-alias-state-success-primary); }
.skd-sc-row[data-sc="down"] .skd-sc-fill { background: var(--dsw-alias-state-error-primary); }
/* 虚线是盈亏平衡胜率：上沿那根条短于它，就说明这个赔率不值当 */
.skd-sc-be { position: absolute; top: -3px; bottom: -3px; width: 0; border-left: 1px dashed var(--dsw-alias-state-warn-primary); }
.skd-sc-val { font-size: 11px; text-align: right; font-variant-numeric: tabular-nums; }
.skd-sc-n { font-style: normal; color: var(--dsw-alias-label-secondary); font-size: 10px; }
.skd-sc-detail { margin-top: 6px; padding: 6px; border-radius: 3px; background: var(--dsw-alias-bg-layer-2); }
.skd-sc-detail .skd-ana-kv { display: grid; grid-template-columns: 62px 1fr; gap: 6px; align-items: baseline; }
.skd-sc-foot { margin-top: 6px; }
.skd-sc-regime { margin-top: 4px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.skd-ana-lv { display: grid; grid-template-columns: 1fr 56px 56px; align-items: baseline; gap: 6px; font-size: 11px; padding: 1px 0; }
.skd-ana-lvname { color: var(--dsw-alias-label-primary); }
.skd-ana-sub2 { font-size: 11px; color: var(--dsw-alias-label-secondary); margin: 4px 0 1px; }
.skd-block-err { border: 1px solid var(--dsw-alias-state-error-primary); border-radius: 8px; padding: 8px 10px; }
.skd-ana-cost { margin-top: 6px; padding-top: 4px; border-top: 1px dashed var(--dsw-alias-border-l1); }
.skd-ana-sub { color: var(--dsw-alias-label-secondary); }
.skd-ana-why { margin-top: 8px; }
/* 行尾操作：两个小按钮并排，编辑态换成保存/取消，宽度别跳动 */
.skd-htbl .skd-actcol{white-space:nowrap;text-align:right;padding:2px 4px}
.skd-actbtns{display:inline-flex;align-items:center;gap:4px;justify-content:flex-end}
/* 上一交易日的行情：标签变暗，别和今天的数据混在一起看 */
.skd-tag-stale{opacity:.62;border-style:dashed}
/* 刷新倒计时 */
.skd-meter{display:inline-flex;align-items:center;gap:4px;font-size:11px;color:var(--skd-dim);white-space:nowrap;font-variant-numeric:tabular-nums}
.skd-meter b{font-weight:600;color:var(--skd-fg)}
.skd-meter-at{opacity:.75}
.skd-dot{width:6px;height:6px;border-radius:50%;background:var(--skd-ok);display:inline-block;flex:none}
.skd-dot[data-wait="1"]{background:var(--skd-warn);animation:skd-pulse 1s ease-in-out infinite}
@keyframes skd-pulse{0%,100%{opacity:1}50%{opacity:.25}}
.skd-todaybuy{display:inline-flex;align-items:center;gap:2px;font-size:10px;color:var(--skd-dim);cursor:pointer;white-space:nowrap}
.skd-todaybuy input{margin:0;width:11px;height:11px;cursor:pointer}
/* 下钻面板的身体：左名单 + 右详情 */
.skd-drill-body{padding:0 10px 10px}
.skd-drill-err{display:flex;align-items:center;gap:10px;padding:0 10px}
.skd-drill-err .skd-msg{padding:6px 0}
/* 左列表 / 右详情：两边同时可见，右侧跟随滚动 */
.skd-split{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(300px,1fr);gap:12px;align-items:start}
.skd-split-main{min-width:0}
.skd-split-side{min-width:0;position:sticky;top:6px}
.skd-split-side .skd-d{margin:0}
/* 三栏：表格 / 详情 / 分析。分析要放得下门槛与表格，所以给它比详情更宽的份额。
   窗口不够宽时不再三栏并排（每列只剩几个字），而是把表格提到上面一整行，
   下面仍然「详情 | 分析」左右并排 —— 用户要的就是这两块并排看得见，
   退回上下堆等于把它又塞回详情底下 */
.skd-split-3{grid-template-columns:minmax(340px,1.15fr) minmax(270px,0.8fr) minmax(300px,1fr)}
.skd-split-side2{max-height:calc(100vh - 80px);overflow:auto;overscroll-behavior:contain}
@media (max-width:1100px){
  .skd-split-3{grid-template-columns:minmax(0,1fr) minmax(0,1.1fr)}
  .skd-split-3 .skd-split-main{grid-column:1 / -1}
  .skd-split-3 .skd-split-side{grid-column:1;grid-row:2;position:static}
  .skd-split-3 .skd-split-side2{grid-column:2;grid-row:2;position:static;max-height:none}
}
@media (max-width:720px){.skd-split{grid-template-columns:1fr}.skd-split-side{position:static}}
/* 术语后面的小问号：鼠标一停看说明，不占版面 */
.skd-hint{display:inline-flex;align-items:center;justify-content:center;flex:0 0 13px;
  width:13px;height:13px;margin-left:4px;border-radius:50%;border:1px solid var(--dsw-alias-border-l2);
  font-size:9.5px;line-height:1;font-weight:700;color:var(--skd-dim);
  cursor:help;user-select:none;vertical-align:1px}
.skd-hint:hover{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.skd-bdrill{margin:2px 12px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:9px;
  background:var(--dsw-alias-bg-layer-1);overflow:hidden}
.skd-bdrill-hd{display:flex;gap:8px;align-items:center;padding:8px 10px;
  border-bottom:1px solid var(--dsw-alias-border-l1);flex-wrap:wrap}
.skd-bdrill-t{font-size:12.5px;font-weight:600;margin-right:auto}
.skd-btbl{margin:0}.skd-btbl td,.skd-btbl th{padding-left:10px;padding-right:10px}
.skd-pager{display:flex;gap:9px;align-items:center;justify-content:center;padding:9px 10px}
.skd-msg{padding:14px 12px;font-size:12px;color:var(--skd-dim)}
.skd-err{color:var(--dsw-alias-state-error-primary)}
.skd-src{display:flex;flex-wrap:wrap;gap:8px;font-size:11.5px;color:var(--skd-dim);align-items:center}
.skd-dot{width:6px;height:6px;border-radius:50%;display:inline-block;margin-right:4px;background:var(--dsw-alias-state-success-primary)}
.skd-dot[data-bad="1"]{background:var(--dsw-alias-state-error-primary)}
.skd-dot[data-warn="1"]{background:var(--dsw-alias-state-warn-primary)}
.skd-src-i{display:inline-flex;align-items:center}
.skd-input,.skd-select{appearance:none;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;
  background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;
  padding:5px 9px;min-width:0;box-sizing:border-box}
.skd-input:focus-visible,.skd-select:focus-visible,.skd-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.skd-btn{appearance:none;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:var(--dsw-alias-bg-layer-1);
  color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;padding:5px 11px;cursor:pointer}
.skd-btn:hover{background:var(--dsw-alias-bg-layer-2)}
/* 主按钮：不用 brand-primary 填底 + #fff 文字（缺 on-brand 令牌，浅色下就是白底白字）。
   反过来用 label-primary 当底、bg-base 当字，浅色主题得到深底浅字、深色主题得到浅底深字，
   两种主题下对比度都成立。 */
.skd-btn[data-primary="1"]{border-color:transparent;background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-base)}
.skd-btn[data-xs="1"]{font-size:11px;padding:2px 7px;border-radius:5px}
/* 开关型按钮的按下态：例如自选卡头的「图片」。
   不拿 brand-primary 填底，理由同主按钮那条注释。 */
.skd-btn[data-on="1"]{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}
/* 通用的工具条：允许换行。设置页那排按钮用它 */
.skd-tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
/* 分组切换条：与页面主 tab 区分开，用胶囊样式，避免和「行情台 / 设置」混成一排标签 */
.skd-gtabs{display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:8px 12px 0}
.skd-gtab{appearance:none;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);
  font:inherit;font-size:12px;color:var(--skd-dim);border-radius:999px;padding:2px 10px;cursor:pointer}
.skd-gtab[data-on="1"]{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-brand-primary);
  background:var(--dsw-alias-bg-layer-2);font-weight:600}
/* 改名时的输入框：占住标签原来的位置，圆角与字号跟着标签走，切换时不跳版 */
.skd-gtab-in{width:96px;max-width:40vw;border-color:var(--dsw-alias-brand-primary);
  background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);cursor:text}
/* 自选卡头右半区强行排成一行。
   倒计时 / 刷新间隔 / 通知是三个定宽小件，搜索框是唯一能伸缩的那个 ——
   空间不够时让搜索框变窄，而不是把这一行拆成两行。
   原先这里是 wrap + .skd-sr 的 min-width:170px，两者一叠加就必然换行；
   作用域限定在卡头内，设置页那排按钮仍用上面通用的 wrap。 */
.skd-card-h>.skd-tools{flex-wrap:nowrap;flex:1 1 auto;min-width:0;justify-content:flex-end}
/* 卡头里的按钮自己不许折行：它是定宽小件，空间不够时该让搜索框变窄。
   「图片解析股票」是六个字，不锁住会在窄窗口里断成两行把这一行撑高 */
.skd-card-h>.skd-tools>.skd-btn{flex:0 0 auto;white-space:nowrap}
/* 刷新相关的一组：nowrap 保证倒计时、刷新间隔、通知不会互相拆到两行去 */
.skd-toolgroup{display:flex;gap:8px;align-items:center;flex-wrap:nowrap;flex:0 0 auto}
.skd-sr{position:relative;flex:0 1 220px;min-width:90px}
/* 图片识别面板。长在自选表上方，用完即收 */
.skd-imgbox{display:flex;flex-direction:column;gap:8px;margin:0 10px 10px;padding:10px;
  border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1)}
.skd-imghead{display:flex;align-items:center;gap:8px}
.skd-imghint{flex:1 1 auto;min-width:0;font-size:12px;color:var(--skd-dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.skd-imgdrop{display:flex;align-items:center;justify-content:center;min-height:64px;padding:10px;
  border:1px dashed var(--dsw-alias-border-l2);border-radius:8px;font-size:12.5px;color:var(--skd-dim);
  cursor:pointer;text-align:center}
.skd-imgdrop:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.skd-imglist{display:flex;flex-direction:column;gap:2px;max-height:240px;overflow-y:auto}
.skd-imgrow{display:flex;align-items:center;gap:8px;padding:4px 6px;border-radius:6px;font-size:12.5px}
.skd-imgrow:hover{background:var(--dsw-alias-bg-layer-2)}
.skd-imgpick{display:flex;align-items:center;gap:8px;flex:1 1 auto;min-width:0;cursor:pointer}
.skd-imgheld{display:flex;align-items:center;gap:4px;flex:0 0 auto;font-size:11.5px;
  color:var(--skd-dim);cursor:pointer}
.skd-imgheld input{cursor:pointer}
.skd-imgname{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.skd-imgfoot{display:flex;align-items:center;gap:10px}
.skd-imgfoot>.skd-meta{flex:1 1 auto;min-width:0}
.skd-sr-list{position:absolute;z-index:20;left:0;right:0;top:calc(100% + 4px);max-height:230px;overflow-y:auto;
  border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-overlay);
  box-shadow:0 8px 24px rgba(0,0,0,.18)}
.skd-sr-list[data-up="1"]{top:auto;bottom:calc(100% + 4px)}
.skd-k{margin-top:10px;border-top:1px solid var(--dsw-alias-border-l1);padding:8px 12px 10px}
.skd-k-hd{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.skd-k-tabs{display:flex;gap:2px}
.skd-k-lg{display:flex;gap:9px;font-size:11px;margin-left:auto;font-variant-numeric:tabular-nums}
.skd-k-svg{width:100%;height:auto;display:block;margin:6px 0 2px}
.skd-k-ft{display:flex;align-items:center;gap:10px;font-size:11px}
.skd-k-wick,.skd-k-body{stroke:none}
.skd-k-up .skd-k-wick,.skd-k-up .skd-k-body,.skd-k-up .skd-k-vol{fill:var(--skd-up)}
.skd-k-dn .skd-k-wick,.skd-k-dn .skd-k-body,.skd-k-dn .skd-k-vol{fill:var(--skd-down)}
.skd-k-vol{opacity:.5}
/* 均线走 currentColor，颜色在下面按类给 —— 一处改，线和图例同时跟着变 */
.skd-k-line{fill:none;stroke:currentColor;stroke-width:1.2;vector-effect:non-scaling-stroke}
.skd-k-ma.ma5{color:var(--dsw-alias-state-warn-primary)}
.skd-k-ma.ma10{color:var(--dsw-alias-brand-primary)}
.skd-k-ma.ma20{color:var(--dsw-alias-state-idle-primary)}
.skd-k-sep{stroke:var(--dsw-alias-border-l1);stroke-width:1;vector-effect:non-scaling-stroke}
.skd-k-line.mprice{color:var(--dsw-alias-brand-primary)}
.skd-k-line.mavg{color:var(--dsw-alias-state-warn-primary)}
/* 昨收基准是分时图的涨跌分界，用虚线是为了不跟价格线抢注意力 */
.skd-k-base{stroke:var(--dsw-alias-label-secondary);stroke-width:1;stroke-dasharray:3 3;vector-effect:non-scaling-stroke;opacity:.55}
.skd-k-vbar-up{fill:var(--skd-up);opacity:.5}
.skd-k-vbar-dn{fill:var(--skd-down);opacity:.5}
/* 刻度与网格。刻度是这张图从「看不懂」变「能读」的关键，别把字号压到 9px 以下 */
.skd-k-grid{stroke:var(--dsw-alias-border-l1);stroke-width:1;vector-effect:non-scaling-stroke;opacity:.5}
.skd-k-axis{fill:var(--dsw-alias-label-secondary);font-size:11px;font-variant-numeric:tabular-nums}
.skd-k-area-up{fill:var(--skd-up);opacity:.16}
.skd-k-area-dn{fill:var(--skd-down);opacity:.16}
.skd-k-cross{stroke:var(--dsw-alias-label-secondary);stroke-width:1;stroke-dasharray:2 3;vector-effect:non-scaling-stroke}
.skd-k-crossdot{fill:var(--dsw-alias-bg-base);stroke:var(--dsw-alias-label-primary);stroke-width:1.5;vector-effect:non-scaling-stroke}
.skd-k-dot{fill:var(--dsw-alias-brand-primary)}
.skd-k-cursor{color:var(--dsw-alias-brand-primary);font-weight:600}
.skd-k-lg .skd-k-ma{white-space:nowrap}
.skd-k-hint{color:var(--dsw-alias-label-secondary);font-size:11px;opacity:.75}
/* 能拖动的图给个抓手光标，否则用户根本不会想到可以按下去拖 */
.skd-k-svg{cursor:crosshair}
.skd-k-svg:active{cursor:grabbing}
.skd-sr-i{display:flex;justify-content:space-between;gap:8px;padding:5px 10px;cursor:pointer;font-size:12.5px}
.skd-sr-i:hover{background:var(--dsw-alias-bg-layer-2)}
.skd-tabs{display:flex;gap:4px;border-bottom:1px solid var(--dsw-alias-border-l1);padding:0 4px}
.skd-tab{appearance:none;border:0;background:none;font:inherit;font-size:12.5px;color:var(--skd-dim);
  padding:7px 10px;cursor:pointer;border-bottom:2px solid transparent}
.skd-tab[data-on="1"]{color:var(--dsw-alias-label-primary);border-bottom-color:var(--dsw-alias-brand-primary)}
.skd-set{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;padding:12px}
.skd-f{display:flex;flex-direction:column;gap:5px}
/* 付费档 Key：一行放下状态标签、输入框、保存与注册入口 */
.skd-iv{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.skd-iv-in{flex:1 1 160px;min-width:120px;height:26px;font-size:12px}
.skd-link{font-size:11.5px;color:var(--dsw-alias-brand-primary);text-decoration:none}
.skd-link:hover{text-decoration:underline}
.skd-f-l{font-size:12px;color:var(--dsw-alias-label-secondary)}
/* 勾选框那一行：默认是竖排的表单行，这一行要竖排标签 + 并排的勾选框 */
.skd-f-chk{flex-direction:row;flex-wrap:wrap;align-items:center;gap:6px}
.skd-f-chk>input{accent-color:var(--dsw-alias-brand-primary);margin:0}
.skd-path{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;
  color:var(--skd-dim);word-break:break-all}
/* 提醒单元格：阈值下面挂涨跌幅/回本的小字，编辑时把输入框摞起来 */
.skd-alertcell{display:inline-flex;flex-direction:column;align-items:flex-end;gap:2px}
.skd-alerts{display:inline-flex;align-items:center;gap:4px}
    /* 提醒：只读时是标签，编辑时是一个面板。宽度封顶 —— 这一列原来两个空框，
       现在要放得下五个项 + 一个「AI 填」，但不能把价格列挤到屏幕外 */
    /* 提醒面板展开在数据行下面：一条整行，底色比数据行浅一档，看就知道它属于上面那只票 */
    .skd-alertrow td{background:var(--dsw-alias-bg-layer-2);padding:7px 10px;text-align:left}
    .skd-alertform{display:flex;flex-wrap:wrap;align-items:center;gap:5px 12px;text-align:left}
    .skd-af-in{width:74px;text-align:right}
    .skd-af{display:inline-flex;align-items:center;gap:3px;font-size:11px;color:var(--skd-dim);white-space:nowrap}
    .skd-af input{width:58px;text-align:right}
    .skd-ai-note{flex-basis:100%;font-size:11px;color:var(--skd-dim);white-space:normal;line-height:1.35}
    .skd-ai-note[data-ai-note="failed"]{color:var(--dsw-alias-state-error-primary)}
.skd-alert-k{font-size:10.5px;color:var(--skd-dim)}
.skd-alert-pct{font-size:10px;color:var(--skd-dim)}
/* 已触发的提醒：用警示色描边，和「持有」那种中性标签区分开 */
.skd-tag-alert{border-color:var(--dsw-alias-border-l2);color:var(--skd-dim)}
/* 数据源状态：一组只读的键值行，样式与明细面板的同名类共用 */
.skd-diag{margin:10px 0 4px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);
  border-radius:8px;background:var(--dsw-alias-bg-layer-1)}
.skd-diag .skd-d-r{display:flex;justify-content:space-between;gap:12px;padding:2px 0}
/* 药丸：常驻在页面上，不挡内容，可拖动 */
/* shell.overlay 整层是 click-through，目录原文是 entries opt back into pointer events。
   不显式打开的话，药丸看得见但点不动、拖不动、也关不掉 —— 整层把指针事件全漏过去了。 */
/* 分析栏：表格下面独立一栏。整条宽度，读完还能接着点下一只 */
.skd-ana-bar-wrap{margin-top:12px;scroll-margin-top:8px}
.skd-ana-bar{border-top:1px solid var(--dsw-alias-border-l1);padding-top:10px}
.skd-ana-bar-hd{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.skd-ana-bar-t{font-size:11px;letter-spacing:.16em;color:var(--skd-dim)}
.skd-ana-sel{height:24px;font-size:12px;padding:0 6px;border-radius:4px;
  border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);
  color:var(--dsw-alias-label-primary);max-width:220px}
.skd-ana-bar-hint{margin-top:8px}
.skd-pill{position:fixed;z-index:60;pointer-events:auto;right:18px;bottom:18px;
  padding:6px 11px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;
  background:var(--dsw-alias-bg-overlay);box-shadow:0 6px 20px rgba(0,0,0,.2);cursor:grab;
  font-size:12.5px;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;user-select:none}
/* 展开的面板是绝对定位的，所以那一排内容单独包一层 flex：
   药丸本身只管定位与外壳，如果它同时是 flex 容器，面板会挤进来占一个格子 */
.skd-pill-main{display:flex;align-items:center;gap:9px}
.skd-pill:active{cursor:grabbing}
.skd-pill-n{color:var(--skd-dim);font-size:11.5px}
.skd-pill-x{appearance:none;border:0;background:none;color:var(--skd-dim);cursor:pointer;
  font:inherit;font-size:13px;line-height:1;padding:0 1px}
/* 药丸展开后的操作栏：大盘 + 持有股的当日涨跌。
   它挂在药丸内部（absolute），所以把药丸拖到哪面板就跟到哪，不用第二套定位逻辑 */
.skd-pillcard{position:absolute;width:340px;max-width:calc(100vw - 36px);
  padding:8px 10px 7px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;
  background:var(--dsw-alias-bg-overlay);box-shadow:0 12px 32px rgba(0,0,0,.28);
  cursor:default;color:var(--dsw-alias-label-primary);font-size:12.5px}
.skd-pillcard-up{bottom:calc(100% + 8px)}
.skd-pillcard-down{top:calc(100% + 8px)}
.skd-pillcard-right{right:0}
.skd-pillcard-left{left:0}
.skd-pc-head{display:flex;align-items:center;gap:4px;padding-bottom:6px;
  border-bottom:1px solid var(--dsw-alias-border-l2)}
.skd-pc-arrow{appearance:none;border:0;background:none;color:var(--skd-dim);cursor:pointer;
  font:inherit;font-size:15px;line-height:1;padding:2px 7px;border-radius:6px}
.skd-pc-arrow:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.skd-pc-idx{display:flex;align-items:center;gap:8px;flex:1;justify-content:center;min-width:0}
.skd-pc-idxname{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.skd-pc-sum{display:flex;justify-content:space-between;align-items:center;
  margin-top:3px;padding:5px 2px 1px;border-top:1px solid var(--dsw-alias-border-l2);
  color:var(--skd-dim);font-size:11.5px}
.skd-pc-row{display:grid;grid-template-columns:1fr auto auto auto;gap:8px;align-items:center;
  padding:3px 2px}
/* 列名那行：只降字号和颜色，不换 grid，否则四列对不齐就得再维护一套宽度 */
.skd-pc-th{padding:0 2px 4px;border-bottom:1px solid var(--dsw-alias-border-l2);
  color:var(--skd-dim);font-size:10.5px;font-weight:400}
.skd-pc-rn{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.skd-pc-rp,.skd-pc-rc{text-align:right;min-width:52px}
.skd-pc-rt{text-align:right;min-width:78px}
.skd-pc-empty{padding:10px 2px;color:var(--skd-dim)}
/* 左右切换：持有 / 自选。用分段控件而不是上下两段，自选再多也只占一屏 */
.skd-pc-tabs{display:flex;gap:4px;padding:6px 0 5px}
.skd-pc-tab{flex:1;appearance:none;border:1px solid transparent;background:var(--dsw-alias-bg-layer-2);
  color:var(--skd-dim);border-radius:8px;padding:4px 0;font:inherit;font-size:11.5px;cursor:pointer}
.skd-pc-tab[data-on="1"]{background:var(--dsw-alias-bg-overlay);border-color:var(--dsw-alias-border-l2);
  color:var(--dsw-alias-label-primary);font-weight:600}
/* 自选行只有「名称 / 现价 / 涨跌」三列 */
.skd-pc-wrow{grid-template-columns:1fr auto auto}
.skd-pc-wmore{padding:2px 2px 0;color:var(--skd-dim);font-size:10.5px}
.skd-pc-foot{display:flex;justify-content:space-between;gap:8px;padding-top:6px;
  border-top:1px solid var(--dsw-alias-border-l2);color:var(--skd-dim);font-size:11px}
.skd-s-btn{display:flex;align-items:center;gap:8px;width:100%;appearance:none;border:0;background:none;
  font:inherit;color:inherit;text-align:left;padding:8px 10px;border-radius:8px;cursor:pointer;font-size:13px}
.skd-s-btn:hover{background:var(--dsw-alias-bg-layer-2)}
.skd-s-btn[data-on="1"]{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-brand-primary)}
.skd-s-ico{flex:none;width:16px;height:16px;display:block}
`;
    //#endregion

    //#region 数据客户端
    /**
     * 全局轮询器。
     *
     * 为什么做成单例而不是每个组件各自 useEffect：药丸、侧边栏按钮、整页三个组件同时挂载，
     * 各自轮询就会把同一份 /dashboard 打三遍。这里只留一个定时器，组件只订阅。
     */
    /** 单个接口的等待上限。超过就当它没回，而不是一直转圈 */
    const REQUEST_TIMEOUT_MS = 15000;
    /**
     * 单股分析的上限。
     *
     * 15 秒对行情接口够（实测 1~3ms 就回），但**付费档第一次取数是 20 秒上下**：
     * 文档里两次实测 23.5 秒 / 19.5 秒，都要 73 额度、十几个上游分块。
     * 用 15 秒去等它，等于每只冷缓存的票都必然报「请求超时」——用户看到的就是
     * 「算不出来：请求超时（15s）：/analysis」。
     *
     * 60 秒是「实测最慢 23.5 秒」的两倍多，又没长到让人以为界面卡死。
     */
    const ANALYSIS_TIMEOUT_MS = 60000;
    /**
     * 自选一屏的上限：一次扫十几只票，每只走一遍免费档分析（约 0.9 秒起）。
     * 12 只要十来秒，撞上行情刷新还会更久，15 秒太紧。
     */
    const SCREEN_TIMEOUT_MS = 90000;

    /**
     * 调宿主接口。
     *
     * 宿主一律回 {ok, data} 信封（见 lib/routes.js），在这里统一拆封并抛错：
     * 拆封散在每个调用点的话，漏掉一处就会静默拿到 undefined —— 界面留白且不报错。
     */
    async function api(path, body, timeoutMs = REQUEST_TIMEOUT_MS) {
      // 浏览器侧的 fetch 默认没有超时。连接被挂住（不是被拒绝，而是没人回）时，
      // 界面会永远停在「正在取数…」—— 用户报的就是这个。
      // 实测后端对同一个请求 1~3ms 就返回，所以挂住只可能是连接层面的问题；
      // 加超时至少能把它变成一条能读的报错，而不是无限转圈。
      //
      // 图片识别单独放宽：一次 OCR 是「上传几百 KB + 起 PowerShell + 认图」，
      // 15 秒的行情超时对它太紧，超时了报的还是「取数超时」，看不出是图片那一路。
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      let res;
      try {
        res = await fetch(API + path, body === undefined ? { signal: ctl.signal } : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: ctl.signal,
        });
      } catch (err) {
        if (err?.name === "AbortError") {
          throw new Error(`${T("timeout")}（${timeoutMs / 1000}s）：${path.split("?")[0]}`);
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) throw new Error(json?.error ?? `HTTP ${res.status}`);
      return json.data;
    }

    function createDesk() {
      const subs = new Set();
      let snap = { phase: "loading", data: null, error: null };
      let timer = null;
      let alive = false;

      const emit = () => { for (const fn of subs) fn(snap); };

      async function pull() {
        try {
          const data = await api("/dashboard");
          snap = { phase: "ready", data, error: null };
        } catch (err) {
          // 保留上一次的 data 但标记 error，让界面明确显示「陈旧」，而不是假装它是最新的
          snap = { phase: snap.data ? "stale" : "failed", data: snap.data, error: String(err.message ?? err) };
        }
        emit();
        if (!alive) return;
        // 用户在界面上设了刷新间隔就以它为准（默认 10 秒）；
        // 没设才回落到宿主按交易时段给出的默认值（交易中 3 秒、休市 60 秒）。
        const sec = Number(snap.data?.config?.ui?.pollSec);
        const wait = Number.isFinite(sec) && sec > 0 ? sec * 1000 : (snap.data?.pollMs ?? 5000);
        timer = setTimeout(pull, snap.error ? Math.max(wait, 15000) : wait);
      }

      return {
        get: () => snap,
        start() {
          if (alive) return () => {};
          alive = true;
          pull();
          return () => { alive = false; clearTimeout(timer); };
        },
        subscribe(fn) {
          subs.add(fn);
          fn(snap);
          return () => subs.delete(fn);
        },
      };
    }

    const desk = createDesk();

    /**
     * 价格提醒的判定器。
     *
     * 为什么不能留在行情台面板里：它原本是 `DeskPage` 里的一个 effect，而 `DeskPage`
     * 注册在 `main` 槽位，只有「行情台」那一页被打开时才挂载。面板一关 effect 就没了，
     * 用户看到的现象就是「提醒只有进入行情台才提醒」—— 而药丸是常驻的（`shell.overlay`），
     * 它一直在轮询行情，数据本身是活的，只是没人在判定。
     *
     * 所以判定搬到模块层：订阅 desk 快照，谁挂载谁负责启动，用引用计数保证
     * 药丸与整页同时挂载时只订阅一次、只弹一次。记忆（上次状态）也住在这里，
     * 不再跟着组件卸载一起丢 —— 丢了的话，重开面板时会把「几小时前的旧穿越」当成新的。
     */
    const alertWatch = (() => {
      /** 上次判定的快照时刻：同一份快照只判定一次 */
      let lastAt = null;
      /** 每只票上一次的状态（low / high / pctUp / pctDown / back / null） */
      const memo = {};
      let refs = 0;
      let unsub = null;

      /**
       * 判定一份快照并弹通知。
       *
       * 整个函数包在 try 里：通知这条链路无论怎么坏都不该影响行情渲染。
       *
       * @param {{data?: object}} snap desk 快照
       */
      function evaluate(snap) {
        try {
          if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
          const d = snap?.data;
          if (!d) return;
          if (d.at === lastAt) return;
          lastAt = d.at;
          // 非交易时段整段跳过：不弹、也不更新记忆。收盘后价格不再变，
          // 但「刚打开页面 / 刚加进自选」时记忆是空的，于是收盘价相对阈值的那一刻
          // 会被判成一次穿越，弹出几小时前的旧提醒。
          if (!alertsAllowed(d.session)) return;
          const alerts = d.config?.alerts ?? {};
          const positions = d.config?.positions ?? {};
          for (const q of d.parts?.watchlist?.items ?? []) {
            const a = alerts[q.code];
            if (!a) continue;
            const price = nOr(F(q).price);
            if (price === null) continue;
            const was = memo[q.code] ?? null;
            // 涨跌幅与回本要用到昨收和成本价：不从别处再读一遍，直接用同一条报价与持仓
            const now = alertHit(a, price, nOr(F(q).prevClose), nOr(positions[q.code]?.cost));
            if (now && now !== was) {
              try {
                // 写成字面量 T("…") 而不是拼字符串：自检的「用了没声明」扫描只认字面量
                const titles = {
                  low: T("notifyTitleLow"), high: T("notifyTitleHigh"),
                  pctUp: T("notifyTitleUp"), pctDown: T("notifyTitleDown"), back: T("notifyTitleBack"),
                };
                const title = titles[now] ?? T("notifyTitleHigh");
                new Notification(`${q.name ?? q.code} ${title}`, {
                  body: `${T("price")} ${num(price)}`,
                  // tag 带上状态：同一只票同一类穿越只留一条，不会堆一屏
                  tag: `stock-desk-${q.code}-${now}`,
                });
              } catch { /* 通知弹不出来不该影响行情显示 */ }
            }
            memo[q.code] = now;
          }
        } catch { /* 通知这条链路无论怎么坏都不该影响行情渲染 */ }
      }

      return {
        /** 启动判定并订阅快照。返回取消函数（引用计数，最后一个取消时才真正退订） */
        start() {
          refs += 1;
          if (refs === 1) unsub = desk.subscribe(evaluate);
          let done = false;
          return () => {
            if (done) return;
            done = true;
            refs -= 1;
            if (refs === 0 && unsub) { unsub(); unsub = null; }
          };
        },
        /** 自检用：直接喂一份快照，不依赖轮询与浏览器权限 */
        feed: evaluate,
        /** 自检用：清掉记忆，让同一份快照可以再判一次 */
        reset() {
          lastAt = null;
          for (const k of Object.keys(memo)) delete memo[k];
        },
      };
    })();

    /** 任何常驻组件都可以挂这一下：提醒的判定不该依赖某一个页面是否打开 */
    function useAlertWatch() {
      React.useEffect(() => alertWatch.start(), []);
    }

    /**
     * 药丸的显示/隐藏。存在浏览器本地，不进配置文件（它属于「这台机器的界面状态」）。
     *
     * 做成一个能订阅的小 store，而不是让每个组件自己去读 localStorage：
     * 叉掉药丸的按钮在药丸里，重新打开的开关在设置页，两处不共享状态的话
     * 勾上开关药丸也不会当场回来，得刷新页面 —— 而「叉掉后打不开」正是这次要修的问题。
     */
    const pillFlag = (() => {
      const subs = new Set();
      const KEY = "stock-desk.pill.hidden";
      /** 读一次就够：localStorage 在同一个标签页里只有自己会改，改的时候走 set() */
      let hidden = null;
      const read = () => {
        try { return window.localStorage.getItem(KEY) === "1"; } catch { return false; }
      };
      return {
        get() { if (hidden === null) hidden = read(); return hidden; },
        set(v) {
          hidden = Boolean(v);
          try {
            if (hidden) window.localStorage.setItem(KEY, "1");
            else window.localStorage.removeItem(KEY);
          } catch { /* 存不下就算了，至少这次会话里是生效的 */ }
          for (const fn of subs) fn(hidden);
        },
        subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
      };
    })();

    function useDesk() {
      const [s, set] = React.useState(desk.get());
      React.useEffect(() => {
        const off = desk.subscribe(set);
        const stop = desk.start();
        return () => { off(); stop(); };
      }, []);
      return s;
    }
    //#endregion

    //#region 取数工具
    let T = (k) => k;

    const nOr = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    /** 涨跌方向 -> class。0 与 null 都是「平」，不要把没有数据画成涨 */
    function dir(v) {
      const n = nOr(v);
      if (n === null || n === 0) return "skd-flat";
      return n > 0 ? "skd-up" : "skd-down";
    }

    /**
     * 涨跌方向，专供 DOM 属性（`data-d`）使用。
     *
     * 为什么不复用 dir()：那个返回的是 CSS 类名 `skd-up`/`skd-down`。
     * 把它塞进属性会得到 `data-d="skd-up"`，与 `[data-d="up"]` 永远匹配不上，
     * 而且是静默失效 —— 格子一格底色都没有，浅色主题下就是一片白，
     * 看起来像「按钮被点白了」，实际是颜色从来没生效过。踩过一次，故单列一个函数。
     */
    function dirKey(v) {
      const n = nOr(v);
      if (n === null || n === 0) return "flat";
      return n > 0 ? "up" : "down";
    }

    /**
     * 这只票此刻算命中哪一侧的提醒。
     *
     * 单独抽出来是为了能机器判定：这段判断埋在 effect 闭包里时，
     * 「低于低价优先于高于高价」「阈值是 0 也要认」这些边界只能靠肉眼看源码。
     */
    /**
     * 这条提醒现在触发了没有。
     *
     * 判定顺序：价格上下限 → 涨跌幅 → 回本。前两条是「价格到了某条线」，
     * 后两条要额外参数（昨收、成本价），调用方没给就跳过，不会凭空命中。
     *
     * @param {object} alert 配置里的一条监控
     * @param {number} price 现价
     * @param {number|null} [prev] 昨收，算涨跌幅用
     * @param {number|null} [cost] 成本价，算回本用
     * @returns {"low"|"high"|"pctUp"|"pctDown"|"back"|null}
     */
    function alertHit(alert, price, prev = null, cost = null) {
      if (!alert || price === null || price === undefined) return null;
      if (alert.low !== undefined && price <= alert.low) return "low";
      if (alert.high !== undefined && price >= alert.high) return "high";
      const p0 = nOr(prev);
      if (p0 !== null && p0 > 0) {
        const chg = ((price - p0) / p0) * 100;
        // 用 1e-9 的容差：10.7 相对 10 算出来是 6.999999999999992，
        // 不给容差的话「正好 7%」永远不触发
        const eps = 1e-9;
        if (alert.pctDown !== undefined && chg <= -alert.pctDown + eps) return "pctDown";
        if (alert.pctUp !== undefined && chg >= alert.pctUp - eps) return "pctUp";
      }
      const c0 = nOr(cost);
      if (alert.back === true && c0 !== null && c0 > 0 && price >= c0) return "back";
      return null;
    }

    /** 提醒命中类型 → 行内小标签的文字 */
    function alertTagText(kind) {
      if (kind === "low") return T("alertLow");
      if (kind === "high") return T("alertHigh");
      if (kind === "pctUp") return T("alertPctUp");
      if (kind === "pctDown") return T("alertPctDown");
      if (kind === "back") return T("alertBack");
      return "";
    }

    /**
     * 这个交易阶段要不要弹价格提醒。
     *
     * 收盘后价格不再变化，但记忆是空的（刚打开页面、刚加进自选）时，
     * 「当前价 ≤ 低价」会被当成一次刚发生的穿越，弹出几小时前的旧提醒。
     * 所以只在交易时段判定，且非交易时段连记忆都不更新 ——
     * 更新了的话，第二天开盘会拿昨晚的收盘价去比，又变成一次假穿越。
     *
     * session 缺失（旧宿主、局部快照）时按「允许」处理：
     * 宁可多提醒一次，也不要因为载荷缺个字段就静默关掉用户明确开着的功能。
     */
    function alertsAllowed(session) {
      if (!session) return true;
      return session.trading === true;
    }
    /**
     * 盈亏金额。
     *
     * 不用 cashText：那个会把 12800 显示成「1 万」，盈亏要精确到元；
     * 而且盈亏必须带正负号，不然「赚 800」和「亏 800」看起来一样。
     */
    /**
     * 词条里的 {n} 占位替换。
     *
     * ctx.locale 没有插值能力，硬拼字符串又会让中英文语序绑死在代码里，
     * 所以保留 {n} 占位、在这里补一个最小的替换。
     *
     * 两个占位的情况用 {a}/{b}（例如「最靠上的是 {a}，最靠下的是 {b}」）：
     * 一个句子里有两处取值时，语序在中英文里相反，只能两个都留在词条里。
     */
    function fill(text, n, b) {
      const s = String(text ?? "");
      // 只给一个参数时同时替换 {n} 与 {a}：词条里两种写法都有（opJourneyFlat 用 {a}），
  // 只认 {n} 的话占位符会原样漏到界面上
  if (b === undefined) return s.replace("{n}", String(n)).replace("{a}", String(n));
      return s.replace("{a}", String(n)).replace("{b}", String(b));
    }

    function money(v) {
      const n = nOr(v);
      if (n === null) return "—";
      const abs = Math.abs(n).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      return (n > 0 ? "+" : n < 0 ? "-" : "") + abs;
    }

    /**
     * 金额但不带正负号。
     *
     * 市值是「有多少钱」，不是一个方向；套 money() 会显示成 «+13,245.20»，
     * 看着像这只票今天赚了 1.3 万。盈亏仍用 money()。
     */
    function amount(v) {
      const n = nOr(v);
      if (n === null) return "—";
      return n.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    /** 占比：0.2134 → 21.3%。不用 pct()，那个带正号，占比没有方向 */
    function ratioPct(v) {
      const n = nOr(v);
      if (n === null) return "—";
      return `${(n * 100).toFixed(1)}%`;
    }

    /** 金额（元）→ 中文单位。全市场成交额动辄上万亿，直接显示数字没人读得下去 */
    function cashText(v) {
      const n = nOr(v);
      if (n === null || n <= 0) return "—";
      if (n >= 1e12) return `${(n / 1e12).toFixed(2)} 万亿`;
      if (n >= 1e8) return `${(n / 1e8).toFixed(0)} 亿`;
      if (n >= 1e4) return `${(n / 1e4).toFixed(0)} 万`;
      return String(Math.round(n));
    }

    function pct(v, digits = 2) {
      const n = nOr(v);
      if (n === null) return "—";
      return `${n > 0 ? "+" : ""}${n.toFixed(digits)}%`;
    }
    function num(v, digits = 2) {
      const n = nOr(v);
      return n === null ? "—" : n.toFixed(digits);
    }
    function yi(v) {
      const n = nOr(v);
      if (n === null) return "—";
      if (Math.abs(n) >= 10000) return `${(n / 10000).toFixed(2)} 万亿`;
      return `${n.toFixed(2)} 亿`;
    }
    function hand(v) {
      const n = nOr(v);
      if (n === null) return "—";
      if (Math.abs(n) >= 10000) return `${(n / 10000).toFixed(2)} 万手`;
      return `${n.toFixed(0)} 手`;
    }

    /**
     * 字段 -> 单位。
     *
     * 为什么单位要跟着字段名走而不是跟着调用点走：单位写错不抛任何错，只会安静地差几个数量级。
     * 腾讯的成交额是万元、市值是亿元，两个字段在同一个表里挨着显示 ——
     * 用同一个函数格式化，必有一个错 10000 倍（本插件第一版就把茅台成交额写成了「45.00 万亿」）。
     */
    const F_UNIT = {
      amount: "wanYi",
      totalCap: "yi",
      floatCap: "yi",
      volume: "hand",
      outer: "hand",
      inner: "hand",
      orderDiff: "hand",
      turnover: "pct",
      amplitude: "pct",
      changePct: "pct",
    };

    /** 价格类字段：ETF 三位小数，其余两位 */
    const PRICE_KEYS = new Set(["price", "prevClose", "open", "high", "low", "avgPrice", "limitUp", "limitDown"]);

    /**
     * 按字段单位渲染一个值。
     *
     * @param {string} key 字段名
     * @param {*} v 原始值
     * @param {object} q 所属报价（只用它的 kind 决定小数位）
     * @returns {string|null} 渲染结果；字段不存在时返回 null，调用方据此整行跳过而不是显示 0
     */
    function fieldText(key, v, q) {
      const n = nOr(v);
      if (n === null) return null;
      switch (F_UNIT[key]) {
        case "wanYi": return yi(n / 10000);
        case "yi": return yi(n);
        case "hand": return hand(n);
        case "pct": return pct(n);
        default: return num(n, PRICE_KEYS.has(key) && q?.kind === "ETF" ? 3 : 2);
      }
    }
    /** 周/月均价的显示：与价格同精度（ETF 3 位，其余 2 位）；没取到写「—」，不写 0 */
    function avgText(v, q) {
      const n = nOr(v);
      return n === null ? "—" : num(n, q?.kind === "ETF" ? 3 : 2);
    }
    /**
     * 所属板块的悬停说明。
     *
     * 单元格里只放行业名（宽度有限），地域和概念放这里 —— 这两样太长，
     * 铺在行里会把整张表撑成两屏。概念可能十几个，全列出来也不截断：
     * 用户悬停就是为了看全。
     */
    function sectorHint(s) {
      if (!s) return T("hintSector");
      const lines = [];
      if (s.industry) lines.push(`${T("sectorIndustry")}：${s.industry}`);
      if (s.area) lines.push(`${T("sectorArea")}：${s.area}`);
      if (Array.isArray(s.concepts) && s.concepts.length > 0) {
        lines.push(`${T("sectorConcept")}：${s.concepts.join("、")}`);
      }
      return lines.length > 0 ? lines.join("\n") : T("hintSector");
    }
    function hhmmss(ms) {
      const n = nOr(ms);
      if (n === null || n === 0) return "—";
      const d = new Date(n + 8 * 3600 * 1000);
      const p = (x) => String(x).padStart(2, "0");
      return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
    }
    const SESSION_LABEL = { trading: "trading", closed: "closed", break: "breakTime", pre_open: "preOpen" };
    //#endregion

    //#region 组件
    function Card({ title, extra, children }) {
      return h("section", { className: "skd-card" },
        h("header", { className: "skd-card-h" }, h("span", null, title), extra ?? null),
        h("div", { className: "skd-card-b" }, children));
    }

    function Msg({ text, err, hint }) {
      return h("div", { className: `skd-msg${err ? " skd-err" : ""}`, title: hint ?? "" }, text);
    }

    function SourceBar({ sources }) {
      const list = Array.isArray(sources) ? sources : [];
      if (list.length === 0) return null;
      return h("div", { className: "skd-src" },
        h("span", null, `${T("sources")}:`),
        ...list.map((s) => h("span", { key: s.name, className: "skd-src-i", title: s.lastError ?? "" },
          h("i", {
            className: "skd-dot",
            "data-bad": s.healthy ? "0" : "1",
            "data-warn": !s.healthy && (s.retryInMs ?? 0) > 0 ? "1" : "0",
          }),
          `${s.name}${s.healthy ? "" : `（${T("unavailable")}）`}`)));
    }

    /**
     * 取一条报价的数值段。
     *
     * 宿主把报价拆成两层：外层是身份（code / name / kind / kindFlag / currency / time），
     * 数值全在 `fields` 里。而且内层字段随品种变 —— 指数的 fields 里根本没有
     * turnover / pe / pb / limitUp / limitDown / orderDiff，指数也没有 ladder 与 limit。
     * 所以统一从这里进，组件里不要去摸 `q.price`，否则价格会整列渲染成 `—`。
     */
    const F = (q) => q?.fields ?? {};

    /**
     * 指数条。
     *
     * 为什么保持纯函数不自己管状态：它被自检直接当函数调用（strings(IndexStrip(...))），
     * 一旦引入 useState 就没法这么测了。展开哪一只由 DeskPage 管，这里只负责画按钮和回调。
     *
     * 点一下指数就能看它的 K 线 —— 和自选股、板块成分股、涨停名单里的股票是同一条路径
     * （都走 /quote → QuoteDetail → Kline）。实测 sh000001 / sz399006 / sh000688
     * 的 K 线与分时都能取到。
     */
    function IndexStrip({ catalog, quotes, onPick, active }) {
      const byCode = new Map((quotes ?? []).map((q) => [q.code, q]));
      const rows = (catalog ?? []).map((c) => c);
      if (rows.length === 0) return h(Msg, { text: T("loading") });
      return h("div", { className: "skd-idx" }, ...rows.map((c) => {
        const q = byCode.get(c.code);
        const f = F(q);
        return h("button", {
          className: "skd-idx-i", key: c.code, type: "button",
          "data-active": active === c.code ? "1" : "0",
          title: `${c.name} ${c.code} · ${T("peekHint")}`,
          onClick: () => onPick?.(active === c.code ? null : c.code),
        },
          h("div", { className: "skd-idx-n" }, h("span", null, c.name), h("span", { className: "skd-code" }, c.code)),
          h("div", { className: `skd-idx-v skd-num ${dir(f.changePct)}` }, q ? num(f.price) : "—"),
          h("div", { className: `skd-idx-s skd-num ${dir(f.changePct)}` },
            q ? `${f.change > 0 ? "+" : ""}${num(f.change)}  ${pct(f.changePct)}` : T("unavailable")));
      }));
    }

    /**
     * 涨跌家数 + 全市场成交额。
     *
     * 为什么重写：原来三段（细条 / 带百分比的图例 / 备注），图例在窄卡片里会换行，
     * 整块占的竖向空间比旁边那张涨停卡还多（用户反馈「占地太多」）。
     * 现在压成两段：一条细条 + 一行文字，百分比去掉（条本身已经表达了比例），
     * 空字符串的备注也不再占一行。
     *
     * 成交额与涨跌家数来自同一次全市场扫描，所以两个数字必然是同一时点，
     * 不会出现「家数是 10:00 的、成交额是 10:03 的」。
     */
    function BreadthBar({ breadth }) {
      if (!breadth) return h(Msg, { text: `${T("breadth")}：${T("unavailable")}` });
      const u = nOr(breadth.up) ?? 0;
      const d = nOr(breadth.down) ?? 0;
      const f = nOr(breadth.flat) ?? 0;
      const tot = u + d + f || 1;
      const w = (x) => `${(x / tot) * 100}%`;
      return h("div", { className: "skd-breadth" },
        h("div", { className: "skd-bar skd-bar-slim" },
          h("div", { className: "skd-bar-u", style: { width: w(u) } }),
          h("div", { className: "skd-bar-f", style: { width: w(f) } }),
          h("div", { className: "skd-bar-d", style: { width: w(d) } })),
        h("div", { className: "skd-brow" },
          h("span", { className: "skd-num skd-brow-h" },
            h("b", { className: "skd-up" }, String(u)), ` ${T("up")}  `,
            h("b", { className: "skd-flat" }, String(f)), ` ${T("flat")}  `,
            h("b", { className: "skd-down" }, String(d)), ` ${T("down")}`,
            h(Hint, { text: T("hintBreadth") })),
          h("span", { className: "skd-num skd-bamt" },
            T("marketAmount"), " ",
            h("b", null, cashText(breadth.amount)),
            h(Hint, { text: T("hintAmount") }))));
    }

    /**
     * 涨停与连板梯队。
     *
     * 真实形状（lib/ths.js 的 fetchOverview / fetchLadder）：overview.limitUp.today 才是当日家数，
     * yesterday 是昨日对照；ladder 是高度 ≥2 的数组。首板接口不给，只能「涨停总数 − 连板总数」推，
     * 所以那一行标注「推算」，免得被当成接口原值引用。
     *
     * 梯队里的股票名做成可点的（用户问「这些不能点击吗」）：点一下打开个股详情。
     * 它们本来就带 code，接上 onPick 即可 —— 之前只是当纯文本画出来，白白浪费了。
     */
    /**
     * 点一只股票，就地展开明细与 K 线。
     *
     * 为什么不复用整页的 pickAny：pickAny 把选中状态写到自选那张卡的详情面板里，
     * 而那个面板在页面最下方 —— 在下钻名单里点一下，视口里什么都不动，
     * 用户会以为「点了没反应」（反馈里就是问「能不能点击进去看到 K 线图」）。
     * 所以这里自带一份状态：点谁就在谁下面展开，复用同一个 QuoteDetail。
     */
    function StockPeek({ code, onClose }) {
      const [st, setSt] = React.useState({ phase: "loading", q: null, error: null });
      React.useEffect(() => {
        let alive = true;
        setSt({ phase: "loading", q: null, error: null });
        api(`/quote?codes=${encodeURIComponent(code)}`)
          .then((r) => { if (alive) setSt({ phase: "ready", q: (r?.items ?? [])[0] ?? null, error: null }); })
          .catch((e) => { if (alive) setSt({ phase: "failed", q: null, error: String(e?.message ?? e) }); });
        return () => { alive = false; };
      }, [code]);
      if (st.error) return h(Msg, { text: st.error, hint: T("unavailableHint") });
      // 这两个状态必须分开：以前都写成 !st.q，于是「接口返回空」（比如北交所代码腾讯不认）
      // 会被当成「还在加载」，永远停在「正在取数…」。用户报的就是这个。
      if (st.phase === "loading") return h(Msg, { text: T("loading") });
      if (!st.q) return h(Msg, { text: T("quoteMissing") });
      return h(QuoteDetail, { q: st.q, onClose });
    }

    /**
     * 左列表 / 右详情。
     *
     * 为什么需要：详情原来渲染在列表**下方**，点一只股票之后必须往下滚才能看到 K 线，
     * 看完再滚回来点下一只 —— 用户反馈「使用上还得滑动有点累」。
     * 改成左右分栏后列表与详情同时可见，右侧还能 sticky 跟随滚动。
     *
     * 没有 detail 时不改变原有布局：列表独占整行，不会凭空留出一条空白列。
     * 窄屏（<720px）退回上下堆叠 —— 硬并排会把两边都挤成一条缝。
     */
    function splitView(detail, children, extra = null) {
      // 刻意写成普通函数而不是 React 组件：自检的 walk 只遍历 children、不展开子组件，
      // 一旦包成组件，.skd-split 就不会出现在被测树里，「到底有没有分栏」也就验不到。
      // 它不持有任何状态，直接返回元素反而更简单。
      //
      // children 必须展开（...）而不是整个数组当一格塞进去：React 会自己拍平，
      // 但自检的 walk 不会往数组里钻 —— 整块内容会从被测树里消失，
      // 表现为「一页渲染 0 只」，而界面上其实是好的。
      const list = Array.isArray(children) ? children : [children];
      const main = h("div", { className: "skd-split-main" }, ...list);
      if (!detail && !extra) return h(React.Fragment, null, ...list);
      if (!extra) {
        return h("div", { className: "skd-split" },
          main,
          h("div", { className: "skd-split-side" }, detail));
      }
      // 三栏：表格 / 详情 / 分析各占一列。分析不再挂在详情卡片底下 ——
      // 那样看详情得滚过整块分析，反过来看分析也要先滚到底。
      return h("div", { className: "skd-split skd-split-3" },
        main,
        detail ? h("div", { className: "skd-split-side" }, detail) : null,
        h("div", { className: "skd-split-side skd-split-side2" }, extra));
    }

    /**
     * 术语后面的小问号。
     *
     * 为什么需要：用户问「炸板是什么意思」，说明这些行话对他不是默认知识。
     * 说明文字挂在 title 上，鼠标一停就能看，不占版面，也不用点开。
     * 用 span 而不是 button：它不长在 Tab 序里，只是提示，
     * 键盘用户读 aria-label 就够了。
     */
    /**
     * 持仓卡右上角：刷新间隔 + 是否已开启电脑通知。
     *
     * 编辑 / 保存 / 取消不在这里 —— 已经下放到自选表的每个行尾。
     * 一次只编一只股票时，把那三个按钮留在卡片头上，会让人以为「保存」保存的是整张表。
     */
    function MonitorBar({ pollSec, onPoll, notify, onEnableNotify }) {
      // 返回 Fragment，不再自己套一层 .skd-tools。
      // 外面那一层已经是 flex 容器，这里再包一层会让「刷新间隔 / 通知」成为整体、
      // 一换行就双双挪到下一行，把卡头里的倒计时单独留在上一行。
      return h(React.Fragment, null,
        h("label", { className: "skd-meta", title: T("hintPoll") },
          T("pollSec"),
          h("select", {
            className: "skd-select", style: { marginLeft: "5px" },
            value: String(pollSec), onChange: (e) => onPoll(Number(e.target.value)),
          }, ...[3, 5, 10, 15, 30, 60].map((n) => h("option", { key: n, value: String(n) }, `${n} ${T("seconds")}`)))),
        notify === "granted"
          ? h("span", { className: "skd-meta", title: T("notifyHint") },
              `${T("notifyOn")} · ${T("notifyTradingOnly")}`)
          : h("button", {
            className: "skd-btn", "data-xs": "1", type: "button",
            disabled: notify === "unsupported" || notify === "denied",
            title: notify === "denied" ? T("notifyDenied") : notify === "unsupported" ? T("notifyUnsupported") : "",
            onClick: onEnableNotify,
          }, notify === "denied" ? T("notifyDenied") : notify === "unsupported" ? T("notifyUnsupported") : T("enableNotify")));
    }

    /**
     * 刷新指示器：倒计时 + 上次取数时间。
     *
     * 用户的原话是「要不然我都不知道刷新没有」。纯静态页面看不出是不是活的，
     * 所以给一个每秒在动的数字 —— 数字在减说明定时器活着，
     * 右边的时间在跳说明真的取到了新数据。
     */
    function RefreshMeter({ remainSec, updatedAt }) {
      const waiting = remainSec !== null && remainSec >= 0;
      return h("span", { className: "skd-meter", title: T("hintMeter") },
        h("span", { className: "skd-dot", "data-wait": waiting ? "1" : "0" }),
        T("nextRefresh"),
        h("b", null, remainSec === null ? "—" : `${remainSec}s`),
        updatedAt ? h("span", { className: "skd-meter-at" }, ` · ${updatedAt}`) : null);
    }

    function Hint({ text }) {
      if (!text) return null;
      return h("span", {
        className: "skd-hint", title: text, "aria-label": text, role: "note",
      }, "?");
    }

    /** 板块标记。创业板要跳出来 —— 用户买不了它 */
    function BoardTag({ board }) {
      if (!board) return null;
      return h("span", { className: "skd-mkt", "data-mkt": board }, board);
    }

    /**
     * 涨停 / 炸板 / 跌停 / 连板梯队 —— 全部做成可点的格子。
     *
     * 为什么改成格子并加下钻：原来这四样只是四行数字，用户看到「涨停 46 家」之后
     * 必然想「哪 46 家」。数得出来却点不进去，等于只给了一半。
     *
     * 为什么每个格子的数字必须来自它自己的列表来源：
     * 涨停/炸板取同花顺 overview（它的池子条数就是这两个数），
     * 跌停取本地全市场扫描（同花顺没有跌停池接口，试了 13 个路径名全 404）。
     * 混着取会出现「格子写 22 家、点进去 27 条」——看起来就像插件算错了。
     *
     * 首板不给下钻：它是「涨停总数 - 连板总数」的推算值，本身没有一份对应名单。
     */
    function LimitGrid({ overview, ladder, pools, onPick }) {
      const [drill, setDrill] = React.useState(null);
      const [st, setSt] = React.useState({ phase: "idle", data: null, error: null });
      // 点开的股票代码：点谁就在明细表下面展开谁的 K 线
      const [peek, setPeek] = React.useState(null);
      // 明细表的页码。三个池与连板梯队都是先整份取回来再前端切页 ——
      // 它们最多几百条，一次取完比每翻一页打一次接口省事也更快。
      const [lp, setLp] = React.useState(0);
      // 点「重试」时自增，靠它把取数 effect 重新跑一遍
      const [tries, setTries] = React.useState(0);

      const lu = overview?.limitUp?.today;
      const rows = Array.isArray(ladder) ? ladder : [];
      // 池子类型；连板高度的下钻不需要取数（ladder 里已经有名单）
      const poolKind = drill && drill.kind !== "ladder" ? drill.kind : null;

      React.useEffect(() => {
        if (!poolKind) { setSt({ phase: "idle", data: null, error: null }); return undefined; }
        let alive = true;
        setSt({ phase: "loading", data: null, error: null });
        api(`/pool?type=${poolKind}&limit=300`)
          .then((d) => { if (alive) setSt({ phase: "ready", data: d, error: null }); })
          .catch((e) => { if (alive) setSt({ phase: "failed", data: null, error: String(e?.message ?? e) }); });
        return () => { alive = false; };
      }, [poolKind, tries]);

      // 换池子 / 换板高时回到第 1 页，否则会拿着上一批的页码去切新名单
      React.useEffect(() => { setLp(0); }, [poolKind, drill?.height]);

      // 所有 hook 必须在第一个 return 之前 —— 这条注释以前就写在这里，但下面的 return
      // 被放在了上面那个 effect 的**前面**：数据没回来时只调了 6 个 hook，数据回来后调 7 个，
      // React 直接抛 #310（Rendered more hooks than during the previous render）。
      // 表现极具误导性：第一次点行情台必崩，切走再点回来就正常 ——
      // 因为第二次数据已在缓存里，第一帧就走完整路径，hook 数始终一致。
      if (!lu) return h(Msg, { text: `${T("limitUp")}：${T("unavailable")}`, hint: T("unavailableHint") });

      const cont = rows.reduce((a, r) => a + (nOr(r.number) ?? 0), 0);
      const first = Math.max(0, (nOr(lu.num) ?? 0) - cont);
      // 跌停只认本地扫描的家数：它才是「点进去那些行」的条数
      const ldCount = nOr(pools?.limitDown);

      const toggle = (next) => {
        // 换池子/换板高时把展开的个股一并收起，否则会继续展示上一个池子里的那只票
        setPeek(null);
        setDrill((cur) => (cur && cur.key === next.key ? null : next));
      };

      /**
       * 三个池格子的统一样式。
       *
       * 方向必须由格子语义显式给定，不能从数量推 —— 曾经写成 dirKey(count)，
       * 结果「跌停 27 家」因为 27 > 0 被判成「涨」涂成红色（用户当场看出来了）。
       * 数量是正数不代表行情是涨的，这两件事没有关系。
       *
       * @param {string} tone up=涨停（红）| warn=炸板（警示色）| down=跌停（绿）
       */
      const poolTile = (key, label, count, sub, kind, tone, hint) => h("button", {
        key, className: "skd-bcell skd-lcell", type: "button",
        "data-d": tone,
        "data-active": drill?.key === key ? "1" : "0",
        disabled: nOr(count) === null,
        // 按钮自己的 title 只说「能点」；术语解释挂在问号上，两者不抢
        title: T("drillHint"),
        onClick: () => toggle({ key, kind, label }),
      },
        h("span", { className: "skd-bcell-n" }, label, h(Hint, { text: hint })),
        h("span", { className: "skd-bcell-v" }, nOr(count) === null ? "—" : `${count} 家`),
        h("span", { className: "skd-bcell-s" }, sub));

      /** 连板高度的格子：点下去看这一高度里的个股 */
      const ladderTile = (r) => h("button", {
        key: `h${r.height}`, className: "skd-bcell skd-lcell", type: "button",
        "data-d": "up",
        "data-active": drill?.key === `h${r.height}` ? "1" : "0",
        title: T("drillHint"),
        onClick: () => toggle({ key: `h${r.height}`, kind: "ladder", height: r.height, label: `${r.height} ${T("height")}` }),
      },
        h("span", { className: "skd-bcell-n" }, `${r.height} ${T("height")}`, h(Hint, { text: T("hintLadder") })),
        h("span", { className: "skd-bcell-v" }, `${r.number ?? "—"} 家`),
        h("span", { className: "skd-bcell-s" }, (r.stocks ?? []).slice(0, 3).map((s) => s.name).join(" ")));

      // 下钻明细：连板走内存里的 ladder，三个池走 /pool
      const ladderStocks = drill?.kind === "ladder"
        ? (rows.find((r) => r.height === drill.height)?.stocks ?? [])
        : null;
      const listRows = ladderStocks ?? (Array.isArray(st.data?.items) ? st.data.items : []);
      // 每页 10 条（与 BoardDrill 的 SIZE 保持一致）
      const PAGE = 10;
      const pageCount = Math.max(1, Math.ceil(listRows.length / PAGE));
      const safeLp = Math.min(lp, pageCount - 1);
      const pageRows = listRows.slice(safeLp * PAGE, safeLp * PAGE + PAGE);

      return h("div", null,
        h("div", { className: "skd-bgrid" },
          poolTile("limitup", T("limitUp"), nOr(lu.num), nOr(lu.rate) === null ? "" : `封板率 ${num(lu.rate * 100)}%`, "limitup", "up", T("hintLimitUp")),
          poolTile("broke", T("burst"), nOr(lu.openNum), `历史 ${lu.historyNum ?? "—"}`, "broke", "warn", T("hintBroke")),
          poolTile("limitdown", T("limitDown"), ldCount,
            nOr(pools?.limitDown) === null ? T("unavailable") : T("localScan"), "limitdown", "down", T("hintLimitDown")),
          // 首板也能下钻：名单 = 涨停池 − 连板梯队（宿主 /pool?type=firstboard 算好）
          poolTile("firstboard", T("firstBoard"), first, T("estimated"), "firstboard", "flat", T("hintFirstBoard")),
          ...rows.map(ladderTile)),

        drill
          ? h("div", { className: "skd-bdrill" },
            h("div", { className: "skd-bdrill-hd" },
              h("span", { className: "skd-bdrill-t" }, `${drill.label} · ${listRows.length} 家`),
              h("span", { className: "skd-meta" }, st.phase === "loading" ? T("loading")
                : st.data?.source ? st.data.source : ""),
              h("button", { className: "skd-btn", "data-xs": "1", type: "button",
                onClick: () => setDrill(null) }, T("close"))),

            st.error
              ? h("div", { className: "skd-drill-err" },
                h(Msg, { text: st.error, hint: T("unavailableHint") }),
                h("button", {
                  className: "skd-btn", "data-xs": "1", type: "button",
                  onClick: () => setTries((n) => n + 1),
                }, T("retry")))
              : null,
            // 左栏名单、右栏明细与 K 线。以前详情在下方，看完还得滚回去点下一只
            h("div", { className: "skd-drill-body" },
              splitView(peek ? h(StockPeek, { code: peek, onClose: () => setPeek(null) }) : null, [
            listRows.length > 0
              ? h("table", { className: "skd-tbl skd-btbl" },
                // 列只留三样：名称（带上市板块）、现价、涨跌幅。
                // 原来那列「连板」用户明确说不需要 —— 涨停的票本来就都是板，
                // 他要看的是幅度和价格。连板高度挪到名称的 title 里还留着。
                h("thead", null, h("tr", null,
                  // 表头是「名称」不是「自选」：这一列列的是涨停/成分股名单，
                  // 与自选表复用同一个词条会让读者以为这里也是自选股（曾如此）。
                  h("th", null, T("stock")),
                  h("th", null, T("price")),
                  h("th", null, T("pct")))),
                h("tbody", null, ...pageRows.map((r) => h("tr", { key: r.code },
                  h("td", null, h("button", {
                    className: "skd-name skd-name-btn", type: "button",
                    title: [
                      r.name,
                      r.code,
                      r.board,
                      nOr(r.continueNum) === null ? "" : `${r.continueNum} 板`,
                      r.reason ?? "",
                    ].filter(Boolean).join(" · "),
                    onClick: () => { setPeek((cur) => (cur === r.code ? null : r.code)); onPick?.(r.code); },
                  },
                    h("span", null, r.name || r.code),
                    h(BoardTag, { board: r.board }),
                    h("span", { className: "skd-code" }, r.code))),
                  h("td", { className: `skd-num ${dir(r.changePct)}` },
                    nOr(r.price) === null ? "—" : num(r.price)),
                  h("td", { className: `skd-num ${dir(r.changePct)}` },
                    nOr(r.changePct) === null ? "—" : pct(r.changePct))))))
              : null,

            // 分页：10 条一页。只在一页装不下时出现，不占无谓的版面
            listRows.length > PAGE
              ? h("div", { className: "skd-pager" },
                h("button", {
                  className: "skd-btn", "data-xs": "1", type: "button",
                  disabled: safeLp <= 0, onClick: () => setLp((p) => Math.max(0, p - 1)),
                }, T("pagePrev")),
                h("span", { className: "skd-meta" }, `${safeLp + 1} / ${pageCount} ${T("pages")}`),
                h("button", {
                  className: "skd-btn", "data-xs": "1", type: "button",
                  disabled: safeLp + 1 >= pageCount, onClick: () => setLp((p) => p + 1),
                }, T("pageNext")))
              : null,

            listRows.length === 0 && st.phase !== "loading" && !st.error
              ? h(Msg, { text: T("empty") }) : null])))
          : null);
    }

    /**
     * 板块格子。
     *
     * 为什么从列表改成格子：列表一行一个板块，一屏放不下几个，且「哪个最狠」
     * 要靠读数字比大小。格子把每个板块做成一块可点的方块，颜色直接编码强弱，
     * 一眼就能扫出头部；点进去就是该板块的成分股。
     *
     * 只有两个维度：涨最狠、跌最狠，都来自同花顺行业板块榜的两端。
     * 原本还有第三个「涨停最多」，已经删掉 —— 它和上面涨停那张卡讲的是同一批股票
     * （都是今天涨停的板块），两个入口只会让人以为是两回事。
     *
     * 概念板块没有可用的涨跌幅数据源（同花顺概念列表页不提供涨跌幅），
     * 所以这里只有行业 —— 这一点写进 title 提示，不假装覆盖了全部板块。
     */
    function BoardGrid({ rank, onPick }) {
      const [dim, setDim] = React.useState("up");
      const [drill, setDrill] = React.useState(null);

      const dims = [
        { id: "up", label: T("boardUp"), hint: T("hintBoardUp"), items: Array.isArray(rank?.up) ? rank.up : [] },
        { id: "down", label: T("boardDown"), hint: T("hintBoardDown"), items: Array.isArray(rank?.down) ? rank.down : [] },
      ];
      const cur = dims.find((d) => d.id === dim) ?? dims[0];

      // 两个维度都拿不到才算整块不可用；只挂一个就只少那一个 tab
      if (dims.every((d) => d.items.length === 0)) {
        return h(Msg, { text: `${T("sectors")}：${T("unavailable")}`, hint: T("unavailableHint") });
      }

      const closeDrill = () => setDrill(null);

      return h("div", null,
        h("div", { className: "skd-btabs" },
          ...dims.map((d) => h("button", {
            key: d.id, className: "skd-btab", type: "button",
            "data-on": d.id === dim ? "1" : "0",
            disabled: d.items.length === 0,
            onClick: () => { setDim(d.id); closeDrill(); },
          }, d.label, h("span", { className: "skd-btab-n" }, String(d.items.length)), h(Hint, { text: d.hint }))),
          h("span", { className: "skd-meta skd-bhint" }, T("drillHint"))),

        h("div", { className: "skd-bgrid" },
          ...cur.items.map((x) => {
            // 板块代码来自同花顺行业板块榜，成分股页认的就是这同一套 881xxx，
            // 所以永远能下钻；drillTarget 保留判空只为以后换源时不至于点出空面板
            const drillTarget = x.code ? { code: x.code, kind: "thshy", name: x.name } : null;
            const active = drill && drillTarget && drill.code === drillTarget.code;
            return h("button", {
              key: `i${x.code}`,
              className: "skd-bcell", type: "button",
              // 必须用 dirKey（给属性）而不是 dir（给 class），否则 data-d 拿到的是类名，
              // 所有 [data-d="..."] 规则全部静默失效
              "data-d": dirKey(x.changePct),
              "data-active": active ? "1" : "0",
              disabled: !drillTarget,
              title: drillTarget
                ? `${x.name} · ${pct(x.changePct)} · ${T("drillHint")}`
                : `${x.name} · ${T("boardNoDrill")}`,
              onClick: () => setDrill(active ? null : drillTarget),
            },
              h("span", { className: "skd-bcell-n" }, x.name),
              h("span", { className: "skd-bcell-v" }, pct(x.changePct)),
              h("span", { className: "skd-bcell-s" },
                `${T("upDown")} ${nOr(x.upCount) ?? "—"}/${nOr(x.downCount) ?? "—"} · ${T("leader")} ${x.leader?.name || "—"}`));
          })),

        drill
          ? h(BoardDrill, { drill, onPick, onClose: closeDrill })
          : null);
    }

    /**
     * 板块下钻：该板块的成分股，按涨跌幅降序，每页 20 只。
     *
     * 为什么页码用 offset 而不是服务端页码：概念板块服务端 10 只/页、行业 20 只/页，
     * 两种页宽不一样。这里对外统一 20 只/页，换算在宿主 market.boardStocks 里做掉，
     * 前端只按 (offset, size) 说话。
     */
    function BoardDrill({ drill, onPick, onClose }) {
      // 每页 10 条。服务端那套「概念 10 只/页、行业 20 只/页」的页宽在宿主里换算掉，
      // 这里只按 10 说话 —— 用户要求所有下钻明细统一 10 条一页。
      const SIZE = 10;
      const [page, setPage] = React.useState(0);
      const [st, setSt] = React.useState({ phase: "loading", data: null, error: null });
      // 点开的股票代码：点谁就在表格下面展开谁的 K 线，不必跑到页面底部的自选详情
      const [peek, setPeek] = React.useState(null);
      // 点「重试」时自增，靠它把取数 effect 重新跑一遍
      const [tries, setTries] = React.useState(0);

      // 换板块必须回到第 1 页，否则会拿上一个板块的页码去请求新板块
      React.useEffect(() => { setPage(0); setPeek(null); }, [drill.code, drill.kind]);

      React.useEffect(() => {
        let alive = true;
        setSt((p) => ({ phase: "loading", data: p.data, error: null }));
        api(`/board?code=${encodeURIComponent(drill.code)}&kind=${encodeURIComponent(drill.kind)}&offset=${page * SIZE}&size=${SIZE}`)
          .then((data) => { if (alive) setSt({ phase: "ready", data, error: null }); })
          .catch((err) => { if (alive) setSt({ phase: "failed", data: null, error: String(err?.message ?? err) }); });
        return () => { alive = false; };
      }, [drill.code, drill.kind, page, tries]);

      const d = st.data;
      const totalPages = Math.max(1, d?.totalPages ?? 1);
      const rows = Array.isArray(d?.items) ? d.items : [];

      return h("div", { className: "skd-bdrill" },
        h("div", { className: "skd-bdrill-hd" },
          h("span", { className: "skd-bdrill-t" }, `${drill.name} · ${T("constituents")}`),
          // 翻不到更多时把原因写在这里，而不是让用户一直点「下一页」点出一片空白
          h("span", { className: "skd-meta" }, st.phase === "loading"
            ? T("loading")
            : d?.truncated ? T("freeLimit") : ``),
          h("button", { className: "skd-btn", "data-xs": "1", type: "button", onClick: onClose }, T("close"))),

        st.error
          ? h("div", { className: "skd-drill-err" },
            h(Msg, { text: st.error, hint: T("unavailableHint") }),
            h("button", {
              className: "skd-btn", "data-xs": "1", type: "button",
              onClick: () => setTries((n) => n + 1),
            }, T("retry")))
          : null,

        // 左栏是名单与分页，右栏是点开那只股票的明细与 K 线。
        // 以前详情在下方，看完 K 线还得滚回去点下一只。
        h("div", { className: "skd-drill-body" },
          splitView(peek ? h(StockPeek, { code: peek, onClose: () => setPeek(null) }) : null, [
            rows.length === 0 && !st.error
              ? h(Msg, { text: st.phase === "loading" ? T("loading") : T("empty") })
              : null,

            rows.length > 0
              ? h("table", { className: "skd-tbl skd-btbl" },
                h("thead", null, h("tr", null,
                  // 表头是「名称」不是「自选」：这一列列的是涨停/成分股名单，
                  // 与自选表复用同一个词条会让读者以为这里也是自选股（曾如此）。
                  h("th", null, T("stock")),
                  h("th", null, T("price")),
                  h("th", null, T("pct")))),
                h("tbody", null, ...rows.map((r) => h("tr", { key: r.code },
                  h("td", null, h("button", {
                    className: "skd-name skd-name-btn", type: "button",
                    title: [r.name, r.code, r.board].filter(Boolean).join(" · "),
                    onClick: () => { setPeek((cur) => (cur === r.code ? null : r.code)); onPick?.(r.code); },
                  },
                    h("span", null, r.name || r.code),
                    h(BoardTag, { board: r.board }),
                    h("span", { className: "skd-code" }, r.code))),
                  h("td", { className: `skd-num ${dir(r.changePct)}` }, nOr(r.price) === null ? "—" : num(r.price)),
                  h("td", { className: `skd-num ${dir(r.changePct)}` }, pct(r.changePct))))))
              : null,

            h("div", { className: "skd-pager" },
              h("button", {
                className: "skd-btn", "data-xs": "1", type: "button",
                disabled: page <= 0, onClick: () => setPage((p) => Math.max(0, p - 1)),
              }, T("prevPage")),
              h("span", { className: "skd-meta" }, `${page + 1} / ${totalPages} ${T("pages")}`),
              h("button", {
                className: "skd-btn", "data-xs": "1", type: "button",
                disabled: page + 1 >= totalPages, onClick: () => setPage((p) => p + 1),
              }, T("nextPage")))])));
    }

    /**
     * 北京时区的今天，形如 2026-10-20。
     *
     * 为什么固定用北京时区：用户机器的时区可能不是东八区，
     * 一旦用本地时区判断「今天」，行情日期与本地日期会错位，今日盈亏就清不准。
     */
    function todayKey() {
      try {
        // en-CA 恰好输出 YYYY-MM-DD
        return new Intl.DateTimeFormat("en-CA", {
          timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
        }).format(new Date());
      } catch {
        return new Date().toISOString().slice(0, 10);
      }
    }

    /**
     * 从行情里取出它属于哪一天。
     *
     * 参数是整只行情，不是 fields —— 腾讯把日期放在件外层的 time，
     * fields 里只有 25 个数值指标。早先这里读的是 fields.time，
     * 而真实数据里那个字段根本不存在，于是 quoteDate 永远返回 null：
     * 「昨收」标签从不出现，按日期生效的「今买」也从不生效。
     * 腾讯给的是 20261019161439 这种紧凑格式；取前 8 位就是日期。
     * 取不到就返回 null —— 那种情况下不做「是不是旧数据」的判断。
     */
    function quoteDate(q) {
      const t = q?.time;
      if (typeof t !== "string" || t.length < 8 || !/^[0-9]{8}/.test(t)) return null;
      return `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}`;
    }

    /**
     * 距离下一次自动刷新还有几秒。
     *
     * 纯函数，方便测边界（刚取完数据 / 已经超时 / 从没取过）。
     *
     * @param {number} lastAt 这批数据到达的本地时间戳，0 表示还没取过
     * @param {number|string} pollSec 刷新间隔（秒）
     * @param {number} nowMs 当前时间戳
     * @returns {number|null} 剩余秒数；从没取过数据时返回 null
     */
    function nextRefreshSec(lastAt, pollSec, nowMs) {
      if (!lastAt) return null;
      const sec = Number(pollSec);
      const ms = (Number.isFinite(sec) && sec > 0 ? sec : 10) * 1000;
      // 超时了也返回 0 而不是负数：界面上出现「-3s」会让人以为坏了
      return Math.max(0, Math.ceil((ms - (nowMs - lastAt)) / 1000));
    }

    /** 把 ISO 时间格式成 09:09:31，用于显示「上次取数时间」 */
    function clockText(at) {
      if (!at) return "";
      const d = new Date(at);
      if (Number.isNaN(d.getTime())) return "";
      try {
        return new Intl.DateTimeFormat("en-GB", {
          timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
        }).format(d);
      } catch {
        return d.toTimeString().slice(0, 8);
      }
    }

    /**
     * 就地编辑草稿：把某一格的新值合并进 positions / alerts。
     *
     * 抽成纯函数而不是写在 onCange 闭包里：它曾经埋在 DeskPage 里，
     * 于是「勾选框传布尔值 → 被当成非法数字 → 立刻删掉」这个 bug 测不到，
     * 只能靠用户点一遍才发现。
     *
     * @param {{positions?: object, alerts?: object}} draft 当前草稿
     * @param {"pos"|"alert"} kind 改的是持仓还是监控
     * @param {string} code 代码
     * @param {string} field 字段名
     * @param {string|boolean} raw 新值。勾选框给布尔，输入框给字符串
     * @returns {object} 新的草稿
     */
    function applyDraftEdit(draft, kind, code, field, raw) {
      if (!draft) return draft;
      const src = { ...(kind === "pos" ? draft.positions : draft.alerts) };
      const one = { ...(src[code] ?? {}) };
      if (typeof raw === "boolean") {
        // 布尔必须先分开处理：走 Number(String(true)) 会得到 NaN，
        // 被判成非法值后立刻删掉字段，表现是「勾永远打不上」
        if (raw) one[field] = true;
        else delete one[field];
      } else if (raw === "") {
        // 显式清空 = 删除该字段，不存 0
        delete one[field];
      } else {
        const n = Number(String(raw).trim());
        // 非法数字（比如粘贴了 "abc"）一律无视，保留已保存的值。
        // 原来是把字段删掉 —— 一次输错就把你之前填的成本抹了，太粗暴。
        if (Number.isFinite(n) && n > 0) one[field] = n;
      }
      if (Object.keys(one).length === 0) delete src[code]; else src[code] = one;
      return kind === "pos" ? { ...draft, positions: src } : { ...draft, alerts: src };
    }

    /**
     * 把「持有」标记一次性并进 positions。
     *
     * 为什么单独写一个而不是在提交时逐只调 applyDraftEdit：applyDraftEdit 收的是
     * 「某一格的新值」，而这里只可能知道「是否持有」这一件事 —— 走它的话，
     * 图片面板会顺带把用户已经填好的成本价与份额当成待改字段一起覆盖掉。
     *
     * 只加不删：没被勾的代码保持原样，`held` 已有的仍然保留。
     * 与 lib/store.js 的约定一致 —— held 只存 true，不存 false。
     *
     * @param {object} positions 现有的 positions
     * @param {string[]} codes 要标记为持有的代码
     * @returns {object} 新的 positions
     */
    function withHeld(positions, codes) {
      const src = { ...(positions ?? {}) };
      for (const code of codes ?? []) {
        if (!code) continue;
        src[code] = { ...(src[code] ?? {}), held: true };
      }
      return src;
    }

    /**
     * 进入某一行编辑时，把这行的持仓与监控拷成草稿。
     *
     * 为什么草稿只装一行：编辑入口挂在行尾，一次只编一只。整表草稿的写法下
     * 保存时必须整份提交，「保存」就天然带上了别的行 —— 编辑期间别处改过的行会被一起覆盖。
     *
     * @param {object} config 当前配置（含 positions / alerts）
     * @param {string} code 要编辑的代码
     * @returns {{positions: object, alerts: object}} 只含该代码的草稿
     */
    function rowEditDraft(config, code) {
      const p = config?.positions?.[code];
      const a = config?.alerts?.[code];
      return {
        positions: p ? { [code]: { ...p } } : {},
        alerts: a ? { [code]: { ...a } } : {},
      };
    }

    /**
     * 把逐行草稿并回整份配置，得到可以直接提交的完整对象。
     *
     * 必须显式传 code：applyDraftEdit 在该行字段被清空时会把 code 从草稿里整个删掉，
     * 于是「这一行被清空」和「这一行没动过」在草稿里长得一模一样。只有知道编的是谁，
     * 才能判断该覆盖还是该删除。
     *
     * @param {object} config 当前配置
     * @param {string} code 正在编辑的代码
     * @param {{positions?: object, alerts?: object}} draft 该行的草稿
     * @returns {{positions: object, alerts: object}} 完整配置片段，可直接交给 POST /config
     */
    function mergeEditDraft(config, code, draft) {
      const pos = { ...(config?.positions ?? {}) };
      const alerts = { ...(config?.alerts ?? {}) };
      const p = draft?.positions?.[code];
      const a = draft?.alerts?.[code];
      // 空对象等于「这行什么都不要了」—— 删掉，别留一个 {} 在配置里
      if (p && Object.keys(p).length > 0) pos[code] = p; else delete pos[code];
      if (a && Object.keys(a).length > 0) alerts[code] = a; else delete alerts[code];
      return { positions: pos, alerts };
    }

    /**
     * 自选表。持仓与价格监控**并进这张表**，不再另开一张。
     *
     * 为什么合并：成本、份额、盈亏、提醒本来就是「这一只自选股」的属性，
     * 分成两张表等于同一条信息要在两处各看一遍，还容易对不上行。
     * 用户的原话是「这应该是自选股票的一行吧」。
     *
     * 只读态的格是纯文本，编辑态的格才是输入框。
     *
     * 编辑改成**逐行**：入口挂到每个行尾，点谁编谁，保存 / 取消也只作用于这一行。
     * 原来那个按钮在卡片头上，一点就把 12 列同时变成输入框 —— 只想改一只股票，
     * 却要面对满屏输入框，别的行也没法继续看行情。
     *
     * 「持有」是纯标记列：只读时显示「持」，编辑时是勾选框。它不参与盈亏计算。
     *
     * @param {string|null} editingCode 正在编辑的行代码，null 表示整表只读
     */
    /**
     * 「当日买入」判定。老数据是 true，新数据是日期字符串，
     * 只有等于行情所属日期才算数 —— 否则昨天勾的今天还生效。
     *
     * 勾选框的 checked 和今日盈亏的基准必须共用这一个判定：两边各写一份的话，
     * 刷新后会出现「勾是空的、盈亏却按成本算」这种自相矛盾的界面。
     */
    function isBoughtToday(one, qd) {
      return one?.todayBuy === true || (qd !== null && one?.todayBuy === qd);
    }

    /**
     * 一只股票的盈亏拆解。
     *
     * 抽成纯函数，是因为「表里显示的数字」和「按这一列排序用的键」必须是同一套算法。
     * 两处各写一份的话，按今日盈亏排出来的顺序会和眼睛看到的数字对不上，
     * 而这种错位只在两只票数值接近时才暴露 —— 肉眼几乎抓不到。
     *
     * @param {object} q 整只行情（含 code / name / time / fields）
     * @param {object} one 该股的持仓配置（cost / shares / todayBuy / held）
     * @param {string} today yyyy-mm-dd
     */
    function pnlOf(q, one, today) {
      const f = F(q);
      const price = nOr(f?.price);
      const prev = nOr(f?.prevClose);
      const cost = nOr(one?.cost);
      const shares = nOr(one?.shares);
      const qd = quoteDate(q);
      // 行情不是今天的 → 今日盈亏无从谈起，按 null 处理，
      // 不让昨天的涨幅冒充今天的盈亏
      const stale = qd !== null && qd !== today;
      /**
       * 「今买」按日历上的今天算，不看行情属于哪一天。
       *
       * 用行情日期会出两种错：快照是昨天的时候，用户明明今天勾了「今买」，
       * 勾选框却显示没勾；而快照还是昨天时今日盈亏本来就是「—」，
       * 不存在「勾是空的、盈亏却按成本算」那种自相矛盾。
       */
      const bought = isBoughtToday(one, today);
      // 今买的仓位用成本价当基准，否则才用昨收
      const base = bought ? cost : prev;
      const todayPnl = stale || shares === null || price === null || base === null
        ? null : (price - base) * shares;
      const holdPnl = shares !== null && price !== null && cost !== null
        ? (price - cost) * shares : null;
      return { qd, price, prev, cost, shares, stale, bought, base, todayPnl, holdPnl };
    }

    /** 每页多少行。板块下钻那两处也是 10，别改单边 */
    const PAGE_SIZE = 10;

    /**
     * 表格能排序的列。提醒那两列不在里面：按「低价提醒」排序对你没有任何用处。
     *
     * 取值统一走 sortVal，键名与表头的 data-key 一一对应 —— 加一列忘了加这里，
     * 表现是点了表头没反应，比报错还难查。
     */
    const SORT_KEYS = ["name", "held", "price", "changePct", "avgDay", "avgWeek", "avgMonth",
      "cost", "shares", "mv", "weight", "todayPnl", "holdPnl"];

    function sortVal(it, key) {
      switch (key) {
        case "name": return String(it.q?.name ?? it.q?.code ?? "");
        case "held": return it.one?.held === true ? 1 : 0;
        case "price": return nOr(it.f?.price);
        case "changePct": return nOr(it.f?.changePct);
        // 日均价是实时报价里的，周/月是 /avg 后补的；后补的还没到时是 undefined，
        // 由 sortQuotes 当作「没数据」垫底，不会排到最前面当成 0
        case "avgDay": return nOr(it.f?.avgPrice);
        case "avgWeek": return nOr(it.avg?.week);
        case "avgMonth": return nOr(it.avg?.month);
        case "cost": return nOr(it.one?.cost);
        case "shares": return nOr(it.one?.shares);
        // 市值与占比由 rows 预计算，不在这里重算：排序与显示读同一个值
        case "mv": return it.mv;
        case "weight": return it.weight;
        case "todayPnl": return it.todayPnl;
        case "holdPnl": return it.holdPnl;
        default: return null;
      }
    }

    /**
     * 键盘在表格里上下走一步。
     *
     * 只回答「按这个键该把焦点放到哪一只」，不碰 DOM —— 这样它能被单独验，
     * 而不用在自检里伪造 activeElement。
     *
     * @param {string[]} codes 当前页的代码，按屏幕顺序
     * @param {string|null} current 现在焦点在哪一只
     * @param {string} key 键名
     * @returns {string|null} 该聚焦的代码
     */
    function nextRowCode(codes, current, key) {
      const list = Array.isArray(codes) ? codes : [];
      if (list.length === 0) return null;
      if (key === "Home") return list[0];
      if (key === "End") return list[list.length - 1];
      const i = list.indexOf(current);
      if (key === "ArrowDown") return list[i < 0 ? 0 : Math.min(list.length - 1, i + 1)];
      if (key === "ArrowUp") return list[i < 0 ? 0 : Math.max(0, i - 1)];
      return current ?? list[0];
    }

    /**
     * 排序。没数据的行（null）永远垫底，不随正逆序翻面 ——
     * 翻面的话，按涨跌排序时「没数据」会挤在涨得最多的那几只前面，
     * 而那几行恰恰是你最想先看到的。
     */
    function sortQuotes(items, key, dir) {
      if (!key || !SORT_KEYS.includes(key)) return items;
      const mul = dir === "asc" ? 1 : -1;
      return [...items].sort((a, b) => {
        const va = sortVal(a, key);
        const vb = sortVal(b, key);
        const na = va === null || va === undefined;
        const nb = vb === null || vb === undefined;
        if (na && nb) return 0;
        if (na) return 1;
        if (nb) return -1;
        if (typeof va === "number" && typeof vb === "number") return (va - vb) * mul;
        // 名称按中文排序：股票名基本是中文，用码位比大小会排成随机顺序
        return String(va).localeCompare(String(vb), "zh-Hans-CN") * mul;
      });
    }

    function QuoteTable({ list, watch, onRemove, onPick, onClearPos, config, editingCode, draft, onChange,
      onEdit, onSave, onCancel, onAlertSave }) {
      /**
       * 排序与翻页都放组件内：QuoteTable 只有自选表一个调用点，
       * 状态往上传要给 DeskPage 再加两个 useState，没有收益。
       *
       * 两个钩子必须在「空列表直接 return」之前 —— 否则 list 变空的那一次渲染
       * 少调用两个钩子，React 直接抛 rendered fewer hooks than expected，
       * 表现是整张表消失，而错误信息里不会出现「表」这个字。
       */
      /**
       * 默认按「持有」排序：打开自选表第一眼要看到的是自己买了的那几只，
       * 而不是「当初加进自选的先后顺序」。未持有的行保持自选顺序（sort 稳定），
       * 所以这个默认值不会把表打乱成随机次序。
       */
      const [sort, setSort] = React.useState(viewMemo.sort);
      // 「已清仓」的二次确认状态：记着哪一行正在问，4 秒没确认就自己收回
      const [clearAsk, setClearAsk] = React.useState(null);
      /**
       * 提醒面板展开在哪一行（null = 没展开），以及面板里的草稿。
       *
       * 为什么不复用持仓编辑那套 draft：两者互不影响 —— 只改提醒不该顺手把
       * 成本、份额也带进草稿，反过来改持仓也不该覆盖提醒。所以这里另存一份，
       * 保存时只写 alerts 这一个键。
       */
      const [alertCode, setAlertCode] = React.useState(null);
      const [alertForm, setAlertForm] = React.useState({});
      /** AI 填的进度与结论，只属于当前展开的那一行 */
      const [alertAi, setAlertAi] = React.useState({ phase: "idle", note: "" });

      /** 打开某一行的提醒面板：把已存的值拷进草稿，没存的留空 */
      const openAlert = (code) => {
        const curAlert = config?.alerts?.[code] ?? {};
        setAlertCode(code);
        setAlertForm({ ...curAlert });
        setAlertAi({ phase: "idle", note: "" });
      };
      /**
       * 关掉面板。
       *
       * 不弹「确定放弃修改吗」：面板里就五个数，点开就能再填一遍；
       * 而一个确认框会让「只想看一眼」变成两次点击。
       */
      const closeAlert = () => {
        setAlertCode(null);
        setAlertForm({});
        setAlertAi({ phase: "idle", note: "" });
      };
      /**
       * 把面板里的值清成「能直接写进配置」的样子。
       *
       * 空串与 NaN 都要去掉：输入框清空后 value 是 ""，直接存进去会变成
       * {"low": ""}，而判定那侧只认数字，结果是「设了但永远不响」。
       */
      const cleanAlertForm = (form) => {
        const out = {};
        for (const k of ["low", "high", "pctDown", "pctUp"]) {
          const n = typeof form[k] === "number" ? form[k] : Number(form[k]);
          if (form[k] !== "" && form[k] !== null && form[k] !== undefined && Number.isFinite(n) && n > 0) out[k] = n;
        }
        if (form.back === true) out.back = true;
        return out;
      };

      /** 这一行设了几项提醒：按钮上带个数，不展开也知道有没有设过 */
      const alertCountOf = (a) => (a ? ["low", "high", "pctDown", "pctUp"].filter((k) => typeof a[k] === "number").length
        + (a.back === true ? 1 : 0) : 0);
      /**
       * 键盘导航用的行元素登记表。
       *
       * 用 ref 表而不是给行加 tabIndex=0：一页 10 行都进 Tab 序列的话，
       * 想从表格走到下面的按钮要按 10 次 Tab。
       */
      const rowEls = React.useRef({});
      /** 固定高度滚动窗口的容器：点表头排序后要把它滚回顶部 */
      const tblRef = React.useRef(null);
      /**
       * 把某一行滚进窗口 —— 只动竖向。
       *
       * 为什么不用 scrollIntoView：它会连带滚动**所有**可滚动祖先，包括横向。
       * 自选表本身就比左栏宽（要横向滚才能看到行尾的「编辑」），所以点「编辑」时
       * scrollIntoView 会把横向也滚过去，左半边（名称、持有那几列）就被推出去了。
       * 用户的原话是「点击编辑后看不到左侧的操作栏」。
       *
       * 这里只改容器自己的 scrollTop，并且把吸顶表头与贴底合计行的高度让出来。
       *
       * @param {string} code 行对应的代码
       */
      const revealRow = (code) => {
        const box = tblRef.current;
        const el = rowEls.current[code];
        if (!box || !el || typeof box.getBoundingClientRect !== "function") return;
        const head = box.querySelector("thead")?.offsetHeight ?? 0;
        const foot = box.querySelector("tfoot")?.offsetHeight ?? 0;
        const br = box.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        const top = r.top - br.top;
        const bottom = r.bottom - br.top;
        if (top < head) box.scrollTop += top - head;
        else if (bottom > br.height - foot) box.scrollTop += bottom - (br.height - foot);
      };
      React.useEffect(() => {
        if (!clearAsk) return undefined;
        const timer = setTimeout(() => setClearAsk(null), 4000);
        return () => clearTimeout(timer);
      }, [clearAsk]);
      // 编辑中的那一行要滚进窗口：整表渲染后它可能在视口外，而「保存 / 取消」
      // 就挂在这一行上 —— 看不见等于草稿没地方提交。
      React.useEffect(() => {
        if (!editingCode) return;
        revealRow(editingCode);
      }, [editingCode]);
      // 排序与翻页也要接上：用户按涨幅排好、翻到第三页，切去会话再回来不该回到「持有优先第一页」
      React.useEffect(() => { viewMemo.sort = sort; }, [sort]);
      /**
       * 周/月均价是后补的：日均价在实时报价里现成，这两个得按日 K 算，
       * 一次请求最多 50 只，所以整张自选表一次取完，翻页不用重取。
       *
       * 这个 effect 必须在「空列表直接 return」之前 —— 否则 list 变空的那一次渲染
       * 少调用一个钩子，React 直接抛 rendered fewer hooks than expected。
       */
      const [avg, setAvg] = React.useState({});
      const avgCodes = (Array.isArray(list) ? list : []).map((q) => q?.code).filter(Boolean).join(",");
      React.useEffect(() => {
        if (!avgCodes) return undefined;
        let alive = true;
        const load = () => api(`/avg?codes=${encodeURIComponent(avgCodes)}`)
          .then((r) => { if (alive) setAvg(r?.avgs ?? {}); })
          // 均价拿不到不该干扰主表：那两列显示「—」，价格和盈亏照常
          .catch(() => { /* 保持上一次的值 */ });
        load();
        // 60 秒一次：今天那根日 K 的收盘价盘中一直在变，但没必要跟着 10 秒的行情一起刷 ——
        // 每 10 秒刷等于 10 秒重算一遍 10 只票的日 K，而均价一分钟才变得出一分钱
        const t = setInterval(load, 60000);
        return () => { alive = false; clearInterval(t); };
      }, [avgCodes]);

      /**
       * 所属板块：东财一个批量接口给全表，取不到就只是不标，不影响任何行情数字。
       *
       * 不跟着行情刷新：行业归属按季度才变，取一次就够；这里也不挂定时器，
       * 自选增删（avgCodes 变化）时才重取。同样必须放在空列表 return 之前。
       */
      const [sectors, setSectors] = React.useState({});
      React.useEffect(() => {
        if (!avgCodes) return undefined;
        let alive = true;
        api(`/sectors?codes=${encodeURIComponent(avgCodes)}`)
          .then((r) => { if (alive) setSectors(r?.sectors ?? {}); })
          .catch(() => { /* 拿不到就不标板块 */ });
        return () => { alive = false; };
      }, [avgCodes]);

      if (!Array.isArray(list) || list.length === 0) return h(Msg, { text: T("empty") });
      // 表格渲染时取一次「今天」，整张表用同一个基准，避免逐行调用跨过零点
      const today = todayKey();
      /** 该行该读哪份数据：正在编辑的那一行读草稿，其余读已保存的配置 */
      const rowOf = (code, kind) => {
        const s = editingCode === code ? draft : config;
        return (kind === "pos" ? (s?.positions ?? {}) : (s?.alerts ?? {}))[code] ?? {};
      };
      const cell = (code, kind, field, step) => {
        const one = rowOf(code, kind);
        return editingCode === code
          ? h("input", {
            className: "skd-input skd-num skd-hcell",
            type: "number", step, min: "0", inputMode: "decimal",
            value: one[field] ?? "",
            onChange: (e) => onChange?.(kind, code, field, e.target.value),
          })
          : h("span", { className: "skd-num skd-hval" },
            nOr(one[field]) === null ? "—" : String(nOr(one[field])));
      };

      // 每行先算好一份「行情 + 持仓 + 盈亏 + 周月均价 + 所属板块」，排序和渲染都读它
      const rows = list.map((q) => {
        const one = rowOf(q.code, "pos");
        const alert = rowOf(q.code, "alert");
        const r = { q, f: F(q), one, alert, avg: avg[q.code], sector: sectors[q.code], ...pnlOf(q, one, today) };
        /**
         * 市值 = 份额 × 现价。
         *
         * 用现价而不是成本：这一列回答的是「现在这一块值多少钱」，
         * 用它算占比才是当前真实仓位。停牌或没填份额时为 null，显示「—」。
         */
        r.mv = r.shares === null || r.price === null ? null : r.price * r.shares;
        // 这条提醒现在触发了没有：表格里要标出来，否则用户只看得见阈值看不见状态
        r.hit = alertHit(alert, r.price, r.prev, r.cost);
        return r;
      });
      /**
       * 仓位占比 = 这一只的市值 ÷ 全部持仓市值。
       *
       * 分母只算「勾了持有且市值算得出来」的行：把没持有的票算进去，
       * 5 只持仓的占比会被摊薄成很小的数，看着像每只都很轻。
       * 分母为 0（还没填份额）时整列都是 null，不显示 0%。
       */
      const heldMv = rows.filter((r) => r.one?.held === true && r.mv !== null);
      const totalMv = heldMv.reduce((a, r) => a + r.mv, 0);
      for (const r of rows) {
        r.weight = r.mv === null || totalMv <= 0 || r.one?.held !== true ? null : r.mv / totalMv;
      }
      const sorted = sortQuotes(rows, sort.key, sort.dir);
      /**
       * 合计行。
       *
       * 只统计「勾了持有」的行，并且一只算不出来就整列显示「—」：
       * 拿 2 只的和冒充 3 只的合计，比不显示更糟（药丸那边用的是同一个口径）。
       * 它按全表算，不按当前页 —— 翻页看的是同一批持仓。
       */
      const totRows = rows.filter((r) => r.one?.held === true);
      const sumOf = (k) => (totRows.length > 0 && totRows.every((r) => r[k] !== null)
        ? totRows.reduce((a, r) => a + r[k], 0) : null);
      const tot = { todayPnl: sumOf("todayPnl"), holdPnl: sumOf("holdPnl"), mv: sumOf("mv") };
      const pnlCls = (v) => "skd-num" + (v === null ? "" : v > 0 ? " skd-up" : v < 0 ? " skd-down" : "");
      // 不再分页：整张表一次画完，外层窗口固定高度、上下滚动（见 CSS 的 .skd-htblwrap）。
      // 原来 10 条一页要左右翻，用户的原话是「不应该做成左右翻页」——
      // 他比对的是表格本身该滚动，而不是像书一样翻页。
      /**
       * 编辑中的那一行必须留在视野里。
       *
       * 否则改到一半点一下表头排序，那一行可能被排到别的页去，
       * 「保存 / 取消」跟着一起消失，草稿还在内存里却没有任何入口能提交，
       * 用户只能刷新页面、白填一遍。
       */
      const editIdx = editingCode ? sorted.findIndex((it) => it.q.code === editingCode) : -1;
      const view = sorted;
      /**
       * 方向键在行间移动焦点，Home / End 跳到本页首尾；到页尾再按 ↓ 翻页。
       *
       * 正在编辑时不抢键：成本和份额的输入框里，箭头要留给光标移动。
       */
      const onTableKeyDown = (e) => {
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
        const tag = e.target?.tagName;
        if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
        const codes = view.map((it) => it.q.code);
        if (codes.length === 0) return;
        e.preventDefault?.();
        const cur = codes.find((c) => rowEls.current[c] === e.target
          || rowEls.current[c]?.contains?.(e.target)) ?? null;
        const next = nextRowCode(codes, cur, e.key);
        const el = next ? rowEls.current[next] : null;
        if (el && typeof el.focus === "function") el.focus();
        // 整表都在窗口里滚：焦点移出视野时把它带回来，否则按方向键会「按了没反应」。
        // 只滚竖向 —— 横向跟着动的话，行尾那几个按钮会把名称列挤出视野。
        if (next) revealRow(next);
      };

      /** 点表头：同一列再点一次换方向；换列时按常识给初始方向 */
      const toggleSort = (key) => {
        setSort((s) => (s.key === key
          ? { key, dir: s.dir === "asc" ? "desc" : "asc" }
          : { key, dir: key === "name" ? "asc" : "desc" }));
        // 换了排序把窗口滚回顶部：用户点表头就是想看「排在最前面的是谁」，
        // 停在刚才滚到的位置会让他以为排序没生效。
        if (tblRef.current && typeof tblRef.current.scrollTo === "function") tblRef.current.scrollTo({ top: 0 });
      };

      /**
       * 提醒面板（展开在数据行下面）。
       *
       * 为什么是「行下方展开」而不是弹窗：弹窗会盖住行情，而设阈值时正需要看着价格与该股位置。
       * 为什么是 colSpan 一整行：面板里有五个输入框，塞进行尾那一格会把操作栏撑成两行。
       *
       * @param {object} q 这一行的报价
       * @returns {object} 表格行元素
       */
      const alertPanelRow = (q) => {
        const setF = (k, v) => setAlertForm((f) => ({ ...f, [k]: v }));
        const numInput = (k, step, placeholder) => h("input", {
          type: "number", step, className: "skd-af-in", "data-af": k,
          placeholder: placeholder ?? "",
          value: alertForm[k] ?? "",
          onChange: (e) => setF(k, e.target.value),
        });
        const fill = async () => {
          if (alertAi.phase === "loading") return;
          setAlertAi({ phase: "loading", note: "" });
          try {
            const r = await api(`/alerts/suggest?code=${encodeURIComponent(q.code)}`);
            // 只填进面板，不保存：提醒会真的弹，得让人先看一眼再改
            setAlertForm((f) => {
              const next = { ...f };
              for (const k of ["low", "high", "pctDown", "pctUp", "back"]) {
                if (r?.[k] === null || r?.[k] === undefined) continue;
                next[k] = r[k];
              }
              return next;
            });
            setAlertAi({
              phase: "done",
              note: r?.source === "ai"
                ? (r.reason ? `${T("aiPickAi")}：${r.reason}` : T("aiPickAi"))
                : T("aiPickCode"),
            });
          } catch (err) {
            setAlertAi({ phase: "failed", note: `${T("aiFillFailed")}：${String(err?.message ?? err)}` });
          }
        };
        return h("tr", { className: "skd-alertrow", key: `${q.code}-alerts` },
          h("td", { colSpan: watch ? 14 : 6 },
            h("div", { className: "skd-alertform" },
              h("label", { className: "skd-af" }, h("span", null, T("alertLow")), numInput("low", "0.001", "—")),
              h("label", { className: "skd-af", title: T("hintAlertPct") }, h("span", null, T("alertPctDown")), numInput("pctDown", "0.5", "—")),
              h("label", { className: "skd-af" }, h("span", null, T("alertHigh")), numInput("high", "0.001", "—")),
              h("label", { className: "skd-af", title: T("hintAlertPct") }, h("span", null, T("alertPctUp")), numInput("pctUp", "0.5", "—")),
              h("label", { className: "skd-todaybuy", title: T("hintAlertBack") },
                h("input", {
                  type: "checkbox", "data-af": "back",
                  checked: alertForm.back === true,
                  onChange: (e) => setF("back", e.target.checked),
                }),
                T("alertBack")),
              h("button", {
                className: "skd-btn", "data-xs": "1", type: "button",
                "data-ai-fill": "1", title: T("hintAiFill"),
                disabled: alertAi.phase === "loading",
                onClick: fill,
              }, alertAi.phase === "loading" ? T("aiFilling") : T("aiFill")),
              h("button", {
                className: "skd-btn", "data-xs": "1", "data-primary": "1", type: "button",
                "data-alert-save": "1",
                onClick: async () => {
                  await onAlertSave?.(q.code, cleanAlertForm(alertForm));
                  closeAlert();
                },
              }, T("saveEdit")),
              h("button", {
                className: "skd-btn", "data-xs": "1", type: "button",
                "data-alert-cancel": "1", onClick: closeAlert,
              }, T("cancelEdit")),
              alertAi.note
                ? h("span", { className: "skd-ai-note", "data-ai-note": alertAi.phase }, alertAi.note) : null)));
      };

      /** 表头单元格。key 为空表示这列不参与排序（比如行尾的按钮列） */
      const th = (key, label, cls, title) => h("th", { key: key ?? label, className: cls, title },
        key
          ? h("button", {
            className: "skd-th-sort", type: "button", "data-key": key,
            "data-dir": sort.key === key ? sort.dir : "",
            title: T("hintSort"), onClick: () => toggleSort(key),
          }, label, sort.key === key ? (sort.dir === "asc" ? " ▲" : " ▼") : null)
          : label);

      return h("div", { className: "skd-tblwrap skd-htblwrap", ref: tblRef },
        h("table", { className: "skd-tbl skd-htbl", onKeyDown: onTableKeyDown, "data-kbd": "1" },
          h("thead", null, h("tr", null,
            // 表头是「名称」不是「自选」：这一列列的是股票名字，而卡片本身已经叫自选了，
            // 再写一遍自选只是把标题重复进表头，占地方还答非所问。
            th("name", T("stock")),
            // 持有标记紧挨名称：它是这一行的属性，不是行情指标，别混进后面涨跌那一片
            watch ? th("held", T("held"), "skd-heldcol") : null,
            th("price", T("price")),
            th("changePct", T("pct")),
            // 换手和成交额换成了三条均价：用户看自选时关心的是「现在这个价相对日均/周均/月均贵不贵」，
            // 换手、成交额在明细里还在，点开就有
            th("avgDay", T("avgDay")),
            th("avgWeek", T("avgWeek")),
            th("avgMonth", T("avgMonth")),
            // 以下五列只在自选表里出现（持仓 / 监控都属于自选股的属性）
            watch ? th("cost", T("cost")) : null,
            watch ? th("shares", T("shares")) : null,
            // 市值与占比：回答「这一块值多少钱、占多少」，调仓时看集中度用
            watch ? th("mv", T("mv"), null, T("hintMv")) : null,
            watch ? th("weight", T("weight"), null, T("hintWeight")) : null,
            watch ? th("todayPnl", T("todayPnl")) : null,
            watch ? th("holdPnl", T("holdPnl")) : null,
            // 提醒不再占一列：它是「对这只票做一次配置」，不是行情指标。
            // 摆成一列会天天占着宽度，而它一个月才改一次 —— 挪到行尾操作栏，点一下才展开。
            watch ? h("th", { className: "skd-actcol" }, "") : null)),
          h("tbody", null, ...view.map((it) => {
            const { q, f, one } = it;
            const tr = h("tr", { key: q.code },
          // 名称做成按钮而不是给整行挂 onClick：整行可点会把「点哪都能展开」这件事做进去，
          // 但键盘用户永远聚焦不到它
          h("td", null, h("button", {
            className: "skd-name skd-name-btn", type: "button",
            "data-code": q.code,
            // roving tabindex：整张表只留一个 Tab 停靠点，其余行走方向键
            tabIndex: q.code === view[0]?.q.code ? 0 : -1,
            ref: (el) => { rowEls.current[q.code] = el; },
            onClick: () => onPick?.(q.code),
          },
            h("span", null, q.name ?? q.code),
            q.kind ? h("span", { className: "skd-tag" }, q.kind) : null,
            // 所属板块：只放行业名（ETF 没有，不占位），地域与概念在 title 里。
            // 不放进按钮内部的话点击会展开明细，所以刻意留在按钮里 —— 它是这只票的属性
            it.sector?.industry
              ? h("span", { className: "skd-sector", title: sectorHint(it.sector) }, it.sector.industry)
              : null,
            h("span", { className: "skd-code" }, q.code),
            // 行情日期不是今天 → 明确标出来，别让昨天的涨幅冒充今天的盈亏
            it.stale
              ? h("span", { className: "skd-tag skd-tag-stale", title: T("hintStale") }, T("staleTag")) : null,
            // 提醒已经触发：标在名字旁边。只显示阈值不显示状态的话，
            // 用户得自己拿现价和阈值比一遍才知道响过没有
            it.hit
              ? h("span", {
                className: "skd-tag skd-tag-alert", "data-alert": it.hit,
                title: T("hintAlertHit"),
              }, alertTagText(it.hit)) : null)),
          // 持有标记列。空着不画东西，让 td:empty::after 补「—」，
          // 免得「未持有」和「没填过」在视觉上一样。
          watch ? h("td", { key: "held", className: "skd-heldcol" },
            editingCode === q.code
              ? h("label", { className: "skd-heldedit", title: T("hintHeld") },
                h("input", {
                  type: "checkbox",
                  checked: one.held === true,
                  onChange: (e) => onChange?.("pos", q.code, "held", e.target.checked),
                }))
              : (one.held === true
                ? h("span", { className: "skd-tag skd-tag-held", title: T("hintHeld") }, T("heldTag"))
                : null)) : null,
          h("td", { className: `skd-num ${dir(f.changePct)}` }, fieldText("price", f.price, q)),
          h("td", { className: `skd-num ${dir(f.changePct)}` }, fieldText("changePct", f.changePct, q)),
          // 均价 0 只可能是「今天还没有成交」（停牌），写成 0.00 会被读成「均价是 0 元」
          h("td", { className: "skd-num", title: T("hintAvgDay") },
            nOr(f.avgPrice) > 0 ? fieldText("avgPrice", f.avgPrice, q) : null),
          h("td", {
            className: "skd-num",
            title: nOr(it.avg?.week) === null ? T("avgUnavailable") : T("hintAvgWeek"),
          }, avgText(it.avg?.week, q)),
          h("td", {
            className: "skd-num",
            title: nOr(it.avg?.month) === null ? T("avgUnavailable") : T("hintAvgMonth"),
          }, avgText(it.avg?.month, q)),
          ...(watch ? (() => {
            // 盈亏怎么算的见 pnlOf：这里只取结果，不再算第二遍 ——
            // 表里显示的数与排序用的键出自同一个函数，点表头排出来的顺序才和眼睛看到的对得上
            const { bought, todayPnl, holdPnl } = it;
            const cls = (v) => "skd-num " + (v === null ? "" : v > 0 ? "skd-up" : v < 0 ? "skd-down" : "");
            return [
              h("td", { key: "cost" }, editingCode === q.code
                ? h("span", { className: "skd-costcell" },
                  cell(q.code, "pos", "cost", "0.001"),
                  h("label", { className: "skd-todaybuy", title: T("hintTodayBuy") },
                    h("input", {
                      type: "checkbox",
                      checked: bought,
                      onChange: (e) => onChange?.("pos", q.code, "todayBuy", e.target.checked),
                    }),
                    T("todayBuyShort")))
                : h("span", { className: "skd-costcell" },
                  cell(q.code, "pos", "cost", "0.001"),
                  bought ? h("span", { className: "skd-tag", title: T("hintTodayBuy") }, T("todayBuyShort")) : null)),
              h("td", { key: "shares" }, cell(q.code, "pos", "shares", "1")),
              h("td", { key: "mv", className: "skd-num" }, amount(it.mv)),
              h("td", { key: "w", className: "skd-num skd-dim" }, ratioPct(it.weight)),
              h("td", { key: "tp", className: cls(todayPnl) }, money(todayPnl)),
              h("td", { key: "hp", className: cls(holdPnl) }, money(holdPnl)),
              // 提醒不在这里：挪进了行尾操作栏（点「提醒」在行下方展开面板）
              // 行尾操作：只读时是「提醒 / 分析 / 编辑 / 清仓 / 移除」，编辑持仓时换成「保存 / 取消」。
              // 编辑入口放行尾而不是卡片头，是为了让人一眼看出「我在改哪一只」——
              // 卡片头的按钮离具体的行太远，编辑态又整表生效，很容易改错行。
              h("td", { key: "rm", className: "skd-actcol" },
                editingCode === q.code
                  ? h("span", { className: "skd-actbtns" },
                    h("button", {
                      className: "skd-btn", "data-xs": "1", "data-primary": "1", type: "button",
                      onClick: () => onSave?.(q.code),
                    }, T("saveEdit")),
                    h("button", {
                      className: "skd-btn", "data-xs": "1", type: "button",
                      onClick: () => onCancel?.(q.code),
                    }, T("cancelEdit")))
                  : h("span", { className: "skd-actbtns" },
                    // 提醒：一次针对这只票的配置动作，不是行情指标，所以放操作栏。
                    // 设过阈值时按钮上带个数，不展开也知道这只票有提醒
                    h("button", {
                      className: "skd-btn", "data-xs": "1", type: "button",
                      "data-alerts": q.code, "data-on": alertCode === q.code ? "1" : "0",
                      title: T("hintAlertCol"),
                      onClick: () => (alertCode === q.code ? closeAlert() : openAlert(q.code)),
                    }, alertCountOf(it.alert) > 0
                      ? `${T("alertCol")} ${alertCountOf(it.alert)}`
                      : T("alertCol")),
                    // 分析按钮不在这里：分析改成表格下面独立一栏（自己选票），
                    // 行尾留着它会让「分析哪一只」既在这里、又在那里，两处不同步
                    h("button", {
                      className: "skd-btn", "data-xs": "1", type: "button",
                      onClick: () => onEdit?.(q.code),
                    }, T("edit")),
                    // 已清仓：只清这只票的持仓与提醒，股票仍在自选里。
                    // 两次点击才生效 —— 成本和份额填一次很麻烦，误点一次就没了
                    (config?.positions?.[q.code] || config?.alerts?.[q.code])
                      ? h("button", {
                        className: "skd-btn", "data-xs": "1", type: "button",
                        "data-clear": q.code, "data-asking": clearAsk === q.code ? "1" : "0",
                        title: T("clearPosHint"),
                        onClick: () => {
                          if (clearAsk === q.code) { setClearAsk(null); onClearPos?.(q.code); }
                          else setClearAsk(q.code);
                        },
                      }, clearAsk === q.code ? T("clearPosConfirm") : T("clearPos"))
                      : null,
                    h("button", {
                      className: "skd-btn", "data-xs": "1", type: "button",
                      onClick: () => onRemove?.(q.code),
                    }, T("remove")))),
            ];
          })() : []));
            // 面板挂在数据行下面：展开时不挤走别的列，也不改表格宽度
            return h(React.Fragment, { key: q.code }, tr,
              alertCode === q.code ? alertPanelRow(q) : null);
          })),
        // 合计行：按全表算，不按当前页；一只算不出来就整列「—」
        watch
          ? h("tfoot", null, h("tr", { className: "skd-tfoot" },
            h("td", null, `${T("totalRow")} ${totRows.length} ${T("pillUnit")}`),
            h("td", null), h("td", null), h("td", null), h("td", null), h("td", null), h("td", null),
            h("td", null), h("td", null),
            h("td", { className: "skd-num" }, amount(tot.mv)),
            h("td", { className: "skd-num skd-dim" }, tot.mv === null || tot.mv <= 0 ? "—" : ratioPct(1)),
            h("td", { className: pnlCls(tot.todayPnl) }, money(tot.todayPnl)),
            h("td", { className: pnlCls(tot.holdPnl) }, money(tot.holdPnl)),
            h("td", null)))
          : null),
        // 不再有分页器：窗口固定高度、表格自己在里面上下滚（见 .skd-htblwrap）
      );
    }

    /** 腾讯的 time 是 "20261019142003" 这种紧凑串，直接显示不好读 */
    function stampText(t) {
      const s = typeof t === "string" ? t : "";
      if (!/^\d{14}$/.test(s)) return null;
      return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)} ${s.slice(8, 10)}:${s.slice(10, 12)}:${s.slice(12, 14)}`;
    }

    /**
     * 明细分组。
     *
     * 刻意按「字段是否存在」渲染，而不是写死一段模板：指数的 fields 里根本没有
     * turnover / pe / pb / limitUp / limitDown / orderDiff，而方案 §8 有一条验收标准
     * 正是「指数明细不得出现换手率 / 市盈率 / 市净率 / 涨跌停价 / 委比」。
     * 按存在性渲染，这条自动成立，且以后新增品种既不会漏字段也不会多出看着像真的假字段。
     */
    /**
     * 位置类指标。全部由已有字段算出来，不引入新的上游字段。
     *
     * 为什么算而不是取：方案 §5.2 把「位置」列为一组（区间位置、距涨停/跌停空间、相对均价强弱），
     * 但腾讯没有直接给这几个字段，取不到就只能自己算。用相对百分比而不是绝对价差 ——
     * 一百块的股票和一千块的股票同样差一毛，含义完全不同。
     *
     * @returns {Array<[string, string]>} 字段名与文本；算不出的整行不出现（指数没有涨跌停价）
     */
    function positionRows(q) {
      const f = F(q);
      const p = nOr(f.price);
      if (p === null || p === 0) return [];

      /** 现价到目标价还差多少。目标是上方的涨停价时才用这个 */
      const gapUpTo = (target) => {
        const n = nOr(target);
        if (n === null || n <= 0) return null;
        return pct(((n - p) / p) * 100);
      };
      /**
       * 现价离下方目标还有多少空间。
       *
       * 不能复用 gapUpTo：那个算的是 (目标 − 现价)，对跌停价会得出负数，
       * 而「距跌停还有多少空间」显然应该是正的。这是自检逮到的第二处符号错误。
       */
      const roomDownTo = (target) => {
        const n = nOr(target);
        if (n === null || n <= 0) return null;
        return pct(((p - n) / p) * 100);
      };
      /** 现价高于某个参考价多少 */
      const above = (base) => {
        const n = nOr(base);
        return n === null ? null : pct(((p - n) / p) * 100);
      };
      /** 现价高于均价多少。均价是分母，所以单独一个分支 */
      const vsAvg = () => {
        const n = nOr(f.avgPrice);
        if (n === null || n === 0) return null;
        return pct(((p - n) / n) * 100);
      };

      return [
        ["fromHigh", above(f.high)],
        ["fromLow", above(f.low)],
        ["toLimitUp", gapUpTo(f.limitUp)],
        ["toLimitDown", roomDownTo(f.limitDown)],
        ["vsAvg", vsAvg()],
      ].filter(([, text]) => text !== null);
    }

    /**
     * 现价在当日最高与最低之间的位置。0 = 贴着最低，1 = 贴着最高。
     *
     * @returns {number|null} 拿不到高低、或最高等于最低时返回 null，调用方据此不画这条
     */
    function rangeRatio(q) {
      const f = F(q);
      const p = nOr(f.price);
      const hi = nOr(f.high);
      const lo = nOr(f.low);
      if (p === null || hi === null || lo === null || hi <= lo) return null;
      return Math.min(1, Math.max(0, (p - lo) / (hi - lo)));
    }

    /**
     * 委比 =（委买量 − 委卖量）/（委买量 + 委卖量）。
     *
     * 为什么不直接取上游的委比字段：腾讯那个位置（[86]）在本项目的探针里从没被证实过，
     * 而买五档与卖五档的挂单量都在手上，按定义算出来是确定的。
     * 口径是「五档挂单量」，与行情软件上常见的委比一致。
     *
     * @returns {string|null} 百分比文本；没有盘口（指数）时返回 null
     */
    function orderRatio(q) {
      const sumVol = (side) => {
        const rows = Array.isArray(q?.ladder?.[side]) ? q.ladder[side] : [];
        const vals = rows.map((r) => nOr(r?.volume)).filter((v) => v !== null);
        return vals.length === 0 ? null : vals.reduce((a, b) => a + b, 0);
      };
      const b = sumVol("bids");
      const s = sumVol("asks");
      if (b === null || s === null || b + s === 0) return null;
      return pct(((b - s) / (b + s)) * 100);
    }

    const DETAIL_GROUPS = [
      { title: "gPrice", keys: ["price", "change", "changePct", "prevClose", "open", "high", "low", "avgPrice", "amplitude"] },
      { title: "gVolume", keys: ["volume", "amount", "volRatio", "turnover"] },
      { title: "gValuation", keys: ["pe", "peDyn", "peStatic", "pb", "totalCap", "floatCap"] },
      { title: "gOrderbook", keys: ["orderDiff", "outer", "inner"] },
      { title: "gLimit", keys: ["limitUp", "limitDown"] },
    ];

    /**
     * 明细字段的说明。键与 DETAIL_GROUPS / positionRows 里的字段名一一对应。
     *
     * 值写成 thunk 而不是 "hintPrice" 这样的字符串键：自检那条「声明了却用不上」的规则
     * 是静态扫 T("字面量") 的，写成字符串键它看不见，会把这些词条全报成多余的。
     * 与 KLINE_PERIODS 同一个约定。
     */
    const FIELD_HINT = {
      price: () => T("hintPrice"),
      change: () => T("hintChange"),
      changePct: () => T("hintChangePct"),
      prevClose: () => T("hintPrevClose"),
      open: () => T("hintOpen"),
      high: () => T("hintHigh"),
      low: () => T("hintLow"),
      avgPrice: () => T("hintAvgPrice"),
      amplitude: () => T("hintAmplitude"),
      volume: () => T("hintVolume"),
      amount: () => T("hintStockAmount"),
      volRatio: () => T("hintVolRatio"),
      turnover: () => T("hintTurnover"),
      pe: () => T("hintPe"),
      peDyn: () => T("hintPeDyn"),
      peStatic: () => T("hintPeStatic"),
      pb: () => T("hintPb"),
      totalCap: () => T("hintTotalCap"),
      floatCap: () => T("hintFloatCap"),
      orderDiff: () => T("hintOrderDiff"),
      outer: () => T("hintOuter"),
      inner: () => T("hintInner"),
      limitUp: () => T("hintLimitUpPrice"),
      limitDown: () => T("hintLimitDownPrice"),
      fromHigh: () => T("hintFromHigh"),
      fromLow: () => T("hintFromLow"),
      toLimitUp: () => T("hintToLimitUp"),
      toLimitDown: () => T("hintToLimitDown"),
      vsAvg: () => T("hintVsAvg"),
      orderRatio: () => T("hintOrderRatio"),
      bids: () => T("hintBids"),
      asks: () => T("hintAsks"),
    };

    /**
     * 「能不能加仓」：四条件 + 历史频率 + 位置表。
     *
     * 为什么挂在详情面板底部而不是另开一个抽屉：点一行就能看到，不用在两块视图之间跳。
     * 但整块有 40 多行，窄栏放不下，所以默认只露结论那两行，展开才给两张表。
     *
     * autoOpen 为真时直接展开 —— 行尾那个「分析」按钮存在的唯一理由就是这个：
     * 点「分析」和点行的区别只有一处，这块要不要先展开。
     */
    /**
     * 位置代号 -> 大白话。
     *
     * 宿主的 position 池用 S.lo20 / R.ma60 这种编号，是给 agent 工具用的（契约里「只写编号」）。
     * 但界面上给人看，编号一个字都不该出现 —— 用户原话是「P.cost 这些我还是看不懂」。
     */
    const LEVEL_NAME = (id) => {
      const base = String(id ?? "").slice(2);
      if (base === "lo20") return T("lvLo20");
      if (base === "lo60") return T("lvLo60");
      if (base === "hi60") return T("lvHi60");
      if (base === "ma20") return T("lvMa20");
      if (base === "ma60") return T("lvMa60");
      if (base === "atr1") return T("lvAtr1");
      if (base === "atr2") return T("lvAtr2");
      if (base === "vp") return T("lvVp");
      if (base === "cost") return T("lvCost");
      // 决策引擎自己造出来的三条边界：没有现成位置可引用时会用到。
      // 不补这几条的话，概率图上会直接冒出 U.atr3 / K.stopCap 这种代号
      if (base === "atr3") return T("lvAtr3");
      if (base === "atr") return T("lvAtrDown");
      if (base === "stop") return T("lvStop");
      if (base === "stopCap") return T("lvStopCap");
      if (base === "entry") return T("lvEntry");
      return id;
    };

    /** 四个形态的人话规则，与 lib/baserates.js 的 verify 一一对应 */
    const COND_RULE = (id) => {
      if (id === "C1") return T("ruleC1");
      if (id === "C2") return T("ruleC2");
      if (id === "C3") return T("ruleC3");
      if (id === "C4") return T("ruleC4");
      return "";
    };

    /** 一条判断的结论词。用词按「人话优先」：不写正/负边缘，写「有优势 / 是个坑 / 分不开」 */
    const JUDGE_WORD = (j) => {
      if (j === "pos") return T("judgePos");
      if (j === "neg") return T("judgeNeg");
      if (j === "none") return T("judgeNone");
      return T("judgeTiny");
    };

    /**
     * 五问徽标的配色。
     *
     * 只分四档，不按「好/坏」上红绿：A 股用户默认红涨绿跌，而「该卖」在语义上不是坏事。
     * 所以「能做/能拿」用成功色，「要等/要减」用警示色，时长档用中性强调色，
     * 「答不了」压暗 —— 颜色只回答「这问能不能行动」，方向由正文说。
     */
    const ADV_TONE = {
      可以: "skd-adv-v-ok", 小仓可以: "skd-adv-v-ok", 继续拿: "skd-adv-v-ok", 没有明显风险: "skd-adv-v-ok",
      等一下: "skd-adv-v-warn", 等回踩: "skd-adv-v-warn", 等放量确认: "skd-adv-v-warn",
      该卖: "skd-adv-v-warn", 分批减: "skd-adv-v-warn", 先减一半: "skd-adv-v-warn",
      资金面: "skd-adv-v-warn", 公告面: "skd-adv-v-warn", 估值面: "skd-adv-v-warn", 财务面: "skd-adv-v-warn",
  趋势面: "skd-adv-v-warn",
      // 最重的一档单独一个色：它说的是「别做」或「走掉」，不是「再等等」。
      // 以前这两个词不在表里，于是落到默认的淡灰上 —— 越重的结论越看不见
      不行: "skd-adv-v-no", 清仓: "skd-adv-v-no",
      几天: "skd-adv-v-info", 一两周: "skd-adv-v-info", 一个月以上: "skd-adv-v-info", 三个月以上: "skd-adv-v-info",
      数据不够: "skd-adv-v-muted",
    };
    const advTone = (v) => ADV_TONE[v] ?? "skd-adv-v-muted";

    /** 五问的问题名。写成 if 链而不是拼模板：拼出来的键名很难被静态检查发现漏字 */
    const ADV_NAME = (q) => {
      if (q === "buy") return T("advBuy");
      if (q === "add") return T("advAdd");
      if (q === "sell") return T("advSell");
      if (q === "hold") return T("advHold");
      if (q === "risk") return T("advRisk");
      return "";
    };

    /**
     * 「能不能加仓」：先说结论，再给理由，最后才是表。
     *
     * 第一版的教训：直接把 12 行频率表和 9 行位置表摊在用户面前，用户的第一反应是
     * 「这我看不懂」。问题不在数字，在于**没有任何一句告诉他这些数字在回答什么问题**。
     * 所以现在分三层：
     *   1. 默认：一句结论 + 一句理由（这两句是代码拼的，不靠模型）
     *   2. 展开：四条门槛逐条给「成立 / 不成立 + 为什么」
     *   3. 再展开：原始的两张表
     *
     * 数据只请求一次（/analysis），三层都是同一份 payload 的不同切面。
     */
    /**
     * 解读结果的跨页面缓存。
     *
     * 为什么必须有：切到别的页面再回行情台，DeskPage 整个卸载，组件里的 state 一起没了，
     * 而一次解读要花半分钟到两分钟（最大思考档）。用户看到的就是「刚生成的解读凭空消失」，
     * 再点一次又是两分钟。
     *
     * 为什么放 sessionStorage 而不是普通变量：内存变量在页面刷新后也没了；
     * 键里带当天日期，昨天的解读不会贴到今天的事实上。免费档与付费档内容不同，分开存。
     */
    const narrStore = (() => {
      const keyOf = (code, paid, hz) => `stock-desk.narr.${todayKey()}.${code}.${paid ? 1 : 0}.${hz ?? 0}`;
      /**
       * 复用窗口。
       *
       * 解读是对着「那一刻的价格」写的：盘中价格会动，隔一小时再拿旧文案回来，
       * 用户看到的数字就对不上了。30 分钟足够覆盖「切个页、看一眼别的票再回来」，
       * 又不至于把上午的话留到下午。
       */
      const TTL_MS = 30 * 60 * 1000;
      return {
        get(code, paid, hz) {
          try {
            const raw = window.sessionStorage?.getItem(keyOf(code, paid, hz));
            if (!raw) return null;
            const box = JSON.parse(raw);
            if (!box || typeof box !== "object" || !box.data) return null;
            if (!(Date.now() - Number(box.at) < TTL_MS)) return null;
            return box.data;
          } catch { return null; }
        },
        set(code, paid, data, hz) {
          try {
            window.sessionStorage?.setItem(keyOf(code, paid, hz), JSON.stringify({ at: Date.now(), data }));
          } catch { /* 存不下就算了 */ }
        },
      };
    })();

    /**
     * 解读留档：按「代码 + 档位 + 日期」每天留一条，总共留最近 60 条。
     *
     * 为什么单开一份而不是复用上面那个缓存：缓存是为了「别重复花钱」，
     * 30 分钟就过期；这里是为了「上周判断它能到多少」这种回看，
     * 所以放 localStorage、按天保留，且只存摘要（一句话结论 + 五问的判定）。
     */
    const narrHistory = (() => {
      const KEY = "stock-desk.narrHistory";
      const MAX = 60;
      const read = () => {
        try {
          const arr = JSON.parse(window.localStorage?.getItem(KEY) ?? "[]");
          return Array.isArray(arr) ? arr : [];
        } catch { return []; }
      };
      const write = (arr) => {
        try { window.localStorage?.setItem(KEY, JSON.stringify(arr)); } catch { /* 存不下就算了 */ }
      };
      return {
        all: read,
        /**
         * 记一条。同一天、同一只票、同一档位只留最新的一条 ——
         * 一天里点五次「重新生成」不该在历史里堆五行。
         */
        push(entry) {
          if (!entry || !entry.code || !entry.day) return;
          const sameDay = (x) => x.code === entry.code && x.day === entry.day
            && Boolean(x.paid) === Boolean(entry.paid);
          const arr = read().filter((x) => !sameDay(x));
          arr.push(entry);
          write(arr.sort((a, b) => b.at - a.at).slice(0, MAX));
        },
        /** 这只票这一档的历史，最新在前 */
        of(code, paid) {
          return read()
            .filter((x) => x.code === code && Boolean(x.paid) === Boolean(paid))
            .sort((a, b) => b.at - a.at)
            .slice(0, 10);
        },
      };
    })();

    /** 把一次解读压成一条留档记录（只留摘要，不留整段文本） */
    function narrEntry(code, paid, data) {
      const n = data?.narration ?? {};
      if (!n.summary && !(n.advice ?? []).length) return null;
      return {
        at: Date.now(),
        day: todayKey(),
        code,
        paid: Boolean(paid),
        summary: String(n.summary ?? "").slice(0, 200),
        advice: (n.advice ?? []).map((a) => ({ q: a?.q ?? "", verdict: String(a?.verdict ?? "").slice(0, 40) })),
        route: data?.route?.model ?? "",
      };
    }

    /** 历史里那一行：8-22 14:05 */
    function narrStamp(at) {
      try {
        const d = new Date(at);
        const p = (v) => String(v).padStart(2, "0");
        return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
      } catch { return ""; }
    }

    /**
     * 模型解读（P3）。
     *
     * 为什么单开一块而不是塞进结论行：这一段的每一句都是模型写的，出错的概率与
     * 代码算出来的结论不在一个量级上。混在一起显示，用户没法区分哪句可以质疑。
     * 所以带一个「模型生成 · 非计算」的标签，并且永远排在代码结论之后。
     *
     * 三种降级，对应三种用户动作：
     *   · 本机没有模型 → 按钮置灰 + 说明为什么，不要让用户点了才报错
     *   · 这次失败 → 留在原地给「重新生成」，不清空已经看到的代码结论
     *   · 内容为空 → 说「没给出可用的内容」，而不是显示一个空壳
     */
    function NarrBlock({ code, paid = true, hz = null, seed = null, onPaths = null }) {
      const [cap, setCap] = React.useState(null);
      // 挂载时先看缓存：切页回来不该让用户再等两分钟
      const [st, setSt] = React.useState(() => {
        const hit = narrStore.get(code, paid, hz);
        return hit ? { phase: "ok", data: hit, err: null } : { phase: "idle", data: null, err: null };
      });

      // 能力探测只做一次：它回答的是「这台机器有没有配模型」，与看哪只票无关
      React.useEffect(() => {
        let alive = true;
        api("/narrate")
          .then((d) => { if (alive) setCap(d); })
          .catch(() => { if (alive) setCap({ available: false }); });
        return () => { alive = false; };
      }, []);

      // 换股票要作废旧内容：留着上一只的解读比什么都不显示更危险
      React.useEffect(() => {
        const hit = narrStore.get(code, paid, hz);
        setSt(hit ? { phase: "ok", data: hit, err: null } : { phase: "idle", data: null, err: null });
      }, [code, paid, hz]);

      // 点一次「分析」时，解读是和表格一起取回来的：直接把结果灌进来，不用再点第二次。
      // 放在重置之后，两者同时跑时最终状态是「已生成」
      React.useEffect(() => {
        if (seed?.narration) {
          narrStore.set(code, paid, seed, hz);
          const he = narrEntry(code, paid, seed);
          if (he) narrHistory.push(he);
          setSt({ phase: "ok", data: seed, err: null });
        }
      }, [seed]);

      const make = (noCache = false) => {
        setSt({ phase: "loading", data: null, err: null });
        // 90 秒：实测一次生成 6~14 秒，但模型排队时可能更久；行情那 15 秒的默认值会把正常的慢请求判成失败
        // noCache：绕过今日投资的当日缓存重取一次（会重新扣约 73 次额度）
        // paid=0：免费档，后端不取付费数据，这一屏的「数据不够」是真的没买这份数据
        const qs = [];
        if (noCache) qs.push("nocache=1");
        if (!paid) qs.push("paid=0");
        // 180 秒：最大思考档 + 加大的输出额度下，一次解读可能要一两分钟
        // hz：这一屏看的是哪一档持有期，模型的事实表与结论都跟着它
        if (Number.isFinite(hz)) qs.push(`hz=${hz}`);
        // 180 秒：最大思考档 + 加大的输出额度下，一次解读可能要一两分钟
        api(`/narrate${qs.length ? `?${qs.join("&")}` : ""}`, { code, hz: Number.isFinite(hz) ? hz : null }, 180_000)
          .then((d) => {
            narrStore.set(code, paid, d, hz);
            const he = narrEntry(code, paid, d);
            if (he) narrHistory.push(he);
            setSt({ phase: "ok", data: d, err: null });
          })
          .catch((e) => setSt({ phase: "err", data: null, err: e?.message ?? String(e) }));
      };

      const n = st.data?.narration;
      const canMake = cap?.available !== false;
      // 把「三种走法各怎么办」交给上层那四种做法的表：两边并排才回答得了
      // 「点开一个做法，看每种情况多大可能、真发生了怎么办」。只在内容变了时才调，
      // 否则每次重渲染都 setState 一次，父层会无限重渲染。
      const pathsSig = (n?.paths ?? []).map((x) => `${x.sc}:${x.text}`).join("|");
      const pathsRef = React.useRef("");
      React.useEffect(() => {
        if (!onPaths || pathsSig === pathsRef.current) return;
        pathsRef.current = pathsSig;
        onPaths(n?.paths ?? null);
      }, [pathsSig, onPaths, n]);

      const btn = h("button", {
        className: "skd-btn", "data-xs": "1", type: "button",
        disabled: !canMake || st.phase === "loading",
        // 注意不能直接传 make：onClick 会把事件对象当第一个参数，变成「每次点击都绕过缓存」
        onClick: () => make(),
      }, st.phase === "ok" ? T("narrRetry") : T("narrMake"));

      // 数据错了（例如缓存里锁着旧值）时的逃生口。与「重新生成」分开：
      // 那个走缓存、不花额度；这个明确花钱，所以标题里把代价写死
      const refetchBtn = h("button", {
        className: "skd-btn", "data-xs": "1", type: "button",
        disabled: !canMake || st.phase === "loading",
        title: T("narrRefetchHint"),
        onClick: () => make(true),
      }, T("narrRefetch"));

      // 结果：术语表按「用户可能不懂」给，条数不定，所以整块没内容就不渲染
      const body = st.phase === "loading" ? h("div", { className: "skd-meta" }, T("narrLoading"))
        : st.phase === "err" ? h("div", { className: "skd-meta" }, `${T("narrFailed")}：${st.err}`)
          : st.phase !== "ok" ? (canMake ? null : h("div", { className: "skd-meta" }, T("narrNoModel")))
            : !n ? h("div", { className: "skd-meta" }, T("narrEmpty"))
              : h("div", { className: "skd-narr-body" },
                  n.summary ? h("div", { className: "skd-narr-sum" }, n.summary) : null,
                  // 结论的代价与失效条件。模型这一段必须写「为什么是这个动作、代价是什么、
                  // 什么情况下这条结论就不成立了」—— 它比 digest 过的五问更接近人话，
                  // 不渲染出来的话，模型写了也等于没写
                  n.decision?.text ? h("div", { className: "skd-narr-dec", "data-dec-text": "1" },
                    h("div", { className: "skd-narr-gt" }, T("narrDecT")),
                    h("div", { className: "skd-narr-li" }, n.decision.text)) : null,
                  // 三种走法各怎么办：概率与价位在上面那张图上，这里只放「那我做什么」
                  (n.paths ?? []).length ? h("div", { className: "skd-narr-paths", "data-paths": String(n.paths.length) },
                    h("div", { className: "skd-narr-gt" }, T("narrPathsT")),
                    ...n.paths.map((p) => h("div", { className: "skd-path-row", key: `p-${p.sc}`, "data-sc": p.sc },
                      h("span", { className: `skd-path-sc skd-psc-${p.sc}` },
                        T(p.sc === "up" ? "scUp" : p.sc === "down" ? "scDown" : "scFlat")),
                      h("span", { className: "skd-path-t" }, p.text)))) : null,
                  // 五问固定五行：模型漏答的那一问界面上就会缺一行，这是刻意的 ——
                  // 让它看得出「这问没答」，比糊一句「综合来看」更像一个经理在回话
                  (n.advice ?? []).length ? h("div", { className: "skd-adv" },
                    h("div", { className: "skd-narr-gt" }, T("narrAdvT")),
                    // 照原型改成格子：五个问题并排，答案一行够大，理由折进 details。
                    // 原来每问是问 / 答 / 理由三段竖排，五问就是一屏文字 —— 结论反而不显眼
                    h("div", { className: "skd-adv-grid", "data-adv-grid": String(n.advice.length) },
                      ...n.advice.map((a) => h("div", { className: "skd-adv-cell", key: `a-${a.q}`, "data-adv-q": a.q },
                        h("div", { className: "skd-adv-q" }, ADV_NAME(a.q)),
                        h("div", { className: `skd-adv-v ${advTone(a.verdict)}` }, a.verdict),
                        a.text ? h("details", { className: "skd-adv-why" },
                          h("summary", null, T("advWhy")), h("p", null, a.text)) : null))),
                    // 「能不能买」的档位是代码按财报判的，不是模型说的 —— 用户看到「不行」时
                    // 需要知道这是谁判的。模型原写得更乐观时已被下调，也必须说出来，
                    // 否则读起来像是模型自己前后矛盾。
                    st.data?.buyGate ? h("div", { className: "skd-adv-gate", "data-tone": st.data.buyGate.tone ?? "" },
                      h("span", null, T("narrGateHead")),
                      h("span", { className: `skd-adv-v ${advTone(st.data.buyGate.verdict)}` }, st.data.buyGate.verdict),
                      // 只有买点（含连带压下来的加仓）被压才说这句；卖点被压归下面那条
                      (st.data.downgraded ?? 0) - (st.data.downgradedSell ?? 0) > 0
                        ? h("span", { className: "skd-adv-gate-n" }, T("narrDowngraded")) : null) : null,
                    // 卖点的结论只看公司有没有实质变坏，与价格无关。单独一行，因为
                    // 「贵到不该买」和「公司变坏」是两件事，合并会把两种意思搅在一起
                    st.data?.sellGate?.applicable ? h("div", { className: "skd-adv-gate", "data-tone": st.data.sellGate.tone ?? "" },
                      h("span", null, T("narrSellGateHead")),
                      h("span", { className: `skd-adv-v ${advTone(st.data.sellGate.verdict)}` }, st.data.sellGate.verdict),
                      st.data.sellGate.hard >= 2
                        ? h("span", { className: "skd-adv-gate-n" }, fill(T("narrSellGateHits"), st.data.sellGate.hard)) : null,
                      st.data.downgradedSell > 0
                        ? h("span", { className: "skd-adv-gate-n" }, T("narrSellDowngraded")) : null) : null) : null,
                  n.why.length ? h("div", { className: "skd-narr-g" },
                    h("div", { className: "skd-narr-gt" }, T("narrWhyT")),
                    ...n.why.map((s, i) => h("div", { className: "skd-narr-li", key: `w${i}` }, s))) : null,
                  n.observations.length ? h("div", { className: "skd-narr-g" },
                    h("div", { className: "skd-narr-gt" }, T("narrObsT")),
                    ...n.observations.map((s, i) => h("div", { className: "skd-narr-li", key: `o${i}` }, s))) : null,
                  Object.keys(n.glossary ?? {}).length ? h("div", { className: "skd-narr-g" },
                    h("div", { className: "skd-narr-gt" }, T("narrGlossT")),
                    ...Object.entries(n.glossary).map(([k, v], i) => h("div", { className: "skd-narr-li", key: `g${i}` },
                      h("span", { className: "skd-narr-term" }, k), `　${v}`))) : null,
                  n.caveat ? h("div", { className: "skd-meta skd-narr-cav" }, n.caveat) : null,
                  // 语气检查：只提示、不改判。丢掉整段解读对用户更糟 ——
                  // 他会以为模型没答，而实际是「答了但没照这一档的写法」
                  n.voice?.issues?.length ? h("div", {
                    className: "skd-meta skd-narr-voice skd-dim",
                    "data-voice-issues": String(n.voice.issues.length),
                  }, fill(T("narrVoice"),
                    String(n.voice.issues.length),
                    [...new Set(n.voice.issues.map((x) => x.detail))].slice(0, 3).join("、"))) : null,
                  st.data.dropped > 0 ? h("div", { className: "skd-meta" }, fill(T("narrSkipped"), st.data.dropped)) : null,
                  h("div", { className: "skd-meta" },
                    // 占位符统一走 fill：手写 replace("{s}") 只有这一处用过，
                    // 结果是「哪些键用 fill、哪些键自己 replace」变成了要记的知识
                    fill(T("narrMeta"),
                      String(Math.round((st.data.ms ?? 0) / 100) / 10),
                      `${st.data.route?.provider ?? ""}/${st.data.route?.model ?? ""}`)
                    // 这一屏里有一部分是按次计费的数据：把用量写在用时旁边，
                    // 用户才知道「再点一次要不要花钱」
                    + (st.data.iv?.noKey ? T("narrIvNoKey")
                      : st.data.iv?.quotaGone ? T("narrIvQuotaGone")
                        : st.data.iv?.cached ? T("narrIvCached")
                          : st.data.iv ? fill(T("narrIvQuota"), st.data.iv.quota) : "")
                    // 有分块失败时不进缓存：必须说清「再点一次会再扣一遍」，
                    // 否则用户以为重试免费，连点几次就是几倍的钱
                    + (st.data.iv?.partial ? T("narrIvPartial") : "")),
                  // 历史留档：这只票这一档过去几天的判定，最新在前。
                  // 不重复今天这条 —— 今天的内容就在上面，列表只回答「以前怎么说的」
                  (() => {
                    const hist = narrHistory.of(code, paid).filter((x) => x.day !== todayKey());
                    if (hist.length === 0) return null;
                    return h("div", { className: "skd-narr-hist" },
                      h("div", { className: "skd-narr-gt" }, `${T("narrHistory")} ${hist.length}`,
                        h(Hint, { text: T("hintNarrHistory") })),
                      ...hist.map((x) => h("div", { className: "skd-narr-hi", key: `${x.day}-${x.at}` },
                        h("span", { className: "skd-narr-hs" }, narrStamp(x.at)),
                        h("span", { className: "skd-narr-hq" }, x.summary))));
                  })());

      return h("div", { className: "skd-ana-sec skd-narr" },
        h("div", { className: "skd-narr-hd" },
          h("span", { className: "skd-d-gt" }, T("narrTitle")),
          n ? h("span", { className: "skd-narr-badge" }, T("narrBadge")) : null,
          h(Hint, { text: T("narrHint") }),
          // 免费档里「重新取数」没有意义（本来就不取数），藏起来免得点了以为花了钱
          paid ? h("span", { className: "skd-narr-sp" }) : null,
          paid ? refetchBtn : null,
          btn),
        // 免费档在按钮旁边直说一句：这一屏为什么这么多「数据不够」
        !paid ? h("div", { className: "skd-meta skd-narr-free" }, T("narrFreeNote")) : null,
        // 付费档里为什么要说这一句：用户看到「付费档」旁边挂着一块「模型解读」，
        // 第一反应是「我不是付过钱了吗，怎么还是模型的话」。说清两笔账是分开的：
        // 额度只花在取数据（73 次），这段文字花的是本机模型的 token，不扣额度
        paid ? h("div", { className: "skd-meta skd-narr-paid", "data-narr-paid-note": "1" }, T("narrPaidNote")) : null,
        body);
    }

    /**
     * 结论词：决策块与场景块都要用同一份。
     *
     * 写两份的后果是同一个 build 在一处叫「建仓（分批买）」、另一处叫「可以建仓」——
     * 用户会以为那是两件事。所以只留这一个函数。
     *
     * @param {string} side decision.js 里的 stance.side
     * @returns {string} 人话
     */
    const stanceWord = (side) => ({
      build: T("decBuild"), "build-trial": T("decTrial"), add: T("decAdd"),
      hold: T("decHold"), trim: T("decTrim"), exit: T("decExit"), wait: T("decWait"),
    }[side] ?? side);

    /**
     * 三种走法与概率：可点的概率条。
     *
     * 为什么做成可点而不是直接铺三行表：用户的原话是「有没有可能利用图标可点击的方式展示
     * 每种情况的可能性、概率」。三行表的读法是「一堆数字」，而一行一根条 + 点开看处理方式，
     * 读法是「如果这样，我就那样」。差别在于是让人看见概率，还是让人去用概率。
     *
     * 默认选中「先到上方」：面板一出现就有内容，不点也不会是一块空白。
     * 竖线是盈亏平衡胜率 —— 上沿那根条短于它，就说明这个赔率不值当，一眼能看出来。
     *
     * 选中的行与持有期由 CanAdd 用 useState 管，这里写成普通函数（不用 hooks）：
     * 测试可以直接调用它拿渲染结果，与别的组件测法一致；也避免把整份 A 当成 props
     * 挂到一棵「函数节点」上，那样 JSON 序列化出来的树里会混进原始数据，看不出界面上有什么。
     */
    function scenarioChart({ d, held, hz, onHz, sel, onSel }) {
      const dec = d?.decision ?? null;
      if (!dec) return null;
      const trees = dec.trees ?? [];
      const tree = trees.find((t) => t.horizon === hz)
        ?? trees.find((t) => t.horizon === dec.primaryHorizon) ?? trees[0] ?? null;
      if (!tree || !tree.ok) {
        return h("div", { className: "skd-ana-sec" },
          h("div", { className: "skd-d-gt" }, T("scTitle")),
          h("div", { className: "skd-meta" }, T("scNoTree")));
      }
      const pct = (v) => (Number.isFinite(v) ? `${v.toFixed(1)}%` : "—");
      const px = (v) => (Number.isFinite(v) ? v.toFixed(2) : "—");
      const ci = (c) => (Array.isArray(c) ? `${Math.round(c[0])}~${Math.round(c[1])}%` : "—");
      const beWin = Number.isFinite(dec.ev?.beWin) ? dec.ev.beWin : null;
      const ROWS = [
        { sc: "up", name: T("scUp"), p: tree.pUp, ci: tree.ciUp, price: dec.up.price, id: dec.up.id, act: held ? T("scActUpHeld") : T("scActUpEmpty"), after: `${T("scAfterUp")} ${pct(tree.upHoldPct)}`, days: tree.medianUpDays },
        { sc: "flat", name: T("scFlat"), p: tree.pFlat, ci: null, price: null, id: null, act: held ? T("scActFlatHeld") : T("scActFlatEmpty"), after: `${T("scFlatRet")} ${Number.isFinite(tree.medianFlatRet) ? `${tree.medianFlatRet.toFixed(2)}%` : "—"}`, days: null },
        { sc: "down", name: T("scDown"), p: tree.pDown, ci: tree.ciDown, price: dec.down.price, id: dec.down.id, act: held ? T("scActDownHeld") : T("scActDownEmpty"), after: `${T("scAfterDown")} ${pct(tree.downHoldPct)}`, days: tree.medianDownDays },
      ];
      const cur = ROWS.find((r) => r.sc === sel) ?? ROWS[0];

      // 分成几块分别构建再拼：这一段嵌套了六层 h()，一次性写成一个表达式时
      // 括号数错一个就是整个插件加载失败（踩过一次），拆开后每块自己平衡
      const hd = h("div", { className: "skd-sc-hd" },
        h("span", { className: "skd-d-gt" }, T("scTitle")),
        h(Hint, { text: T("hintSc") }),
        h("span", { className: "skd-sc-tabs" },
          ...trees.map((t) => h("button", {
            key: `hz${t.horizon}`, type: "button", className: "skd-btn", "data-xs": "1",
            "data-hz": String(t.horizon), "data-on": t.horizon === tree.horizon ? "1" : "0",
            disabled: !t.ok, title: t.ok ? "" : T("scNoTree"),
            onClick: () => onHz?.(t.horizon),
          }, `${t.horizon}${T("unitD")}`))));

      /**
       * 三档概率合成一根 100% 的条。
       *
       * 为什么还要在三条可点的条上面再加一根：那三条各自从 0 起画，读者要自己把
       * 22.3 / 59.5 / 18.2 加起来才看得出「六成时间是白等」。一根条把比例关系直接画出来，
       * 下面那三条仍然负责「点开看怎么办」—— 一个回答占比，一个回答处置，不重复。
       */
      const stack = h("div", { className: "skd-sc-stack", "data-sc-stack": "1", role: "img",
        "aria-label": ROWS.map((r) => `${r.name} ${pct(r.p)}`).join("，") },
        ...ROWS.map((r) => h("div", {
          key: `seg${r.sc}`,
          className: `skd-sc-seg skd-sc-seg-${r.sc}`,
          style: { width: `${Math.max(0, Math.min(100, r.p ?? 0)).toFixed(1)}%` },
          "data-seg": r.sc,
          title: `${r.name} ${pct(r.p)}`,
          onClick: () => onSel?.(r.sc),
          // 段里不写字：实心色块上的文字要么靠 on-brand 令牌（仓库里没有），要么硬编码白色
          // （某个主题下必然白底白字）。占比数字下面那三行本来就有，这里只画比例
        })));

      const rowsEl = h("div", { className: "skd-sc-rows" },
        ...ROWS.map((r) => h("div", {
          key: r.sc, className: "skd-sc-row", "data-sc": r.sc,
          "data-sel": sel === r.sc ? "1" : "0",
          role: "button", tabIndex: 0,
          title: T("scClick"),
          onClick: () => onSel?.(r.sc),
          onKeyDown: (e) => { if (e.key === "Enter" || e.key === " ") onSel?.(r.sc); },
        },
        h("span", { className: "skd-sc-name" }, r.name),
        h("span", { className: "skd-sc-track" },
          h("span", { className: "skd-sc-fill", style: { width: `${Math.max(0, Math.min(100, r.p ?? 0)).toFixed(1)}%` } }),
          // 盈亏平衡线只画在「先到上方」那一条上：它是「这个机会要多大才够本」的参照
          r.sc === "up" && beWin !== null
            ? h("span", {
              className: "skd-sc-be",
              style: { left: `${Math.max(0, Math.min(100, beWin))}%` },
              title: fill(T("scNeed"), `${beWin}%`),
            })
            : null),
        // 「n=264」是统计教材里的写法：换成「样本 264 次」
        h("span", { className: "skd-sc-val" }, `${pct(r.p)}`, h("em", { className: "skd-sc-n" }, `　${T("scSample")} ${tree.n} 次`)))));

      const detail = h("div", { className: "skd-sc-detail", "data-sc-detail": cur.sc },
        // 这一档的结论：切换持有期不只是换概率，结论本身也会变（实测 8 只票 6 只不一致）。
        // 不显示的话，上面那排按钮就只是「换张图」，用户看不出换档到底意味着什么。
        (() => {
          const rows = Array.isArray(dec.byHorizon) ? dec.byHorizon.filter((x) => x?.ok) : [];
          const me = rows.find((x) => x.horizon === tree.horizon) ?? null;
          if (!me) return null;
          const def = rows.find((x) => x.isPrimary) ?? null;
          const same = def ? def.stance?.side === me.stance?.side : true;
          const w = stanceWord;
          return h("div", { className: "skd-ana-kv", "data-hzcall": "1", "data-hzsame": same ? "1" : "0" },
            h("span", { className: "skd-ana-k" }, fill(T("scHzCall"), `${tree.horizon}`)),
            h("span", { className: "skd-ana-v" },
              `${w(me.stance?.side)}　${T("scHzEv")} ${Number.isFinite(me.ev?.point) ? `${me.ev.point > 0 ? "+" : ""}${me.ev.point.toFixed(2)}` : "—"} R`
              + `　${T("scHzN")} ${me.n}`
              + (def && !same ? `　${fill(T("scHzDiffers"), `${def.horizon}`)}` : `　${T("scHzSameAsDefault")}`)));
        })(),
        h("div", { className: "skd-ana-kv" },
          h("span", { className: "skd-ana-k" }, T("scProb")),
          h("span", { className: "skd-ana-v" },
            `${pct(cur.p)}（${cur.ci ? `${ci(cur.ci)}，` : ""}${T("scSample")} ${tree.n}）`)),
        cur.price !== null ? h("div", { className: "skd-ana-kv" },
          // 用大白话名称而不是 R.ma20 这种代号：代号是给模型与程序看的，
          // 摆在界面上等于把内部编码泄露给用户，用户还得自己去猜哪条是哪条
          h("span", { className: "skd-ana-k" },
            // 兜一层：LEVEL_NAME 认不出来的编号宁可退回「先到上方/先到下方」，
            // 也不把 U.atr3 这种代号摆到界面上 —— 认不出的编号以后还会再加
            LEVEL_NAME(cur.id) === cur.id ? T(cur.sc === "down" ? "scDown" : "scUp") : LEVEL_NAME(cur.id)),
          h("span", { className: "skd-ana-v" },
            `${px(cur.price)}　${cur.after}${Number.isFinite(cur.days) ? `　${fill(T("scDays"), String(cur.days))}` : ""}`)) : null,
        h("div", { className: "skd-ana-kv" },
          h("span", { className: "skd-ana-k" }, T("scActHeld")),
          h("span", { className: "skd-ana-v" }, cur.act)),
        // 止损已跌破时这一步的价位是按 ATR 兜的临时尺度。不标出来的话，上面【我的持仓】
        // 写着「已跌破止损位」，这里又出现一个更低的价，用户会以为这里才是他的止损
        cur.sc === "down" && dec.down.synthetic ? h("div", { className: "skd-ana-kv", "data-syn": "1" },
          h("span", { className: "skd-ana-k" }, T("scSynK")),
          h("span", { className: "skd-ana-v" }, T("scSynV"))) : null,
        // 止损之后还会低多少：点开「先到下方」这一行，最该看到的不是概率，
        // 而是「按纪律走掉之后它又跌了多少」—— 这才是止损这个动作的后果
        cur.sc === "down" && Number.isFinite(tree.downWorseMedian) ? h("div", { className: "skd-ana-kv" },
          h("span", { className: "skd-ana-k" }, T("scDownWorse")),
          h("span", { className: "skd-ana-v" },
            fill(T("scDownWorseV"), `${Math.abs(tree.downWorseMedian).toFixed(1)}%`)
            + `　${fill(T("scDownBack"), Number.isFinite(tree.downHoldPct) ? `${Math.round(100 - tree.downHoldPct)}%` : "—")}`)) : null);

      const foot = h("div", { className: "skd-sc-foot" },
        h("span", { className: "skd-meta" },
          `${T("decEv")} ${Number.isFinite(dec.ev?.point) ? `${dec.ev.point > 0 ? "+" : ""}${dec.ev.point}` : "—"} R`
          + `${Array.isArray(tree.ciR) ? `（${tree.ciR[0]} ~ ${tree.ciR[1]}）` : ""}　·　`
          + (beWin === null ? "" : fill(T("scNeed"), `${beWin}%`))
          + `　·　${T("scBoth")} ${tree.both}`));

      const regimeEl = dec.regime?.now ? h("div", { className: "skd-sc-regime" },
        h("span", { className: "skd-meta" },
          // 档位名单独成一个文本节点，不塞进带占位符的模板：模板要靠 fill 替换，
          // 一旦哪个语言少了占位符，档位名就会静默消失（自检里正是这么发现的）
          `${T("scRegime")} `, dec.regime.label ?? "—", `　${T("scUp")} ${pct(dec.regime.pUp)}（${T("scSample")} ${dec.regime.n}）`,
          dec.regime.veto ? `　${T("decVeto")}` : ""),
        h(Hint, { text: T("scRegimeHint") })) : null;

      return h("div", { className: "skd-ana-sec skd-sc", "data-sc-hz": String(tree.horizon) },
        hd, stack, rowsEl, detail, foot, regimeEl);
    }

      /**
       * 价位尺：止损、成本、现价、上沿画在同一条轴上。
       *
       * 为什么要有它：这四个数原来散在四处（结论卡两行、改口条件一句、事实表一段），
       * 读者得自己在脑子里拼出「现价离止损多远、离上沿多远」。拼不出来的时候，
       * 「1R = 0.88 元」「赔率 0.97」就只是两个没有实体的数字。
       *
       * 三条规矩：① 图上不写字（面板宽度只有四百多，四个价签必然互相压），
       * 数字放在下面的图例里，色块只负责回答「哪一段是亏的」；
       * ② 缺成本线就只画三条 —— 没填过持仓的人不该看到一条凭空的虚线；
       * ③ 号码全从 decision 里取，不在这里算任何东西。
       */
      function PriceRuler({ d }) {
        const x = d?.decision ?? null;
        const f2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : '—');
        const close = Number.isFinite(x?.close) ? x.close : null;
        const stop = Number.isFinite(x?.down?.price) ? x.down.price : null;
        const up = Number.isFinite(x?.up?.price) ? x.up.price : null;
        const cost = Number.isFinite(d?.position?.cost) ? d.position.cost : null;
        if (close === null || stop === null || up === null) return null;
        const extra = cost === null ? [] : [cost];
        const lo = Math.min(stop, close, up, ...extra);
        const hi = Math.max(stop, close, up, ...extra);
        const span = hi - lo > 0 ? hi - lo : Math.max(0.01, close * 0.01);
        const L = 8;
        const R = 432;
        const AX = 26;
        const X = (v) => L + ((v - lo) / span) * (R - L);
        const seg = (a, b) => Math.max(0, X(b) - X(a));
        return h('div', { className: 'skd-ruler', 'data-ruler': '1' },
          h('svg', {
            viewBox: '0 0 440 48',
            className: 'skd-ruler-svg',
            role: 'img',
            'aria-label': `${T("rulerStop")} ${f2(stop)}，${T("rulerNow")} ${f2(close)}，${T("rulerUp")} ${f2(up)}`,
          },
          h('rect', { x: X(stop), y: AX - 7, width: seg(stop, close), height: 14, className: 'skd-ruler-down' }),
          h('rect', { x: X(close), y: AX - 7, width: seg(close, up), height: 14, className: 'skd-ruler-up' }),
          h('line', { x1: L, y1: AX, x2: R, y2: AX, className: 'skd-ruler-axis' }),
          h('line', { x1: X(stop), y1: AX - 15, x2: X(stop), y2: AX + 15, className: 'skd-ruler-stop' }),
          h('line', { x1: X(up), y1: AX - 15, x2: X(up), y2: AX + 15, className: 'skd-ruler-upmark' }),
          cost === null ? null : h('line', { x1: X(cost), y1: AX - 11, x2: X(cost), y2: AX + 11, className: 'skd-ruler-cost' }),
          h('circle', { cx: X(close), cy: AX, r: 4.5, className: 'skd-ruler-now' })),
          // 数字放在图例里而不是图上：四个价签挤在 440 宽里必然重叠
          h('div', { className: 'skd-ruler-lg' },
            h('span', { className: 'skd-ruler-k' }, h('i', { className: 'u-stop' }), `${T("rulerStop")} ${f2(stop)}`),
            cost === null ? null : h('span', { className: 'skd-ruler-k' }, h('i', { className: 'u-cost' }), `${T("rulerCost")} ${f2(cost)}`),
            h('span', { className: 'skd-ruler-k' }, h('i', { className: 'u-now' }), `${T("rulerNow")} ${f2(close)}`),
            h('span', { className: 'skd-ruler-k' }, h('i', { className: 'u-up' }), `${T("rulerUp")} ${f2(up)}`)));
      }

      function DecisionCard({ d, kv, px }) {
        if (!d?.decision) return null;
        return (() => {
        const x = d.decision;

        const side = x.stance?.side ?? "wait";
        const tone = side === "build" || side === "add" ? "skd-ana-yes"
          : side === "trim" || side === "exit" ? "skd-ana-no" : "skd-ana-warn";
        const r = (v) => (Number.isFinite(v) ? `${v > 0 ? "+" : ""}${v.toFixed(2)}` : "—");
        /**
         * 一个风险单位是多少元/股：现价 − 止损位。
         *
         * 这就是 1R 的实体。跌破止损时每股亏这么多，所以它同时是「一个风险单位」的价格。
         * 算不出来时返回 "—"，不编 0。
         */
        const rPerShare = (x) => (Number.isFinite(x?.close) && Number.isFinite(x?.down?.price) && x.close > x.down.price
          ? (x.close - x.down.price).toFixed(2) : "—");
        /** 持仓份额：没持仓或没填份额时给 null（不按 100 股编一个） */
        const sharesOf = (d) => (Number.isFinite(d?.position?.shares) && d.position.shares > 0 ? d.position.shares : null);
        /** 上方还有多少元/股：算不出来给 "—" */
        const upPerShare = (x) => (Number.isFinite(x?.up?.price) && Number.isFinite(x?.close) && x.up.price > x.close
          ? (x.up.price - x.close).toFixed(2) : "—");
        /**
         * 期望折成钱：每股期望 × 股数。
         *
         * 没有份额就返回 null —— 那一段只说 R，不编一个「按 100 股」。
         * 只在千位以下保留一位小数，避免「-1.76 元」这种假装精确的写法。
         */
        const evMoney = (x, d) => {
          const sh = sharesOf(d);
          if (sh === null || !Number.isFinite(x?.ev?.point)) return null;
          const rps = Number.isFinite(x?.close) && Number.isFinite(x?.down?.price) && x.close > x.down.price
            ? x.close - x.down.price : null;
          if (rps === null) return null;
          const v = x.ev.point * rps * sh;
          return (Math.abs(v) < 10 ? v.toFixed(1) : Math.round(v).toString());
        };
        return h("div", { className: "skd-ana-sec skd-dec", "data-dec": x.stance?.key ?? "" },
          // 头条只留三样：动作、份额、今天能不能做。原来这里是「今日结论」标题加一行
          // 「今天该做的 | 减半」，字号一样大，读者要读文字才知道哪句是结论
          h("div", { className: "skd-hero", "data-hero": side },
            h("div", { className: "skd-hero-k" }, T("decTitle")),
            h("h3", { className: "skd-hero-act", "data-act-word": side },
              stanceWord(side),
              sharesOf(d) === null ? null : h("small", null, `${sharesOf(d)} 股`)),
            x.stance?.note ? h("p", { className: "skd-hero-note", "data-hero-note": "1" }, x.stance.note) : null,
            x.t1?.blocked
              ? h("div", { className: "skd-hero-t1", "data-hero-t1": "1", title: T("hintT1") }, T("anaT1Badge"))
              : null,
            h("span", { className: `skd-hero-tone ${tone}`, "aria-hidden": "true" })),
          // 改口对比：昨天什么结论、今天为什么变。数据来自宿主算好的 prevView，
          // 客户端不重算 —— 同一份结论不能在两个地方各算一次
          (() => {
            const pv = d.prevView;
            if (!pv || pv.error || !pv.diff) return null;
            const dd = pv.diff;
            return h("div", { className: "skd-meta skd-wc", "data-wc": dd.changed ? "1" : "0" },
              dd.changed
                ? fill(T("wcChanged"), `${stanceWord(dd.fromSide) || dd.from || "—"}（${pv.date ?? "—"}）`, stanceWord(dd.toSide) || dd.to || "—")
                : fill(T("wcSame"), stanceWord(dd.toSide) || dd.to || "—", pv.date ?? "—"),
              dd.diffs?.length
                ? h("span", { className: "skd-dim" }, `　${dd.diffs.map((x) => x.text).join("；")}`)
                : null);
          })(),
          // 价位尺紧跟头条：动作说完，马上回答「这几个数在哪」
          PriceRuler({ d }),
          // 五个数只给值，算式折进下面那张表 —— 用户的原话是「看不懂这些数怎么来的」，
          // 但把算式铺在正面上又会变成一屏文字
          h("div", { className: "skd-stats", "data-stats": "1" },
            h("div", { className: "skd-stat", key: "risk" },
              h("b", null, `${rPerShare(x)} 元`), h("span", null, T("statRisk"))),
            h("div", { className: "skd-stat", key: "ratio" },
              h("b", null, `${x.ratio} : 1`), h("span", null, T("statRatio"))),
            h("div", { className: "skd-stat", key: "be" },
              h("b", null, `${x.ev?.beWin ?? "—"}%`), h("span", null, T("statBeWin"))),
            h("div", { className: `skd-stat ${Number(x.ev?.point) > 0 ? "skd-up" : "skd-down"}`, key: "ev" },
              h("b", null, `${r(x.ev?.point)} R`), h("span", null, T("statEv"))),
            h("div", { className: "skd-stat", key: "size" },
              h("b", null, Number.isFinite(x.sizing?.maxPositionPct) ? `${x.sizing.maxPositionPct}%` : "—"),
              h("span", null, T("statSize")))),
          // 门槛子弹图：把「实际先碰上沿」和「不亏本要的胜率」放在同一条轨道上。
          // 原型里这两句原本是两行字，读者得自己比大小 —— 差 1 个百分点这件事，只有图上才看得出来。
          // 只画一根轴：不画第二根，否则两个数字又变成两套刻度
          (() => {
            // 两个数都取到一位小数：树上的概率是原始除法（46.75324675324675），
            // 直接印出来就是脏文案 —— 静态预览那套自检会抓到
            const need = Math.round(Number(x.ev?.beWin) * 10) / 10;
            const tr = d?.decision?.trees?.find((t) => t.horizon === d.decision.primaryHorizon) ?? null;
            const act = Math.round(Number(tr?.pUp) * 10) / 10;
            if (!Number.isFinite(need) || !Number.isFinite(act)) return null;
            const max = Math.max(need, act, 10) * 1.6;
            // 宽度必须取整到两位：不取整会写出 10.38961038961039% 这种长小数，
            // 静态预览那套自检专门抓这个（148 节的教训：断言绿、界面上脏）
            const at = (v) => `${Math.max(0, Math.min(100, (v / max) * 100)).toFixed(2)}%`;
            const gap = Math.round((act - need) * 10) / 10;
            return h("div", { className: "skd-bullet", "data-bullet": `${act}-${need}` },
              h("div", { className: "skd-bullet-track", role: "img",
                "aria-label": fill(T("bulletAria"), `${act}`, `${need}`) },
              h("i", { className: "skd-bullet-fill", style: { width: at(act) } }),
              h("b", { className: "skd-bullet-need", style: { left: at(need) }, title: `${T("statBeWin")} ${need}%` })),
              h("div", { className: "skd-bullet-lg" },
                h("span", null, `${T("bulletAct")} `, h("b", null, `${act}%`)),
                h("span", null, `${T("statBeWin")} `, h("b", null, `${need}%`)),
                h("span", { className: gap < 0 ? "skd-down" : "skd-up" },
                  `${T("bulletGap")} `, h("b", null, `${Math.abs(gap)}`), ` ${T("bulletPoint")}`)));
          })(),
          // 算式、长期位置、流动性、否决一条条都在这里：想查的人点开，不想查的人看不见
          h("details", { className: "skd-ana-more", "data-ana-more": "1" },
            h("summary", null, T("decMore")),
            kv(T("decAction"), stanceWord(side), tone, "d1"),
            kv("", x.stance?.note ?? "", "skd-ana-rule", "d2"),
          // 长期位置与可执行性：这两条在事实表里已经有了，卡片上也给一行 ——
          // 同一件事只在一处说，等于没说（144 节同一条约束）
          d.hist?.day
            ? h("div", { className: "skd-meta skd-dim", "data-hist": "1" },
              fill(T("histLine"), `${d.hist.day.years ?? "—"} 年`, `${d.hist.day.pct}`),
              Number.isFinite(d.hist.day.fromHigh)
                ? h("span", { className: "skd-dim" }, `　${T("histFromHigh")} ${d.hist.day.fromHigh.toFixed(2)}%`)
                : null)
            : null,
          d.liq
            ? h("div", { className: "skd-meta skd-dim", "data-liq": "1" },
              Number.isFinite(d.liq.ratioPct)
                ? fill(T("liqLine"), `${Math.round(d.liq.avgLots).toLocaleString("zh-CN")} 手`, `${d.liq.ratioPct.toFixed(2)}%`)
                : fill(T("liqLineNoPos"), `${Math.round(d.liq.avgLots).toLocaleString("zh-CN")} 手`))
            : null,
          // 「7.97 → 8.85（9.94%）」用户问过这是什么意思：一个箭头什么都没解释。
          // 改成算式（现价 − 止损），有份额时直接折成钱 —— 这一格是后面 R 的口径来源，
          // 看不懂它，下面「赚 0.97R / 期望 -0.02R」就全是天书
          kv(T("decRisk"),
            `${px(x.close)} − ${px(x.down.price)} = ${rPerShare(x)} 元/股（${Math.abs(x.down.pct).toFixed(2)}%）`
              + `${sharesOf(d) === null ? '' : `，${sharesOf(d)} 股约 ${Math.round(rPerShare(x) * sharesOf(d))} 元`}`,
            "", "d3"),
          // 一句话解释它是什么，摆在数字下面：不同价位的票只有换成 R 才能比
          h("div", { className: "skd-meta skd-dim", "data-r-note": "1" },
            fill(T("decRiskNote"), `${rPerShare(x)} 元/股`, px(x.down.price))),
          // 「0.97 : 1」孤零零一个比数，读者不知道分子分母是什么。写成算式：
          // 上方还能涨多少 ÷ 下方会亏多少（都用元/股），一眼知道这个比是怎么来的
          kv(T("decRatio"),
            `${upPerShare(x)} ÷ ${rPerShare(x)} = ${x.ratio} : 1`
              + `（上方空间 ÷ 下方空间，${x.ratio >= 1 ? "赚得比亏得多" : "赚得比亏得少"}）`,
            "", "d4"),
          // 平衡胜率单独一行：它是「这个赔率下要赢多少次才不亏」，不是预测的胜率
          kv(T("decBeWin"),
            `${x.ev.beWin}%（这个赔率下，赢的比例要过这条线才不亏；已扣掉「两边都没碰」那一档）`,
            "", "d4b"),
          // 「-0.02 R（-0.10 ~ +0.07）」两个数并排没解释：哪一个是平均、括号里是什么。
          // 现在写清「平均」与「95% 的取法落在这里」，并把平均折成钱
          kv(T("decEv"),
            `平均每笔 ${r(x.ev.point)} R`
              + `${evMoney(x, d) === null ? "" : `（约 ${evMoney(x, d)} 元）`}`
              + `；区间 ${r(x.ev.low)} ~ ${r(x.ev.high)} R 是 95% 的可能范围，跨过 0 就说明可能白干`,
            "", "d5"),
          // 已跌破止损时，期望是按**今天的价**重算的，不等于继续持有的结果。
          // 不写这一句，「清仓」与「期望 +0.25R」并排摆着就是自相矛盾
          x.stance?.key === "exit-stop"
            ? h("div", { className: "skd-meta skd-dim", "data-exit-note": "1" }, T("exitStopNote"))
            : null,
          // 仓位上限已经含大盘折扣（事实表 DEC.size 与它是同一个数）。
          // 折扣来源放在 title 里：数值只给一个，想知道为什么把鼠标放上去
          // 「10.1%」没说这个数是怎么来的：按「单笔最多亏总资金的 1%」倒算出来的
          kv(T("decSize"),
            Number.isFinite(x.sizing?.maxPositionPct)
              ? `${x.sizing.maxPositionPct}%${Number.isFinite(x.sizing?.regimeScale) && x.sizing.regimeScale < 1 ? `（${T("decSizeDisc")} ${x.sizing.regimeScale} 倍）` : ""}`
                + `　= 单笔只肯亏总资金的 1% ÷ 每股风险 ${Math.abs(x.down.pct).toFixed(2)}%`
              : "—", "", "d6"),
          // position 在分析结果的顶层（A.position），不在 decision 里。
          // 之前读 x.position 恒为 undefined，于是**持有的人也被告诉「你没有这只票」**
          h("div", { className: "skd-meta" }, (d.position?.held ?? x.position?.held) ? T("decHeld") : T("decEmpty")),
          x.regime?.veto ? h("div", { className: "skd-meta" }, T("decVeto")) : null,
          // 事件否决与大盘否决分成两行：一个说事情，一个说环境。
          // 「多少天内」与「是哪一条」都从数据来，不在文案里写死
          x.risk?.veto
            ? h("div", { className: "skd-meta skd-risk" },
              fill(T("decRiskVeto"),
                `最近 ${x.risk.days} 天内`,
                `${x.risk.items?.[0]?.date ?? "—"} 的「${x.risk.items?.[0]?.risk ?? "风险事件"}」`))
            : null,
          // 财务否决：不与事件否决混成一行 —— 一个说「眼前有件事」，一个说「这门生意有硬伤」。
          // 条数从数据来，不在文案里写死
          x.finance
            ? h("div", { className: "skd-meta skd-finance" },
              fill(T("decFinanceBlock"), `${x.finance.hard}`, `${x.finance.hits?.[0]?.text ?? "报表硬伤"}`))
            : null,
          // 一致预期：只在付费档才有。正向空间不写（规则里它不改结论），
          // 负向或不可用要写 —— 「有数据但没用」和「没这份数据」是两件事
          x.consensus && Number.isFinite(x.consensus.gapPct) && (x.consensus.gapPct <= 0 || !x.consensus.usable)
            ? h("div", { className: "skd-meta skd-consensus" },
              fill(T("decConsensus"), `${x.consensus.target}`, `${Math.abs(x.consensus.gapPct)}`))
            : null,
          // 修订方向：只有「大幅下调」才写。单份报告不到一成时不写，否则每只票都挂一行噪音
          x.consensus?.revision?.cut
            ? h("div", { className: "skd-meta skd-revision" },
              fill(T("decRevision"),
                `从 ${x.consensus.revision.from} 改到 ${x.consensus.revision.to} 元`,
                `${x.consensus.revision.pct > 0 ? "上调" : "下调"} ${Math.abs(x.consensus.revision.pct)}%`))
            : null,
          // 三档持有期结论不一致时点出来：不点的话，做三天的人和做两个月的人
          // 看到的是同一句「暂时不动手」，而这两个人的答案其实不同。
          // 一致时不画 —— 三个一样的词并排放着只是噪音。
          (() => {
            const rows = Array.isArray(x.byHorizon) ? x.byHorizon.filter((s) => s?.ok) : [];
            if (rows.length < 2) return null;
            const same = rows.every((s) => s.stance?.side === rows[0].stance?.side);
            if (same) return null;
            return h("div", { className: "skd-meta skd-hzdiff", "data-hzdiff": "1" },
              `${T("decHzDiff")}${rows.map((s) => `${s.horizon}${T("unitD")} ${stanceWord(s.stance?.side)}`).join("　")}`);
          })()));
        })();
      }

    function CanAdd({ code, autoOpen, paid = true, onSwitchFree, narrKey = 0, onNarrConsumed }) {
      const [st, setSt] = React.useState({ loading: true, err: null, data: null });
      /** 上一次取数算的是「哪只票 + 哪个付费档」：只有它没变，换持有期才可以沿用旧数 */
      const lastTargetRef = React.useRef(null);
      // 三种走法那张图的两处交互状态放在这里而不是图内部：图是普通函数，
      // 好让测试直接调用它拿渲染结果（详见 scenarioChart 的注释）
      const [scHz, setScHz] = React.useState(null);
      const [scSel, setScSel] = React.useState("up");
      // 四种做法选中哪一行：null 表示跟着「按赔率选」的那一行（best）走，用户点过之后才固定
      const [opSel, setOpSel] = React.useState(null);
      const [open, setOpen] = React.useState(Boolean(autoOpen));
      const [raw, setRaw] = React.useState(false);
      /**
       * 这一档点下去要不要花钱。
       *
       * 付费档先问一次价（`/iv-cost` 只读缓存，0 额度）：命中今天的缓存就直接跑；
       * 没命中就停在确认条上，用户点「继续」才真的取数扣 73 次。
       * 以前是「点完才知道花了钱」，这里把话说在花钱之前。
       */
      const [cost, setCost] = React.useState(null);
      const [confirmed, setConfirmed] = React.useState(false);
      React.useEffect(() => { setCost(null); setConfirmed(false); }, [code, paid]);
      React.useEffect(() => {
        if (!code || !paid) return undefined;
        let alive = true;
        api(`/iv-cost?code=${encodeURIComponent(code)}`)
          .then((c) => { if (alive) setCost(c ?? {}); })
          // 问价失败不拦人：按未知处理，照常分析，额度仍以响应里的 iv.quota 为准
          .catch(() => { if (alive) setCost({}); });
        return () => { alive = false; };
      }, [code, paid]);
      const needConfirm = paid && cost !== null && Number(cost.quota) > 0 && !confirmed;

      React.useEffect(() => {
        if (!code) return undefined;
        // 付费档还没问到价：先不取数，否则问到价也晚了
        if (paid && cost === null) { setSt({ loading: true, err: null, data: null }); return undefined; }
        if (needConfirm) { setSt({ loading: false, err: null, data: null, needConfirm: true }); return undefined; }
        let alive = true;
        /**
         * 换持有期（5 / 10 / 20 日）时保留上一档的数据。
         *
         * 原来这里无条件把 data 清成 null，于是点一下档位整屏变成「正在算…」——
         * 用户原话「切换这个会导致全白重新计算吗」，他看到的就是这一下白屏。
         * 服务端确实要按新档重算一遍（结论本身跟着档位变），但界面没必要把已经看过的
         * 内容先撕掉：保留旧数 + 一条「正在按 20 日档重算」，重算回来再整体换掉。
         *
         * 只在「同一只票、同一档付费方式」时才保留 —— 换票还留着上一只的数是错的。
         */
        const sameTarget = lastTargetRef.current === `${code}|${paid}`;
        lastTargetRef.current = `${code}|${paid}`;
        setSt((prev) => ({ loading: true, err: null, data: sameTarget ? prev?.data ?? null : null }));
        // paid=0 走免费档：后端一行都不碰今日投资，0 额度
        // hz：用户选的那一档持有期。整份结论/仓位/金额都按它算，界面读的就是这一个数
        // （只在选了非默认档时才带；不带就是后端默认的 10 日）
        api(`/analysis?code=${encodeURIComponent(code)}&paid=${paid ? 1 : 0}${Number.isFinite(scHz) ? `&hz=${scHz}` : ""}`,
          undefined, ANALYSIS_TIMEOUT_MS)
          .then((d) => { if (alive) setSt({ loading: false, err: null, data: d }); })
          // 重算失败也把旧数留着：屏幕上有上一档的数 + 一行错误，比整屏空白强
          .catch((e) => { if (alive) setSt((prev) => ({ loading: false, err: e?.message ?? String(e), data: prev?.data ?? null })); });
        return () => { alive = false; };
      }, [code, paid, cost, needConfirm, scHz]);
      /**
       * 点一次「分析」的完整流程：先把这一屏的数字取回来，再让模型写五问，两件齐了才展示。
       *
       * 为什么不让表格先出：用户的原话是「一点就进入模型分析，模型分析完成后才以表格的形式
       * 展示」—— 表格先出会让人以为表格是白送的、跟模型无关。实际正好相反：数字是程序算的，
       * 模型只负责把它讲成人话，两者是同一件事的两面，一起出现才不会被误读。
       *
       * narrKey 是「点了一次」的凭据：换一只票、或再点一次都会得到新 key；
       * 不能用 focusAna 的布尔值代替，它挂在 viewMemo 上，刷新页面会白花一次模型调用。
       */
      const [narr, setNarr] = React.useState(() => {
        // 切页回来时直接拿缓存：这一屏的解读刚生成过，不该让人再等两分钟
        // 缓存按持有期分开：切到 20 日档时，10 日那段解读不该被当成这一档的
        const hit = narrStore.get(code, paid, scHz);
        return hit ? { phase: "ok", data: hit, err: null } : { phase: "idle", data: null, err: null };
      });
      // 解读里的三种走法（由 NarrBlock 回填）。放在这一层是因为四种做法那张表要先画。
      const [nPath, setNPath] = React.useState(() => narrStore.get(code, paid, scHz)?.narration?.paths ?? null);
      const narrKeyRef = React.useRef(0);
      /**
       * 在途请求的序号。
       *
       * 为什么不用 effect 里的闭包布尔量 `alive`：消费掉 narrKey 会让上层把 key 置 0，
       * effect 因此重跑一次，而 React 在重跑前会先执行上一次的 cleanup —— 一旦
       * `return () => { alive = false }`，在途请求的回包就被那个已死的闭包丢掉，
       * 界面永远停在「正在让模型解读」。表现就是「等很久也不返回」。
       * 改成一个只有换股票才自增的序号：旧回包自然被忽略，在途请求不受重跑影响。
       */
      const narrReqRef = React.useRef(0);
      React.useEffect(() => {
        if (!narrKey || narrKeyRef.current === narrKey || !st.data) return undefined;
        narrKeyRef.current = narrKey;
        const id = ++narrReqRef.current;
        setNarr({ phase: "loading", data: null, err: null });
        // 这一 key 只为这一只票用一次：告诉上层已经消费，切走再回来不会再触发
        onNarrConsumed?.();
        // paid=0 走免费档：模型那一层同样不碰付费数据，额度 0
        // hz 一起带上：模型看到的事实表与结论都是那一档的，解读才不会说另一档的事
        api(`/narrate?${paid ? "" : "paid=0&"}hz=${scHz ?? ""}`, { code, hz: scHz ?? null }, 180_000)
          .then((x) => {
            narrStore.set(code, paid, x, scHz);
            const he = narrEntry(code, paid, x);
            if (he) narrHistory.push(he);
            if (narrReqRef.current === id) setNarr({ phase: "ok", data: x, err: null });
          })
          // 模型失败也把表格放出来：数字那半已经算完了，不能因为一段人话丢掉整屏
          .catch((e) => { if (narrReqRef.current === id) setNarr({ phase: "err", data: null, err: e?.message ?? String(e) }); });
        return undefined;
      }, [narrKey, st.data, code, paid, scHz]);
      // 换一只股票（或从行尾点「分析」进来）时，重置两层展开状态
      React.useEffect(() => {
        setOpen(Boolean(autoOpen)); setRaw(false);
        const hit = narrStore.get(code, paid, scHz);
        setNarr(hit ? { phase: "ok", data: hit, err: null } : { phase: "idle", data: null, err: null });
        narrKeyRef.current = 0;
        // 换票即作废在途请求：否则上一只的解读会落进这一只的卡片
        narrReqRef.current += 1;
      }, [autoOpen, code, paid, scHz]);
      // 等待计时：最大思考档下 1~2 分钟是正常的，不给计数器用户只会以为卡死
      const [waited, setWaited] = React.useState(0);
      React.useEffect(() => {
        if (narr.phase !== "loading") { setWaited(0); return undefined; }
        const t0 = Date.now();
        setWaited(0);
        const timer = setInterval(() => setWaited(Math.round((Date.now() - t0) / 1000)), 1000);
        return () => clearInterval(timer);
      }, [narr.phase]);
      /**
       * 「先看数字」的逃生口。
       *
       * 用户选的顺序是「模型回来再整块展示」，但等两分钟以上没有任何出口就是卡死。
       * 这里不自动破坏顺序，只在等超过 8 秒后给一个按钮：点了就先看程序算好的表，
       * 模型回来照样把文字补进同一块。
       */
      const [showEarly, setShowEarly] = React.useState(false);
      React.useEffect(() => { setShowEarly(false); }, [narrKey, code]);

      const d = st.data;
      const ok = d?.plan?.ok;
      const whyLabel = (k) => {
        if (k === "edge") return T("gateEdge");
        if (k === "pos") return T("gatePos");
        if (k === "trigger") return T("gateTrigger");
        return T("gateRatio");
      };

      const pct = (v) => (Number.isFinite(v) ? `${Math.round(v)}%` : "—");
      const px = (v) => (Number.isFinite(v) ? v.toFixed(2) : "—");

      // ---- 第 1 层：结论 -----------------------------------------------------------------
      /**
       * 结论徽标：写「今天的动作 + 多少」。
       *
       * 原来只答一句「现在可以加 / 现在不该加」—— 用户原话是「太局限，应该展示今天的操作，
       * 比如减仓、持有、加仓，减仓 x 层这种信息」。所以这里读 decision 的 side 分档给字。
       *
       * T+1 也在这里露一句：今天买的今天卖不了，徽标上不写就永远看不见。
       */
      const actWord = (() => {
        const side = d?.decision?.stance?.side;
        const key = d?.decision?.stance?.key;
        // 没有结论（老接口 / 指数 / 样本不够）时退回「四条门槛」那一套：
        // 这张卡片本来就叫「能不能加仓」，门槛没凑齐时说一句「先不加」也不矛盾
        if (!side) return ok ? { text: T("anaActAdd"), cls: "skd-ana-pass" } : { text: T("anaActNoAdd"), cls: "" };
        if (side === "exit") return { text: T("anaActExit"), cls: "skd-ana-bear" };
        if (side === "trim") return { text: T("anaActTrim"), cls: "skd-ana-bear" };
        if (side === "add") return { text: T("anaActAdd"), cls: "skd-ana-pass" };
        if (side === "build" || side === "build-trial") return { text: T("anaActBuild"), cls: "skd-ana-pass" };
        if (side === "wait" || key === "wait-sample") return { text: T("anaActWait"), cls: "" };
        return { text: T("anaActHold"), cls: "" };
      })();
      const verdict = !d || !actWord ? null
        : h("span", { className: `skd-ana-verdict ${actWord.cls}`, "data-verdict-act": d.decision?.stance?.side },
          actWord.text,
          d.decision?.t1?.blocked
            ? h("span", { className: "skd-ana-t1", title: T("hintT1") }, T("anaT1Badge"))
            : null);

      /** 一行「标签 + 值」。整块统一用它对栅格，比一堆散文好扫 —— 用户就是提这个 */
      const kv = (label, value, cls, key) => h("div", { className: "skd-ana-kv", key: key ?? label },
        h("span", { className: "skd-ana-k" }, label),
        h("span", { className: `skd-ana-v ${cls ?? ""}` }, value));

      // ---- 持仓：结论 / 成本 / 线在哪 -----------------------------------------------------
      // 指数没有持仓这回事，这一段整块不出现（实测旧版会给上证指数印出「止损 3598.78」）
      // 回本比例保留一位小数：事实表里印的是 23.7%，界面上写 24% 就成了「两个数」，`pct()` 是取整的，不能共用
      const pct1 = (v) => (Number.isFinite(v) ? `${v.toFixed(1)}%` : "—");
      const holdBlock = (() => {
        if (d?.isIndex) return null;
        const hp = d?.hold;
        if (!hp) return null;
        const word = hp.state === "stop" ? T("holdStop") : hp.state === "trim" ? T("holdTrim") : T("holdHold");
        const why = hp.state === "stop"
          ? `${T("holdWhyStopA")} ${px(hp.stop)}${T("holdWhyStopB")}`
          : hp.state === "trim"
            ? `${T("holdWhyTrimA")} ${px(hp.ma10)}${T("holdWhyTrimB")}`
            : `${T("holdWhyHoldA")} ${px(hp.stop)}${T("holdWhyHoldB")}`;
        return h("div", { className: "skd-ana-sec" },
          h("div", { className: "skd-d-gt" }, T("holdTitle")),
          kv(T("anaColVerdict"), word, hp.state === "stop" ? "skd-ana-no" : hp.state === "trim" ? "skd-ana-warn" : "skd-ana-yes", "h1"),
          kv(T("anaColWhy"), why, "", "h2"),
          Number.isFinite(hp.floatPct)
            ? kv(T("costA"), `${px(hp.cost)}　${hp.floatPct >= 0 ? T("floatGain") : T("floatLoss")} ${Math.abs(hp.floatPct).toFixed(2)}%`, "", "h3")
            : null,
          // 口径必须露出来：同一只票、同一天，换个口径结论可能从「拿着」变成「减半」
          d.settings ? kv(T("anaRuleTag"),
            `${d.settings.trailMode === "always" ? T("ruleTagAlways") : T("ruleTagProfit")}　·　${d.settings.stopBase === "level" ? T("ruleTagLevel") : T("ruleTagCost")}`,
            "skd-ana-rule", "h4") : null,
          // 套住了才有的那一行：多久能回到成本之上。这是「拿着等回本」唯一的量化依据，
          // 所以紧挨着浮亏那一行放，中间不插别的东西
          (() => {
            const rc = d?.recovery;
            if (!rc?.rows?.length) return null;
            const r10 = rc.rows.find((r) => r.horizon === 10) ?? null;
            const r20 = rc.rows.find((r) => r.horizon === 20) ?? null;
            const bits = [];
            if (r10) bits.push(`${T("recIn10")} ${pct1(r10.rate)}`);
            if (r20) bits.push(`${T("recIn20")} ${pct1(r20.rate)}`);
            if (!bits.length) return null;
            const ref = r20 ?? rc.rows[rc.rows.length - 1];
            // 样本偏少时明确标出来：12 次的 50% 与 77 次的 24% 不是同一件事
            const tiny = Number.isFinite(ref?.n) && ref.n < 15;
            return h("div", { className: "skd-ana-kv skd-rec", "data-rec": "1" },
              h("span", { className: "skd-ana-k" }, T("recTitle")),
              h("span", { className: "skd-ana-v" },
                `${bits.join("　")}${Number.isFinite(ref?.n) ? `　${tiny ? T("recTiny") : ""}${fill(T("recN"), ref.n)}` : ""}`));
          })(),
          // 照结论做，钱会变成多少。事实表里这一节有 3~4 行编号，界面上压成两行：
          // 用户要的是「走 / 留」两笔账，不是逐条编号
          (() => {
            const ac = d?.acts;
            if (!ac) return null;
            const money = (v) => (Number.isFinite(v) ? `${v < 0 ? "-" : "+"}${Math.abs(v).toFixed(2)}` : "—");
            const side = d?.decision?.stance?.side ?? "";
            const rows = [];
            if (side === "exit" && ac.out) {
              rows.push(h("div", { className: "skd-ana-kv", "data-act": "out", key: "ao" },
                h("span", { className: "skd-ana-k" }, fill(T("actOutK"), ac.out.shares)),
                h("span", { className: "skd-ana-v" },
                  `${T("actRealize")} ${money(ac.out.realized)}　${T("actSaveDown")} ${money(ac.out.savedDown)}　${T("actForgoUp")} ${money(ac.out.forgoUp)}`)));
            }
            if (ac.trim) {
              rows.push(h("div", { className: "skd-ana-kv", "data-act": "trim", key: "at" },
                h("span", { className: "skd-ana-k" }, fill(T("actTrimK"), ac.trim.trimShares)),
                h("span", { className: "skd-ana-v" },
                  `${T("actRealize")} ${money(ac.trim.realized)}${Number.isFinite(ac.trim.totalIfStopped) ? `　${fill(T("actTotalK"), money(ac.trim.totalIfStopped))}` : ""}`)));
            }
            if (ac.add) {
              rows.push(h("div", { className: "skd-ana-kv", "data-act": "add", key: "aa" },
                h("span", { className: "skd-ana-k" }, fill(T("actAddK"), ac.add.addShares)),
                h("span", { className: "skd-ana-v" },
                  `${fill(T("actCostK"), `${ac.add.newCost.toFixed(2)}`)}　${fill(T("actLossK"), `${money(ac.add.lossAfter)}`)}`)));
            } else if (ac.addBlocked) {
              rows.push(h("div", { className: "skd-ana-kv", "data-act": "addno", key: "an" },
                h("span", { className: "skd-ana-k" }, T("actAddNoK")),
                h("span", { className: "skd-ana-v" }, T("actAddNoV"))));
            }
            return rows.length ? h("div", { className: "skd-act-rows" }, ...rows) : null;
          })());
      })();

      // ---- 形态：哪一条 / 规则 / 历史 / 结论 -----------------------------------------------
      const patternBlock = (() => {
        if (!d) return null;
        if (!d.primary) return h("div", { className: "skd-ana-sec" },
          h("div", { className: "skd-d-gt" }, T("anaPattern")),
          kv(T("anaColVerdict"), T("anaNoHit"), "", "p0"));

        const r = d.edgeRow;
        const hz = d.primaryPeriod === "week" ? `${r?.horizon} ${T("afterW")}` : `${r?.horizon} ${T("afterD")}`;
        const rows = [
          kv(T("anaPattern"), `${COND_NAME(d.primary)}（${d.primaryPeriod === "week" ? T("kWeek") : T("kDay")}）`, "", "p1"),
          kv(T("anaRule"), COND_RULE(d.primary), "", "p2"),
        ];
        if (!r) {
          rows.push(kv(T("anaHistory"), T("reasonNoSample"), "", "p3"));
        } else if (r.n < 15) {
          rows.push(kv(T("anaHistory"), `${T("reasonTinyA")} ${r.n} ${T("reasonTinyB")}`, "", "p3"));
        } else {
          rows.push(kv(T("anaHistory"),
            `${T("reasonSeenA")} ${r.n} ${T("reasonSeenB")} ${r.up} ${T("reasonSeenC")} ${hz} ${T("reasonSeenD")} ${pct(r.upPct)}`,
            "", "p3"));
          const cmp = r.judge === "none" ? T("reasonCmpNone")
            : r.judge === "pos" ? T("reasonCmpPos") : T("reasonCmpNeg");
          rows.push(kv(T("anaBaseShort"), `${pct(r.base)}　${cmp}`, "", "p4"));
        }
        return h("div", { className: "skd-ana-sec" },
          h("div", { className: "skd-d-gt" }, T("anaPattern")),
          ...rows);
      })();

      // ---- 什么条件下才能加 ---------------------------------------------------------------
      const unlock = d && open && !d.isIndex && (d.unlock ?? []).length > 0 ? h("div", { className: "skd-ana-sec" },
        h("div", { className: "skd-d-gt" }, T("unlockTitle")),
        ...d.unlock.map((u) => kv(whyLabel(u.gate), u.note, "", `u-${u.gate}`)),
        h("div", { className: "skd-meta" }, T("unlockCaveat"))) : null;

      // ---- 历史上这种样子之后的路径 -------------------------------------------------------
      // 「推荐再拿几天」不能答：测量用的持有期不是建议持有的期限。
      // 能给的是每个持有期之后的中位涨跌幅，也就是路径形状，让人自己看。
      const path = d && open && d.primary ? (() => {
        const unit = d.primaryPeriod === "week" ? T("unitW") : T("unitD");
        const same = d.rows.filter((r) => r.cond === d.primary && r.period === d.primaryPeriod
          && (d.primaryPeriod === "week" ? r.era === "A" : r.era === null))
          .slice().sort((a, b) => a.horizon - b.horizon);
        if (same.length === 0) return null;
        return h("div", { className: "skd-ana-sec" },
          h("div", { className: "skd-d-gt" }, T("pathTitle")),
          h("div", { className: "skd-ana-line" },
            same.map((r) => `${r.horizon}${unit} ${Number.isFinite(r.median) ? `${r.median > 0 ? "+" : ""}${r.median.toFixed(2)}%` : "—"}`).join("　")),
          h("div", { className: "skd-meta" }, T("pathWhy")));
      })() : null;

      // ---- 第 2 层：四条门槛（三列，最像表格的一块）----------------------------------------
      const gateDetail = (key) => {
        const p = d?.plan;
        if (!p) return "";
        if (key === "edge") {
          const r = d.edgeRow;
          if (!r) return T("gNoSample");
          if (r.n < 15) return `${T("gTiny")} ${r.n}）`;
          return r.judge === "none" ? T("gEdgeNone")
            : r.judge === "pos" ? T("gEdgePos") : T("gEdgeNeg");
        }
        if (key === "pos") {
          const det = p.detail?.pos;
          return det?.id ? `${LEVEL_NAME(det.id)} ${px(det.price)}，${T("gPosOk")}` : (det?.note ?? T("gPosNo"));
        }
        if (key === "trigger") return p.detail?.trigger?.ok ? T("gTrigOk") : (p.detail?.trigger?.note ?? "");
        const det = p.detail?.ratio;
        return Number.isFinite(det?.value) ? `${det.value} : 1` : (det?.note ?? "");
      };

      const gate = (key, passed) => h("div", { className: "skd-ana-gate", key },
        h("span", { className: `skd-ana-mark ${passed ? "skd-ana-yes" : "skd-ana-no"}` }, passed ? "✓" : "✗"),
        h("span", { className: "skd-ana-gname" }, whyLabel(key)),
        h("span", { className: "skd-ana-gwhy" }, gateDetail(key)));

      const gates = d && open && !d.isIndex ? h("div", { className: "skd-ana-sec" },
        h("div", { className: "skd-d-gt" }, T("anaGates")),
        gate("edge", d.plan.four.edge),
        gate("pos", d.plan.four.pos),
        gate("trigger", d.plan.four.trigger),
        gate("ratio", d.plan.four.ratio),
        h("div", { className: "skd-ana-kv", key: "z" },
          h("span", { className: "skd-ana-k" }, T("anaWhere")),
          h("span", { className: "skd-ana-v" }, ok
            ? `${T("anaAddZone")} ${px(d.plan.addZone)}　${T("anaStop")} ${px(d.plan.stop)}　${T("anaTarget")} ${px(d.plan.target)}`
            : `${T("anaNoZone")}（${T("anaStuck")}${(d.plan.addWhy ?? []).map(whyLabel).join("、")}）`))) : null;

      // ---- 第 3 层：原始表 ---------------------------------------------------------------
      const rows = d ? d.rows.filter((r) => r.judge === "pos" || r.judge === "neg" || r.cond === d.primary) : [];
      /**
       * 柱状图：柱长是「上涨占比」，竖线是这条形态的基准。
       *
       * 图回答「比基准高还是低」，表回答「样本多少、区间多宽」—— 两件事，都要。
       * 先前的教训是把 12 行频率表直接摊出来，用户读不出哪条算优势。
       */
      const bars = d && raw && rows.length > 0 ? h("div", { className: "skd-bars" },
        h("div", { className: "skd-bars-hd" },
          h("span", null, T("anaBarLegend")),
          h(Hint, { text: T("hintAnaBar") })),
        ...rows.map((r) => {
          const up = Number.isFinite(r.upPct) ? Math.max(0, Math.min(100, r.upPct)) : null;
          const base = Number.isFinite(r.base) ? Math.max(0, Math.min(100, r.base)) : null;
          const span = `${COND_NAME(r.cond)} · ${T("anaHold")} ${r.horizon}${r.period === "week" ? T("unitW") : T("unitD")}`;
          return h("div", { className: "skd-bar-row", key: `b${r.id}`, "data-judge": r.judge ?? "" },
            h("span", { className: "skd-bar-name", title: span },
              `${COND_NAME(r.cond)} ${r.horizon}${r.period === "week" ? T("unitW") : T("unitD")}`),
            h("span", { className: "skd-bar-track" },
              up === null ? null : h("span", { className: "skd-bar-fill", style: { width: `${up}%` } }),
              base === null ? null : h("span", {
                className: "skd-bar-base", style: { left: `${base}%` },
                title: `${T("anaBaseCol")} ${pct(base)}`,
              })),
            h("span", { className: "skd-bar-val" }, pct(r.upPct)));
        })) : null;
      const hist = d && raw ? h("div", { className: "skd-ana-sec" },
        h("div", { className: "skd-d-gt" }, T("anaHist")),
        bars,
        h("table", { className: "skd-ana-tbl" },
          h("thead", null, h("tr", null,
            h("th", null, T("anaColWhat")), h("th", { title: T("hintAnaWin") }, T("anaWinCol")),
            h("th", { title: T("hintAnaN") }, T("anaNCol")),
            h("th", { title: T("hintAnaCI") }, T("anaCICol")),
            h("th", { title: T("hintAnaBase") }, T("anaBaseCol")), h("th", null, T("anaColVerdict")))),
          h("tbody", null, ...rows.map((r) => h("tr", { key: r.id },
            h("td", null, `${COND_NAME(r.cond)} · ${T("anaHold")} ${r.horizon}${r.period === "week" ? T("unitW") : T("unitD")}${r.era ? (r.era === "A" ? T("eraAll") : T("eraRecent")) : ""}`),
            h("td", null, pct(r.upPct)),
            h("td", null, Number.isFinite(r.n) ? String(r.n) : "—"),
            h("td", null, r.ci ? `${Math.round(r.ci[0])}~${Math.round(r.ci[1])}%` : "—"),
            h("td", null, pct(r.base)),
            h("td", { className: r.judge === "pos" ? "skd-up" : r.judge === "neg" ? "skd-down" : "" }, JUDGE_WORD(r.judge))))))) : null;

      const lv = d && raw ? (() => {
        // 同一个价位常被两条依据同时指向（20 日最低与 60 日最低是同一个价），
        // 按价位合并成一行，否则界面上会出现两行一模一样的数字，看着像重复
        const group = (side) => {
          // 成本价不进支撑/压力分组：它是你买入的价，不是市场的位置。
          // 成本在上方时当成「压力」会误导 —— 涨回成本不叫受阻，叫回本
          const same = d.levels.items.filter((x) => x.side === side && !x.personal);
          const byPrice = new Map();
          for (const x of same) {
            const k = px(x.price);
            if (!byPrice.has(k)) byPrice.set(k, { price: x.price, names: [], distPct: x.distPct });
            byPrice.get(k).names.push(LEVEL_NAME(x.id));
          }
          const out = [...byPrice.values()];
          out.sort((a, b) => (side === "support" ? b.price - a.price : a.price - b.price));
          return out;
        };
        const row = (g, key) => h("div", { className: "skd-ana-lv", key },
          h("span", { className: "skd-ana-lvname" }, [...new Set(g.names)].join("、")),
          h("span", { className: "skd-num" }, px(g.price)),
          h("span", { className: `skd-num ${g.distPct < 0 ? "skd-down" : "skd-up"}` }, `${g.distPct > 0 ? "+" : ""}${g.distPct.toFixed(2)}%`));
        const sup = group("support");
        const res = group("resistance");
        return h("div", { className: "skd-ana-sec" },
          h("div", { className: "skd-d-gt" }, T("anaLevels")),
          sup.length ? h("div", { className: "skd-ana-sub2" }, T("lvBelow")) : null,
          ...sup.map((g, i) => row(g, `s${i}`)),
          res.length ? h("div", { className: "skd-ana-sub2" }, T("lvAbove")) : null,
          ...res.map((g, i) => row(g, `r${i}`)),
          (() => {
            const cost = d.levels.items.find((x) => x.personal);
            if (!cost) return null;
            return h("div", { className: "skd-ana-lv skd-ana-cost", key: "cost" },
              h("span", { className: "skd-ana-lvname" }, T("lvCostLine")),
              h("span", { className: "skd-num" }, px(cost.price)),
              h("span", { className: `skd-num ${cost.distPct < 0 ? "skd-down" : "skd-up"}` },
                `${cost.distPct > 0 ? "+" : ""}${cost.distPct.toFixed(2)}%`));
          })());
      })() : null;

      // 盘中提醒放在最前面：用户可以接受「数字会变」，但不能接受「不知道它会变」
      const intraday = d && d.partialDay ? h("div", { className: "skd-ana-intraday" },
        h("div", { className: "skd-ana-intraday-t" }, T("intradayTitle")),
        h("div", { className: "skd-ana-intraday-n" }, T("intradayNote"))) : null;

      /**
       * 一句话总起：整屏的入口。
       *
       * 为什么放在最上面而不是并进【今日结论】：用户打开这一屏的第一个问题是
       * 「我今天到底干什么」。四块细节都读完之后才拼得出这句，而人是不会读完再拼的。
       *
       * 四句都由 lib/briefing.js 拼好（程序，不是模型），这里只排版。
       */
      const brBlock = (() => {
        const b = d?.brief;
        if (!b?.lines?.length) return null;
        return h("div", { className: "skd-ana-sec skd-brief", "data-brief": b.lines.length },
          h("div", { className: "skd-d-gt" }, T("brTitle")),
          ...b.lines.map((it) => h("div", { className: "skd-meta skd-brief-l", "data-br": it.id }, it.text)));
      })();

      /**
       * 支持与反对：七条判据并排，成不成立的都列。
       *
       * 为什么值得占一块地方：结论说「等」的时候，用户看到形态是正的、位置也不差，
       * 就会怀疑是不是算错了。挡住它的通常是期望或大盘 —— 而这两条只有当它和另外五条并排时，
       * 才看得出来是哪一条在挡。
       */
      const bbBlock = (() => {
        const bb = d?.balance;
        if (!bb?.items?.length) return null;
        const line = (it) => h("div", { className: "skd-meta skd-bb-row", "data-bb": it.key },
          // 「判不了」拆成两种：样本不够（算不了）、这次没查（没数据）。
          // 用户问过「什么东西判不了？」—— 一屏三个「判不了」，其实原因各不相同
          h("span", { className: "skd-bb-mark " + (it.state !== "ok" || it.side === "flat" ? "skd-dim" : it.side === "bull" ? "skd-up" : "skd-down") },
            it.state === "ok"
              ? (it.side === "bull" ? T("bbBull") : it.side === "flat" ? T("bbFlat") : T("bbBear"))
              : (it.unk === "data" ? T("bbNoData") : T("bbUnk"))),
          h("span", { className: "skd-bb-txt" }, it.text));
        // 彩条：条数与文字都在下面，这根条只回答「七条里几条在帮它、几条在挡它」。
        // 原来那句话要先数一遍字数，看不出比例
        const total = bb.items.length || 1;
        const segs = [
          { k: "bull", n: bb.bull, cls: "u" },
          { k: "bear", n: bb.bear, cls: "d" },
          { k: "flat", n: bb.flat, cls: "f" },
          { k: "unk", n: bb.unknown, cls: "u-unk" },
        ].filter((x) => x.n > 0);
        return h("div", { className: "skd-ana-sec skd-bb", "data-bb-n": `${bb.bull}-${bb.bear}` },
          h("div", { className: "skd-d-gt" }, T("bbTitle")),
          h("div", { className: "skd-bb-bar", "data-bb-bar": bb.items.length, role: "img",
            "aria-label": fill(T("bbNote"), `${bb.bull}`, `${bb.bear}`) },
            ...segs.map((x) => h("span", {
              key: x.k, className: `skd-bb-seg skd-bb-seg-${x.cls}`,
              style: { width: `${((x.n / total) * 100).toFixed(2)}%` }, title: `${x.n}`,
            }))),
          ...bb.items.map((it) => h("div", { key: it.key }, line(it))),
          h("div", { className: "skd-meta skd-dim" }, fill(T("bbNote"), `${bb.bull}`, `${bb.bear}`)));
      })();

      /**
       * 持有体验：概率之外的那一半 —— 中间那一段有多难受。
       *
       * 放在「三种走法」下面而不是上面：先看结局（各有几成），再看过程（最难受那段）。
       * 反过来会让人以为这一段是新的预测。
       */
      const pnBlock = (() => {
        const p = d?.pain;
        if (!p?.items?.length) return null;
        return h("div", { className: "skd-ana-sec skd-pain", "data-pain": p.items.length },
          h("div", { className: "skd-d-gt" }, T("pnTitle")),
          ...p.items.map((it) => h("div", { className: "skd-meta skd-pain-row", "data-pn": it.key }, it.text)));
      })();

      /**
       * 等的代价：等不是免费的。
       *
       * 紧跟在改口条件后面：前一块说「什么价位改口」，这一块说「等到那个价位要付什么」。
       * 只看前一块，等看起来是没有成本的默认选项。
       */
      const wtBlock = (() => {
        const w = d?.waiting;
        if (!w?.items?.length) return null;
        return h("div", { className: "skd-ana-sec skd-wt", "data-wt": w.items.length },
          h("div", { className: "skd-d-gt" }, T("wtTitle")),
          ...w.items.map((it) => h("div", { className: "skd-meta skd-wt-row", "data-wt-key": it.key }, it.text)));
      })();

      /**
       * 改口条件：一个价、一个方向、一句「改成什么」。
       *
       * 为什么不并进「今天盯这几个价」：那一块是三个价位并列（止损、目标、修回线），
       * 而这里是**唯一**能让今天这个结论作废的那一个。并列之后用户会挑一个自己喜欢的信。
       *
       * 价格与动作都来自程序（`lib/invalidate.js`），界面不重算 —— 与「数字只由代码给」同一条规矩。
       */
      const invBlock = (() => {
        const inv = d?.invalidation;
        if (!inv) return null;
        const dirWord = inv.dir === "上" ? T("invUp") : T("invDown");
        const head = inv.kind === "none"
          ? T("invNone")
          : inv.kind === "index"
            ? fill(T("invIndex"), `${inv.price}`, `${inv.becomes}`)
            : inv.kind === "price"
              ? fill(T("invPrice"), `${dirWord} ${inv.price} 元`, `${inv.becomes}`)
              : fill(T("invWhen"), inv.kind === "finance" ? T("invFinance") : T("invEvent"), `${inv.becomes}`);
        return h("div", { className: "skd-ana-sec skd-inv", "data-inv": inv.kind },
          h("div", { className: "skd-d-gt" }, T("invTitle")),
          h("div", { className: "skd-meta skd-inv-line" }, head),
          inv.why ? h("div", { className: "skd-meta skd-dim" }, inv.why) : null);
      })();

      /**
       * 照着做十次：把概率换成次数。
       *
       * 为什么不并进概率图：图上那三个百分比是「先碰到哪一边」，而这里回答的是
       * 「照它做十次，赚几次、亏几次、最坏连亏几次」。后者要一次乘法和一次连亏概率，
       * 让用户在图上看百分比自己乘，乘出来的数与期望值对不上 —— 那正是要避免的第二套数。
       *
       * 数字全部来自 `lib/outcome.js`；界面只拼装。
       */
      const ocBlock = (() => {
        const o = d?.outcome;
        if (!o) return null;
        const money = Number.isFinite(o.totalPct)
          ? fill(T("ocMoney"), `${o.totalPct > 0 ? "+" : ""}${o.totalPct}`, `${o.riskPct}`)
          : null;
        return h("div", { className: "skd-ana-sec skd-oc", "data-oc": `${o.nWin}-${o.nLose}-${o.nFlat}` },
          h("div", { className: "skd-d-gt" }, T("ocTitle")),
          // 十次换成十个小方块：原来那句「十次里约 2 次赚、2 次亏」要读者自己在脑子里摆，
          // 摆成格子才看得出「八次没有结果」。块里只写一个字，颜色即方向；
          // 用描边+同色字而不是实心块，深浅两套主题都不用管前景色
          h("div", { className: "skd-oc-dots", "data-oc-dots": `${o.nWin}-${o.nLose}-${o.nFlat}`, role: "img",
            "aria-label": fill(T("ocCounts"), `${o.nWin}`, `${o.winR}`) },
          ...Array.from({ length: 10 }, (_, i) => {
            const kind = i < o.nWin ? "win" : i < o.nWin + o.nLose ? "lose" : "flat";
            return h("span", {
              key: i,
              className: `skd-oc-dot skd-oc-dot-${kind}`,
              title: kind === "win"
                ? `${T("ocDotWin")} ${o.winR}R`
                : kind === "lose" ? `${T("ocDotLose")} 1R` : T("ocDotFlat"),
            }, kind === "win" ? T("ocDotWin") : kind === "lose" ? T("ocDotLose") : T("ocDotFlat"));
          })),
          h("div", { className: "skd-meta skd-oc-total" },
            fill(T("ocTotal"), `${o.totalR > 0 ? "+" : ""}${o.totalR}`),
            money ? `　${money}` : ""),
          o.maxLoseStreak ? h("div", { className: "skd-meta skd-dim" }, fill(T("ocStreak"), `${o.maxLoseStreak}`, `${o.streakPct}`)) : null,
          h("div", { className: "skd-meta skd-dim" }, T("ocNote")));
      })();


      /**
       * 付费台账：一句话 + 展开看明细。
       *
       * 为什么要有：用户的原话是「付费分析和免费差不多」。这一块只回答「今天哪一条付费数据
       * 改变了动作」—— 页面上每项数据都有自己的小块，但「它有没有真的改结论」这件事，
       * 从任何一块都看不出来。没有这一块，用户只能猜。
       *
       * 只改动作的项列出来；只做参照的折成一行。全列出来等于又给一块数据，
       * 而这块存在的意义恰恰是把「数据」和「结论」分开。
       */
      const ledgerBlock = (() => {
        const L = d?.ledger;
        if (!L) return null;
        const changed = L.failed ? [] : (L.changed ?? []);
        const head = L.failed
          ? T("ledgerFailed")
          : changed.length
            ? fill(T("ledgerChanged"), `${changed.length}`, `${changed.map((c) => c.label).join("、")}`)
            : fill(T("ledgerNoChange"), `${(L.observe ?? []).length}`);
        return h("div", { className: "skd-ana-sec skd-ledger", "data-ledger": changed.length ? String(changed.length) : "0" },
          h("div", { className: "skd-d-gt" }, T("ledgerTitle")),
          h("div", { className: "skd-meta" }, head),
          changed.map((c) => h("div", { className: "skd-meta skd-ledger-row", key: `${c.key}` },
            `${c.effect === "veto" ? T("ledgerVeto") : T("ledgerDown")}：${c.label} —— ${c.text}`)),
          (L.observe ?? []).length
            ? h("div", { className: "skd-meta skd-ledger-ob" }, `${T("ledgerObserve")}：${L.observe.join("、")}`)
            : null);
      })();

      /**
       * 付费数据值不值：与台账相邻，但回答的是另一个问题。
       *
       * 台账说「今天这项改了动作没有」，这一块说「这项凭什么能改动作、它被验证过吗」。
       * 用户的原话是「付费和免费差不多」—— 把「三项测过且没有优势、五项还没测」直接写在
       * 他眼前，比任何解释都诚实，也省得他以为漏掉了什么。
       */
      const pvBlock = (() => {
        const pv = d?.paidValue;
        if (!pv?.rows?.length) return null;
        const roleWord = (r) => (r.role === "gate" ? T("pvGate") : r.role === "downgrade" ? T("pvDown") : T("pvObserve"));
        const statusWord = (r) => (r.status === "null" ? T("pvNull") : r.status === "logic" ? T("pvLogic") : T("pvUnmeasured"));
        const c = pv.counts ?? {};
        return h("div", { className: "skd-ana-sec skd-paidvalue", "data-pv": String(pv.rows.length) },
          h("div", { className: "skd-d-gt" }, T("pvTitle")),
          pv.rows.map((r) => h("div", {
            className: `skd-meta skd-pv-row${r.today === "changed" ? " skd-pv-changed" : ""}`,
            key: `pv-${r.key}`,
            "data-pv-key": r.key,
            "data-pv-status": r.status,
          }, `${r.label}　${roleWord(r)}　${statusWord(r)}${r.today === "changed" ? `　${T("pvChanged")}` : ""}`)),
          h("div", { className: "skd-meta skd-pv-foot skd-dim" },
            fill(T("pvFoot"), `${c.total ?? pv.rows.length}`, `${c.gate + c.downgrade}`),
            " · ",
            fill(T("pvFoot2"), `${c.measuredNull}`, `${c.unmeasured}`)));
      })();

      /**
       * 什么情况做什么：三个「如果……就……」。
       *
       * 与【三种走法】不重复：那张图回答「多大概率」，这一块回答「真到了怎么办、多少股、多少钱」。
       * 与解读里那三段也不重复：那是模型写的，可能没写；这一份是程序给的，写不写都在。
       */
      const pbBlock = (() => {
        const pb = d?.playbook;
        if (!pb?.rows?.length) return null;
        return h("div", { className: "skd-ana-sec skd-pb", "data-pb": pb.rows.length },
          h("div", { className: "skd-d-gt" }, T("pbTitle")),
          pb.rows.map((r) => {
            // 点击这一行 = 点击上面那条路径：两处共用一个选中态，屏幕上的高亮与卡片永远一致
            const pathKey = r.id === "PB.up" ? "up" : r.id === "PB.down" ? "down" : r.id === "PB.flat" ? "flat" : null;
            const on = pathKey && pathKey === scSel;
            return h("div", {
              className: "skd-meta skd-pb-row skd-pb-click" + (on ? " skd-pb-on" : ""),
              key: r.id,
              "data-pb-row": r.id,
              "data-pb-odds": r.odds && Number.isFinite(r.odds.p) ? String(r.odds.p) : "",
              role: "button",
              tabIndex: 0,
              title: T("pbClick"),
              onClick: () => { if (pathKey) setScSel(pathKey); },
              onKeyDown: (e) => { if ((e.key === "Enter" || e.key === " ") && pathKey) setScSel(pathKey); },
            },
              h("div", { className: "skd-pb-when" }, r.when,
                r.odds && Number.isFinite(r.odds.p) ? h("span", { className: "skd-pb-odds skd-dim" }, `　${r.odds.p}%`) : null),
              h("div", { className: "skd-pb-act" }, r.act,
                r.shares > 0 ? `　${r.shares} 股` : "",
                r.shares > 0 && Number.isFinite(r.money) ? `（${r.money > 0 ? "+" : ""}${r.money} 元）` : ""),
              r.then ? h("div", { className: "skd-meta skd-dim" }, r.then) : null);
          }));
      })();

      /**
       * 止损放多远更划算：四档并列。
       *
       * 为什么值得占一块：用户会问「我止损放近一点是不是更好」。这张表能直接回答，
       * 而且它顺带纠正一个常见误解 —— 挪止损主要在换胜率与赔率，不是在提高期望。
       */
      const ssBlock = (() => {
        const ss = d?.stopSens;
        if (!ss?.rows?.length) return null;
        const sign = (v) => (Number.isFinite(v) ? `${v > 0 ? "+" : ""}${v}` : "—");
        // 迷你条：四行的胜率与赔率各自相对本列最大值。没有条时，读者要拿四个百分数互相减，
        // 才看得出「往下放松止损：胜率变高、赔率变低」这件事
        const maxOf = (k) => Math.max(1e-6, ...ss.rows.map((r) => Math.abs(Number(r[k]) || 0)));
        const maxUp = maxOf("pUp");
        const maxRatio = maxOf("ratio");
        const mini = (v, max, tone) => h("i", {
          className: "skd-ss-mini " + (tone || ""),
          style: { width: `${Math.min(100, (Math.abs(Number(v) || 0) / max) * 100).toFixed(1)}%` },
        });
        return h("div", { className: "skd-ana-sec skd-ss", "data-ss": ss.rows.length },
          h("div", { className: "skd-d-gt" }, T("ssTitle"),
            h("span", { className: "skd-meta skd-dim" }, `　${T("ssUp")} ${sign(ss.upPct)}% ${T("ssFixed")}`)),
          h("table", { className: "skd-op-t skd-ss-t" },
            h("thead", null, h("tr", null,
              h("th", null, T("ssStop")),
              h("th", { className: "skd-num" }, T("ssWin")),
              h("th", { className: "skd-num" }, T("ssRatio")),
              h("th", { className: "skd-num" }, T("ssEv")),
              h("th", { className: "skd-num" }, T("ssN")))),
            h("tbody", null, ...ss.rows.map((r) => h("tr", {
              key: r.id,
              className: ss.best && r.id === ss.best.id ? "skd-op-best" : "",
              "data-ss-row": r.id,
              "data-ss-mult": String(r.mult),
            },
            // 「0.7×」是个没头没尾的倍数：说明它是「离现价几个 ATR」
            h("td", null, `${r.stop} 元`, h("span", { className: "skd-meta skd-dim" }, `　${r.mult} 倍 ATR`),
              ss.best && r.id === ss.best.id ? h("span", { className: "skd-ss-chip", "data-ss-nearest": "1" }, T("ssNearest")) : null),
            h("td", { className: "skd-num" }, h("span", { className: "skd-ss-cell" },
              h("span", null, `${r.pUp}%`), mini(r.pUp, maxUp, ""))),
            h("td", { className: "skd-num" }, h("span", { className: "skd-ss-cell" },
              h("span", null, `${r.ratio}×`), mini(r.ratio, maxRatio, "skd-ss-mini-dim"))),
            h("td", { className: "skd-num " + (r.ev > 0 ? "skd-up" : "skd-down") }, `${sign(r.ev)}R`),
            h("td", { className: "skd-num skd-dim" }, String(r.n)))))),
          h("div", { className: "skd-meta skd-dim skd-ss-note" }, T("ssNote")));
      })();

      /**
       * 结论站在边缘时的那一行提示。      /**
       * 结论站在边缘时的那一行提示。
       *
       * 它必须紧贴结论，不能放到页面底部：这条提示的作用是给上面那四个字减温，
       * 隔远了读起来就像免责声明。
       */
      const edgeNote = (d?.decision?.edge ?? d?.edge)?.edge
        ? h("div", { className: "skd-meta skd-edge", "data-edge": ((d.decision ?? d).edge.why ?? "") },
          T("edgeNote"), `　${(d.decision ?? d).edge.why}`)
        : null;

      /**
       * 类似的过去：三个具体日期 + 之后怎么走。
       *
       * 为什么放在情况表之后：先给概率，再给「真到了怎么办」，最后才是案例。
       * 顺序反了，读者会拿三个案例当概率用 —— 这正是这一块最容易被误读的地方，
       * 所以末尾那行「案例，不是概率」是必画的，不是装饰。
       */
      const anBlock = (() => {
        const an = d?.analog;
        if (!an?.cases?.length) return null;
        const sgn = (v) => (Number.isFinite(v) ? `${v > 0 ? "+" : ""}${v}` : "—");
        return h("div", { className: "skd-ana-sec skd-an", "data-an": an.cases.length },
          h("div", { className: "skd-d-gt" }, T("anTitle"),
            h("span", { className: "skd-meta skd-dim" }, `　${T("anHead")} · ${fill(T("anAfter"), String(an.horizon ?? ""))}`)),
          an.cases.map((c) => h("div", { className: "skd-meta skd-an-row", key: c.id, "data-an-row": c.id },
            h("span", { className: "skd-an-date" }, String(c.date ?? "—")),
            h("span", { className: "skd-an-gap skd-dim" }, ` ${fill(T("anGap"), String(c.gap ?? "—"))}`),
            h("span", { className: "skd-an-ret " + (c.ret > 0 ? "skd-up" : c.ret < 0 ? "skd-down" : "") },
              `　收 ${sgn(c.ret)}%`),
            h("span", { className: "skd-meta skd-dim" }, `（最多 ${sgn(c.up)}%、最深 ${sgn(c.down)}%）`))),
          h("div", { className: "skd-meta skd-dim skd-an-note" }, T("anNote")));
      })();

      /**
       * 今日结论：整屏第一块。
       *
       * 为什么放在模型那一段前面：这一段是**程序算的动作**，模型那段是对它的解释。
       * 顺序反了，用户会以为动作是模型给的 —— 那样他换一个模型就会得到另一个结论，
       * 而这恰好是这套东西想避免的事。
       */
      // 决策卡抽成组件：它是最要紧的一块，抽出来才能在测试与静态预览里直接渲
      // （此前只能通过 CanAdd 走一遍 fetch，观感全靠断言猜）
      const decBlock = d?.decision ? DecisionCard({ d, kv, px }) : null;

      /**
       * 决策卡：今天该做的、为什么、以及五道门各自有没有开。
       *
       * 写成「返回 VNode 的函数」而不是 React 组件：自检与静态预览都是直接走 VNode 树，
       * 函数组件在那种走法里不会被展开，写 h(DecisionCard) 会让整块凭空消失。
       *
       * 数据全从 `d.decision` 读，不自己算任何东西：同一份结论只在决策层算一次。
       */

      /**
       * 个股诊断：外部机构给的四维得分与参照值，画成四条对照条。
       *
       * 为什么要有这一块：这是付费档里唯一「免费拿不到」的东西 —— 本站的财务判定只说
       * 绝对值好坏（毛利率多少算及格），说不了「这只票在同行里算强还是弱」。四条条子把
       * 本股得分与参照值画在同一行，用户一眼能看出哪一项在参照之上、哪一项在下面。
       *
       * 三条硬约束：① 参照值不是同行平均值（实测四个行业的「赛道」参照都是 53.06），
       * 所以文案只写「参照」不写「同行」；② 它不是本站判定，块头必须写明出处；
       * ③ 分数不参与任何动作，只作为解读的证据。
       */
      const dgBlock = (() => {
        const dg = d?.iv?.diagnosis;
        if (!dg || !Array.isArray(dg.items) || !dg.items.length) return null;
        const NAME = { fin: T("dgFin"), tech: T("dgTech"), emotion: T("dgEmotion"), ind: T("dgInd") };
        const diff = (v) => {
          if (!Number.isFinite(v)) return "—";
          if (Math.abs(v) < 0.05) return T("dgFlat");
          const n = Math.abs(v).toFixed(1);
          // 两个分支各写一遍 fill(T(...))：静态检查按 `fill(T("键"))` 的形状找未套 fill 的词条
          return v > 0 ? fill(T("dgUp"), n) : fill(T("dgDown"), n);
        };
        const row = (it) => {
          const sc = Number.isFinite(it.score) ? it.score : 0;
          const rf = Number.isFinite(it.ref) ? it.ref : null;
          const up = Number.isFinite(it.delta) && it.delta > 0.05;
          const down = Number.isFinite(it.delta) && it.delta < -0.05;
          return h("div", { className: "skd-dg-row", "data-dg": "row", "data-k": it.key ?? "", key: it.key ?? it.label },
            h("span", { className: "skd-dg-k" }, NAME[it.key] ?? it.label ?? ""),
            h("span", { className: "skd-dg-bar" },
              h("span", {
                className: `skd-dg-fill ${up ? "skd-ana-yes" : down ? "skd-ana-no" : ""}`,
                style: { width: `${Math.max(2, Math.min(100, sc))}%` },
              }),
              rf === null ? null : h("span", {
                className: "skd-dg-ref",
                style: { left: `${Math.max(0, Math.min(100, rf))}%` },
                title: `${T("dgRef")} ${rf.toFixed(1)}`,
              })),
            h("span", { className: "skd-dg-v" },
              h("b", null, Number.isFinite(it.score) ? it.score.toFixed(1) : "—"),
              rf === null ? null : h("span", { className: "skd-dg-r" }, `${T("dgRef")} ${rf.toFixed(1)}`)),
            h("span", { className: `skd-dg-d ${up ? "skd-ana-yes" : down ? "skd-ana-no" : ""}` }, diff(it.delta)));
        };
        const ind = [dg.industry?.lv1, dg.industry?.lv2, dg.industry?.lv3].filter(Boolean).join("/");
        const nameOf = (label) => NAME[dg.items.find((x) => x.label === label)?.key] ?? label;
        return h("div", { className: "skd-ana-sec skd-dg", "data-dg": "1" },
          h("div", { className: "skd-d-gt" }, T("dgTitle")),
          Number.isFinite(dg.total) ? h("div", { className: "skd-dg-total" },
            h("span", { className: "skd-dg-k" }, T("dgTotal")),
            h("b", null, dg.total.toFixed(1)),
            Number.isFinite(dg.totalRef) ? h("span", { className: "skd-dg-r" }, `${T("dgRef")} ${dg.totalRef.toFixed(1)}`) : null,
            h("span", { className: `skd-dg-d ${dg.total > (dg.totalRef ?? 0) ? "skd-ana-yes" : dg.total < (dg.totalRef ?? 0) ? "skd-ana-no" : ""}` },
              diff(Number.isFinite(dg.totalRef) ? dg.total - dg.totalRef : null))) : null,
          // 四条对照条包一层：渲染器的 collectEls 不展开「数组里的数组」，dg.items.map(row) 直接当子节点
          // 会让这四行在遍历里消失（测试与无障碍都拿不到），包一层 div 就稳了
          h("div", { className: "skd-dg-rows" }, ...dg.items.map(row)),
          dg.best && dg.worst
            ? h("div", { className: "skd-meta skd-dg-diag", "data-dg": "diag" },
              fill(T("dgDiag"), `${nameOf(dg.best.label)}（${diff(dg.best.delta)}）`, `${nameOf(dg.worst.label)}（${diff(dg.worst.delta)}）`))
            : null,
          h("div", { className: "skd-meta skd-dg-note" }, `${T("dgNote")}${ind ? `　${T("dgInd")} ${ind}` : ""}`));
      })();

      // 花钱之前先说清楚：没命中缓存就停在这里，用户点「继续」才真的取数
      const confirmBar = st.needConfirm ? h("div", { className: "skd-ana-confirm" },
        h("div", { className: "skd-ana-confirm-t" }, fill(T("anaConfirmPaid"), cost?.quota ?? 0)),
        h("div", { className: "skd-ana-confirm-b" },
          h("button", {
            className: "skd-btn", "data-xs": "1", "data-primary": "1", type: "button",
            "data-ok": "1",
            onClick: () => setConfirmed(true),
          }, fill(T("anaConfirmYes"), cost?.quota ?? 0)),          h("button", {
            className: "skd-btn", "data-xs": "1", type: "button",
            "data-free": "1",
            onClick: () => onSwitchFree?.(),
          }, T("anaConfirmFree")))) : null;

      // 模型还没回来就先只显示进度：这一屏的结论要等模型写完，别让表格先出来抢结论的位置
      const waitingModel = narr.phase === "loading" && !showEarly;
      const body = st.needConfirm
        ? confirmBar
        // 有旧数时不再进加载态：换档重算期间继续显示上一档，顶上挂一条提示
        : (st.loading && !d) || waitingModel
          ? h("div", null,
            h("div", { className: "skd-meta" },
              st.loading ? T("anaLoading") : fill(T("anaNarratingWait"), waited)),
            !st.loading && waited >= 8
              ? h("button", {
                className: "skd-btn", "data-xs": "1", type: "button", "data-early": "1",
                onClick: () => setShowEarly(true),
              }, T("anaShowNumbersEarly"))
              : null)
          : st.err
            ? h("div", null,
              h("div", { className: "skd-meta" }, `${T("anaFail")}：${st.err}`),
              // 只说「超时（60s）」等于没说：得讲清这个接口本来就慢、慢在哪、下一步怎么办
              /超时|timed out/.test(String(st.err ?? ""))
                ? h("div", { className: "skd-meta skd-dim", "data-ana-timeout": "1" }, T("anaTimeoutHint"))
                : null)
            : !d
              ? h("div", { className: "skd-meta" }, T("anaShort"))
              : h("div", { className: "skd-ana-body", "data-ana-body": "1" },
                // 「正在重算」摆在最上面：下面的数还是上一档的，不说清就会被当成这一档的
                st.loading
                  ? h("div", { className: "skd-meta skd-recalc", "data-recalc": "1" },
                    fill(T("anaRecalc"), String(scHz ?? "")))
                  : null,
                // 指数：没有买卖动作，先把这句说在最前面，否则下面的位置与形态
                // 会被当成「能不能加仓」的依据（它们确实不是）
                d.isIndex ? h("div", { className: "skd-meta skd-ana-idx", "data-idx": "1" }, T("anaIndexNote")) : null,
                // 模型那一段排在最前面：它的五问就是这一屏的结论
                narr.phase === "err" ? h("div", { className: "skd-meta" }, `${T("narrFailed")}：${narr.err}`) : null,
                // 总起句排在结论之前：它就是「打开先看的那一句」
                brBlock,
                // 账本紧跟总起：总起给「为什么」，这里给「凭什么」的七条
                bbBlock,
                decBlock,
                // 改口条件紧跟结论：这一屏只有这一个数是需要盯着的。
                // 放到概率图之后会被读成「又一张图」，而它的用法是挂单/设提醒
                invBlock,
                // 等的代价紧跟改口条件：条件给了，还得说等到那个价要付什么
                wtBlock,
                // 付费台账紧跟结论：它回答的是「上面这个结论里，付费数据到底起没起作用」。
                // 放到下面任何位置都会读成「又一块数据」
                ledgerBlock,
        pvBlock,
        pbBlock,
        anBlock,
        ssBlock,
        edgeNote,
                scenarioChart({ d, held: Boolean(d.position?.held), hz: scHz, onHz: setScHz, sel: scSel, onSel: setScSel }),
                // 十次结果紧贴概率图：它就是把图上那三个百分比换成次数。
                // 隔开的话，读图的人不会把它当成同一件事的另一种说法
                ocBlock,
                // 过程紧跟在结局后面：先看各有几成，再看那几成中间怎么走
                pnBlock,
                // 四种做法紧跟在「十次」后面：都属「照做会怎样」，并排才有比较价值
                optTable({ d, sel: opSel, onSel: setOpSel, selPath: scSel, onSelPath: setScSel, paths: nPath }),
                // 个股诊断排在概率图后面：先给「三种走法与概率」，再给「它在同行里的位置」，
                // 顺序反了会让人以为四维得分是动作的依据（它不是）
                dgBlock,
                h(NarrBlock, { code, paid, hz: scHz, seed: narr.data, onPaths: setNPath }),
                intraday, holdBlock, patternBlock, unlock, path, gates, hist, lv,
                raw ? h("div", { className: "skd-meta skd-ana-why" }, T("anaWhy")) : null);

      const btns = [];
      if (d) {
        btns.push(h("button", {
          key: "lv1", className: "skd-btn", "data-xs": "1", type: "button",
          onClick: () => { setOpen((v) => !v); if (open) setRaw(false); },
        }, open ? T("anaCollapse") : T("anaExpand")));
        if (open) {
          btns.push(h("button", {
            key: "lv2", className: "skd-btn", "data-xs": "1", type: "button",
            onClick: () => setRaw((v) => !v),
          }, raw ? T("anaHideRaw") : T("anaShowRaw")));
        }
      }

      return h("div", { className: "skd-ana" },
        h("div", { className: "skd-ana-hd" },
          h("span", { className: "skd-ana-t" }, T("anaTitle"), h(Hint, { text: T("hintAna") })),
          // 档位标签：同一个面板两种数据来源，不标出来用户分不清刚才点的是哪个；
          // 命中缓存时也标出来，用户才知道这次没花钱
          h("span", { className: "skd-tag", "data-paid": paid ? "1" : "0" },
            !paid ? T("anaModeFree")
              : (d?.ivMeta?.cached ? T("anaModePaidCached") : T("anaModePaid"))),
          verdict,
          ...btns),
        body);
    }
    function QuoteDetail({ q, onClose }) {
      if (!q) return null;
      const f = F(q);

      const groups = DETAIL_GROUPS.map((g) => ({
        title: g.title,
        rows: g.keys.map((k) => [k, fieldText(k, f[k], q)]).filter(([, text]) => text !== null),
      })).filter((g) => g.rows.length > 0);

      /** 五档的一侧。没有这一侧就整个不渲染，避免出现一排空白格 */
      const levels = (side) => {
        const rows = Array.isArray(q.ladder?.[side]) ? q.ladder[side] : [];
        if (rows.length === 0) return null;
        return h("div", { className: "skd-d-lv" },
          h("div", { className: "skd-d-lvt" }, T(side), h(Hint, { text: FIELD_HINT[side]?.() })),
          ...rows.map((r, i) => h("div", { className: "skd-d-lvr", key: i },
            h("span", { className: "skd-num" }, num(r?.price, q.kind === "ETF" ? 3 : 2)),
            h("span", { className: "skd-num skd-d-lvv" }, nOr(r?.volume) === null ? "—" : String(r.volume)))));
      };

      // 两侧都要取。写成 levels("bids") ?? levels("asks") 是错的：
      // ?? 只在左边为 null/undefined 时才评估右边，而 levels 返回的是元素对象（永远非空），
      // 于是卖五档一次都不会渲染 —— 本插件第一版就是这么错的，被自检逮住。
      const boardRows = [levels("bids"), levels("asks")].filter((x) => x !== null);
      const bidRatio = orderRatio(q);
      const board = boardRows.length === 0 && bidRatio === null ? null
        : h("div", { className: "skd-d-board" },
            h("div", { className: "skd-d-gt" }, T("gOrderbook")),
            // 委比与委差放在一起，和行情软件上盘口的位置一致
            bidRatio !== null ? h("div", { className: "skd-d-ratio" },
              h("span", { className: "skd-d-k" }, T("orderRatio"), h(Hint, { text: T("hintOrderRatio") })),
              h("span", { className: "skd-num" }, bidRatio)) : null,
            ...boardRows);

      const posRows = positionRows(q);
      const ratio = rangeRatio(q);
      const position = posRows.length === 0 && ratio === null ? null
        : h("div", { className: "skd-d-pos" },
            h("div", { className: "skd-d-gt" }, T("gPosition"), h(Hint, { text: T("hintRange") })),
            // 位置条只用品牌色，不用红绿：它表示「在当日区间里的哪个位置」而不是涨跌
            ratio !== null ? h("div", { className: "skd-rng" },
              h("div", { className: "skd-rng-f", style: { width: `${(ratio * 100).toFixed(1)}%` } })) : null,
            ...posRows.map(([k, text]) => h("div", { className: "skd-d-r", key: k },
              h("span", { className: "skd-d-k" }, T(k), h(Hint, { text: FIELD_HINT[k]?.() })),
              h("span", { className: "skd-num" }, text))));

      const stamp = stampText(q.time);

      return h("div", { className: "skd-d" },
        h("div", { className: "skd-d-hd" },
          h("span", { className: "skd-d-name" }, q.name ?? q.code),
          q.kind ? h("span", { className: "skd-tag" }, q.kind) : null,
          h("span", { className: "skd-code" }, q.code),
          stamp !== null ? h("span", { className: "skd-d-stamp" }, stamp) : null,
          // 「分析」不在这张卡片上，也不在行尾：它在自选表下面独立一栏，
          // 自己选票与档位。三处入口会让「分析的是哪一只」说不清
          h("button", { className: "skd-btn", type: "button", onClick: () => onClose?.() }, T("close"))),
        h("div", { className: "skd-d-groups" }, ...groups.map((g) => h("div", { className: "skd-d-g", key: g.title },
          h("div", { className: "skd-d-gt" }, T(g.title)),
          ...g.rows.map(([k, text]) => h("div", { className: "skd-d-r", key: k },
            h("span", { className: "skd-d-k" }, T(k), h(Hint, { text: FIELD_HINT[k]?.() })),
            h("span", { className: `skd-num ${dir(k === "change" || k === "changePct" ? f[k] : null)}` }, text)))))),
        position,
        board,
        // 图放在最后：先给数字（一眼看完），再给走势（要看细节时往下看）
        // K 线包一层局部边界：它出错不该把「现价、五档、位置」一起拖垮
        h(BlockBoundary, { label: T("kline") }, h(Kline, { code: q.code })));
    }

    /**
     * 分析栏：独立一列，不再挂在详情卡片底下。
     *
     * 用户原话：「单独看股票详情他还在提醒我」—— 原来的 CanAdd 常驻详情底部，
     * 看个盘口都会看到「现在不该加」。拆成独立栏之后，只有点了「能不能加仓」
     * 才会出现，关掉也不影响详情。
     */
    /**
     * 四种做法的对比：不动 / 加一半 / 减一半 / 清仓 —— 每一行都可点，点开看这种做法下三种走法。
     *
     * 为什么是表而不是句子：用户问的是「持有能不能加、能不能减」，那是比较题。
     * 为什么每一行可点：用户问的第二件事是「如果这么操作会有什么情况？每种情况的概率」。
     * 表格只给两条路径的金额；点开一行之后给的是「这种做法 → 三种走法 → 概率 + 金额」，
     * 正好是那句问话的形状。概率不因做法而变（同一组），所以点开看到的是同一个概率、不同的金额 ——
     * 这个「概率不动、金额变」本身就是结论：做法只放大下注，不改变胜率。
     *
     * 数字全部来自 lib/options.js，界面不乘任何东西。选中项由 CanAdd 用 useState 管，
     * 这里写成普通函数，测试可以直接调用它拿渲染结果（与 scenarioChart 同一个理由）。
     */
    /**
     * 自选一屏的列表：拿到 rows 就画，取数不归它管。
     *
     * 为什么从自选卡里提出来：留在卡里就要连着整张自选表一起渲染才能验，
     * 而那一屏要行情、要轮询、要设置上下文，自检里根本跑不起来 ——
     * 于是「点一行打开分析」「算不出来的置灰」这两条只能靠正则匹配源码。
     * 提成纯函数之后，自检可以直接喂一批 rows 断言真正渲染出来的结构。
     *
     * @param {object} props `{ rows, text, error, loading, onPick }`
     * @returns {object|null}
     */
    function screenList({ rows, text, error, loading, onPick = () => {} }) {
      // 先判 loading：还没结果、也没错误时正是「正在扫」，不能在这里返回 null
      if (loading) return h("div", { className: "skd-ana-sec skd-scr skd-dim", "data-scr-loading": "1" }, T("scrLoading"));
      if (!rows && !error) return null;
      const list = rows ?? [];
      return h("div", { className: "skd-ana-sec skd-scr", "data-scr": list.length },
        // 汇总句永远在最上面：先给「今天有没有值得动手的」这个结论，再给逐只明细
        h("div", { className: "skd-meta skd-scr-text", "data-scr-text": "1" },
          error ? `${T("scrFailed")}${error}` : text),
        list.map((r) => h("div", {
          key: r.code,
          className: "skd-meta skd-scr-row" + (r.ok ? "" : " skd-dim"),
          "data-scr-row": r.code,
          "data-scr-side": r.side ?? "",
          "data-scr-edge": r.edge ? "1" : "0",
          role: r.ok ? "button" : undefined,
          tabIndex: r.ok ? 0 : undefined,
          onClick: () => { if (r.ok) onPick(r.code); },
          onKeyDown: (e) => { if (r.ok && (e.key === "Enter" || e.key === " ")) onPick(r.code); },
        },
        // 第一行：代码 / 名字 / 动作 / 概率 / 期望 / 边缘标记
        h("div", { className: "skd-scr-main" },
          h("span", { className: "skd-code" }, r.code),
          h("span", { className: "skd-scr-name" }, r.name ?? ""),
          h("span", { className: "skd-scr-act" }, r.ok ? stanceWord(r.side) : T("scrNoResult")),
          r.ok ? h("span", { className: "skd-num" }, `${r.pUp ?? "—"}%`) : null,
          r.ok ? h("span", { className: "skd-num " + ((r.ev ?? 0) > 0 ? "skd-up" : "skd-down") }, `${r.ev ?? "—"}R`) : null,
          r.edge ? h("span", { className: "skd-scr-edge" }, T("scrEdge")) : null),
        // 第二行：凭什么。用户要的就是这一句 —— 只给动作不给理由，等于让他信一个黑箱。
        // 理由来自 decision.stance.note（程序写的），不是模型现编
        r.ok && r.why
          ? h("div", { className: "skd-scr-why skd-dim", "data-scr-why": "1" },
            r.why,
            r.edge && r.edgeWhy ? `　（${T("edgeNote")}${r.edgeWhy}）` : null)
          : null)));
    }

    function optTable({ d, sel, onSel, selPath = "up", onSelPath = () => {}, paths }) {
      const t = d?.options;
      if (!t?.rows?.length) return null;
      const num = (v, tone) => h("td", { className: "skd-num " + (tone || "") }, (v > 0 ? "+" : "") + v);
      const cur = t.rows.find((r) => r.key === sel) ?? t.rows.find((r) => r.key === t.best) ?? t.rows[0];
      const pctOf = (v) => (Number.isFinite(v) ? `${v.toFixed(1)}%` : "—");
      const yuan = (v) => (Number.isFinite(v) ? `${v > 0 ? "+" : ""}${v}` : "—");
      // 一根条 + 概率 + 金额 + 这一档该做什么：四种做法共用同一组概率（设计如此：
      // 换做法只改金额，不改「先碰到哪一边」的历史频率），所以「该做什么」也跟着同一组。
      // 把两样并排放在一起，点一行就能同时看到「多大可能」和「真发生了怎么办」。
      const pathOf = (sc) => (paths ?? []).find((x) => x.sc === sc)?.text ?? null;
      // 路上是什么样：只有终点金额会把途中的难受全藏起来。
      // 数从决策层那棵树上取，与事实表同一批 —— 不在这里重算
      const tr = d?.decision?.trees?.find((t) => t.horizon === d.decision.primaryHorizon) ?? null;
      const journeyOf = (tag) => {
        if (!tr) return null;
        const days = tag === "up" ? tr.medianUpDays : tag === "down" ? tr.medianDownDays : null;
        const mae = tag === "up" ? tr.maeUpMedian : tag === "down" ? tr.maeDownMedian : tr.maeFlatMedian;
        if (!Number.isFinite(mae)) return null;
        const maeTxt = mae.toFixed(1);
        return Number.isFinite(days)
          ? fill(T("opJourney"), String(days), maeTxt)
          : fill(T("opJourneyFlat"), maeTxt);
      };
      const bar = (tag, name, p, money, tone) => {
        const doText = pathOf(tag);
        const on = tag === selPath;
        return h("div", {
          className: "skd-op-bar-row" + (on ? " skd-op-bar-on" : ""),
          "data-op-bar": tag,
          "data-op-bar-on": on ? "1" : "0",
          role: "button",
          tabIndex: 0,
          title: T("opClick"),
          onClick: () => onSelPath(tag),
          onKeyDown: (e) => { if (e.key === "Enter" || e.key === " ") onSelPath(tag); },
        },
          h("div", { className: "skd-sc-row" },
            h("span", { className: "skd-sc-name" }, name),
            h("span", { className: "skd-sc-track" },
              h("span", { className: "skd-sc-fill " + (tone || ""), style: { width: `${Math.max(0, Math.min(100, p ?? 0)).toFixed(1)}%` } })),
            h("span", { className: "skd-sc-val" }, `${pctOf(p)}　${yuan(money)}`)),
          doText ? h("div", { className: "skd-op-do skd-meta skd-dim", "data-op-do": tag }, doText) : null,
          journeyOf(tag) ? h("div", { className: "skd-op-journey skd-meta skd-dim", "data-op-journey": tag },
            journeyOf(tag)) : null);
      };
      return h("div", { className: "skd-ana-sec skd-op", "data-op": t.rows.length, "data-op-sel": cur.key },
        h("div", { className: "skd-d-gt" }, T("opTitle")),
      // 四种做法的双向柱：柱向左是亏、向右是赚，中间一条 0 线。
      // 原来只有一张表，读者要在「+85 / −88 / −1.25」三列之间来回对着算；
      // 画成一根柱子，谁的下注更大、谁的方向更偏一眼就看出来（金额按当前持有股数折过）
      (() => {
        const maxAbs = Math.max(1, ...t.rows.flatMap((r) => [Math.abs(Number(r.ifUp) || 0), Math.abs(Number(r.ifDown) || 0)]));
        // 半幅只画到 46%：两侧各留一点空间给数字，也留出 0 线两侧的呼吸
        const w = (v) => `${Math.min(46, (Math.abs(Number(v) || 0) / maxAbs) * 46).toFixed(2)}%`;
        return h("div", { className: "skd-opt-x", "data-opt-x": t.rows.length },
          h("div", { className: "skd-opt-x-hd" },
            h("span", null, T("opXAxis")),
            h("span", { className: "skd-opt-x-ev" }, T("opEv"))),
          ...t.rows.map((r) => h("div", {
            key: r.key,
            className: "skd-opt-x-row" + (r.key === cur.key ? " skd-opt-x-on" : ""),
            "data-opt-x-row": r.key,
            role: "button",
            tabIndex: 0,
            onClick: () => onSel?.(r.key),
            onKeyDown: (e) => { if (e.key === "Enter" || e.key === " ") onSel?.(r.key); },
          },
          h("span", { className: "skd-opt-x-name" }, r.label),
          h("span", { className: "skd-opt-x-track" },
            h("i", { className: "skd-opt-x-zero" }),
            Number(r.ifUp) > 0
              ? h("b", { className: "skd-opt-x-up", style: { width: w(r.ifUp) } })
              : null,
            Number(r.ifDown) < 0
              ? h("b", { className: "skd-opt-x-down", style: { width: w(r.ifDown) } })
              : null,
            Number(r.ifUp) > 0 ? h("u", { className: "skd-opt-x-num skd-opt-x-num-up" }, `+${r.ifUp}`) : null,
            Number(r.ifDown) < 0 ? h("u", { className: "skd-opt-x-num skd-opt-x-num-down" }, `${r.ifDown}`) : null),
          h("span", { className: "skd-opt-x-ev skd-num " + (r.ev > 0 ? "skd-up" : r.ev < 0 ? "skd-down" : "skd-dim") }, yuan(r.ev)))));
      })(),
        h("table", { className: "skd-op-t" },
          h("thead", null, h("tr", null,
            h("th", null, T("opWhat")),
            h("th", { className: "skd-num" }, T("opOdds")),
            h("th", { className: "skd-num" }, T("opUp")),
            h("th", { className: "skd-num" }, T("opDown")),
            h("th", { className: "skd-num" }, T("opBarFlat")),
            h("th", { className: "skd-num" }, T("opEv")))),
          h("tbody", null, ...t.rows.map((r) => h("tr", {
            key: r.key,
            className: (r.key === t.best ? "skd-op-best" : "") + (r.key === cur.key ? " skd-op-cur" : ""),
            "data-op-row": r.key,
            "data-op-on": r.key === cur.key ? "1" : "0",
            role: "button",
            tabIndex: 0,
            title: T("opClick"),
            onClick: () => onSel?.(r.key),
            onKeyDown: (e) => { if (e.key === "Enter" || e.key === " ") onSel?.(r.key); },
          },
          h("td", null, r.label),
          // 每行一个概率，并把「这个数在说什么」放进 title：
          // 口径不同的两个百分比并排而不标口径，就是在制造误读
          h("td", {
            className: "skd-num skd-op-odds",
            "data-op-odds": Number.isFinite(r.odds?.pct) ? String(Math.round(r.odds.pct * 10) / 10) : "",
            "data-op-odds-def": r.odds?.def ?? "",
            title: r.odds?.def ? `${r.odds.def}${r.odds.n ? `（${r.odds.n} 次样本）` : ""}` : "",
          }, Number.isFinite(r.odds?.pct) ? `${r.odds.pct.toFixed(1)}%` : "—"),
          num(r.ifUp, r.ifUp > 0 ? "skd-up" : ""),
          num(r.ifDown, r.ifDown < 0 ? "skd-down" : ""),
          num(r.ifFlat, r.ifFlat < 0 ? "skd-down" : ""),
          num(r.ev, r.ev > 0 ? "skd-up" : ""))))),
        h("div", { className: "skd-op-detail", "data-op-detail": cur.key },
          h("div", { className: "skd-meta skd-dim" }, fill(T("opDetail"), cur.label, `${yuan(cur.ev)}`)),
          // 途中：终点金额会把回撤藏起来。清仓那行没有过程，就不印这一行
          Number.isFinite(cur.maePct) && Number.isFinite(cur.maeYuan)
            ? h("div", { className: "skd-meta skd-dim skd-op-mae", "data-op-mae": cur.key },
              `${T("opMae")}：${cur.maePct.toFixed(1)}%（${yuan(Math.round(cur.maeYuan))} 元）`)
            : null,
          h("div", { className: "skd-meta skd-dim skd-op-odds-hint" }, T("opOddsHint")),
          cur.odds ? h("div", { className: "skd-meta skd-op-odds-def", "data-op-odds-def-row": cur.key },
            `${T("opOdds")}：${cur.odds.def} ${Number.isFinite(cur.odds.pct) ? `${cur.odds.pct.toFixed(1)}%` : "—"}`
            + `${cur.odds.n ? `（${cur.odds.n} 次样本）` : ""}`) : null,
          // 选中的那一条路径：四件事摊在一起。用户问的是「有没有可能用可点击的方式
          // 展示每种情况的可能性、概率」—— 点了只换一行字不算回答
          (() => {
            const p = selPath === "up" ? cur.pUp : selPath === "down" ? cur.pDown : cur.pFlat;
            const money = selPath === "up" ? cur.ifUp : selPath === "down" ? cur.ifDown : cur.ifFlat;
            const label = selPath === "up" ? T("opBarUp") : selPath === "down" ? T("opBarDown") : T("opBarFlat");
            const doText = pathOf(selPath);
            const n = tr?.n ?? cur.odds?.n ?? null;
            return h("div", { className: "skd-op-card", "data-op-card": `${cur.key}/${selPath}` },
              h("div", { className: "skd-op-card-t" },
                `${fill(T("opCardP"), label)} ${pctOf(p)}`,
                n === null ? "" : `（${n} 次样本）`),
              h("div", { className: "skd-meta", "data-op-card-money": String(money) },
                fill(T("opCardMoney"), `${yuan(money)}`)),
              journeyOf(selPath) ? h("div", { className: "skd-meta skd-dim" }, journeyOf(selPath)) : null,
              h("div", { className: "skd-meta", "data-op-card-do": selPath },
                fill(T("opCardDo"), doText ?? T("opCardNoText"))),
              h("div", { className: "skd-meta skd-dim skd-op-card-hint" }, T("opCardHint")));
          })(),
          // 一根 100% 的条：三段宽度就是三条走法的频率。
          // 三条横条看单个数值，这一根看「哪边份量大」—— 两个视角要并排，不能只给一个。
          (() => {
            const segs = [
              ["up", T("opBarUp"), cur.pUp, "skd-op-seg-up"],
              ["flat", T("opBarFlat"), cur.pFlat, "skd-op-seg-flat"],
              ["down", T("opBarDown"), cur.pDown, "skd-op-seg-down"],
            ];
            return h("div", { className: "skd-op-stack", "data-op-stack": cur.key, role: "group" },
              ...segs.map(([tag, name, p, cls]) => h("button", {
                key: tag,
                type: "button",
                className: `skd-op-seg ${cls}`,
                "data-op-seg": tag,
                "data-op-seg-on": tag === selPath ? "1" : "0",
                style: { width: `${Math.max(0, Math.min(100, p ?? 0)).toFixed(1)}%` },
                title: `${name} ${Number.isFinite(p) ? p.toFixed(1) : "—"}%`,
                onClick: () => onSelPath(tag),
              }, Number.isFinite(p) && p >= 10 ? `${Math.round(p)}%` : "")));
          })(),
          bar("up", T("opBarUp"), cur.pUp, cur.ifUp, "skd-up"),
          bar("flat", T("opBarFlat"), cur.pFlat, cur.ifFlat, ""),
          bar("down", T("opBarDown"), cur.pDown, cur.ifDown, "skd-down"),
          t.flatKnown === false
            ? h("div", { className: "skd-meta skd-dim" }, T("opFlatUnknown"))
            : null),
        h("div", { className: "skd-meta skd-dim" }, t.note));
    }

    function AnalysisPane({ q, paid = true, narrKey = 0, onNarrConsumed, onSwitchFree, onClose }) {
      if (!q) return null;
      return h("div", { className: "skd-d skd-ana-pane", "data-ana-pane": q.code },
        h("div", { className: "skd-d-hd" },
          h("span", { className: "skd-d-name" }, T("anaTitle")),
          h("span", { className: "skd-code" }, `${q.name ?? ""} ${q.code}`),
          h("button", { className: "skd-btn", type: "button", onClick: () => onClose?.() }, T("close"))),
        h(BlockBoundary, { label: T("anaTitle") }, h(CanAdd, {
          code: q.code,
          // 打开这一栏本身就是一次明确请求：四条门槛直接展开，不让人再点一次
          autoOpen: true,
          // 免费档也要显式传：面板要标「免费档」，NarrBlock 还要用它决定 /narrate 带不带 paid=0
          paid: paid !== false,
          // 传 key 而不是布尔值：focusAna 会留在 viewMemo 里，刷新后不该再自动花一次模型调用
          narrKey: narrKey ?? 0,
          onNarrConsumed,
          onSwitchFree,
        })));
    }

    /**
     * K 线周期。腾讯只给这三种，分钟线走东财（见 lib/market.js 的双源分工）。
     * 词条写成 thunk 而不是 `"kDay"` 这样的字符串键：自检里那条「声明了却用不上」的规则
     * 是静态扫 T("字面量") 的，写成字符串键它看不见，会误报成多余词条。
     */
    /** 四个形态的名字。写成函数而不是常量表：T 的结果要等 locale 就绪，常量表会在加载时就固定住 */
    const COND_NAME = (id) => {
      if (id === "C1") return T("c1Name");
      if (id === "C2") return T("c2Name");
      if (id === "C3") return T("c3Name");
      if (id === "C4") return T("c4Name");
      return id;
    };

    const KLINE_PERIODS = [
      ["min", () => T("kMin")], ["day", () => T("kDay")], ["week", () => T("kWeek")], ["month", () => T("kMonth")],
    ];

    /** 默认视窗根数。宿主一次给 800 根，全画出来一根只有 2px 宽，缩到看不出形状 */
    const DEFAULT_BARS = 120;
    /** 最少 20 根。再少就成折线了，K 线的开高低收没有意义 */
    const MIN_BARS = 20;
    /** 一格滚轮的缩放倍率。1.25 是手感阈值，再小要滚很多下才有变化 */
    const ZOOM_STEP = 1.25;

    /**
     * K 线与均线（MA5 / MA10 / MA20）。
     *
     * 为什么要有：方案 §5.2 写着「日/周/月 K + MA」，但这一块我一直没做 ——
     * 详情面板只有数字，看不到走势。宿主那边 /kline 早就是现成的。
     *
     * 为什么内联 SVG 而不是引图表库：插件没有构建步骤，client.js 是直接交给
     * __ModuleLoader__ 的，多一个依赖就多一条加载路径；K 线用柱 + 线就画完了。
     *
     * 数据没回来 / 失败 / 为空三种状态各渲染各的，不留白屏 ——
     * 这三条路上都栽过（见 docs/安装与激活实测.md）。
     */
    function Kline({ code }) {
      // 默认分时而不是日K：点开一只股票，最常想知道的是「它今天走得怎么样」
      const [period, setPeriod] = React.useState(viewMemo.klinePeriod);
      // 分时还是日/周/月线也要接上 —— 这是「我离开时看的是哪张图」里最容易察觉的一项
      React.useEffect(() => { viewMemo.klinePeriod = period; }, [period]);
      const [st, setSt] = React.useState({ loading: true, err: null, candles: [], minute: null });
      const [hover, setHover] = React.useState(null);
      /**
       * 视图窗口。缩放和平移都只改这个窗口，不重新请求 ——
       * 每滚一下滑轮就发一次请求，既卡又浪费，而且拖动时根本跟不上。
       * end=0 表示「贴着最右」，取数据长度。
       */
      const [view, setView] = React.useState({ size: 0, end: 0 });
      const svgRef = React.useRef(null);
      const dragRef = React.useRef(null);
      // 换股票或换周期都要清掉光标：下标是位置，换了数据以后指向的已经不是同一根了
      React.useEffect(() => { setHover(null); setView({ size: 0, end: 0 }); }, [code, period]);
      React.useEffect(() => {
        if (!code) return undefined;
        let alive = true;
        setSt({ loading: true, err: null, candles: [], minute: null });
        const isMin = period === "min";
        const url = isMin
          ? `/minute?code=${encodeURIComponent(code)}`
          // 一次抓满：缩放只在本地切窗口，不再回服务器要数据。
          // 800 是 /kline 的上限（周线因此能覆盖十年），多于初始视窗的部分靠平移看到。
          : `/kline?code=${encodeURIComponent(code)}&period=${period}&limit=800`;
        api(url)
          .then((r) => {
            if (!alive) return;
            setSt({ loading: false, err: null, candles: r?.candles ?? [], minute: isMin ? r : null });
          })
          .catch((e) => {
            if (alive) setSt({ loading: false, err: e?.message ?? String(e), candles: [], minute: null });
          });
        return () => { alive = false; };
      }, [code, period]);

      const tabs = h("div", { className: "skd-k-tabs" },
        ...KLINE_PERIODS.map(([p, label]) => {
          const on = period === p;
          return h("button", {
            key: p, type: "button", className: "skd-tab", "data-on": on ? "1" : "0",
            onClick: () => setPeriod(p),
          }, label());
        }));

      /**
       * 视图窗口切片。必须在任何提前 return 之前算完 —— 下面要用到的几个
       * hook 得无条件调用，不能藏进分支里。
       *
       * 分时和 K 线共用同一套窗口机制，只是数据源不同：分时的一「根」是一分钟，
       * K 线的一根是一天/一周/一月。
       */
      const series = period === "min"
        ? (Array.isArray(st.minute?.points) ? st.minute.points : [])
        : (Array.isArray(st.candles) ? st.candles : []);
      const nAll = series.length;
      // 分时的默认视窗是全天（242 点），K 线才是 120 根 ——
      // 分时缩到 120 点等于默认就把上午砍掉一半
      const defBars = period === "min" ? nAll : DEFAULT_BARS;
      const vSize = Math.min(view.size || defBars, Math.max(nAll, 1));
      const vEnd = Math.min(view.end || nAll, nAll);
      const vStart = Math.max(0, vEnd - vSize);
      const win = series.slice(vStart, vEnd);
      const cs = period === "min" ? [] : win;
      const mPts = period === "min" ? win : [];

      /**
       * Ctrl + 滚轮缩放。必须用原生监听器并显式 passive:false ——
       * React 的 onWheel 挂在根节点上是 passive 的，里面调 preventDefault 不生效，
       * 结果是图放大了、整页也跟着滚了。
       *
       * 不按 Ctrl 时一律放行，页面该滚就滚，不抢滚轮。
       */
      React.useEffect(() => {
        const el = svgRef.current;
        if (!el || typeof el.addEventListener !== "function") return undefined;
        if (nAll === 0) return undefined;
        const onWheel = (ev) => {
          if (!ev.ctrlKey) return;
          ev.preventDefault();
          let frac = 0.5;
          try {
            const r = el.getBoundingClientRect();
            frac = Math.min(1, Math.max(0,
              (((ev.clientX - r.left) / (r.width || 1)) * CH.W - CH.ML) / CH.PW));
          } catch { frac = 0.5; }
          setView(zoomWindow({ size: vSize, end: vEnd }, ev.deltaY, frac, nAll));
        };
        el.addEventListener("wheel", onWheel, { passive: false });
        return () => el.removeEventListener("wheel", onWheel);
      }, [period, nAll, vSize, vStart, vEnd]);
      if (st.err) return h("div", { className: "skd-k" }, tabs,
        h(Msg, { text: `${T(period === "min" ? "minute" : "kline")}：${T("unavailable")}`, hint: st.err }));

      /**
       * 光标事件。屏幕坐标要先换成 SVG 坐标 —— viewBox 宽 720，
       * 但元素被拉伸到容器宽度，两者不相等；直接按 720 算会整体偏移，
       * 而且窗口越宽偏得越多。所以必须用 getBoundingClientRect 实测。
       */
      const bind = (picker) => ({
        ref: svgRef,
        onMouseMove: (ev) => {
          try {
            const r = ev.currentTarget.getBoundingClientRect();
            const vbX = ((ev.clientX - r.left) / (r.width || 1)) * CH.W;
            // 按住拖动时走平移，不出光标 —— 否则一边拖一边闪读数，看不清拖到哪了
            const d = dragRef.current;
            if (d) {
              setView(panWindow({ size: vSize, end: d.end }, vbX - d.vbX, nAll));
              return;
            }
            setHover(picker(vbX));
          } catch { setHover(null); }
        },
        onMouseDown: (ev) => {
          // 没得平移就别进拖动状态，否则鼠标一按就变抓手光标、却什么都拖不动
          if (nAll <= vSize) return;
          try {
            const r = ev.currentTarget.getBoundingClientRect();
            dragRef.current = {
              vbX: ((ev.clientX - r.left) / (r.width || 1)) * CH.W, end: vEnd,
            };
          } catch { dragRef.current = null; }
        },
        onMouseUp: () => { dragRef.current = null; },
        onMouseLeave: () => { dragRef.current = null; setHover(null); },
      });

      if (period === "min") {
        if (!st.minute) return h("div", { className: "skd-k" }, tabs,
          h(Msg, { text: st.loading ? T("loading") : `${T("minute")}：${T("unavailable")}` }));
        const m = minuteChart(Object.assign({}, st.minute, { points: mPts }), code, hover, bind(chartPick(mPts.length)));
        const pt = hover === null ? null : mPts[hover];
        // 缩放后原来那四个固定时刻（开/午/午后/收）就不对了 —— 其中几个已经不在视窗里。
        // 改成标当前视窗的首末时刻，缩放到哪就说到哪。
        const ticks = vSize < nAll && mPts.length > 0
          ? [h("span", { key: "a", className: "skd-code" }, fmtHM(mPts[0].time)),
            h("span", { key: "b", className: "skd-code" }, "→"),
            h("span", { key: "c", className: "skd-code" }, fmtHM(mPts[mPts.length - 1].time))]
          : m.ticks;
        return h("div", { className: "skd-k" },
          h("div", { className: "skd-k-hd" }, tabs, h("span", { className: "skd-k-lg" }, ...m.legend)),
          m.svg,
          h("div", { className: "skd-k-ft" },
            ...(pt ? [h("span", { key: "t", className: "skd-code skd-k-cursor" }, fmtHM(pt.time))] : []),
            ...ticks,
            h("span", { className: "skd-k-hint" }, T("zoomHint")),
            h("span", { className: "skd-row-r skd-num" }, m.summary)));
      }

      if (cs.length === 0) return h("div", { className: "skd-k" }, tabs,
        h(Msg, { text: st.loading ? T("loading") : `${T("kline")}：${T("unavailable")}` }));

      const chart = klineChart(cs, code, hover, bind(chartPick(cs.length)));
      const last = cs[cs.length - 1];
      return h("div", { className: "skd-k" },
        h("div", { className: "skd-k-hd" }, tabs,
          // 悬停时报那一根的收与涨跌，否则报最后一根 —— 均线图例只在没悬停时占地方
          h("span", { className: "skd-k-lg" },
            ...(hover === null
              ? chart.mas.map((m) => h("span", { key: m.cls, className: `skd-k-ma ${m.cls}` },
                `MA${m.n} ${chart.lastMa(m) === null ? "—" : num(chart.lastMa(m))}`))
              : chart.readout))),
        chart.svg,
        h("div", { className: "skd-k-ft" },
          ...(hover === null ? [] : chart.readout),
          ...chart.ticks.map((i) => h("span", { key: i, className: "skd-code" }, cs[i].date)),
          // 缩放过才显示视窗范围：没缩放时说「120/250」是噪音
          ...(vSize < nAll
            ? [h("span", { key: "rg", className: "skd-code" }, `${vStart + 1}-${vEnd} / ${nAll}`)]
            : []),
          h("span", { className: "skd-k-hint" }, T("zoomHint")),
          h("span", { className: "skd-row-r skd-num" },
            `${cs.length} 根 · 最新 ${num(last.close)}`)));
    }

    /** "0930" → "09:30"；分时接口给的是紧凑四位，横轴和光标读数都按这个显示 */
    function fmtHM(hm) {
      const s = String(hm ?? "");
      return /^\d{4}$/.test(s) ? `${s.slice(0, 2)}:${s.slice(2)}` : s;
    }

    /** 图表实例计数，给 clipPath 生成唯一 id —— 同一页可能同时挂着好几张图
     */
    let chartSeq = 0;

    /**
     * 画图区的公共几何。左右留边距就是为了放刻度数字。
     *
     * 第一版整张图上一个数字都没有：一条曲线加一根均线，最高最低在哪、现价多少，
     * 全靠眼睛比划 —— 用户说「看不懂」主因就在这里。
     */
    const CH = { W: 720, MT: 12, ML: 46, MR: 54, PH: 190, VH: 46, GAP: 10 };
    CH.PW = CH.W - CH.ML - CH.MR;
    CH.H = CH.MT + CH.PH + CH.GAP + CH.VH;

    /**
     * 横向网格线 + 左右刻度文本。
     *
     * @param {number} y0 纵轴下端对应的数值
     * @param {number} y1 纵轴上端对应的数值
     * @param {Function} fmtL 左刻度格式化（价位）
     * @param {Function} [fmtR] 右刻度格式化（涨跌幅）；不传就只画左边
     * @returns {object[]}
     */
    function chartYTicks(y0, y1, fmtL, fmtR) {
      const span = (y1 - y0) || 1;
      const out = [];
      for (let i = 0; i <= 4; i += 1) {
        // 顶格那条线要压在 MT 上而不是 0 上：11px 的文字骑在 y=0 时
        // 有约 8px 伸到画布外，被 svg 直接切掉半个字 —— 就是「被遮挡」的来源
        const y = CH.MT + (CH.PH / 4) * i;
        const val = y0 + ((CH.PH - (y - CH.MT)) / CH.PH) * span;
        out.push(h("line", {
          key: `g${i}`, x1: CH.ML, x2: CH.ML + CH.PW, y1: y, y2: y, className: "skd-k-grid",
        }));
        out.push(h("text", {
          key: `l${i}`, x: CH.ML - 5, y: y + 3.5, textAnchor: "end", className: "skd-k-axis",
        }, fmtL(val)));
        if (fmtR) {
          out.push(h("text", {
            key: `r${i}`, x: CH.ML + CH.PW + 5, y: y + 3.5, textAnchor: "start", className: "skd-k-axis",
          }, fmtR(val)));
        }
      }
      return out;
    }

    /** 十字光标。没有光标就只能看个大概形状，「13:47 那一分钟多少钱」得靠眼睛比划 */
    function chartCross(x, y) {
      return [
        h("line", { key: "cl", x1: x, x2: x, y1: CH.MT, y2: CH.MT + CH.PH, className: "skd-k-cross" }),
        h("circle", { key: "cd", cx: x, cy: y, r: 3, className: "skd-k-crossdot" }),
      ];
    }

    /**
     * 缩放视窗。基准点取光标所在的屏幕比例 frac（0=最左，1=最右），
     * 缩放后让该比例处的那一根尽量停在原地 —— 否则每缩一次图都往一边跑，
     * 想放大看某根就得反复「缩一下、拖回去」。
     *
     * @param {{size: number, end: number}} cur 当前视窗，end 是开区间右端
     * @param {number} deltaY 滚轮方向，向上滚（负数）是放大
     * @param {number} frac 光标在绘图区里的横向比例，已夹到 0..1
     * @param {number} nAll 总根数
     * @returns {{size: number, end: number}}
     */
    function zoomWindow(cur, deltaY, frac, nAll) {
      const cap = Math.max(nAll, MIN_BARS);
      const size = Math.min(Math.max(cur.size || DEFAULT_BARS, MIN_BARS), cap);
      const end = Math.min(cur.end || nAll, nAll);
      const start = Math.max(0, end - size);
      // 放大 = 视窗根数变少（每根变宽），缩小 = 根数变多。
      // 方向写反过一次：向上滚写成 size *= ZOOM_STEP，等于每滚一次反而看得更多，
      // 而且默认已经全天的时候被上限夹住，表现就是「滚了没反应」。
      const raw = size / (deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP);
      const next = Math.round(Math.min(Math.max(raw, MIN_BARS), cap));
      const anchor = start + frac * size;
      const nStart = Math.round(anchor - frac * next);
      return { size: next, end: Math.min(nAll, Math.max(next, nStart + next)) };
    }

    /**
     * 平移视窗。dSvg 是拖过的 SVG 横向距离，向右为正 = 往回看更早的行情。
     *
     * @param {{size: number, end: number}} cur 当前视窗
     * @param {number} dSvg 横向位移（SVG 单位）
     * @param {number} nAll 总根数
     * @returns {{size: number, end: number}}
     */
    function panWindow(cur, dSvg, nAll) {
      const size = Math.min(cur.size || DEFAULT_BARS, Math.max(nAll, 1));
      const end = Math.min(cur.end || nAll, nAll);
      const shift = Math.round(dSvg / (CH.PW / Math.max(size, 1)));
      return { size, end: Math.min(nAll, Math.max(size, end - shift)) };
    }

    /**
     * 把 SVG 横坐标换算成下标，越界给 null。
     *
     * 单独抽出来是因为组件要在 mousemove 里反复用它 —— 若为了拿这个换算去调一次
     * 完整的图表函数，每动一下鼠标就要重建整棵元素树。
     *
     * @param {number} n 点数或根数
     * @returns {Function} (vbX) => number|null
     */
    function chartPick(n) {
      const bw = CH.PW / Math.max(n, 1);
      return (vbX) => {
        if (!n) return null;
        const i = Math.floor((vbX - CH.ML) / bw);
        return i >= 0 && i < n ? i : null;
      };
    }

    /**
     * 分时图：面积 + 价格线 + 均价线 + 昨收基准 + 每分钟量能柱 + 左右刻度 + 光标。
     *
     * 纵轴以昨收为中心上下对称取幅度 —— 这一条是分时图和 K 线图最大的不同。
     * 若照 K 线那样按最高最低铺满，涨 1% 和跌 1% 会被画成一样高，
     * 「今天到底涨了还是跌了」这个最该一眼看出来的信息反而丢了。
     *
     * 同样抽成纯函数是为了能测：组件里那条路要等 fetch 回来才走到。
     *
     * @param {{points?: object[], prevClose?: number, name?: string}} mi 宿主 /minute 的返回
     * @param {string} [code] 仅用于 aria-label
     * @param {number|null} [hover] 光标所在的下标，null 表示没悬停
     * @param {object} [svgProps] 附加到 svg 上的属性（组件用它挂鼠标事件）
     * @returns {{svg: object, legend: object[], ticks: object[], summary: string, pick: Function, n: number}}
     */
    function minuteChart(mi, code, hover = null, svgProps = null) {
      const pts = Array.isArray(mi?.points) ? mi.points : [];
      const prices = pts.map((p) => p.price).filter((v) => typeof v === "number");
      const avgs = pts.map((p) => p.avg).filter((v) => typeof v === "number");
      // 没有昨收就用第一个价当基准 —— 总比画不出来强
      const base = typeof mi?.prevClose === "number"
        ? mi.prevClose
        : (prices.length > 0 ? prices[0] : 0);
      // 末尾那个 0.01 是下限：一个点都没有时 Math.max() 会返回 -Infinity
      const dev = Math.max(
        ...prices.map((v) => Math.abs(v - base)),
        ...avgs.map((v) => Math.abs(v - base)),
        0.01);
      const y0 = base - dev * 1.05, y1 = base + dev * 1.05;
      const span = (y1 - y0) || 1;
      const Y = (v) => CH.MT + CH.PH - ((v - y0) / span) * CH.PH;
      const n = pts.length;
      const bw = CH.PW / Math.max(n, 1);
      const cx = (i) => CH.ML + i * bw + bw / 2;
      const vmax = Math.max(...pts.map((p) => (typeof p.volume === "number" ? p.volume : 0)), 1);
      const cw = Math.max(1, Math.min(bw * 0.7, 6));
      const baseY = Y(base);
      const pctOf = (v) => (base ? ((v - base) / base) * 100 : null);

      const pathOf = (key) => pts
        .map((p, i) => (typeof p[key] === "number" ? `${cx(i).toFixed(1)},${Y(p[key]).toFixed(1)}` : null))
        .filter(Boolean).join(" ");
      const line = (key, cls) => h("polyline", { className: `skd-k-line ${cls}`, points: pathOf(key) });

      // 面积：沿价格线走一圈再回到基准线闭合。同一个路径画两遍，
      // 分别用「基准线以上」和「以下」两个裁剪区 —— 一次就得到涨红跌绿两块
      const areaId = `skd-a${chartSeq += 1}`;
      const areaD = `M${CH.ML},${baseY.toFixed(1)} L${pathOf("price").split(" ").join(" L")} L${(CH.ML + CH.PW).toFixed(1)},${baseY.toFixed(1)} Z`;

      // 量能柱按当分钟价在昨收哪一侧上色，与价格线的红绿同一口径
      const bars = pts.map((p, i) => {
        const vh = Math.max(1, ((p.volume ?? 0) / vmax) * CH.VH);
        return h("rect", {
          key: p.time ?? i, x: cx(i) - cw / 2, y: CH.MT + CH.PH + CH.GAP + (CH.VH - vh), width: cw, height: vh,
          className: (p.price ?? base) >= base ? "skd-k-vbar-up" : "skd-k-vbar-dn",
        });
      });

      const grid = chartYTicks(y0, y1, (v) => num(v), (v) => {
        const q = pctOf(v);
        return q === null ? "" : `${q >= 0 ? "+" : ""}${q.toFixed(2)}%`;
      });

      const hi = typeof hover === "number" && hover >= 0 && hover < n ? hover : null;
      const cur = hi === null ? (n > 0 ? pts[n - 1] : null) : pts[hi];
      const curPrice = cur && typeof cur.price === "number" ? cur.price : null;
      const pct = curPrice === null ? null : pctOf(curPrice);

      const svg = h("svg", Object.assign({
        className: "skd-k-svg", viewBox: `0 0 ${CH.W} ${CH.H}`, role: "img",
        "aria-label": `${code ?? ""} ${T("minute")}`,
      }, svgProps ?? {}),
        h("defs", null,
          h("clipPath", { id: `${areaId}u` },
            h("rect", { x: CH.ML, y: CH.MT, width: CH.PW, height: Math.max(0, baseY - CH.MT) })),
          h("clipPath", { id: `${areaId}d` },
            h("rect", { x: CH.ML, y: baseY, width: CH.PW, height: Math.max(0, CH.MT + CH.PH - baseY) }))),
        ...grid,
        ...bars,
        h("path", { d: areaD, className: "skd-k-area-up", clipPath: `url(#${areaId}u)` }),
        h("path", { d: areaD, className: "skd-k-area-dn", clipPath: `url(#${areaId}d)` }),
        h("line", { x1: CH.ML, x2: CH.ML + CH.PW, y1: baseY, y2: baseY, className: "skd-k-base" }),
        line("price", "mprice"),
        line("avg", "mavg"),
        ...(hi === null ? [] : chartCross(cx(hi), Y(cur.price), 0)),
        // 最新价打一个点：收盘后一眼看到落在哪，不用顺着线找末端
        ...(n > 0 && hi === null && typeof pts[n - 1].price === "number"
          ? [h("circle", { key: "dot", cx: cx(n - 1), cy: Y(pts[n - 1].price), r: 2.5, className: "skd-k-dot" })]
          : []));

      const legend = [
        h("span", { key: "p", className: "skd-k-ma ma5" },
          `${T("minPrice")} ${curPrice === null ? "—" : num(curPrice)}`),
        h("span", { key: "a", className: "skd-k-ma ma20" },
          `${T("minAvg")} ${cur && typeof cur.avg === "number" ? num(cur.avg) : "—"}`),
        h("span", { key: "b", className: "skd-k-ma ma10" },
          `${T("minBase")} ${mi?.prevClose === null || mi?.prevClose === undefined ? "—" : num(base)}`),
      ];

      // 横轴两个断点都在图上标出来：中午休市那 90 分钟是接在一起画的，
      // 不标的话会把上午和下午看成连续的两段
      const ticks = [["0930", T("minOpen")], ["1130", T("minNoon")], ["1300", T("minPm")], ["1500", T("minClose")]]
        .map(([hm, label]) => h("span", { key: hm, className: "skd-code" }, `${label} ${hm.slice(0, 2)}:${hm.slice(2)}`));

      const summary = pct === null
        ? `${n} 点`
        : `${n} 点 · ${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`;

      /** 把 SVG 里的横坐标换算成下标；越界返回 null，交给调用方清掉光标 */
      const pick = (vbX) => {
        if (n === 0) return null;
        const i = Math.floor((vbX - CH.ML) / bw);
        return i >= 0 && i < n ? i : null;
      };
      return { svg, legend, ticks, summary, pick, n };
    }

    /**
     * 把 K 线序列画成 SVG。抽成纯函数是为了能测：
     * 组件里那条路要等 fetch 回来才走到，自检环境的桩件不会跑 effect ——
     * 图表最容易崩的地方（空数组、单根、缺字段）就永远测不到。
     * 现在可以把真实返回的 candles 直接喂进来。
     *
     * @param {object[]} cs 每根含 open/close/high/low/volume/date
     * @param {string} [code] 仅用于 aria-label
     * @param {number|null} [hover] 光标所在的下标
     * @param {object} [svgProps] 附加到 svg 上的属性
     * @returns {{svg: object, mas: object[], ticks: number[], lastMa: Function, pick: Function, readout: object[], n: number}}
     */
    function klineChart(cs, code, hover = null, svgProps = null) {
      const nums = (k) => cs.map((c) => c[k]).filter((v) => typeof v === "number");
      // 全部字段都缺失时 Math.min(...[]) 是 Infinity，会把坐标算成 NaN——
      // 那种情况下退回到 0..1 的空坐标系，图是平的但不炸
      const lows = nums("low"), highs = nums("high");
      const lo = lows.length > 0 ? Math.min(...lows) : 0;
      const hiP = highs.length > 0 ? Math.max(...highs) : 1;
      // 上下各留 5%：不留的话最高最低会贴着边缘，看着像被裁掉
      const padP = (hiP - lo) * 0.05 || Math.max(0.01, Math.abs(hiP) * 0.01);
      const y0 = lo - padP, y1 = hiP + padP;
      const span = (y1 - y0) || 1;
      const Y = (p) => CH.MT + CH.PH - ((p - y0) / span) * CH.PH;
      const n = cs.length;
      const bw = CH.PW / Math.max(n, 1);
      const cw = Math.max(1, Math.min(bw * 0.66, 14));
      const cx = (i) => CH.ML + i * bw + bw / 2;
      const vmax = Math.max(...cs.map((c) => (typeof c.volume === "number" ? c.volume : 0)), 1);

      /** n 期均线；不足 n 根时给 null，不拿前几根硬凑一个假值 */
      const maLine = (n2) => cs.map((_, i) => {
        if (i < n2 - 1) return null;
        let s = 0;
        for (let k = i - n2 + 1; k <= i; k += 1) s += cs[k].close;
        return s / n2;
      });
      const mas = [[5, "ma5"], [10, "ma10"], [20, "ma20"]]
        .map(([n2, cls]) => ({ n: n2, cls, vals: maLine(n2) }));
      const pts = (vals) => vals
        .map((v, i) => (v === null ? null : `${cx(i).toFixed(1)},${Y(v).toFixed(1)}`))
        .filter(Boolean).join(" ");

      // 阳线（收 >= 开）用涨色，与报价的红绿口径一致
      const body = cs.map((c, i) => {
        const o = Y(c.open), cl = Y(c.close);
        const top = Math.min(o, cl);
        const hgt = Math.max(1, Math.abs(cl - o));
        const vh = Math.max(1, ((c.volume ?? 0) / vmax) * CH.VH);
        return h("g", { key: c.date ?? i, className: (c.close ?? 0) >= (c.open ?? 0) ? "skd-k-up" : "skd-k-dn" },
          h("line", { x1: cx(i), x2: cx(i), y1: Y(c.high), y2: Y(c.low), className: "skd-k-wick" }),
          h("rect", { x: cx(i) - cw / 2, y: top, width: cw, height: hgt, className: "skd-k-body" }),
          h("rect", { x: cx(i) - cw / 2, y: CH.MT + CH.PH + CH.GAP + (CH.VH - vh), width: cw, height: vh, className: "skd-k-vol" }));
      });

      const grid = chartYTicks(y0, y1, (v) => num(v));
      const hi = typeof hover === "number" && hover >= 0 && hover < n ? hover : null;
      const cur = hi === null ? (n > 0 ? cs[n - 1] : null) : cs[hi];

      const svg = h("svg", Object.assign({
        className: "skd-k-svg", viewBox: `0 0 ${CH.W} ${CH.H}`, role: "img",
        "aria-label": `${code ?? ""} ${T("kline")}`,
      }, svgProps ?? {}),
        ...grid,
        ...body,
        ...mas.map((m) => h("polyline", { key: m.cls, className: `skd-k-line ${m.cls}`, points: pts(m.vals) })),
        h("line", { x1: CH.ML, x2: CH.ML + CH.PW, y1: CH.MT + CH.PH + CH.GAP, y2: CH.MT + CH.PH + CH.GAP, className: "skd-k-sep" }),
        ...(hi === null || cur === null ? [] : chartCross(cx(hi), Y(cur.close))));

      // 光标落在哪根就报哪根；没光标时报最后一根。K 线四价 + 涨跌幅 + 量
      const ro = cur === null ? [] : [
        h("span", { key: "d", className: "skd-code" }, String(cur.date ?? "")),
        h("span", { key: "o", className: "skd-k-ma ma10" }, `${T("kOpen")} ${num(cur.open)}`),
        h("span", { key: "h", className: "skd-k-ma ma5" }, `${T("kHigh")} ${num(cur.high)}`),
        h("span", { key: "l", className: "skd-k-ma ma20" }, `${T("kLow")} ${num(cur.low)}`),
        h("span", { key: "c", className: "skd-k-ma" }, `${T("kClose")} ${num(cur.close)}`),
        h("span", { key: "p", className: `skd-num ${dir(cur.changePct)}` },
          nOr(cur.changePct) === null ? "—" : `${cur.changePct >= 0 ? "+" : ""}${num(cur.changePct)}%`),
      ];

      // 日期只标首/中/尾三个，标满会糊成一片
      const ticks = [0, Math.floor(n / 2), n - 1].filter((v, i, a) => a.indexOf(v) === i && v >= 0);
      const lastMa = (m) => (m.vals.length === 0 ? null : m.vals[m.vals.length - 1]);

      /** 把 SVG 横坐标换算成下标；越界返回 null */
      const pick = (vbX) => {
        if (n === 0) return null;
        const i = Math.floor((vbX - CH.ML) / bw);
        return i >= 0 && i < n ? i : null;
      };
      return { svg, mas, ticks, lastMa, pick, readout: ro, n };
    }

    function SearchBox({ onPick }) {
      const [q, setQ] = React.useState("");
      const [list, setList] = React.useState([]);
      const [dropUp, setDropUp] = React.useState(false);
      const boxRef = React.useRef(null);
      React.useEffect(() => {
        if (q.trim().length === 0) { setList([]); return undefined; }
        let alive = true;
        const id = setTimeout(async () => {
          try {
            const r = await api(`/search?q=${encodeURIComponent(q.trim())}`);
            if (alive) setList(r.items ?? []);
          } catch { if (alive) setList([]); }
        }, 180);
        return () => { alive = false; clearTimeout(id); };
      }, [q]);
      const open = list.length > 0;
      React.useEffect(() => {
        // 自选卡排在整页最下面（指数 / 涨跌家数 / 涨停 / 板块之后），下拉往下开 230px
        // 会直接开过视口底边被切掉一截 —— 用户反馈「有点被挡住」就是这个。
        // 所以按输入框在视口里的位置决定方向：下半屏往上开，上半屏照旧往下。
        // 量不到（自检环境里没有 window）就保持往下，与改动前行为一致，不会更糟。
        if (!open) return;
        try {
          const r = boxRef.current?.getBoundingClientRect?.();
          if (r) setDropUp(r.top > (window.innerHeight || 0) / 2);
        } catch { /* 量不到就往下开 */ }
      }, [open]);
      return h("div", { className: "skd-sr", ref: boxRef },
        h("input", {
          className: "skd-input", style: { width: "100%" }, value: q,
          placeholder: T("searchHint"), title: T("searchHint"),
          onChange: (e) => setQ(e.target.value),
        }),
        open ? h("div", { className: "skd-sr-list", "data-up": dropUp ? "1" : "0" }, ...list.map((it) => h("div", {
          key: it.code, className: "skd-sr-i",
          onClick: () => { onPick?.(it); setQ(""); setList([]); },
        },
          h("span", null, it.name),
          // 基金与股票在同一个列表里，不标出来用户分不清 510300 和 600519 是两种东西
          it.kind === "fund" ? h("span", { className: "skd-tag" }, T("fundTag")) : null,
          h("span", { className: "skd-code" }, it.code)))) : null);
    }

    /**
     * 从截图认股票。
     *
     * 为什么不做弹窗：自选卡本身就在整页最下面，弹窗还要额外处理遮罩层级和 Esc；
     * 这块面板是一次性的、用完就收，直接长在表格上方更省事，也不会盖住别的数据。
     *
     * 三个入口都给：粘贴（券商截图基本都在剪贴板里）、拖拽、点选文件。
     * 粘贴挂在 document 上，因为面板里的 div 拿不到焦点，Ctrl+V 的目标通常是 body。
     */
    function ImageImport({ onAdd, onClose, initial }) {
      const [busy, setBusy] = React.useState(false);
      const [adding, setAdding] = React.useState(false);
      const [err, setErr] = React.useState("");
      const [probe, setProbe] = React.useState(null);
      // initial 只给自检用：注入一份预置结果，免得为了断言候选列表去伪造 FileReader 与 fetch
      const [res, setRes] = React.useState(initial ?? null);
      const [pick, setPick] = React.useState(() => new Set((initial?.candidates ?? []).map((x) => x.code)));
      // 「持有」是与「要不要加」正交的一件事：截图里的持仓截图基本全是已持有的，
      // 加进自选后还要回表格逐行勾一遍，等于把省下的手工又还回去
      const [held, setHeld] = React.useState(() => new Set());
      const [done, setDone] = React.useState(null);
      const fileRef = React.useRef(null);

      // 先问一句本机能不能做中文 OCR：不同机器差的是系统语言包，
      // 不问的话用户要贴完图、等到失败，才知道这台机器做不了
      React.useEffect(() => {
        let alive = true;
        api("/ocr")
          .then((r) => { if (alive) setProbe(r?.probe ?? null); })
          .catch(() => { if (alive) setProbe(null); });
        return () => { alive = false; };
      }, []);

      /** 读一张图并交给宿主识别。图片走 dataURL，宿主侧再按 base64 解出来 */
      const readImage = (file) => {
        if (!file || busy) return;
        if (!/^image\//.test(file.type ?? "")) {
          setErr(`不是图片：${file.type || file.name || "未知类型"}`);
          return;
        }
        setErr(""); setRes(null); setDone(null); setPick(new Set()); setHeld(new Set()); setBusy(true);
        if (typeof FileReader === "undefined") {
          setBusy(false);
          setErr("这个环境读不了本地文件");
          return;
        }
        const fr = new FileReader();
        fr.onload = async () => {
          try {
            // 60 秒：上传几百 KB 再等宿主起 PowerShell 认图，用行情的 15 秒太紧
            const r = await api("/ocr", { image: String(fr.result) }, 60000);
            setRes(r);
            setPick(new Set((r?.candidates ?? []).map((x) => x.code)));
          } catch (e) {
            setErr(String(e?.message ?? e));
          } finally {
            setBusy(false);
          }
        };
        fr.onerror = () => { setBusy(false); setErr("这个文件读不出来"); };
        fr.readAsDataURL(file);
      };

      React.useEffect(() => {
        // 自检环境里的 document 是个只有几个方法的桩件，没有事件系统；
        // 不判一下，这个 effect 会在挂载时抛异常，把整块面板一起带崩
        const doc = typeof document === "undefined" ? null : document;
        if (typeof doc?.addEventListener !== "function") return undefined;
        const onPaste = (e) => {
          const items = e.clipboardData?.items ?? [];
          for (const it of items) {
            if (it.kind !== "file" || !/^image\//.test(it.type ?? "")) continue;
            const f = it.getAsFile();
            if (!f) continue;
            e.preventDefault();
            readImage(f);
            return;
          }
        };
        doc.addEventListener("paste", onPaste);
        return () => doc.removeEventListener("paste", onPaste);
        // readImage 只碰 setState（引用稳定），锁空依赖不会拿到过期闭包
      }, []);

      const cands = res?.candidates ?? [];
      const unmatched = res?.unmatched ?? [];
      const usable = probe?.ok !== false;

      const toggle = (code, on) => {
        setPick((s) => {
          const next = new Set(s);
          if (on) next.add(code); else next.delete(code);
          return next;
        });
        // 取消勾选要连持有标记一起撤掉：留着的话，一只没被选中的股票
        // 也会被写进 positions 标成持有，而它根本不在这次要加的名单里
        if (!on) setHeld((s) => {
          if (!s.has(code)) return s;
          const next = new Set(s);
          next.delete(code);
          return next;
        });
      };

      const toggleHeld = (code, on) => setHeld((s) => {
        const next = new Set(s);
        if (on) next.add(code); else next.delete(code);
        return next;
      });

      const submit = async () => {
        if (pick.size === 0 || adding) return;
        setAdding(true); setErr("");
        try {
          // 持有标记只报勾选中的那些：改了主意取消勾选的，不该在后台被标成持有
          const r = await onAdd([...pick], [...held].filter((c) => pick.has(c)));
          setDone({
            added: Number(r?.added) || 0,
            held: Number(r?.held) || 0,
          });
          setRes(null);
          setPick(new Set());
          setHeld(new Set());
        } catch (e) {
          setErr(String(e?.message ?? e));
        } finally {
          setAdding(false);
        }
      };

      /** 加完之后的说明。只报实际发生的事，不为凑一句好看的话去猜 */
      const doneText = () => {
        if (!done) return "";
        if (done.added > 0) {
          return fill(T("imgAdded"), done.added)
            + (done.held > 0 ? fill(T("imgAddedHeld"), done.held) : "");
        }
        // 一只都没新增说明这些本来就在自选里，此时唯一可能的改动就是持有标记
        return done.held > 0 ? T("imgAllPresent") : "";
      };

      const doneMsg = doneText();

      return h("div", { className: "skd-imgbox" },
        h("div", { className: "skd-imghead" },
          h("span", { className: "skd-imghint", title: T("hintFromImage") }, T("imgDrop")),
          h("button", { className: "skd-btn", type: "button", onClick: onClose }, T("imgClose"))),
        probe?.ok === false
          ? h(Msg, { text: T("imgOff"), err: true, hint: probe?.error ?? "" })
          : null,
        usable
          ? h("div", {
            className: "skd-imgdrop",
            onClick: () => fileRef.current?.click(),
            onDragOver: (e) => { e.preventDefault(); },
            onDrop: (e) => { e.preventDefault(); readImage(e.dataTransfer?.files?.[0]); },
          }, busy ? T("imgBusy") : T("imgDrop"))
          : null,
        h("input", {
          ref: fileRef, type: "file", accept: "image/png,image/jpeg,image/bmp,image/gif",
          style: { display: "none" },
          onChange: (e) => { readImage(e.target.files?.[0]); e.target.value = ""; },
        }),
        err ? h(Msg, { text: err, err: true }) : null,
        doneMsg ? h(Msg, { text: doneMsg }) : null,
        res ? (cands.length === 0
          ? h(Msg, { text: T("imgNone"), err: true, hint: (res.lines ?? []).join(" / ") })
          : h("div", { className: "skd-imglist" },
            // 一行两个勾选框，不能用外层 label 包：label 会把点击转给第一个 input，
            // 点「持有」会连带把「要不要加」也翻掉
            ...cands.map((c) => h("div", { key: c.code, className: "skd-imgrow" },
              h("label", { className: "skd-imgpick" },
                h("input", {
                  type: "checkbox", "data-pick": "1", checked: pick.has(c.code),
                  onChange: (e) => toggle(c.code, e.target.checked),
                }),
                h("span", { className: "skd-imgname" }, c.name || c.code),
                h("span", { className: "skd-code" }, c.code),
                c.kind === "fund" ? h("span", { className: "skd-tag" }, T("fundTag")) : null,
                h("span", {
                  className: "skd-tag",
                  title: c.matchedBy === "code" ? T("imgHintCode") : T("imgHintName"),
                }, c.matchedBy === "code" ? "代码" : "名称")),
              h("label", { className: "skd-imgheld", title: T("hintHeld") },
                h("input", {
                  type: "checkbox", "data-held": "1", checked: held.has(c.code),
                  onChange: (e) => toggleHeld(c.code, e.target.checked),
                }),
                h("span", null, T("held"))))))) : null,
        cands.length > 0
          ? h("div", { className: "skd-imgfoot" },
            h("span", { className: "skd-meta" },
              fill(T("imgFound"), cands.length),
              unmatched.length > 0 ? ` · ${fill(T("imgUnmatched"), unmatched.length)}` : ""),
            h("button", {
              className: "skd-btn", "data-primary": "1", type: "button",
              disabled: pick.size === 0 || adding, onClick: submit,
            }, adding ? T("imgAdding") : fill(T("imgAdd"), pick.size)))
          : null);
    }

    function Settings({ config, info, save, onMigrate, sources, at }) {
      const [draft, setDraft] = React.useState(config);
      const [saved, setSaved] = React.useState(false);
      /**
       * 客户端半边接没接进启动图。
       *
       * 这个信息只有宿主知道（/diag），而它对应的故障表现是「改了代码刷新页面没反应」——
       * 没有这块，用户只能去看控制台。挂载时取一次即可，它不会中途变化。
       */
      const [diag, setDiag] = React.useState(null);
      React.useEffect(() => {
        let alive = true;
        api("/diag").then((d) => { if (alive) setDiag(d); }).catch(() => { /* 取不到就不显示 */ });
        return () => { alive = false; };
      }, []);
      // 药丸的显示与否是浏览器本地状态，不进配置文件，所以单独一个 state
      const [pillOff, setPillOff] = React.useState(() => pillFlag.get());
      React.useEffect(() => pillFlag.subscribe(setPillOff), []);
      React.useEffect(() => setDraft(config), [config]);
      const setUi = (k, v) => setDraft((d) => ({ ...d, ui: { ...d.ui, [k]: v } }));
      const setAna = (k, v) => setDraft((d) => ({ ...d, analysis: { ...d.analysis, [k]: v } }));
      const setPill = (k, v) => setDraft((d) => ({ ...d, pill: { ...d.pill, [k]: v } }));
      // 付费档的 Key 是「只写不回显」的：草稿单独放，保存后清空
      const [ivDraft, setIvDraft] = React.useState("");
      return h("div", { className: "skd-set" },
        h("label", { className: "skd-f" }, h("span", { className: "skd-f-l" }, T("colorScheme")),
          h("select", { className: "skd-select", value: draft.ui?.colorScheme ?? "auto",
            onChange: (e) => setUi("colorScheme", e.target.value) },
            h("option", { value: "auto" }, T("auto")),
            h("option", { value: "red-up" }, T("redUp")),
            h("option", { value: "green-up" }, T("greenUp")))),
        h("label", { className: "skd-f" }, h("span", { className: "skd-f-l" }, T("density")),
          h("select", { className: "skd-select", value: draft.ui?.density ?? "comfortable",
            onChange: (e) => setUi("density", e.target.value) },
            h("option", { value: "comfortable" }, T("comfortable")),
            h("option", { value: "compact" }, T("compact")))),
        // 分析的两个口径：它们改变结论，所以必须能被看到、能被改
        h("label", { className: "skd-f" },
          h("span", { className: "skd-f-l" }, T("anaTrailMode"), h(Hint, { text: T("hintAnaTrail") })),
          h("select", { className: "skd-select", value: draft.analysis?.trailMode ?? "profit",
            onChange: (e) => setAna("trailMode", e.target.value) },
            h("option", { value: "profit" }, T("anaTrailProfit")),
            h("option", { value: "always" }, T("anaTrailAlways")))),
        h("label", { className: "skd-f" },
          h("span", { className: "skd-f-l" }, T("anaStopBase"), h(Hint, { text: T("hintAnaStop") })),
          h("select", { className: "skd-select", value: draft.analysis?.stopBase ?? "cost",
            onChange: (e) => setAna("stopBase", e.target.value) },
            h("option", { value: "cost" }, T("anaStopCost")),
            h("option", { value: "level" }, T("anaStopLevel")))),
        h("div", { className: "skd-f" }, h("span", { className: "skd-f-l" }, T("pillIndex")),
          h("select", { className: "skd-select", value: draft.pill?.indexCode ?? "sh000001",
            onChange: (e) => setPill("indexCode", e.target.value) },
            ...(info?.indexCatalog ?? []).map((c) => h("option", { key: c.code, value: c.code }, `${c.name} ${c.code}`)))),
        // 药丸那个 × 只是隐藏，这里是它唯一的回程车票
        h("label", { className: "skd-f skd-f-chk" }, h("span", { className: "skd-f-l" }, T("pillShow")),
          h("input", { type: "checkbox", "data-pill": "1",
            checked: !pillOff,
            onChange: (e) => pillFlag.set(!e.target.checked) }),
          h(Hint, { text: T("hintPillShow") })),
        // 药丸被拖到屏幕外时，这里清坐标让它回右下角 —— 除此之外没有入口能碰到它
        h("div", { className: "skd-f" },
          h("button", {
            className: "skd-btn", "data-xs": "1", type: "button", "data-pill-reset": "1",
            onClick: () => {
              try { window.localStorage.removeItem("stock-desk.pill"); } catch { /* 忽略 */ }
              window.dispatchEvent(new CustomEvent("stock-desk:pill-reset"));
            },
          }, T("pillResetPos")),
          h(Hint, { text: T("hintPillReset") })),
        /**
         * 今日投资（付费档）的 Key。
         *
         * 以前只能手改 config.json —— 用户找不到入口，就会以为「付费档坏了」。
         * 三条约束：① 输入框永远不回显明文（宿主只给 hasKey 布尔），所以它是「只写」的；
         * ② 保存走整份草稿 + 覆盖 investoday.apiKey，靠宿主那边的「空即不变」保住原有 key；
         * ③ 注册入口指向官网首页，不带邀请码 —— 邀请链接只在 README 里，且有披露。
         */
        h("div", { className: "skd-f" },
          h("span", { className: "skd-f-l" }, T("ivKey"), h(Hint, { text: T("hintIvKey") })),
          h("div", { className: "skd-iv" },
            h("span", {
              className: "skd-tag", "data-iv-key": draft.investoday?.hasKey ? "1" : "0",
            }, draft.investoday?.hasKey ? T("ivKeySet") : T("ivKeyUnset")),
            h("input", {
              className: "skd-input skd-iv-in", type: "password", "data-iv-input": "1",
              placeholder: T("ivKeyPh"), value: ivDraft, maxLength: 128,
              autoComplete: "off",
              onChange: (e) => setIvDraft(e.target.value),
            }),
            h("button", {
              className: "skd-btn", "data-xs": "1", type: "button", "data-iv-save": "1",
              disabled: !String(ivDraft ?? "").trim(),
              onClick: () => {
                save({ ...draft, investoday: { ...(draft.investoday ?? {}), apiKey: String(ivDraft).trim() } });
                setIvDraft("");
              },
            }, T("ivKeySave")),
            h("a", {
              className: "skd-link", "data-iv-reg": "1", href: IV_REG_URL,
              target: "_blank", rel: "noreferrer noopener",
            }, T("ivKeyReg")))),
        h("div", { className: "skd-f" }, h("span", { className: "skd-f-l" }, T("configPath")),
          h("code", { className: "skd-path" }, info?.store?.path ?? "—")),
        // 数据源状态：哪个源挂了、挂了几次、上次成功是什么时候
        h("div", { className: "skd-diag" },
          h("div", { className: "skd-d-gt" }, T("diagTitle"), h(Hint, { text: T("hintDiag") })),
          h("div", { className: "skd-d-r" },
            h("span", { className: "skd-d-k" }, T("diagSnapshot")),
            h("span", { className: "skd-num" }, at ? hhmmss(at) : "—")),
          ...(Array.isArray(sources) ? sources : []).map((s) => h("div", { className: "skd-d-r", key: s.name },
            h("span", { className: "skd-d-k" }, s.name),
            h("span", { className: `skd-num ${s.healthy ? "" : "skd-err"}` },
              s.healthy
                ? `${T("diagOk")}${s.failures > 0 ? ` · ${s.failures} ${T("diagFails")}` : ""}`
                : `${T("diagBad")} · ${s.failures} ${T("diagFails")}${s.retryInMs > 0 ? ` · ${Math.ceil(s.retryInMs / 1000)}${T("diagRetryUnit")}` : ""}`))),
          diag?.available
            ? h("div", { className: "skd-d-r" },
              h("span", { className: "skd-d-k" }, T("diagClient")),
              h("span", { className: "skd-num" }, diag.wired ? T("diagWired") : T("diagNotWired")))
            : null),
        h("div", { className: "skd-tools" },
          h("button", { className: "skd-btn", "data-primary": "1", type: "button",
            onClick: async () => { await save(draft); setSaved(true); setTimeout(() => setSaved(false), 1600); } },
            saved ? T("saved") : T("save")),
          h("button", { className: "skd-btn", type: "button", onClick: onMigrate }, T("migrate"))));
    }

    /**
     * 当前看的是哪个分组。
     *
     * 依次退让：叫它 id 的那组 → 自选分组（watch）→ 第一组 → null。
     * 为什么不直接 `find(...) ?? groups[0]`：分组被删掉之后 localStorage 里还留着旧 id，
     * 直接把第一组当成「你点的那个」会让标签高亮和表格内容各指一组。
     */
    function groupOf(groups, id) {
      const list = Array.isArray(groups) ? groups : [];
      return list.find((g) => g.id === id)
        ?? list.find((g) => g.id === "watch")
        ?? list[0]
        ?? null;
    }

    /** 新建分组的默认名：「分组 2」「分组 3」…，跳过已经用掉的名字 */
    function nextGroupName(groups) {
      const used = new Set((Array.isArray(groups) ? groups : []).map((g) => g.name));
      let n = 2;
      while (used.has(`分组 ${n}`)) n += 1;
      return `分组 ${n}`;
    }

    /**
     * 给某一组换个名字。
     *
     * 返回 null 表示这个名字不能用（空 / 只有空格）—— 调用方据此提示，
     * 而不是把组名改成空串：界面上会剩一个点不中的空标签。
     * 只改目标那一条，其它组原样返回（引用也不变），调用方可以据此做浅比较。
     */
    function renamedGroups(groups, id, name) {
      const nm = String(name ?? "").trim().slice(0, 16);
      if (!nm) return null;
      return (Array.isArray(groups) ? groups : []).map((g) => (g.id === id ? { ...g, name: nm } : g));
    }

    function DeskPage() {
      const { phase, data, error } = useDesk();
      const [tab, setTab] = React.useState(viewMemo.tab);
      const [meta, setMeta] = React.useState(null);
      const [msg, setMsg] = React.useState("");
      // 图片识别面板开着没有。关掉就整个卸载，免得 document 上的粘贴监听一直挂着
      const [imgOpen, setImgOpen] = React.useState(false);
      // 只存代码，不存整条报价：存整条的话轮询刷新后明细会停在旧价格上，看起来像行情卡死了
      const [sel, setSel] = React.useState(viewMemo.sel);
      /**
       * 临时拉回来的报价，给「点了不在自选里的股票」用。
       *
       * QuoteDetail 原本只在自选列表里按 code 找，找不到就渲染成空 ——
       * 而连板梯队里的股票绝大多数不在自选里，所以直接接 setSel 会点出一片空白。
       * 这里现拉一次 /quote，详情优先用它。
       *
       * 故意不用 useCallback：它要读当次渲染的 parts，锁成 [] 依赖会captured 第一帧的旧值。
       * 写成普通函数每次渲染重建，反而天然拿到最新的 parts。
       */
      const [picked, setPicked] = React.useState(null);
      /**
       * 当前看的是哪个自选分组。
       *
       * 配置里本来就允许多组（store 的 normalize 按 id 收，不限于 watch），
       * 但界面原先只渲染 watch 那一组，写进去的第二组永远看不见。
       */
      const [groupId, setGroupId] = React.useState(viewMemo.groupId ?? "watch");
      React.useEffect(() => { viewMemo.groupId = groupId; }, [groupId]);
      /**
       * 非当前自选分组的报价。
       *
       * 整页数据里只带 watch 组的行情（/dashboard 只取一组），切到别的组时
       * 这些代码没有报价可用，得现拉一次 /quote，否则整张表都是「—」。
       */
      const [extraQ, setExtraQ] = React.useState({});
      /** 删除分组的二次确认：记着哪一组正在问 */
      const [delAsk, setDelAsk] = React.useState(null);
      // 自选一屏：null 表示还没扫过；{loading:true} 表示正在扫；{rows,text} 是结果。
      // 单独放一个状态而不是塞进数据快照里：它按需触发、不跟着行情轮询刷新
      const [scr, setScr] = React.useState(null);
      const runScreen = React.useCallback(async () => {
        setScr({ loading: true });
        try {
          // 默认免费档：一次扫十几只票，每只都取付费数据会让额度悄悄跑光
          const out = await api(`/screen?limit=12`, undefined, SCREEN_TIMEOUT_MS);
          setScr({ rows: out?.rows ?? [], text: out?.text ?? "" });
        } catch (err) {
          setScr({ rows: [], text: "", error: String(err?.message ?? err) });
        }
      }, []);
      /**
       * 正在改名的分组 id 与草稿。
       *
       * 新建分组时名字是自动取的（「分组 2」这种），不能改的话用户只能删了重建 ——
       * 删组会把组里的票一起丢掉，代价比改个名字大得多。
       */
      const [renaming, setRenaming] = React.useState(null);
      const [renameDraft, setRenameDraft] = React.useState("");
      /**
       * 行尾「分析」点了哪一只。
       *
       * 只用来决定详情面板底部那块要不要默认展开；点行本身不设它，
       * 所以「随手点一只看行情」不会被一整块分析表顶下去。
       */
      const [focusAna, setFocusAna] = React.useState(viewMemo.focusAna);
      /**
       * 分析栏正在看哪只票、哪一档、第几次请求。
       *
       * seq 每次打开都 +1：NarrBlock 靠它决定要不要重新问模型 —— 换票或换档要重问，
       * 同一只票同一档重开则命中它自己的缓存。
       * 存在 viewMemo 里：从行情台切到会话再切回来，这一栏不该自己关掉。
       */
      const [anaPick, setAnaPick] = React.useState(viewMemo.anaPick ?? null);
      const anaSeqRef = React.useRef(0);
      const anaBarRef = React.useRef(null);
      /**
       * 这次「分析」点的是免费档还是付费档。
       *
       * 两个按钮共用同一个详情面板，所以档位必须跟着代码一起记下来：
       * 只记「点了哪只」的话，先点免费、再点付费，面板会拿免费的结果当付费的显示
       */
      const [anaPaid, setAnaPaid] = React.useState(viewMemo.anaPaid !== false);
      /**
       * 用户点「分析」的那一次请求：{ code, seq }。
       *
       * 用它而不是 focusAna 布尔值触发模型解读：focusAna 会被 viewMemo 带过刷新，
       * 用它当凭据等于每次打开页面都自动花一次模型调用。seq 只在真实点击时递增，
       * 并且带 code —— 只认「点的是这只」，用户随手看别的票不会顺带花模型钱。
       * 消费一次后置空，来回切换股票不会重复触发。
       */
      const narrSeqRef = React.useRef(0);
      const [narrReq, setNarrReq] = React.useState(null);
      /**
       * 打开分析栏并开始一次解读。
       *
       * 表尾那两个键与详情头上那两个键共用它：两处入口各写一遍的话，
       * 迟早有一处忘了递增 seq，表现为「点了没反应，得再点一次」。
       */
      /**
       * 打开某一票的分析：填进表格下面那一栏，并把它滚进视野。
       *
       * 为什么还要滚：栏在自选表下面，表格长了（十几行加合计）它就落在屏幕外，
       * 点了「分析」却什么都没发生，看起来像没反应。
       */
      const openAnalysis = (code, paid) => {
        if (!code) return;
        // 刻意不动 setSel：那一项决定的是「右侧详情卡显示哪一只」与「表格高亮哪一行」。
        // 分析栏里换个票就顺手把详情卡弹出来，等于用户在下拉框里选一下就多开了一块面板
        // （用户报的就是这个：他只想要分析，结果详情自己打开了）。
        // 想让详情跟着走，就点表格里那一行 —— 那是两个不同的动作
        anaSeqRef.current += 1;
        const next = { code, paid: paid !== false, seq: anaSeqRef.current };
        setAnaPick(next);
        viewMemo.anaPick = next;
        requestAnimationFrame(() => {
          try { anaBarRef.current?.scrollIntoView?.({ block: "start", behavior: "smooth" }); } catch { /* 老浏览器不支持就只填不滚 */ }
        });
      };
      // 指数条里展开了哪一只。指数不写进自选，所以它跟 sel/picked 是两条独立的展开路径
      const [idxPeek, setIdxPeek] = React.useState(viewMemo.idxPeek);
      const pickAny = async (code) => {
        if (!code) return;
        setSel(code);
        setPicked(null);
        // parts 在本函数下方才声明，但 pickAny 只在点击时执行，那时早就赋好值了
        if ((parts.watchlist?.items ?? []).some((x) => x.code === code)) return;
        try {
          const r = await api(`/quote?codes=${encodeURIComponent(code)}`);
          const q = (r?.items ?? [])[0] ?? null;
          setPicked(q);
          // 服务端会把裸 6 位归一化成 sz300911，sel 跟着用它，
          // 否则「点板块里的一只票」和「自选表里的代码」对不上，详情会找不到。
          if (q?.code) setSel(q.code);
        } catch { setPicked(null); /* 拉不到就退回空详情，不弹错 */ }
      };

      React.useEffect(() => {
        // 配置本身跟着 dashboard 一起来（宿主 handleDashboard 会附上 config），
        // 这里只单独取一次「配置存在哪、代码池多大」这类元信息，它几乎不变。
        api("/state").then(setMeta).catch(() => setMeta(null));
      }, []);

      // 顺序不能反。原先是 data?.config ?? meta?.config —— 但 save() 更新的是 meta.config，
      // 而 data 是轮询回来的快照（盘后 60 秒一轮），于是点「移除」后界面纹丝不动，
      // 看起来像没生效，其实早已落盘（实测 POST /config 立刻返回新列表、重新 GET 也是新的）。
      // meta.config 既来自 /state 也来自保存响应，永远是较新的那一份。
      const cur = meta?.config ?? data?.config ?? null;

      /**
       * 迁移旧插件的自选。
       *
       * 旧键里存的是旧插件自己的结构，宿主 normalizeConfig 认这个形状；
       * 解析失败就当没有 —— 一个坏掉的旧键不该把整页搞崩。
       */
      const migrate = React.useCallback(async () => { setMsg(await migrateLegacy()); }, []);

      React.useEffect(() => {
        let raw = null;
        try { raw = window.localStorage.getItem(LEGACY_KEY); } catch { raw = null; }
        // 只在首次进页面时自动跑一次，之后由设置页的按钮手动触发
        if (raw) migrate();
      }, []);

      const save = async (next) => {
        const r = await api("/config", { config: next });
        // 宿主回的是 {config, notes, store}，不是整份 state，所以只覆盖这几段
        setMeta((s) => ({ ...(s ?? {}), config: r.config, store: r.store }));
      };

      /**
       * 改配置的一个片段并保存。
       *
       * 持仓/监控的输入框失焦时走这里。失败要把原因显示出来 ——
       * 静默失败的话用户以为改好了，下次刷新又变回去。
       */
      const patchConfig = async (patch) => {
        if (!cur) return;
        try { await save({ ...cur, ...patch }); }
        catch (err) { setMsg(String(err?.message ?? err)); }
      };

      /** 当前选中的分组；配置被改坏时退化成第一组，不让整块自选凭空消失 */
      const watchGroup = groupOf(cur?.groups, groupId);
      /**
       * 「全部」这一组的内容：所有分组里出现过的票，去重保序。
       *
       * 为什么算而不是存：存一份就得在每次增删时同步四个地方（本组、其他组、药丸、持仓合计），
       * 漏一处就会出现「这票在分组 2 里、全部里却没有」。算出来的永远一致。
       *
       * @param {Array<{items?: string[]}>} groups 分组
       * @returns {string[]} 去重后的代码
       */
      const unionCodes = (groups) => {
        const seen = new Set();
        const out = [];
        for (const g of groups ?? []) {
          for (const code of g?.items ?? []) {
            if (seen.has(code)) continue;
            seen.add(code);
            out.push(code);
          }
        }
        return out;
      };
      /** 某一组在界面上该显示哪些票：全部是汇总，其他组就是自己那份 */
      const itemsOf = (g) => (g?.id === "watch" ? unionCodes(cur?.groups) : (g?.items ?? []));
      const withGroup = (fn) => {
        if (!cur || !watchGroup) return null;
        const groups = cur.groups.map((g) => (g.id === watchGroup.id ? { ...g, items: fn(g.items ?? []) } : g));
        return { ...cur, groups };
      };
      const addCode = async (it) => {
        if (!watchGroup || itemsOf(watchGroup).includes(it.code)) return;
        const next = withGroup((items) => [...items, it.code]);
        if (next) await save(next);
      };
      /**
       * 一次加入多只（图片识别出来的候选）。
       *
       * 必须一次 POST 全部写进去：patchConfig 走的是整份配置覆盖，
       * 逐只保存会互相把对方冲掉，最后只剩最后一只。
       *
       * @param {string[]} codes 要加入自选的代码
       * @param {string[]} [heldCodes] 其中要同时标成「持有」的代码
       * @returns {Promise<{added: number, held: number}>} 新增只数与新增的持有标记数
       */
      const addCodes = async (codes, heldCodes = []) => {
        if (!watchGroup) return { added: 0, held: 0 };
        const have = new Set(itemsOf(watchGroup));
        const add = (codes ?? []).filter((c) => c && !have.has(c));
        const markHeld = (heldCodes ?? []).filter(Boolean);
        if (add.length === 0 && markHeld.length === 0) return { added: 0, held: 0 };
        let next = withGroup((items) => [...items, ...add]);
        if (!next) return { added: 0, held: 0 };
        // 持有标记与自选名单是两件事，必须并进同一份配置一起提交
        if (markHeld.length > 0) next = { ...next, positions: withHeld(next.positions, markHeld) };
        await save(next);
        return { added: add.length, held: markHeld.length };
      };
      const removeCode = async (code) => {
        // 在「全部」里删一只，等于从所有分组里删掉它：汇总视图里只删「汇总」这一层，
        // 会让用户以为删掉了、切回分组还在。其他组里删就只删那一组。
        const next = watchGroup?.id === "watch"
          ? { ...cur, groups: (cur?.groups ?? []).map((g) => ({ ...g, items: (g.items ?? []).filter((x) => x !== code) })) }
          : withGroup((items) => items.filter((x) => x !== code));
        if (!next) { setMsg(`${T("remove")}：${T("unavailable")}`); return; }
        try {
          await save(next);
        } catch (err) {
          // 存不上必须说出来。原先这里没有 catch，POST 失败会被静默吞掉，
          // 表现和「按钮坏了」一模一样 —— 用户没法区分是没生效还是没保存。
          setMsg(`${T("remove")}：${T("unavailable")} ${err?.message ?? err}`);
        }
      };

      /**
       * 新建一个空分组并切过去。
       *
       * 名字自动取「分组 2」「分组 3」…，不弹输入框：这个环境下 prompt 未必可用，
       * 而且用户要的多半是先有个地方装，名字回头再说。
       */
      const addGroup = async () => {
        if (!cur) { setMsg(`${T("newGroup")}：${T("unavailable")}`); return; }
        const name = nextGroupName(cur.groups);
        const id = `g${Date.now().toString(36)}`;
        try {
          await save({ ...cur, groups: [...cur.groups, { id, name, items: [] }] });
          setGroupId(id);
        } catch (err) { setMsg(`${T("newGroup")}：${T("unavailable")} ${err?.message ?? err}`); }
      };
      /**
       * 改分组名。
       *
       * 只改显示名，id 不动：id 是药丸、持仓合计与 agent 工具定位分组的依据，
       * 跟着名字一起变会让这些引用全部失效。
       */
      const renameGroup = async (id, raw) => {
        if (!cur) { setMsg(`${T("renameGroup")}：${T("unavailable")}`); return; }
        const groups = renamedGroups(cur.groups, id, raw);
        if (!groups) { setMsg(T("renameEmpty")); return; }
        try {
          await save({ ...cur, groups });
          setRenaming(null);
        } catch (err) { setMsg(`${T("renameGroup")}：${T("unavailable")} ${err?.message ?? err}`); }
      };

      /**
       * 删除分组（两次点击确认）。
       *
       * 只删「哪几只票放在这一组」这件事：positions / alerts 是全局的，
       * 删组不会把成本、份额、提醒一起带走，所以这里不需要像清仓那样警告数据丢失。
       */
      const delGroup = async (id) => {
        if (!cur) return;
        const target = cur.groups.find((g) => g.id === id);
        if (!target || target.id === "watch") { setMsg(T("delGroupWatch")); return; }
        try {
          await save({ ...cur, groups: cur.groups.filter((g) => g.id !== id) });
          setGroupId("watch");
        } catch (err) { setMsg(`${T("delGroup")}：${T("unavailable")} ${err?.message ?? err}`); }
      };

      /**
       * 已清仓：把这只票的持仓与提醒一起清空，但把它留在自选里。
       *
       * 为什么不复用「移除」：移除会把代码从自选名单里删掉 —— 清仓之后通常还想盯着它。
       * 为什么连低价/高价提醒一起清：那两条提醒是按持仓设的，仓都没了还弹提醒只会吓人。
       * 成本、份额、今日盈亏、持仓盈亏都挂在 positions[code] 上，删掉这一条就全没了。
       */
      const clearPosition = async (code) => {
        if (!cur) { setMsg(`${T("clearPos")}：${T("unavailable")}`); return; }
        const positions = { ...(cur.positions ?? {}) };
        const alerts = { ...(cur.alerts ?? {}) };
        delete positions[code];
        delete alerts[code];
        try {
          await save({ ...cur, positions, alerts });
        } catch (err) {
          setMsg(`${T("clearPos")}：${T("unavailable")} ${err?.message ?? err}`);
        }
      };

      const session = data?.session;
      const parts = data?.parts ?? {};
      /**
       * 自选表显示哪几只，以配置为准，不以轮询快照为准。
       *
       * 原先 list 直接取 parts.watchlist.items —— 那是 60 秒前的快照（盘后 60 秒一轮）。
       * 点「移除」后配置立刻就变了，表格却要等下一轮轮询才变，看起来就是「点了没反应」。
       * 上一轮我只改了 cur 的读取顺序，但表格根本不吃 cur，所以等于没修。
       *
       * 现在的分工：配置说了算「有哪几只」，快照只负责「数字是多少」。
       * 刚加进来还没轮询到的股票，先用代码占位，下一轮快照到了自然补上。
       */
      const quoteOf = new Map((parts.watchlist?.items ?? []).map((q) => [q.code, q]));
      /**
       * 切到非 watch 分组时补拉这些代码的报价。
       *
       * 依赖写成两个字符串而不是数组本身：parts 每 10 秒换一个新对象，
       * 用对象当依赖会变成每轮都请求一次。
       */
      const shownCodes = itemsOf(watchGroup).join(",");
      const listedCodes = (parts.watchlist?.items ?? []).map((q) => q.code).join(",");
      React.useEffect(() => {
        const need = itemsOf(watchGroup).filter((c) => !listedCodes.split(",").includes(c));
        if (need.length === 0) return undefined;
        let alive = true;
        api(`/quote?codes=${encodeURIComponent(need.join(","))}`)
          .then((r) => {
            if (!alive) return;
            const add = {};
            for (const q of r?.items ?? []) add[q.code] = q;
            if (Object.keys(add).length > 0) setExtraQ((m) => ({ ...m, ...add }));
          })
          .catch(() => { /* 拿不到就按代码占位，下一轮再试 */ });
        return () => { alive = false; };
      }, [shownCodes, listedCodes]);
      for (const [code, q] of Object.entries(extraQ)) if (!quoteOf.has(code)) quoteOf.set(code, q);
      const watchRows = itemsOf(watchGroup).map((code) => quoteOf.get(code) ?? { code, name: code });
      // 当前选中的那条报价。优先用刚拉回来的临时报价（点了不在自选里的股票），
      // 否则在 watchRows 里找 —— 注意不是 parts.watchlist，刚移除的那只在快照里还在。
      // 必须放在 watchRows 之后：放在前面会踩 TDZ（Cannot access before initialization），
      // 而且这种错误只在整页真的渲染时才炸，纯函数自检发现不了。
      const selQ = (picked?.code === sel ? picked : null) ?? watchRows.find((x) => x.code === sel) ?? null;

      /**
       * 离开/回来时把「看到哪儿」接上。
       *
       * 滚动位置只能在 onScroll 里实时写：`.skd-page` 自己就是滚动容器（CSS `overflow-y:auto`），
       * 等卸载时再读已经晚了，元素没了。
       *
       * 还原要连试几帧：内容（自选表、详情、K 线）是一段段异步长出来的，
       * 挂载第一帧页面还很短，scrollTop 设了也留不住 —— 只设一次的话表现就是「回来还是顶部」。
       */
      const rootRef = React.useRef(null);
      const wantScroll = React.useRef(viewMemo.scrollTop);
      React.useEffect(() => {
        viewMemo.tab = tab;
        viewMemo.sel = sel;
        viewMemo.focusAna = focusAna;
        viewMemo.anaPaid = anaPaid;
        viewMemo.idxPeek = idxPeek;
      }, [tab, sel, focusAna, anaPaid, idxPeek]);

      React.useEffect(() => {
        const el = rootRef.current;
        if (!el || !wantScroll.current) return undefined;
        let n = 0;
        let raf = 0;
        const tick = () => {
          if (!el.isConnected) return;
          el.scrollTop = wantScroll.current;
          // 12 帧 ≈ 200ms；撑不到那么高就停在当前能滚到的最远处，不再空转
          if (++n < 12 && Math.abs(el.scrollTop - wantScroll.current) > 1) raf = requestAnimationFrame(tick);
        };
        tick();
        return () => cancelAnimationFrame(raf);
      }, []);

      /**
       * 还原「离开时点开的是哪一只」。
       *
       * sel 按代码存在模块里，但 picked（不在自选里的票的临时报价）故意不存 ——
       * 存下来就是一份冻结的旧价格，轮询永远更新不到它。所以这里按代码重取一次。
       */
      React.useEffect(() => {
        if (!sel || picked) return undefined;
        const codes = itemsOf(watchGroup);
        if (!codes.length) return undefined;      // 自选还没回来，此刻判断不了在不在里面
        if (codes.includes(sel)) return undefined; // 在自选里，watchRows 自己会找到它
        let alive = true;
        api(`/quote?codes=${encodeURIComponent(sel)}`)
          .then((r) => { if (alive) setPicked((r?.items ?? [])[0] ?? null); })
          .catch(() => { /* 拉不到就留空详情，与 pickAny 的失败处理保持一致，不弹错 */ });
        return () => { alive = false; };
      }, [sel, picked, itemsOf(watchGroup).length]);

      // 电脑通知的权限状态。浏览器不支持时同步降级成 unsupported，按钮据此禁用并说明原因。
      /**
       * 逐行编辑状态。
       *
       * editCode = null 表示整表只读（输入框根本不存在，杜绝误触）；非 null 表示
       * 只有这一行变成输入框，改的是 editDraft —— 里面**只装这一行**。
       *
       * 为什么要拆成两个状态：草稿只含当前行，点「保存」时按行合并回整份配置，
       * 别的行即便在编辑期间被轮询刷新过也不会被这份草稿覆盖。
       *
       * 为什么不让输入框直接改 config：那样每敲一个字符就打一次保存接口，
       * 而且轮询回来会把正在编辑的值冲掉。
       */
      const [editCode, setEditCode] = React.useState(null);
      const [editDraft, setEditDraft] = React.useState(null);
      /** 进入某一行的编辑态：草稿只拷这一行的持仓与监控，别的行不参与 */
      const beginEdit = (code) => {
        setEditDraft(rowEditDraft(cur, code));
        setEditCode(code);
      };
      /** 保存这一行：按行并回整份配置再提交，队列里别的行原样不动 */
      const saveEdit = async (code) => {
        const target = code ?? editCode;
        if (!target) return;
        await patchConfig(mergeEditDraft(cur, target, editDraft));
        setEditCode(null);
        setEditDraft(null);
      };
      const cancelEdit = () => { setEditCode(null); setEditDraft(null); };
      /**
       * 保存某一行的提醒。
       *
       * 只写 alerts 这一个键：只改提醒不该顺手把成本、份额也提交一遍 ——
       * 那会让「保存提醒」变成一次持仓写入，改错一个数就影响盈亏。
       *
       * 面板被清空时把这个 code 整个删掉，而不是留一个 {}：留空对象会让
       * 「有没有设过提醒」这件事变得判断不出来（行尾按钮上的个数也会错）。
       *
       * @param {string} code
       * @param {object} alerts 只有 low / high / pctDown / pctUp / back
       */
      const saveAlerts = async (code, alerts) => {
        if (!code) return;
        const next = { ...(cur?.alerts ?? {}) };
        if (alerts && Object.keys(alerts).length > 0) next[code] = alerts;
        else delete next[code];
        await patchConfig({ ...cur, alerts: next });
      };
      // 每秒跳动一次，用来把「距下次刷新还有几秒」算出来。
      // 不用 setInterval 去改数据，只改一个时间戳 —— 重渲染代价很小。
      const [nowMs, setNowMs] = React.useState(() => Date.now());
      React.useEffect(() => {
        const id = setInterval(() => setNowMs(Date.now()), 1000);
        return () => clearInterval(id);
      }, []);
      // 客户端自己记「这一批数据是几点到的」，不用服务器的 at，
      // 免得两边时钟有偏差时倒计时一开始就是负数
      const [lastAt, setLastAt] = React.useState(0);
      const dataAt = data?.at;
      React.useEffect(() => { if (dataAt) setLastAt(Date.now()); }, [dataAt]);

      const [notifyPerm, setNotifyPerm] = React.useState(() => {
        // 某些上下文（非安全来源、被策略限制的 iframe）里，光是读 Notification.permission
        // 就会抛 SecurityError。它跑在 useState 的初始化函数里，一抛整个组件就没了 ——
        // 表现是「整个行情台一片黑」，而且没有任何提示。所以这里必须包起来。
        try {
          if (typeof Notification === "undefined") return "unsupported";
          return Notification.permission;
        } catch { return "unsupported"; }
      });
      const enableNotify = async () => {
        try {
          if (typeof Notification === "undefined") { setNotifyPerm("unsupported"); return; }
          setNotifyPerm(await Notification.requestPermission());
        } catch { setNotifyPerm("denied"); }
      };

      /**
       * 价格监控的判定搬到了模块层（alertWatch）。
       *
       * 为什么不在这一页里做：这一页只有「行情台」被打开时才挂载，关了就不判定 ——
       * 用户看到的现象是「提醒只有进入行情台才提醒」。判定搬走后，这里只负责
       * 让判定器活着（药丸也会挂同一下 hook，所以面板关着也在判定）。
       */
      useAlertWatch();
      const scheme = cur?.ui?.colorScheme ?? "auto";
      const density = cur?.ui?.density ?? "comfortable";

      return h("div", {
        className: "skd-root skd-page",
        ref: rootRef,
        onScroll: (e) => { viewMemo.scrollTop = e.currentTarget.scrollTop; },
        "data-scheme": scheme === "auto" ? "" : scheme,
        "data-density": density,
      },
      h("header", { className: "skd-head" },
        h("h1", { className: "skd-h1" }, T("title")),
        h("span", { className: "skd-meta" },
          session ? T(SESSION_LABEL[session.id] ?? "trading") : "",
          data?.at ? ` · ${T("snapshot")} ${hhmmss(data.at)}` : "",
          phase === "stale" ? ` · ${T("stale")}` : ""),
        error ? h("span", { className: "skd-meta skd-err" }, error) : null,
        msg ? h("span", { className: "skd-meta" }, msg) : null),

      h("div", { className: "skd-tabs" },
        h("button", { className: "skd-tab", "data-on": tab === "board" ? "1" : "0", type: "button",
          onClick: () => setTab("board") }, T("title")),
        h("button", { className: "skd-tab", "data-on": tab === "set" ? "1" : "0", type: "button",
          onClick: () => setTab("set") }, T("settings"))),

      tab === "set"
        ? h(Card, { title: T("settings") },
          cur ? h(Settings, {
            config: cur,
            info: { store: meta?.store, universe: meta?.universe, indexCatalog: data?.indexCatalog },
            sources: data?.sources,
            at: data?.at,
            save,
            onMigrate: migrate,
          }) : h(Msg, { text: T("loading") }))
        : h(React.Fragment, null,
          // 大盘指数与涨跌家数并排一行：左边指数（要宽度铺 6 个格子），
          // 右边涨跌家数和成交额（本来就矮，给个窄列就够）。
          // 点开某个指数的明细时整行切成单列（data-peek="1"），
          // 否则 K 线挤在左半边只剩一半宽，还不如让它占满。
          h("div", { className: "skd-row2", "data-peek": idxPeek ? "1" : "0" },
            h(Card, { title: T("indices") },
              h(IndexStrip, {
                catalog: data?.indexCatalog, quotes: parts.indices?.items,
                onPick: setIdxPeek, active: idxPeek,
              }),
              // 点哪个指数就在指数条下面展开它的明细与 K 线
              idxPeek ? h("div", { className: "skd-peek" }, h(StockPeek, {
                code: idxPeek, onClose: () => setIdxPeek(null),
              })) : null),
            h(Card, { title: T("breadth") }, h(BreadthBar, { breadth: parts.breadth }))),
          h(Card, { title: T("limitUp") }, h(LimitGrid, {
            overview: parts.overview, ladder: parts.ladder, pools: parts.limitPools, onPick: pickAny,
          })),
          h(Card, { title: T("sectors") },
            h(BoardGrid, { rank: parts.boardRank, onPick: pickAny })),
          h(Card, {
            title: T("watchlist"),
            // 搜索 + 刷新间隔 + 通知 + 编辑开关，都挂在这一张卡上
            extra: h("div", { className: "skd-tools" },
              // 倒计时、刷新间隔、通知状态讲的是同一件事（这张表多久刷一次、刷了没有），
              // 裹进一个不换行的组：卡头空间不够时整组挪到下一行，而不是把倒计时挤走。
              h("div", { className: "skd-toolgroup" },
                h(RefreshMeter, {
                  remainSec: nextRefreshSec(lastAt, cur?.ui?.pollSec, nowMs),
                  updatedAt: clockText(data?.at),
                }),
                h(MonitorBar, {
                  pollSec: cur?.ui?.pollSec ?? 10,
                  onPoll: (n) => patchConfig({ ui: { ...(cur?.ui ?? {}), pollSec: n } }),
                  notify: notifyPerm,
                  onEnableNotify: enableNotify,
                })),
              h("button", {
                className: "skd-btn", "data-xs": "1", type: "button",
                "data-screen": "1", title: T("scrHint"),
                onClick: runScreen,
              }, scr?.loading ? T("scrLoading") : T("scrBtn")),
              h(SearchBox, { onPick: addCode }),
              // 图片入口排在搜索框右边：两者都是「往自选里加东西」，
              // 手打的路径在前、贴图的路径在后，符合「先试最简单的」的使用顺序
              h("button", {
                className: "skd-btn", type: "button", title: T("hintFromImage"),
                "data-on": imgOpen ? "1" : "0",
                // 自检要能在一堆带 data-on 的按钮里唯一定位到它，好断言它排在搜索框之后
                "data-img": "1",
                onClick: () => setImgOpen((v) => !v),
              }, T("fromImage"))),
          },
            imgOpen ? h(ImageImport, { onAdd: addCodes, onClose: () => setImgOpen(false) }) : null,
            // 分组切换：配置本来就允许多组，这里把「看哪一组」和「增删组」露出来。
            // 只有一组时也画这一条，否则「新建分组」永远没有入口
            h("div", { className: "skd-gtabs" },
              ...(cur?.groups ?? []).map((g) => (renaming === g.id
                // 改名用输入框替掉标签本身：位置不变，眼睛不用去别处找
                ? h("input", {
                  key: g.id, className: "skd-gtab skd-gtab-in", type: "text",
                  value: renameDraft, autoFocus: true, maxLength: 16,
                  "data-rename": g.id, title: T("hintRename"),
                  onChange: (e) => setRenameDraft(e.target.value),
                  onKeyDown: (e) => {
                    if (e.key === "Enter") renameGroup(g.id, renameDraft);
                    // Esc 放弃：输入框里改错字不该顺手把组名存下去
                    else if (e.key === "Escape") setRenaming(null);
                  },
                  onBlur: () => setRenaming(null),
                })
                : h("button", {
                  key: g.id, className: "skd-gtab", type: "button",
                  "data-on": g.id === watchGroup?.id ? "1" : "0", "data-group": g.id,
                  "data-locked": g.id === "watch" ? "1" : "0",
                  title: g.id === "watch"
                    ? `${g.name} · ${unionCodes(cur?.groups).length} ${T("pillUnit")}（${T("watchLocked")}）`
                    : `${g.name} · ${(g.items ?? []).length} ${T("pillUnit")}（${T("hintDblRename")}）`,
                  onClick: () => { setGroupId(g.id); setDelAsk(null); },
                  // 双击标签就改名：和文件夹重命名一个习惯，比先选中再找按钮快。
                  // 「全部」是汇总视图，名字由配置层固定，双击不进入编辑态。
                  onDoubleClick: () => {
                    if (g.id === "watch") { setMsg(T("watchLocked")); return; }
                    setRenaming(g.id); setRenameDraft(g.name);
                  },
                }, `${g.name} ${g.id === "watch" ? unionCodes(cur?.groups).length : (g.items ?? []).length}`))),
              h("button", {
                className: "skd-btn", "data-xs": "1", type: "button", "data-newgroup": "1",
                title: T("hintNewGroup"), onClick: addGroup,
              }, T("newGroup")),
              // 改名不单独给按钮：双击标签就进编辑态。名字不常改，
              // 常驻一个「改名」键只会把「新建 / 删除」挤远，还容易被误点
              // 自选分组不给删：药丸、持仓合计、agent 工具都按这个 id 找它
              watchGroup && watchGroup.id !== "watch"
                ? h("button", {
                  className: "skd-btn", "data-xs": "1", type: "button",
                  "data-delgroup": watchGroup.id, "data-asking": delAsk === watchGroup.id ? "1" : "0",
                  title: T("hintDelGroup"),
                  onClick: () => {
                    if (delAsk === watchGroup.id) { setDelAsk(null); delGroup(watchGroup.id); }
                    else setDelAsk(watchGroup.id);
                  },
                }, delAsk === watchGroup.id ? T("delGroupConfirm") : T("delGroup"))
                : null),
            // 自选一屏的结果：按「今天该看谁」排过序，点一行就直接打开那只票的分析。
            // 列表本身是模块级的纯函数（screenList），取数与状态留在这里
            scr ? screenList({
              rows: scr.rows, text: scr.text, error: scr.error, loading: scr.loading,
              // 扫一眼是 0 额度的免费扫描：从它钻进去也先看免费档。
              // 原来这里传的是默认值（付费档），点一行先撞一张「扣 N 次额度」的确认条，
              // 用户看到的就是「点了只有明细、没有分析」
              onPick: (code) => openAnalysis(code, false),
            }) : null,
            // 自选表与详情也改成左右分栏：以前点一行，详情在表格下方长出来，
            // 看完 K 线还要滚回来点下一只。这里和板块/涨停下钻用的是同一个 SplitView。
            h("div", { className: "skd-drill-body", style: { paddingTop: 0 } },
              splitView(selQ ? h(QuoteDetail, {
                q: selQ,
                onClose: () => { setSel(null); setPicked(null); setFocusAna(null); },
              }) : null, [
                // 编辑态 / 没填过持仓时各给一句提示，放在表格上方
                editCode
                  ? h("div", { className: "skd-meta skd-hold-hint" }, T("holdingsEditing"))
                  : (Object.keys(cur?.positions ?? {}).length === 0 && Object.keys(cur?.alerts ?? {}).length === 0
                    ? h("div", { className: "skd-meta skd-hold-hint" }, T("holdingsHint")) : null),
                h(QuoteTable, {
                  list: watchRows, watch: true, onRemove: removeCode,
                  // 点另一只票就把分析栏收掉：留着的话它显示的还是上一只票的结论
                  onPick: (code) => { setSel(code); setFocusAna((f) => (f === code ? f : null)); },
                  onClearPos: clearPosition,
                  config: cur, editingCode: editCode, draft: editDraft,
                  onChange: (kind, code, field, raw) =>
                    setEditDraft((d) => applyDraftEdit(d, kind, code, field, raw)),
                  onEdit: beginEdit, onSave: saveEdit, onCancel: cancelEdit,
                  onAlertSave: saveAlerts,
                }),
              ]))),
          // 分析栏：表格下面独立一栏，自己选票、自己选档位。
          // 为什么不在行尾放按钮：一屏只有一条分析，按钮挂在每一行会让人以为
          // 点过的那几只各有一份结论；而且那一栏本来就要能换票看
          h("div", { className: "skd-ana-bar-wrap", ref: anaBarRef },
            AnaBar({
              items: (parts.watchlist?.items ?? []),
              sel: anaPick,
              paid: anaPick?.paid ?? false,
              seq: anaPick?.seq ?? 0,
              onSel: (code) => { if (code) openAnalysis(code, anaPick?.paid ?? false); },
              onPaid: (p) => setAnaPick((v) => (v ? { ...v, paid: p } : v)),
              onClose: () => { setAnaPick(null); viewMemo.anaPick = null; },
            })),
          h(SourceBar, { sources: data?.sources })));
    }

    /**
     * 崩溃兜底。
     *
     * 为什么必须有：插件面板里任何一个组件抛错，React 会把整棵子树卸载掉 ——
     * 用户看到的是「整个行情台一片黑，啥也看不到」，既不能自愈，也没法告诉我哪里坏了。
     * 包一层之后至少能把错误信息显示出来，下一轮就有线索可查。
     *
     * 用 class 而不是函数组件：错误边界只能靠 getDerivedStateFromError 实现，没有 hook 版本。
     */
    /**
     * 局部错误边界：只包住一块界面，崩了不扩散。
     *
     * 为什么需要它：行情台是主体，分析块是后加的附件。附件出问题把整个行情台拖垮，
     * 用户就没法看盘了 —— 而且从「整页崩」这个现象上，根本分不清是主体还是附件挂的。
     * 包成两块之后，崩在哪一块，界面上就显示在哪一块。
     */
    class BlockBoundary extends React.Component {
      constructor(props) { super(props); this.state = { err: null, stack: "" }; }
      static getDerivedStateFromError(err) { return { err }; }
      componentDidCatch(err, info) {
        const stack = String(info?.componentStack ?? "").trim();
        this.setState({ stack });
        try { console.error(`[dsh-stock-desk] ${this.props.label ?? ""} 渲染出错`, err, info); } catch { /* 忽略 */ }
      }
      render() {
        if (this.state.err) {
          const head = this.state.stack
            ? this.state.stack.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 6).join(" → ")
            : "";
          return h("div", { className: "skd-ana skd-block-err" },
            h("div", { className: "skd-ana-hd" }, h("span", { className: "skd-ana-t" }, `${this.props.label ?? ""}${T("blockCrash")}`)),
            h("div", { className: "skd-meta" }, String(this.state.err?.message ?? this.state.err)),
            head ? h("div", { className: "skd-meta" }, `${T("crashWhere")}${head}`) : null);
        }
        return this.props.children;
      }
    }

    class DeskBoundary extends React.Component {
      constructor(props) { super(props); this.state = { err: null, stack: "" }; }
      static getDerivedStateFromError(err) { return { err }; }
      /**
       * 为什么要把 componentStack 留下来：
       *
       * React 的报错在生产包里只有一行「Minified React error #310」，光凭它无法定位 ——
       * 而 componentStack 不受压缩影响，会写清「出错的是哪一层组件」。以前只显示 message，
       * 等于把唯一的线索丢了，只能靠猜。这里留前 6 层并同时打 console。
       */
      componentDidCatch(err, info) {
        const stack = String(info?.componentStack ?? "").trim();
        this.setState({ stack });
        try { console.error("[dsh-stock-desk] 渲染出错", err, info); } catch { /* 控制台不可用就算了 */ }
      }
      render() {
        if (this.state.err) {
          const head = this.state.stack
            ? this.state.stack.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 6).join(" → ")
            : "";
          return h("div", { className: "skd-root skd-page" },
            h(Msg, {
              text: `${T("crashTitle")}：${String(this.state.err?.message ?? this.state.err)}`,
              err: true,
              hint: head ? `${T("crashHint")}\n${T("crashWhere")}${head}` : T("crashHint"),
            }));
        }
        return this.props.children;
      }
    }

    /** 面板入口：包一层错误边界，任何渲染异常都不会变成黑屏 */
    function DeskSafe(props) {
      return h(DeskBoundary, null, h(DeskPage, props));
    }

    function DeskButton({ active }) {
      useDesk();
      return h("button", { className: "skd-s-btn", "data-on": active ? "1" : "0", type: "button" },
        h("svg", { className: "skd-s-ico", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
          strokeWidth: "1.7", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true" },
          h("path", { d: "M2.6 20.4h18.8" }),
          h("path", { d: "M6.8 16.2v-5" }), h("rect", { x: "5", y: "11.2", width: "3.6", height: "3.4", rx: "0.8" }),
          h("path", { d: "M12 14.6V6.2" }), h("rect", { x: "10.2", y: "6.2", width: "3.6", height: "4.6", rx: "0.8" }),
          h("path", { d: "M17.2 11.4V3.6" }), h("rect", { x: "15.4", y: "3.6", width: "3.6", height: "5.4", rx: "0.8" })),
        h("span", null, T("title")));
    }

    /** 按下到抬起在这两个阈值内才算「点击」，否则算拖动。手指一抖就既挪了位置又弹出面板，很难用 */
    const PILL_CLICK_MS = 450;
    const PILL_CLICK_PX = 6;
    /** 横向滑动换指数的最小位移：太小会把「想点一下」误判成换指数 */
    const PILL_SWIPE_PX = 32;
    /** 药丸展开后最多列多少只未持有的自选：再多会把面板顶出屏幕 */
    const PILL_WATCH_MAX = 12;

    /**
     * 这一次按下+抬起是「点击」还是「拖动」。
     *
     * 抽成纯函数是因为它决定药丸的两个核心手势，而 pointer 事件在自检里最难合成；
     * 一旦阈值写错（比如只看时间不看位移），拖动结束时会顺带弹出面板，
     * 而这种错只有在真机上手拖时才看得见。
     *
     * @param {{x:number,y:number,t:number}} down 按下时的位置与时间戳
     * @param {{x:number,y:number,t:number}} up 抬起时的位置与时间戳
     * @returns {boolean} true = 点击（不动位置），false = 拖动
     */
    function isPillClick(down, up) {
      if (!down || !up) return false;
      if (!(up.t - down.t <= PILL_CLICK_MS)) return false;
      return Math.abs(up.x - down.x) <= PILL_CLICK_PX && Math.abs(up.y - down.y) <= PILL_CLICK_PX;
    }

    /**
     * 指数的上一个 / 下一个，两头循环。
     *
     * 目录里找不到当前代码时直接落到第一个：用户可能把配置里的指数换成了目录以外的代码，
     * 这时按下标 -1 再 +1 会得到第二个，看起来像跳过了一个。
     *
     * @param {Array<{code:string}>} catalog 指数目录
     * @param {string} code 当前指数
     * @param {number} step 正数向后、负数向前
     * @returns {string|null} 新代码；目录为空时 null
     */
    function nextIndexCode(catalog, code, step) {
      const list = (catalog ?? []).filter((c) => c && c.code);
      if (list.length === 0) return null;
      const i = list.findIndex((c) => c.code === code);
      if (i < 0) return list[0].code;
      const n = list.length;
      return list[((i + step) % n + n) % n].code;
    }

    /**
     * 自选里的「持有」股，带上当日盈亏。
     *
     * missing 是勾了持有、但不在自选表里的票 —— 那些票没有行情可取，列不出来。
     * 不提示的话用户会以为合计少算了，而实际是那只票根本没进自选。
     *
     * @param {Array<object>} items 自选表的行情行
     * @param {object} positions 配置里的持仓，按代码索引
     * @param {string} today yyyy-mm-dd
     * @returns {{rows: Array<object>, missing: number}}
     */
    function heldRows(items, positions, today) {
      const rows = [];
      const seen = new Set();
      for (const q of items ?? []) {
        const code = q?.code;
        if (!code) continue;
        seen.add(code);
        const one = positions?.[code];
        if (one?.held !== true) continue;
        rows.push({ q, one, ...pnlOf(q, one, today) });
      }
      let missing = 0;
      for (const code of Object.keys(positions ?? {})) {
        if (positions[code]?.held === true && !seen.has(code)) missing += 1;
      }
      return { rows, missing };
    }

    /**
     * 横向滑动换指数。
     *
     * 只认「横向占主导」的位移：在面板上竖着划想滚页面时，如果也按横向处理，
     * 用户会莫名其妙地被换掉指数。往左滑 = 看下一个，和翻卡片的直觉一致。
     *
     * @param {number} dx 横向位移（右正左负）
     * @param {number} dy 纵向位移
     * @returns {-1|0|1} -1 上一个、0 不切换、1 下一个
     */
    function swipeStep(dx, dy) {
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return 0;
      if (Math.abs(dx) < PILL_SWIPE_PX) return 0;
      if (Math.abs(dx) <= Math.abs(dy)) return 0;
      return dx < 0 ? 1 : -1;
    }

    /**
     * 面板往上弹还是往下弹、靠左还是靠右。
     *
     * 药丸能拖到屏幕任何地方，固定往上弹的话拖到顶部就被切掉一半。
     * 阈值 260 是面板常见高度（头 + 两三行 + 脚）留出的余量，不是精确测量 ——
     * 面板高度随持有只数变，宁可早一点翻到下面。
     *
     * @param {{top:number,left:number,width:number}|null} rect 药丸当时的矩形
     * @param {number} vw 视口宽
     * @returns {{vertical:"up"|"down", align:"left"|"right"}}
     */
    function pillAnchor(rect, vw) {
      if (!rect) return { vertical: "up", align: "right" };
      return {
        vertical: rect.top > 260 ? "up" : "down",
        align: rect.left + rect.width / 2 > (vw ?? 0) / 2 ? "right" : "left",
      };
    }

    /**
     * 药丸的样子：一个指数 + 自选涨跌家数，展开后是能换指数的操作栏。
     *
     * 只接 props、不碰 store 与手势，是为了让自检能挂一份假数据直接看渲染结果 ——
     * 合成一串 pointer 事件去测「面板里有没有那两行」又脆又难读。
     *
     * @param {object} p data/code/open/anchor/onStep/onHide
     */
    function PillView(p) {
      const { data, code, open, anchor, onStep, onHide } = p;
      /**
       * 展开后看「持有」还是看「自选」。
       *
       * 不做上下两段堆着，是因为自选一多就必须往下滚，而药丸是浮在页面上的小块：
       * 滚到底就看不到头部的指数了。左右切换永远只占一屏高度。
       *
       * 默认落在「持有」：药丸本来的用途就是看仓位，自选是补充。
       */
      const [tab, setTab] = React.useState("held");
      const cat = (data?.indexCatalog ?? []).find((c) => c.code === code);
      const q = (data?.parts?.indices?.items ?? []).find((x) => x.code === code);
      const wl = data?.parts?.watchlist?.items ?? [];
      const up = wl.filter((x) => nOr(F(x).changePct) > 0).length;
      const dn = wl.filter((x) => nOr(F(x).changePct) < 0).length;
      const { rows, missing } = heldRows(wl, data?.config?.positions, todayKey());
      /**
       * 自选里「没持有」的那些。
       *
       * 持有段用的是 heldRows（持仓 ∩ 自选），这里必须把它排除掉：
       * 同一只票在两个段里各出现一次，用户会以为是两笔仓位。
       * 顺序沿用自选表配置顺序，不另外排序 —— 药丸只回答「现在什么样」，不做排行。
       */
      const heldCodes = new Set(rows.map((r) => r.q.code));
      const others = wl.filter((x) => x?.code && !heldCodes.has(x.code));
      // 只列前 12 只：自选可能有几十只，全铺开会把面板顶到屏幕外
      const othersShown = others.slice(0, PILL_WATCH_MAX);
      // 有一只算不出当日盈亏就整列不显示合计：2 只的和冒充 3 只的合计比不显示更糟
      const total = rows.length > 0 && rows.every((r) => r.todayPnl !== null)
        ? rows.reduce((a, r) => a + r.todayPnl, 0) : null;
      const heldCount = T("pillUnit") ? `${T("pillHeld")} ${rows.length} ${T("pillUnit")}` : `${T("pillHeld")} ${rows.length}`;

      return h("div", { className: "skd-pill-main" },
        open ? h("div", {
          className: `skd-pillcard skd-pillcard-${anchor?.vertical ?? "up"} skd-pillcard-${anchor?.align ?? "right"}`,
          // 面板里的按下不能冒泡给药丸的拖动逻辑，否则在面板上选字会把整块拖走
          onPointerDown: (e) => e.stopPropagation(),
        },
        h("div", { className: "skd-pc-head" },
          h("button", {
            className: "skd-pc-arrow", "data-role": "prev", type: "button", title: T("pillPrev"),
            onClick: () => onStep(-1),
          }, "\u2039"),
          h("span", {
            className: "skd-pc-idx",
            // 记在 dataset 上而不是组件状态里：这里没有 hooks，函数组件每次渲染都是新闭包，
            // 用普通变量接不住「按下」那一刻的值
            onPointerDown: (e) => {
              e.currentTarget.dataset.x = String(e.clientX);
              e.currentTarget.dataset.y = String(e.clientY);
            },
            onPointerUp: (e) => {
              const x0 = Number(e.currentTarget.dataset.x);
              const y0 = Number(e.currentTarget.dataset.y);
              if (!Number.isFinite(x0) || !Number.isFinite(y0)) return;
              const d = swipeStep(e.clientX - x0, e.clientY - y0);
              if (d !== 0) onStep(d);
            },
          },
            h("span", { className: "skd-pc-idxname" }, cat?.name ?? "—"),
            h("span", { className: `skd-num ${dir(F(q).changePct)}`, style: { fontWeight: 600 } },
              q ? num(F(q).price) : "—"),
            h("span", { className: dir(F(q).changePct) }, q ? pct(F(q).changePct) : "—")),
          h("button", {
            className: "skd-pc-arrow", "data-role": "next", type: "button", title: T("pillNext"),
            onClick: () => onStep(1),
          }, "\u203a")),
        // 左右切换：持有 / 自选。两块都只占一屏高度，不会把头部指数顶出去
        h("div", { className: "skd-pc-tabs" },
          h("button", {
            className: "skd-pc-tab", "data-tab": "held", "data-on": tab === "held" ? "1" : "0",
            type: "button", onClick: () => setTab("held"),
          }, `${T("pillHeld")} ${rows.length}`),
          h("button", {
            className: "skd-pc-tab", "data-tab": "watch", "data-on": tab === "watch" ? "1" : "0",
            type: "button", onClick: () => setTab("watch"),
          }, `${T("pillWatch")} ${others.length}`)),
        tab === "held"
          ? (rows.length === 0
            ? h("div", { className: "skd-pc-empty" }, T("pillNoHeld"))
            : h("div", null,
              // 列名。这一行四个数字，不标的话最后一个（今日盈亏）没人知道是什么，
              // 容易被当成「涨跌额」或「市值」。文案复用自选表表头，两处叫法保持一致。
              h("div", { className: "skd-pc-row skd-pc-th" },
                h("span", { className: "skd-pc-rn" }, T("stock")),
                h("span", { className: "skd-pc-rp" }, T("price")),
                h("span", { className: "skd-pc-rc" }, T("pct")),
                h("span", { className: "skd-pc-rt" }, T("todayPnl"))),
              // 展开成兄弟节点而不是塞一个数组：数组子节点在 React 里要 key，
              // 在自检的桩件里连遍历都进不去（它只走 children，不摊平数组）
              ...rows.map((r) => h("div", { className: "skd-pc-row", key: r.q.code },
                h("span", { className: "skd-pc-rn", title: r.q.name ?? r.q.code }, r.q.name ?? r.q.code),
                h("span", { className: "skd-pc-rp" }, fieldText("price", r.price, r.q) ?? "—"),
                h("span", { className: `skd-pc-rc ${dir(F(r.q).changePct)}` }, pct(F(r.q).changePct)),
                h("span", { className: `skd-pc-rt ${r.todayPnl === null ? "skd-flat" : dir(r.todayPnl)}` },
                  r.todayPnl === null ? "—" : money(r.todayPnl)))),
              // 合计放在明细下面，跟表格的合计行一个位置；放上面时它夹在列名与数据之间，
              // 看着像第二行数据
              h("div", { className: "skd-pc-sum" },
                h("span", null, heldCount),
                h("span", { className: total === null ? "skd-flat" : dir(total) },
                  `${T("pillTotal")} ${money(total)}`))))
          : (others.length === 0
            ? h("div", { className: "skd-pc-empty" }, T("pillNoWatch"))
            : h("div", null,
              h("div", { className: "skd-pc-row skd-pc-th skd-pc-wrow" },
                h("span", { className: "skd-pc-rn" }, T("stock")),
                h("span", { className: "skd-pc-rp" }, T("price")),
                h("span", { className: "skd-pc-rc" }, T("pct"))),
              ...othersShown.map((x) => h("div", { className: "skd-pc-row skd-pc-wrow", key: x.code },
                h("span", { className: "skd-pc-rn", title: x.name ?? x.code }, x.name ?? x.code),
                h("span", { className: "skd-pc-rp" }, fieldText("price", F(x).price, x) ?? "—"),
                h("span", { className: `skd-pc-rc ${dir(F(x).changePct)}` }, pct(F(x).changePct)))),
              others.length > othersShown.length
                ? h("div", { className: "skd-pc-wmore" },
                  fill(T("pillWatchMore"), others.length - othersShown.length))
                : null)),
        h("div", { className: "skd-pc-foot" },
          missing > 0
            ? h("span", { title: T("pillNotInList") }, `${missing} ${T("pillNotInList")}`)
            : h("span", null, ""),
          h("span", null, T("pillFoot"))))
          : null,
        h("span", { className: "skd-pill-n" }, cat?.name ?? "—"),
        // 价格也跟着涨跌上色：写死红色时，跌的指数在药丸里是个红数字，
        // 一眼看过去就是「跌了却在涨」，和旁边绿色的百分比自相矛盾
        h("span", { className: `skd-num ${dir(F(q).changePct)}`, style: { fontWeight: 600 } },
          q ? num(F(q).price) : "—"),
        h("span", { className: dir(F(q).changePct) }, q ? pct(F(q).changePct) : "—"),
        h("span", { className: "skd-pill-n" }, `↑${up} ↓${dn}`),
        h("button", {
          // 它只是隐藏，不是删掉：标题写「移除」会让人以为这东西没了
          className: "skd-pill-x", "data-role": "close", type: "button", title: T("hidePill"),
          onClick: onHide,
        }, "\u00d7"));
    }

    /**
     * 常驻药丸。
     *
     * 位置写在 localStorage 里而不是宿主配置里：它属于「这台浏览器上的摆放」，
     * 换台机器不该跟着走，也不该污染 agent 会读的那份自选股配置。
     *
     * 手势分工：按下后位移在阈值内抬起 = 展开/收起面板；超过阈值 = 拖动改位置。
     * 两者共用同一条 pointer 序列，所以拖动**不能**顺带弹面板 —— 见 isPillClick。
     */
    /**
     * 把记住的位置拉回可视区。
     *
     * 为什么必须夹：位置是按像素存在浏览器里的，换一次窗口大小、拔一次外接屏，
     * 原来的坐标就可能落在可视区外 —— 药丸还在、还在轮询、还能被设置页打开，
     * 但用户看起来就是「不见了」，而且没有任何入口能把它拉回来（它本身在屏幕外）。
     *
     * @param {object|null} raw localStorage 里的 {x,y}
     * @param {number} vw 视口宽
     * @param {number} vh 视口高
     * @returns {{x:number,y:number}|null} 合法就返回夹紧后的坐标，不合法返回 null（用默认位置）
     */
    function clampPillPos(raw, vw, vh) {
      const x = Number(raw?.x);
      const y = Number(raw?.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      // 至少留 60×40 在视口内，否则拖不回来
      return {
        x: Math.min(Math.max(x, 0), Math.max(0, vw - 60)),
        y: Math.min(Math.max(y, 0), Math.max(0, vh - 40)),
      };
    }

    /**
     * 分析栏：自选表下面独立的一栏，自己选票、自己选档位。
     *
     * 为什么从「行尾按钮 + 模态框」改成这一栏：模态框一盖住整屏，别的操作全断了
     * （用户原话：「影响我进行其他操作」）。放在表格下面则读完还能顺手点下一只、
     * 改持仓、看一眼 K 线；而「分析哪一只」变成这一栏自己的选择，不再挂在每一行上。
     *
     * 三条规矩：① 选票用原生 select —— 自选十几只时一行按钮会折成两排；
     * ② 档位按钮就是原来那两个（免费 / 付费），只是从行尾搬到这里；
     * ③ 没选票时给一句提示而不是空白，否则用户不知道这一栏是干什么的。
     */
    function AnaBar({ items, sel, paid, seq, onSel, onPaid, onClose }) {
      const code = sel?.code ?? null;
      const q = items.find((x) => x.code === code) ?? (code ? { code, name: null } : null);
      return h("div", { className: "skd-ana-bar", "data-ana-bar": code ?? "" },
        h("div", { className: "skd-ana-bar-hd" },
          h("span", { className: "skd-ana-bar-t" }, T("anaBarTitle")),
          h("select", {
            className: "skd-ana-sel", "data-ana-select": "1", value: code ?? "",
            title: T("anaBarHint"),
            onChange: (e) => onSel?.(e.target.value || null),
          },
          h("option", { value: "" }, T("anaPickPlaceholder")),
          ...items.map((x) => h("option", { key: x.code, value: x.code }, `${x.name ?? ""} ${x.code}`.trim()))),
          h("button", {
            className: "skd-btn", "data-xs": "1", type: "button",
            "data-ana-paid": "0", "data-on": paid ? "0" : "1", title: T("analyzeFreeHint"),
            onClick: () => onPaid?.(false),
          }, T("analyzeFree")),
          h("button", {
            className: "skd-btn", "data-xs": "1", type: "button",
            "data-ana-paid": "1", "data-on": paid ? "1" : "0", title: T("analyzePaidHint"),
            onClick: () => onPaid?.(true),
          }, T("analyzePaid")),
          code ? h("button", {
            className: "skd-btn", "data-xs": "1", type: "button", "data-ana-close": "1",
            onClick: () => onClose?.(),
          }, T("anaBarClose")) : null),
        code && q
          ? h(AnalysisPane, {
            q, paid, narrKey: seq ?? 0,
            onNarrConsumed: () => {},
            onSwitchFree: () => onPaid?.(false),
            onClose: () => onClose?.(),
          })
          : h("div", { className: "skd-meta skd-dim skd-ana-bar-hint", "data-ana-hint": "1" }, T("anaBarHint")));
    }

    function Pill() {
      const { data } = useDesk();
      /**
       * 药丸是常驻的（注册在 shell.overlay），所以提醒判定挂在这里 ——
       * 面板关着、药丸被隐藏（返回 null）时组件仍然挂载，hook 照常生效。
       */
      useAlertWatch();
      const [pos, setPos] = React.useState(() => {
        try {
          const raw = window.localStorage.getItem("stock-desk.pill");
          const parsed = raw ? JSON.parse(raw) : null;
          const clamped = clampPillPos(parsed, window.innerWidth, window.innerHeight);
          // 存着的坐标已经在屏幕外：清掉它，免得下次刷新又「不见」
          if (parsed && !clamped) { try { window.localStorage.removeItem("stock-desk.pill"); } catch { /* 忽略 */ } }
          return clamped;
        } catch { return null; }
      });
      // 设置页的「药丸回到默认位置」：清掉记住的坐标，回到右下角
      React.useEffect(() => {
        const onReset = () => setPos(null);
        window.addEventListener("stock-desk:pill-reset", onReset);
        return () => window.removeEventListener("stock-desk:pill-reset", onReset);
      }, []);
      // 窗口变小后把药丸拉回可视区：不处理的话它会停在新的边界之外
      React.useEffect(() => {
        const onResize = () => setPos((p) => (p ? clampPillPos(p, window.innerWidth, window.innerHeight) : p));
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
      }, []);
      // 隐藏状态与设置页共用同一个 store：在设置里勾上「显示药丸」当场就回来
      const [hidden, setHidden] = React.useState(() => pillFlag.get());
      React.useEffect(() => pillFlag.subscribe(setHidden), []);
      const [open, setOpen] = React.useState(false);
      const [anchor, setAnchor] = React.useState(null);
      /**
       * 刚点过箭头的那次切换先记在这里，不等 /config 往返。
       * 轮询 10 秒一次，只看宿主回值的话点了箭头要等好几秒才有反应，像没点上。
       */
      const [picked, setPicked] = React.useState(null);
      /**
       * 行尾「分析」点了哪一只。
       *
       * 只用来决定详情面板底部那块要不要默认展开；点行本身不设它，
       * 所以「随手点一只看行情」不会被一整块分析表顶下去。
       */
      const [focusAna, setFocusAna] = React.useState(null);
      const drag = React.useRef(null);
      const downAt = React.useRef(null);
      const root = React.useRef(null);
      // 键盘与箭头都走同一条切换路径；effect 里要用到它，所以先摆一个 ref 出来
      const stepRef = React.useRef(null);

      // 展开时才挂这两个监听：Esc 收起、点面板外面也收起
      React.useEffect(() => {
        if (!open) return undefined;
        const onKey = (e) => {
          if (e.key === "Escape") { setOpen(false); return; }
          if (e.key === "ArrowLeft") stepRef.current?.(-1);
          if (e.key === "ArrowRight") stepRef.current?.(1);
        };
        const onDoc = (e) => { if (!root.current?.contains?.(e.target)) setOpen(false); };
        document.addEventListener("keydown", onKey);
        document.addEventListener("pointerdown", onDoc, true);
        return () => {
          document.removeEventListener("keydown", onKey);
          document.removeEventListener("pointerdown", onDoc, true);
        };
      }, [open]);

      if (hidden) return null;
      // 药丸显示哪个指数跟着配置走，没配置就取目录里的第一个
      const code = picked ?? data?.config?.pill?.indexCode ?? data?.indexCatalog?.[0]?.code ?? "sh000001";

      const style = pos ? { left: `${pos.x}px`, top: `${pos.y}px`, right: "auto", bottom: "auto" } : undefined;

      const step = (delta) => {
        const next = nextIndexCode(data?.indexCatalog, code, delta);
        if (!next || next === code) return;
        setPicked(next);
        const cfg = data?.config;
        if (!cfg) return;
        api("/config", { config: { ...cfg, pill: { ...(cfg.pill ?? {}), indexCode: next } } })
          // 存不下也只是一觉醒来回到原指数：界面当场已经切了，不为此弹错误
          .catch(() => {});
      };
      stepRef.current = step;

      const onDown = (e) => {
        if (e.target?.dataset?.role === "close") return;
        const box = e.currentTarget.getBoundingClientRect();
        drag.current = { dx: e.clientX - box.left, dy: e.clientY - box.top };
        downAt.current = { x: e.clientX, y: e.clientY, t: Date.now() };
        e.currentTarget.setPointerCapture?.(e.pointerId);
      };
      const onMove = (e) => {
        if (!drag.current) return;
        setPos({ x: e.clientX - drag.current.dx, y: e.clientY - drag.current.dy });
      };
      const onUp = (e) => {
        if (!drag.current) return;
        drag.current = null;
        const click = isPillClick(downAt.current, { x: e.clientX, y: e.clientY, t: Date.now() });
        downAt.current = null;
        if (click) {
          // 点击不落盘位置：它本来就没动，写一次只是多一条无意义的记录
          if (!open) setAnchor(pillAnchor(e.currentTarget.getBoundingClientRect(), window.innerWidth));
          setOpen(!open);
          return;
        }
        try { window.localStorage.setItem("stock-desk.pill", JSON.stringify(pos)); } catch { /* 存不下就算了 */ }
      };

      return h("div", {
        ref: root,
        className: "skd-root skd-pill", style,
        onPointerDown: onDown, onPointerMove: onMove, onPointerUp: onUp,
        // 悬停同时给「快照时间」和「怎么用」：只写时间的话，点击能展开这件事
        // 除了用户自己乱点，没有任何地方告诉他
        title: [data?.at ? `${T("snapshot")} ${hhmmss(data.at)}` : "", T("pillOpen")]
          .filter(Boolean).join("\n"),
      },
      h(PillView, { data, code, open, anchor, onStep: step, onHide: () => pillFlag.set(true) }));
    }
    //#endregion

    /**
     * 把旧插件留在 localStorage 里的自选搬到宿主，返回一句给用户看的话。
     *
     * 抽成模块级是因为有两个入口会触发它：整页里的设置页签，和 settings.plugins.tab
     * 那个独立配置页。两处各写一份的话，早晚有一处会忘记删掉旧键，于是每次进页面都重导一遍 ——
     * 而重导本身不报错，只是数据慢慢变脏，没人会发现。
     */
    async function migrateLegacy() {
      let raw = null;
      try { raw = window.localStorage.getItem(LEGACY_KEY); } catch { raw = null; }
      if (!raw) return `${T("migrate")}：0`;
      let parsed;
      try { parsed = JSON.parse(raw); } catch { return `${T("migrate")}：${T("unavailable")} 旧数据不是合法 JSON`; }
      try {
        const r = await api("/migrate", { legacy: parsed });
        // 迁移成功后删掉旧键，否则每次进页面都会重导一遍
        try { window.localStorage.removeItem(LEGACY_KEY); } catch { /* 隐私模式下删不掉，忽略 */ }
        return `${T("migrate")}：+${r?.found ?? 0}`;
      } catch (err) {
        return `${T("migrate")}：${T("unavailable")} ${err.message}`;
      }
    }

    /**
     * 设置 → 插件 → 行情台 那个页签里挂的配置页。
     *
     * 为什么不复用整页里那个设置页签：整页的配置来自 dashboard 随附回来的 config 字段，
     * 而设置页是另一个入口 —— 用户完全可能从没打开过行情台就直接进设置，
     * 那一刻 dashboard 还没拉过。所以这里必须自己把 /state 取回来，不能指望那边已经取好。
     */
    function SettingsTab() {
      const [meta, setMeta] = React.useState(null);
      const [msg, setMsg] = React.useState("");
      const [err, setErr] = React.useState("");
      const snap = useDesk();
      const data = snap.data;

      React.useEffect(() => {
        api("/state").then(setMeta).catch((e) => setErr(String(e?.message ?? e)));
      }, []);

      // 顺序不能反。原先是 data?.config ?? meta?.config —— 但 save() 更新的是 meta.config，
      // 而 data 是轮询回来的快照（盘后 60 秒一轮），于是点「移除」后界面纹丝不动，
      // 看起来像没生效，其实早已落盘（实测 POST /config 立刻返回新列表、重新 GET 也是新的）。
      // meta.config 既来自 /state 也来自保存响应，永远是较新的那一份。
      const cur = meta?.config ?? data?.config ?? null;
      const save = async (next) => {
        try {
          const r = await api("/config", { config: next });
          // 宿主回的是 {config, notes, store}，不是整份 state，所以只覆盖这几段
          setMeta((s) => ({ ...(s ?? {}), config: r.config, store: r.store }));
          setErr("");
        } catch (e) { setErr(String(e?.message ?? e)); }
      };

      if (!cur) return h(Msg, { text: err ? `${T("unavailable")} ${err}` : T("loading") });

      return h("div", { className: "skd-root skd-page" },
        msg ? h("div", { className: "skd-meta" }, msg) : null,
        err ? h("div", { className: "skd-meta skd-err" }, err) : null,
        h(Card, { title: T("settings") },
          h(Settings, {
            config: cur,
            info: { store: meta?.store, universe: meta?.universe, indexCatalog: data?.indexCatalog },
            save,
            onMigrate: async () => setMsg(await migrateLegacy()),
          })));
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), "dsh-stock-desk.client.locale");
      ctx.effect(() => {
        if (document.querySelector('style[data-plugin-css="dsh-stock-desk/client"]') !== null) return () => {};
        const tag = document.createElement("style");
        tag.dataset.plugin = "dsh-stock-desk";
        tag.dataset.pluginCss = "dsh-stock-desk/client";
        tag.textContent = CSS;
        document.head.appendChild(tag);
        return () => tag.remove();
      }, "dsh-stock-desk.client.styles");

      // 必须先注册语言包再取翻译函数：bind 是惰性的，但注册前查不到自己的词条会原样显示 key
      T = ctx.locale.bind(NS);

      // 侧边栏条目的 id 要和 main 的 key 一致，点按钮才会打开自己那一页。
      // label 必须传函数而不是求值后的字符串：槽位目录写明 thunk 每次投影都会重新读，
      // 传字符串则切换语言后按钮文字会僵在旧语言上（实测过这个描述，见 docs）。
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register(
        // order 刻意用一个不常见的 77：它是构建标记。刷新后可以用 Slots Inspect 查实时注册表，
        // 读到的不是 77 就说明浏览器还在跑旧 bundle。这轮「卡在正在取数」就是靠它排除掉
        // 「缓存没刷新」这个可能性的 —— 浏览器报的正是 77，所以代码是新的，问题在别处。
        { name: "sidebar.panellist", id: NS, order: 78, label: () => T("title") }, DeskButton));
      ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: NS }, DeskSafe));
      // shell.overlay 也是 list 槽位，目录里把 id 标成 required。
      // 这条一开始漏了 id —— 本地桩件不做 schema 校验所以从没报错，
      // 真实运行时槽位注册会失败，表现就是药丸永远不出现，而且没有任何提示。
      // 一个槽位一个 id，所以药丸与模态框合成一个宿主组件：
      // 模态框必须在 overlay 这一层，否则会被侧边栏与输入框压住
      ctx.slots.inject("shell.overlay", () => ctx.slots.register(
        { name: "shell.overlay", id: NS, order: 30 }, Pill));
      // 方案 §8 客户端清单第 ④ 条点名的就是 settings.plugins.tab。
      // 一开始做成了整页里的一个页签 —— 能用，但用户找插件设置时的第一反应是
      // 「设置 → 插件」，那里没有就会以为根本没做配置页。实测该槽位存在（内置占位者只有 all）。
      ctx.slots.inject("settings.plugins.tab", () => ctx.slots.register(
        { name: "settings.plugins.tab", id: NS, order: 20, label: () => T("settings") }, SettingsTab));
    }

    // __test 只给自检用。槽位注册拿到的是 React 组件，其中带 hook 的（DeskPage / Pill）
    // 在 Node 里没法直接调；表格与明细是纯函数，挂在这里就能断言它们的输出 ——
    // 方案 §8 那条「指数明细不得出现换手率 / 市盈率 / 市净率 / 涨跌停价 / 委比」
    // 靠肉眼在浏览器里点两遍是靠不住的，必须能机器判定。
    return {
      inject: ["slots", "locale"],
      apply,
      __test: {
        QuoteTable, QuoteDetail, IndexStrip, fieldText, stampText,
        // 决策卡：预览与「改口 / 长期位置 / 可执行性」几行都靠它，必须能单独渲
        DecisionCard,
        // 解读块：点一次「分析」时它是被 seed 灌进来的，得能单独验「带回来就直接显示」
        NarrBlock, narrStore,
        // 所属板块的悬停说明：拼装逻辑是纯函数，直接喂一份假数据就能断言格式
        sectorHint, avgText,
        // 自选表的排序与盈亏：三者都是纯函数，能直接喂数据断言，
        // 不必挂载组件 —— 「排序和显示用的是同一套算法」这条才验得实。
        pnlOf, isBoughtToday, sortQuotes, sortVal, SORT_KEYS, PAGE_SIZE,
        // 价格提醒的两个纯函数：命中判定与「这个交易阶段要不要弹」。
        // 后者是为了让「收盘后不再提醒」能机器判定 —— 它埋在 effect 里时只能靠等收盘去点。
        alertHit, alertsAllowed,
        // 提醒判定器本身：喂一份假快照就能验「面板没打开时也判定」，
        // 挂在组件里的话只能靠人开着两个界面去等
        alertWatch,
        // 涨跌配色只有一个入口：颜色错必然是某个元素绕过了它
        dir,
        positionRows, rangeRatio, orderRatio, cashText, money,
        MonitorBar, DeskBoundary, DeskSafe, applyDraftEdit,
        // 「能不能加仓」带 hook，只能挂载后再断言（见 tools/test-client.mjs）
        CanAdd,
        // 逐行编辑的两个纯函数：草稿只装一行、保存按行合并。
        // 这两条逻辑埋在 DeskPage 闭包里就测不到，而它们决定「保存会不会顺手改掉别的行」。
        rowEditDraft, mergeEditDraft,
        RefreshMeter, nextRefreshSec, todayKey, quoteDate, clockText,
        // 降级分支也要能渲染出来才算数：某个板块维度整段缺失时不能把整块画成空白。
        // 光看源码里写了 Array.isArray(x) ? x : [] 不算验过。
        BreadthBar, LimitGrid,
        // 板块格子：BoardGrid 是三 tab + 一张格子墙，BoardDrill 是它下面的分页成分股表。
        // 两个都靠 useDesk / api 取数，所以断言走 mountLive 的桩件运行时。
        BoardGrid, BoardDrill,
        // K 线：klineChart 是纯函数，能拿真实返回的 candles 直接喂，
        // 不必等 fetch —— 空数组 / 单根 / 缺字段这些最容易崩的分支才测得到。
        Kline, klineChart, minuteChart, chartPick, chartYTicks, CH, DEFAULT_BARS, MIN_BARS, ZOOM_STEP,
        zoomWindow, panWindow,
        // desk 是为了让自检能先喂一份数据再渲染。useDesk 读的是 desk.get()，
        // 所以离开这个入口，「药丸显示上证点位 + 涨跌幅 + 涨跌家数」这条验收就只能靠肉眼。
        desk, DeskPage, DeskButton, Pill,
        // 药丸的两半拆开导出：PillView 接假数据看渲染，其余四个决定手势与切换。
        // 面板里「持有哪几行、合计多少」纯靠肉眼点一次是验不出来的。
        PillView, isPillClick, nextIndexCode, heldRows, pillAnchor, swipeStep,
        // 分组切换的两条纯逻辑：选中哪组、新建组叫什么
        groupOf, nextGroupName,
        // 改名是纯函数：只换名字，id 与组里的票保持原样
        renamedGroups,
        // 键盘在行间走一步（纯函数，不碰 DOM）
        nextRowCode,
        // 解读留档的读写与摘要（纯函数，便于单验）
        narrHistory, narrEntry, narrStamp,
        // 分栏：两栏与三栏是同一份逻辑，自检要能单独验「加了第三栏会不会挤掉前两栏」
        splitView, AnalysisPane,
        // 三种走法那张图是普通函数：可以直接喂一份假决策拿渲染结果，
        // 断言「三行概率条 + 平衡线 + 点开的详情」都在
        scenarioChart,
        // 四种做法那张表：普通函数，测试直接调用就能拿到卡片文本
        optTable,
        // 自选一屏的列表：纯函数，喂 rows 就能断言渲染结果
        screenList,
        // 模态框：状态在模块作用域，测试直接开/关它就能拿到渲染结果
        // 配置页现在有两个入口，独立那个要能单独渲染出来才算数 ——
        // 它自己取 /state，跟整页那条路径不共享状态，整页绿了不代表它也绿。
        SettingsTab,
        // 配置页里那个外壳（Settings）单独导出：药丸显隐开关在里面，
        // 而 SettingsTab 自己要先取一遍 /state 才画得出来，定位一个勾选框不必绕那么远。
        Settings, pillFlag, clampPillPos,
        // 图片识别面板：三个分支（能识别 / 本机没有 OCR / 认出候选）都得能渲染出来。
        // 「没装语言包时按钮点了没反应」这种故障，只靠肉眼点一次是碰不到的。
        ImageImport, fill,
        // 持有标记的合并：它只加 held、不动成本价与份额，
        // 走 applyDraftEdit 会把用户填好的数值当成待改字段一起覆盖 —— 这两条必须分开验
        withHeld,
      },
    };
  },
});














































