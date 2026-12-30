---
title: "MCP 协议实战：如何给 AI Agent 设计一套好用的后端工具接口"
description: "面向生产环境的 MCP Server 后端工具接口设计指南，基于 Node.js 与 TypeScript 拆解为何不能把 REST API 1:1 包装为 MCP Tool，涵盖 Zod Schema 防跑偏约束、分页截断、可恢复错误指令、租户鉴权与幂等限流，以及 stdio 日志隔离与可观测性实践。"
date: "2026-12-24T10:00:00.000Z"
updated: "2026-12-24T10:00:00.000Z"
permalink: "2026/12/24/mcp-server-backend-tool-design"
category: "工具与检索评测"
tags: ["MCP协议", "AI Agent", "TypeScript"]
featured: true
pinned: false
badge: "L3 工具契约"
words: "4.1k"
readingTime: 8
keySummary:
  - "禁止将 REST API 1:1 机械映射成 MCP Tool：应按模型意图聚合工具，收窄 Zod 输入 Schema 并明确输出 UTF-8 字节截断上限。"
  - "报错信息是给模型看的恢复指令：返回可操作错误码与下一步修正建议，而非抛出笼统的 500 堆栈。"
  - "在应用层强制租户鉴权与写操作幂等锁（超时场景刻意保留锁防止重复副作用），严禁信任模型传入的租户 ID。"
  - "stdio 传输模式下所有结构化日志必须严格写入 stderr（fd 2），杜绝污染 JSON-RPC 通信协议帧。"
---

把内部业务接入 AI Agent 时，最省事的起步方式往往是用脚本把 OpenAPI 文档直接映射成 MCP Tool。Demo 跑通很快，但一进真实流量就会暴露一连串问题：模型在几十个相似工具里频繁选错，两轮查询吐出的原始 JSON 就塞满上下文，上游报错后反复原地重试，甚至在多步推理里误触发不可逆写操作。

MCP（Model Context Protocol）统一了 Agent Host 与外部能力的通信协议，却不会替你做好接口抽象。REST API 的调用方是确定性的业务代码，而 MCP Tool 的调用方是依赖自然语言描述做推理的大模型。调用方变了，后端接口的粒度、校验、报错与安全边界都必须重新设计。

## 一、为什么不能把 REST API 1:1 包成 MCP Tool

把现有微服务接口原样透传给模型，等于把内部库表结构直接丢进推理窗口。生产级 MCP Server 不应只是薄代理，而是面向 Agent 的领域网关（Backend for Agent），在客户端与下游服务之间承担意图聚合、契约收口与安全隔离。

<figure class="ed-diagram" role="img" aria-label="生产级 MCP Server 架构图：Agent Host 通过 MCP Client 以 JSON-RPC 2.0 调用 MCP Server，经过 Schema 校验、鉴权限流、领域适配与结构化日志后访问核心业务服务、Redis 与数据库">
  <svg viewBox="0 0 840 326" width="100%" xmlns="http://www.w3.org/2000/svg" style="max-width:840px;height:auto;display:block;margin:0 auto;">
    <defs>
      <marker id="ed-arrow-mcp" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">
        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--ed-text-muted, #76808a)"/>
      </marker>
      <marker id="ed-arrow-accent" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">
        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--ed-accent, #234e70)"/>
      </marker>
    </defs>
    <!-- Connectors Stage 1 -> Stage 2 -> Stage 3 -->
    <path d="M 134 163 L 163 163" fill="none" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.6" marker-end="url(#ed-arrow-mcp)"/>
    <path d="M 284 163 L 365 163" fill="none" stroke="var(--ed-accent, #234e70)" stroke-width="1.6" marker-end="url(#ed-arrow-accent)"/>
    <text x="326" y="151" text-anchor="middle" font-size="10.5" font-weight="500" fill="var(--ed-accent, #234e70)">JSON-RPC 2.0</text>
    <text x="326" y="180" text-anchor="middle" font-size="10.5" fill="var(--ed-text-muted, #76808a)">tools/call</text>
    <!-- Connectors Stage 3 -> Stage 4 -->
    <path d="M 608 163 C 638 163, 638 93, 667 93" fill="none" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.5" marker-end="url(#ed-arrow-mcp)"/>
    <path d="M 608 163 L 667 163" fill="none" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.5" marker-end="url(#ed-arrow-mcp)"/>
    <path d="M 608 163 C 638 163, 638 233, 667 233" fill="none" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.5" marker-end="url(#ed-arrow-mcp)"/>
    <!-- Stage 1: Agent Host -->
    <rect x="16" y="115" width="118" height="96" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="75" y="147" text-anchor="middle" font-size="13" font-weight="600" fill="var(--ed-text, #1f2328)">Agent Host</text>
    <text x="75" y="169" text-anchor="middle" font-size="11" fill="var(--ed-text-secondary, #57606a)">LLM 规划与调用</text>
    <text x="75" y="187" text-anchor="middle" font-size="11" fill="var(--ed-text-secondary, #57606a)">确认与预算控制</text>
    <!-- Stage 2: MCP Client -->
    <rect x="166" y="115" width="118" height="96" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="225" y="147" text-anchor="middle" font-size="13" font-weight="600" fill="var(--ed-text, #1f2328)">MCP Client</text>
    <text x="225" y="169" text-anchor="middle" font-size="11" fill="var(--ed-text-secondary, #57606a)">会话与工具发现</text>
    <text x="225" y="187" text-anchor="middle" font-size="11" fill="var(--ed-text-secondary, #57606a)">stdio / HTTP</text>
    <!-- Stage 3: MCP Server -->
    <rect x="368" y="18" width="240" height="290" rx="10" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-accent, #234e70)" stroke-width="1.4"/>
    <text x="488" y="42" text-anchor="middle" font-size="13.5" font-weight="600" fill="var(--ed-accent, #234e70)">MCP Server</text>
    <line x1="384" y1="53" x2="592" y2="53" stroke="var(--ed-border, #e5e3dc)" stroke-width="1"/>
    <!-- Module 1 -->
    <rect x="384" y="64" width="208" height="46" rx="6" fill="var(--ed-surface-subtle, #f1efe9)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.1"/>
    <text x="488" y="83" text-anchor="middle" font-size="12" font-weight="600" fill="var(--ed-text, #1f2328)">Schema Validation</text>
    <text x="488" y="100" text-anchor="middle" font-size="10.5" fill="var(--ed-text-secondary, #57606a)">Zod 校验 · 枚举收窄 · 截断</text>
    <line x1="488" y1="110" x2="488" y2="121" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.4" marker-end="url(#ed-arrow-mcp)"/>
    <!-- Module 2 -->
    <rect x="384" y="124" width="208" height="46" rx="6" fill="var(--ed-accent-soft, rgba(35,78,112,0.08))" stroke="var(--ed-accent, #234e70)" stroke-width="1.1"/>
    <text x="488" y="143" text-anchor="middle" font-size="12" font-weight="600" fill="var(--ed-accent, #234e70)">Auth &amp; Rate Limit</text>
    <text x="488" y="160" text-anchor="middle" font-size="10.5" fill="var(--ed-text-secondary, #57606a)">租户鉴权 · 写确认 · 幂等限流</text>
    <line x1="488" y1="170" x2="488" y2="181" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.4" marker-end="url(#ed-arrow-mcp)"/>
    <!-- Module 3 -->
    <rect x="384" y="184" width="208" height="46" rx="6" fill="var(--ed-surface-subtle, #f1efe9)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.1"/>
    <text x="488" y="203" text-anchor="middle" font-size="12" font-weight="600" fill="var(--ed-text, #1f2328)">Domain Adapters</text>
    <text x="488" y="220" text-anchor="middle" font-size="10.5" fill="var(--ed-text-secondary, #57606a)">意图聚合 · 超时 · 可恢复报错</text>
    <line x1="488" y1="230" x2="488" y2="241" stroke="var(--ed-text-muted, #76808a)" stroke-width="1.3" stroke-dasharray="3 2" marker-end="url(#ed-arrow-mcp)"/>
    <!-- Module 4 -->
    <rect x="384" y="244" width="208" height="46" rx="6" fill="var(--ed-surface-subtle, #f1efe9)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.1" stroke-dasharray="4 3"/>
    <text x="488" y="263" text-anchor="middle" font-size="12" font-weight="600" fill="var(--ed-text, #1f2328)">Structured Logging</text>
    <text x="488" y="280" text-anchor="middle" font-size="10.5" fill="var(--ed-text-secondary, #57606a)">stderr 日志 · 耗时与错误指标</text>
    <!-- Stage 4: Backend Services -->
    <text x="747" y="48" text-anchor="middle" font-size="12" font-weight="600" fill="var(--ed-text-muted, #76808a)">Backend Services</text>
    <rect x="670" y="66" width="154" height="54" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="747" y="89" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--ed-text, #1f2328)">核心业务服务</text>
    <text x="747" y="108" text-anchor="middle" font-size="10.5" fill="var(--ed-text-secondary, #57606a)">订单 / 账务 / CRM</text>
    <rect x="670" y="136" width="154" height="54" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="747" y="159" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--ed-text, #1f2328)">幂等与限流存储</text>
    <text x="747" y="178" text-anchor="middle" font-size="10.5" fill="var(--ed-text-secondary, #57606a)">Redis 锁 / 计数窗口</text>
    <rect x="670" y="206" width="154" height="54" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="747" y="229" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--ed-text, #1f2328)">只读数据与检索</text>
    <text x="747" y="248" text-anchor="middle" font-size="10.5" fill="var(--ed-text-secondary, #57606a)">PostgreSQL / ES</text>
  </svg>
</figure>

### 1.1 意图导向与资源导向的粒度差异

REST API 按“资源”拆分订单、支付、物流、售后，适合逻辑固定的前端编排。但若让 Agent 自己串联四次单实体查询去排查一笔异常订单，至少产生四轮推理往返与多次参数传递，延迟和出错概率成倍放大。

面向 Agent 的只读工具应按高频业务“意图”聚合：将上述四步封装为 `diagnose_order_fulfillment`，在服务端用 `Promise.allSettled` 并行拉取并整理异常时间线，模型一轮调用即可拿到决策依据。反过来，涉及资金或状态的写工具必须保持单一明确职责，切忌把“检查状态并顺手退款”揉成一个大接口，否则权限与人工确认边界都会失控。

### 1.2 上下文 Token 预算与工具选择退化

`tools/list` 返回的全部工具名、描述与 JSON Schema 都会进入每轮 Prompt。若把 80 个 CRUD 接口全塞进一个 Server，光元数据就占去上万 Token，且相似命名会直接稀释模型的工具选择准确率。工程上应按角色与工作流拆分 Server——例如客服排查只挂载售后只读工具集，运维值班单独挂载诊断工具集，将单会话工具数控制在 8～15 个，既省预算又天然收窄最小权限面。

| 设计维度 | 传统 REST API | 生产级 MCP Tool |
| :--- | :--- | :--- |
| **调用方特征** | 确定性业务代码，按固定文档集成 | 概率推理的 LLM，靠描述现场选工具 |
| **接口粒度** | 资源导向，强调正交 CRUD 复用 | 意图导向，只读按任务聚合，写操作职责单一 |
| **Schema 定位** | 契约校验为主，说明字段往往简略 | 直接进入上下文的“操作手册” |
| **返回体策略** | 返回完整实体，由调用方裁剪 | 强制字段投影、游标分页与硬字节截断 |
| **错误处理** | HTTP 状态码配错误码，供人工排查 | 用 `isError: true` 返回模型可执行指令 |
| **写操作安全** | 依赖网关鉴权与前端弹窗确认 | 服务端绑定会话身份、写确认、幂等限流 |

## 二、工具 Schema 设计防跑偏指南

在 MCP 中，参数 Schema 既是喂给模型的调用约束，也是服务端的运行时校验防线。使用 Node.js / TypeScript 配合 `@modelcontextprotocol/sdk` 与 `zod`，可以把声明与校验收口到同一份代码里。

### 2.1 收窄输入空间，把 `.describe()` 当作调用手册

模型填错参数，多数是因为接口留了过多自由发挥空间，设计 Schema 应守住五点：

- **枚举替代自由字符串**：状态字段用 `z.enum([...])` 锁死取值，避免模型混传 `"已完成"`、`"PAID"` 或自造词。
- **数值与数组设硬边界**：分页 `limit` 限制 `.min(1).max(20)`，批量 ID 数组设 `.max(20)`，日期用正则限定 `YYYY-MM-DD`。
- **保持扁平结构**：尽量用一层标量字段替代复杂的 `z.union` 或多层嵌套对象，扁平 Schema 在各类模型的结构化采样中稳定得多。
- **字段命名带业务语义**：用 `order_no`、`refund_reason_code` 替代含糊的 `id` 或 `type`。
- **`.describe()` 写清格式与前置依赖**：标明默认值、游标来源，并在工具描述里写清“未知单号时先调用 `search_orders`”。

### 2.2 字段投影、游标分页与输出硬截断

不要直接 `JSON.stringify` ORM 实体。工具层必须做字段投影，只保留推理需要的最小字段；列表接口统一走游标分页，并在出口按 UTF-8 字节数设置硬上限（如 12KB），触发截断时明确提示模型缩小范围。

```typescript
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const MAX_RESPONSE_BYTES = 12 * 1024;

const SearchOrdersInput = {
  status: z
    .enum(["pending_payment", "paid", "shipped", "refund_requested"])
    .optional()
    .describe("订单状态过滤；不传则返回全部状态"),
  created_after: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式必须为 YYYY-MM-DD")
    .optional()
    .describe("起始创建日期（UTC），例如 2026-12-01"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(20)
    .default(10)
    .describe("单页条数，范围 1~20，默认 10"),
  cursor: z
    .string()
    .max(128)
    .optional()
    .describe("分页游标，从上次响应的 next_cursor 原样传入"),
};

function buildTruncatedResponse<T>(
  items: T[],
  nextCursor: string | null,
  maxBytes = MAX_RESPONSE_BYTES
) {
  const kept: T[] = [];
  let truncated = false;

  for (const item of items) {
    const candidate = JSON.stringify({
      items: [...kept, item],
      next_cursor: nextCursor,
    });
    if (Buffer.byteLength(candidate, "utf8") > maxBytes) {
      truncated = true;
      break;
    }
    kept.push(item);
  }

  return {
    items: kept,
    returned_count: kept.length,
    truncated,
    has_more: truncated || nextCursor !== null,
    next_cursor: truncated ? null : nextCursor,
    hint: truncated
      ? "响应超限已截断，请缩小 created_after 范围或减小 limit。"
      : undefined,
  };
}

export function registerOrderTools(server: McpServer, orderRepo: OrderRepository) {
  server.registerTool(
    "search_orders",
    {
      title: "按条件检索订单摘要",
      description:
        "分页查询当前租户的订单摘要（仅含单号、状态、金额与时间）。" +
        "若需排查履约异常，请先获取 order_no 再调用 diagnose_order_fulfillment。",
      inputSchema: SearchOrdersInput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args, extra) => {
      if (args.created_after && new Date(args.created_after).getTime() > Date.now()) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                code: "INVALID_DATE_RANGE",
                retryable: true,
                message: "created_after 不能晚于当前日期。",
                next_action: "请将 created_after 调整为不晚于今天的日期后重试。",
              }),
            },
          ],
        };
      }

      const tenantId = resolveTenantFromSession(extra.sessionId);
      const { rows, nextCursor } = await orderRepo.searchSummary({
        tenantId,
        status: args.status,
        createdAfter: args.created_after,
        limit: args.limit,
        cursor: args.cursor,
      });

      const payload = buildTruncatedResponse(rows, nextCursor);
      return {
        content: [{ type: "text", text: JSON.stringify(payload) }],
      };
    }
  );
}
```

细节上，列表检索命中 0 条属于正常结果，应返回空数组而非 `isError: true`；只有参数违背约束、游标失效或强依赖主键查无记录时，才应返回错误状态。截断守卫里使用 `Buffer.byteLength` 而非 `string.length`，是因为中文在 UTF-8 下占 3 字节，按字节计量更能准确守住上下文预算，同时显式返回 `returned_count` 与 `has_more` 也能避免模型误把截断结果当成全量数据。

## 三、错误设计：把报错写成“给模型看的下一步指令”

给前端返回 `400 Bad Request` 和 `"invalid parameter"`，开发看日志就能修；但直接抛给 Agent，模型缺少修正依据，往往原地重复传错参数，或直接编造结论。

### 3.1 分清协议层错误与 `isError: true`

MCP 将故障分为两层：JSON-RPC 协议错误用于工具不存在、帧格式损坏、连接中断等基础设施故障；业务执行失败则应返回正常的 `CallToolResult`，并在顶层标记 `isError: true`。

很多 Host 遇到未捕获协议异常会判定 Server 故障并中止会话，而收到 `isError: true` 时会把错误内容喂回模型上下文。把参数越界、单号缺失、状态冲突收敛到 `isError: true`，并以紧凑 JSON 字符串放在 `content` 文本块里返回，既能兼容所有主流客户端，又能让模型在同一轮推理内自我纠偏。

### 3.2 区分可恢复错误与不可恢复错误

结构化错误应固定包含 `code`、`retryable`、`message` 和 `next_action` 四个字段，明确划清两类语义：

- **可恢复错误（`retryable: true`）**：改参数或补前序查询即可自愈，例如时间跨度超限、游标过期、精确单号未命中但可改用模糊搜索，`next_action` 必须指明具体改法或替代工具名。
- **不可恢复错误（`retryable: false`）**：越权访问、超出退单期、下游熔断，`next_action` 应明确阻断重试，指导模型向用户说明原因或转人工处理。

```json
{
  "recoverable_error": {
    "code": "INVALID_DATE_RANGE",
    "retryable": true,
    "message": "查询跨度为 120 天，超过单次最大允许的 30 天上限。",
    "next_action": "请按不超过 30 天的窗口分段调用 search_orders。"
  },
  "non_recoverable_error": {
    "code": "REFUND_WINDOW_EXPIRED",
    "retryable": false,
    "message": "订单 ORD-20261201-8842 已签收超过 15 天，禁止自动退款。",
    "next_action": "请勿重试，直接告知用户超期原因并引导创建售后工单。"
  }
}
```

错误出口必须脱敏，绝不透传堆栈、SQL 语句或上游 500 HTML 页面，既防信息泄露，也省上下文预算。

## 四、生产防线：鉴权隔离、读写分级与幂等限流

带写操作和多租户隔离的 MCP Server，安全底线必须由服务端代码强制执行，绝不能寄希望于 Prompt 里的口头提醒。

### 4.1 身份不信任模型入参，写操作分级确认

**服务端绑定身份**：绝不要让模型在工具参数里传入 `tenant_id` 或 `user_id`。一旦上下文混入外部工单里的提示词注入，模型就可能篡改租户参数越权查数。身份主体（Principal）与 Scope 必须从传输会话解析——Streamable HTTP 校验 OAuth 2.1 Bearer Token，本地 stdio 绑定启动凭据，查询条件由服务端强行注入 `principal.tenantId`。

**读写分级与两阶段确认**：注册工具时如实声明 `annotations`（`readOnlyHint`、`destructiveHint`、`idempotentHint`），供 Host 触发人工授权弹窗。对退款、删库、改配置等高危写操作，服务端应进一步采用两阶段设计：第一步调用 `preview_refund` 返回影响金额、目标账户以及一个 5 分钟有效的 HMAC 签名 `confirm_token`；第二步 `commit_refund` 不仅校验签名与过期时间，还要核对当前 `principal.actorId` 与 `order_no` 完全一致，防止令牌被张冠李戴。

### 4.2 幂等键、滑动窗口限流与超时联动

Agent 在超时重试或规划回退时极易重复调用写工具。所有写操作应要求携带 `idempotency_key`，在 Redis 按 `(tenant_id, tool_name, idempotency_key)` 加锁并缓存结果，同时将该键透传给下游核心服务。再叠加租户加工具维度的滑动窗口限流，并用 `AbortSignal.any` 联动客户端取消与服务端硬超时，防止失控会话打垮连接池。

```typescript
import { randomUUID } from "node:crypto";
import pino from "pino";

// stdio 模式下日志强制写入 fd 2 (stderr)，禁止污染 stdout
const logger = pino({ level: process.env.LOG_LEVEL ?? "info" }, pino.destination(2));

interface Principal {
  tenantId: string;
  actorId: string;
  scopes: string[];
}

interface GuardOptions {
  toolName: string;
  requiredScope: string;
  isWrite: boolean;
  timeoutMs?: number;
}

interface ToolErrorPayload {
  code: string;
  retryable: boolean;
  message: string;
  next_action: string;
}

function buildErrorResult(
  traceId: string,
  toolName: string,
  startMs: number,
  metrics: ToolMetricsRecorder,
  err: ToolErrorPayload
) {
  const text = JSON.stringify({ trace_id: traceId, ...err });
  metrics.record(toolName, Date.now() - startMs, Buffer.byteLength(text, "utf8"), err.code);
  return {
    isError: true,
    content: [{ type: "text" as const, text }],
  };
}

export function withProductionGuards<TArgs extends { idempotency_key?: string }>(
  opts: GuardOptions,
  deps: {
    auth: SessionAuthResolver;
    rateLimiter: SlidingWindowLimiter;
    idempotency: IdempotencyStore;
    metrics: ToolMetricsRecorder;
  },
  handler: (
    args: TArgs,
    ctx: { principal: Principal; signal: AbortSignal; traceId: string }
  ) => Promise<string>
) {
  return async (args: TArgs, extra: { sessionId?: string; signal: AbortSignal }) => {
    const startMs = Date.now();
    const traceId = randomUUID();

    // 1. 从会话解析身份与权限，不信任模型入参
    const principal = await deps.auth.resolve(extra.sessionId);
    if (!principal || !principal.scopes.includes(opts.requiredScope)) {
      return buildErrorResult(traceId, opts.toolName, startMs, deps.metrics, {
        code: "FORBIDDEN_SCOPE",
        retryable: false,
        message: `当前会话缺少 ${opts.requiredScope} 权限。`,
        next_action: "请停止重试，告知用户联系管理员授权。",
      });
    }

    // 2. 租户 + 工具维度滑动窗口限流
    const allowed = await deps.rateLimiter.consume(`${principal.tenantId}:${opts.toolName}`);
    if (!allowed) {
      return buildErrorResult(traceId, opts.toolName, startMs, deps.metrics, {
        code: "RATE_LIMITED",
        retryable: true,
        message: "当前窗口内调用频次已达上限。",
        next_action: "请先汇总已有结果，稍后再发起必要调用。",
      });
    }

    // 3. 写工具强制幂等键与防并发锁
    let idemKey: string | null = null;
    if (opts.isWrite) {
      if (!args.idempotency_key) {
        return buildErrorResult(traceId, opts.toolName, startMs, deps.metrics, {
          code: "MISSING_IDEMPOTENCY_KEY",
          retryable: true,
          message: "写操作缺少必填的 idempotency_key。",
          next_action: "请基于业务单号与操作类型生成稳定幂等键后重试。",
        });
      }
      idemKey = `mcp:idem:${principal.tenantId}:${opts.toolName}:${args.idempotency_key}`;
      const state = await deps.idempotency.acquireOrGet(idemKey, 300);
      if (state.status === "completed") {
        return { content: [{ type: "text" as const, text: state.payload }] };
      }
      if (state.status === "in_progress") {
        return buildErrorResult(traceId, opts.toolName, startMs, deps.metrics, {
          code: "IDEMPOTENCY_CONFLICT",
          retryable: true,
          message: "相同幂等键的请求正在执行中。",
          next_action: "请勿并发重放，稍后调用只读工具核对状态。",
        });
      }
    }

    // 4. 联动客户端取消与服务端超时
    const signal = AbortSignal.any([
      extra.signal,
      AbortSignal.timeout(opts.timeoutMs ?? 8000),
    ]);

    try {
      const payload = await handler(args, { principal, signal, traceId });
      if (idemKey) {
        await deps.idempotency.markCompleted(idemKey, payload, 86400);
      }

      const durationMs = Date.now() - startMs;
      const responseBytes = Buffer.byteLength(payload, "utf8");
      logger.info({
        trace_id: traceId,
        tool: opts.toolName,
        tenant_id: principal.tenantId,
        duration_ms: durationMs,
        response_bytes: responseBytes,
        is_error: false,
      });
      deps.metrics.record(opts.toolName, durationMs, responseBytes, "ok");

      return { content: [{ type: "text" as const, text: payload }] };
    } catch (err) {
      const isTimeout = err instanceof Error && err.name === "TimeoutError";
      // 超时不立即释放本地锁，交由短 TTL 与下游幂等键防重放
      if (idemKey && !isTimeout) {
        await deps.idempotency.release(idemKey);
      }

      logger.error({
        trace_id: traceId,
        tool: opts.toolName,
        tenant_id: principal.tenantId,
        duration_ms: Date.now() - startMs,
        err_name: err instanceof Error ? err.name : "UnknownError",
      });

      return buildErrorResult(traceId, opts.toolName, startMs, deps.metrics, {
        code: isTimeout ? "UPSTREAM_TIMEOUT" : "UPSTREAM_UNAVAILABLE",
        retryable: isTimeout,
        message: isTimeout ? "下游响应超时，变更状态未确认。" : "下游服务暂时不可用。",
        next_action: isTimeout
          ? "若是写操作，请先查只读状态，切勿换新幂等键重放。"
          : "请停止重试并向用户反馈服务异常。",
      });
    }
  };
}
```

注意上述捕获分支里的一个关键取舍：遇到 `TimeoutError` 时并没有立刻删除本地幂等锁。因为下游超时并不意味着业务一定未提交，保留短 TTL 锁窗口并明确引导模型先查只读状态，才能把超时期并发重放造成的重复出款或重复建单风险压到最低。

## 五、可观测性与调试：管住日志，看清每一次 Tool Call

MCP Server 上线后的排障效率，取决于日志通道是否干净以及能否按工具维度看见模型的真实调用模式。

### 5.1 stdio 模式铁律：绝不向 `stdout` 打印任何日志

本地或 Sidecar 场景下，MCP 最常用 `stdio` 传输，通过 `stdin`/`stdout` 交换换行分隔的 JSON-RPC 2.0 帧。`stdout` 是纯粹的协议通道——哪怕业务代码留了一句 `console.log`，或第三方驱动在启动阶段往标准输出打了一条加载提示，都会立刻破坏消息帧并导致 Host 静默断连。

工程上需要三条硬约束：第一，日志库（如 `pino`）显式绑定 `fd 2`（`stderr`），无外部库时只用 `console.error` 输出单行 JSON；第二，ESLint 开启 `no-console` 并在入口最顶部将 `console.log` 重定向到 `console.error`，同时为 `dotenv` 等常见依赖开启静默模式，防止第三方库悄悄写坏标准输出；第三，切换为远程 Streamable HTTP 部署后，协议流量改走 HTTP 响应体，才恢复常规容器标准输出采集。

### 5.2 核心指标监控与回归调试闭环

由于业务报错都经 `isError: true` 返回，仅看 HTTP 200 毫无意义。线上监控应按 `tool_name` 与 `trace_id` 聚合四类核心指标：

- **Tool Call P95 耗时与超时率**：定位拖慢 Agent 推理链的慢聚合接口。
- **`isError` 错误码分布**：若参数校验错误占比持续高于 5%，往往意味着 Schema 的 `.describe()` 或枚举设计不清，应优先修订工具说明。
- **响应字节数 P95 与截断率**：及时发现下游字段膨胀，避免悄悄挤爆上下文窗口。
- **单会话调用频次与限流触发率**：捕获陷入死循环探查的异常会话。

联调阶段先用官方 MCP Inspector 核对 Schema、边界校验与错误文案；上线前沉淀固定回归集，覆盖多步查询、缺参自愈、越权拒绝与写操作重放四类路径。

归根结底，写生产级 MCP Server 是把“给人看的接口文档”升级为“给模型用的可执行契约”：把粒度收拢到业务意图，把安全锁死在 Schema、鉴权和幂等里，再用干净的日志与指标闭环迭代，后端工具才能稳定承接真实业务流量。
