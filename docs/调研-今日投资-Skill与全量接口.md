# 调研：今日投资的 Skill 能不能用、294 个接口为什么只用了几个

调研时间：2026-10-21 20:30。触发问题（用户原话）：

> **「你拿的信息全不全呀？还有他的 skill 真的不能用吗？……我看他的接口这么多，我们怎么只用了几个？」**

上一轮（`docs/评估-今日投资数据API.md`）的信息来自**网页文档索引**：只能看到标题、等级、参数名，
看不到字段清单，也验证不了「文档说有、实际有没有」。这一轮换了入口，拿到了四份新东西，
其中两份是权威的（openapi 与包内文档），两份是厂商自己的分析产物（Skill）。

## 1. 这一轮拿到的四份材料

| # | 材料 | 怎么拿到的 | 它解决了什么 |
| --- | --- | --- | --- |
| 1 | **`openapi.json`（2.6 MB）** | `npm pack @investoday/investoday-api` → 包内 `data/openapi.json` | 291 个 path / **294 个 operation** 的完整定义：方法、参数、**响应字段名与中文含义**。这是唯一能替代「猜字段」的东西 |
| 2 | `data/tree.json`（253 KB） | 同上 | 文档分组的完整树，用来判断「哪些是同类、哪些是重复」 |
| 3 | **Skill 包 5 个**（zip 直链，无需 key） | `https://storage.txyun.investoday.net/application/skill-store/packages/<name>/latest/<name>.zip` | 厂商自己的分析框架、接口选择与合规边界 |
| 4 | CLI `@investoday/investoday-api@1.9.66` | npm registry | 官方接入方式：`init` 存 key、`<endpoint> key=value` 直接调、`skill install` 装 skill |

前两项**不需要额度、不需要 key**，第 3 项也不需要 —— 只有真正调数据才扣额度。
所以「没额度」挡不住这一类调研。

## 2. 294 个接口的真实分布

按 `apis.json`（文档索引）与 `openapi.json` 对账后的数字：

| 等级 | 倍率 | 个数 | 典型内容 |
| --- | --- | --- | --- |
| L1 | ×1 | 116 | 证券资料、交易日历、股东户数、分红、复权因子、特别提示 |
| L2 | ×2 | 129 | 三表、财务指标、估值、资金流、龙虎榜、融资融券、同行业对比 |
| L3 | ×5 | 12 | 实时行情、实时资金流（**本站已有且更快**） |
| L4 | ×10 | 16 | 研报预测评级、评级变动、公告、新闻、舆情、互动问答、经营评述 |
| L5 | ×10 | 15 | 综合得分、投资风险、发展前景、技术信号、趋势结构、DCF、解套信号 |
| 未标 | — | 6 | 一致预期一族、解套信号明细 |

其中**带 `stockCode` 参数（也就是「按一只股票查」）的有 133 个**。
理论上「一次把这只票的所有数据都拿一遍」要 744 次额度：
`116×1 + 129×2 + 12×5 + 16×10 + 15×10 = 744`。免费 200 次只够做三分之一只票。

## 3. 为什么只用了几个（三层理由，不是偷懒）

### 3.1 计价是乘倍率的，功能是重叠的

一次点击的成本 = 接口个数 × 等级倍率。而 294 个里：

- **约 100 个本站已有**：行情、K 线、均线、量比、技术指标、涨停池、板块榜。本站免费、毫秒级、
  而且口径我们自己核对过（复权、停牌、集合竞价）。接它是**花钱买更慢的同一样东西**。
- **约 80 个是财务三表的原始科目**（资产负债表逐项、现金流逐项、单季度各项）。做「五问」不需要科目级数据，
  需要的是已经算好的比率与排名 —— 那在 `stock/finance/*` 里，8 个接口就够。
- **约 40 个与单只 A 股无关**：港股、基金、债券、期货、宏观、产业链、ECharts 转图。你的问题是「这只票」，
  这些接进来只会把事实表撑长、把额度烧掉。
- **15 个 L5 是「别人的分析结论」**（综合得分、投资风险、发展前景、DCF、技术信号）。它们一次 ×10，
  且没有样本与区间。**并排可以，替代本站判定不行** —— 这是我们一直守的那条线。

### 3.2 我上一轮确实漏了一族

这不是「不需要」，是我当时只按文档标题挑、没看字段。`stock/finance/*` 这 8 个接口（**全是 L2×2**）
返回的东西比我手工拼的更好：

| 接口 | 它直接给的 | 我之前怎么干的 |
| --- | --- | --- |
| `GET /stock/finance/valuation` | PE / PB / PS / **PEG** / EV-EBITDA / 股价自由现金流… 每项都带**行业排名【0-100】与历史行业排名** + 大师估值综合得分 | 只算了自己拼的 PE/PB 分位 |
| `GET /stock/finance/valuation-hist` | 上述指标的历史序列（年度/季度，带 `pubDt`） | 用 `val-indicators` 翻 3 页（6 次额度）自己算分位 |
| `GET /stock/finance/profit-ability` | 毛利率/净利率/ROE/ROA/资本回报率 + 行业排名 + **盈利能力综合得分** | 没有 |
| `GET /stock/finance/growth-ability` | 三年每股收入增速、EPS 增速、扣非 EPS 增速、自由现金流增速 + 排名 + **成长能力综合得分** | 没有 |
| `GET /stock/finance/financial-strength` | 偿债与财务安全性一组 | 没有 |
| `GET /stock/finance/industry-compare` | 指定指标在同行里的当前排名与历史排名 | 没接 |

**这就是「为什么只用几个」里唯一站不住脚的部分**：PEG、行业相对分位、ROE、成长增速、财务安全性
—— 一个基金经理讲一只票必然要碰的四个维度，我上一轮全漏了。它们比研报便宜（2 次 vs 10 次）。

同时也发现两个更便宜的补充：
- `GET /stock/special-notices`（**L1×1**）证券特别提示：ST 风险、退市风险这类，最便宜的一票否决项。
- `POST /stock/margin-trades`（L2×2）个股融资融券（上一轮误用了基金口径的 `/fund/margin-trade`）。

### 3.3 于是有了三档，成本可以算清

| 档位 | 接口数 | 额度/点击 | ¥12.9/5000 次能点几次 |
| --- | --- | --- | --- |
| **现行（已实现）** | 5 | 29 | 约 172 |
| **标准档（建议下一版做）** | 13 | 约 47 | 约 106 |
| 全档（含 L5 与新闻舆情） | 21 | 约 107 | 约 46 |

标准档 = 现行 5 个 + `finance/valuation`、`valuation-hist`、`profit-ability`、`growth-ability`、
`financial-strength`、`industry-compare`、`margin-trades`、`special-notices`（合计 +18 额度）。

## 4. Skill 到底能不能用

**能用，而且比接口更容易拿到** —— 但有三个必须知道的前提。

### 4.1 它是公开的 zip，下载不花额度

SkillHub 的列表接口 `skill-store/store/skills` **要额度**（实测回「您无可用的资源包」），
但包本身躺在对象存储上，直链可直接下，**不需要 key**：

```
https://storage.txyun.investoday.net/application/skill-store/packages/<skill名>/latest/<skill名>.zip
```

实测存在的 5 个：

| Skill | 大小 | 内容 |
| --- | --- | --- |
| `investoday-finance-data` | 212 KB | **基础包**：`SKILL.md` + 100 多份按域拆的接口说明（相当于离线文档） |
| `investoday-stock-valuation-analysis` | 4.8 KB | 纯 `SKILL.md`：估值环境分析 5 步框架 |
| `investoday-stock-financial-analysis` | 10 KB | 纯 `SKILL.md`：财务质量分析（盈利/利润质量/现金流/安全性） |
| `investoday-stock-technical-analysis` | 13 KB | 纯 `SKILL.md`：技术面「宏观研究」口径 |
| `investoday-industry-analysis` | 4.5 KB | 纯 `SKILL.md`：产业链/行业空间/竞争结构 |

### 4.2 它是「提示词 + 接口清单 + 合规边界」，不是分析引擎

以 `stock-valuation-analysis` 为例，它的实质是：

1. 一张接口表（`search`、`stock/basic-info`、`stock/finance/valuation`、`valuation-hist`、
   `val-indicators`、`profit-ability`、`growth-ability`）；
2. 一个 5 步框架（定估值口径 → 当前估值环境 → 历史位置 → 与基本面匹配 → 综合结论）；
3. 一张观察维度表（PEG<1 且净利增速>20%…、PE/PB 分位<30%/30-70%/>70%、ROE>15% 且 PB<3…）；
4. **一整套硬性禁区**。

第 4 点是决定性的。原文：

> 严禁输出任何买卖点、客观买卖点、具体买卖点、主观买卖点。
> 严禁输出买入、卖出、持有、加仓、减仓、建仓、清仓、抄底、逃顶、追涨等表述。
> 严禁输出交易时机、交易信号、短线交易信号、操作建议、**目标价**、**止盈**、**止损**。
> 严禁将支撑压力位、支撑压力区间或类似价格区间作为行动依据。

**它被设计成拒绝回答你问的那五个问题。** 你上一次说「能不能买、能不能加仓、该不该卖、持有多久、
注意什么」，每一条都在它的禁区里（连「持有」这个词都禁）。这不是实现问题，是它的产品定位：
它是给持牌机构做研究合规的，不给操作结论。

所以：**Skill 能装、能跑、不花钱；但它答的正是我们不要的那种答案。**

### 4.3 真要用，三条路

| 路线 | 怎么做 | 代价 | 判断 |
| --- | --- | --- | --- |
| A. 装进 DSH 的 skills 目录 | 解压到 `~/.dsh/skills/investoday-<name>/`；它的数据步骤要能执行，得再装 `investoday-api` CLI 并 `init` 一次 key | 多一个全局 npm 依赖 + 一份 key 文件；额度与插件共用同一账户 | 可以做，适合「聊天里随手问」 |
| B. 只借它的方法，不装它的包 | 把它的「估值口径选择 / PEG 档位 / PE-PB 分位三档 / ROE-PB 矩阵」抄进本插件的事实表与提示词 | 零依赖、零额度 | **推荐**，与现有五问结构天然对齐 |
| C. 借它的接口清单 | 把 §3.2 那 8 个接口接进按钮，输出仍走我们自己的五问骨架 | 标准档 +18 额度/点击 | **推荐**，与 B 一起做 |

A 有一个额外的坑：`investoday-api init` 会把 key 写进它自己的配置文件，
而这个 key 是我们放在插件配置里、已经做了脱敏的那一把 —— 多一处明文存放点，
就多一处泄露面。要装就单独申请一把 key 给 CLI 用。

## 5. 结论

1. **信息现在够全了**：字段级定义有了（openapi），厂商自己的框架也有了（5 个 Skill），
   不用再靠文档标题猜。
2. **上一轮的选择有一处真实缺口**：`stock/finance/*` 那 8 个接口（估值/盈利/成长/财务实力/同行对比，
   全 L2）本该接，它们给的是**已经算好的行业排名与历史排名**，比我拼页算分位更省更准。
3. **Skill 能用，但它明确拒绝回答五问**。它有价值的部分是「分析框架」，不是「数据」也不是「结论」。
4. **钱不是主要约束**：标准档 47 次/点击，¥12.9 的 5000 次能点 106 次。真正约束是「别把 294 个都点一遍」。

## 6. 下一版要做的（等额度恢复后动手，按此清单，不扩不缩）

1. 接 §3.2 那 8 个接口（+18 额度），全部 L2/L1，字段已从 openapi 确认，不需要再试错。
2. 事实表新增两节：【估值与质地】（PE/PB/PS/**PEG** + 行业排名 + 历史排名 + ROE + 增速 + 财务实力）、
   【同行对比】（同行里的当前排名与历史排名）。
3. 五问的 `buy` 与 `risk` 两问增加依据来源：PEG 档位、ROE×PB 矩阵、特别提示（ST/退市）。
4. 把「标准档」的额度消耗写进界面（现在是 29，改完 47）。
5. 不装 Skill；只把它的观察维度表落成我们自己的判定文字（B 路线）。

## 7. 未验证 / 风险

- `f2250Rk` / `f2250RkHist` 这类「行业排名【0-100】」的**方向**没验证：分数越高是越贵还是越便宜？
  文档只写「排名【0-100】」。**接之前必须拿一只票和已知数据对一次**，否则会把「排名 90」读反。
- `valuation-hist` 的 `type`（年度/季度）取值文档没列全，实测需要。
- SkillHub 的完整列表接口要额度，所以**可能还有我没穷举到的 Skill**（我只验证了 5 个名字存在）。
  探到的方法：直接 HEAD 猜名，命中 200 即存在。
- L5 那 15 个（综合得分/投资风险/发展前景）**没有验证过内容质量**，只有字段清单。
  字段看，`investment-risks` 返回的是研报里抽出来的宏观/竞争/经营/项目风险段落 + 研报引用 id，
  属于「别人的文字」，接进来必须标明来源、不能当本站判断。

## 8. 七个业务 Skill 逐个拆（2026-10-21 21:10）

用户给的清单：**个股异动分析、股票估值分析、股票技术分析、热点事件解码、个股财务分析、
公司综合研究、个股消息解读**。他补了一句判断：**「我觉得这些 skill 都有用呀，对于我分析一只股票」**
—— 这个判断是对的，而且比我上一轮凭标题挑接口的做法更有章法。下面是逐个拆开的事实。

### 8.1 六个已拿到，命名规律固定

包名规律：`investoday-<范围>-<主题>-analysis`，直链
`/application/skill-store/packages/<包名>/latest/<包名>.zip`（无需 key、不花额度）。

| 用户说的名字 | 包名 | zip | 包里 |
| --- | --- | --- | --- |
| 个股异动分析 | `investoday-stock-anomaly-analysis` | 4.3 KB | SKILL.md 10.3 KB |
| 股票估值分析 | `investoday-stock-valuation-analysis` | 4.8 KB | SKILL.md 12.4 KB |
| 股票技术分析 | `investoday-stock-technical-analysis` | 4.9 KB | SKILL.md 13.2 KB |
| 热点事件解码 | `investoday-hotspot-event-decoding` | 3.6 KB | SKILL.md 8.0 KB |
| 个股财务分析 | `investoday-stock-financial-analysis` | 4.0 KB | SKILL.md 10.0 KB |
| 个股消息解读 | `investoday-stock-message-analysis` | 4.3 KB | SKILL.md 10.4 KB |
| **公司综合研究** | **未找到** | — | 试了 2700+ 个命名组合（`company-*`/`listed-company-*`/`corporate-*`/`comprehensive-*`…）全 404 |

「公司综合研究」的包名需要从 SkillHub 详情页的「复制提示词」里取（那行会带
`investoday-api skill install <包名>`）。**不猜**：猜错的包名会装出一个 404，看起来像「Skill 不存在」。

### 8.2 每个 Skill 实质是什么：接口清单 + 5 步框架 + 输出结构

| Skill | 它要的接口 | 框架（5 步） | 有没有「禁止买卖点」 |
| --- | --- | --- | --- |
| 个股异动 | `stock/basic-info`、`stock-quote/realtime-merge`、`index-quote/realtime`、`news/entity-related`、`research/sentiment`、`announcements` | 定异动方向与强弱 → 大盘环境 → 板块共振 → 公司自身因素 → 主导归因 | **没有**（它允许给归因结论） |
| 估值 | `stock/basic-info`、`finance/valuation`、`valuation-hist`、`val-indicators`、`profit-ability`、`growth-ability` | 定估值口径 → 当前环境 → 历史位置 → 与基本面匹配 → 综合 | **有**（严禁买卖点/目标价/止损） |
| 技术 | `stock-quote/realtime-merge`、`str-trend-ind`、`price-vol-ind` | 市场状态 → 趋势 → 位置与波动 → 波动区间与风险边界 → 量能与资金 | **有**（严禁任何操作依据） |
| 热点事件 | `research/sentiment` | 提炼事件主线 → 解释逻辑链 → 机会与风险方向 → 后续观察 | 没有（但结论只到「方向」） |
| 财务 | `stock/basic-info`、`profit-ability`、`growth-ability`、`income-statements`、`cash-flows`、`balance-sheets`、`financial-strength` | 财务画像 → 赚钱能力 → 利润质量与现金流 → 成长持续性 → 财务安全性 | 没有 |
| 消息解读 | `stock/basic-info`、`news/entity-related`、`research/sentiment`、`report/stock-forecast-ratings`、`stock-quote/realtime-merge` | 识别核心事件 → 情绪与影响层级 → 机构是否验证 → 市场是否响应 → 综合 | 没有 |
| 行业产业链 | （只给分层规则，不列接口） | 产业链分层 → 上下游标的 → 行业空间 → 竞争结构 → 风险 | 没有 |

**结论**：7 个 Skill 里 6 个是「提示词」；它们的真实价值是**告诉你该看哪些接口、按什么顺序看、
以及一张阈值表**，而不是数据本身。

### 8.3 可以直接抄的两张阈值表

财务分析（原文，可判定）：

| 条件 | 结论 |
| --- | --- |
| ROE > 15% 且 净利率 > 10% | 盈利能力较强 |
| 营收增速 > 20% 且 净利润增速 > 20% | 高成长状态 |
| 资产负债率 > 70% | 杠杆偏高 |
| 利息保障倍数 < 2 | 偿债缓冲较弱、高风险 |

估值分析：

| 条件 | 结论 |
| --- | --- |
| PEG < 1 且 净利增速 > 20% | 成长数据强于估值倍数 |
| PEG 1 ~ 1.5 | 成长与估值大体匹配 |
| PEG > 2 | 市场预期要求偏高 |
| PE/PB 历史分位 < 30% / 30~70% / > 70% | 历史较低 / 中枢 / 较高 |

这两张表是本轮最实用的东西：它们全是可判定的数字条件，可以直接写进事实表当判定文字
（「ROE 8.2%（低于 15%，谈不上强）」这种），不需要模型自由发挥。

### 8.4 七个维度里，哪些本站已有、哪些只有它有

| 维度 | 本站已有（免费、且更硬） | 只有它有 |
| --- | --- | --- |
| 异动归因 | 涨跌幅/振幅/量比、所属行业与概念板块当日涨跌、指数当日 | 个股相关新闻 30 天（公司维度 + 行业维度）、研报舆情 |
| 估值 | PE/PB/PS 及其历史分位（自己算的 6 年序列） | **PEG**、行业排名【0-100】、历史行业排名、盈利/成长/估值综合得分 |
| 技术 | 形态频率（非重叠样本 + Wilson 区间）、位置历史、持有期回撤、ATR、量比 | 它的观察清单（可抄，不必买） |
| 财务 | 无 | 三表、ROE/毛利率/增速/利息保障倍数 + 行业排名 |
| 消息 | 公告标题 + `riskType`（解禁/减持/立案…） | 新闻正文、研报舆情、评级变动 |
| 热点事件 | 涨停池、板块榜（能看出「今天什么在涨」） | 研报舆情里的主题聚类 |

### 8.5 成本：并集一次约 69~89 额度

按「把 7 个维度都覆盖」算（去掉本站已有可替代的实时行情/技术指标/指数实时）：

```
L1  stock/basic-info 1 + holder-cnt 1 + special-notices 1                     = 3
L2  finance/valuation 2、valuation-hist 2、profit-ability 2、growth-ability 2
    financial-strength 2、industry-compare 2、三表 6、val-indicators 2
    daily-fund-flows 2、margin-trades 2、dt-details 2                          = 26
L4  report/stock-forecast-ratings 10、announcements 10、news 10、sentiment 10  = 40
                                                              合计 69 次/点击
```

新闻与舆情那 20 次是最大的一块：**去掉它 49 次，加上它 69 次**。
¥12.9/5000 次 → 49 档能点 102 次，69 档能点 72 次。

### 8.6 所以怎么用它们：抄维度、抄阈值，不抄结论

1. **把 7 个 Skill 的维度固化成本插件的一次输出**：异动归因 / 估值 / 技术 / 财务 / 消息 / 热点 /
   行业，每节都只写「事实 + 阈值判定」，五问结论仍由我们自己的骨架出。
2. **财务那 8 个接口（L2）优先接**：它是 7 个维度里本站唯一完全空白的，而且便宜（2 次/个）。
3. **新闻与舆情做成开关**（默认关）：+20 次/点击，价值在「注意什么」与「异动归因」，但不该默认烧。
4. **不装它的 Skill 包**：装了也只是拿到同一份提示词，还要额外维护 `investoday-api` CLI 与一份明文 key。
   真要在聊天里用，再单独装、单独申请一把 key。

**待用户确认两件事**（见对话）：「公司综合研究」的安装命令；新闻/舆情是否进默认档。

## 9. 拿到全量 11 个 Skill 之后（2026-10-21 21:20）

用户把 SkillHub 的完整清单贴了过来，11 个全部拿到（上一节少的那一个就是 `investoday-stock-research-interpretation`）。
**这一节取代 §8.1 里「公司综合研究未找到」那句**。

### 9.1 完整清单与各自实质

| 中文名 | 包名 | 包内 | 核心接口 | 步骤 | 禁买卖点 |
| --- | --- | --- | --- | --- | --- |
| 公司综合研究 | `investoday-stock-research-interpretation` | **SKILL.md 26 KB** + HTML 报告模板 47 KB + Markdown 模板 11 KB + 合规边界 + 可视化标准 + 数据参考 18 KB | `basic-info`、`report/stock-forecast-ratings`、`research/sentiment`、**`report/vector-search`** | 9 步 | 否（但「评级/目标价只作机构口径展示」） |
| 股票估值分析 | `investoday-stock-valuation-analysis` | SKILL.md 12 KB | `finance/valuation`、`valuation-hist`、`val-indicators`、`profit-ability`、`growth-ability`、`basic-info` | 5 步 | **是** |
| 股票技术分析 | `investoday-stock-technical-analysis` | SKILL.md 13 KB | `stock-quote/realtime-merge`、`str-trend-ind`、`price-vol-ind` | 5 步 | **是** |
| 个股财务分析 | `investoday-stock-financial-analysis` | SKILL.md 10 KB | `profit-ability`、`growth-ability`、三表、`financial-strength`、`basic-info` | 5 步 | 否 |
| 个股异动分析 | `investoday-stock-anomaly-analysis` | SKILL.md 10 KB | `stock-quote/realtime-merge`、`index-quote/realtime`、`news/entity-related`、`research/sentiment`、`announcements`、`basic-info` | 5 步 | 否 |
| 个股消息解读 | `investoday-stock-message-analysis` | SKILL.md 10 KB | `news/entity-related`、`research/sentiment`、`report/stock-forecast-ratings`、`stock-quote/realtime-merge`、`basic-info` | 5 步 | 否 |
| 热点事件解码 | `investoday-hotspot-event-decoding` | SKILL.md 8 KB | `research/sentiment` | 4 步 | 否 |
| 板块研报解读 | `investoday-sector-research-interpretation` | SKILL.md 7.7 KB | `research/sentiment`（板块/概念口径） | 4 步 | 否 |
| 市场行情播报 | `investoday-stock-market-broadcast` | SKILL.md 8 KB | `market/change-ratio-status`、`index-quote/realtime` | 4 步 | 否 |
| 基金综合诊断 | `investoday-fund-comprehensive-diagnosis` | SKILL.md 14.9 KB | 9 个 `fund/*`：基本信息、业绩归因、同类平均、现任经理、资产/股票持仓、持仓行业涨幅、费率、分红 | 6 步 | 否 |
| 今日投资金融数据 | `investoday-finance-data` | **基础包 212 KB**：SKILL.md + 100 多份按域拆的接口文档 | 全部 294 个 | — | — |
| （另）行业与产业链 | `investoday-industry-analysis` | SKILL.md 4.5 KB | 只给分层规则 | 5 步 | 否 |

### 9.2 最重要的发现：`report/vector-search`（研报原文 RAG，L4×10）

「公司综合研究」这份 26 KB 的 SKILL.md 是整套里唯一的**母技能**，它默认产出一份
HTML 可视化报告（模板 47 KB），而它真正的弹药是两个 L4 接口：

```
POST /report/vector-search   参数 stockCode + query + topK
   返回 reportId / pubDate / chunk（研报原文片段）/ page / blockStart / blockEnd
POST /research/sentiment     参数 stockCode + beginTime/endTime
   返回 核心内容 / 分析观点 / 投资机会 / 投资风险 / 情绪偏向 / 综合得分(-5~5) / 关键事由 / 关联度(1~6)
```

**这才是「像基金经理」缺的那一块**：我们前面接的全是数字（PE、资金流、目标价），
而基金经理讲一只票时会说「研报里提到毛利率下滑主要是产品结构变化」——那句话在 `chunk` 里。
而且一次调用返回 topK 段，**10 次额度换来的是一批原文片段，不是一段**。

它自己给的边界也与我们一致：`评级、目标价、买入/推荐只可作为机构研报口径展示`。

### 9.3 十一个 Skill 分成四条线，只有两条跟「单只 A 股」有关

| 线 | Skill | 对「分析一只票」的作用 |
| --- | --- | --- |
| **个股数据线** | 估值、财务、技术、异动 | 直接补事实表：估值排名、ROE/增速/安全性、趋势量能、异动归因 |
| **个股研报线** | 公司综合研究、消息解读、热点事件、板块研报 | 只用两个接口（`sentiment` + `vector-search`）就能覆盖四份技能的弹药 |
| 市场线 | 市场行情播报 | 大盘播报；**本站涨跌家数/涨停池已覆盖，不接** |
| 基金线 | 基金综合诊断 | 用户持有一只 ETF（`sz159558`），这条线以后做 ETF 页签时用；9 个 `fund/*` 多为 L1/L2 |

### 9.4 成本重算（按「全档」= 数据线 + 研报线）

```
L1  basic-info 1 + holder-cnt 1 + special-notices 1                        = 3
L2  finance/valuation 2、valuation-hist 2、profit-ability 2、growth-ability 2
    financial-strength 2、industry-compare 2、三表 6、val-indicators 2
    daily-fund-flows 2、margin-trades 2、dt-details 2                       = 26
L4  forecast-ratings 10 + announcements 10 + sentiment 10 + vector-search 10 = 40
                                                              合计 69 次/点击
再加 news/entity-related 10（异动归因与消息解读要）                          = 79
```

四档给用户选：

| 档 | 内容 | 额度/点击 | ¥12.9/5000 可点 |
| --- | --- | --- | --- |
| 现行 | 估值序列 + 资金流 + 股东户数 + 研报预测 + 公告 | 29 | 172 |
| 数据档 | 现行 + 财务/排名/融资融券/龙虎榜/特别提示 − 估值序列 | 47 | 106 |
| 全档 | 数据档 + 研报舆情 + 研报原文片段 | 69 | 72 |
| 全档+新闻 | 全档 + 个股新闻 | 79 | 63 |

### 9.5 额度还没到，先把「验证」这一步做成一键

`tools/probe-investoday.mjs`：干跑只算账，加 `--yes` 才发请求。
12 个待接接口一次跑完 **38 次额度**，逐个打印第一行的真实字段与取值，专门用来核三件事：

1. 单位（ROE 是 8.2 还是 0.082）
2. 量纲（市值是元还是亿）
3. **方向**（`f2250Rk` 这种「排名【0-100】」越高是越贵还是越便宜）

跑完再写解析代码 —— 反过来（先写代码后对数据）就是照文档猜口径，本项目最忌讳的那类错。
额度一到，顺序是：`node tools/probe-investoday.mjs`（看清单）→ `--yes`（真打）→ 按实测写 `lib/investoday.js`。
- 本文件所有接口字段均来自 `openapi.json`，但**没有用真实请求验证过任何新接口**（额度耗尽）。
