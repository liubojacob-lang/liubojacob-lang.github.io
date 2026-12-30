---
title: "Harness Engineering（驾驭工程）：为什么决定 Agent 生产上限的是外围骨架而非模型本身"
description: "2026 年生产级 AI 应用的分水岭不再是换更贵的基座模型，而是围绕模型构建的 Harness（驾驭骨架）。本文系统拆解生产级 Agent Harness 的五层核心架构：工具面裁剪、有界执行与死循环熔断、确定性后置验证、状态快照与高危审批流（HITL），并区分“可卸载的模型补偿脚手架”与“长期架构控制面”，附完整 TypeScript 骨架实现与上线自查清单。"
date: "2026-12-29T10:00:00.000Z"
updated: "2026-12-29T10:00:00.000Z"
permalink: "2026/12/29/harness-engineering-production-agent-architecture"
category: "Agent控制面与上下文"
tags: ["AI Agent", "Harness工程", "架构设计"]
featured: true
pinned: true
badge: "L1 执行骨架"
hasChecklist: true
keyPoints:
  - "模型能力趋同后，Harness 骨架决定了 10%+ 的任务成功率与线上成本上限"
  - "拆解工具裁剪、死循环熔断、确定性验证与高危写操作审批（HITL）五层控制面"
  - "区分“临时补偿脚手架”与“长期架构底座”，附生产级 TypeScript 有界执行循环"
keySummary:
  - "基座模型决定智能下限，包裹在外的 Harness（工具裁剪、预算熔断、确定性验证、审批与追踪）才决定生产上限。"
  - "架构评审必须区分“可卸载的模型补偿脚手架”与“长期保留的控制面底座”，每次模型升级都要跑消融精简。"
  - "用规范化参数哈希检测批量工具死循环，对不可逆写操作在应用层强拦截落库 Checkpoint，并给只读工具施加独立超时与输出截断。"
  - "离线评测应测 Model + Harness 联合系统的轨迹步数、成本与对抗注入拦截率，而非裸测题库准确率。"
---

过去一年里，许多团队在落地 AI Agent 时反复陷入同一个循环：Demo 演示惊艳，一接真实业务就频频出现死循环调用工具、越权改数据、长任务跑偏、账单失控。第一反应往往是“等下一代模型发布”或“切到最贵的旗舰推理模型”，结果模型换了三轮，线上可用率依然卡在 65% 上不去。

2026 年工程界最明确的一个共识转折，就是 **Harness Engineering（驾驭工程）** 从基础设施团队的内部经验，正式成为 AI 应用架构的核心学科。无论是公开基准上同一模型换一套执行骨架带来十余个百分点的成功率跃升，还是头部团队通过砍掉 80% 冗余工具反而显著降低幻觉与延迟，都在印证同一个事实：**基座模型决定的是智能的下限，而包裹在模型外围的 Harness（执行环境、约束边界、验证回路与恢复机制）才决定生产系统的上限。**

在前两篇关于 [MCP 后端工具设计](/2026/12/24/mcp-server-backend-tool-design/) 与 [AI 编程工作流年终复盘](/2026/12/25/ai-coding-workflow-2026-retrospective/) 的基础上，本文把视角拉到系统架构层，完整拆解一套可直接落地的生产级 Agent Harness 设计方法。

## 一、什么是 Harness Engineering？把“模型能力”变成“可控系统”

如果把大语言模型比作一台高马力发动机，Prompt 只是油门指令，而 **Harness（驾驭骨架）** 则是底盘、变速箱、刹车、防抱死系统与行车记录仪的总和。

在没有 Harness 的裸循环里，代码通常只是 `while (!done) { callLLM -> runTool }`。这套 20 行循环在本地跑单测毫无问题，但在生产环境里缺少五个关键控制面：

1. **输入与工具面约束**：当前步骤允许模型看到哪些工具、每步有多少 Token 预算、哪些参数必须在调用前做 Schema 硬校验。
2. **执行边界与熔断**：最多允许执行多少轮推理、单次工具调用超时多久、连续重复相似调用何时强制刹车。
3. **确定性验证回路**：哪些产出不能靠模型“自认为完成”，必须经过编译器、Schema 校验、SQL Dry-Run 或业务规则引擎的硬门禁。
4. **权限隔离与人类审批（HITL）**：读操作自动放行，涉及资金、删库、发外部消息等不可逆写操作必须在执行前挂起状态、交由人工确认后再恢复。
5. **可观测与可回放状态**：每一轮模型看到了什么上下文、调了什么参数、耗时与 Token 花在哪里，必须可追踪、可断点续跑。

下图概括了生产级 Agent Harness 的五层控制架构——模型始终运行在确定性的应用控制边界之内，而不是反向接管整个应用流程：

<figure class="ed-diagram" role="img" aria-label="生产级 Agent Harness 五层架构图：请求经策略网关与工具裁剪进入有界执行循环，内部由模型推理、工具沙箱、确定性验证器与熔断器构成闭环，高危写操作触发 Checkpoint 挂起与人类审批（HITL），全程输出结构化 Trace 与预算指标">
  <svg viewBox="0 0 780 318" width="100%" xmlns="http://www.w3.org/2000/svg" font-family="var(--ed-font-sans, -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Noto Sans SC', sans-serif)" style="max-width:780px;height:auto;display:block;margin:0 auto;">
    <defs>
      <marker id="h-arr-m" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--ed-text-muted, #78736a)"/>
      </marker>
      <marker id="h-arr-a" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--ed-accent, #9e361e)"/>
      </marker>
    </defs>
    <!-- Outer Harness Boundary -->
    <rect x="14" y="16" width="752" height="236" rx="10" fill="none" stroke="var(--ed-border-strong, #c9bfa9)" stroke-width="1.3" stroke-dasharray="5 4"/>
    <text x="30" y="36" font-size="11.5" font-weight="700" fill="var(--ed-accent, #9e361e)">APPLICATION HARNESS BOUNDARY · 确定性应用控制面</text>
    <text x="750" y="36" text-anchor="end" font-size="10.5" fill="var(--ed-text-muted, #78736a)">步数上限 · Token 预算 · 超时与死循环熔断</text>
    <!-- Step 1: Entry & Tool Pruning -->
    <rect x="30" y="64" width="142" height="106" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #c9bfa9)" stroke-width="1.2"/>
    <text x="101" y="88" text-anchor="middle" font-size="10" font-weight="600" fill="var(--ed-text-muted, #78736a)">01 · INGRESS</text>
    <text x="101" y="110" text-anchor="middle" font-size="13" font-weight="700" fill="var(--ed-text, #1b1d21)">策略与工具裁剪</text>
    <text x="101" y="131" text-anchor="middle" font-size="11" fill="var(--ed-text-secondary, #4e545e)">按意图只暴露 3~6 工具</text>
    <text x="101" y="149" text-anchor="middle" font-size="11" fill="var(--ed-text-muted, #78736a)">租户身份与权限注入</text>
    <!-- Step 2: Bounded Model Core -->
    <rect x="206" y="64" width="150" height="106" rx="8" fill="var(--ed-accent-soft, rgba(158,54,30,0.08))" stroke="var(--ed-accent, #9e361e)" stroke-width="1.5"/>
    <text x="281" y="88" text-anchor="middle" font-size="10" font-weight="700" fill="var(--ed-accent, #9e361e)">02 · REASONING</text>
    <text x="281" y="110" text-anchor="middle" font-size="13" font-weight="700" fill="var(--ed-accent, #9e361e)">模型规划与决策</text>
    <text x="281" y="131" text-anchor="middle" font-size="11" fill="var(--ed-text-secondary, #4e545e)">受控上下文窗口</text>
    <text x="281" y="149" text-anchor="middle" font-size="11" fill="var(--ed-text-muted, #78736a)">输出结构化 Tool Call</text>
    <!-- Step 3: Policy Gate & Sandbox -->
    <rect x="390" y="64" width="160" height="106" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #c9bfa9)" stroke-width="1.2"/>
    <text x="470" y="88" text-anchor="middle" font-size="10" font-weight="600" fill="var(--ed-text-muted, #78736a)">03 · EXECUTION</text>
    <text x="470" y="110" text-anchor="middle" font-size="13" font-weight="700" fill="var(--ed-text, #1b1d21)">鉴权网关与沙箱</text>
    <text x="470" y="131" text-anchor="middle" font-size="11" fill="var(--ed-text-secondary, #4e545e)">Zod 校验 + 幂等限流</text>
    <text x="470" y="149" text-anchor="middle" font-size="11" fill="var(--ed-text-muted, #78736a)">输出硬截断防撑爆窗口</text>
    <!-- Step 4: Deterministic Verifier -->
    <rect x="584" y="64" width="164" height="106" rx="8" fill="var(--ed-accent-soft, rgba(158,54,30,0.08))" stroke="var(--ed-accent, #9e361e)" stroke-width="1.5"/>
    <text x="666" y="88" text-anchor="middle" font-size="10" font-weight="700" fill="var(--ed-accent, #9e361e)">04 · VERIFIER</text>
    <text x="666" y="110" text-anchor="middle" font-size="13" font-weight="700" fill="var(--ed-text, #1b1d21)">确定性硬门禁</text>
    <text x="666" y="131" text-anchor="middle" font-size="11" fill="var(--ed-text-secondary, #4e545e)">Schema / 类型 / 规则校验</text>
    <text x="666" y="149" text-anchor="middle" font-size="11" fill="var(--ed-text-muted, #78736a)">未通过则回传可恢复错误</text>
    <!-- HITL Interrupt Branch -->
    <rect x="390" y="190" width="358" height="46" rx="7" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-accent, #9e361e)" stroke-width="1.2" stroke-dasharray="4 3"/>
    <text x="404" y="218" font-size="11.5" font-weight="600" fill="var(--ed-accent, #9e361e)">高危写操作拦截（HITL）</text>
    <text x="734" y="218" text-anchor="end" font-size="10.5" fill="var(--ed-text-secondary, #4e545e)">Checkpoint 挂起 → 审批 → 断点恢复</text>
    <!-- Bottom Telemetry Bar -->
    <rect x="14" y="264" width="752" height="42" rx="8" fill="var(--ed-surface-subtle, #f3eee5)" stroke="var(--ed-border-strong, #c9bfa9)" stroke-width="1.1"/>
    <text x="32" y="290" font-size="12" font-weight="600" fill="var(--ed-text, #1b1d21)">05 · 轨迹可观测与离线回归底座</text>
    <text x="748" y="290" text-anchor="end" font-size="11" fill="var(--ed-text-secondary, #4e545e)">每步输入快照 · 工具参数/耗时 · Token 成本归因 · Bad Case 自动入库回归</text>
    <!-- Forward Connectors -->
    <line x1="172" y1="117" x2="202" y2="117" stroke="var(--ed-border-strong, #c9bfa9)" stroke-width="1.6" marker-end="url(#h-arr-m)"/>
    <line x1="356" y1="117" x2="386" y2="117" stroke="var(--ed-border-strong, #c9bfa9)" stroke-width="1.6" marker-end="url(#h-arr-m)"/>
    <line x1="550" y1="117" x2="580" y2="117" stroke="var(--ed-border-strong, #c9bfa9)" stroke-width="1.6" marker-end="url(#h-arr-m)"/>
    <!-- Feedback loop from Verifier back to Reasoning -->
    <path d="M 666 64 L 666 49 Q 666 44 660 44 L 287 44 Q 281 44 281 49 L 281 60" fill="none" stroke="var(--ed-accent, #9e361e)" stroke-width="1.5" stroke-dasharray="4 3" marker-end="url(#h-arr-a)"/>
    <!-- HITL vertical arrow -->
    <line x1="470" y1="170" x2="470" y2="188" stroke="var(--ed-accent, #9e361e)" stroke-width="1.4" stroke-dasharray="3 3" marker-end="url(#h-arr-a)"/>
  </svg>
</figure>

## 二、生产上线前的 Harness 架构自查清单

在把任意 Agent 推向真实业务流量前，建议按下面这张架构边界表逐项核对（直接点击行可勾选进度并保存在本地）：

| 控制维度 | 典型失控症状 | 必须落地的 Harness 硬护栏 | 归属层（可卸载 vs 长期保留） |
| --- | --- | --- | --- |
| 工具暴露面 | 挂载 40+ 工具，模型选错工具或参数字段串行 | 按路由/状态机动态裁剪，单次仅暴露 3~6 个意图聚合工具 | 长期保留（权限与信噪比底座） |
| 步数与预算 | 报错后反复重试 30 轮，单次请求烧掉数美元 | 强制设置 `maxSteps`、单步超时、总 Token 与费用上限 | 长期保留（SLA 与成本防线） |
| 死循环检测 | 连续用相同或近似参数调同一工具原地打转 | 计算工具名 + 规范化参数哈希，连续 2 次无进展直接熔断换策略 | 长期保留（运行稳定性） |
| 高危写操作 | 未经确认直接退款、改权限、删记录或发全员通知 | 声明式标注 `risk: 'write'`，命中即落库 Checkpoint 挂起待审批 | 长期保留（安全与审计合规） |
| 产出验收 | 模型口头声称“已修复”，实际 JSON 缺字段或逻辑越界 | 引入确定性 Verifier（Zod / 规则校验 / 沙箱单测），失败回传纠错 | 长期保留（质量闭环） |
| 复杂强制思维链 | 为弥补弱模型能力硬拆 7 步串行微 Prompt 编排 | 将临时拆步逻辑隔离在可配置策略层，随基座升级及时合并精简 | 可卸载（模型补偿脚手架） |

## 三、最容易踩坑的架构取舍：区分“临时脚手架”与“长期底座”

2026 年底很多早期 Agent 团队吃过一个大亏：年初为了弥补模型长上下文推理不稳定，花了两个月写出一套极其复杂的硬编码编排图——把一个问题拆成“意图改写 → 子问题拆分 → 关键词抽取 → 草案生成 → 反思打分 → 终稿润色”六七个串行节点。结果下半年新一代强推理模型上线后，这套厚重脚手架不仅拖慢了 3 倍首字延迟、翻倍消耗 Token，效果反而比“强模型 + 精简工具 + 确定性验证”更差。

架构评审时，每一段 Harness 代码都应该先回答一个问题：**它是为了弥补当下模型的智商短板，还是为了解决永远不会消失的系统工程约束？**

- **模型补偿脚手架（要设计成随时可删）**：手工强制 CoT 模板、细粒度多节点串行拆解、为了防格式错乱写的正则修补器、针对某一代模型的特殊话术补丁。这类逻辑应尽量收口到薄薄的策略配置里，每次基座模型升级都要跑一遍消融实验——删掉后评测分数不降反升，就果断移除。
- **长期架构控制面（必须当一等公民沉淀）**：身份鉴权与多租户隔离、工具最小权限、写操作幂等与人类审批、步数与成本硬预算、沙箱执行隔离、以及 Trace 审计日志。哪怕未来模型智商再翻十倍，只要它是非确定性推理组件，这些确定性防线就永远不能省。

## 四、工具裁剪与有界执行循环：一份可直接落地的 TypeScript 骨架

不少团队觉得“给 Agent 的工具越多越全能”。实测恰好相反：把几十个细碎 REST 接口一股脑塞进 `tools` 定义，不仅每轮白白吃掉上万输入 Token，还会让模型在语义相近的接口之间频繁犹豫、传错参数。

更稳的做法是两步走：第一，按业务阶段只挂载当前必须的 3~6 个意图聚合工具；第二，把整个执行循环收口在一个**自带预算上限、死循环检测、审批挂起与确定性验证**的 Harness Runner 里：

```typescript
import crypto from 'node:crypto';

export type ToolRisk = 'read' | 'write_irreversible';

export interface HarnessTool<TInput = unknown> {
  name: string;
  risk: ToolRisk;
  execute: (input: TInput, ctx: ExecutionContext) => Promise<string>;
}

export interface ToolCallSpec {
  id: string;
  name: string;
  args: unknown;
}

export interface ExecutionContext {
  traceId: string;
  tenantId: string;
  signal: AbortSignal;
}

export interface HarnessResult {
  status: 'completed' | 'awaiting_approval' | 'aborted_budget' | 'aborted_loop';
  output?: string;
  checkpointId?: string;
  stepsUsed: number;
  totalTokens: number;
}

export interface HarnessOptions {
  maxSteps: number;
  maxTotalTokens: number;
  maxToolOutputChars: number;
  maxConsecutiveRepeats: number;
  toolTimeoutMs: number;
  tools: Map<string, HarnessTool>;
  callModel: (
    messages: Array<{ role: string; content: string }>,
    signal: AbortSignal
  ) => Promise<{
    tokensUsed: number;
    finalAnswer?: string;
    toolCalls?: ToolCallSpec[];
  }>;
  verifyFinalAnswer: (answer: string) => { ok: true } | { ok: false; reason: string };
  saveCheckpoint: (payload: unknown) => Promise<string>;
}

/** 键顺序无关的规范化序列化，防止 {a:1,b:2} 与 {b:2,a:1} 绕过死循环指纹检测 */
function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`).join(',')}}`;
}

function fingerprintBatch(calls: ToolCallSpec[]): string {
  const sig = calls
    .map((c) => `${c.name}:${canonicalStringify(c.args ?? {})}`)
    .sort()
    .join('|');
  return crypto.createHash('sha256').update(sig).digest('hex').slice(0, 16);
}

function truncateOutput(raw: string, maxChars: number): string {
  if (raw.length <= maxChars) return raw;
  return `${raw.slice(0, maxChars)}\n...[TRUNCATED: 请缩小查询过滤条件]`;
}

export async function runBoundedAgent(
  userPrompt: string,
  ctx: ExecutionContext,
  opts: HarnessOptions
): Promise<HarnessResult> {
  const messages: Array<{ role: string; content: string }> = [
    { role: 'user', content: userPrompt },
  ];

  let totalTokens = 0;
  let lastFingerprint = '';
  let repeatCount = 0;

  for (let step = 1; step <= opts.maxSteps; step++) {
    if (totalTokens >= opts.maxTotalTokens) {
      return { status: 'aborted_budget', stepsUsed: step - 1, totalTokens };
    }

    const turn = await opts.callModel(messages, ctx.signal);
    totalTokens += turn.tokensUsed;

    const batch = turn.toolCalls ?? [];

    // 1. 模型给出最终答案时，不直接信任，先过确定性硬门禁
    if (turn.finalAnswer && batch.length === 0) {
      const check = opts.verifyFinalAnswer(turn.finalAnswer);
      if (check.ok) {
        return {
          status: 'completed',
          output: turn.finalAnswer,
          stepsUsed: step,
          totalTokens,
        };
      }
      messages.push({ role: 'assistant', content: turn.finalAnswer });
      messages.push({
        role: 'user',
        content: `[VERIFY_FAILED] 输出未通过硬性校验：${check.reason}。请修正后重新输出。`,
      });
      continue;
    }

    if (batch.length === 0) continue;

    // 2. 死循环检测：对整批工具调用计算键顺序无关指纹
    const fp = fingerprintBatch(batch);
    repeatCount = fp === lastFingerprint ? repeatCount + 1 : 1;
    lastFingerprint = fp;
    if (repeatCount >= opts.maxConsecutiveRepeats) {
      return { status: 'aborted_loop', stepsUsed: step, totalTokens };
    }

    // 3. 只要批次中任意一个工具涉及不可逆写操作，整体拦截并落库 Checkpoint 等待人工审批
    const hasIrreversibleWrite = batch.some(
      (call) => opts.tools.get(call.name)?.risk === 'write_irreversible'
    );
    if (hasIrreversibleWrite) {
      const checkpointId = await opts.saveCheckpoint({
        traceId: ctx.traceId,
        tenantId: ctx.tenantId,
        step,
        messages,
        pendingToolCalls: batch,
      });
      return {
        status: 'awaiting_approval',
        checkpointId,
        stepsUsed: step,
        totalTokens,
      };
    }

    // 4. 只读工具并行执行 + 单工具独立超时熔断 + 输出硬截断
    const results = await Promise.all(
      batch.map(async (call) => {
        const tool = opts.tools.get(call.name);
        if (!tool) {
          return `[TOOL_ERROR:${call.id}] 未知工具 ${call.name}，仅允许调用当前已授权工具。`;
        }
        const toolSignal = AbortSignal.any([
          ctx.signal,
          AbortSignal.timeout(opts.toolTimeoutMs),
        ]);
        try {
          const rawOutput = await tool.execute(call.args, { ...ctx, signal: toolSignal });
          return `[TOOL_RESULT:${tool.name}:${call.id}]\n${truncateOutput(rawOutput, opts.maxToolOutputChars)}`;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return `[TOOL_ERROR:${tool.name}:${call.id}] 调用失败或超时：${msg}。请调整参数或换用其他手段。`;
        }
      })
    );

    messages.push({ role: 'user', content: results.join('\n\n') });
  }

  return { status: 'aborted_budget', stepsUsed: opts.maxSteps, totalTokens };
}
```

这段不到 180 行的骨架已经能挡掉生产环境 80% 以上的典型事故：

- **预算兜底**：`maxSteps` 与 `maxTotalTokens` 双闸门保证任意异常流量都不会把账单打穿；
- **死循环熔断**：基于键顺序无关的 Canonical JSON 对整批工具调用计算指纹，防止参数键重排绕过检测；
- **批级审批与状态解耦**：只要并发批次里含任意不可逆写操作，Harness 直接整体拦截并落库 `Checkpoint` 中断循环，避免部分执行写副作用，等审批通过后凭 `checkpointId` 恢复；
- **并行只读与超时隔离**：只读工具通过 `Promise.all` 并行执行，并用 `AbortSignal.any` 叠加单工具独立超时与硬截断，配合 `verifyFinalAnswer` 把概率输出收敛为确定性交付。

## 五、离线评测要测整个 Harness，而不是裸测模型

很多团队做模型选型时，只把题库丢给裸 API 跑一遍准确率，上线后却发现高分模型在真实系统里反而不稳定。原因很简单：**线上跑的是 `Model + Harness` 的联合系统，而不是孤立的模型。**

2026 年更靠谱的工程评测实践包含三个层次：

1. **轨迹级评测（Trajectory Eval）**：不只看最终回复对不对，同时断言工具调用次数、是否触发非法工具、平均步数与单次任务成本。很多时候两个方案答对率都是 88%，但一个平均 3 步花 ¥0.04，另一个绕了 9 步花 ¥0.28。
2. **消融回归（Ablation Regression）**：每当你在 Harness 里新增一条系统指令、加一个工具或换一套新模型，固定用 50~100 条真实线上 Bad Case 跑一遍对照，用数据证明改动确实提升了通过率或降低了延迟，而不是凭体感叠加复杂度。
3. **沙箱逃逸与对抗用例**：针对外部不可信数据（工单正文、网页抓取内容、用户上传 PDF），在回归集里固定放入间接提示词注入用例，验证 Harness 的权限网关与工具白名单能否在模型被诱导时依然守住红线。

## 总结：把不可控交给模型，把确定性留给工程

进入 2027 年，AI 应用工程师的核心竞争力正在从“调出一句神奇 Prompt”转向**系统控制面设计**。模型越强，意味着你可以删掉越多花哨的微调脚手架，把精力集中在真正长期值钱的事情上：清晰的意图级工具面、严谨的上下文预算（详见下一篇 [Context Engineering 实战](/2026/12/28/context-engineering-budget-memory-caching/)）、硬门禁验证、最小权限审批与可回放的运行轨迹。

当你把 Harness 建稳了，换基座模型就不再是一场提心吊胆的赌博，而是一次顺滑的发动机升级。
