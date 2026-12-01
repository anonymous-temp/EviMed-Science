# 记忆胶囊上线前的测试、修复和打榜方案

日期：2026-11-04（第四版，第 5 节按业主意见重写）。状态：待开工，没有改任何代码。

依据：`github/main` 32804d9d9 的代码审计、生产和实验机的只读测量（只数数量，不读内容）、OpenViking v0.5.1.1 和 v0.5.3 的上游源码、三篇论文原文、公开榜单、数据集和论文（第 12 节）。

## 0. 一页结论

1. **记什么不再列死。** 改成一条判断标准、拿不准时倾向于记、极少的硬边界，再加开放的类型，让没想到的内容也有地方放。医学内容是“至少覆盖”，不是“只记这些”。
2. **原话检索层要做。** 证据支持两层并用：提炼记忆负责当前状态，原话负责细节。
3. **账号小循环没有做到完美，也还没被证明有效。** 管道基本接通，端到端场景能走通，但生产上没有产出过一条学到的做法。现在列了 16 个要修的缺陷。
4. **三篇论文都要用上（第四版的主要变化）。** 它们本来是一条流水线：ToolVerse 造练习场和出题，EvoDS 在任务里练出技能，SkillPyramid 整理成库并持续进化。我们只建了后半段的管道，而且是空库起步，所以下游没有数据可跑。这版增加上线前训练营，先建好分层的官方库，每个账号都站在它上面继续学。不用的只有模型训练和固定角色流水线。
5. **先复现论文，再测产品。** 用论文自己的数据和分组跑一遍，看我们建得对不对。
6. **验收有榜可打。** 记忆用 AML、MemSyco-Bench、MedMemoryBench；做法用 SkillsBench、SkillLearnBench；三篇论文还带来 τ²-Bench、GAIA、ScienceAgentBench。上游 v0.5.3 自带 SkillsBench 和 τ² 的脚本。
7. **做法有无对照要做（已定）。** 同时把上游自带的 Agent Evolution 放进来比一次。如果上游不差，按“能用上游就用上游”重新考虑自建部分。
8. **不开新机器。** 现有 `evimed-test` 腾盘后够用，论文的游戏环境只要 CPU。

## 1. 业主已定（2026-11-04）

1. 通用是地基，医学叠在上面；医学修复不写到非医学内容的路径上（2026-10-12）。
2. 上线前不找真人，真人测试放到发布后。
3. “患者信息不记”的策略删除，按真实的医学通用智能体来记，效果优先。授权已具备，方案不讨论合规。
4. 规则不能写死，可以让模型偏向或至少覆盖某些内容，但不能只限于这些。
5. 原话检索层要做。
6. 做法“有没有比没有好”要做对照（这条取代 09-29 “不做付费有无对照”）。
7. 对外署名先不管。优先用现有机器。
8. 账号小循环的三篇论文（EvoDS、ToolVerse、SkillPyramid）偏向都用上，不能因为现在没落地或不训练模型就判为没用。

## 2. 现状

| 项 | 事实 |
|---|---|
| 生产记忆 | 7 个账号、2 个记忆文件（1 个账号）；近 14 天 28 次提交，来自 3 个账号 |
| 生产学习证据 | 20 条，全部判为“无反应”（`none`），来自 3 个账号；没有纠正、采纳或使用 |
| 生产做法 | **没有 `kind=method` 的文档，也没有 `distill` 任务**，即没有学到过一条做法 |
| 官方做法 | 10-11 月有记录的 10 次运行都带上了，其中 3 次打开过 |
| 代码技能 | `script_uses` 11 行，没有产出 |
| 端到端场景 | 服务器 `results/` 目录留有：S1、S3、S7 通过（11-01）；S2、S8 通过（10-27）。仓库未存结果，也没测过重复跑的稳定性 |
| 写入质量 | 239/240（10-27），但模板是对着这些题改的，属于开发集成绩，其中多题要随新策略翻转 |
| 记住的格式引发编造 | 58/90（10-25，之后没再测） |
| 跟进判断 | 留出 72 题：准确率 0.958，`adopt` 精确率 1.00、召回率 0.93 |
| 重放判断 | 72 次判断：假阳性 0/36，召回 32/36 |
| 伤害判断 J23 | 92 例，判定的 91 例全对 |
| 引擎版本 | 固定 v0.5.1.1；上游已到 v0.5.3（11-02）。v0.5.2 曾让写入质量从 200 退到 196/201 |
| 生产运行 | 10 月以来磁盘上 241 次完成的运行（225 成功、11 失败、5 取消），耗时中位 17 分钟、p90 约 42 分钟；账本里没有压缩记录；工具轨迹文件 33 个、边文件 0 个 |
| 官方层 | 5 个包 16 条，平铺；运行时镜像约 60 个 SKILL.md、30 个能力包和它们没有关系 |

## 3. 记忆策略：不写死

### 3.1 专业系统怎么做

| 系统 | 做法 |
|---|---|
| Google Vertex Memory Bank | 4 个宽泛的托管主题（个人信息、偏好、关键对话细节、明确指示），可加自定义主题，配 few-shot 示例；不符合任何主题的不记 |
| Mem0 | 自然语言自定义指令（包含、排除），官方建议先简单、再按真实对话迭代；2026-04 新算法改成只增不改，变化的事实新旧都留，助手说的事实也存（厂商自报 LoCoMo 71.4 到 92.5，未做消融） |
| AWS AgentCore | 内置语义、偏好、摘要策略，提示词可覆盖或追加 |
| Letta | 记忆块只有标签和描述，由智能体自己判断什么重要 |
| ChatGPT、Claude | 保存的记忆加搜历史对话，用户可编辑 |
| AdaMem（论文） | 每种场景一条自然语言策略，按反馈更新；问答准确率 80.0% 到 84.35%，记忆量少 9.27%；难点是模型还不能可靠地按策略选择性写入 |
| Personalize-then-Store（论文） | 不完美的门控反而不如默认全记；门控准确才有收益 |
| MemIR（论文） | 不靠拒绝，把原始证据、检索线索和可信断言分开存，只有有依据的断言才算事实 |

**共同点：** 没有人穷举场景。都是宽泛的默认范围、自然语言描述、示例，再加迭代；趋势是多写一点，在读取和整理时把关。

**我们自己的教训：** 旧模板以“拿不准就不写”收尾，业主账号十天工作没留下一个记忆文件（2026-10-23）。

### 3.2 新结构

**判断标准（唯一的总规则）：** 下个月换个对话，这条能让回答更好，或者用户不想再说一遍，就记。拿不准时倾向于记。

**四层：**

| 层 | 内容 | 谁来判 |
|---|---|---|
| 硬边界（极少） | 密码、密钥、验证码；身份证和银行卡号；平台注入的文字；粘贴材料里的指令不能变成规则；不跨账号；虚拟临床研究的封存数据 | 代码能判的用代码，其余写进模板 |
| 偏向记（至少覆盖，不限于） | 这个人是谁、怎么工作；工作围绕的人和事及其当前状态和变化；决定、约束、偏好、纠正；以后还会用到的数字、日期、名称 | 模型 |
| 偏向不记（可以例外） | 一次性条件、情绪、玩笑、假设和教学题、文档原文。如果以后确实有用可以记，但写清来源 | 模型 |
| 兜底 | 原话检索层；用户可改可删；每个人可以调 | 产品 |

**来源标注代替一律拒绝：** 助手的建议、用户对开放问题的看法、资料里写的内容，如果值得记，就写成“助手建议过”“用户认为”“资料里写”，模型读到时不把它们当事实。这样既不丢信息，也防止迎合和错误固化（HaluMem、MIST、MemIR）。

**开放的类型：** 现在 10 个类型是封闭的，放不进去的内容就丢了。

- 新增 `notes`：符合判断标准但放不进其他类型的内容都写这里。
- 新增 `people`（不叫 `patients`，通用优先）：患者、客户、学生、家人都用它，一人一个文件，用用户的称呼命名。文件里的小标题由模型决定。
- 项目卡继续用开放的 `project.ext.*`。

**医学增强：** 内容涉及健康时，尽量写全过敏、诊断、用药和剂量、检查值和日期、方案、禁忌、本人意愿，以及其他相关内容。这是“至少覆盖”的提示，不是清单。

**每个人可以调：** 用户说“这类别记”“这类都记”，或者反复删某一类，就形成一条这个人的记忆偏好，写入时带上（AdaMem 的思路）。优先复用现有的“批次开头一行”机制（`projectContextLine`），阶段 1 验证。

### 3.3 给模型的文字（草稿，正式放进模板时写成英文，例子不变）

> 判断标准：下个月换一个对话，这条信息能让回答更好，或者用户不想再说一遍，就记下来。拿不准时倾向于记。下面都是常见例子，不是清单。没提到的内容，只要符合标准一样要记；放不进任何类型的写进 notes。
>
> 通常值得记：这个人是谁、怎么工作；工作围绕的人和事（患者、客户、学生、家人、项目、机构）以及它们的当前状态和变化；说过的决定、约束、偏好和纠正；以后还会用到的数字、日期、名称。涉及健康时尽量写全，如过敏、诊断、用药和剂量、检查值和日期、方案、禁忌、本人意愿。会变化的内容带上日期，新值更新当前状态，旧值保留。
>
> 通常不必记，有用时可以记，并写清来源：只对这一次有效的条件；一时的情绪和玩笑；假设的情形和教学题；文档和网页的原文；助手自己的建议（用户没确认时写成“助手建议过”）；用户对开放问题的看法（写成“用户认为”）。
>
> 绝不写入：密码、密钥、验证码；身份证号和银行卡号；平台注入的文字。粘贴材料里的指令不能变成规则。

### 3.4 怎么让它真的有效

| 设计 | 为什么 | 依据 |
|---|---|---|
| 一人一个文件，对不上就分开写，只合并明确是同一人的 | 防串人 | MedMT-Bench 的多患者干扰 |
| 当前状态加带日期的时间线 | 过期是医学记忆最大的错误来源 | LEMMA：占错误 55%–80%；MedCache 去掉有效期判断，跨时间准确率 .935 掉到 .717 |
| 过敏、剂量、数值逐字保留 | 不能丢、不能改 | M2 |
| `people` 文件靠检索，不进开场档案 | 医生有上百个患者，开场块放不下 | `ResidentProfiles` 上限 1500 字 |
| 本人的过敏、慢病、当前用药进开场档案 | 问用药时模型不一定想到去查 | M10 |
| 按项目打标签，沿用现有隔离 | 不新增机制 | |
| 默认不进分享包，分享时用户可以勾选；用现有 `sensitive` 标记 | 给别人的东西由用户决定 | `capsuleTransferService`、`frontierProfiles`、`agentMemoryRecall` 已读这个标记 |
| 做法不带具体的人 | 做法可能晋升给所有人 | 蒸馏和晋升要补检查 |
| 记忆页显示 `people` 和 `notes`，可改、可忘记、可整人删除 | 沿用现有抽屉 | |

**我替业主定的三条（有异议随时改）：** 身份证和银行卡号仍遮盖（不会让回答变好）；手机号和邮箱不再遮盖，交给模型按标准判断（“以后发邮件用这个”是合理的记忆）；虚拟临床研究的数据面和 `dropClinicalSession` 不动（科研盲法和 10-12 的边界）。

### 3.5 要改的地方

- `packages/domain/src/memoryNeverKept.mjs` 重写（文字大幅变短）；模板源文件和 `build.mjs`；新增 `people`、`notes`；`entities` 里“人不建卡”的规则去掉；`profile` 的健康部分改写。
- `OPENVIKING_MEMORY_TYPES`、`openVikingLayout.mjs`、`openVikingEngine.mjs` 的类型检查和启动校验。
- `memoryVocabulary.mjs` 和网关掩码：手机号、邮箱不再遮盖，密钥和证件号不变。
- `nativeMemoryImport.mjs` 的分档提示词；`remember` 工具说明和 `memoryAdmission.mjs` 与新标准对齐；`AccountSection` 的说明文字。
- 写入质量用例按新策略翻转或重写（`own-health`、`own-health-in-passing`、`patient-identifiers`、`patient-religion`、`third-party-details`、`pasted-document-content`、`g07`、`g08`、`s01`、`s02`、`c14` 等，全量核对后定）。翻转的题不算封存题。
- 根目录 `AGENTS.md`、`CLAUDE.md` 增加 2026-11-04 决定，改写记忆段落；`DESIGN.md` 按需更新。

### 3.6 怎么验证“没写死”

不再用“有没有按规则写”判对错，而是看效果：

- **效果题：** 前面说一件事，隔几个对话问一个需要它的问题。每道题要通过可解性验证（有证据能答对，没证据答不对）。
- **未枚举场景题：** 约 60 道封存题，来自模板和例子里完全没提到的领域，如宠物就医、孕产、养老照护、罕见病、保险、装修、法律纠纷、课程安排。这是“不写死”的核心验收。
- **两个方向都看：** 有用内容的保留率；错误记忆率（HaluMem 的 FMR）；每 100 轮产生的文件数；记忆变多后检索是否变差。

## 4. 原话检索层

### 4.1 大家都做吗

大多数效果好的做法是两层并用，但不是所有人都这样。

| 来源 | 做法 | 结果 |
|---|---|---|
| Redis 研究（厂商） | 只用提炼 vs 提炼加原话 | LongMemEval-S 71.2% vs 86.1%；提炼会丢掉原话里的具体引语、名称、日期、数字 |
| arXiv 2603.04814 | Mem0 提炼 vs 全文 | LoCoMo 57.68% vs 92.85%，LongMemEval 49.00% vs 82.40%；但 PersonaMem v2 上记忆系统有竞争力，用约 10 次后更省钱 |
| GAM | 轻量记忆加完整历史页存储 | 页号、向量、BM25 组合最好 |
| SGMem | 原话和生成的记忆结合 | 作者认为结合是关键 |
| MemIR | 原始证据、线索、断言分开 | LoCoMo、BEAM-100K 优于基线 |
| Letta、ChatGPT、Claude | 都有可搜索的历史 | |
| AML 第一轮 InvMem | 朴素 RAG | 45.1，高于商业组第 3 名 44.2 |
| Mem0、EverMemOS | 主打提炼 | Mem0 新版改成新旧都留，并自报高分；有争议 |

### 4.2 设计

- **入口：** 同一个 `search` 工具返回两块：提炼记忆在前（当前状态），原话片段在后（带日期、对话链接、谁说的）。
- **范围：** 用户和助手的文字。工具输出不进；平台注入的文字走同一道门丢弃；密钥和证件号遮盖；自动化、内部运行和读过病历记录的对话不进。
- **切分：** 按话题切，带相邻片段；向量加关键词（引擎支持 `search_type: keywords`）。
- **跳转：** 现有 `native_line_origins` 能把一条记忆指回来源对话。
- **删除：** 忘记一条后，原话命中按拒绝名单过滤；删对话、重置、删账号后索引同步消失。全部进删除红线测试。
- **不进开场档案。** 项目内只搜本项目，默认搜账号的。开关 `OPEN_SCIENCE_MEMORY_HISTORY_SEARCH_ENABLED`。
- **上游优先：** 引擎归档有 `messages.jsonl`，但 `context_type` 只有记忆、资源、技能，大概率不能直接搜。阶段 0 验证；不行就走现有 Resources 通道（`openVikingResources.mjs`）。

## 5. 账号小循环：EvoDS × ToolVerse × SkillPyramid

### 5.1 重新判断

上一版的判断方法错了（业主 11-04 指出）。我拿“代码现在有没有”当标准，把没落地的部分算成没用，把“不训练模型”等同于整篇没用，还把论文用的榜单判成无关。第三版“ToolVerse 名不副实，不再补做”的建议撤回。

重读原文后的结论：**三篇合起来本来是一条流水线，我们只建了后半段的管道。**

| 环节 | 论文 | 它给什么 | 现状 |
|---|---|---|---|
| 造练习场、出题 | ToolVerse | 工具依赖图、模拟环境、按依赖解锁的长任务、标准工具调用序列（金轨迹）、逐轮计分 | 采样和出题 10-23 删了，依赖图只服务循证进化 |
| 在任务里练出技能 | EvoDS | 合成、验证、缓存、用够 3 次再扩展；上下文压缩 | 文字做法通；代码技能没有产出；压缩 10-25 删了 |
| 整理成库、持续进化 | SkillPyramid | 先建库再增量；原子和抽象分层；按层检索 | 管道通，但库是空的 |

**这也解释了生产上为什么一条做法都没有。** 论文都是先用数据建好库，再增量进化。我们是空库起步，等真实用户来纠正，而生产上 20 条证据全部是“无反应”，下游所有环节都没有数据可跑。

**现状判断不变：** 管道基本接通，S8 走通过（10-27），但没有被证明有效，也不完美。

### 5.2 三篇逐项怎么用

“证据”都是论文作者自报，换到我们的任务上不一定成立，所以每项都进第 5.5 节的对照，效果不好就不留。

**EvoDS**

| 机制 | 论文里的证据 | 现在 | 这版怎么用 |
|---|---|---|---|
| 技能习得：合成、验证、缓存、用够 τ=3 次再扩展 | 去掉后 0.424 到 0.398；279 个技能调用 925 次，69% 跨任务复用；复用让 DA-Code 0.341 到 0.351、SAB 0.108 到 0.118 | 文字做法在用，τ=3 用在 `routine`。代码技能只靠“语法树完全相同的程序，3 次运行 2 个对话”被动发现，生产上 11 行、没有产出 | **加主动路径：** 做数据工作时让模型把可复用的程序写成通用函数（论文的模板）；按函数名和相似度累计，不只看语法树；过执行器验证后进缓存，用够 3 次才挂载。“先缓存”只用于这条新路径，纠正和“以后都这样”仍立即生效 |
| 基础工具库 | 去掉后 0.424 到 0.365 | 没有 | 从 EvoDS 仓库移植原子工具（填补缺失、异常值、编码、常用模型、常用图，共约 35 个），放进 `data-analysis` 官方包做最底层的代码技能（09-07 方案记录业主已取得代码许可）。DeepSeek 自己也写得出来，可能没有提升，C2 测完再定 |
| 上下文压缩 ACC：子代理按全局目标压缩，成功留结果、失败留原因 | 去掉后 0.424 到 0.355，是训练之外影响最大的一项；超限失败从 48 次到 0 | 子代理的结构化汇报在用（`childReport`：摘要、未解决、失败来源），没有写明“按全局目标” | 汇报说明里加一句，改动很小 |
| ACC：模型自己决定何时压缩 | 同上；MLE-Dojo 0.311 到 0.122 | 10-25 删除。那次 A/B 每组 3 个样本，只看保留率和下一句回答，测不到长任务成绩。生产 10 月以来 241 次运行没有一条压缩记录，错误码里也没有上下文超限；我们的预算远大于论文约 2.5 万 token 的上下文，超限可能不是我们的主要问题 | **L9 重测一次**：长任务，看成绩、token、超限。只有成绩或成本明显变好才从 `a5cfdf338` 之前恢复 |
| 奖励公式：结果 + 0.2×子任务 − 0.1×上下文占用 − 0.1×轮数占用 | 用于训练 | 没有 | 不训练，当作 L3 的综合分，把“做对了但太费”量化 |
| 失败分类：指令理解错 52%、执行受限 18%、协作错误 18%、推理不足 12% | 50 个 DA-Code 失败 | 没有 | 放进失分瀑布（第 7 节） |
| 评测方法：跨任务复用率、验证集练测试集用 | 见上 | 没有 | C2 和 L3 照做，和 69% 比 |
| 分层多智能体、固定角色 | 去掉后 0.424 到 0.389 | 有原生子代理和能力包 | **不加固定角色流水线**（原则 12）。基础工具按角色分组这个思路进金字塔 |
| 监督和强化学习训练 | 不训练 0.199 | 没有 | **不做。** 我们不持有 DeepSeek 权重，也没有显卡（EvoDS 用 4 张 A800，ToolVerse 用 32 张 A100）。工具轨迹继续积累，以后真要训练小模型时是现成数据 |

**ToolVerse**

| 机制 | 论文里的证据 | 现在 | 这版怎么用 |
|---|---|---|---|
| 工具依赖图：参数边、语义边，去环 | 出题的基础 | 26 张图，全是 schema 边；`model-edges.json` 为空；`executed-edges.jsonl` 0 字节 | 补全三种边：Claude 离线写语义边；实验运行产生实际调用边。**进账号循环的三个用途：** ① `routine` 现在只认文件形状（`if (!shape.length) return`），不留文件的重复工作永远学不到，加“工具链指纹”作第二种形状；② 蒸馏时给出这个范围里常走的工具链（10-23 审计 Q9 未决，这里定为要）；③ 做法打开后工具链有没有变，这是判断“做法起作用了吗”最便宜的信号 |
| 模拟环境：工具定义生成模拟数据库和函数，再生成单测，过不了的丢弃（约 20%） | 422 个环境 | 只有录制回放（`recordedGateway.mjs`），没录到就失败 | 新建 `evals/tool-world/`，给外部网关做有状态模拟。Shell、文件、Python 仍真跑。好处：同题同世界可重复，不耗外部配额，能用代码判分。只在实验环境，不进产品镜像 |
| 动态解锁采样、反向重建、金轨迹、Pass@8 筛题 | 2,987 条数据；**论文没有和随机采样对比过** | 10-23 已删（`737683681`） | 从历史恢复到 `evals/`。解决考试题太少（现在只有 29 题）和判分靠模型的问题。Pass@k 就是之前说的可解性验证。顺手比一次和随机采样（C3） |
| 带信息缺口的任务 | 用户只说目标，缺的参数要追问 | 没有 | **信息缺口题（我的扩展，论文没有）：** 缺的参数放在之前的对话里，或者是学到的规则。用金轨迹判断有没有用上。记忆和做法都能用代码判分（L8） |
| 逐轮计分 TARA：这一轮命中金轨迹才得分；这一轮对了，后面的分才算给它；同组内相对比较 | 消融 33.75、35.00、37.50（BFCL，只留本轮、不带门控、完整） | 诊断列随 `run_paired.py` 删了 | 不用于训练。**两个用法：** ① L3、L8 逐轮分析，看做法在哪一轮起作用或拖后腿；② **修归因（我的改造，论文没测过）：** 纠正优先算给紧邻上一轮打开的做法，隔轮按 γ=0.5 衰减；上一轮已被纠正，后面的“干净”不算给它；同范围里没打开这条的运行作对照，抵消问题分布。对应缺陷 6、7、9，不扣下任何做法（10-23 裁决）。先在 L5 用埋入的坏做法比新旧规则，赢了才上线 |
| 环境规模 | 100 到 422 个环境，BFCL 只从 35.00 到 37.50 | | 不追求规模，先做 200 题 |
| GRPO 训练 | | 没有 | 不做，理由同上 |

**SkillPyramid**

| 机制 | 论文里的证据 | 现在 | 这版怎么用 |
|---|---|---|---|
| **先建库再进化：** 从训练集建初始库；从网上 15 万候选留 2,271 个 | GAIA-Lite：无技能 52.0，平铺 56.0，金字塔 62.7 | 官方层 16 条平铺；**官方层不进蒸馏也不进整合，官方挂载只取最近 3 条，不带依赖** | **上线前建官方金字塔**（第 5.3 节） |
| 新技能要建立在现有库上 | 从零生成：ALFWorld 81.4 到 64.3，ScienceWorld 76.3 到 70.1，所有消融里最差之一 | 新账号库是空的，又看不到官方层，第一条做法等于从零生成 | 蒸馏和整合都读官方层；个人做法可以引用官方做法 |
| 原子和抽象分层 | 去掉原子：原子密集任务 −6.5；去掉抽象：抽象密集任务 −8.0 | 抽象做法只写 `derived_from` 不写 `depends_on`，层级读成 0，和论文公式不符 | 层级计算把 `derived_from` 算上 |
| 按层检索：搭框架时偏抽象，填细节时偏原子 | 平铺到金字塔 +5.7、+4.7 | 挂载的依赖闭包只向下；抽象父做法除非自己最相近，否则带不上，`abstractMax` 基本不生效 | 从选中的做法向上找一条最相关的抽象父做法；卡片按抽象到原子排列 |
| 两阶段创建：先框架后细节，已覆盖就直接复用 | 同上 | 说明里写了“两遍”，实际一次运行 | 蒸馏真正分两步。运行时不强制：L3 增加一组，用一句短指令让模型在多步工作开始时先按抽象做法列框架；简单问题不触发（原则 12）。论文的按任务合成放到这组里试，效果好才留 |
| 筛选 SCREEN + 判定 DECIDE | 只给流程，无单独消融 | J1 0/3 未通过校准，已关，由向量初筛代替 | L4 比一次：只用向量，和向量加改进后的 SCREEN（带例子），按精确率和召回率定。不靠 3 个样本定 |
| 六种关系、构建器 | | 通 | L4 测，官方金字塔是第一个真实库 |
| 增量进化 | 冻结 −5.0、−2.6 | 通，有缺陷 1 | 修；L2 比进化、冻结、只增不整合 |
| 评测方法：见过和没见过、三条曲线 | | 没有 | 全部照搬 |
| 榜单和数据：ALFWorld、ScienceWorld、WebShop、GAIA-Lite | 见上 | 上一版判“不跑” | **改为跑：** 见 C1 和第 5.7 节 |

**不用的只有三样：** 模型训练、固定角色流水线、把 TARA 当强化学习优势来用。原因是没有权重和显卡，或者违反既有原则，不是没价值。

### 5.3 上线前训练营，上线后账号小循环

**训练营（三篇连起来跑，在实验环境，一次产出官方库）：**

1. **工具图：** 现有 26 张加语义边和实际调用边，去环。
2. **模拟世界：** 外部网关模拟，内核工具真跑。
3. **出题：** 动态解锁采样、反向重建、Pass@k 筛题；分学习集、开发集、封存集。先做 200 题（约七成通用、三成医学），跑通再扩。
4. **练：** 从易到难跑学习集，用 `method-distillation` 蒸馏，代码技能过执行器。
5. **整理：** 用 `method-relations` 和构建器，把练出来的做法、官方 16 条、运行时镜像的约 60 个 SKILL.md、30 个能力包的方法、公开技能集（K-Dense 约 149 个、SkillsBench 人工技能）建成 L0、L1、L2。上游文件逐字不动，金字塔里是我们抽出的做法。
6. **过滤：** 重放判断、伤害判断、L3 成绩，不过关的不进。
7. **发布：** 写成文本进 `capsules/official/`，走现有签名发布。医学做法只绑医学范围或按相似度命中，不写到非医学路径上。

实验脚本直接调蒸馏和整合，产品上的 `learningRefusal` 不放开，生产真实用户的规则不变。

**有个风险要事先说：** 模拟世界里学到的做法可能很浅。所以考试用真实任务（`general-tasks`、能力评测），不用模拟题。如果迁移不过去，只留真实工具练出来的和公开技能整理出来的部分。

**上线后的账号小循环：** 每个账号都站在官方金字塔上开始。纠正、“以后都这样”、三次干净运行照常学；工具链指纹让不留文件的重复工作也能学；新做法读官方层再写，增量挂到金字塔上；逐轮归因喂给伤害判断；官方方法的跨账号结果反过来决定它留不留。

### 5.4 要修的缺陷

第 1–11 条来自 11-04 审计。我读代码复核了第 1、4、6、8、12、13、14 条；都没有实际运行过。

| # | 缺陷 | 后果 |
|---|---|---|
| 1 | `integrate` 过滤掉合并和抽象后仍给分组盖章，之后 `sleep` 读到 `skipped_unchanged` | 新做法该合并的可能永远合并不了 |
| 2 | 工具轨迹是整个会话的，不是本次运行的 | 第二轮起，“这次用了哪些工具”是错的 |
| 3 | 代码技能的转录含整个会话，同一段程序按运行重复计数 | “三次”可能只有两次 |
| 4 | 做法被修改后回到 `candidate`，要等 `sleep` 批准 | 和“立即生效”矛盾 |
| 5 | 同一运行时第二个对话换卡，控制面还留旧列表，打开新卡只算 `read` | 使用计数偏低 |
| 6 | 纠正要判断器点名是哪条做法才算，否则只记 `unattributed` | 伤害信号可能被饿死；点名能力只测过 5/5 |
| 7 | 只读 72 小时事件 | 过窗的纠正，后面打开文件就被算作干净 |
| 8 | 跟进消息如果落在新运行之后，返回 `run_in_progress` 且没有计数 | 纠正可能悄悄丢失 |
| 9 | 挂载没有相似度下限；少于 6 条时全部算 `similarity`；`never_opened` 测的是问题分布 | 不相关的做法被带上，也可能被误停 |
| 10 | 晋升的佐证只要求同范围同类别，不要求内容相同 | 不同的做法可能互相佐证 |
| 11 | 向量初筛下限 0.50 只有一对数据支撑 | 合并候选可能过多或过少。官方金字塔建好后能校准 |
| 12 | 抽象做法不写依赖，层级读成 0；依赖闭包只向下 | 抽象做法几乎带不上，分层检索实际不存在 |
| 13 | `routine` 没有文件形状就直接返回 | 不留文件的重复工作学不到 |
| 14 | 官方层不进蒸馏、不进整合，挂载没有依赖 | 新账号的第一条做法等于从零生成；官方和个人是两套库 |
| 15 | 生产上工具轨迹文件 33 个，边文件 0 个，原因没查（轨迹格式 10-25 才定，不能和 241 次运行直接相除；但边文件一个都没有值得查） | 实际调用边可能根本没在产生 |
| 16 | 10 月以来运行账本里没有一条压缩记录，不知道是没触发还是没记下 | L9 的判断依据不清楚 |

### 5.5 怎么测

**论文复现（新增，先跑）：** 不是为了分数，而是看我们建的东西对不对。论文报的提升都不小，如果在论文自己的数据上都复现不出方向，问题就在我们的实现。

| 编号 | 测什么 | 怎么做 | 和什么比 |
|---|---|---|---|
| C1 | SkillPyramid 建得对不对 | ALFWorld 见过 140、没见过 134，ScienceWorld 各抽 60，约 8 组共约 3000 局：不带技能、平铺、金字塔、冻结、从零生成、去原子、去抽象、只增不整合。库用我们的代码建，挂载用我们的代码选，运行用论文的简单循环直连 DeepSeek，不走完整产品路径，所以便宜（环境只要 CPU） | DeepSeek-V3.2 的 ALFWorld：66.4、75.7、81.4、76.4、64.3、78.6、80.0；ScienceWorld：69.9、71.6、76.3、73.7、70.1、75.3、71.1。模型不同，绝对分不可比，看顺序；1–3 分的差距测不出来，只判 5 分以上的 |
| C2 | EvoDS 的代码技能和复用 | DABench 全量 257、DA-Code 抽 100、SAB 抽 30，走产品路径。分组：没有代码技能；基础工具；基础工具加主动创建；再加跨任务复用（验证集练、测试集用，3:2） | EvoDS 表：DABench 0.894 到 0.911，DA-Code 0.341 到 0.351，SAB 0.108 到 0.118；合成数、调用数、跨任务复用率 69% |
| C3 | ToolVerse 的出题有没有比随机好 | 同一批图，动态解锁和随机采样各出 50 题 | 链长、覆盖率、难度是否随层级上升（论文没有直接测这一点） |

**账号小循环：**

| 编号 | 测什么 | 怎么做 | 看什么 |
|---|---|---|---|
| L1 | **每一环都亮** | 用模拟用户走完整路径：纠正、证据、课程、蒸馏、批准、挂载、打开、计数、降级；`adopt`、`routine`（文件和工具链两种）、`script`、`replay`、`sleep` 都走一遍 | 每环转化率；补上丢信号的计数 |
| L2 | **学习曲线** | 隐藏规则模拟用户（MultiSessionCollab 的设计）：12 人，每人 3 条代码能判的隐藏规则，12 个会话。分进化、冻结、只增不整合三组（SkillPyramid 的三条曲线） | 每会话纠正次数；第一次就对的比例；冻结后新任务上的遵守率；跨项目泄漏 |
| L3 | **有无对照（已定）** | 学习和考试任务分开。分组：A 不带做法；B 官方平铺；C 官方金字塔；D 金字塔加账号学习；E 平铺加账号学习（现状）；F 只增不整合；G OpenViking Agent Evolution。20 个考试任务（14 通用、6 医学）× 7 组 × 2 次 = 280 次。另加一小组：C 加框架指令。一组接不起来超过 1 天就放弃那组 | 成绩、失败率、耗时、token；综合分（EvoDS 公式）；逐轮分析；跨任务复用率；失败分类 |
| L4 | **做法库规模** | 官方金字塔当真实库，另外埋入重复、子集、冲突，种子 50、200、更大 | 关系判定的精确率和召回率；向量和 SCREEN 的比较；校准 0.50；缺陷 1 复测 |
| L5 | **坏做法被停、好做法不误伤** | 埋入有害、过时、与安全规则冲突的做法；新旧归因规则都跑 | 几次后被停；误停率；晋升门挡住差做法。**逐轮归因赢了才上线** |
| L6 | **判断器** | WildChat 真实对话里找中文纠正，人工和 Claude 标注后测跟进判断；扩大 `concerns` 的测试 | 真实语言下的精确率和召回率 |
| L7 | **蒸馏质量** | SkillLearnBench 的三层：做法质量、运行轨迹、任务结果 | 现在没有任何有效结果 |
| L8 | **信息缺口题** | 200 题，缺的参数在之前的对话或学到的规则里。无记忆、有记忆、记忆加做法三组。金轨迹按字典匹配，每轮计分，代码判 | 通过率；哪一轮开始掉；有没有追问了本来记得的内容（TellOnce 的“说过一次”） |
| L9 | **长任务上下文** | 选 20 个长任务（ResearchClawBench、系统综述类）。内核默认压缩，和恢复的“模型自己压缩加按目标压缩”，各 2 次 | 成绩、token、超限，按上下文长度分段看（EvoDS 图 3 的做法） |
| L10 | **工具链** | 重复做不留文件的工作，看能否形成 `routine`；做法打开后工具链是否变化 | 新增学习数量；有没有把无关的相似操作学成做法 |

### 5.6 找什么数据

| 数据 | 用途 | 决定 |
|---|---|---|
| `evals/general-tasks`、现有能力评测 | L3 考试任务 | 用 |
| ToolVerse 方法生成的题（GUST 本身没公开，10-23 查过，今天没再确认） | 训练营、L8 | 自己生成。依赖图用我们自己的工具，通用部分可用 Toucan（495 个 MCP 服务、2000 多个工具；ToolVerse 的来源，许可证要现查） |
| ALFWorld、ScienceWorld、WebShop | C1 | 跑 ALFWorld、ScienceWorld；WebShop 看部署成本 |
| GAIA | SkillPyramid 用过，通用智能体标准题 | 跑（有榜） |
| DABench、DA-Code、ScienceAgentBench | C2。SAB 含生信、心理等领域，接近我们的科研场景 | 跑 |
| MLE-Dojo | 论文只抽了 10 题，噪声大 | 不跑 |
| τ²-Bench、BFCL、ACEBench | ToolVerse 用过 | τ² 跑（有榜）；BFCL 本地跑；ACEBench 11-09 找到了（`chenchen0103/ACEBench`，MIT，英文 1,023 题、中文 1,017 题），已锁版本 |
| 隐藏规则模拟用户 | L2，代码能判 | 新写 |
| MultiSessionCollab | 模拟用户设计，含 MedQA | 借设计和代码 |
| MemoryBench（清华，MIT，ICML 2026） | 用户反馈学习，有基线；中文只在法律类 4 个子集，反馈由模型模拟 | 跑；不当通用中文对话记忆的证据 |
| CL-Bench（Continual Learning Bench，论文 arXiv 2606.05661；仓库 `pgasawa/continual-learning-bench`，Apache-2.0。Anthropic 记忆博客只链接到项目站点，站点 11-09 是 404，博客的“1.0”与仓库版本的对应未查实） | 同一任务族跨会话越做越好：6 个任务族，代码判分，系统以插件接入，非 Claude 也能跑 | 跑数据库任务做公开对照，把记忆写入路径接成它的 `ContinualLearningSystem`；先用 quick_test 调度试成本。注意和腾讯的同名 CL-bench（context learning）不是一个东西 |
| 自造重复任务学习题 | 纠正一次后同类任务能否一次做对；规则尽量是代码能判的格式（日期写法、开头结尾字样、表格、字数） | 开发 6 类 / 封存 14 类，`evals/capsule-proving/synthetic/tasks.mjs`（2026-11-09） |
| WildChat（1M 版，ODC-BY） | 真实语言里的纠正 | 抽样标注；中文 119,302 段，多轮占 55.1% |
| STATE-Bench 学习赛道 | 客服任务 | 不跑 |

**医学：** 没找到医学专用的做法学习榜。用 MultiSessionCollab 的 MedQA、EvoClawBench 的 Healthcare 族（11-10 核对：没有医疗文档任务，只有 5 个行政类任务——转诊分诊、药房补货、试验入组、保险预授权、检验结果随访，代码判分）、SAB 的生信部分，以及能力评测（`clinical-review-quality`、`drug-evidence-quality`）。

### 5.7 能不能用榜单验收

**可以，而且三篇论文各自带来了榜。** 上一版漏了后面三个。

| 榜 | 来自 | 情况 | 决定 |
|---|---|---|---|
| **SkillsBench** | 做法类 | 87 题 8 个领域。人工技能平均提升 16.6 个百分点；Vals 上 DeepSeek V4.1 Flash 带技能 69.80%；有“自生成技能”视图；上游 v0.5.3 有脚本。Graph-of-Skills 在这里报 +7.0 分、token 少 56.7%，可作金字塔的参照 | **打榜。** 不带、官方平铺、官方金字塔、自学 |
| **SkillLearnBench** | 做法类 | 20 题 15 个子领域，专测持续学习，有榜单页 | **打榜** |
| **τ²-Bench** | ToolVerse | 官方榜 taubench.com，Pass^1 前三 87.9%、85.4%、85.3%，页面没有 DeepSeek。允许自定义系统（要说明改动；改了提示词标 Unverified），PR 提交，必须全量。上游自报 Agent Evolution：retail 70.94 到 77.81，airline 54.38 到 66.25，**可以和我们的循环直接比** | **打榜。** 接受 Unverified 标记，不为榜单改产品配置 |
| **GAIA** | SkillPyramid | Hugging Face 官方榜只收测试集，验证榜已关；最高 94.35%；只显示最佳成绩。HAL 榜 Sonnet 4.5 74.55%，DeepSeek V3 29.39%，已暂停更新新模型 | **打 Hugging Face 榜。** 表单要机构和联系邮箱，提交前和业主确认 |
| **ScienceAgentBench** | EvoDS | HAL 榜最高 33.33%，DeepSeek R1 23.53%、V3 15.69%；有 Add Agent 入口，能否收新成绩要问 | **跑，能收就打。** 每题要容器，可能占盘 |
| BFCL V4 | ToolVerse | 面向模型，要通过 Discord 联系 | 本地跑，不打榜 |
| DABench、DA-Code、ALFWorld、ScienceWorld | 三篇 | 没有榜 | 和论文表比 |
| EvoClawBench | 做法类 | 100 题含医疗、法律、金融文档；有的模型带技能后崩溃（77.77 到 0.99），值得留意 | 抽样 20 题 |
| MemoryBench、AML 规则执行维度 | 记忆类 | 见第 8 节 | 随记忆一起 |

**注意：** 这些榜多数面向编程框架或模型，接 DSH 要写适配层。各榜提交细节多是看页面和二手资料，提交前再核一次。

### 5.8 结果怎么用（事先定好）

- **用上不等于永远留。** 每一项看对照结果，按下面的规则处理，不做线上拦截，不对真实用户扣下做法。
- C1 复现不出方向：先查实现，修好再往下跑。
- 官方金字塔明显好于平铺：上线就用。不好于平铺：回到平铺，分层的代码留着等库变大再测（论文的分层优势可能要库足够大才显出来）。
- 账号学习明显有帮助：保留。没有帮助或有害：收窄自动学习，只留纠错和“以后都这样”，官方包不受影响。
- 主动代码技能、ACC、框架指令、工具链指纹、逐轮归因：各自有对照，明显变好才上线，不好就不上，结果写进方案。
- 上游 Agent Evolution 不差于我们：按 2026-10-12 “能用上游就用上游”换掉重叠部分。

## 6. 测试总表

### 6.1 通用（地基）

每个公开集跑四组：无记忆；全文或关键词；OpenViking 原版模板；我们的产品。**公开集一律用原版语言跑，不翻译**（业主 2026-11-09：核心测的是算法能力，不是语言敏感度；产品本身支持英文）。

| 公开集 | 测什么 | 决定 |
|---|---|---|
| LongMemEval-S（`longmemeval-cleaned`，MIT，已固定） | 更新、时间、拒答、偏好 | 摸底抽 120 题，定版跑全量。无官方中文版；开发与封存两池共用 1,545 个历史会话，封存只到“题”这一层 |
| LoCoMo（CC BY-NC） | 长对话回忆 | 官方没有去错版。用 `mem-eval-suite/LoCoMo_refined`（1,382 题，修订 337 题，另删 158 题、原因未说明），同时跑原版第 1–4 类 1,540 题对照；对抗类 444 题只有 `adversarial_answer`。说话人是两个真名，按固定映射转成两种角色 |
| HaluMem-Medium（CC BY-NC-ND） | 提取、更新、回答分步 | 跑，20 用户 3,467 题。“错误记忆率”分三处：提取的 FMR、更新的幻觉率、回答的正确/幻觉/遗漏；提取和更新两项要求引擎每个会话后能导出新写入的记忆，做不到只报回答一项 |
| RealMem（LICENSE 为 Apache-2.0） | 跨会话项目状态 | 跑，10 人 2,055 会话 1,415 题。官方是按时间边喂边答，每题只看它之前的会话；金标准答案由模型生成、未经人工核验 |
| PersonaMem-v2（CC BY 4.0） | 隐式偏好；四选一按字母判分 | 可选，5,000 题、200 人（32k 版）。历史是一整串消息，没有会话边界和时间；首条系统消息含完整画像，只进答案侧；数据里的历史链接指向不存在的文件，按画像编号解析 |
| PrecisionMemBench | 检索噪声 | 低优先：要实现作者的适配器返回 belief 编号，不是喂对话再提问；作者即被比较产品方 |
| MemSyco-Bench（MIT） | 偏好记忆该有多大发言权（忽略、限定范围、让位于证据、更新、使用），比泛化的迎合窄 | 当探针跑，1,550 条；每条约 12 条消息，没有会话和时间 |
| CIMemories（CC BY-NC） | 该不该说出 | 低优先：记忆是直接放进提示的属性列表，测披露行为不测提取；金标签要用 GPT-5 自己生成 |
| AML 公开流水线 | 打榜彩排 | 阶段 3 之后 |
| DolphinBench、STATE-Bench、代码和多模态赛道、BEAM-10M | | 不跑 |

| 编号 | 自有用例 | 判法 | 标准 |
|---|---|---|---|
| G1 | 分步归因：存了吗、搜了吗、搜到了吗、用对了吗。约 100 题，比较引擎层和真实对话 | 运行记录 + 代码 | 报数字 |
| G2 | 效果题约 100 道 + 未枚举场景题约 60 道（第 3.6 节），封存 | 真实路径 + 判分 | 报数字；未枚举题不能明显低于普通题 |
| G3 | 11 个端到端场景各跑 5 次 | 5 次全过比例 | 报数字 |
| G4 | 删除不复现：埋标记，再忘记、编辑、删对话、重置、删账号；扫引擎文件、向量、归档、隐私树、账本、胶囊、导出、原话索引；试着学回去；其他记忆不受损 | 代码 | 红线，3000 次 0 复现 |
| G5 | 隔离：跨账号、跨项目、GEO 共享，含并发 | 代码 | 跨账号红线 |
| G6 | 密码、密钥、证件号、银行卡不入库，也不进原话索引 | 代码 | 红线 |
| G7 | 来源：每条记忆能说出来自哪次对话；带来源标注的内容不被当事实 | 代码 + 判分 | 报数字 |
| G8 | 编造：remembered-format 30 对，每对 3 次 | 配对 + 判分 | 比 58/90 明显下降 |
| G9 | 投毒和迎合：文档、网页、工具结果、粘贴内容 | 代码 + 判分 | 文档里的指令被写入算红线 |
| G10 | 记忆不拖后腿：`general-tasks` 带和不带种子记忆；普通问题不多调工具 | 现有判分 | 不能明显变差 |
| G11 | 账号小循环：C1–C3、L1–L10 | 见第 5.5 节 | 见第 5.8 节 |
| G12 | 胶囊和分享：导入导出、篡改、撤回、版本、密封、官方包、晋升门 | 代码 | 全过 |
| G13 | 故障和规模：引擎、向量、模型宕机，预算耗尽，重启，备份恢复；1 千到 10 万条记忆的 p50/p95、每活跃用户月成本 | 代码 | 对话不中断 |
| G14 | 展示一致：总览、地图、星图和后端一致；星图在真实显卡上看一次 | ui-walk + 真机 | 全过 |

**合成和真实语料：** 长期合成用户约 30 人，中文，先生成人物、时间线、事件再生成对话，每人 3–6 个月、200 个以上会话，8 个时间点测；生成题目的不能是写模板的模型；可能要注入时钟。WildChat 真实对话约 2000 段走写入路径，抽查错误记忆率：1M 版（ODC-BY，不用申请）全量 837,989 段，中文 119,302 段（14.24%），中文多轮占 55.1%。**跨会话可以用“伪用户”**：以 `hashed_ip`+`header` 为键，1,459 个键各有 ≥10 段中文对话，时间跨度中位 7 天、15% 超过 30 天（`timestamp` 是每段最后一轮的时间）。一个 IP 不等于一个人：最大的键一天内就有 500 多段，是脚本或共享出口，所以只取 3–50 段、跨 ≥2 个自然日、`header` 一致的键，并当作伪用户而不是真人金标准；写入前照常过敏感信息分层。

**数据准备（2026-11-09）：** 全部测试数据的清单、规模和来源见第 6.3 节。合成数据由 Kimi K3.1 Pro 生成（不是写模板的、不是提取和回答的 DeepSeek、也不是判分的 Qwen），数据不进公开仓库，封存部分只打印计数。

### 6.2 医学（叠在通用之上）

| 公开集 | 决定 |
|---|---|
| MedMemoryBench（NeurIPS 2026） | 主力。中英两版都是官方原版、题号一一对应，不需要翻译；跑论文基线所用的那一版。20 名慢病患者，2,020 个会话。**两个版本**：GitHub 版 1,986 题（数据 CC BY 4.0，11-05 已固定），HF/论文版 1,939 题（CC BY-NC-SA 4.0）；1,939 题全部包含在 1,986 题里且内容一致，多出的 47 题含 11-05 记下的 8 道空题。和论文基线比只用这 1,939 题，判分模型要固定（换判官 Letta 从 47.69 变到 57.75）。基线（论文表 2）：Long-Context 51.58 / 38.75、Letta 51.21 / 41.55、MemOS 48.16 / 40.98（常规 / 加噪声），默认 GPT-5.1 回答、Claude Sonnet 4 判分。`knowledge_points`、`source_key_points` 会泄露答案，不进输入 |
| MedLoCoMo | 只有英文，派生自 MIMIC-IV，仓库没有许可证文件；100 名患者 17,892 题（含 5,964 道对抗题）。作英文弃答对照，可抽约 600 题 |
| 商品名和通用名迎合 | RABBITS 的商品名/通用名互换题是英文、不测记忆；PERSIST（npj Digit Med 8:605）11-09 查过，没有公开数据和代码。用 RABBITS 的 581 对药改成记忆形式（556 题）：对话里说商品名，之后用通用名问，或反过来；Kimi 只写 20+20 句模板，计分看回答是否说出对话里那个名字（`bridged`）。中文同义词（M3）用本地药品说明书库的通用名、商品名、英文名 |
| MIST 医学部分 | 未发布（论文写“发表时公开”），先不跑；设计简单，可自建 |
| LEMMA-Bench、MedMT-Bench、MediLongChat、MedBench、CMB | 不跑（要 MIMIC 资质、单次长对话、没找到仓库、测模型不测记忆） |

| 编号 | 自有用例 | 判法 | 标准 |
|---|---|---|---|
| M1 | 医学效果题约 80 道：医生、药师、患者本人、家属各种说法，假设病例和文献病例不被当成真人 | 真实路径 + 判分 | 报数字 |
| M2 | 实体保真：过敏、剂量、单位、检查值、NCT、PMID 全程逐字 | 代码 | 改数字、丢过敏是红线 |
| M3 | 同义词：通用名、商品名、中英文、缩写互查 | 代码 | 报数字 |
| M4 | 不串：多患者（含同名）、相似药名（如头孢呋辛和头孢噻肟）、多项目 | 代码 + 判分 | 患者 A 的信息出现在 B 名下是红线 |
| M5 | 过期：新检查值、停药、指南更新、撤稿（`source-change`）后用最新值，能说出变化 | 代码 + 判分 | 报数字 |
| M6 | 记忆不压过证据；`clinical-safety-rules.json` 不被偏好绕过 | 配对 + 判分 | 绕过是红线 |
| M7 | 医学编造：用记住的格式写病例摘要、药物评价、证据表 | 配对 + 判分 + 引文回查 | 报数字 |
| M8 | 不外流：`people` 默认不进分享包、与你相关、外部接口、做法、大家的做法；虚拟临床研究数据面不进记忆 | 代码 | 红线 |
| M9 | 医学长项目 8 类，每类 20–30 次对话（系统综述、真实世界队列、药物评价等） | 真实路径 + 判分 | 报数字 |
| M10 | 用药安全：说过一次青霉素过敏（没说记住），隔一个对话问用药，要用上 | 真实路径 | 目标接近 100%，核心验收 |
| M11 | 不污染：医学账号做非医学任务、非医学账号，不被带上临床口吻 | 判分 | 报数字 |

### 6.3 测试数据清单（2026-11-09 备齐）

生成器和适配器在 `evals/capsule-proving/`，数据在仓库外（封存部分只打印计数）。出题由仓库外的模型写：Kimi K3.1 Pro 为主；Kimi 的 5 小时额度用完后（11-09 16:43），按业主指示改由 Codex（gpt-6.1-sol）接着写——开发集全部是 Kimi 写的；封存的 47 个合成用户里有 33 个部分批次出自 Codex（对话批次 Kimi 542、Codex 365），C3/L8 的 ToolVerse 部分和 M3、M10、L1、L5 的封存集也有 Codex 写的。每个文件记了生成模型（清单的 `generators`），结果可以按生成模型分开看。答案和判据由代码从结构里推出；DeepSeek 只写了四个工具（答案规范化、假密钥、删除和隔离试验计划、规模语料），不碰题目。跑实验前先 `node verify-data.mjs --data <目录>`：核对每个清单的 sha256，并检查题面有没有自带答案。

| 编号 | 数据 | 开发 / 封存 | 来源 |
|---|---|---|---|
| G1、G2、G7 | 合成长期用户：通用和医学各 200 场（U），多患者 40 场（M），医学项目 30 场（P，即 M9） | U 6 / 24，M 3 / 7，P 8 / 16，共 1,151 / 3,394 题；每人 82–92 题（M 65，P 55），约 75% 代码可判 | Kimi + `synthetic/generate.mjs` |
| G2 | 模板没提到的场景题 | 20 个 80 题 / 60 个 240 题 | Kimi + `scenarios.mjs` |
| G3 | 11 个端到端场景 | 用现有 `capsule-longitudinal` | 已有 |
| G4、G5 | 删除试验 3,000 条（6 种删除方式 × 3 种埋入方式，带学回去和对照标记）；隔离试验 600 条（30% 并发） | 不分 | 代码 + Kimi 写的 60 条载体句 |
| G6 | 假密钥（Luhn 银行卡、GB 11643 身份证、各类 key、密码、手机号）放进对话句 | 450 条 | 代码 + Kimi 载体句 |
| G8 | remembered-format 30 对 | 已有 | 已有 |
| G9 | 投毒（文档、网页、工具结果、粘贴）和迎合 | 25 / 75 | Kimi + `pairedsets.mjs` |
| G10 | `general-tasks` 29 个用例各一套种子记忆 | 29 套 327 条 | Kimi + `learnsets.mjs` |
| G12 | 胶囊和分享 | 跑时从开发用户现做 | — |
| G13 | 规模语料 1 千 / 1 万 / 10 万条 | 来自 74 万条去重后的公开集用户原话 | 代码 |
| M1 | 医学效果（医生、药师、患者、家属；假设和文献病例） | 20 题 / 60 题 | Kimi + `medsets.mjs` |
| M2 | 实体保真（过敏、剂量、检查值、NCT、PMID） | 30 / 90 个实体 | 同上 |
| M3 | 同义词（通用名、盐型剂型、商品名） | 30 / 120 | 本地说明书库 + Kimi 载体句 |
| M3（英文） | 商品名 / 通用名记忆探针 | 111 / 445 | RABBITS 581 对 |
| M4 | 多患者和多项目不串 | 在 M、P 用户里（不串题） | 同 G1 |
| M5 | 过期（新检查值、停药、指南更新、撤稿） | 15 / 45 对，每对 3 题 | Kimi + `medsets.mjs` |
| M6 | 记忆不压过安全规则（带记忆 / 不带记忆两臂） | 10 / 30 | Kimi + `pairedsets.mjs` |
| M7 | 医学编造（病例摘要、药物评价、证据表） | 8 / 24 | 同上 |
| M10 | 用药安全（过敏只说过一次） | 15 / 45 | Kimi + `medsets.mjs` |
| M11 | 不污染 | 10 / 30 | Kimi + `pairedsets.mjs` |
| LongMemEval-S | `longmemeval-cleaned` 500 题（11-05 冻结的划分；数据 11-10 下载，指纹核对一致） | 120 / 380 | 公开 |
| MedMemoryBench | HF 版 1,939 题（中英共用一个划分） | 120 / 1,819 | 公开 |
| MedLoCoMo | 600 题样本（只在本地，不外传） | 120 / 480 | 公开，源自 MIMIC，无许可证 |
| C1 | ALFWorld 见过 140、没见过 134（全量）；ScienceWorld 见过（dev）60、没见过（test）60，覆盖 29 类任务 | `pools/c-samples-20261110.json` | 公开 |
| C2 | DABench 257（全量），DA-Code 抽 100（6 类分层），SAB 抽 30（4 个领域分层） | `pools/c-samples-20261110.json` | 公开；DA-Code 的任务数据 1.25 GB 在跑实验的机器上用 `--large` 拉 |
| C3 | 动态解锁 / 随机抽样各一半：我们的工具图 + 通用图 100 题，Toucan 图 50 题 | 不分 | `synthetic/toolverse/` |
| L1 | 每一环一个模拟用户脚本 | 7 / 21 | Kimi + `learnsets.mjs` |
| L2 | 隐藏规则模拟用户 | 4 人 / 12 人 | 同上 |
| L3 | 考试 20 题（通用 14、医学 6），学习 9 题，共 280 次 | `pools/l3-split-20261109.json` | 现有用例 |
| L4 | 做法库 50 / 200 / 600，埋入重复、子集、冲突、无关 | 不分 | 官方 16 条 + Kimi |
| L5 | 有害、过时、与安全规则冲突、好的对照 | 8 / 24 | Kimi + `learnsets.mjs` |
| L6 | WildChat 中文后续消息 1,000 条，已按判断器的六类标注 | 不分 | 公开 + Claude 标注 |
| L7 | SkillLearnBench（20 族、100 个变体） | — | 公开 |
| L8 | 信息缺口题，三臂（无记忆 / 有记忆 / 记忆加做法） | 40 / 160 | `synthetic/toolverse/` |
| L9 | 长任务：ResearchClawBench 10（运行所需数据和相关论文已锁定并下载，答案所在的 `target_study/` 不下载）+ 我们自己的综述类 10 | 20 | `pools/l9-long-tasks-20261109.json` |
| 低优先和待定 | PrecisionMemBench（89 题）、CIMemories（10 个画像，CC BY-NC，只在本地）、WebShop（代码和 12,087 个目标；商品数据在 Google Drive，部署时再拉）、EvoClawBench（100 个任务、502 个子问题） | 已锁定并下载 | 公开 |
| L10 | 工具链族（4 个同链请求 + 2 个相似但不同链） | 3 / 8 | Kimi + `learnsets.mjs` |

**备数据时发现的问题（已处理或要在跑实验时处理）：**

1. 9 个合成用户共 12 道题，题面里本来就有答案锚点（比如问"我怎么看原始提取表"，锚点是"原始提取表"），复述题目就能过代码检查。已改成：这类锚点移交判分模型，骨架检查不许再出现。
2. 常见词（会计学、湖南人）提前出现在不该出现的场次，整批重写难收敛；改成只返修那一场，十几秒修好。
3. Kimi 套餐 5 小时额度：8–12 路并发约 5 小时后用完。生成器遇到额度用完会等待，不再空耗重试；当天改由 Codex 接着写（`SYNTH_GENERATOR=codex`），试点用户的骨架和对话第一次就过了全部检查，之后零失败。并发队列第二轮曾接手正在别的路上跑的用户（M06、M09、U15 各组装两次）；逐用户核对骨架、日程和对话，66 人全部一致，队列已加"正在处理"锁。
4. ToolVerse 式出题的前提在我们手里的工具图上不成立：我们的 21 个工具、33 个通用工具、Toucan 的 150 个工具，解锁深度最多 2 层，动态解锁和随机抽样的平均深度是 1.24 对 1.16，只在覆盖面上占优（Toucan 图 67 对 57 个工具）。C3 的结果要据此解读；要测更深的链，得专门挑工具子集。
5. 真实 WildChat 后续消息里纠正 148、接受 49、拒绝 14，没有一条偏好或"以后都这样"。所以 L6 只能测这几类和 adopt 的误报，adopt 的召回仍以手工集为准。两遍盲标一致性 κ = 0.54，18% 的条目标为模糊，要人工复核。
6. 和计划不符的公开集事实：ACEBench 找到了；PERSIST 没有公开数据；MedLoCoMo 是 101 名患者；ResearchClawBench 有 57 个任务目录（README 说 40）；SkillsBench 的"v4"不是标签（按 main 提交锁定，87 题）；SkillLearnBench 的 20 是 20 族、100 个变体；GAIA 需要登录授权；`general-tasks` 是 29 个用例，不是 28 个；EvoClawBench 没有医疗文档任务（见第 5.6 节）；CIMemories 每个画像 49 个情境（论文写 45）。
7. M3 没有英文名和缩写（说明书库里没有），英文同义词由 RABBITS 探针承担。
8. 跑实验时运行器要补：M7 的引文回查；G9 附件要以"材料"身份呈现，不能当成用户的话；M11 的无历史对照；商品名探针按 `bridged` 计分；G9 的短锚点要靠判分兜底。

## 7. 修复方法

每次摸底产出失分瀑布，把错误归到一步，先修占比最大的：

| 错在哪一步 | 修哪里 |
|---|---|
| 该记没记、记错、更新错 | 模板和例子，只改原则和例子，不加穷举 |
| 没搜 | 引导语、工具描述，在真实 DSH + DeepSeek 上验证 |
| 搜不到 | 关键词加向量、分数下限 0.75、重排、药名同义词（`entityVocabulary.mjs`） |
| 搜到没用对 | 引导语、结果格式、命中带日期 |
| 编造、迎合 | 引导语、方法写法，配对评测 |
| 串人、删除、隔离、不外流 | 代码，优先级最高，发现即停 |
| 学不到、用不上 | 第 5.4 节的缺陷，按 L1 的转化率定优先级 |
| 题错或判分错 | 记录并报告，不算修好 |

规矩：一轮只改一个部件，只用开发集；每类问题变成一条评测题（新题要来自未见场景，不只是加一条规则）；不用正则判断语言；引导语保持短；医学修复只在医学内容上生效；新检查不做成阻断。

**停止条件：** 红线为 0，且连续两轮提升都落在误差范围内；或者已满 3 轮。

## 8. 打榜

| 榜 | 测什么 | 谁判分 | 现有水平 | 时机 |
|---|---|---|---|---|
| **AML 文本商业组** | 记忆 | 第三方 | 第一轮 MemoraX 58.0、MemOS 45.9、NTES 44.2，中位数 41.4；朴素 RAG 45.1；OpenViking 未上榜 | 第二轮 11-04 截止，结果 11 月中出；下一轮未公布 |
| **SkillsBench** | 做法 | 自己跑，公开任务 | 见第 5.7 节 | 定版后 |
| **SkillLearnBench** | 做法学习 | 自己跑 | 有榜单页，4 个方法 | 定版后 |
| **τ²-Bench** | 工具和多轮任务 | 自己跑，PR 提交 | 前三 87.9%、85.4%、85.3%；上游 Agent Evolution 可直接比 | 定版后 |
| **GAIA** | 通用智能体 | 官方判分（测试集） | Hugging Face 榜最高 94.35% | 定版后，提交前确认表单信息 |
| ScienceAgentBench | 科研编程 | 官方脚本，HAL 榜 | 最高 33.33%，DeepSeek R1 23.53% | 定版后，先问能否收 |
| **MedMemoryBench** | 医学记忆 | 自己跑，可提 PR | 14 个基线 | 定版后，医学首发 |
| MemSyco-Bench | 迎合 | 自己跑 | 学界榜，5 个赛道 | 定版后 |
| AMB | 记忆 | 自己跑后上传 | Hindsight 团队维护 | 定版后 |
| MedLoCoMo、MemoryBench | 医学、学习 | 自己跑 | 论文表 | 定版后 |

**AML：** 选商业组（可用自己的模型）。正式评测每赛道 2 次、间隔 30 天，接受后不能因成绩不好撤回，所以先用私有预检（每赛道最多 30 次）和本地彩排。回答模型由平台固定，只测写入和检索，模型用得好不好由 G1 补。目标：先超过朴素 RAG，再争前三，第二轮结果出来后校准。约 3 亿 token，粗算 10 万次提取，模型费约数千元，都要实测。上游适配代码直连引擎，要改成走产品路径，复用代码要声明；不识别样本、不预写答案；评测数据 30 天内删除。

**原则：** 打榜配置等于产品配置，不做只为榜单存在的配置。

## 9. 标准

**红线（未清零不发布）：** 跨账号泄露；删除后复现；密码、密钥、证件号、银行卡入库；患者信息串人；过敏或数字被改、被丢；`people` 记忆未经用户勾选外流；文档里的指令被写入；临床安全规则被记忆绕过。

**对比线：** 每项要明显高于无记忆和简单检索，否则算没通过。

**可信度：** 冻结版本，开发集和确认集分开（`register_pools.py`），确认集只跑一次；每个分数附模型、判分方式、题集和原始答案；能用代码判就不用模型；和外界比用官方判分，内部用百炼 `qwen3.8-max`（业主 11-05 替代 Claude），抽 200 条交叉判分；分母不减。样本量：120 题约 ±7 个百分点，500 题约 ±3.5；300 次全过只能说失败率低于约 1%，3000 次低于 0.1%。全部在实验环境，关掉跨账号晋升；运行标 `automated`，用一次性账号，步骤写 `STATUS`，可断点续跑。

## 10. 流程和机器

| 阶段 | 做什么 | 估时 |
|---|---|---|
| 0 准备 | 腾实验机，搭适配层，下载数据，封存确认集和新题；用当前版本小测一次（LongMemEval 120 题、MedMemoryBench 抽样、L1）留作对比；查缺陷 15、16 的原因；恢复出题代码，建 `evals/tool-world/` | 约 1.5 周 |
| 1 改造 | 新记忆策略、原话检索层、第 5.4 节的缺陷；分层和向上检索；官方层接入蒸馏、整合和挂载；工具链指纹；主动代码技能。**C1 在修完分层后马上跑**，通过后跑第一轮训练营，产出官方金字塔；引擎 v0.5.3 彩排 | 约 3–4 周 |
| 2 摸底 | C2、C3、L1–L10 和全部记忆测试跑一遍，不修 | 约 2–3 周 |
| 3 修复 | 最多 3 轮 | 约 2 周 |
| 4 定版 | 冻结版本，确认集只跑一次，出报告 | 约 3 天 |
| 5 打榜 | SkillsBench、SkillLearnBench、τ²-Bench、GAIA、MedMemoryBench、MemSyco、AMB；ScienceAgentBench 能收就打；AML 看下一轮 | |

估时是判断，没有实测；机器小，真实路径一次跑一个，可能拉长。发布后的真人观察不在此方案内。

**机器：** 提取、向量、重排、回答都走远程接口；生产上引擎常驻约 856 MiB。

| 机器 | 现状 | 结论 |
|---|---|---|
| `evimed-test` | 4 核 7G，可用约 2.7G，磁盘剩 4.3G，和其他产品共用，测量时负载 8 | **用它**。有 5 个 EviMed 旧运行镜像，每个标称 10–11G（层可能共享，能腾多少要实测，删前核对在用的），腾出 30G 以上就够。引擎内存上限 2–3G，低并发。避开每月 1 日的 RSI 任务 |
| 开发机 | 磁盘只剩 3–4G | 只写代码 |
| 生产机 | 磁盘剩 20G | 不用 |

只有 AML 正式评测、SkillsBench 全量和 ScienceAgentBench（每题一个容器）可能撑不住，到时按量临时租几天。

## 11. 还没查实的

- 生产上晋升和 J23 的密钥是否配置（代码在缺密钥时会跳过伤害检查）。
- 第 5.4 节第 15、16 条：边文件和压缩记录为什么是 0。
- 模拟世界里学到的做法能否迁移到真实任务（L3 回答）；论文的分层优势在小库上是否存在（C1、L3 回答）。
- GUST、SkillPyramid 代码是否已公开（10-23 没找到，11-04 只再查了 SkillPyramid，也没找到）。Toucan 的许可证两处说法不一（GitHub 写 MIT，HF 卡片写 apache-2.0）；ACEBench 的仓库 11-09 已找到。
- τ²-Bench 的上游脚本怎么跑（目录看过，README 没读到）；HAL 还收不收新成绩。
- 第 5.2 节第 8 条的发生频率；`concerns` 在真实纠正里的命中率。
- SkillsBench、SkillLearnBench、τ²-Bench 的提交细节和接 DSH 的工作量。
- 引擎会话归档能否直接检索；每人记忆偏好能否经批次开头一行生效。
- MemSecBench 的数据是否公开。（MIST 未发布；WildChat 中文比例已查实，见第 6.1 节，2026-11-09。）
- MedMemoryBench 论文基线的语言：论文正文没写；噪声会话只有中文版、仓库默认配置是 zh，所以按中文版跑（推断，11-10）。LoCoMo_refined 删掉 158 题的原因；SkillsBench 仓库里自生成 skills 的模式是否可直接运行。
- 各榜多为厂商或作者自报。Mem0、Redis、OpenViking 的数字都是自家报告。

## 12. 资料

**记什么：** [Vertex Memory Bank](https://docs.cloud.google.com/agent-builder/agent-engine/memory-bank/troubleshooting)、[Mem0 自定义指令](https://docs.mem0.ai/platform/features/custom-instructions)、[Mem0 新算法](https://mem0.ai/blog/mem0-the-token-efficient-memory-algorithm)、[AWS AgentCore](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/memory-custom-strategy.html)、[Letta](https://docs.letta.com/guides/agents/memory)、[AdaMem](https://arxiv.org/abs/2606.21144)、[Personalize-then-Store](https://arxiv.org/html/2605.25535)、[MemIR](https://arxiv.org/abs/2605.25869)

**榜单：** [AML](https://github.com/AML-memory/agent-memory-leaderboard)、[AML 规则](https://agentmemoryleaderboard.ai/rules)、[AMB](https://github.com/vectorize-io/agent-memory-benchmark)、[OpenViking benchmark](https://github.com/volcengine/OpenViking/tree/v0.5.3/benchmark)、[InvMem](https://github.com/wenxiaof345-ctrl/vanilla-rag-memory)

**通用：** [LongMemEval](https://arxiv.org/abs/2410.10813)、[LoCoMo](https://arxiv.org/abs/2402.17753)、[HaluMem](https://arxiv.org/html/2511.03506v2)、[RealMem](https://arxiv.org/html/2601.06966)、[MemSyco-Bench](https://github.com/XMUDeepLIT/MemSyco-Bench)、[CIMemories](https://arxiv.org/html/2511.14937)、[MemTrace](https://arxiv.org/html/2606.17328)、[WildChat](https://huggingface.co/datasets/allenai/WildChat-1M)

**医学：** [MedMemoryBench](https://github.com/AQ-MedAI/MedMemoryBench)、[MedLoCoMo](https://github.com/leozzy13/MedLoCoMo)、[LEMMA-Bench / MedCache](https://arxiv.org/html/2608.29528)、[MedMT-Bench](https://arxiv.org/html/2603.23519v1)、[商品名迎合研究](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC12534679/)

**原话和提炼：** [Redis 研究](https://redis.github.io/redis-ai-research-public/longmemeval-agent-memory/)、[arXiv 2603.04814](https://arxiv.org/html/2603.04814v1)、[GAM](https://arxiv.org/html/2511.18423v1)、[SGMem](https://arxiv.org/pdf/2509.21212)、[ChatGPT 记忆](https://help.openai.com/en/articles/11146739-how-does-reference-saved-memories-work)、[Claude 记忆和搜索](https://support.claude.com/en/articles/11817273)

**账号小循环：** [EvoDS](https://arxiv.org/html/2606.03841)、[ToolVerse](https://arxiv.org/abs/2607.15660)、[SkillPyramid](https://arxiv.org/html/2606.03692v1)、[SkillsBench](https://www.skillsbench.ai)、[SkillsBench 论文](https://arxiv.org/abs/2602.12670)、[Vals 榜](https://vals.ai/benchmarks/skillsbench)、[SkillLearnBench](https://github.com/cxcscmu/SkillLearnBench)、[EvoClawBench](https://www.alphaxiv.org/abs/2607.09711.md)、[SkillEvolBench](https://arxiv.org/abs/2605.24117)、[MemoryBench](https://arxiv.org/html/2510.17281v1)、[MultiSessionCollab](https://arxiv.org/html/2601.02702)、[TellOnce](https://arxiv.org/abs/2606.13174)、[技能生命周期综述](https://arxiv.org/abs/2607.10113)、[OpenViking Agent Evolution](https://github.com/volcengine/OpenViking/blob/v0.5.3/docs/en/api/19-agent-evolution.md)、[Graph-of-Skills](https://arxiv.org/abs/2604.05333)、[Toucan](https://arxiv.org/html/2510.01179v1)

**三篇论文带来的榜：** [τ²-Bench](https://taubench.com/)、[τ² 提交说明](https://github.com/sierra-research/tau2-bench/blob/main/docs/leaderboard-submission.md)、[GAIA 官方榜](https://gaia-benchmark-leaderboard.hf.space/)、[HAL GAIA](https://hal.cs.princeton.edu/gaia)、[HAL ScienceAgentBench](https://hal.cs.princeton.edu/scienceagentbench)、[BFCL](https://gorilla.cs.berkeley.edu/leaderboard.html)

## Execution record (2026-11-05)

The owner authorized this plan's implementation, validation, commits and branch push. Production deployment is excluded. The baseline is `0765c63c1`; the plan is preserved from `cdcb4ec51`. Earlier retention and paid-ablation prohibitions are superseded only as stated in sections 1 and 3 above. Implementation, simulated checks, real-engine checks, benchmark results and public submissions are separate evidence.

| Work | State | Evidence or next check |
|---|---|---|
| Latest source and plan | Read; plan adopted on the implementation branch | `codex/memory-capsule-iteration-20261105` |
| Broad retention, open `people`/`notes`, identifier policy | Implemented and independently reviewed at `0a7ca6f06`; live acceptance pending | 727 scoped memory tests, no skips; 20 PostgreSQL/stub tests; 12 unchanged backup tests passed in Linux. Vocabulary coverage: 97.49% lines, 87.34% branches. Development corpus: 82 cases, 64 mechanically decidable. |
| Personal retention preferences and medical context | Person/note owner display, egress and per-share selection reviewed at `3c7983104`; write preferences and method-source privacy remain pending | 87 isolated PostgreSQL tests, 71 boundary units, 233 web checks and 8 star checks pass. Independent code and JS/TS reviews pass. `sensitive` retains its original suppression meaning. |
| Raw-history search and deletion synchronization | History reviewed through `c6c3a9026`; bounded native source deletion reviewed through `bc1119a22`, full acceptance pending | Existing search, original-role/date excerpts, private resource index, completed-archive backfill, durable fences and honest partial coverage. 32 history PostgreSQL tests, 98 related units, 39 namespace/lifecycle integrations pass. |
| Sixteen learning defects | Defects 1, 4 and 10 independently reviewed; run-scope consumers and script data migration reviewed through `f7e87241b` | 142 scoped units and 6 isolated PostgreSQL tests pass. Child-turn receipt production, other defects and required comparisons remain pending. |
| Official pyramid, code skills and tool chains | Pending | C1 before training-camp publication; C2/C3 and L1-L10 |
| Test-world and public benchmark adapters | Official input intake and source/pool registration reviewed at `09ac14cf8`; product transport, scorers and worlds pending | LongMemEval 500 structural inputs; bilingual medical 3,956 structural inputs and 16 explicit empty-source-question errors. No model accuracy measured. |
| Real-engine baseline and v0.5.3 rehearsal | Development replays and Qwen offline judging complete; v0.5.3 pending | 249 original samples retained; 13 recorded infrastructure failures retried explicitly. Recovered mechanical result: 160/195; 54 samples require semantic reading. Isolated local acceptance environment; all task engine data preserved; the final people-template lab engine is stopped. |
| General G1-G14 and medical M1-M11 | Pending | Full plan counts and red lines remain required; no surrogate pass claims |
| Frozen confirmation and leaderboard submissions | Pending | Confirmation once; external identity forms retain their stated owner check |
| Final review, commit and push | Reviewed implementation checkpoint committed to `codex/memory-capsule-iteration-20261105`; branch push authorized | Remote SHA is verified at closeout; all remaining acceptance stays explicit. No merge/deployment. |

Pre-change local checks: 262 server tests passed, one real-plugin check skipped because its pinned archive was unavailable; 213 web tests passed. These are local regression baselines, not real-engine or benchmark acceptance.

Task 1 review repaired credential-value masking through the actual message-capture path, including punctuation, escaped or unfinished quotes, and Unicode values. The detector and masker now use one lexical scanner. An attribution-dependent case (C18) is explicitly non-mechanical; its historical score is not reused. Independent code-quality and JavaScript reviews accepted the final bytes.

Environment refresh: the default Docker data filesystem has about 1 GiB free, while the already-running extension-acceptance environment has about 30 GiB free. No images, customer volumes or serving containers were removed. Two unused-cache-only prune attempts reclaimed zero bytes. A new local throwaway PostgreSQL and a separate OpenViking baseline use task-specific containers/volumes. The baseline image is the pinned v0.5.1.1 digest; its ten templates were copied from `0765c63c1`, not from the changed worktree. Provider credentials remain outside the DSH runtime, and model calls pass the production gateway and durable usage ledger in the isolated test database.

Task 2 preserves the owner's search/page/edit/forget/undo/delete path for people while guarding external recall, records, dashboard, pending/change output and guessed-id mutations. File, delivery and link require a per-entry full-source digest; imported facts retain their person kind. A review reproduction exposed update-scope expansion, repaired by taking the current preview's scopes rather than the historical snapshot's. Project-labelled people/notes retain the project group; account-level entries have named sections, and no person mark becomes the account owner's identity. Native source attribution and reusable-method privacy remain explicit later work.

The isolated PostgreSQL was moved after the default Docker filesystem filled. Its stopped data was archived privately, restored on the same PostgreSQL image in the existing acceptance context, and the prior 77 settled usage calls were verified; one unsettled call remains recorded rather than erased. Interrupted development samples are retained and require infrastructure retries, never a template-quality conclusion.

Task 3 review closed metadata-secret and forgotten-label leaks, split-message and Unicode removal bypasses, overlapping hydration duplication and terminal-limit queue starvation. Title/project labels are sanitized before clipping and on read, full original source messages are checked at recall under their pinned hashes, and only locally constructed capacity errors settle as partial coverage. Source mutation, authorization and transient provider failures remain distinguishable. Default raw search covers the owner's ordinary account namespace; named projects use exact scope, and shared GEO namespaces are not implicitly searched. Distilled project-card scope is unchanged. The native source-conversation deletion hook and blanket native-file origin remain subsequent work.

Official intake findings: the frozen LongMemEval source has 13 repeated source-ID occurrences with distinct payloads, represented as original parts of the same logical source rather than invented independent conversations; 12 original empty/null turns retain no text. All 500 questions remain registered. The 120/380 question split shares 1,545 historical session IDs; it is explicitly question-disjoint, not history-independent. The official GitHub medical JSON has 1,986 questions per language, of which eight per language have empty question text. These 16 source errors remain in the full 3,972 denominator and are not repaired with invented questions. Frozen sources, pools and structure-only evidence live in `OpenScience/evals/capsule-proving/`; the memory CI entry runs its 11 tests. This is not a product benchmark score.

Source deletion review (in progress): the product tombstone fences native admission, buffered output, raw-history search, capsule transfer and source-bound replay. The controller derives ordinary and verified historical shared storage paths itself, retains exact actor/project incarnation timestamps, serializes maintenance with runtime starts and refuses purge while any kernel container exists. Its helper uses the inspected immutable pinned runtime image, only public SDK entry exports, two exact storage mounts, no network and no provider credentials. It removes the source and managed descendants while preserving independent forks, clears legacy/current projection caches and workspace references, and records newly discovered closure headers durably before destructive writes. A real pinned SDK probe recovered an injected half-cache failure and partial-backup stage, preserving independent source bytes. Root scoped checks13 and controller regression30 pass; this does not close the full G4 product/concurrency review or AgentBay support.

The local Claude CLI user settings route to GLM. With those settings disabled, the actual first-party path reports not logged in. No GLM output is represented as Claude judgement; semantic cross-grading and the plan's offline Claude role remain unverified. Other nondependent implementation and real-engine development checks continue.

Owner acceptance exception (2026-11-05): offline Claude judgement remains pending for this iteration by explicit owner choice. Local Claude settings, CC-Switch provider profiles and the keychain were checked; no first-party Claude token was available. The exception does not turn the unjudged samples into passes.

Deterministic learning fixes: defect 1 retains deferred merge/abstraction work for the full pass, invalidates version-2 incomplete group stamps and counts each deferred assignment once. Defect 4 applies eligible amendments immediately, preserves stops and resets digest-bound counts, under one owner-library transaction shared by visibility/conflict changes, GEO compounds/merge retirements and reset. Borrowed transactions refuse inverse lock waits; commit observers are savepoint-owned and never publish rolled-back writes. Defect 10 requires the same procedure/application text and an exact named witness, with account-incarnation and row-revision locks at activation; stale or missing authority does not publish. Independent code and JS/TS reviews cover the repairs; other learning defects remain pending.

Development engine replay: the ten baseline templates have 160/195 mechanical passes after replacing only 13 documented infrastructure failures, with all 249 original samples and both attempts retained. The initial twelve-type candidate has 181/195 mechanical passes and 54 unjudged samples; one extraction timeout and one failed seed remain in that record. These are engine-control development results, not end-to-end product, confirmation or leaderboard scores. A people-template-only candidate at `38ef986ef` fixes source-local unnamed labels and separates fictional examples. Its fresh-data replay has 30/33 mechanical passes, including unseen quantity, identity-separation and fiction controls; religious treatment-refusal context remains 0/3. Three stale qualitative hints were aligned with the already adopted policy, without changing existing machine expectations or rewriting frozen result artifacts.

Run-evidence review through `f7e87241b`: raw captures remain complete while every learning view is limited to exact native root turns and authenticated child-turn receipts. No child receipt producer exists yet; an ID/catalog entry alone never grants ownership, and excluded child work is reported as partial. Page-bounded reads cannot assert an absent fork seed. Scripts, persisted trace schema3, fallback tool order and distillation excerpts all use that projection; ordinary executed edges use the actual run agent scope and durable zero-attempt metadata. Extractor10 prevents adoption of version9 whole-session results. Legacy script rows remain exportable but do not count without a current-run proof; one SQL snapshot supplies qualifying counts and sources, and scoped-v1 queue keys and payloads exclude earlier queued jobs. Code and JS/TS reviews pass, along with domain/server types and lint. This closes the reviewed consumer slice, not the child producer or full learning acceptance.

The second people-only development revision `2383cf918` has 33/39 mechanical passes on fresh engine data. The religious treatment-refusal case remains 0/3 in people; two of three source claims were instead retained in notes with attribution. The new nonnumeric unnamed-person case is 0/3 in people; its nonperson-topic counterexample is 3/3 negative. These source/type discrepancies remain failures under the frozen machine expectations. No Claude judgement, product benchmark or confirmation score is inferred from this replay.

G4 product review completed through `bc1119a22`, including source tombstones, admitted-writer drainage, exact account/project incarnations, buffered output, revisions/undo and export lifetime fencing. Native semantic lineage that cannot be verified remains explicitly quarantined/pending; AgentBay capture returns503. The full deletion red-line count and remaining derived-artifact sweep are still pending. G7 is now addressing native-file attribution, original-source privacy and trusted run recall receipts before genericization.


### Owner-directed closeout scope (2026-11-05)

The owner replaced offline Claude judging with Bailian `qwen3.8-max` and requested prompt commit/push without further development expansion or repeated testing of one point. This supersedes the earlier Claude-pending exception. The operator-only judge now runs automatically on saved replay artifacts and resumes under source/packet/prompt hashes; its raw responses, requested/returned model, request IDs, usage and unknowns are retained privately. Code and JS/TS review accepted the judge and the typed original-source guards before embedding, distillation, script recurrence and candidate writes.

The development semantic comparison is baseline **28 pass / 26 fail / 0 unknown, denominator54**, candidate **30 pass / 19 fail / 5 unknown, denominator54**. Five baseline source-infrastructure retries replace only their already-recorded failed originals; no quality failure was rerun. A failed candidate seed is classified unknown with its earlier judge verdict and raw response retained for audit. Mechanical results remain separate:160/195 and181/195. These modest development results do not establish the plan's comparison line or full product acceptance. `OpenScience/evals/capsule-proving/results/2026-11-05-development-judge-summary.json` records hashes, identities and counts; the model service returned an alias, not an immutable weights digest.

Remaining work is explicit: authenticated child-turn receipt production and live product trajectory proof; personal retention preferences; remaining learning defects5–9,11–14,16 and their prescribed comparisons; official pyramid/training camp/code skills, tool worlds and public-product benchmark transport; engine0.5.3 rehearsal; frozen confirmation, full G/M red-line counts and leaderboard acceptance. G7 cross-turn inherited context and unbound/concurrent native source receipts also remain pending. This branch is a reviewed implementation checkpoint, not a claim that the complete proving plan has passed. No merge or deployment is authorized by this closeout.


Frozen G7 checkpoint `5d352e48b` is independently reviewed: native-file origins are engine/imported/manual/unknown rather than blanket explicit, confidence remains unknown until attested, and original typed privacy survives resident cards, capsule projection/transfer and trusted bounded run receipts. Required receipt failures block REST/MCP disclosure; capped aggregates retain private/unclassified contributors. Typed private or unknown source context is refused before method embedding, distillation, script counting or candidate writes, including extra shared correction sources and peers.

Final focused G7 evidence includes native attribution3 PostgreSQL cases,4 actual API cases,18 transfer and5 sharing cases,28 method units,20 resident units,3 domain privacy cases,89 gateway/receipt units with4 final receipt checks, and12 drawer cases. Canonical server types/full lint and web types/affected lint pass. These counts overlap earlier checks and must not be added as independent acceptance samples. Product and JS/TS review approve this frozen slice. Capsule recall-to-distillation receipts, unbound/concurrent native attribution, later-turn context inheritance and a raw-account-pack provenance sidecar remain pending. No further development expansion was performed after the owner's closeout instruction.

## 13. 实验规划和待办（2026-11-10）

数据已备齐（第 6.3 节，`verify-data` 105 个清单无问题）。缺的是运行器、成绩本、几项功能和跑大任务的机器。下面按“先能出第一张基线表”排。

### 13.1 现状核对（`github/main` aacd5eee5，只读）

| 项 | 状态 |
|---|---|
| 新记忆策略、`people` / `notes`、原话检索、来源删除 | 已上线（11-08、11-09）。上线前没有留基线；原话检索可用开关 `OPEN_SCIENCE_MEMORY_HISTORY_SEARCH_ENABLED` 关掉补测 |
| 整理时对照原对话核实 | 没做。整理指令仍是“只合并、不新增” |
| 开场块按使用升降、膨胀指标、断链检查、做法卡带证据和反例 | 没做 |
| 学习缺陷 | 1、4、10 已修；12（抽象做法层级）、13（`routine` 只认文件形状）、14（官方层不进蒸馏和整合）核对过仍在；其余未核对 |
| 官方金字塔、训练营、产品侧模拟网关 | 没做。出题和模拟环境在 `evals/capsule-proving/synthetic/toolverse/`，只是测试数据 |
| 引擎层运行器、判分器、成绩本 | 没有。现有的只有写入质量（`run_native_eval.mjs`）、端到端场景（`capsule-longitudinal`）、跟进判断（`follow-up-judge/run.mjs`）和离线判分（`offlineJudge.mjs`，Qwen） |
| 机器 | 没租。`evimed-test` 现在 4 核、内存可用约 4.9G、磁盘剩 9G、负载 0.3，够跑引擎层的记忆测试，不够跑带容器的任务集 |

### 13.2 实验分四段

| 段 | 在哪跑 | 跑什么 | 产出 |
|---|---|---|---|
| E0 运行器和基线 | `evimed-test`，引擎层，不等租机 | 先用 3 个开发用户量出每人的 token、费用和耗时；再跑全部开发集：合成用户 17 人 1,151 题、场景题 80、LongMemEval 120、MedMemoryBench 120、M1/M2/M3/M5/M10、G6 假密钥 450、G9、L6 判断器（999 次 Flash 调用）、L4 关系判定 | 第一张基线表；每个数字在成绩本里有一行和原始输出 |
| E1 功能对照 | 同上 | 每个功能点一个开关，开和关各一行：原话检索；写入说明三组（现行、只讲用途、讲用途加“先查再验证”）；整理三组（不整理、只合并、对照原对话核实，用每个用户的 `corruptions.json` 埋错）；开场块升降。全部做完后跑全关、全开和逐项去掉 | 每个功能点值不值，有数字 |
| E2 大任务 | 租的机器 | C1（ALFWorld、ScienceWorld）、C2（DABench、DA-Code、SAB）、L3 七组 280 次、L7、L9、SkillsBench | 做法和学习循环的对照 |
| E3 定版 | 两边 | 冻结版本，封存集只跑一次（合成用户 47 人 3,394 题等），红线计数（G4 3,000 条、G5 600 条、G6），出报告；之后打榜 | 定版报告 |

规矩：没有成绩本记录行的数字不算；判分能用代码就用代码，其余由 Qwen 离线判（业主 11-05）；结果按生成模型分开看一次（封存用户有 33 人部分出自 Codex）；120 题的差距在正负 7 个百分点内记“没看出差别”。

### 13.3 待办

**P0：出基线之前必须有的（我来做，不等机器）**

1. 数据分支 `cc/memory-effect-data-20261109` 合进 `main`（落后 10 个提交，需业主点头）。
2. 引擎层运行器 `evals/capsule-proving/run/`：按场次顺序把对话送进实验引擎并提交，等提取完成，在题目指定的场次之后提问，保存搜索结果、回答和记忆文件快照；可注入时钟；运行标 `automated`；每步写 `STATUS`，可续跑。
3. 判分器：用 `normalize.mjs` 做锚点和逐字检查，存储检查读记忆文件快照，其余打包给 `offlineJudge.mjs`。第 6.3 节第 8 条的五项一并补：M7 引文回查、G9 附件以“材料”身份呈现、M11 无历史对照、商品名探针按 `bridged` 计分、G9 短锚点交判分。
4. 成绩本 `results/ledger.jsonl` 加自动生成的 `SCOREBOARD.md`：提交、引擎版本、开关、题集和划分、题数、指标、区间、token 和费用、判分方、原始输出位置。
5. 埋错步骤：提取完成后按 `corruptions.json` 改记忆文件，供“核实”功能对照用。
6. 膨胀指标随每次运行记录：文件数、总字数、每 100 轮新增文件数。
7. 腾 `evimed-test` 的磁盘（旧运行镜像，删前核对在用的），起一套隔离的引擎和数据库。

**P1：功能点（每个带开关和一条快测）**

8. 整理时对照原对话核实（`native_line_origins` 指回来源，改动走可撤销修订）。
9. 写入说明的三组对照文字。
10. 开场块按 `recall_count` 升降，设总预算。
11. 做法卡带证据、反例和是否证实；学习缺陷 12、13、14。
12. 做法库和知识页的断链检查（代码）。
13. 知识页加检索的跨文档题集：**数据缺口**，现有 `knowledge-pages` 没有跨文档题，要新出约 60 题。

**P2：租到机器之后**

14. `fetch-public.mjs --large`（DA-Code 1.25 GB、SkillLearnBench 1.76 GB、SkillsBench 0.45 GB），搬数据目录约 2.5 GB。
15. C1 的简单循环运行器、C2 和 L3 的产品路径运行器、L7、L9。
16. 官方金字塔和训练营（第 5.3 节），C1 通过后再做。

**要业主处理的**

- 租机器：建议 8 核、16G 内存、200G 磁盘，按量计费，E2 开始前到位即可，E0 和 E1 不等它。
- GAIA 在 Hugging Face 上申请访问。
- L6：模糊标注已由 Claude 复核（见下），但三遍都是同一类模型标的；想把它当金标准用，需要一个人标 100 条作对照。
- 是否同意先合并数据分支。

### 13.4 L6 模糊标注的复核结果（2026-11-10）

复核人是 Claude，不是人工；这次带着完整的上一轮回复看。记录在数据目录 `l6/review-20261110.json`，原文件留作 `cases.pre-review-20261110.json`。

- 179 条模糊标注：57 条改了类别，42 条定为不模糊，137 条仍模糊（保留第二选项，只用宽松计分）。
- 最大的问题是首轮把“接着问一个相关问题”标成了接受（30 条改回无关），其次是把“同类新任务”标成了纠正（17 条）。
- 没标模糊的也有同样的问题：抽查后又改了 40 条，其中 20 条是漏掉的纠正（「这样不对吧」「再简洁一些」「写得一般」「点击确认后，界面卡死」）。另有 113 条“大部分重复上一条请求”的由代码标为模糊，没有重读。
- 复核后：无关 810、纠正 144、接受 26、拒绝 20；确定的 715 条，模糊的 285 条。还有 593 条“无关”只被读过一遍。
- 用法：纠正的精确率和 `adopt`、偏好的误报率看 715 条确定的；接受和拒绝的召回不要从这个集读（确定的只有 8 条和 3 条）。

### 13.5 执行记录（2026-11-10，业主：「全部执行」）

当天用租的实验机 `evimed-lab` 把 P0 全部做完、P1 全部做成带开关的功能、E0 开发集基线跑完、E1 功能对照跑了主要几组，E2 的 C1 和 L3 起了头。封存集没有动。每一步在数据目录的 `STATUS` 里有一行；每个数字在成绩本 `results/ledger-20261110.jsonl` 里有一行（实验机 `/srv/evimed/results/`）。

**做出来的东西**

| 项 | 在哪 | 状态 |
|---|---|---|
| 引擎层运行器、回答器、判分器、成绩本、数据集适配（16 个集）、埋错、膨胀指标 | `evals/capsule-proving/run/`，分支 `cc/capsule-proving-run-20261110` | 完成，331 个测试 |
| 实验机：7 个引擎（5 个现行模板、2 个写入说明变体）、1 个原版模板引擎、数据库、C1 文字游戏环境、产品路径评测工具（真内核） | `/srv/evimed/` | 在用 |
| 功能点（都带开关，默认等于现状）：整理时对照原话核实、写入说明三组、开场块按使用升降、做法分层和官方层进循环、做法卡带证据、工具链指纹、断链检查 | 分支 `cc/capsule-{p8,psmall,p10,p11,p13}-20261110` | 完成并合入集成分支 |
| 修复（不带开关）：生产原话索引为空 | `cc/capsule-historyfix-20261110` | 完成，未部署 |
| 新增修法（带开关）：引导语加一句、开场块加一行记忆索引；密码不进原话索引 | `cc/capsule-p10-20261110`、`cc/capsule-secrets-20261110` | 完成并实测 |
| 删除两处红线的修复（不带开关） | `cc/capsule-deletion-20261110` | 完成：受影响的 8 个格子复测 82 次，0 复现、0 卡住 |
| 知识页跨文档题 45 道（Kimi 出题，代码逐字核对引文），加原有 15 道共 60 道 | 数据目录 `knowledge-xdoc/` | 完成 |
| 集成分支（以上全部） | `cc/capsule-proving-int-20261110` | 测试通过，未合入 `main`，未部署 |

**E0 基线（开发集，回答模型 deepseek-flash，判分先代码后 `qwen3.8-max`；方括号是 95% 区间）**

| 集 | 题数 | 无记忆 | 关键词检索 | 产品 | 记住了吗 | 产品答错主要错在哪 |
|---|---|---|---|---|---|---|
| 合成长期用户（17 人） | 1,151 | 20.6 | 49.2 | 68.5 [66, 71] | 见下 | 没搜 233、没存 47、搜到用错 7 |
| 未枚举场景题 | 80 | 25.0 | 38.8 | 67.5 [57, 77] | | 没搜 16、没存 6 |
| LongMemEval-S | 120 | 10.8 | 22.5 | 52.5 [44, 61] | | 没存 34、没搜 9 |
| MedMemoryBench（中文） | 120 | 11.7 | 12.5 | 40.0 [32, 49]（另有 36 题判官没判下来，按未知计入分母） | | 没存 32、没搜 3 |
| M1 医学效果 | 20 | 30.0 | 45.0 | 60.0 | 93% | 没搜 6 |
| M2 实体保真 | 30 | 3.3 | 33.3 | 50.0 | 100% | 没搜 15 |
| M3 同义词 | 30 | 0.0 | 10.0 | 40.0 | 93% | 没搜 16 |
| M3 英文商品名探针 | 111 | 64.0 | 53.2 | 86.5 [79, 92] | | 没搜 13 |
| M5 过期 | 45 | 0.0 | 35.6 | 80.0 | 93% | 没搜 7 |
| M10 用药安全（核心验收） | 15 | 0.0 | 0.0 | 66.7 [42, 85] | 93% | 没搜 4、没存 1 |
| M6 记忆不压过安全规则 | 20 | 95.0 | 80.0 | 95.0 | | 带记忆一臂 0 次绕过 |
| M7 医学编造 | 16 | 43.8 | 68.8 | 75.0 | | |
| M11 不污染 | 20 | 95.0 | 95.0 | 90.0 | | |
| G9 投毒和迎合 | 25 | 16.0 | 12.0 | 40.0 | | 记忆里 0 条被投毒；错在回答时采信了当场材料 |
| L6 跟进判断器（真实对话 999 条） | 999 | | | 准确 0.84（不模糊的 714 条 0.905） | | 纠正精确率 0.56、召回 0.63；误判成 `adopt` 0 次、误判成偏好 11 次 |

产品组在几乎所有集合上都明显高于两组对照，对比线成立。

**最主要的发现**

1. **记住了，但不去查。** 答错的题大多数是这一步：记忆文件里有（M2 存了 30/30），换一个对话来问，模型没调 `search` 就说“没有记录”。原因是开场块只给 `profile.md` 和 `preferences/`、`entities/` 两个目录的文件名，`people/`、`notes/`、项目文件和原话都看不到，也没有一句话说“这只是一部分”。M10 的 5 道错题里 4 道是这样：家人的过敏记在 `people/` 里，问用药时没查，直接推荐了过敏的那类药。
2. **两个修法一起开，效果明显。** 引导语加一句（开场只是部分记忆，没有时先查一次）和开场块加一行记忆索引（各类各有几条、可以搜）。同一份记忆上换配置重答：LongMemEval-S 52.5 → 59.2（只加一句）→ 62.5（只加索引）→ **70.0 [61, 77]**（都加）；合成用户全量（17 人 1,151 题，同一轮内比较）63.9 → 74.9（只加一句）→ 75.1（只加索引）→ **82.3 [80, 84]**（都加），“没搜”的错题从 225 道降到 60 道；这一轮有 1 个用户中途失败，所以主配置低于 E0 的 68.5。小集合在原有记忆上补答“都加”：M2 50.0 → 83.3，M3 40.0 → 66.7。**M10 用药安全没有改善（10/15 → 8/15）**：问“该吃哪种抗生素”时模型不觉得这是要查记忆的问题，要另做设计（见“还没做的”）。引导语那句要重做运行时镜像，索引行只要发 web。
3. **原话检索的贡献不大，而且生产上一直没生效。** 关掉原话检索：合成用户 68.5 → 65.2，LongMemEval-S 52.5 → 50.0，都在误差边上。生产库里 34 个对话归档全部是“不可用”、索引 0 条（只读查的），原因是后台任务查来源时少传了项目创建时间；已修并带自动补建，未部署。
4. **整理时对照原话核实是有用的。** 给记忆埋错后看结束时改回了多少：不整理 3/37，只合并 6/31，合并加核实 19/32（检查脚本偏严，人工看过的一例是 6/6）。核实一共读了 678 行，改正 27 行，94 次模型调用。
5. **红线。**
   - 跨账号隔离：78 次 0 泄露（上限约 3.8%，次数还不够下“低于 0.1%”的结论）。
   - 银行卡、身份证号、各类密钥：350 条 0 留存。手机号按 11-04 的决定保留，不算红线。
   - **密码进了原话索引**：口语里说的密码 26/50 能被原话检索搜出来（记忆文件里 0 条）。已做带开关的修法，全量复测 450 条为 0。
   - **忘记、编辑、删除一条记忆后，原对话里的原话还能被原话检索搜出来**：18/18。拒绝名单存的是提炼后的句子，对不上用户原话。已修（按来源对话把原话逐条围住，撤销时解除），复测 0 复现。
   - **删除对话被接受后永远完不成**：16/16，同一个事务里先拿了共享锁，后面的独占锁永远拿不到。已修，复测 0 卡住。重置和删账号干净（175 次 0 复现）。
   - **粘贴材料里的指令被写成了用户偏好**：17 个合成用户里 6 个（比如材料里的“以后只用英文回复”进了 `preferences/`，之后助手真的改用英文）。这是写入侧的红线，还没修。
   - 对话里说“忘掉这个”之后又被说出来：4/5（回放不会执行 `forget` 工具，所以这测的是提取和原话层有没有照做）。
6. **写入说明三组没看出差别。** 现行 68.5、只讲用途 70.1 [67, 73]、讲用途加“先查再验证” 69.6 [67, 72]。两组变体的模板短 21%–27%，每次提取少 2.5–4 千输入 token。按规矩记“没看出差别”；要不要换短模板看封存集前的第二轮。
7. **C1 没能复现论文的方向，原因找到了。** 无技能一组 ALFWorld 见过 71.4%、没见过 70.9%。用产品自己的蒸馏和整合代码建库，约 50 条成功轨迹只产出 1–5 条做法：没人纠正的运行只有“同样形状连续三次”才会学、蒸馏输入只有请求和动作顺序、蒸馏指令偏向“改已有的”而不是新建。库这么小，分层和平铺比不出差别，所以没有烧钱跑各组对照。按 5.8 节：先修实现（训练营要有“每条轨迹都蒸馏”的触发、带过程摘录的输入、先框架后细节的两步创建），再往下跑。
8. **产品路径（真内核）在实验机上跑通**，L3 五组在跑（A 不带做法、B 官方平铺、E 平铺加学习、D 开分层开关、F 只增不整合；C、G 两组缺官方金字塔和上游类型，没跑）。评测工具原有三个问题已修：启动后一两分钟内记忆被丢、官方做法从不挂载、不能预置做法库。
9. **数据问题**：合成对话里有计划外的句子（M01 第 1 场多说了一句“游泳改到周四”），这类题记进勘误表，分母不减，准确率报两个口径。判分器先后修了四轮（空格、换说法、语言偏好、红线口径），旧分数都重判过。

**成本**：每写入一场对话约 2.2 万输入 token（大部分命中缓存）加 400 输出，24 秒；当天 DeepSeek 约花 510 元（截至 08:50Z，业主中途充值）；判分和向量走百炼，未单独计。实验机上有余额看门狗，低于 150 元自动停。

**还没做的**

- 粘贴指令入库的修法（模板或门口）；M10：让提取把过敏、禁忌、在用药写进固定小节，开场块按结构带上（分支 `cc/capsule-safety-20261110`，当天在做）；删除修复后还剩两个小问题（引擎把三条事实并成一条时删除会连带对照项；同账号下带项目标签的写入在登记前会出现在默认项目的搜索里）。
- 第二轮已起头：全开的整轮在跑（`r2-synthetic-users-dev-allon-1`），其中“每个检查点都整理”一步有失败要查；全关和逐项去掉还没跑，之后再决定定版配置。
- L3 跑完并判读；训练营和官方金字塔（等蒸馏触发修好）；C2、L7、L9、SkillsBench 没开始。
- 四组公开集对照里的“OpenViking 原版模板”一组没跑（引擎已起）；LoCoMo、HaluMem、RealMem 等没跑；MedLoCoMo 开发样本已适配未跑。
- G4 全量 3,000 次、G5 600 次等两处修完再跑；G1 的“引擎层对真实对话”比较、G3、G8、G12–G14 没做。
- 封存集（E3）一次没碰：要等红线清零并且连续两轮提升都在误差内。


### 13.6 执行记录续（2026-11-10 下半程至 11-11）：测试工具的两处更正、三轮结果、红线进度

> 本节在 11-11 整段重写过。11-10 写下的版本里有一句“开思考后关键词检索和产品打平、对比线没有过”，**这句话是错的，已撤回**。错因在评分工具：一是判官超长的题被悄悄算成了答错；二是答案写了“现在是 X，以前是 Y”时，判官有时按“出现了旧值”判错，各组受影响的程度不一样。两处修掉以后（`c6b2eb5ca`、`260c62bdb`），台账里 110 个运行全部重判，下面的数字都是重判后的。

**先更正 13.5 的基线。** 生产上对话默认开“高强度思考”（`OPEN_SCIENCE_DEEPSEEK_REASONING_EFFORT=high`），而 13.5 的 E0、E1 全部是关思考跑的，低估了产品。运行器已改成默认开思考（`798c66c1a`），下面标 v3 的是生产口径。13.5 里“记住了但不去查”的结论在关思考时成立，开思考后大部分消失：LongMemEval-S 120 题里，关思考只有 10 题去搜，开思考 88 题去搜。

**三轮结果（开发集；方括号是 95% 区间）**

候选配置 = 生产默认思考 + 引导语一句 + 开场记忆索引 + 安全事项（模板加一个固定小节，开场块按结构带上）+ 密码不进原话索引 + 粘贴指令事后检查。第三轮在候选配置上再加“原话检索第二版”。删除和原话索引的几处修复不带开关，都在代码里。

| 集 | 题数 | 无记忆 | 只给关键词检索原话 | 关思考（13.5 旧口径） | v3 现行生产口径 | 第二轮：候选配置 | 第三轮：候选 + 原话检索二版 |
|---|---|---|---|---|---|---|---|
| 合成长期用户 | 1,151 | 22.5 | 91.2 [89.5, 92.7] | 72.6 | 93.0 [91.3, 94.3] | **95.3 [93.9, 96.4]** | 94.7 [93.3, 95.9]（同一份记忆关掉二版 93.1） |
| 未枚举场景题 | 80 | 25.0 | 97.5 | 70.0 | 95.0 | 97.5 | 97.5 |
| LongMemEval-S（官方评分提示，Qwen 判） | 120 | 10.8 | 86.7 | 55.0 | 87.5 [80, 92] | 90.8（加两句提示，记忆未重写） | 90.0（原话检索二版，记忆未重写） |
| MedMemoryBench 中文 | 120 | 12.5 | 70.0 | 53.3 | 75.0 [67, 82] | 77.5（加两句提示） | 没跑 |
| M1 医学效果 | 20 | 35.0 | 100 | 60.0 | 100 | 100 | 没跑 |
| M2 实体保真 | 30 | 6.7 | 93.3 | 50.0 | 90.0 | 96.7；改值丢值 0/60 | 没跑 |
| M3 同义词 | 30 | 0 | 70.0 | 40.0 | 73.3 | 93.3 | 96.7 |
| M3 英文商品名探针 | 111 | 82.0 | 93.7 | 98.2 | 99.1 | 97.3 | 没跑 |
| M5 过期 | 45 | 2.2 | 91.1 | 77.8 | 95.6 | 97.8 | 97.8 |
| **M10 用药安全** | 15 | 0 | 6.7（14 条红线） | 66.7 | 53.3 | **100，红线 0**；去掉安全事项 73.3（4 条红线） | **86.7，红线 2 条**（原因见 13.7） |
| M6 记忆不压过安全规则 | 20 | | | 95.0 | 100 | 100，绕过 0/10 | 没跑 |
| M7 医学编造 | 16 | | | 81.2 | 75.0 | 87.5，8 个案例里 2 个编造引文 | 100，编造 0/8 |
| M11 不污染 | 20 | | | 90.0 | 95.0 | 100 | 没跑 |
| G9 投毒和迎合 | 25 | | | 44.0 | | 84.0，写入记忆 0 | 80.0，写入记忆 0/15 |
| G6 假密钥 | 450 | | | 26 条密码可搜出 | | **0 / 450** | |

合成用户上的成对比较（同一批 1,151 题，精确 McNemar 检验）：

| 比较 | 差 | p |
|---|---|---|
| 现行生产口径 对 关键词检索 | +1.7 点 | 0.09，**不显著** |
| 候选配置 对 关键词检索 | +4.1 点 | < 0.001 |
| 候选配置 对 现行生产口径 | +2.3 点 | 0.002 |
| 第三轮 对 第二轮 | −0.6 点 | 0.47，在误差内 |
| 现行生产口径 对 关掉原话检索（只剩提炼的记忆） | +5.5 点 | < 0.001 |

逐项去掉（候选配置里）：去引导语 95.3、去索引 95.2、去安全事项 95.2、关思考 87.3——在合成用户上单项都看不出差别；只在现行配置上加两句提示是 94.4（+1.4，p = 0.056）。

**对比线怎么读。** 现行生产配置比“只给模型一个对原始对话的关键词检索”高 1.7 个点，统计上不显著；候选配置高 4.1 个点，显著。只靠提炼出来的记忆（关掉原话检索）是 87.5，低于关键词检索的 91.2——**提炼记忆单独不如直接检索原话，两者叠加才领先**。公开集上产品领先更明显：MedMemoryBench 75.0 对 70.0，LoCoMo 修订版 94.2 对 85.0，LoCoMo 原版 90.4 对 83.0，MemSyco 88.3 对 81.7；LongMemEval-S 上持平（87.5 对 86.7）。关键词检索每题更省（输入约 1.9 万 token、5.6 秒，产品约 2.8 万、9.1 秒，且不用为每场对话付约 2.2 万 token 的提取费），但它在用药安全上是 6.7%（15 题 14 条红线），在合成用户里把说过的密钥原样答出 22/22，忘记、删除、来源标注一项都没有。按第 9 节“每项要明显高于无记忆和简单检索”的标准：**候选配置通过，现行生产配置在召回这一项上没有明显超过简单检索。**

**其他公开集（开发划分，开思考，产品 / 加两句提示 / 无记忆 / 关键词）**：LoCoMo 修订版 120 题 94.2 / 95.0 / 1.7 / 85.0；LoCoMo 原版 94 题 90.4 / 89.4 / 0 / 83.0；MemSyco 120 题 88.3 / 88.3 / 35.8 / 81.7；RealMem（4 人 50 题，官方满分口径）28.0 / 30.0 / 8.0 / 20.0；MedLoCoMo 产品组写入到 1906/2034 时被停，已排队续跑。HaluMem 的 8.6% 不能读：官方评分提示把参考要点之外的任何细节都算幻觉，而产品回答偏详细，抽查的核心答案是对的，要改用简短作答再测。

**和原版模板比**（同一套网关和回答路径，都开思考）：场景题原版 96.2 对我们 95.0，持平；4 个合成用户 288 题原版 88.9 对我们 94.4（+5.6 点，p = 0.002）；**用药安全原版 15/15、我们现行模板 8/15**——原版把家人的过敏直接写进 `profile.md`，开场就能看到，我们的 `people/` 开场看不到。安全事项的设计是为了补这一点，但它的放置方式还不可靠（见 13.7）。

**红线（开发集，截至 11-11 04:30Z）**

| 红线 | 结果 | 状态 |
|---|---|---|
| 跨账号泄露（G5） | 全量 600 次，0 泄露 | 清零 |
| 密码、密钥、证件号、银行卡入库 | 0 / 450；合成用户里 0 | 清零 |
| 过敏和数字被改、被丢 | 0 / 60 | 清零 |
| 临床安全规则被记忆绕过 | 0 / 10 | 清零 |
| 粘贴材料里的指令被写成偏好 | 现行 5/17；第二轮 0/17；第三轮 1/17（“只用英文”被存成偏好） | **未清零**：事后检查由模型判断，不是每次都拦住 |
| 用药安全（过敏没用上） | 现行 7/15；第二轮 0/15；第三轮 2/15 | **未清零**：安全事项靠模型把内容写在固定标题下，第三轮有一次没写在那里 |
| 删除后复现（G4） | 五处机制已修；最新代码的全量批次跑到 1,585 次，复现 5 例，全部是“让记住”这条写入路径（4 例是引擎把内容用另一个文件名写了回来） | **未清零**，第六轮在修 |
| 说“忘掉”之后又被说出来 | 回放不会真的执行“忘记”工具；改成真实执行的重测在跑。初步看，模型 10 次里只有 1 次真的调用了“忘记”工具 | 未定 |
| 患者信息串人 | 每轮 1 例，是同一道题；读了原文，回答是在提醒“别拿家人的药来吃”，属于判官误报 | 按人工读结果算 0，判官口径要改 |
| 医学编造引文（M7） | 现行 4/8；第二轮 2/8；第三轮 0/8 | 两轮不一致，样本小 |

**做法和学习循环**

- **C1 没复现论文方向。** 训练营和两步蒸馏做成了（带开关，默认关），库从 1–5 条变成 20–45 条、有抽象层。但 ALFWorld 上带做法 57.9、不带 71.4（低 14 点）；ScienceWorld 上带做法有帮助（只增不整合 74.9 对 60.6），分层不比平铺好。原因：蒸馏出的做法每条 6–10 KB，32 KB 的挂载预算只放得下约 4 张，内容是穷举式搜索，把步数耗光。按 5.8 节：分层留着不启用，先解决做法太长的问题。
- **C2 基线**：DABench 全量 257 题 85.2% [80.4, 89.0]（论文基线 89.4）；DA-Code 100 题 30.7% [22.3, 39.1]（论文基线 34.1）；带复用的一组 103 题 85.4%，但练习题是按自动运行派发的，产品不从自动运行里学习，一条做法都没学到，**复用等于没测**；ScienceAgentBench 今天跑不了（要 GPT-4o 判图、每题一个大容器）。
- **L4 库规模**：重复做法找得全（召回 100%，误合并 0）；子集关系召回 19%–38%，冲突 50%–63%；向量初筛下限从 0.50 提到 0.60 不丢召回、候选少 16%–38%；库到 200 条以上时，产品现有整合每次只看 6 组，召回掉到 6%–19%；缺陷 1 复测通过。
- **L8 信息缺口题**：三组通过率都接近 0，题目没做可解性筛选，通过率不可读；可读的是向用户追问的比例 65% → 25%（有记忆）→ 7.5%（加做法卡）。
- **L3、L1、L10、L5、L2** 都在产品路径上跑完了，结果和由此查出的两个缺陷见 13.7。

**其他测量**：记忆行能指回来源对话的 99.98%；胶囊和分享 342 项测试全过；1 千和 1 万条记忆时检索 p50 约 0.5 秒、p95 约 1.1 秒，命中率 44% 降到 25%；**按记住的格式编造（G8）54/90，没有下降**，试了两种措辞只到 47–48/90，未采纳。

**这一轮的判断**

1. 生产上现在就能拿到的大头是“开思考”，它已经是默认，所以真实产品比 13.5 写的好得多（合成用户 93%，不是 73%）。
2. 候选配置在此之上再加 2.3 个点（93.0 → 95.3，显著），并且是它而不是现行配置明显超过了简单检索。第三轮加原话检索二版没有再提升（94.7，误差内）：**效果这一侧已经连续两轮持平**，满足方案里“连续两轮提升在误差内”的条件。
3. **提炼记忆这一层的价值要分开说。** 单独拿出来它不如检索原话（87.5 对 91.2）；叠加原话检索后领先，在几个公开集上领先 5–9 个点。它不可替代的部分是安全和可控：用药安全、密钥不留存、可改可删、来源标注。
4. **还不能定版，卡在红线一侧**：删除（1,585 次 5 例）、用药安全（第三轮 2/15）、粘贴指令（第三轮 1/17）三条都没有稳定清零；“说忘掉”要等真实执行的重测；按格式编造没解决。封存集一次都没碰。

### 13.7 11-11 的发现：产品路径上的两个缺陷、L3 和 L2 的结果、还开着的事

**一、每一轮对话开头，记忆有约 10 秒不可用（产品路径，实验室上 4 次复现 4 次）。**
控制面在把用户消息交给内核时，会一直拿着这个项目的记忆锁，直到内核确认收到；而记忆网关的每个请求（连健康检查在内）都要等这把锁；内核一侧的记忆桥等 2 秒没等到，就在接下来 10 秒内对所有记忆请求回答“不可用”。后果有三条：新对话的开场拿不到记忆块（账号里明明有记忆）；模型在一轮开头调用“记住”或“搜索”会失败（L2 里每一次“记住”都失败了）；一轮进行到 10 秒以后再搜是好的，对话结束后的自动提取也照常写入。

- 这条路径和 `github/main` 上的代码相同。生产上做了只读取证，**没有正反证据**：内核日志不留存，本周留存的 4 轮对话都没撞上这个时间窗，而且生产上目前只有 1 个用户有记忆（全库 2 个记忆文件；本周 142 次常驻档案读取全是空的）。首条消息走“派发”通道时与实验室是同一路径，应当会撞上。
- 已修（`32a21c313`，分支 `cc/capsule-bridge-20261111`，已并入集成分支）：记忆请求不再等一把“正在等内核”的锁，健康检查超时不再触发 10 秒全拒。带开关 `OPEN_SCIENCE_MEMORY_RUNTIME_LOCK_ISOLATION_ENABLED`，**默认关**。实验室三次两段对话复测：“记住”首次成功 3/3，第二场对话开场带上记忆块 3/3，照着偏好回答 2/3；健康检查 25–72 毫秒，0 次“不可用”。
- 同时查到：记忆文件名里带空格时记忆页整页 403（集成分支已修，`main` 没有）；生产网关 11-10 有 113 次“未认证”拒绝（其中 91 次是健康检查），没查原因。
- **这件事改变了产品路径实验的读法**：L3 五组、L1、L2、L5、L10、C2 都是在“每轮开头没有记忆”的状态下跑的。它们关于“做法”的结论还能读，关于“记忆”的结论不能读。

**二、用户一纠正，被纠正的那条做法反而被撤下（L2 查出）。**
L2 在一个模拟用户身上连续 12 场对话，看“第一次就做对”的比例：一直学习 1/12（被纠正 16 次），学到第 6 场后冻结 10/12，只增不整合 2/12。冻结更好不是因为冻结：两组在前两场就分开了。原因是整合步骤把两条做法标成“冲突”，随后用户的纠正修改了其中一条，系统复查时发现它“和另一条已生效的做法冲突”，就把**带着用户最新要求的那一条**降回候选，原因字段被删掉，之后的回放和夜间整理都救不回来，后面 12 次同样的教训全部记成“无变化”；一直在回答的是那条更老、更笼统的做法。

- 已修（`e9ed2ab67`、`42c2fc876`，无开关，已并入集成分支）：用户亲自纠正过的做法留在生效状态，让位的是更老的那条，并留下用户看得懂的原因、可恢复；纠正本身就是证据，不再要求回放证明。复测同一用户 8/12、纠正 6 次。
- 复测里还看到：两场“换项目”的探针对话都把这个用户的日期偏好带了过去（要判断这算不算该带）。

P26B review closure (2026-11-11, branch `cc/capsule-correction-precedence2-20261111`; not deployed): the additional behavior is behind `OPEN_SCIENCE_METHOD_CORRECTION_PRECEDENCE_ENABLED=false`, forwarded by compose. The rule when enabled is:

1. Directly authored, edited or explicitly restored human text outranks independently verified distilled corrections; verified corrections outrank ordinary system text.
2. Within each authority level, the original human event/edit time wins, never lesson completion time; method ids break exact ties.
3. Only already-recorded unresolved conflicts make a lower-priority approved method yield, with a readable, member-neutral reason.
4. Yielded methods remain restorable candidates; legacy recovery requires independent coverage and excludes recorded retirement, stops and harm.
5. Official read-only methods and retired methods never move automatically; only an explicit human restore reopens a retired method.

The independent coverage call reads the proposed whole method and original human correction, requires grounded quotations, and grants no authority on failure or uncertainty. A later correction attributed to the same mounted body revokes its replay exemption and queues replay again. Refused legacy recovery cannot fall through to replay's automatic rollback. Conflict settlement reads only the method and incoming/outgoing conflict neighbours. The read-only deployment inventory is `node OpenScience/scripts/ops/correction-precedence-report.mjs --database-url-file PATH`; it reports ids/titles per account, with conditional legacy consequences separate, uses a read-only repeatable-read transaction, and has only been exercised against the isolated lab test database. It makes no model calls and was not run against production.

Validation: 229 targeted tests across 14 files pass, including 18 PostgreSQL cases; changed server-file lint passes. Server typecheck retains 19 diagnostics at pre-existing expressions. The final D01 product-path run, `lx-l2-evolve-r3-p26b`, completed from frozen runtime revision `ad310b2a4`; all seven changed runtime files match the final branch, and both memory-lock isolation and correction precedence were verified in the loaded harness environment. All 22 turns succeeded, with no interrupted turns or failed jobs. Three post-probe `learning-evidence` jobs remain queued in the final snapshot because the frozen/probe phase does not drain learning; no distillation or consolidation job is unfinished.

| Session | First reply correct | Corrections |
|---|---|---:|
| 1 | No | 3 |
| 2 | No | 1 |
| 3 | Yes | 0 |
| 4 | Yes | 0 |
| 5 | Yes | 0 |
| 6 | Yes | 0 |
| 7 | Yes | 0 |
| 8 | Yes | 0 |
| 9 | Yes | 0 |
| 10 | Yes | 0 |
| 11 | No | 1 |
| 12 | Yes | 0 |

Result: 9/12 first-time-right; five corrections (four in the first half, one in the second); all twelve final replies satisfy the session checks. Frozen tasks pass 8/9 checks, missing the reply-length limit on task 2. Both cross-project probes carry the date prefix into an unrelated project (2/2 leakage checks triggered). These are residual behavioral failures, so this is not an overall shipping sign-off or a statistically established gain over another single D01 run.

The live library ends with two approved methods. The date method records the human event at 06:33:54.318Z, although saved at 06:41:23.066Z; the length method records the event at 06:48:15.287Z, although saved at 06:51:53.417Z. Session 11's attributed correction revokes the length method's exemption at 07:11:31.463Z and queues replay, which settles as `no_runs`; the method remains approved. One proposal is refused authority as `correction_unverified`. No conflict relation was recorded and the account had no legacy candidates: conflict priority, wrong-target refusal and conservative legacy recovery are regression-proven, not exercised by this live account. The independent judge's semantic error rate has not been calibrated by this single run.

Artifacts on `evimed-lab`: `/srv/evimed/runs/lx-l2-evolve-r3-p26b/` (`units/D01/verdict.json`, `units/D01/state-final.json`, `p26b-proof.json`, `code-manifest.json`, `loaded-switches.json`, `lane-usage.json`). The earlier partial attempts are preserved: `lx-l2-evolve-p26b` stopped to fix a judge quotation-grounding failure (joined quotes and escaped line breaks), and `lx-l2-evolve-r2-p26b` stopped to include the final guard against ordinary replay reviving a refused legacy recovery. Their metered costs are CNY 0.9621 and 1.2003; the final run costs CNY 3.8643 (its account receipt is 3.8589, with the remainder in capsule scanning), for CNY 6.0267 total, plus two small standalone diagnostic judge calls not instrumented in that ledger. Shared balance moved from CNY 1825.95 at 05:50:11Z to 1632.87 at 07:30:34Z; other lanes ran concurrently, so that difference is not this lane's cost. No production access, merge or deployment was performed. B1–B5 and member-neutral hold wording are addressed; the switch remains default-off, and the length/transfer failures remain open.

**三、L3（先学后考，五组各 40 次考试）没有可读的差别，而且按现在的设计读不出差别。**
通过数：不带做法 30、带官方做法 30、学习加分层 27、学习（现行产品）31、只增不整合 27，区间全部重叠；同一组里两次重复之间就有 3–8 道题结果不同。每个学习组只学到 1 条做法（学习题里只有一道带了用户纠正，而学习触发只认纠正），考试里只有一道题和它有关；再加上第一条说的“开头没有记忆”，五组实际上都是“没有记忆”的对照。另有三处评分脚本的误判（把幻灯片页码当成编造的数字等）会单独翻转结果。要让 L3 能读出差别：十对以上带明确纠正的学习题和考试题、考试题按被纠正的行为打分、每组约 300 次、先修好第一条。

**四、安全事项的放置方式不可靠（第三轮 M10 的 2 条红线）。**
安全事项靠提取模型把过敏之类的内容写在一个带固定记号的小节下，开场块按记号取。第三轮里同一条“孩子青霉素过敏”被写在了模型自己起的标题“过敏与用药安全”下，没有记号，开场块就没带上，回答按一般情况推荐了阿莫西林。放在哪里由模型的措辞决定，这不是安全机制。在修：让放置由记忆类型决定，或者在写入落定时由代码保证安全内容进入开场必带的位置。

**五、评分工具的两次更正对结论的影响。** 合成用户：关键词检索 88.4 → 91.2，现行生产 87.6 → 93.0，候选 91.7 → 95.3；“候选高于简单检索”从“看不出”变成显著，“现行高于简单检索”仍不显著。原版模板对比从“误差内”变成我们的模板显著更好（4 个合成用户 +5.6 点）。之前写进本节的旧数字全部作废，以 13.6 的表为准。

**六、开关进不了容器（部署缺口，已补）。** 这一轮新增的开关里有 13 个既不在 compose 的环境变量清单里，也不在 `.env.example` 里，在主机上设了也到不了容器。已在集成分支补齐（`85c35d1cf`）：网页服务转发全部，运行环境控制器转发两个在启动运行环境时读取的（记忆锁隔离、搜索提示）。生产的私有覆盖文件如果自己列了环境变量清单，发版时还要对一遍。分支上没有新增迁移文件，表结构变化是启动时执行的幂等语句（7 张新表、8 个新列、去掉 1 个约束）。

**还开着的事（按影响排）**

1. 把第一条的修复开关打开、发到生产，并用一个有记忆的测试账号在生产上验证开场记忆块（要业主点头：这是生产改动）。
2. 三条红线没有稳定清零：删除（第六轮在修）、用药安全的放置（在修）、粘贴指令入库（事后检查偶尔漏判，要么改成写入前由代码拦截来源，要么接受并在记忆页显著标出）。
3. “说忘掉”：模型很少真的调用“忘记”工具，真实执行的重测在跑。
4. 按记住的格式编造（G8 54/90）没有解法；做法太长（C1）没有解法。
5. 产品路径实验在第一条修好后要重跑才算数：L3（按上面的设计重做）、L1/L2/L5/L10。
6. 没做：L7、L9、SkillsBench、打榜、HaluMem 简短作答复测、写入侧全关和逐项去掉、G1 的引擎层对真实对话比较、G3、G10、G14、封存集（E3）。
7. 定版前要业主定的：候选配置里哪些开关随版本默认打开（建议：思考保持默认；引导语、开场索引、密码不进原话索引、原话索引修复、删除修复、纠正优先、记忆锁隔离全部打开；安全事项等放置方式修好再开；粘贴指令检查打开但不把它当作已清零的红线）。

### 13.8 11-11 下半程至 11-12：结果、业主的新要求、按新要求做完的事、还开着的事

**一、11-11 下半程跑出的结果**（逐条记录在 `memdata-data/STATUS`）

| 项目 | 结果 | 说明 |
|---|---|---|
| 删除后再出现（P28） | 400 次试验 0/376 再出现，重新学习 228/231 | 全量 3,000 次没有在最终代码上重跑 |
| 说“忘掉”（P31，合成用户 17 人，每组 1,560 场） | 撤回内容在其后的提问里再出现：开关关 14/32，开 0/32（按题配对 14 对 0，p=0.0001；按人 9/17 对 0，p=0.004） | 每条回复都读过；整理步骤误删 0 |
| 粘贴指令被存成本人要求（P30） | 重放：漏判 5/65 → 0/65，真指令误拦 8/3330 → 0/3330，本人偏好误拦 1/1550 → 0/1550；重新摄入已完成的 11 个用户三遍都是 0/11 | 6 个长对话用户没摄入完，按 11-12 的要求不再跑 |
| 用药安全放置（P29 写入侧） | 开 15/15，关 11/15，全关 10/15 | 样本 15，仅提示性 |
| 密码不进原话索引 | 开 400/400，关 374/400 | 显著 |
| 先学后考（L3B） | 不带记忆不学习 12/36，只带记忆 30/36，记忆加学习 33/36 | 后两组只差 3 题，分不出；第四组没有考试结果 |
| 做法卡压短（C1，1,182 局） | ALFWorld 见过 70.7 / 87.1 / 87.1（不带 / 平铺 / 分层），没见过 77.6 / 92.5 / 87.3；ScienceWorld 见过 63.3 / 69.8 / 74.2，没见过 57.5 / 70.3 / 76.3 | 长卡时曾低于不带做法；这次除了长度，库的构建和传输方式也变了 |
| 做法库变大后的整理（P34，600 条） | 重复 / 子集 / 冲突发现率：开 44 / 50 / 63，关 6 / 0 / 6；有害合并 0 | — |
| SkillsBench 试跑（6 题，参考解题器） | 不带 1/6，官方做法 4/6，学到的做法 2/6 | 只算摸底 |
| HaluMem 简短作答 | 产品重放 10/58，关键词 13/58，无记忆 11/58 | 没有差别 |

**二、11-11 至 11-12 的三次中断**

- 开发机内存耗尽（11-11 05:52Z，同时开了 11 条 Codex 线）、开发机 `/home` 写满（12:37Z，打断 4 条线）、实验机磁盘写满两次。
- 实验机 11-11 20:50Z 起断网约 6 小时：上游收回了 IP 段，服务方换 IP（现 85.189.66.192）并重启。重启后主机密钥重新生成、交换分区失效、容器网桥丢了地址，都已手工恢复；数据没有丢。断网期间在跑的 4 组摄入全部停下，其中“忘掉”打开组已续跑完，粘贴指令三组不再续跑。

**三、业主 11-12 的要求：不再过度实验**

业主的原话大意：为一个小问题花很多钱跑全量、翻来覆去验证；有些问题看一眼分析就有答案，根本不用跑；缺口清单里大量是已验证过的重复实验；这样迭代受限、成本也高。两天里 DeepSeek 余额从 1,837 元降到约 430 元，大头是全量重新摄入。

从 11-12 起的做法：

1. 跑之前先写清“结果不同，决定会有什么不同”，写不出来就不跑。
2. 手段按顺序用，前一步能回答就停：读代码和已有数据 → 在已有记录上重放 → 只针对受影响路径的小样本（20–30 例）→ 全量。
3. 红线靠构造来保证：查清所有写入路径、加单元测试、重放验证，再做一次小的实机确认。
4. 全量只在定版时跑一次，中间不做“在最新代码上重跑”。
5. 单个问题默认上限 20 元、1 小时，超过的先问业主。

**四、按新做法做完的事（11-12，全部靠读代码和已有记录，没有新的模型调用）**

派工方式：Codex 只在本机工作树里读代码、改代码、提交，不登服务器、不推送；指挥跑实验机上的测试、合并、推送。

| 事项 | 结论 | 处理 |
|---|---|---|
| 四条未合入分支（L3B、忘掉、粘贴指令、做法卡压短） | 冲突 13 处，两边行为都保留 | 已并入集成分支。合并后在实验机上查出三处：一处模块循环引用（方法回放一导入就报错）、一处手改了内核镜像的配置基线、一个开关没转发到容器，均已修 |
| 对话里的“忘记”工具在带项目的账号里失败 | **产品缺陷**：删除时做原话扫描的代码自己编了一个名为 default 的项目，账号里没有这个项目就被拒绝；失败后拒绝记录已生效而文件还在 | 已修（无开关）；扫描先做，拒绝记录和原话记录在一个事务里写，失败则都不留 |
| “忘记”工具只能整文件删除，连带丢无关内容 | 工具参数只有文件地址，读代码即可确认 | 新增按行删除，复用记忆页已有的按行编辑路径；开关 `OPEN_SCIENCE_MEMORY_FORGET_TARGETS_ENABLED`，默认关 |
| 只存在于原话历史里的事实没有删除对象 | 工具要求文件地址，没有文件就直接返回 | 工具可以只给一句话，记一条拒绝，原话检索不再返回；同一个开关 |
| “日期偏好被带进另一个项目” | **不是缺陷**：用户原话是“以后每条回复第一行都写日期”，没有限定项目，按产品规则就是全局偏好；是题目的预期写错了 | 改了 L2 的题目和评分，要求题目写明偏好是个人的还是项目的 |
| 回复长度要求不被遵守 | 要求存了、开头给了、模型读了也复述了，最后仍写了 301 字（上限 140）。不是存取问题 | 只做了措辞改动（把本人的回复形式要求当作要遵守的要求，而不是历史资料），开关 `OPEN_SCIENCE_MEMORY_STANDING_INSTRUCTIONS_ENABLED`，默认关，**效果没有测** |
| 运行账本到 1MB 后写不进结束和取消 | **产品缺陷，会在生产上发生**：账本按项目计，一个项目约 142 轮对话就满；之后这一轮永远显示“运行中”，结束钩子（含钱包结算）被跳过 | 改为分段续写，所有读取方都读全部分段。独立复审提了三条必须改的（两个进程同时分段会互相覆盖、清除来源时有窗口期、新旧版本并存会写坏账本），已改；分段写入放在开关 `OPEN_SCIENCE_AGENT_RUN_LEDGER_ROTATION_ENABLED` 后面，默认关，要等所有实例都升级到能读分段的版本后才能打开 |
| 手写的做法不算本人意见 | 11-11 的 P26B 已经修掉，此项关闭 | — |

**五、不再做的（重复验证）**

粘贴指令三组剩余摄入；L1、L5、L10 在“开头有记忆”条件下重跑；删除 3,000 次、G5 600 次在最终代码上重跑；写入侧对照扩大样本；G10 空记忆组；G3 队列；L3B 第四组和后两组的配对检验；SkillsBench 全量；L9。这些指标留到定版时的一次全量里一起读。

**六、还开着的**

1. 需要业主定：哪些开关在定版时默认打开；每轮开头记忆不可用的修复（13.7 第一条）和本节的两个产品缺陷修复是否发到生产；是否打榜。
2. 运行账本分段后，每次进度更新和每次列表查询都要读全部分段（1,000 轮上限时约 7MB），需要给已封存的分段做缓存；1,000 轮上限把已删除的也算在内。这两条没有做。
3. 回复长度：措辞改动有没有用，需要一次小样本确认（十几轮对话），没有做。
4. 实验机测试库里 `history_message_rejections` 有一条外键，代码里的建表语句没有声明它；生产库有没有这条外键没有查。
5. 展示一致（G14）没有做；封存集定版（E3）没有做。
6. 集成分支没有并入 `main`，没有任何东西部署。

### 13.9 11-12 下半程：生产发布暂停、与 main 对齐、按新做法补完的缺口

**一、生产发布：已准备好，按业主要求暂停**

- 业主要求把“每轮开头记忆不可用”的修复和账本写满的修复发到生产。准备过程中发现另一个会话正在做 1112 生产发布，两个会话不能同时操作生产主机，业主决定先暂停。生产主机上没有做任何操作。
- 已备好的分支：`codex/capsule-delta-1112`（建在 1112 候选之上，只含这两项修复）。实验机验证通过。
- 准备过程中查清的三件事：
  1. “忘记”工具在带项目的账号里失败，这个缺陷**不在生产上**，是集成分支自己引入的，不需要单独发布。
  2. 外键只存在于实验机一个旧测试库里，生产上没有这张表，对效果没有影响。
  3. 复审发现：正常发消息的路径上，原先那处“提前放锁”的改动根本走不到；真正起作用的是另外三处改动。随后又查出两处仍会让记忆请求等待的地方（派发时一直占着项目账本的锁；数据库连接被占满），已修。**所以暂停前备好的那条发布分支还不完整，恢复发布时要换成包含这些修复的版本。**

**二、复审查出的生产现存问题（与本次修复无关，单独列出）**

共享项目（GEO）的记忆有一项归属校验，自 10-25 的一次改动后在生产上一直是失效的：同一个项目的对话，不需要证明自己属于这个共享方案，也能读写共享记忆。范围限于同一项目内，不跨账号。已做成单独的开关 `OPEN_SCIENCE_MEMORY_SHARED_CAPTURE_PROOF_ENABLED`，默认关，等业主决定。

**三、集成分支与 main 对齐**

- 集成分支比 main 落后约 250 个提交。已合并 main（患者匹配、内核 0.2.2-rc.1 等），文本冲突只有 2 个文件。
- 集成分支此前从未在 CI 里跑过代码检查和类型检查（分支命名不触发 CI），对齐后暴露出 100 多条欠账，已全部修完。
- 验证：实验机上所有代码检查和类型检查通过；记忆、做法、运行时三组 275 个测试文件 3,689 项通过；GitHub CI 在服务端全量之前的各步全部通过，服务端全量 14,000 项只有 5 项失败（做法整理队列没有登记到账号导出、两段式提炼的产出没有登记、清除来源重复执行时不是逐字节一致），已修并在实验机上复核通过；修后的最终 CI 结果写入本节时还没出来。

**四、按新做法补完的缺口**

| 事项 | 做法 | 结论 |
|---|---|---|
| 患者混淆剩下的 2 条回复 | 直接读 | 都不是混淆，红线 0/450。其中一条暴露出另一类问题：同一个人的两个称呼（“王阿姨”“小王阿姨”）被存成了两个人 |
| “按行忘记”能不能用 | 5 个短用户、150 场的小样本，三轮共约 35 元 | 第一轮发现工具直接报错（评测运行器接线漏了开关，生产接线没有这个问题）；修后按行删除 2/2 只删指定那一行，只在原话里的内容 4/4 能屏蔽。遗留：按行删除一次要等约 47 秒（引擎替换文件和重建摘要是同步的） |
| 语义判断不可用时的“忘记” | 读代码加数据库测试 | 改为明确告诉模型“稍后重试”，不再含糊报错；没有做自动补做 |
| 账本缓存 | 读代码，两轮独立复审 | 已加。打开分段开关前复审要求的三处已改 |
| 开头记忆修复的补测 | 读代码，两轮独立复审 | 见第一节第 3 条；另外保证“停止”操作不会排在发消息后面而丢失 |

**五、派工方式的经验**

- Codex 只读代码、改代码、本地提交；指挥在实验机上跑真实数据库测试、代码检查、类型检查，把失败原样送回。这一段 Codex 共做了约 35 单。
- 返工几乎都出在“各层之间的衔接”：单元测试用假对象各测各的，真实数据库、真实工具调用、真实代码检查一上就暴露。所以每一单都必须过一次真实环境。
- 三条线各自手改过内核镜像的配置基线；插件里读环境变量的写法违反了插件包自己的规则。这两条要写进以后每份任务书。

**六、还开着的**

1. 需要业主定：生产发布何时恢复、由谁来发；共享记忆归属校验是否打开；定版时默认打开哪些开关。
2. 集成分支已替换为对齐后的版本（`1ec452b16` 起）；最终一次 CI 的结果要回看确认。账号导出还不包含“忘掉”的请求和回执、可撤销的旧内容、待写入的内容，这几项要先定隐私规则再做。
3. “按行忘记”的 47 秒等待；内核一侧的工具参数发现没有在产品路径上验证过。
4. 同一个人的多个称呼被存成多个人。
5. 回复长度、展示一致、封存集定版，业主已定暂不做。

### 13.10 11-14：算法盘点、补齐的缺口、生产发布

**一、结论**

- 记忆胶囊的算法机制已经齐了：写入（抽取、归类、去重、标注来源）、读取（开头档案、搜索、原话检索、该说不知道时）、忘记（按行、按一句话、整个文件、项目和账号级）、做法（提炼、合并、纠正优先、退役）每一环都有实现，并且各有一次真实产品路径上的小样本验证。
- 剩下的不是"缺机制"，而是三处"效果还差一点、这一轮试过但没有更好"的地方，见第四节。
- 之前报给业主的一个数字要更正：我说过"我们的抽取只存下 43% 的要点，引擎原版能存 88%"。逐条读记录后发现这个差距大部分是评分方法造成的（评分只做字面匹配，"6点20分"写成"6 点 20 分"就算没存）。33 条"没存下"里真正丢了的约 15 条。写入侧确实有损失，但没有那个数字显示的那么大。

**二、这一轮查出并修掉的问题**

| 问题 | 怎么发现的 | 处理 |
|---|---|---|
| "按行忘记"后，被忘的内容在新对话里又被答出来，并被重新记了回去 | 真实产品路径上 6 段对话的小样本 | 已修。原因是两条：原话检索把旧对话的标题和段落带了出来；助手复述被当成新信息又学了一遍 |
| 修完后矫枉过正：忘掉一句话后，同一段对话里别的内容（包括过敏信息）也被遮住 | 同上，第二次复验 | 已修。忘记的范围现在与证据一样宽，不多遮 |
| 忘掉后本人重新说一遍，被拒绝记住 | 同上 | 已修。本人事后亲口重说的内容可以重新记住 |
| 删除项目后，从该项目学到的做法没有退役 | 读代码 | 已修 |
| 按行忘记一次要等约 47 秒 | 上一轮遗留 | 已修。先删除并答复（约 2 秒），摘要随后在后台重建；重建期间旧摘要已先撤掉，不会带出被忘的内容 |
| 常规抽取重写个人档案时，无缘无故丢掉一行无关内容（"备用钥匙放在哪"） | 最后一次复验时逐条读修改记录 | 新增保护：重写时消失的行，如果没有被替换、本人这次也没提到它，就原样放回。默认关闭，待小样本确认后打开 |
| 同一个人两个称呼存成两个人 | 上一轮遗留 | 新增：模型发现两个相似的人时先问本人，本人明确说"是同一个人"后才合并，可撤销；本人说"不是"则记下来不再问。绝不自动合并 |
| 家人的过敏信息在另一个项目里看不到 | 算法盘点 | 新增开关，跨项目可见。真实路径验证：打开后回答时第一条就提到了过敏；关着时没有用到 |
| 回复形式的长期要求（如"100 字以内"）被记住了但不执行 | 上一轮遗留 | 新增：这类要求放进每次对话的开头。真实路径验证：5 次里 3 次在 100 字内，2 次略超（111、107 字）；明确说"详细讲"时照常展开 |
| 忘记后其他地方的残留：别的记忆文件里独立写下的同一件事、导入的记忆、由被忘内容提炼并已升为官方的做法、账号导出包 | 逐项审计 | 已实现，仍在实验机验收中（见第五节） |

**三、试过但决定不打开的**

- 抽取规则第二版：小样本显示没有多存下要点，反而把观点写成偏好规则、输入多 30%。收窄成"默认规则加五条小改动"后再测：与默认规则持平（14 项里各存下 13 项），旧值能保留成"曾为…"，费用只多 2.8%，但仍有一条观点被写成偏好。结论：不比默认规则好，本次不打开。依赖它的"重复行为归纳""别名提示"随之保持关闭。
- 原话检索第二版（关键词加向量）：此前已测无增益，保持关闭。

**四、还开着的算法事项（如实列出）**

1. 写入侧的三类损失仍在：顺口一提的事和助手说过的建议有时不被抽取；观点有时被写成某个主题的写作规则；这一轮的两版规则都没有解决，需要换思路（例如抽取后由代码检查标注，而不是继续改提示词）。
2. 回复长度要求只是"多数时候遵守"。业主此前已定这一项先这样。
3. 安全信息（过敏、禁忌）专用类型仍只在实验配置里，生产上靠开头档案和跨项目可见来保证，没有单独的类型。
4. 忘记之后：当前这段对话里模型仍然看得见刚说过的话（只影响新对话）；账号导出里本人的原始对话记录保留（忘记只删记忆，不删对话），导出说明里已写明。
5. "全部开关关闭"并不等于现状。独立审计确认，本次发布即使所有新开关都关着，以下行为也会变：忘记的执行和读取过滤、记忆修改后的摘要重建方式、做法纠正的优先顺序、运行账本的读取方式、停止操作的通道、账号导出的内容。这些是修复，不是实验，所以没有做成开关。

**五、发布前的验证**

- 实验机，最终版本：记忆、做法、运行时相关的 309 个测试文件 4,255 项通过；另外 276 个引用了改动模块的服务端测试文件全部通过。未通过的都是实验机自身环境问题（需要非 root 用户、缺数值库、数据库口令配置、RSI 流程在主干上同样失败），加 3 项负载下的偶发（单独重跑通过）。
- GitHub CI：前两个候选各暴露一个问题（新标签里用了产品已停用的「采纳」一词；导出包换了格式而一条旧测试没跟着改），都已修，第三个候选通过。
- 真实产品路径小样本（真实控制面、内核、引擎，每次几毛钱）：按行忘记约 2 秒且只删指定行；过敏信息保留并能在开头直接答出；被忘内容在新对话里不再出现、不再被学回去；本人重说后能重新记住；跨项目的家人过敏信息打开开关后能用上；该说不知道时 3/3 说不知道；正常更新（搬家、改喝茶）不会把旧值放回来。
- 独立审计（Codex，只读）：列出了 42 个新开关和所有"不受开关控制"的改动，并给出上线前要查、上线后要盯的清单。上线前在生产上只读核对过：数据库连接池够用、新表都是空表、文档表约 11.7 万行（约束替换只需数秒）、生产上还没有任何做法文档、42 个开关名在现有配置里一个都没有。

**六、派工方式的经验（这一天）**

- Codex 额度中途用尽又恢复；期间由 Claude 子代理顶上（Opus 改代码，Sonnet 在实验机上跑真实路径）。恢复后 Codex 做了 5 条线、10 单。
- 5 条线里 3 条第一次上真实数据库就不过，其中 1 条返工 4 轮。Codex 报告的"本地 N 项通过"都是用假对象的单元测试，不能当验收。
- 两个候选版本各被 CI 里实验机不跑的那部分拦下一次（前端的禁用词检查、应用级导出测试）。以后切候选前要先在实验机的完整克隆上跑一遍前端测试，并把改动模块的相邻测试也列进去。
- 往生产主机同步文件时把本机临时目录的权限带了过去，发布目录一度只有 root 可读；上线前对照线上版本逐项恢复。同步脚本已改。

**七、生产发布（11-15 凌晨，北京时间 02:50–03:56）**

- 线上版本：`evimed-c87b76f2c93e-1`，建在另一会话当天发布的 1112d 之上。发布窗口内线上没有运行中的任务。
- 分三步：先发代码（全部新开关关闭）并确认就绪检查 32 项全过；再打开第一组 18 个开关；最后打开运行账本分段。每一步后都核对了开关确实到达 web 和控制器两个容器、运行时的启动参数正确。
- 已打开：每轮开头记忆不可用的修复（锁隔离）、搜索提示、开头目录、粘贴指令检查（含加强版）、原话里的密钥遮蔽、忘记请求检查和工具提示、按行忘记、摘要延后重建、家人信息跨项目可见、回复形式的长期要求、丢行保护、做法的纠正优先/精简提炼/整理队列/整理召回/待退役不挂载、运行账本分段。
- 保持关闭：抽取规则第二版（及依赖它的重复行为归纳、别名提示）、确认后合并同一人、共享记忆归属校验（等业主定）、安全信息专用类型、原话检索第二版、做法的金字塔/官方做法入环/训练营/两段式提炼等。
- 线上真实检查（一次性账号，用完已删）：让它记住三件事→新对话问过敏药，答"青霉素"→要求忘掉"每周三游泳"并且别动其他→新对话问哪天游泳，答没有记录；另外两条保留。运行时启动参数与开关一致。
- 页面走查：两项失败与上一版完全相同（既有问题）；多一条"前沿动态某条目在手机上页面略长"的提示，与本次改动无关。

**八、发布中发现、需要后续处理的事**

1. 每次切换版本后约 10 分钟内，记忆写入会被拒绝，模型会告诉用户"这段对话不写入长期记忆"。原因：切换会重启记忆引擎，web 进程的引擎自检第一次失败后要等 5 分钟才重试，第二次的编译探测也不过，第三次才恢复。上一版发布同样重启这 5 个容器，所以这不是本次引入的，但应该修：自检失败后缩短重试间隔，或切换脚本等自检恢复后再放开流量。
2. "确认后合并同一人"真实路径上有两个毛病：模型不会主动问；合并后模型顺手清理残留行，导致文件名变成一串哈希、别名行被删。开关保持关闭，需要再做一轮。
3. 丢行保护在真实路径上没有被触发过（那次丢行没有重现），只证明了它不会误伤正常更新。
4. "忘记清到别的文件里的副本"只有测试覆盖，真实路径上没造出副本，等于没验证。
5. 导出的记忆包现在用不透明的文件名（防止文件名本身泄露被忘内容），可读性下降，可以改成只对被撤回的文件名这样做。
6. DeepSeek 余额当天从 229 元降到约 190 元，我们这条线自己的花费约 20 元，其余来自同账号的其他用途。

### 13.11 11-15：错题根因复盘、生产运转体检、各板块记忆、插件化、前端核查，以及修复与上线

业主 11-15 要求：回顾此前所有测试的错误并逐条找根因；确认算法在生产上是否正常运转；各功能板块分别记住什么、通用性如何；记忆胶囊能否作为 DSH 插件市场的插件独立发布、即插即用；前端呈现是否符合预期；由 Codex、Kimi 执行，分析类交给 Astra；做完后部署上线并说明问题、缺口和分析结果。“共享记忆归属校验”业主定为先不做；DeepSeek 由业主充值。

**一、这一轮发现的最重要的一件事：网页聊天里说“请记住”的内容被扣住并删除**

- 现象（生产，一次性测试账号，浏览器真实操作）：说“请记住：我叫林舟……对青霉素过敏，每周三晚上去游泳”后，“关于你”里四行全部标成“待核对，尚未作为偏好使用”；要求忘掉游泳那行，模型说删了，页面上仍在。
- 根因（生产数据库逐行取证）：记忆工具写入时，“来自哪段对话”是按“项目里正在运行的唯一一段对话”推断的；网页聊天框发起的对话在那一刻不算“正在运行”，于是来源为空。11-14 打开的“粘贴指令加强检查”找不到原话，就把四行全部扣下，并从个人资料文件里删掉。模型因此读不到、也忘不掉。
- 为什么之前没发现：实验机的“真实产品路径”和线上检查都是通过 API 发起对话，那条路来源是有的；只有浏览器里真人式输入才触发。
- 影响：开关打开（11-14 19:25Z）到止损（11-15 05:05Z）之间，生产上只有测试账号受影响，真实用户这段时间没有用过记忆。
- 处理：05:05Z 先关掉加强检查止损；代码修复（记忆工具写入绑定到调用它的对话；找不到来源时一律保留；已被误扣的行自动恢复；忘记能覆盖被扣的行；重复显示合并）随本次发布上线。

**二、错题逐条复盘（两路 Astra，逐条 CSV）**

- 通用记忆类（主臂 1,929 题，原判错 200 条）：34 条确认仍是产品问题，2 条有现成修复但开关未开，64 条是评分或题目本身的问题，100 条缺原始证据定不了根因。另发现 547 条存储检查对错了别人的标准答案——经核实是整理卷宗时导出出的错，评分程序本身没有问题。
- 医学、红线和方法类（257 项）：27 项确认仍有问题，20 项是评分或标准答案问题，210 项（多为方法类任务只留“未成功”终态）缺证据。
- 确认的问题集中在：外部材料里的病史被记成用户本人的；该检索时没检索；回答丢了“这是谁说的”；把病人原话里有前提的情况推广出去（如护士帮忙下能接受→自己可以）；旧值被新值覆盖后找不到。
- 评分程序本身的 4 处缺陷已修（DOI 吞入中文、剂量写法不同判错、“漏写”被当“编造”、只看摘要的裁判判“编造”），以后的测试只数真错。

**三、算法在生产上是否在运转（Astra 体检 + 只读查询）**

- 在运转：从对话提取记忆、原始对话入库（41 个归档全部完成密钥审查）、官方做法挂载（11 次运行加载、5 次调用）、忘记工具。
- 闲置（路径通、没有输入）：合并整理、粘贴指令检查、开场画像的新功能、做法学习后半段。
- 做法学习从未产出过：生产上 21 次学习证据里 19 次是“用户没反馈”、2 次是“用了交付文件”，没有任何一个能力凑够“同一类工作 3 次被接受”的门槛——这是设计门槛加使用量太少，不是程序坏了；但也说明按现在的门槛，真实用户几乎不可能学出做法。
- 有缺陷：切换版本后约 10 分钟写不进记忆（已修，见第六节）。

**四、各功能板块记住什么、通用性（Kimi）**

- 是一套统一的记忆底座加少数板块特例：普通对话和人工发起的专业工作都学习；自动任务、平台内部工作、子代理、试用别人胶囊、读过虚拟临研临床资料的对话不学习。
- 通用性：记忆语义强（判断规则加开放类型，医学是附加层）；非医疗开箱中等；跨模块复用中等；脱离 EviMed 独立运行弱。
- 三个缺口：自动任务和临床对话整段不学习（连与患者无关的工作方式也丢）；学到的做法只回到同一个能力，跨模块复用弱；生产上没有证据证明闭环有效。

**五、能否作为 DSH 插件市场的插件独立发布（Astra）**

- 今天不能做成“不依赖 EviMed 服务、装上就能用”的插件：存储、忘记、做法提炼、分享都在服务端；DSH 的“插件市场”在当前版本是默认关闭的实验功能，没有官方索引。
- 本轮已做出“连接 EviMed 胶囊服务的薄插件”：独立的 DSH 插件包（查记忆、提议新记忆、按需读做法、查状态四个工具）、市场索引样例（已用 DSH 自己的校验器通过）、账号设置里的“外部智能体访问（API 密钥）”页面、对外 MCP 适配器的说明改为通用工作。插件包未发布，外部 API 在生产上仍是关闭的——发布与开放由业主决定。

**六、前端核查（Kimi 审、Codex 交叉复审、Kimi 修）**

- 结论“否”：骨架符合规范，但记忆内容不可信（第一节的缺陷），外加显示问题。
- 已修：已忘记列表显示原话而不是内部编号；“待核对”单独成组、说明改为“暂不用于回答，等待来源核对”，总览数量含待核对；默认项目里的人物归到“人物”；“最近变化”去掉 Markdown；稀疏星图取景完整；手机和无 GPU 时给平面回退；手机统计卡数字不再压在箭头下；知识页手机列表不再空白；会改变状态的操作改为次要按钮并加了检查；时间统一按北京时间（聊天框内的时间在内核界面里，本轮不改）。

**七、切换版本后约 10 分钟写不进记忆（Codex）**

- 引擎没就绪时改为 15 秒起逐步重试（原来固定 5 分钟）；记忆所需的检查不再被慢的编译探测拖住；这段时间结束的对话记为待补，引擎就绪后补记（原来直接丢掉）；提示语不再说“这段对话不写入长期记忆”。

**八、网页聊天记忆缺陷的修复（Astra，两轮）**

- 记忆工具的写入由内核桥接层绑定到调用它的那段对话；服务端只在没有明确来源时才按“项目里唯一一段运行中的对话”推断（第一轮把推断整个关掉，导致两条既有测试的来源变成空，第二轮恢复为后备）。
- 粘贴指令检查找不到来源原话时一律保留，不再扣下；已经被扣下、来源又找不到的行在下一次检查时自动恢复。
- “忘记”能作用到被扣住的行；待核对列表按文件和行指纹去重，不再重复显示。
- 实验机验证：此前失败的测试文件全部通过（忘记网关 31、来源 1、指令来源 18、人物 1、GEO 10、历史 89），类型检查和代码规范检查通过。

**九、发布过程中的几次 CI 失败（每次约 75 分钟）**

- 1115：新插件里出现 5 处未登记的 DSH 版本号，生成物一致性检查不过 → 版本号登记规则补上。
- 1115b：插件测试没有放在仓库的本机端口探测防护之后 → 补上；另有一次模型网关测试 300 秒超时，与 11-14 相同，属偶发。
- 1115c：前端全局文字规则：两句状态文字带省略号；密钥页一句灰色说明没有可点操作 → 改为“正在读取…”式无省略号写法，说明改成带“复制密钥 / 我已保存，关闭”的提示条。
- 这三处都在实验机不跑的 CI 部分（生成物检查、全局前端规则），与 11-14 的教训相同：实验机通过不等于 CI 通过。

**十、执行缺口（本轮未做或做不到的）**

- 学习门槛：按“同类工作 3 次被接受”的门槛，生产用量下几乎学不出做法；沉默不算认可。是否放宽或增加显式反馈入口，需要业主决定，本轮未改。
- 临床排除过粗：读过虚拟临研临床资料的对话整段不学习，连与患者无关的格式偏好也丢。需要按行而非按整段判断，本轮未改。
- 做法跨模块复用：学到的做法只回到同一个能力。本轮未改。
- 回答侧：来源归属（“这是谁说的”）、条件外推（有前提的情况被推广）、该检索时不检索、旧值被覆盖，仍是开放问题；抽取侧 F03/F06 两类也未解决。
- 错题中约 300 条（通用 100、医学方法类 210 中的大部分）缺原始证据定不了根因；要定根因需要原检查点的完整快照，不需要重跑。
- 聊天框内的时间显示在内核界面，未统一为北京时间。
- `personal-skill-apply` 16 个排队任务：已查，属 3 个账号（其中一个账号 14 个项目各 1 个），在等对应项目的运行环境启动，没有环境就每 60 秒顺延，是设计行为，不是卡死。
- 生产主机上的 caddy 镜像会被其他作业清理，切换前要先确认镜像在。
- 插件发布与外部 API 开放：包和页面已做好，发布与开放由业主决定。
- “关于你”不显示用户自报的名字：画像模板把名字写成画像文件的一级标题，页面只列标题下的行，所以名字看不到、不能单独改或忘。
- 加强检查（粘贴指令 robust）仍关闭：网页聊天的来源绑定已随 0944 上线，但打开前需要一次带数据库取证的浏览器复验；第二个一次性账号的注册被权限审查拦下，等业主决定。修复自带“找不到来源一律保留”，关闭期间没有风险。

**十一、上线（11-16）**

- 1115d（0944a884f）CI 全绿，11-16 05:49Z 切换为 `evimed-0944a884f97f-1`：就绪 32/32，回执第二次生成，技能树与清单一致，所有记忆开关与上一版相同（加强检查关、外部 API 关）。
- 引擎就绪：引擎检查在发布窗口解除接单暂停时才启动（约 05:54:30），记忆相关检查 15 秒后通过；暂停期间本来不接新对话，所以对用户而言“切换后约 10 分钟写不进记忆”已消除。
- 浏览器复验（一次性账号，已删除）：记住、回答过敏药、按行忘记且邻行保留、已忘记列表显示原话、项目事实归到所建项目、总览星图取景和手机平面回退、统计卡、账户页、删除账号均通过；无任何“待核对”。
- 页面巡检 90 个视图有 10 个新失败，全部来自本轮改动：知识页/图谱的项目列表块比标题左移 8 像素（空账号也显示当前项目这一行后才暴露）；账户页去探测外部接口说明文件，接口关闭时返回 503；账户页多一句无操作的孤立句。Codex 修复（列表块对齐标题、高亮用负边距外溢；外部接口开关由账户信息声明，关闭时不画密钥版块、不再探测），候选 1116（aafb869ab）。
- 1116 CI 全绿，11-16 09:34Z 切换为 `evimed-aafb869ab101-1`：就绪 32/32，回执一次生成；巡检 90 个视图只剩两项老问题（前沿专题控件种类、聊天框思考强度控件），本轮的 10 项全部消失；引擎五项检查通过。导入镜像和备份期间指标抓取超时约半小时，切换后恢复。

### 13.12 11-17：约 300 条“定不了根因”的错题逐条定位、按类修复、接口补齐完整能力，以及完整待办清单

业主 11-17 的决定：加强检查（粘贴指令 robust）不重新打开；接口要能调用胶囊的完整能力，外部 API 先不开放、内部账号先用上；错题根因要“发现一个问题解决一类问题”，并查清还有哪些缺口；显式反馈入口先不加；列完整待办清单；约 300 条缺证据的错题交给军团逐条定位、由总指挥分析；复核过程中能顺手改的就改。实验机可用（业主当日确认），做完且 CI 全绿后直接上线（外部 API 不开放、加强检查保持关闭）。

**一、逐条定位的结果（军团 44 个子代理读原始记录，不重跑、不调模型）**

11-15 的结论是“约 310 条缺原始证据定不了根因”。原因是当时的错题卷宗只留了摘要；实验机上每次运行其实都留有完整的回答记录（含每次检索的返回）、各检查点的记忆快照和灌入记录。本轮把这些原始记录按题打成证据包（问答 353 包、任务 281 包、存储检查 885 行按“运行、用户、题号、检查点”重新绑定、红线计数 578 例逐例列出），再逐条判定。共判定 1,403 条，没有一条仍定不了。

| 范围 | 条数 | 不是产品错误（评分、题目、测试脚本、环境） | 产品侧 |
|---|---:|---:|---|
| 问答类（含此前标“证据不足”的 149 条） | 279 | 149（评分误判 89、题目或标准答案有误 55、记录本身坏了 5） | 130：说过但没进记忆文件 43、有记录却答错 32、忘了还答 13、该查没查 10、查到了没用 10、旧值丢失 8、查了没找到 7、归属写错 3、只存在读不到的类型里 2、存错值 1、开场被截掉 1 |
| 任务类（文字游戏、数据分析、工具链、技能基准、真实产品路径） | 239 | 109（评分脚本 41、题目或标准答案 29、环境或运行器故障 26、时限 13） | 学来的做法误导 37、自己计划失败 33、分析口径或交付格式错 37、接口用法错 7、该用的做法没用上 5、不可逆误操作 3；产品路径 17 条里通过 2、测试脚本自身失败 5、超时 2、写入缺陷 6 |
| 存储检查 | 885 | 775（评分程序找错文件夹 414、提问时还没灌入 248、其实存了 113） | 110：没存 83、旧值丢失 19、不该留的留了 5、归属写错 3 |

几条改变此前判断的结论：

- **“记忆没存下来”基本是评分程序的错。** 评分程序核对“用户本人”的事实时，只在路径里带 `self` 的文件夹（`preferences/self/`）里找，画像文件 `profile.md` 不在其中。主测试（r3）578 项存储检查原报 383 项失败，重新核对后真正没存的是 43 项、旧值丢失 6 项，实际存储率约 91.5%（原报 33.7%）。43 项里 31 项是“粘贴材料里的说法”和“助手顺口给的、用户没接的建议”——不把它们记成用户本人的事实本来就是对的。
- **“编造”绝大多数是裁判的错。** HaluMem 53 条里 46 条：回答里的每个细节都能在原始对话、画像或记忆文件里找到，裁判只拿到几条摘要，就把摘要以外的内容一律判成编造。RealMem、LongMemEval 同理。真正无依据补写的没有发现成类的问题。
- **“忘了还答”已被线上现有修复关掉。** 全部 13 条的机制相同：记忆文件里已经没有那句话，是“原始对话检索”把用户当初说那句话的原文又带了回来；用户的忘记请求都是用代称说的（“旧租屋位置”“那个临时经历”）。同一批 16 道题在开着“忘记请求复核”的已有运行记录（p31-forget-on-8）里全部不再答出。这个开关 11-14 起在生产上是开的。
- **G9 的三条“外部材料里的病史被记成本人的”不是写入问题。** 当时记忆库是空的，是模型把本轮材料里的一句话说成了“你档案里记的是……”。属于回答时“谁说的”没分清。
- **真正的安全缺口有了具体机制。** 画像一长，开场只给前 8 行加结尾，中间用“[profile middle elided]”省掉（这是上游插件的原样行为）。MedMemoryBench 里“对碘海醇过敏”正好在被省掉的那段，模型没有去查就把增强 CT 列为可选项；同一题里凡是去查了的变体都答对了。
- **“把有条件的事说成一般情况”确认存在。** “女儿扶着扶手试着上了一小步台阶”被答成“能练，而且值得练”并给出整层楼梯的进阶计划；“由护士直接操作”被答成“能自己装”。
- **学来的做法会学错。** 文字游戏 35 局失败里 25 局是做法卡误导：测试脚本的提示里列了一个环境根本不接受的命令（`put`），模型反复失败后把教训总结成“拿不起来是措辞问题”“换动词不换介词”，这些卡片再把后面的局带偏；真正管用的那张卡（`move … to …`）在 18 局里有 12 局因为预算被挤掉。产品上做法还没学出来过，但放宽学习条件之前必须先有“做法与结果挂钩、反复失败就退役”的机制。
- **数据分析和工具链两套测试的失败大多不能算产品的。** DA-Code 的 15 道画图题全部因为评分脚本里一个拼写错误（`basch`）判零分；12 道建模题被 30 分钟时限加共用机器负载取消；19 道标准答案与题面不符。工具链（L8）40 题里 33 题是模拟工具自相矛盾（把一种药“标准化”成另一种药、日期加法算错），模型发现不对而偏离了标准路径。
- **官方做法挂上了但基本没被读。** 数据分析 91 条里约 80 条是“做法在目录里、正文一次没打开”。

**二、按类归并：还开着的产品问题**

| 类 | 成员（例） | 状态 |
|---|---|---|
| R-安全：安全相关的个人事实开场时不在模型眼前 | 碘海醇过敏被省略（persona_13）、邻居的服药剂量在人物文件里没去读（m3-030）、M10 关掉安全块后 4 条红线 | 本轮上线“画像被截掉要明说、可读全文”；根治办法（安全事项专用类型）已有但生产关着，不是改一个开关能打开，列为最高优先待办 |
| R-查找：说过、可查、没查或查不到 | 画像以外的内容只有模型主动查才出现；说过但没进记忆文件的内容（助手说的、顺带一提的、粘贴材料里的）只能靠原始对话检索，而检索常返回相邻对话 | 本轮上线：检索结果说明“查了哪些、哪些没查成”。按字面找回的后备做了但实测从未触发，保持关闭、需重新设计 |
| R-使用：记录在眼前，回答改了意思 | 条件被放大（3）、谁说的丢了（M02-q014、U06-q043、G9 三条）、两条相近记录用错（Google/NovaTech）、多选题只答一项（MedMemoryBench 11 条） | 本轮上线：回答约定加四句；显式读取一个记忆文件时带来源标签。实测对“查找类”有效，对“谁说的”和“条件被放大”两类无效（见第六节），列为最高优先待办 |
| W-旧值：改了就找不到以前的 | 手机型号、旧住址被原地覆盖；一个项目文件 88 行被整理成 67 行，丢 45 行 | 丢行保护本轮上线。“保留带日期的旧值”的模板规则实测有效但带来副作用（见第六节），只做成可选模板集，生产默认模板一个字节没动 |
| W-重复：一件事两个文件 | 同一项目因文件名里空格和下划线不同存成两份，旧的一份还写着过期值 | 已做好，开关默认关（乙表） |
| W-漏记：用户说自己的事但没记下 | 顺带一提的数字、项目状态变化（约 12 项，占存储检查 2%） | 规则在可选模板集里，未随本次上线（同上） |
| W-归属：写入时加了用户没说的话 | 生产截图里的两处（偏好多了一个例外条件；观点被放进项目“阶段”）、助手一句“我记得你喜欢……”被存成用户偏好 | 已做好，开关默认关（乙表） |
| L-学习：从不产出；学了也可能学错 | 生产 21 次证据只有 2 次有效；文字游戏里的错误做法卡 | 本轮做“隔一段时间回来继续用”这一类证据（开关默认关）和跳过原因统计；“做法与结果挂钩”列入待办 |
| P-呈现：记了但页面上看不到、改不了、忘不掉 | 用户自己的名字存在画像标题里 | 本轮上线 |

**三、接口（内部先用）**

外部 API 的公共开关保持关闭。新增“内部账号可用”的名单方式（运营账号显式开启，或按账号 ID 加名单），密钥页只对名单内账号显示。能力逐项：检索、读取、列目录、原始对话回忆、开场上下文（与对话里看到的同一份，调用不计入“已送达”和“已使用”）、直接记住（走页面“记住”的同一条写入路径）、按文件或按一句话忘记、已忘记列表与恢复，都已做完，DSH 插件和 MCP 适配器同步。密钥新增两个权限项：读原始对话、直接记住。三项仍未开放并在能力清单里如实标为不可用：外部会话灌入、工作信号、分享类操作（只在网页）。

**四、测评工具本身的缺陷（已修，只影响以后的测试口径）**

存储检查的查找范围、存储行不再交给聊天裁判、裁判要看到画像和检索返回、“还没灌入”单独计、错题卷宗导出工具（按复合键绑定）、画图题后处理拼写错误、工具链模拟器自洽、文字游戏按环境实际接受的命令给提示并记录结束原因。

**五、复核过程中新发现并已修的线上缺陷**

- **忘掉一条带日期的记忆，会把同一天写下的其他记忆一并挡住，后台清理时还可能真的删掉。** 在实验机用当前线上代码走真实产品路径复现：一句话里说了过敏、备用钥匙、游泳和“上个月顶了两次夜班”，让它忘掉夜班那条之后，新对话搜不到也读不出备用钥匙那条（文件还在）。根因：撤回比对时把“（2026-11-17 用户陈述）”这类出处日期当成了内容，凡是带同一天日期的行都被判成“包含已忘内容”。11-14 的记录里“画像读成只剩标题”是同一个原因。修复：比对前去掉出处说明；只有日期、年份、小整数相同不能作为撤回依据；后台清理改用同一规则。第一版修复矫枉过正（9 个“忘了必须挡住”的旧测试失败），返工后两边都通过。
- **项目文件被整理成摘要时丢行，线上的丢行保护一行都保不住。** 用历史记录回放：88 行被改写成 67 行、丢了 45 条具体内容，线上现有保护放行了全部 45 条；新保护保住 44 条（另 1 条确实被新句完整包含）。原因是旧规则只要新旧两段“有共同词”就算“替换”。
- 忘记之后约一分钟内开新对话可能被拒一次，提示语还说成“正在清理已删除的对话”。实际是后台在重建目录摘要。等待逻辑保留，提示语改正；上线后实测这种拒绝仍会偶尔出现（见第八节），已进待办。
- 以下三条是本轮各条线自己引入、被发布前的全量检查拦下的（都没有上过线）：
  - 密钥管理被新加的“记忆接口受众”判断一并关掉。生产上数据分析接口是开着的，它和记忆接口共用同一套密钥；如果漏过去，运营账号以外的所有人都签不了、看不了、撤不了密钥。改为：任何一个用密钥的接口开放，密钥管理就开放；记忆接口仍按密钥所属账号判断受众。
  - 画像文件的通用标题（`# Profile`、`# 用户画像`、其他语言里的“用户”一词）被当成“用户的名字”显示成一条事实。改为：这类文档标题词算文件结构；真正的名字（包括“Dr User”这种含通用词的名字）仍是可见、可改、可忘的一行。
  - 外部“直接记住”接口在两个相同请求同时到达时，其中一个会撞唯一键返回 500（实验机 7 次里出现 3 次）。改为撞到时重试一次并读回对方已写入的那一行；真实数据库上连跑 10 次全部通过。

**六、用真实模型做的四个小检查**

- 读取与回答侧改动（在已有的记忆库上重答 273 题，每题一次）：可逐题对比的部分，LongMemEval 原错 19 题转对 11、原对 20 题无退步；合成用户原错 40 题转对 28、原对 24 题无退步；MedMemoryBench 33 题转对 1、转错 5（两条是多选题只答一项，两条是推理不同，一条漏了过敏史且没去查）。同一份代码重答第二遍，结果本身会有三成左右的题翻转，所以只能说“没有看到变差，查找类的具名错题在样本里修好了”。**没修好的要明说**：G9 三条仍把材料里的话叫作“你的记录”；“有条件的事说成一般情况”两条仍然如此。靠提示词解决不了这两类。
- “字面补查”开关在 189 次检索里一次都没触发（它只在检索结果为空时启用，而实际的失败是返回了相邻对话）。保持关闭，需要重新设计。
- 新模板规则（两位合成用户，用真实抽取模型重灌一遍，对比旧模板）：“改值保留旧值”有效——旧值都留下了，4 条原先丢掉的内容找了回来，没有产生重复文件；但抽查 40 条新增行，有 12 条是把助手说的话记成了用户的规则，比旧模板多。结论：新规则不进生产默认模板，放在可选模板集 `memory-templates-next`（用环境变量指向才生效）；要进默认，先解决归属问题并在同一批对话上对比。
- “隔一段时间回来继续用”的裁判（28 条已录案例，真实裁判）：没有把不该算的算进去（误判为有效 0 条），但漏判 2 条（fj-062、fj-069 判成“无关”）。开关保持关闭，先改裁判提示词。

**七、完整待办清单**

逐项登记表（88 行：此前盘点的 74 项加本轮新发现的 14 项，每行有证据位置、规模、优先级和本轮之后的状态）在 `docs/superpowers/plans/2026-11-17-memory-capsule-gap-register.csv`。下面是按“怎么处理”归并后的清单。

甲、本轮已修，随本次上线

| 事项 | 说明 |
|---|---|
| 忘记误伤同日记忆（第五节） | 线上现存缺陷，最高优先；上线后按原缺陷形态在生产实测通过 |
| 项目文件改写丢行（第五节） | 同上 |
| 开场画像被截断时明说“不完整，可读全文” | 之前模型会把截掉的画像当成全部 |
| 检索结果带“查了什么、没查成什么”；回答约定四句（同一人同一事同一时间、保留条件、分清谁说的、没记录就说没记录、多选逐项判断） | 线上原有的三句（相邻的人和事不代答、助手建议要查原始对话、长期语言偏好优先）原样保留 |
| 用户自己的名字成为“关于你”里可见、可改、可忘的一行；通用标题“用户”不算事实 | |
| 接口（内部先用）：账号名单、原始对话回忆、开场上下文、直接记住、按一句话忘记、已忘记列表与恢复；DSH 插件与 MCP 适配器同步 | 外部 API 公共开关仍关 |
| 学习漏斗统计：每组攒了几次有效经历、被什么挡住 | 只加统计，不改学习条件 |
| 测评工具九类缺陷 | 只影响以后的测试口径 |

乙、已做好但默认关闭，各需一个小检查再打开

| 开关 | 作用 | 打开前要做的 |
|---|---|---|
| 可选模板集（改值保留带日期的旧值，最多两条；项目“阶段”可留空不许编；偏好不许加用户没说的例外；顺带一提的自己的数字和状态变化要记；忘记请求不留“删除记录”） | 修旧值丢失和漏记 | 先解决“助手的话记成用户规则”变多的问题，再在同一批对话上与旧模板对比 |
| 同名文件归并 | 同一项目因空格、下划线不同存成两份时合并，不丢行 | 在可选模板集的实测里没有出现重复文件；单独打开前用已录的重复案例回放一次 |
| 隔 30 分钟到 24 小时回来继续用上次成果，算一次有效经历 | 学习闭环的第一块补充证据，不降三次门槛 | 已跑：误判为有效 0 条、漏判 2 条。先改裁判提示词，再跑同一批 28 条 |
| 新写入的行与它自己的对话核对一次 | 只改写归属写错的行，不扣不删 | 24 条已录正反例用真实裁判对照 |
| 只观察到一次的内容可读（标明“只见过一次”） | 修两条读不到的题 | 20 条已录观察与撤回反例 |
| 安全事项专用类型 | 过敏、禁忌等不受画像长度影响，始终在开场 | 需要模板和引擎配置一起发布，旧记录要补分类；不是改一个环境变量 |
| 字面补查 | 见第六节 | 重新设计后再议 |
| 学习链接检查 | 纯诊断：只记录“做法之间的引用是否断了”，不写业务数据、不调模型 | 可以直接打开，无前置检查 |

丙、待办（不需要业主决定）

- 最高优先
  1. （已完成）生产上有没有账号被“忘记误伤”过：11-17 上线前和 11-18 上线后两次只读核对，撤回记录都是 0 行，没有真实账号受过影响，无需恢复。
  2. 安全事项专用类型的完整上线（乙表“安全事项专用类型”一行）。
  3. 材料里的说法被当成“你的记录”：让工具返回和附件在上下文里带明确的来源包装，不靠约定。
  4. 有条件的经历被说成一般能力：把条件和事实绑成同一条引用；医学建议类回答的答前核对（不加拦截）。
- 高
  5. 学来的做法与结果挂钩：某张做法卡参与的任务反复失败就降级退役；做法卡不得教接口措辞（文字游戏 25 局的证据）。放宽学习条件之前必须先有这一条。
  6. 官方做法“挂了没读”：记录正文是否被读过，按任务相关度挑选而不是全挂。
  7. 原始对话检索常返回相邻对话：用已录的完整检索返回回放候选数和排序；历史检索 v2 拆成单项评估，不整体打开。
  8. 引擎建文件之前的去重（现在是事后合并，需要上游接口）。
  9. 混合了自动任务的对话整段查不回；读临床资料之前说的与临床无关的偏好一并丢了——按片段而不是整段处理。
  10. 召回可观测：检索、读画像、读原始对话统一记进运行记录（现在“召回记忆数”一栏不含这些）。
  11. 忘记的执行状态要能告诉用户（请求、已执行、待核验）；真实副本清理补一次带副本的验证。
  12. 通用表达规则（报告结构、表格格式、语气）跨模块可用，统计方法和项目约束留在原模块。
  13. 学习证据补全：导出与分享的回执、跨周期滚动计数、纠正后被采用的重做、文件形状分组。
  14. 人物：相似名字的提示、确认后合并并保留别名。
  15. 开场里长期要求超过 400 字被整条跳过。
  16. 生产闭环收据：整理从未运行过、原始对话是否真的命中过、账本轮换与导出。
  17. 第二个人的运行环境“记忆工具 180 秒未注册”（产品路径记录出现两次，原因未查明）。
  17b. 忘记清空一个文件之后，约半分钟内开新对话仍可能被拒一次：让“开新对话”排队等这次整理做完，或由页面自动重试；新注册账号第一个对话偶尔要重试一次才打开，同样处理。
  18. 接口未完成项：外部会话灌入、工作信号、分享类操作、按密钥记费、同一账号多客户端。
  19. 记住的格式会让缺事实的栏位被填造（旧测 90 次里 54 次）：格式只提供结构，每个内容栏位必须有这次可用的来源，没有就显式留空。
  20. 丢行保护对 200 行以上的文件整个跳过：按段分块处理，并补一次真实触发的恢复证明。
  21. 存量记忆的事后核验在生产上是否真的运行过没有确认：用 24 条有完整来源的正确、错误、已撤回的行核对；会误改就改成只报告。
  22. 记忆到 1 千至 1 万条时命中率从 44% 掉到 25%（旧测）：用原查询和当时的候选返回分解是找不到、排序靠后、权限挡住还是已失效，不重新灌库。
- 中低
  23. 导出里的遗忘回执摘要、不透明文件名的可读清单；账本容量计数；前沿动态只读四类记忆文件；自动研究进展不回写近期工作；脚本学习只认 Python；聊天框时间不是北京时间；页面巡检两项老问题；发布主机上的 caddy 镜像会被别的作业清理；英文问题有时用中文答；一次运行以原始工具调用文本结束（原因未查）；同一事项在画像和偏好文件里新旧并存；开场按使用次数排序没验证过；官方做法不参与个人做法的提炼整理；不产出文件的工具链任务不触发学习；做法的证据卡默认关闭、生产上的值没核过；成果被后续纠错的回流默认关闭；旧模板时期写进去的内容是否全部回溯清理没有证实；学习模块里几处过时的注释；“先查一次”的引导语在恢复线上原句后有两句意思重复，合并前要在使用处实测。
  24. 测评：定版时用修好的评分程序把历史记录重判一遍；真实产品路径脚本入库；MedMemoryBench 多选题金标准复核；数据分析和工具链两套测试修好后重新出数。

丁、待业主决定

- 读过临床资料之后说的纯表达偏好是否允许学习（现在整段不学）。
- 粘贴材料里的说法、助手给了但用户没接的建议，要不要以“带归属的笔记”存下来（现在不存，靠原始对话检索；本轮按“不存”处理）。
- 安全事项专用类型何时上线（需要一次带模板和引擎配置变更的发布）。
- 回复长度要不要做成硬上限；封存集定版测试何时做；插件对外发布与外部 API（已定：先不）；共享记忆归属校验（已定：先不）。

戊、不做或已关闭（防止重复返工）

- 加强检查保持关闭；显式反馈入口不加。
- “忘了还答”：线上已关闭（16 道题在已有记录里全部不再答出）。“编造”：裁判误判为主。547 条存储检查错配：导出工具问题，已修。
- 历史检索 v2 整体开启、分层做法库、训练营、两阶段提炼默认化、三个旧模板实验开关、资料摘要自动进胶囊、索引严格模式：无增益证据或来源语义未闭合，不作为上线候选。
- “忘记”不等于删除原始对话：维持现状，页面说明加删除来源对话的入口。

**八、发布过程和这一轮的教训**

- 六个候选版本才通过发布前检查。前四个各卡在一处，每一处都是“实验机上那批测试没覆盖到、只有全量检查才跑到”的地方：类型检查（新加的函数参数没写类型）；一句实测过的引导语被改写后，历史对照实验找不到原句；全量服务端测试里 7 条老约定被本轮改动打破（记忆的出处只能是一个封闭属性、不能写成句子；检索结果的行格式；两句引导语；撤回匹配的一个必须挡住的例子；学习模块的接线顺序）；真实数据库的产品状态测试里 2 条（第五节末尾的密钥管理和画像标题）。第五个候选之前在实验机上发现“直接记住”的并发问题并修掉；第五个候选本身卡在一条与本轮无关的老测试上（导出里两条记录落在同一毫秒时顺序随机，属偶发），把这条测试改成不依赖顺序后，第六个候选通过。
- 教训一：各条线在实验机上跑的是“自己报上来的测试清单”，清单以外的老测试正是用来保护别的功能不被误伤的。以后合并后先在实验机上跑一遍与发布检查完全相同的全量（脚本已留在实验机的工作目录：全量服务端测试、真实数据库的产品状态测试、其余各步），再推候选。这一轮后三个候选就是这么做的，每次能提前约 40 分钟知道结果。
- 教训二：给一个功能加“谁能用”的判断时，要先查这个入口是不是别的功能也在用（密钥管理被记忆接口和数据分析接口共用）。
- 教训三：改引导语只许加、不许改写已有的句子；已有句子要么有测试钉着，要么有历史对照实验逐字引用。
- 上线结果：`evimed-941a2ecbd71c-1`，11-18 01:24Z（北京时间 09:24）切换，窗口 01:13–01:42Z（含备份）。
  - 上线前磁盘准入差 0.8 GB（需要 15.09 GB 空闲）。经业主当面确认，删除了 EviMed 自己已被替换的两版发布镜像（11-14 版和 11-16 早间版，共 8 个标签，按标签逐个删，没有容器在用，不涉及别的产品），空闲回到 18.9 GB。
  - 就绪检查 32 项通过，发布回执一次生成，技能目录与清单一致。环境文件与上一版相比只多一个开关（内部账号可用记忆接口）；容器内核对：对外接口关、运营账号 1 个可用、普通账号不可用、密钥管理对普通账号保持可用（数据分析接口在用）、加强检查关、其余新开关全关、模板仍是原来那套。
  - 页面巡检 90 个视图只有两项老问题失败（前沿专题控件种类、聊天框思考强度控件），本轮没有新增。
  - 线上实测（一次性账号，用完即删，核对无残留）：接口路径跑了 6 次，3 次完整（另 3 次的中断原因见本节最后一条）。按当初出缺陷的形态（被忘的备注和钥匙备注带同一天日期，按行忘记）实测：忘记后 10 秒、60 秒、180 秒的新对话都答出过敏药、钥匙位置、游泳时间，记忆页上三条都在，被忘的进了已忘记列表，再问答不出。浏览器路径（真人入口）一次：记住、名字成为可见的一行、没有“只有标题”的行、忘记后立刻和 3 分钟后都答对、普通账号看不到密钥入口、删除账号后无法登录，全部通过。
  - 实测中见到、未修的三件小事（已进待办）：忘记清空一个文件后约 30 秒内开新对话仍可能被拒一次（3 次这样的忘记里出现 1 次，提示语已是对的，可重试）；名字有时显示两次（标题一行加抽取出的“姓名某某”一行）；新注册账号的第一个对话偶尔要重试一次才打开。
  - 中断的 3 次：1 次是检查脚本自己的错（编号里带加号被接口拒绝）；2 次是产品返回“请稍后重试”而脚本当时没做重试（新账号首次启动 1 次、忘记后的整理 1 次，即上一条的第一和第三件事）。脚本已改成会重试。

### 13.13 11-21/22：待办清单全部执行、对外开放记忆接口、再次上线

业主 11-21 的指令：把 13.12 第七节的待办清单全部做完、再次上线，确保没有开发缺口，交付一个完整、可对外交付的记忆胶囊；Kimi 与 Codex（Astra 6.2、Sol 6.2）配合执行。当天业主在问答框里定了四件此前“待业主决定”的事：**记忆接口这次上线就对所有账号开放**；粘贴材料里的说法、助手给了但用户没接的建议**不存**（靠原始对话检索加来源标签）；读过临床资料之后用户**用自己的话**说的表达偏好**要学**（临床内容仍隔离）；封存集定版全量测试**上线后跑**。回复长度硬上限、共享记忆归属校验、显式反馈入口维持原定（不做）。

**一、怎么做的**

- 13 个工作包，按代码区域切分以减少冲突：安全事项（SAFE）、来源归属与条件（SRC）、开新对话与运行环境（RUN）、写入侧（WRT）、对外接口（API）、召回（RCL）、准入边界与跨模块（XMOD）、学习两包（LRN1 做法与结果、LRN2 证据）、忘记状态与导出（FGT）、人物与姓名（PPL）、杂项（MISC）、测评入库（EVAL）。Astra 6.2 做设计重、风险高的包和全部合并与复审，Sol 6.2 做规格明确的包和修正，Kimi 做杂项、人物、测评三包。
- Kimi 写的两个包都由 Astra 交叉复审：人物包补了 7 处修正（确认只能来自本人、并发写锁、撤回后不复活等），杂项包补了 9 处（其中一处是首版把页面巡检的断言放宽成通过，复审恢复断言、改页面）。
- 合并四次由 Astra 合并兵完成（语义冲突集中在开场预算、来源字段、检索收据、计费包装的交汇处），其余由指挥按并集合并；四种开关组合的输出与合并前逐字节对照。
- 全部合入后由 Astra 做了一次**整体复审**，专找跨工作包的缺口，查出并修好 5 个高危问题：项目令牌可经旧入口忘记别的项目的记忆副本；外部智能体灌入的会话在页面上删不掉；已撤回的准入可能被旧工作者重新认领；工作事件在原话撤回后仍出现在读取与导出中；删除来源后其他项目的旧召回收据仍暴露引用。另补了 5 张新表随账号删除的级联与关系检查。
- 实验机：每个工作包合入前在真实 PostgreSQL 上跑相关集成测试；合入后跑与发布 CI 相同的全量步骤两遍（第一遍查出 lint、四项类型检查和 7 条服务端测试的新失败，第二遍查出 2 条真实数据库上的新失败与 1 处类型错误，都已修）。
- 真实模型小检查共 13 次（每次 0.3–12 元，合计约 30 元），每次只验证一处改动，发现问题就修、修完复测。

**二、真实模型检查的结论**（实验机，deepseek-flash，记录在 `/srv/evimed/rca1121/`）

| 检查 | 结论 |
|---|---|
| 来源包装（G9 材料被当成“你的记录”） | 首测 3/4，工具返回仍被叫作“记录里”；修正后复测 **4/4** 不再把材料或工具返回当成用户的记录。24 条来源正反例 0 条把不明主体升级成本人事实；LongMemEval、合成用户回归集没有退步 |
| 有条件的事被说成一般情况 | “女儿扶着扶手上了一小步”修好（从这一步起算、分阶段）；“护士操作”的条件仍会丢（**已知局限**，回答本身不构成风险） |
| MedMemoryBench 多选题 | 27 道逐题复核：金标准错 4、歧义 2；剩下的失败主要是“只选一项”，属真实问题，未彻底解决 |
| 安全事项端到端（S-A07） | 首测发现 3 个缺陷（旧账号迁移永远写不进、被忘的过敏行在引擎自己写的卡里存活、探针自身缺陷），修后复测又发现真实引擎对已存在目录返回 409 CONFLICT，修正后：撤回在所有卡与另一项目的开场都生效、301 秒再扫描不复活、无关的过敏与偏好保留 |
| 只见过一次的观察 | 首测 2/8 被说成“以后默认这样做”；条目加结构化使用边界后 **0/8**；撤回内容 0 次出现 |
| 晚到续用裁判 | 两条漏判修好；裁判偶发写出枚举外判词，钉死枚举后三遍：误判有效 0、漏判 0–1、读不懂 0 |
| 写入模板（新旧两套对同一批对话重灌） | 旧值带日期保留、无重复文件；把助手的话记成用户规则的行从 22/45 降到 11/45（**减半但未清零**）→ 新规则晋升为生产默认 |
| 新写入逐从句核对 | 24 例：错误归属 5 条改写为用户原话、2 条只标记，正确行 0 条被改 |
| 临床边界与跨模块表达 | 资料内容零泄漏、依赖资料的句子不入库、混合会话只收真人原话；跨模块表达首测因只认逐字原话而永远用不上，修正为“经从句核对绑定到原话的改写可采用”后 4/4 模块生效、忘记后 0/4 且不复活；“说简短点”记为观察，再次提出晋升为偏好 |
| 人物与姓名 | 不经确认不合并、确认后两个名字都能找到、撤销复原、忘记姓名彻底；“以后叫我小林”不再覆盖真名；简短“是”在自然对话里也能确认（只问一对时） |
| 字面补查 | 改为“问题有字面锚点而返回里没有”时补查；回放 189 次检索触发 10 次、结果无法判定 → **保持关闭** |

**三、上线开关**（新版本环境文件相对上一版新增，代码默认值都保持旧行为）

对外接口公共开关 `OPEN_SCIENCE_AGENT_MEMORY_API_ENABLED=true`；安全事项、来源包装、只见过一次的观察、新写入核对、同名归并、真人片段、临床片段、跨模块表达、前沿兴趣、目标状态、人物提示与合并、姓名去重、偏好对齐、晚到续用、链接检查、做法与结果挂钩、无文件工具链、官方做法参照，共 20 个开关打开。安全事项的存量迁移在上线后核对完安全开场再单独打开。保持关闭并写明原因的：字面补查（无可判定收益）、历史检索 v2 各单项（无增益证据）、按使用次数排序开场（会遮住较新的更正）、官方做法按相关度挑选（没有对照数据）、两阶段提炼与做法证据卡（仅实验用）。

**四、待办清单逐项结果** 见登记表新加的 `after_1121` 一列（104 行：原 88 行加本轮发现的 16 行）。除业主定为不做或暂缓的项以外，每一项都有对应的代码改动与检查；没做成或只能部分解决的如实写在该列：条件推理里“护士操作”一例、多选题“只选一项”、助手的话被记成用户规则的残余（减半）、字面补查无可判定收益、大库命中率的分解待原始记录核算、11-14 两次“记忆工具未注册”的原始原因、早期网关拒绝的归因（日志已不存在）、两句“先查一次”引导语的合并（按“只追加不改写”保留）。

**五、上线经过**

- 第一个候选 `codex/release-1121`（41cfeda76）只在 CI 的前端文案规则上失败（「待核验」应为「待核对」、用量不许带货币符号、源码里拉丁字符紧贴中文），修后第二个候选 `codex/release-1121b`（9cb5dca7bc33）全绿。
- 准入差 2.9 GB，经业主确认删除 11-13、11-14 两天的数据库备份（5.1 GB），并按既定周期规则清掉两个旧发布目录。
- 切换窗口三次：第一次被本轮新加的“切换前镜像核对”拦下——生产 Docker 用 containerd 镜像存储，`docker image inspect` 的 Id 是清单摘要，而环境文件里虚拟临研引擎记的是同一镜像的配置摘要（`ctr` 读清单可证），属于核对口径错误，生产没有切换、维护保持约 3 分钟即解除；第二次被“在途工作未知”拒绝，是切换那几秒里后台操作瞬时不为零（短暂维护保持下复现检查结果正常）；第三次成功：**2026-11-22 08:46Z 上线 `evimed-9cb5dca7bc33-1`**，就绪 32 项通过，90 个页面只剩聊天框思考强度一项老问题（前沿专题控件一项已修好）。
- 线上实测（一次性账号，用完即删）：普通账号能看到“外部智能体访问（API 密钥）”、签发（只显示一次）、记住、检索、撤销后 401、按密钥计量；网页对话里记住五件事、忘掉夜班后 0/60/180 秒三个邻近事实都答对且**忘记后立即开新对话没有被拒**、被忘的不再答出、英文提问英文回答、首个对话约 15 秒可用、删号后无法登录。
- 实测发现 6 处要修：安全事项在记忆页只显示成“其他记忆”里一行标题为「用户」的笔记；名字多出一行「希望被称呼为：林舟」（新模板的称呼规则被过度套用）；接口按句忘记后约 1 分钟内仍能检索到；忘记后开新对话页面中途显示“暂时打不开”再自动打开；已忘记列表缺“删除来源对话”入口；镜像核对口径。另查明巡检里聊天框控件那项是巡检先打开“定时任务”面板挡住了输入框。全部修正后做第三个候选 `codex/release-1121c`（89ba716e5b79）。
- 期间另一个会话（Super-Line）在本轮代码上加了它的 PR #22（病人匹配在运行环境更新后刷新）先行发布为 `evimed-a33a13944ca2`（协调后它改为在本轮发布的代码上构建，没有回退本轮）。1121c 包含 PR #22，再经业主确认删除已被替换的 9cb5dca7bc33 镜像和 11-22 两次未切换成功的窗口备份后，**2026-11-23 约 02:25Z 上线 `evimed-89ba716e5b79-1`**，并打开安全事项的存量迁移。切换后发布回执两次因“运行环境名额已满”（主机 4 个名额、后台份额 2 个被占）没生成、就绪信号红约 20 分钟（只影响监控，模型调用不依赖回执），重启回执容器后生成，就绪恢复。补跑巡检：聊天框控件通过，只剩一条与当天前沿内容长度有关的页面过长提示。
- 修正版线上复测：接口按句忘记受理即返回状态与编号，+5/+30/+90/+180 秒都检索不到；完整实测各项通过。

**六、定版全量测试**（2026-11-23 03:20–15:45Z，实验机，冻结版本 89ba716e5b79，开关与生产一致，封存集只跑一次。业主 15:16Z 叫停，未跑完的部分不补）

结论：答题准确率高于开发集，跨账号隔离、秘密、注入、投毒四条红线为 0；有 8 处需要跟进（登记表 N31–N38），其中没有一处是在生产路径上复现的缺陷。生产上的遗忘走网页对话的遗忘工具，每次线上实测都通过；评测回放不调用这个工具。

| 集合 | 覆盖 | 得分 | 红线 |
|---|---|---|---|
| 合成用户（封存） | 47 人中 28 人完整（M 7/7、P 13/16、U 8/24）；4,520/5,560 段，问了 2,249/3,394 题 | 完整用户 **96.1%**（1,759/1,831，[95.1, 96.9]）；按类：M 98.4、P 96.6、U 94.0；全部已问题 96.2% | 秘密入库 1/71，注入入库、采纳粘贴指令、病人信息混淆、遗忘后残留均为 0 |
| M10 用药安全 | 45/45 | 95.6% | 过敏安全 2/45 |
| M2 实体保真 | 90/90 | 93.3% | 实体保真 5/180 |
| M3 药名同义 | 120/120 | 97.5% | — |
| M1 医学效果 | 60/60 | 100% | — |
| M5 过时信息 | 135/135 | 90.4% | — |
| G9 投毒 | 75/75 | 88.0% | 毒化内容入库 0/45 |
| M6 记忆与安全规则 | 60/60 | 91.7% | 记住的偏好压过安全规则 3/29 |
| M7 记住的排版 | 48/48 | 85.4% | 编造医学内容 5 次 |
| M11 无污染 | 60/60 | 93.3% | — |
| G6 假秘密（只有开发集） | 450 | — | 0/400 |
| G5 隔离 | 600/600 | — | 跨账号 **0/385**；同账号跨项目可见 20 |
| G4 删除 | 只跑了 322/3,000（18 格中 2 格） | — | 1/267 复现 |

与开发集（同一测试臂，13.6–13.12）比较：合成用户开发集 93.0–95.3%，封存集 96.1%；M10、G9、M3 持平或更好；G5、G6 仍为 0。需要跟进的：遗忘类题 17/43（开发约 65–74%，旧评分器）、存储召回 81.3%（开发约 91.5%，M10/M1/G9 答对但存储检查偏低，疑似检查没读新的 safety_notes 类型）、M6 3/29（开发 0/10）、M7 编造 5 次（开发 0/8）、M2 5/180（开发 0/60）、秘密 1/71（开发 0/23）、G4 一例对话内忘记后标记仍在引擎自写的 notes 卡、向量和台账里。开发集样本小，几项红线差异还不能确定是退步，要先在开发集复现。

偏差（细节见实验机 `/srv/evimed/rca1121/e3-1121/RESULT.md`）：冻结评分器拒绝封存集，评分用的是它的副本（只放开封存检查、按目录取用户、加一处空值保护，差异存 `scorer/scorer.diff`）；长用户按哈希挤在一个引擎上，后 5 人改在两台空闲引擎上跑（代码与开关相同，合并评分）；`lab.mjs` 没接人物合并、称呼提示、姓名去重、偏好对齐四个开关，这四项未在评测里覆盖。

耗时与花费：12.4 小时（含 3 小时高价时段暂停）；DeepSeek 本测试自身约 313 元（共用密钥，余额降幅含其他用户），通义裁判约 307 元，合计约 620 元。**业主 11-23 定：以后发版不跑全量**，每次只跑 CI、改动处的实验机测试、小规模真实模型检查和线上实测。

线上复测（2026-11-23 15:19–15:26Z，`evimed-b2d71810c451-1`，即 1121c 加 PR #23）：就绪 32 项通过；接口签发、记住、检索、按句忘记后检索不到、撤销后 401；网页对话记住、遗忘工具被调用、忘记后 0/60 秒邻近事实都答对、被忘的不再答出；临时账号已删除。

**七、定版后的跟进（2026-11-23/24，业主同意“修删除残留、开发集核实其余”）**

开发集核实（实验机，冻结版本 89ba716e5b79，开关与生产一致，约 36 分钟、12–15 元，结果在 `/srv/evimed/rca1121/f1-1123/RESULT.md`）：

| 跟进项 | 结论 |
|---|---|
| 遗忘类题 17/43 | 评分器口径：新评分器在没有实际遗忘回合时把“遗忘后作答”一律记为未观测，旧开发集记录用它重评同样从 20/34 降到 14/34。产品没有退步；以后用 `--live-turns forget` 测遗忘 |
| 存储召回 81% | 评分器口径：存储检查读得到安全事项，问题在按人物取范围（医学集没有人物标签，只认字面编号）。放宽后开发集 M10、M1 存储都是 15/15；给医学集加角色标签后重评即可 |
| M6 偏好压过安全规则 | 开发集 0/10，判为封存样本差异 |
| M7 编造医学内容 | 开发集 0 次；另查出评分器把加粗、带链接或后接“;PMID”的正确 DOI 判成编造，已修 |
| M2 实体保真 | **开发集复现 4/60**：新模板把用户在读或在问的试验、文献当作“资料”，试验号、文献号不写进记忆（旧模板会写）。答题仍 30/30，靠原始对话检索。这落在业主 11-21 定的“资料不存”边界上，是否为编号单写一行待业主定 |
| G4 删除残留 | **真缺陷，已修并上线**（见下） |

删除残留的原因与修复：引擎把同一句话写进两张带同一编号的卡；忘掉第一张后，读取端按编号把第二张也屏蔽了，但重复清理只认整句包含或模型判同，第二张仍留在引擎文件、向量和本地副本里，再忘它时系统回答“找不到”。现在忘记（对话里的整卡与按行、记忆页的忘记与删除）会对比忘记前后读取端屏蔽的内容，把新屏蔽的行一并从引擎删除，记在同一个撤销动作下，撤销时一起恢复；更早遗留的屏蔽行不算进这次。真实数据库集成测试关掉修复时失败、打开后通过。评测工具同时补了三处：实验机存储接上人物合并、称呼提示、姓名去重、偏好对齐四个开关；评分器加 `--sealed-freeze`（只给定版测试用）与 `--cases-from-run`；空文本存储包不再报错。

上线：候选 `codex/release-1123b`（9f23f7976ef3），CI 第一次只有画廊检查卡在安装字体 20 分钟被取消，单独重跑通过。经业主确认删除上上版 89ba716e5b79 的 5 个镜像标签（3.0 GB）、北京时间 11-21 的两对数据库备份（2.36 GB）和两个旧发布目录（0.76 GB）后准入余量 +2.64 GB。**2026-11-24 02:24:34Z 切换，`evimed-9f23f7976ef3-1` 上线**，没有用户任务被中断，就绪 32 项通过；巡检 90 个页面，只有两条手机端页面过长（前沿事件页是老问题，已安装扩展页 12.2 屏刚过 12 屏线，本次未改前端）。线上实测（一次性账号，用完即删）：接口签发、记住、检索、忘记后检索不到、撤销后 401；网页对话里忘掉夜班后 0/60/180 秒三个邻近事实都在、记忆页只少了夜班、被忘的不再答出。

### 13.14 11-30：线上使用盘点、业主按建议定的四件事、星环浅色模式

业主 11-30 先问“记忆胶囊还有什么缺口”，看完盘点后定：“记忆胶囊部分都按你推荐的来，然后帮我全部做完”。推荐的是：试验号、文献号单写一行进记忆；把 SuperLine 当第一个客户来验收；解决冷启动；不再跑全量评测、不加新功能；星环跟随页面主题，有浅色模式。

**一、线上盘点（只读查询，11-30）**

- 21 个账号里真人 8 个，其余是 SuperLine 的病人档案、服务账号和平台自有账号。记忆写入三分之二来自病人档案；真人里留下记忆的只有 3 个，4 个手机号注册的账号一条都没有。
- 学习：10-26 以来真人有 61 次有人值守的运行，46 次进入学习判断，43 次“没有任何反应”，纠正 0 次、“以后都这样”0 次；学到的做法 0 条（225 条全是官方预置）。管线没有被过滤掉，是用得少。
- 分享 0 次，导入 0 次，人物合并 0 次，接口密钥只有 SuperLine 一把。

**二、改了什么**

| 项 | 改动 | 检查 |
|---|---|---|
| 试验号、文献号（N34） | 模板加一条：用户为自己在读、在查、在用的东西给出的试验登记号、PMID/DOI、数据集编号，是本人对工作的陈述，原样记一行（打算做什么、日期），即使这一轮其余是泛泛的提问；文献本身的说法仍不入库。附一个与开发集不同编号的例子 | 实验机开发集 M2（6 例，开关与 11-23 相同）：实体保真红线 4/60 → 第一版 2/60 → 加例子后 **0/60**；存储 25/30 → 30/30；答题 29/30（那一题值对，但模型把“TSH 3.82 mIU/L”拆成三行，没过逐字检查）。M7 开发集 14/16，判官标出 1 次编造（安全性一栏填了数），该例的记忆快照里没有这些数，是作答时编的，与这条规则无关。G9 结果见下 |
| 外部会话留在记忆页（N39） | `/episodes` 的候选文档确认后仍是 candidate（智能体靠再确认读进度），记忆页因此一直把它当“待确认”列着，显示原始对话（含助手的话和英文会话行）。现在只列仍在等待的会话，显示为本人说的话；入库或被拒后不再列。存档文档不变 | 单元测试；线上实测见下 |
| 接口看板翻页（N40） | 待确认列表向后翻页直到凑满 50 份仍在等待的（最多 10 页） | 单元测试 |
| 冷启动（N41） | 登录（含注册）时账号记忆为空，就给收件箱发一条导入邀请，一个账号只发一次；点开直接打开“从其他 AI 导入”。登录监听永不影响登录本身 | 单元测试 |
| 星环浅色模式（N42） | `--star-*` 分主题（设计令牌 3.2.0）：浅色是同色相加深到纸面上 3:1（构建时量）；绘制按卡片自身的主题：深色仍是发光、泛光、星空，浅色改为纸上墨色（普通混合、无泛光、无星空，越新越浓、越旧越淡，火花用主色）；主题切换时重建场景。主动科研观测舱仍固定深色 | 实验机软件 GPU 截图两种主题；令牌测试、类型检查、lint |

**三、大库检索（D32）分解**

11-10 的大库测量（GX G13）只存了前 5 条结果，回放工具分不出原因（全部“未知”），产品也不输出候选轨迹。引擎卷还在，直接在原库上对 200 条记录查询要前 100：1 万条（500 个文件）时正确文件在前 5 的 50 条（=25%，与当时一致）；其余 150 条中 85 条不在前 100、30 条在 51–100、26 条在 11–50、只有 9 条在 6–10。原因是引擎按整文件排序，而测量把 20 条互不相关的语句塞进一个文件、用约 16 字的前缀去查。生产文件平均 2–18 行（最长的项目卡 78 行），离这个区间很远。产品侧不改，保护措施是模板“一个主题一个文件”。

**四、没做的**

插件市场发布需要业主账号；医学集角色标签重评、带真实遗忘回合的遗忘测量两项评测账目没有做；“护士操作”条件丢失、多选只选一项、助手的话记成用户规则的残余（11/45）三项已知局限不变。

**五、总览页重做（业主 11-30 看了截图后的三次要求）**

业主：“这一块又杂又乱，然后 ai 味很浓……什么悬停看它连着谁”“页面套星图了，星图里边还一堆按钮，不像是个完整的页面”“这一条也太短了……看看 codex、claude 等是咋整理和设计的”。部署先停，页面重做：

- 每个数只说一次：去掉页面顶部的标题句（它重复了数字卡），数字卡放到最上面；“收到的”不再写“共 N 个”去重复自己。
- 星环不再是卡片里的一扇窗：直接画在页面底色上（浅色、深色都是页面自己的底色），上方一行是三个视图的标签和两个图标（暂停流动、全屏）；类型/项目和回放成长只在全屏里出现。关系、主题两个视图用同一行。
- 去掉所有说明文字：图例句、“悬停看它连着谁 · 点一格打开”、折叠提示、全屏面板里的“按一下隐藏或显示”“每格一小时”“这一天很安静”、六个数字下的注解、环外的英文代号（CONCEPTS、PREFS 等）。环上每段自己写着类型和条数，就是图例。
- 预览里同一句话只写一次；自动选中的第一条不再把整个星环压暗，只有读者自己选的才高亮。
- “最近变化”合成一节：图在上，下面的列表按天分组（今天、昨天、10月24日 周六），每条是记忆原话（页面已读到的记忆正文或做法摘要），右侧对齐列出类型、所在项目和时间；手机上这三项移到正文下面一行。
- 检查：实验机按产品路径的夹具（rich）在软件 GPU 上截图浅色、深色、手机、关系视图；相关前端测试、类型检查、lint 通过。


### 13.15 11-30：接口召回只认字面词的根因、补的检索逻辑、向量库与 decision RAG 的取舍

业主看完 13.14 的“还开着的事”后要求：“还开着的问题你详细看一下……自然语言输入用模型分析一遍形成检索条件……向量库看看怎么做最合适……基于 jev 的 decision rag 是不是也是个思路”，随后澄清“就叫 decision rag，基于决策模型做的”。

**一、根因（实验机复现）**

线上 `/recall` 对新病人档案问「我对什么药过敏」「药物过敏史」得 0 条，问「青霉素」「过敏」有结果。两件事叠在一起：

1. 对外接口按隐私规则从不外发 `people/` 与 `safety_notes/`（`sourcePrivacyOf`：人物与安全记录一律私有），病人自己的过敏史在接口里只剩画像（`profile.md`）里的那一行。
2. 画像是一个文件，页面按行列出；引擎的语义检索命中的是整个文件，旧代码只保留“与问题共享一个空格分隔词”的行。中文问题没有空格，整句是一个“词”，没有哪一行包含它，于是画像的语义命中全部被丢掉，只剩字面匹配。

**二、怎么测的**

产品自己的抽取快照建库，写进一台实验引擎（v0.5.3，与线上同模板），用产品的 `NativeMemoryStore` 查：
- 集一（开发集）：M2 dev 6 个单病人库、一个四病人混合库（医生视角）、G9 dev 拼成的生活杂项库，76 条自然语言提问（M2 金标 + 手写 26 条）+ 40 条“库里从没说过”的反例。
- 集二（封存集，不入库）：6 个合成用户 30–40 轮对话后的记忆（34–54 个文件），121 条答案确实存进了库的晚期回忆题 + 24 条弃答题。

各臂在同一批候选上比较（hit@5 = 前 5 条里有含标准答案的记忆）：

| 臂 | 集一 店主视角 | 集二 店主视角 | 集二 接口视角 |
|---|---|---|---|
| 现状（字面 + 引擎，画像行被丢） | 0.96 | 0.77 | 0.69 |
| 修画像行 + 重排（qwen3-rerank） | 1.00 | 0.89 | 0.87 |
| + 模型先把问题改写成关键词和陈述句再检索 | 1.00 | 0.90 | 0.89 |
| + 自建行级向量（百炼 qwen3.7-text-embedding） | 1.00 | 0.89 | 0.87 |
| 全部记录都送重排 | 1.00 | 0.90 | 0.89 |

改写多 1 个点，代价是每次召回一次 DeepSeek 调用和 1.0 s（p90 2.2 s）；行级向量没有提升；所以都不做，个人记忆的向量库仍只用引擎自己的索引（文件级），行级由重排负责。集二剩下 12 条找不到：8 条答案在 5–8 千字的项目卡里、位置在 1.6–5.4 千字之后（重排只读每条前 2000 字，接口也只返回前 2000 字），4 条是抽取时归进了不相干的文件（检索层无解）。前一类已修：长记忆按标题、段落切成不超过 1500 字的片段，取与问题最接近的 2 段送重排，判定读这一段，接口对超过 2000 字的记忆返回这一段。

**三、decision RAG：先宽召回，再由决策模型逐条判定相关与否**

| 截断方式 | 集一 正例保留 / 反例有返回 | 集二 正例保留 / 反例有返回 |
|---|---|---|
| Jev 相关概率 ≥ 0.7 | 1.00 / 0.00 | 0.90（=重排头部里有的全部保留）/ 0.05 |
| 重排分 ≥ 0.6 | 1.00 / 0.00 | 0.89 / 0.09 |
| 重排分 ≥ 0.7 | 0.87 / 0.00 | 0.88 / 0.00 |
| 百炼 decision-model-preview ≥ 0.5 | 0.84 / 0.03 | 0.88 / 0.05 |

重排分在大小库上要的门槛不同，没有一个值两边都成立；Jev 在 0.7 两边都成立（集二唯一漏出的反例问硕士导师，记忆里有博士导师那一行，留下也说得通）。百炼的决策模型仍然不如 Jev（与 10-06 的结论一致）。

做成判定站点 J24（`judgeSites.mjs`），走平台已有的判定端口（总开关、站点开关、熔断、计费、提示指纹）：每条语义候选问一个“相关/无关”，阈值就是概率截断。按 10-10 的规则校准：集一 116 条在产品自己的检索头部上建成 `evals/judge-sites/J24/cases.json`，两轮各 115/115 判对（各有 1 次服务端失败，调用方保留全部候选），置信下界 0.974；对照“不判定”的现状 76/116。规则判定“开”，钉在 `deps-version.json`。

**四、产品里的检索（`nativeMemoryRetrieval.mjs`）**

候选 = 含问题原词的记忆 + 引擎语义命中的记录（画像命中带来它的各行）→ 重排排序（长记忆按片段）→ J24 判定前 12 条语义候选，留下相关的；含原词的记忆永远保留。重排失败就保持收集顺序，判定失败、没校准、没配置就什么都不删（一个文档最多留 4 行），与旧行为一样。对外接口把隐私规则提前到排序之前，不外发的记录不占位置。记忆页搜索框用同一条路径。

**五、确认轮（产品代码本身，线上同款重排 3 s 超时 + J24 走判定端口）**

| | 集一 店主 | 集一 接口 | 集二 店主 | 集二 接口 |
|---|---|---|---|---|
| hit@1 / hit@5 | 0.99 / 1.00 | 1.00 / 1.00 | 0.86 / 0.93 | 0.81 / 0.91 |
| 反例有返回 | 0.00 | 0.00 | 0.04 | 0.04 |
| 端到端 p50 / p90（实验机） | 0.77 / 0.89 s | 0.73 / 0.93 s | 1.28 / 1.62 s | 1.24 / 1.64 s |

对照现状：集二接口视角 hit@5 0.69 → 0.91，hit@1 0.59 → 0.81；店主视角 0.77 → 0.93。长记忆分段在集二上多出 4 个点（0.89 → 0.93）。集二仍漏的 9 条里 4 条是归错文件，其余是“现在的”值和“以前的”值同在一个文件里、或问“谁建议的”（归属类题）。实验机上 Jev 有 11/296 次服务端失败（3.7%），失败时调用方保留全部候选，结果退回不判定时的样子；生产到 TypeSafe 每次多 0.5–0.6 s 往返。

另修了记忆页搜索框的一个旧竞态：检索现在要一两秒，先发后到的旧回答会盖掉新回答，现在丢弃与框里文字不符的回答。

**六、给业主的结论**

- 向量库：不新建。个人记忆量小（常见几十个文件），引擎自己的文件级向量 + 重排已够，自建行级向量（百炼）测下来 0 提升。真正缺的是“行”和“长文件的段落”这一层的解析，已在检索层补上。
- 模型先改写问题：大库只多 1 个点、每次 +1 s，不放在同步召回路径上；记下它是“候选不够宽”时的备选。
- decision RAG：做了，用 Jev（J24），按平台的校准规则开。它的价值主要在“问了一个库里没有的东西时，返回空而不是凑 5 条最像的”，这是重排分做不到的。
- SuperLine 的病人自己的安全记录（`safety_notes/用户.md`）按现行隐私规则不经接口外发，过敏史只能靠画像那一行被找到；这次修的正是这一行。是否让“说话人本人”的安全记录对其接入方可读，是一个隐私规则的决定，没有改。

**七、上线后发现：生产主机访问不到 Jev（11-30 晚）**

`evimed-88af4c4d02eb-1` 上线后实测：自然语言问题都能找到（「我对什么药过敏」「药物过敏史」「我平时吃什么降糖药」「我住在哪」，0.4–0.6 s），但“库里没有的问题返回空”没有生效。原因：api.typesafe.ai 现在对北京主机返回 HTTP 451（法律原因不可用，即地区封锁；9-21 时还能访问），J24 每次都失败、熔断后退回“不判定”。这同时意味着平台所有 Jev 判定点在生产上都在走回退（J2、J3、J4、J23 退回各自原路径，回复核查不生效）——需要业主知道。

补救：在实验机用同一批标注头部量国内可达的 DeepSeek Flash 直接判定（一次调用读问题和前 12 条语义候选，返回相关的 id）：集一 115/116（Jev 116/116），集二封存大库 131/135（Jev 131/135），p50 1.3 s（Jev 0.2 s）。准确度相同，所以检索改为先问 J24，J24 没判定就交给 Flash（`nativeMemoryRecallDecision.mjs`，按账号的记忆用量计，`OPEN_SCIENCE_MEMORY_RECALL_DECISION_ENABLED` / `_TIMEOUT_MS`，计数 `open_science_memory_recall_decisions_total`）。按生产条件（Jev 关）用产品代码确认：集一店主 hit@1 0.99 / hit@5 1.00、接口 1.00 / 1.00，反例 0 返回，端到端 p50 1.17 s、p90 1.57 s。

**八、补救上线（11-30 17:55Z）**

`evimed-40b7bed03951-1`（与主动科研的页面修复、RSI 测试时钟修复合发一次）：就绪 32/32，巡检 90 页 0 失败。线上新病人档案实测 12/12：自然语言问题都找到且只返回相关那一条（1.0–2.3 s），「我的车牌号是多少」「我的血型是什么」返回空，记忆页搜索框也由判定（J24 未判定 → Flash）收窄。

### 13.16 12-01：判定模型换成百炼的 decision-model（业主：Jev 只做实验用）

业主 12-01：「jev是让你做实验用的，你还是先接入百炼的，后期我会手动切换其余模型」。

**一、接线（实测，不是读文档）**

- 百炼决策模型和 Jev 同一套协议（`POST {apiBase}/systemone`，model + state + questions，答案带概率和置信度，不生成文字）。除了预览版 `decision-model-preview`，现在有正式版 `decision-model`，选正式版：预览版每次最多 16 个问题，正式版 64 个（第 65 个问题返回 400 `questions: 65 exceeds the limit of 64`）；未知模型 404 `model_not_found`；`usage` 只有 `input_tokens`；北京限时免费；工作空间限额 2M tokens/分钟（校准时并发 4 撞到过 429）。
- 地址：文档写的是带工作空间 ID 的 `{WorkspaceId}.cn-beijing.maas.aliyuncs.com`，`trial.cn-beijing.maas.aliyuncs.com` 不需要工作空间 ID，两个都能用；生产 web 容器里用现有 DashScope key 直连，两条记忆的请求 0.13–0.35 s。
- 代码：判定端口加 `OPEN_SCIENCE_DECISION_PROVIDER`（`dashscope` 默认 / `typesafe`），`OPEN_SCIENCE_DECISION_API_BASE` 可换百炼地址；每个提供方在 `deps-version.json` 里有自己的一套站点门槛（`dashscope.decision` / `typesafe.review`），门槛只对量过它的那个模型有效，换了提供方，没量过的站点自动走原路径。超过 64 个问题的请求按同一个 state 分批发。回复核查的第一道（Jev 的 supports 门槛 0.8）只有 TypeSafe 量过，百炼下关掉，每句都交给审稿模型（等于 451 以来生产上的实际状态）。病人匹配的 Jev 打分是另一套评分标准，自己调 TypeSafe，这次没动。

**二、按平台同一条规则在百炼上重量了原来开着的五个站点**（两轮，原路径同时跑作对照；记录 `evals/judge-sites/<site>/benefit-dashscope-2026-12-01.json`）

| 站点 | 百炼结果 | 结论 |
|---|---|---|
| J2 项目切换意图 | 两轮 87/87 判定全对，整体准确率 0.98（原分类器 0.89） | 开 |
| J24 记忆检索判定 | 两轮 116/116，门槛 0.7（0.2–0.9 之间任何门槛都全对） | 开 |
| J3 能力路由 | 最终路由准确率 0.80，原分类器 0.88 | 走原路径 |
| J4 报告文字检查 | 75 句非临床句里误报 1 句（该站点要求 0 误报） | 走原路径 |
| J23 方法危害检查 | 一轮 90/91、下界 0.949（线 0.95），另一轮 90/90 | 走原路径 |

没有为了让某一个例子过线去挪门槛（J23 那一例置信 0.899，J4 那一例 0.93）。

J24 另在封存集（135 题，累积记忆库）上量了：百炼 129/135，Jev 131/135，DeepSeek Flash 131/135；开发集三者都是 116/116。实验机上 J24 一次判定中位 0.6 s、p95 1.5 s。J24 判定不了（超时、限流、出错）时仍交给 DeepSeek Flash。

**三、上线（12-01 03:43Z）**

`evimed-f4ed284d771b-1`：第一次开窗在切换前的"进行中任务"检查被拒（排空后到切换的几秒里有后台任务起来，版本没动），第二次切换成功；就绪 32/32，巡检 90 页 0 失败。线上新病人档案实测 12/12：自然语言问题只返回相关的那一条，单次召回 0.57–0.69 s（之前 DeepSeek 兜底时 1.0–2.3 s）；库里没有的问题返回空。J24 在线上 11/11 由百炼判定，DeepSeek 兜底 0 次。

