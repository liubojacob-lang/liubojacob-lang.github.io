---
title: "2026 AI 编程工作流年终复盘：从补全代码到 Agent 协作的真实体感"
description: "回顾 2026 年在生产项目中重度使用 AI 编程 Agent 的真实体感：从行内补全迈向任务级代理的效率曲线，如何用会话拆分对抗上下文退化，借助 AGENTS.md、项目 Skills 与自动化验证划定边界，应对 Code Review 成本转移，并附一份可直接落地的任务委派决策表。"
date: "2026-12-25T10:00:00.000Z"
updated: "2026-12-25T10:00:00.000Z"
permalink: "2026/12/25/ai-coding-workflow-2026-retrospective"
category: "流式交付与实践"
tags: ["AI Agent", "Harness工程", "研发实践"]
featured: true
pinned: false
badge: "实践番外"
words: "3.6k"
readingTime: 8
keySummary:
  - "编码 Agent 的真实提速区间并非直线拉升：常规业务迭代约 1.4~1.8×，高确定性迁移约 2.5~3×，核心状态机仍需工程师主导。"
  - "对抗上下文退化靠四条纪律：一任务一会话、调研与实现解耦、按检查点提交重置、严格裁剪工具输出日志。"
  - "将常驻宪法（< 100 行 AGENTS.md）与专项 Skills 分层管理，并把“禁止逃逸注解/类型/Lint/单测”收口为非零退出的硬门禁脚本。"
  - "产出通胀会把成本转移到 Code Review：强制要求大改动附意图摘要与风险点，人工审查重心聚焦幂等、数据流与架构边界。"
---

今年 1 月写那篇 [Claude Code 使用指南](/2026/01/21/claude-code-complete-guide/) 时，我刚把命令行 Agent 接入日常开发，看到它跨文件检索、改代码、补单测，确实上头，字里行间透着“编码瓶颈即将彻底消失”的乐观。

转眼到了 2026 年底。过去十一个多月里，我在生产环境的 TypeScript 全栈服务、React 后台和老仓库迁移分支里每天都在用编码 Agent。当新鲜感褪去、线上复盘和 Review 压力摆上桌面，真实体感比年初冷静得多：写代码的边际成本确实降了，但上下文维护、验证闭环、代码审查与架构边界反而变得更贵。这篇复盘不谈口号，只记这一年落地的工程体感。

## 一、从行内补全到任务级 Agent：分水岭与真实效率曲线

### 1.1 真正的分水岭：从“猜下一行”到闭环执行

2024 到 2025 年，多数人用 AI 写代码仍停留在行内补全：敲下函数签名，编辑器弹出几行灰字，按 Tab 采纳。它胜在低延迟、零副作用，但视野局限在当前文件，既跑不了测试，也不知道改完能否编译通过。

2026 年的分水岭不是参数规模，而是交互界面切到了“任务级 Agent”。无论 CLI 代理还是 IDE 的自主模式，Agent 第一次具备了**读代码—改文件—跑命令—看报错—再修复**的闭环能力。过去要手工把报错栈贴进对话框、再把代码片段粘回多个文件；现在只需给出目标，Agent 会自己用 `rg` 找调用方、改接口定义、跑 `tsc --noEmit` 和单测，顺着失败日志连修几轮直到变绿。AI 从“打字加速器”变成了需要明确约束的“初级协作者”。

### 1.2 真实效率曲线：先扬、后抑、再回稳

用满一年后，我体感到的效率曲线不是直线拉升，而是先扬、后抑、再回稳。

前两周是蜜月期：新写工具脚本、补 CRUD 接口、做 DTO 转换，原本半天的机械活几十分钟就能收尾。到了三四月，我开始把复杂存量需求整块丢给 Agent，曲线随即掉头向下。最深刻的一次是改造订单退款分支：它一口气动了十四个文件且单测全绿，上线前走查才发现原有幂等锁被顺手绕过，还复制了一段相似的工具逻辑。拆开返工花的时间，比自己手写多出近一倍。

直到下半年把前置规约、验证脚本和改动边界立起来，产出才稳定下来：常规业务迭代提速约 1.4 到 1.8 倍，跨文件迁移、测试补齐、脚手架搭建这类高确定性工作可达 2.5 到 3 倍；而核心状态机、性能瓶颈或隐蔽竞态几乎没有奇迹，AI 顶多省去翻文档和写复现脚本的时间。看清这个真实区间，团队才能合理排期。

## 二、上下文退化与会话拆分纪律

### 2.1 上下文退化（Context Decay）的真实症状

2026 年主流模型的上下文窗口动辄几十万甚至上百万 token，让人误以为“一直在一个会话里聊，Agent 会越懂项目”。实战体验正好相反：装得下，不代表注意力抓得准。

最常见的问题是**上下文退化（Context Decay）**。调试会话拉长到二十多轮后，历史记录堆满被否决的猜想、几百行日志和反复回滚的 diff，模型便开始漂移：开场明确约定用项目里的 `AppError` 封装异常，到第 25 轮却退回裸 `throw new Error`；或者刚排除的死胡同，隔几轮换种写法再撞一次。更隐蔽的是噪声稀释——只要某条命令把全量构建日志或上千行快照吐进对话，后续推理质量会立刻下滑。

### 2.2 会话拆分与信息压缩的四条纪律

下半年执行了四条硬纪律后，返工率明显下降：

- **一任务一会话**：修 Bug 与顺手重构相邻模块，哪怕同目录也要拆开。目标一变，旧会话的推理痕迹就会变成干扰。
- **调研与实现解耦**：接手陌生模块时，先开只读会话梳理入口与调用链，输出不超过二十行的 Markdown 改动清单；确认后关掉该会话，新开干净会话，只喂清单和目标文件路径。
- **按检查点提交并重置**：完成一个可验证节点（如后端 Schema 与单测变绿）立刻 `git commit`，进入下一层前主动清空上下文。上下文占用超过窗口 40% 到 50% 时，主动切新会话往往比依赖自动压缩更稳。
- **裁剪工具输出**：跑测试或查日志优先限定单文件，或用管道只保留失败用例与末尾 60 行堆栈，避免无关日志挤占注意力预算。

## 三、给 Agent 划边界：AGENTS.md、Skills 与自动化验证

管住单次会话后，还要解决“团队长期规范如何不靠反复口述”。年初我习惯每次提问都粘一大段提示词，很快发现人人版本不一，代码风格迅速发散。真正跑顺的做法，是把协作收束成一条带自动回环的流水线：

<figure class="ed-diagram" role="img" aria-label="AI 编程人机协作闭环图：从需求规约与最小上下文出发，经 Agent 执行与自动化验证（未通过则自动回流修复），最终进入人工审查并反向沉淀规约与边界">
  <svg viewBox="0 0 760 272" width="100%" xmlns="http://www.w3.org/2000/svg" style="max-width:760px;height:auto;display:block;margin:0 auto;">
    <defs>
      <marker id="wf-arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--ed-text-muted, #76808a)"/>
      </marker>
      <marker id="wf-arrow-accent" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--ed-accent, #234e70)"/>
      </marker>
    </defs>
    <line x1="143" y1="124" x2="165" y2="124" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.6" marker-end="url(#wf-arrow)"/>
    <line x1="293" y1="124" x2="315" y2="124" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.6" marker-end="url(#wf-arrow)"/>
    <line x1="443" y1="124" x2="465" y2="124" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.6" marker-end="url(#wf-arrow)"/>
    <line x1="593" y1="124" x2="615" y2="124" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.6" marker-end="url(#wf-arrow)"/>
    <path d="M 530 78 L 530 52 Q 530 44 522 44 L 388 44 Q 380 44 380 52 L 380 76" fill="none" stroke="var(--ed-accent, #234e70)" stroke-width="1.5" stroke-dasharray="4 3" marker-end="url(#wf-arrow-accent)"/>
    <text x="455" y="30" text-anchor="middle" font-size="11.5" font-weight="500" fill="var(--ed-accent, #234e70)">验证未通过：回传报错并自动修复</text>
    <path d="M 680 170 L 680 214 Q 680 222 672 222 L 88 222 Q 80 222 80 214 L 80 172" fill="none" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.5" stroke-dasharray="4 3" marker-end="url(#wf-arrow)"/>
    <path d="M 230 222 L 230 172" fill="none" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.5" stroke-dasharray="4 3" marker-end="url(#wf-arrow)"/>
    <circle cx="230" cy="222" r="2.8" fill="var(--ed-text-muted, #76808a)"/>
    <text x="380" y="248" text-anchor="middle" font-size="11.5" fill="var(--ed-text-secondary, #57606a)">Review 发现边界缺失或设计偏差：修正规约，并将规则沉淀至 AGENTS.md 与 Skills</text>
    <rect x="17" y="78" width="126" height="92" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="80" y="99" text-anchor="middle" font-size="10" font-weight="600" letter-spacing="0.04em" fill="var(--ed-text-muted, #76808a)">01 · SPEC</text>
    <text x="80" y="122" text-anchor="middle" font-size="13.5" font-weight="600" fill="var(--ed-text, #1f2328)">需求规约</text>
    <text x="80" y="142" text-anchor="middle" font-size="11" fill="var(--ed-text-secondary, #57606a)">目标与改动边界</text>
    <text x="80" y="158" text-anchor="middle" font-size="10.5" fill="var(--ed-text-muted, #76808a)">明确验收标准</text>
    <rect x="167" y="78" width="126" height="92" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="230" y="99" text-anchor="middle" font-size="10" font-weight="600" letter-spacing="0.04em" fill="var(--ed-text-muted, #76808a)">02 · CONTEXT</text>
    <text x="230" y="122" text-anchor="middle" font-size="13.5" font-weight="600" fill="var(--ed-text, #1f2328)">最小上下文</text>
    <text x="230" y="142" text-anchor="middle" font-size="11" fill="var(--ed-text-secondary, #57606a)">AGENTS.md</text>
    <text x="230" y="158" text-anchor="middle" font-size="10.5" fill="var(--ed-text-muted, #76808a)">Skills + 目标文件</text>
    <rect x="317" y="78" width="126" height="92" rx="8" fill="var(--ed-accent-soft, rgba(35,78,112,0.08))" stroke="var(--ed-accent, #234e70)" stroke-width="1.3"/>
    <text x="380" y="99" text-anchor="middle" font-size="10" font-weight="600" letter-spacing="0.04em" fill="var(--ed-accent, #234e70)">03 · AGENT</text>
    <text x="380" y="122" text-anchor="middle" font-size="13.5" font-weight="600" fill="var(--ed-accent, #234e70)">Agent 执行</text>
    <text x="380" y="142" text-anchor="middle" font-size="11" fill="var(--ed-text-secondary, #57606a)">检索与多文件修改</text>
    <text x="380" y="158" text-anchor="middle" font-size="10.5" fill="var(--ed-text-muted, #76808a)">调用终端工具</text>
    <rect x="467" y="78" width="126" height="92" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="530" y="99" text-anchor="middle" font-size="10" font-weight="600" letter-spacing="0.04em" fill="var(--ed-text-muted, #76808a)">04 · VERIFY</text>
    <text x="530" y="122" text-anchor="middle" font-size="13.5" font-weight="600" fill="var(--ed-text, #1f2328)">自动化验证</text>
    <text x="530" y="142" text-anchor="middle" font-size="11" fill="var(--ed-text-secondary, #57606a)">类型 / Lint / 单测</text>
    <text x="530" y="158" text-anchor="middle" font-size="10.5" fill="var(--ed-text-muted, #76808a)">拦截逃逸注解</text>
    <rect x="617" y="78" width="126" height="92" rx="8" fill="var(--ed-accent-soft, rgba(35,78,112,0.08))" stroke="var(--ed-accent, #234e70)" stroke-width="1.6"/>
    <text x="680" y="99" text-anchor="middle" font-size="10" font-weight="600" letter-spacing="0.04em" fill="var(--ed-accent, #234e70)">05 · REVIEW</text>
    <text x="680" y="122" text-anchor="middle" font-size="13.5" font-weight="600" fill="var(--ed-accent, #234e70)">人工审查</text>
    <text x="680" y="142" text-anchor="middle" font-size="11" fill="var(--ed-text-secondary, #57606a)">架构与边界把关</text>
    <text x="680" y="158" text-anchor="middle" font-size="10.5" fill="var(--ed-text-muted, #76808a)">确认责任并合入</text>
  </svg>
</figure>

### 3.1 用 AGENTS.md 与项目 Skills 分层沉淀约束

我们把仓库规范拆成两层放进 Git，避免把所有文档堆成一坨长提示词。第一层是根目录 `AGENTS.md`，定位为**常驻宪法**，篇幅严控在 100 行以内，只写每个任务都适用的命令、目录红线与核心约定——写得越啰嗦，模型遵守率越低。第二层是 `.agents/skills/` 下的**项目 Skills**，定位为**专项 SOP**（如“新增鉴权接口”“编写在线迁移脚本”），按需触发，不污染基准上下文。

以下是我们在 TypeScript 全栈仓库里实际精简沿用的 `AGENTS.md` 模板：

```markdown
# AGENTS.md

## 技术栈与常用命令
- 运行时：Node.js 22 + pnpm（禁止使用 npm 或 yarn 修改 lockfile）
- 类型检查：`pnpm typecheck`
- 代码规范：`pnpm lint`
- 精准单测：`pnpm vitest run <文件路径>`

## 目录边界与禁止项
- `packages/domain/` 存放纯业务逻辑，禁止引入 HTTP 框架或数据库驱动
- `db/migrations/` 下已合入主分支的 SQL 严禁原地修改，变更必须新增迁移
- 禁止通过 `@ts-ignore`、`@ts-expect-error`、`as any` 或 `eslint-disable` 绕过检查
- 禁止提交 `.only(` 或 `.skip(` 测试标记

## 编码与交付约定
- 跨边界输入在入口层用 Zod 校验，禁止透传未校验的 `req.body`
- 可预期业务异常统一返回 `Result<T, DomainError>`，避免裸 `throw new Error`
- 交付前运行 `scripts/agent-verify.sh`，退出码为 0 再汇报；超边界失败停止猜测并汇报
```

### 3.2 自动化验证：把“口头提醒”变成硬门禁

自然语言规则对模型只是软偏好。遇到难缠的类型或断言失败时，Agent 很容易为了尽快交差而悄悄补一个 `as any`、删掉断言或加上 `eslint-disable`。唯一靠谱的对策，是把确定性的校验脚本挂进本地工作流和 CI——非零退出码无法被语言绕过。下面这个脚本能在 15 秒内完成逃逸注解拦截、类型检查、增量 Lint 与关联单测：

```bash
#!/usr/bin/env bash
set -euo pipefail

BASE_REF="${1:-HEAD}"
FILES=()
while IFS= read -r f; do
  [ -n "$f" ] && FILES+=("$f")
done < <(git diff --name-only --diff-filter=ACMR "$BASE_REF" -- '*.ts' '*.tsx')

if [ "${#FILES[@]}" -eq 0 ]; then
  echo "[verify] 未检测到 TypeScript 变更，跳过检查。"
  exit 0
fi

echo "[verify] 1/4 拦截新增逃逸注解与跳过标记..."
FORBIDDEN='@ts-ignore|@ts-expect-error|eslint-disable|\bas any\b|\.(only|skip)\('
if git diff -U0 "$BASE_REF" -- '*.ts' '*.tsx' | grep -E '^\+[^+]' | grep -En "$FORBIDDEN"; then
  echo "[verify] 失败：新增变更含禁止注解或跳过标记，请从根因修复。"
  exit 1
fi

echo "[verify] 2/4 执行 TypeScript 类型检查..."
pnpm typecheck

echo "[verify] 3/4 对变更文件执行 ESLint..."
pnpm eslint --max-warnings=0 "${FILES[@]}"

echo "[verify] 4/4 运行关联单元测试..."
pnpm vitest related --run --passWithNoTests "${FILES[@]}"

echo "[verify] 全部检查通过。"
```

这套硬门禁跑顺后，我们很少再在对话框里叮嘱细节，而是把时间花在补强类型约束和边界用例上。验证底座越快越严，Agent 能安全承接的任务半径就越大。

## 四、Code Review 成本转移：写代码更便宜，审代码更贵

### 4.1 产出通胀背后的审查疲惫

这一年团队最突出的痛点，从“写不完”转移到了“审不过来”。过去一个 600 行的 PR 往往凝聚了工程师一两天的思考；2026 年，任何人几分钟就能让 Agent 吐出 600 行格式工整、注释齐全、测试飘绿的代码。

这类代码最危险的特征是**“表面合理性”极强**。命名克制、拆行工整、常规分支齐全，扫一眼很难看出破绽。可顺着数据流细追，隐患就露出来了：循环里埋着 N+1 查询、漏掉了上游 Webhook 重复投递的幂等校验、或是在新模块里另起炉灶写了一套语义略异的计价逻辑。审查者每天面对三四份几百行的 AI 产出，注意力很快耗尽，最后滑向草率点下 LGTM——今天省下的编码时间，全变成三个月后的架构债。

### 4.2 应对成本转移的四条团队实践

吃过几次“单测全绿但线上出偏”的亏后，我们固定了四条评审规范：

1. **严控 PR 体积与“人类摘要”门槛**：除锁文件和快照外，净增代码尽量压在 300 行内。PR 描述里的取舍、影响面和回滚方案必须由提交者亲写——离开对话框就讲不清改动原因的 PR 直接打回。
2. **机械检查前移，人工紧盯高风险面**：格式、命名和浅层告警交给静态工具与预审脚本；人类审查者只聚焦四个切面：数据模型与迁移安全、权限与租户隔离、并发与幂等边界、模块依赖方向。
3. **倒序看 PR：先审契约与断言，再看实现**：先读类型签名、接口契约和测试断言，确认“目标”与“验证方式”靠谱，再扫实现。若测试只写了 `toBeDefined()` 这类弱断言，后面的代码无需细看。
4. **守住提交者所有权红线**：无论代码手敲还是代理生成，合入主分支后的线上责任完全归属提交者。共识立住后，大家自然会在发起 PR 前先做一轮逐行自检。

## 五、哪些活该手写，哪些活适合委派

### 5.1 工程任务委派决策对照表

一年用下来，我不再按“前端或后端”决定是否委派，而是看两个本质维度：**验证成本高低**与**隐性上下文密度**。结果能被编译器或测试快速证伪的工作，委派回报极高；涉及长期折中且出错难以回滚的决策，自己先想透并写好骨架反而最快。

以下是我目前执行的日常分工标准：

| 任务类型 | 推荐分工 | 核心判断依据 | 必要防线 |
| --- | --- | --- | --- |
| 样板与协议适配（CRUD、Zod、API 客户端） | 直接委派 Agent | 规范明确、模式固定，编译与单测可快速验证 | 提供参考样例，跑通类型与接口测试 |
| 单元测试补齐与边界用例扩展 | 委派 Agent，人工审断言 | 枚举空值、超时、异常分支耗时但易于核对 | 严查弱断言与过度 Mock，守住业务不变量 |
| 跨文件机械重构（改名、升级、日志统一） | 委派 Agent 分批执行 | 改动面广但语义清晰，人工手改易漏项 | 按模块拆小 PR，强依赖 `typecheck` 与回归 |
| 陌生代码库调研与线上日志归因 | 委派只读分析，人工定根因 | 聚合调用链极快，但模型易过度自信 | 要求附精确文件与行号，关键链路人工复核 |
| 复杂交互手感与隐蔽竞态问题 | 人工主导排查，局部辅助 | 涉及真实时序与多状态交织，文字描述成本高 | 先自己复现最小触发条件，再决定局部生成 |
| 核心领域建模与模块边界划分 | 人工主导，Agent 做挑刺 | 依赖业务历史包袱与演进判断，错一次返工极贵 | 先写简短 ADR 冻结契约，再拆分任务委派 |
| 资金计算、权限鉴权与数据迁移 | 人工手写核心逻辑 | 影响半径大、错误不可逆，疏漏代价极高 | 独立编写核心路径，配合双人 Review 与回放 |

### 5.2 写在 2026 年底的几点清醒认知

对照年初那股盲目乐观，年底最大的收获是心态落回地面。拉开团队差距的从来不是谁的提示词花哨，而是三件朴素的工程基本功：

第一，**书面表达重新成为核心生产力**。能用十行话把边界、异常与验收标准写透，Agent 就能给出 85 分初稿；思路本身模糊，再强的模型也只会把混乱放大成几百行似是而非的代码。

第二，**好架构对人友好，对 Agent 同样友好**。职责单一、类型严格、十秒内给出测试反馈的仓库，接入 Agent 后事半功倍；隐式状态横飞、缺少测试护栏的泥潭仓库，AI 进去一样寸步难行。

第三，**保留随时关掉对话框、手写三十行代码的定力**。工具替我们扛走重复与摩擦，但判断什么是正确的问题、守住系统长期可维护性的责任，依然稳稳落在工程师自己肩上。
