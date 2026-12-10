# 药物安全分析 Agent (Drug Safety Analysis / Pharmacovigilance)

EviMed 平台药物警戒专项 agent —「安全性分析」Java 旧服务的 Python 重构。
当前已交付 **P2(骨架 + openFDA 数据层 + 输入归一)、P3(信号统计层)、
P4(LLM 分析链 + 报告生成)、P5(服务接入:REST + 出站 WS + evimed_runner)、
P6(OpenScience 开放域技能路由)**。

核心原则:**所有数字都来自确定性代码路径(openFDA + numpy/pandas),LLM 只做
文字解读与说明书对照,不参与任何计算**;任何失败场景都是显式类型化异常或带日志的
降级,没有 NPE 式裸 `KeyError`、没有静默吞异常、没有内部细节透传。

## 目录结构

```
药物安全分析agent/
├── safety_agent/
│   ├── core/                  # 配置 / 日志 / 异常体系 / 内存+磁盘双级 TTL 缓存
│   ├── openfda/               # openFDA live 数据层(httpx 异步;退避;双级缓存;label 查询)
│   ├── faers/                 # 冻结逐报告快照(同一 drug 对象绑定药名+ROLE_COD)
│   ├── drug_classes/          # 版本化类药定义 + 互斥比较/分层/起病时间引擎
│   ├── normalize/             # 药品名/ADR 归一(规则 + FAERS 词表优先,LLM 读法须经确认)
│   ├── signals/               # 信号统计层(纯 numpy/pandas;ROR/PRR/χ²/IC/EBGM)
│   ├── llm/                   # DeepSeek 异步客户端(flash/pro 双层;JSON 校验+修复重试)
│   ├── evidence/              # FDA label 对照(防编造校验)+ EviMed 指南检索客户端
│   ├── analysis/              # 六步编排管线 + overview 聚合 + interpret + CLI runner
│   ├── report/                # Markdown/CSV 渲染 + docx + pdf(LibreOffice)
│   └── api/                   # 服务接入层(P5)
│       ├── app.py             # FastAPI 路由 + 统一 {code,msg} 异常包装
│       ├── service.py         # ServiceContext:共享客户端/任务执行/轻量信号计算
│       ├── jobs.py            # 内存 job 注册表(阶段→progress 映射)
│       ├── ws_client.py       # 出站 Java WS 客户端(clientType=drug-safety-analysis)
│       └── oss.py             # OSS 报告上传(失败降级 base64)
├── tests/                     # pytest 离线单测 + 冻结 FAERS/论文回归基准
├── samples/                   # 真实管线样例报告(md+csv+docx+pdf)
├── start.py                   # 服务入口(uvicorn + lifespan 内 WS 客户端)
├── evimed_runner.py           # OpenScience specialist_jobs 契约适配器
├── requirements.txt  pytest.ini  conftest.py  .env.example  .gitignore
└── README.md
```

## 环境与运行

```bash
cd 项目代码/药物安全分析agent
~/.local/bin/uv venv --python 3.12 .venv
~/.local/bin/uv pip install --python .venv/bin/python -r requirements.txt
cp .env.example .env          # 填 DEEPSEEK_API_KEY 后启用 LLM;JAVA_WS_URL/TOKEN_URL 控制 WS

.venv/bin/python -m pytest tests/ -q     # 全部测试(无网络)
```

### 启动服务(REST + WS 并存)

```bash
.venv/bin/python start.py                    # 默认 0.0.0.0:6010;仅当 JAVA_WS_URL 非空时才启动出站 WS
.venv/bin/python start.py --no-ws            # 只起 REST(不连出站 WS,日志里的 port 是实际监听端口)
```

### REST 端点

| 端点 | 说明 |
|---|---|
| `GET /health` | `{"status":"ok","service":"drug-safety-analysis"}` |
| `POST /api/v1/adr/analyze` | body `{drug, reactions?, indication?, language?=zh}`。默认 202 `{"jobId"}` 异步;`?wait=true` 同步返回完整结果 JSON。`indication`(live 档)给出同适应证对照,见下;**`language` 只实现了 `zh`:`en` 被接受但报告与提示词仍是中文,不是英文模式** |
| `GET /api/v1/adr/jobs/{id}` | `{status: queued/running/succeeded/failed, progress, stage, error, result}`;未知 id → 404 `{code,msg}` |
| `GET /api/v1/adr/jobs/{id}/report` | text/markdown 报告;未完成 → 409 |
| `GET /api/v1/adr/jobs/{id}/report.docx` / `.pdf` | 文件流(产物在 `jobs/<id>/` 下) |
| `GET /api/v1/adr/signals?drug=&reaction=&indication=` | 轻量同步信号表 JSON(归一+2×2+指标,无概览/LLM);reaction 可逗号分隔,**最多 20 个、每个 ≤200 字符**,drug ≤200 字符;归一后去重;一个词归一失败不再让整个请求失败:其余行照常返回,失败的词列在 `unresolved`;每个输入词返回 `inputs[]`(query、normalized、method、confidence);`indication`(可选,live 档)额外给出同适应证 ROR/CI、IC025 与信号列 |
| `GET /api/v1/adr/classes` | 列出版本化类药定义、ATC 与成员 |
| `POST /api/v1/adr/classes/analyze` | body `{class_id,reactions?,role_codes?}`;冻结报告级 FAERS 上执行类药全流程;`?report=true` 返回 Markdown。PT 最多 20 项/每项 200 字符,受全局并发门限与 300s 超时保护 |

错误统一为 `{code, msg}`:400 归一失败 / 404 无数据或未知 job / 409 job 未完成 /
422 参数校验 / 429 openFDA 限流 / 502 openFDA 不可用;不透传堆栈与内部细节。

### 出站 WS 客户端

clientType=`drug-safety-analysis`,协议与其余 Python agent 一致:
`JAVA_TOKEN_URL` 轮询取 token → `websockets.connect(JAVA_WS_URL)`(显式 `proxy=None`
直连,规避 macOS 系统代理需要 python-socks 的问题)→ auth 帧 → 15s 心跳 →
按 parentId 分发会话。用户问题经规则提取药品名/ADR(「的ADR/的不良反应」等后缀剥离;
无后缀的「药的某反应」仅在该反应能确定性命中 MedDRA PT 时才拆分)。**CJK 处理链**:
提取的药名/ADR 词含中文时,经 `llm/fallbacks.py` 的 DeepSeek flash 翻译器
(极短 prompt、输出消毒、拒绝仍为中文的答案)译为英文通用名/MedDRA PT;
药名译文需经 openFDA 计数确认才提升为归一结果(ADR 译文见下节「ADR 术语归一」),
确认不了就保留原文、由管线给出明确"未检索到"——不静默、不猜词。
`finish.data.md` 为 OSS URL(OSS 未配置/失败时降级 base64 data URL)。
`MAX_CONCURRENT_SESSIONS` 控制会话上限。

### evimed_runner(OpenScience specialist_jobs 契约)

```bash
.venv/bin/python evimed_runner.py --request request.json --output-dir <dir>
# request.json: {"drug": 必填, "reactions": 可空数组, "outputLanguage": "zh"|"en"}
# 产物: safety-report.md/.docx/.pdf + signals.csv
# result.json: {"status":"succeeded","drug","reactions","report":"safety-report.md",
#               "signals":"signals.csv","artifacts":[...]};失败 status=failed 且退出码 1
```

EviMed 证据检索默认连接
`https://www.evimed.com/api-evimed/medicine-api/ai-api`。生产和本地均优先通过
`EVIMED_EVIDENCE_SEARCH_KEY_FILE` 注入仅所有者可读的密钥文件；也支持由受管密钥系统
注入 `EVIMED_EVIDENCE_SEARCH_KEY`，但禁止把真实密钥写入源码、示例或版本库。

### 一次性 CLI(不经服务)

```bash
.venv/bin/python -m safety_agent.analysis.runner \
    --drug atorvastatin --reactions myalgia,myopathy,rhabdomyolysis \
    --language zh --outdir samples/atorvastatin
```

### 跑一份完整分析(P4 管线,真实 openFDA + DeepSeek)

```bash
.venv/bin/python -m safety_agent.analysis.runner \
    --drug atorvastatin --reactions myalgia,myopathy,rhabdomyolysis \
    --language zh --outdir samples/atorvastatin
# 产出:report.md + signals.csv + report.docx + report.pdf(有 LibreOffice 时)
```

编程用法:

```python
from safety_agent.analysis.pipeline import AnalysisPipeline

pipeline = AnalysisPipeline(openfda=openfda_client, llm=llm_client,
                            evidence=evidence_client, on_stage=stage_cb)
result = await pipeline.run("atorvastatin", ["肌痛", "myopathy"])
markdown = render_markdown(result)   # 或 export_docx / export_pdf
```

## 当前阶段能力

### P2 数据层
`drug/event.json` search/count/total(药品/PT/日期/性别/年龄/严重性/结局/国别过滤)
+ `drug/label.json` 安全性章节;429/5xx 指数退避;内存+磁盘双级缓存(24h);
404→`NoResults`;非法聚合(如 `count=occurcountry` 未加 `.exact`)识别为查询错误
快速失败而非重试。可复现的报告级统计可配置 `FAERS_SNAPSHOT_PATH`:生产运行使用索引化
SQLite 快照(流式导入时按 case version 去重),JSON 仅用于小型回归夹具。分析在同一
drug 对象上同时匹配规范药名、`ROLE_COD` 与可选给药途径;目标药时间窗可与
背景报告时间窗分离(用于上市后目标药+全历史背景的论文设计)。live openFDA
聚合不具备此对象绑定能力,只作为明确标注的报告级近似。

**未配置 `FAERS_SNAPSHOT_PATH` 时不是静默降级**:`ServiceContext` 记录
`data_tier="openfda_live"` 与 `snapshot_status="faers_snapshot_not_configured"`
并在启动时告警;药物类别分析以同名错误码拒绝;`signals.csv` 首行、
`signal-provenance.json` 与 `result.json` 都带 `data_source` / `gps_prior_fitted` /
`snapshot_id` / `snapshot_sha256` / `extracted_at`,因此一次 live 档运行不会看起来
像冻结快照运行。仓库中尚无从 FAERS/AEMS 季度 ASCII 文件构建快照的 ETL——
`write_sqlite_snapshot` 只接收已解析的 `ReportRecord`;补齐 ETL 仍是待办。

**ROR/PRR 只有一份实现**:`safety_agent/signals/disproportionality.py`,入口是
`build_table_from_counts` + `analyze` + `evaluate`
(`tests/test_reaction_matching.py` 断言引擎内没有第二份)。平台侧的 MCP 工具
`adr_signal`(`OpenScience/runtime/mcp/evimed-research/public_sources.py`)另有一份
药名字段、角色过滤、卡方、零格规则与判定规则都不同的实现;该文件不在本仓库内,
统一为调用本引擎是平台侧的待办(积压 R055)。
年龄分桶使用 ICH `patientonsetageunit`(800–805)将年/月/周/日/小时统一到年龄区间,
并显式输出未报告性别、年龄和国家的桶。

### ADR 术语归一(2026-09-27)

2026-09-15 生产上一次 adr-analysis 运行 27 个作业失败 21 个:内置表只认 119 个 PT,
英文词没有兜底,一个词认不出整个作业就失败。现在的顺序(`normalize/adr.py`):

1. 中文内置表 `ZH_TO_PT`、英文临床同义词表 `EN_ALIAS_TO_PT`(每个值都必须是下述词表里的
   FAERS 词,`tests/test_reaction_vocabulary.py` 把关;此前有 7 个值是 FAERS 从不使用的写法,
   如 "peripheral neuropathy"——正确 PT 是 "neuropathy peripheral");
2. FAERS 反应词表 `safety_agent/data/faers_reaction_terms.json`(11,703 个 PT 字符串,取自
   openFDA 的 `patient.reaction.reactionmeddrapt.exact`):原词,或只差标点、美式/英式拼写、
   单复数的变体——每个变体都必须是词表里的词才算数,同一步命中两个不同的词则判为歧义、不选;
3. 词表之外的英文词:openFDA 按该词 `.exact` 计数 > 0 才采用(`openfda-confirmed`);
4. 同义词、俗称(中英文均可,如「心慌」「heart racing」)交给 DeepSeek flash 读成 PT,
   其答案须经第 1–2 步或 openFDA 计数确认才采用,否则只作为候选(`llm-unconfirmed`)。

一个目标 ADR 归一不了,只把它从目标 ADR 统计中拿掉并在报告「输入归一」表、
`degradation_notes` 和模块台账 `reactionMatching` 里列出候选;请求的 ADR 全部归一不了
才以 `NormalizationError`(附候选)失败。

词表再生成(匿名配额约 1000 次/天/IP;`OPENFDA_API_KEY` 或 `--api-key-file` 可提额):

```bash
.venv/bin/python -m safety_agent.normalize.build_vocabulary --budget 430
```

只收录 FAERS 报告里出现的 PT 字符串,不含 MedDRA 编码与层级。

### 范围控制进入 openFDA 的形式(2026-09-27)

2026-09-27 生产 adr-001(奥希替尼)两次失败:别名「泰瑞沙」进入查询,openFDA 对任何
非 ASCII 词都回 HTTP 400;去掉它后,`administrationRoutes: ["ORAL"]` 变成
`drugadministrationroute:"oral"`,而 openFDA 存的是 ICH E2B 途径代码("048"),
31,866 份报告被这一个过滤清空,报告却写成「FAERS 中未检索到任何报告」。现在
(一处实现:`openfda/queries.py` 的 `LiveDrugScope`,管线与 `/signals` 共用):

- 药名/别名只有拉丁字符形式才进查询(变音符折叠为 ASCII);非拉丁别名保留在
  `result.json` 的 `scope` 与报告说明里,归一后仍非拉丁的药名以 `NormalizationError` 拒绝;
- 给药途径按 `normalize/routes.py` 的闭合词表解析为途径代码(openFDA 字段规范原表,
  代码、名称、去括号名称与少量同义词如 `IV`、`口服`),词表外的途径在范围校验时即以
  列出可接受形式的错误拒绝;冻结快照同时匹配标签文本与代码;
- `suspectRoles` 映射到 `drugcharacterization`(PS/SS→1,C→2,I→3;四种全选即不过滤),
  结果里的 `suspect_roles` 是该过滤实际选中的角色;
- 过滤后为 0 而药名本身有报告时,错误信息逐步列出药名 → 角色 → 途径 → 时间窗的计数,
  指出降为 0 的一步,不再说「没有任何报告」。

### P3 信号统计
ROR/PRR 及 95%CI、χ²(Yates 可选)、crude IC + BCPNN IC025、GPS
EBGM/EB05(DuMouchel 1999 双伽马混合先验);EBGM 按 `exp(E[log λ])` 计算,
零病例使用原始 n=0 而非 Haldane 伪计数。`fit_mgps_prior` 提供全矩阵边际似然
MLE、多起点优化、拟合数据指纹与 prior ID;未注入 fitted prior 时报告明确标为探索性。
ROR/PRR/IC 的零格仍自动 Haldane-Anscombe 并打标;R/openEBGM oracle 与论文冻结
回归测试均为离线 CI。

### 类药信号挖掘

已内置 SGLT2 抑制剂、GLP-1RA 产品、PARP 抑制剂和 JAK 抑制剂四套
可版本化定义;成员与 ATC 根据本地 `ATC_DDD_Index_merged.xlsx` 校验,
品牌/通用名与排除的复方产品均显式记录。一次分析同时输出:

- 整类 vs 全 FAERS、成员 vs 全 FAERS、成员 vs 其余同类药、整类 vs 治疗领域对照;
- 共有/特有信号矩阵、SOC/SMQ/IME 映射覆盖率、单药/联合治疗分层;
- 起病时间的中位数/IQR/缺失数,以及各成员获批后首年敏感性分析。

类内成员与对照同时出现的报告从两组均排除并单独输出
`overlap_excluded`,避免非互斥队列污染 ROR。SOC/SMQ/IME 内置表只是论文回归子集;
生产完整编码需加载持版 MedDRA 和当期 EMA IME 清单,未映射项不会被猜测。
零暴露成员、零事件边际和零对照边际不进入 Haldane 校正,而是明确标为未估计;
SQLite v1/v2 仍可运行信号分析,但会明示降级跳过只有 v3 时间字段才能支持的 TTO。

### P4 分析链与报告
- **六步管线**:归一 → 病例概览(总量/年度趋势/性别/年龄/结局/国别/合并用药/
  适应症,约 40 个 count,缓存后零网络;一次分析冷缓存共约 56–60 次 openFDA 请求)
  → 目标 ADR 集(用户指定 + 自动候选)信号计算(共享边际,每个指定 PT 2 路新查询;
  自动候选在该药报告数前 100 的 PT 中排除非反应类后按 IC025 取前 10,
  事件总数取自 1 次背景 count 加个别罕见 PT 的补查)→ 说明书对照(+可选 EviMed 证据检索)
  → LLM 解读(Pro)→ 组装。配置冻结快照时病例概览、top PT 与四格表全部来自同一
  immutable snapshot;未配置时 live openFDA 结果显式携带 approximate binding。
  阶段回调(供 P5 进度推送)+ 总超时(默认 300s)。
- **降级策略**:无数据→`NoDataError` 业务异常;归一失败→`NormalizationError`(带候选);
  LLM 失败/未配置→降级为"仅统计结果 + 方法学声明"的报告;证据层未配置→报告内注明未启用。
- **说明书对照**:LLM(flash)判定已标注/部分标注/未标注并给原文引用句;**防编造校验**
  ——引用句必须在抓取文本中逐字定位(压扁匹配,容忍大小写/空白/符号差异;可定位到
  任意章节,因 LLM 常引用 SPL 标题),定位失败的引用剔除、无有效引用的阳性判定降级为
  未标注,并在报告中注明剔除数。
- **报告**:Markdown + signals.csv(同源)+ docx(python-docx)+ pdf(本机
  LibreOffice headless,每次独立临时 profile 支持并发;缺失则跳过仅告警)。结构:
  概览→输入归一→病例概览→信号表→重点 ADR 解读→说明书对照→循证证据→局限性声明
  →可追溯查询 URL/冻结快照 provenance 附录。报告输出数据源、同对象绑定语义、
  ROLE_COD、时间窗、统计版本、snapshot/prior ID,不再把 live suspect 查询称为 PS-only。

### 论文回归基准

- 离线基准位于 `tests/data/faers_regression/v1/`,现覆盖 semaglutide、osimertinib、
  metformin、tafamidis、olaparib、cefiderocol 和 famciclovir。
- 新增 17 个 PT 四格表面板,覆盖 ROR/CI、PRR/CI、χ²、IC/IC025、GPS EBGM/EB05、
  信号判定、排序一致性与声明式漂移。`analysis_coverage_matrix.json` 强制每个
  `AnalysisResult`/总览/信号字段都有论文或确定性契约测试负责。
- 类药金标另覆盖 SGLT2i、GLP-1RA、PARPi 和 JAKi 四篇论文;
  GLP-1RA 表 1 的成员 vs 其余同类药 ROR 逐项复现。论文摘要总数与表 1
  汇总数不一致、零单元格未校正等问题被保留为质控差异,不会被强行抹平。
- 论文值是已发表参考锚点,不是因果性金标准。原始季度库、MedDRA 版本、去重、
  药品角色、给药途径或 EBGM 定义不同时,回归必须标记为方法不兼容或漂移,
  不得用放大容差伪装精确复现。

## live 档的统计口径(2026-12-10 评审后)

- **暴露集是三个药名字段的并集**(`LiveDrugScope`,概览、管线与 `/signals` 共用):
  `patient.drug.openfda.generic_name` OR `patient.drug.activesubstance.activesubstancename`
  OR `patient.drug.medicinalproduct`(别名与品牌名挂在 medicinalproduct 上)。
  原先只在 generic_name 计数为 0 时才回退,而 generic_name 对阿托伐他汀只覆盖 47.7%
  (252,401 / 529,197),其余用了该药的报告被算进对照组。每次运行把各字段与并集的报告数
  写进 `result.drug_coverage`、`signals.csv` 首行与 `signal-provenance.json`,
  generic_name 低于并集 90% 时另写一条降级说明。
- **PT 类别**:`safety_agent/data/pt_categories.json` 是可编辑的闭合表(精确 FAERS PT,
  小写 → `product_issue` / `medication_error` / `use_issue` / `lack_of_efficacy` /
  `outcome` / `disease_course`),表外的 PT 都是 `reaction`。每个信号行带 `pt_category`;
  `is_signal` 仍是统计规则,`clinical_signal = is_signal 且 pt_category == "reaction"`。
  自动候选与 LLM 重点解读排除非反应类 PT;用户明确指定的 PT 不受影响。
- **自动候选按 IC025 排序**,不按报告数:取该药报告数前 100 的 PT,排除非反应类,
  各算一张 2×2,取 IC025 最高的 10 个。
- **同适应证对照**(`indication`,live 档,可选):药物组与背景同时限定为
  `patient.drug.drugindication:"<适应证>"`(报告级:报告里某个药品的适应证是它),
  每个 PT 另算一张 2×2,结果、CSV(`ROR_same_indication*`)和报告表都有对应列。
  冻结快照档不按适应证限定,会在降级说明里写明。
- openFDA 的 404("无匹配记录")缓存 7 天(新 FAERS 版本即作废)。

## 外部调用清单

| 服务 | 调用 | 何时 |
|---|---|---|
| openFDA drug/event | `count_total`(`limit=1`,读 `meta.results.total`)与 `count_terms`(`count=<field>`);另每个进程首次查询时问一次 `meta.last_updated` | 每次分析冷缓存约 56–60 次;404 缓存 7 天 |
| openFDA drug/label | 按 generic/brand 名查说明书,`limit=2..5` | 说明书对照、药名归一(品牌→成分)、合并用药剔除品牌名 |
| DeepSeek `/chat/completions` | flash:每个需要翻译的药名/ADR 词 1 次;flash:说明书对照 1 次(JSON);pro:解读 1 次(JSON,thinking) | 配了 `DEEPSEEK_API_KEY` 时 |
| EviMed 证据 API | `POST {base}/review/api/guide` | 配了 URL 与 key 时 |
| **Jev judge 网关(J20)** | `POST $EVIMED_JUDGE_GATEWAY_URL`,**发送用户输入的 ADR 原词和最多 254 个候选 PT 字符串** | 能导入 `evimed_judge`(specialist-adapter 镜像会复制 `项目代码/evimed_judge.py`)且配置了 `EVIMED_JUDGE_GATEWAY_URL` / `EVIMED_JUDGE_GATEWAY_TOKEN` 时;服务目录单独运行时它什么也不做 |
| 阿里云 OSS | `put_object` | WS 交付报告时 |
| Java token 与 WS | GET token、建 WS 连接 | `JAVA_WS_URL` 非空且未用 `--no-ws` 时 |

## openFDA 连通性结论(2026-07-20 实测,macOS arm64,无代理)

- `https://api.fda.gov` **直连可达**,单次 count 查询约 1–1.9s。
- `reactionmeddrapt.exact` 对大小写**不敏感**(2026-12-10 实测 "fatigue"、"FATIGUE"、
  "Fatigue" 均为 779,364);`.exact` 匹配的是整个字符串,不分词——不加 `.exact` 时 "pain"
  还会命中 "back pain"、"chest pain"(达罗他胺:728 对 160)。所有 live 反应计数
  (管线与 `/signals`)只在 `openfda/live_counts.py` 一处组装。
- drug/event 检索必须用全限定字段路径(`patient.drug.medicinalproduct`,
  裸 `medicinalproduct:...` 会 404);count 聚合文本字段必须加 `.exact`
  (如 `occurcountry.exact`,否则 openFDA 返回 500+illegal_argument_exception);
  数值编码字段(`patient.patientsex`)的 count term 是整数不是字符串。
- live openFDA 的单次 count 查询仍用于连通性与探索性筛查;由于数组字段无法绑定同一
  drug 对象,历史实测值不再作为 PS-only 或论文级验收结果。论文级结果必须来自冻结
  逐报告快照并携带 snapshot hash。

## 样例报告(samples/,真实管线产出)

- `samples/atorvastatin/report.md`(13 个 PT 信号表、说明书对照三项均已标注并附原文引用)
- `samples/rituximab/report.md`(11 个 PT;pneumonia 信号筛查)
- 每份含:真实 ROR/PRR/χ²/IC/EBGM 数值表、signals.csv、docx、pdf、可追溯查询 URL。

## P5 冒烟结论(2026-07-20 本机实测)

- REST:`/health`、同步/异步分析、报告下载链路均已跑通。历史 metformin 数值来自
  live openFDA 报告级近似,仅证明服务链路可执行,不再作为科学正确性验收值;
  异步 202→jobs 轮询→succeeded(progress=100)→ /report、/report.docx、/report.pdf 均 200;
  未知 job 404、缺参 422 均为 `{code,msg}`。
- WS:token 一次获取成功,auth 帧发出后收到系统消息「认证成功,客户端ID:
  drug-safety-analysis-c8ebd86e」,与 HTTP 并存。(websockets 需显式 `proxy=None`
  绕开 macOS 系统代理对 python-socks 的依赖。)
- runner:metformin 真实跑通,`result.json status=succeeded`,四件产物齐全,退出码 0。

## OpenScience 开放域接入与后续验收

- **P6 已完成**:OpenScience 注册直接管理工具 `evimed_drug_safety_analysis`,通过
  `adr-analysis` Skill 的意图描述在药物不良反应、FAERS 信号与药物警戒场景中触发;
  执行链固定为 capabilities → start → poll,产物为报告、`signals.csv` 与任务证据。
- **P7 待生产凭据后完成**:逐入口(REST×4、runner、WS、开放域)执行真实任务验收与
  缺陷对照销号。代码回归不等同于生产实调用;只有注入真实 EviMed 证据凭据并产生
  新的终态任务回执后,才可声明该证据层和开放域药物安全链在目标环境已生效。
- 已知限制:未配置 fitted GPS prior 时 EBGM/EB05 仅供探索;live openFDA 无法同对象
  绑定目标药、suspect role 与给药途径,合并用药角色也只能在冻结逐报告后端精确计算;
  EviMed 证据检索层需
  配置 `EVIMED_EVIDENCE_SEARCH_KEY_FILE` 或受管 `EVIMED_EVIDENCE_SEARCH_KEY` 才会启用;
  job 存内存,服务重启后历史 job 404(设计如此)。
