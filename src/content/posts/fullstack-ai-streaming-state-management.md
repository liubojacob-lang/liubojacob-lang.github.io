---
title: "从零到上线：一个全栈 AI 应用的流式输出与前后端状态管理实践"
description: "生产级全栈 AI 流式应用工程实践：拆解 fetch + ReadableStream 选型与 Nginx 代理缓冲排障，设计结构化 SSE 事件协议与类型安全状态机，解决 Markdown 分块防抖与吸底滚动博弈，并落地 AbortController 取消穿透、TTFT 超时分级与部分结果落库。"
date: "2026-12-22T10:00:00.000Z"
updated: "2026-12-22T10:00:00.000Z"
permalink: "2026/12/22/fullstack-ai-streaming-state-management"
category: "流式交付与实践"
tags: ["流式交互", "TypeScript", "LLM"]
featured: true
pinned: false
badge: "L5 流式交付"
words: "4.1k"
readingTime: 8
keySummary:
  - "使用 fetch + ReadableStream 承载 POST SSE（而非 EventSource），并关闭 Nginx/压缩中间件缓冲（X-Accel-Buffering: no）消除攒包。"
  - "在 BFF 层做协议防腐并定时发送心跳注释帧，前端以显式有限状态机与 turnId 校验彻底杜绝多会话串台。"
  - "用 TextDecoder({ stream: true }) 防多字节中文截断，结合 rAF 合批与 Markdown 块级渲染消除高频重排闪烁。"
  - "将前端 AbortController 取消信号穿透至上游模型请求，并在 finally 块使用独立超时信号安全落库部分生成内容。"
---

调通大模型流式接口只需要十几行代码，但把流式 AI 应用真正送上生产环境，往往会在看似琐碎的工程细节里接连翻车：本地开发时逐字输出很顺滑，一上预发就卡顿十几秒再一次性吐出整段文本；回答超过两千字后页面掉帧、代码块闪烁，用户往上回看时滚动条还被反复拽回底部；更隐蔽的是，用户点下“停止生成”后界面静了下来，后端与上游模型却仍在悄悄吐字扣费。

这些问题很难靠现成的聊天 UI 组件绕过去，它们横跨传输层、事件契约、浏览器渲染管线和服务端生命周期管理。下文结合一个支持多轮对话、工具调用与引用溯源的生产级 AI Web 应用，拆解从零到上线最核心的四道工程关卡，并给出一套可直接落地的验收标准。

## 一、传输层选型：为什么是 fetch + SSE，以及上线必踩的代理缓冲坑

### 1.1 为什么放弃 EventSource 和 WebSocket

回到业务形态看，绝大多数文本问答与 Agent 工作流属于“单次重请求 + 单向增量响应”：前端需要提交多轮历史、检索条件、模型参数甚至附件 ID，随后持续接收服务端推送的增量事件。

浏览器原生 `EventSource` 只支持 `GET` 且不能自定义 `Authorization` 请求头：上下文塞进 URL 很快撞上长度上限，把令牌放进查询参数又会直接泄露到 Nginx 访问日志里；同时它内置了激进的自动重连，后端因限流主动断连时极易触发重复提问。`WebSocket` 适合语音对讲、多人协同画布这类高频双向通信，但为普通问答引入长连接网关，意味着额外承担鉴权续期、粘性会话和企业代理拦截排查成本。相比之下，`fetch` + `ReadableStream` 承载 POST SSE 既能复用标准 JSON 请求体、鉴权头与 HTTP/2 多路复用（规避 HTTP/1.1 同域名六连接阻塞），又能绑定 `AbortController` 精确掌控取消与重试。

| 传输方案 | 请求体与鉴权头 | 状态与中断控制 | 网关与运维成本 | 工程选型判断 |
| --- | --- | --- | --- | --- |
| **fetch + ReadableStream（POST SSE）** | 支持任意 JSON Body 与自定义 Header | `AbortController` 精确取消，重连完全可控 | HTTP/2 穿透友好，仅需关闭反代缓冲与流压缩 | 绝大多数文本问答与工具调用应用的首选 |
| **原生 EventSource（GET SSE）** | 仅支持 GET，无法携带自定义鉴权头 | 自动重连难以按业务码抑制，易重复计费 | 常被迫先 POST 建任务再 GET 订阅，链路变长 | 仅适合无敏感 Header 的只读通知流 |
| **WebSocket** | 握手阶段鉴权，消息体双向自由收发 | 需自建心跳、断线补偿与消息序号对齐 | 需维护粘性会话、独立连接监控与防火墙穿透 | 适合语音全双工与高频协作画布，问答场景偏重 |
| **一次性 JSON / 短轮询** | 标准 HTTP，接入最简单 | 取消难穿透上游，长推理易触发网关 504 | 几乎无额外代理配置成本 | 仅适合秒级短结果或后台异步批处理查询 |

### 1.2 上线首日必踩的代理缓冲与压缩坑

“本地丝滑、上线变批量”九成源于中间层攒包，排查时应顺着网络链路逐层核对三处配置：

- **Nginx 代理缓冲**：Nginx 默认开启 `proxy_buffering on`，会攒满 4KB/8KB 缓冲区再刷给客户端。除了在代理配置中关闭 `proxy_buffering off;`、`proxy_cache off;` 并将 `proxy_read_timeout` 调至 180 秒以上，更稳妥的做法是在后端响应头固定带上 `X-Accel-Buffering: no`，防止基础设施更换反代模板时配置回退。
- **压缩中间件劫持流**：Express `compression` 或 CDN 默认的 gzip/brotli 压缩会为了凑齐压缩窗口而缓存字节，直接破坏逐字推送。流式接口务必返回 `Cache-Control: no-cache, no-transform`，并在压缩中间件里按 `text/event-stream` 做显式豁免。
- **用 curl 分段定位**：不要只看浏览器面板，直接用 `curl -N --no-buffer` 分别直连源站和公网域名，一分钟内即可分清究竟是上游模型慢、BFF 没及时 flush，还是反代与 CDN 攒了包。

## 二、自定义事件协议与类型安全状态机：收口文本、工具与心跳

### 2.1 用 BFF 协议防腐层替代上游 SSE 裸透传

原型阶段直接把 OpenAI 或 Anthropic 的原始流透传给前端看似省事，但只要产品接入 RAG 引用、多步工具调用或切换模型供应商，前端就会被迫兼容多套异构字段，状态逻辑迅速腐化。

生产架构中，BFF 层应作为协议防腐层，对外统一输出带单调递增 `id`、事件名 `event` 和判别联合类型 `data` 的结构化 SSE 帧，将所有运行时信号收口为六类事件：`text_delta` 推送正文增量并以 `partIndex` 区分多段输出；`tool_start` / `tool_result` 用 `callId` 配对，驱动前端展示“正在检索订单接口”等中间态卡片；`citation` 单独下发来源标题与链接，不把脚注硬拼进正文；`error` 携带明确错误码与 `retryable` 标记，取代模糊断连；`done` 封装落库消息 ID 与结束原因。同时服务端每 15 秒发送一条 SSE 注释帧 `: ping\n\n`，既刷新负载均衡器空闲计时器，又不污染前端事件流。

### 2.2 有限状态机与抗分包解析器

前端切忌用零散的 `isLoading`、`isSearching` 布尔值拼凑状态，否则极易出现状态互斥错乱，或切到会话 B 后会话 A 的残余分片串台写入。应将每次回合收敛为显式有限状态机：`idle` 进入 `streaming`，遇工具事件切到 `tool_running` 并在结果返回后切回 `streaming`，最终落入 `done`、`aborted` 或 `error`，所有更新按 `turnId` 校验归属。

<figure class="ed-diagram" role="img" aria-label="全栈 AI 流式输出与状态同步架构图：展示前端状态机（Idle、Streaming、Tool Running、Done/Aborted）与 BFF SSE 网关、上游 LLM 及工具层的数据流和 AbortController 取消信号穿透链路">
  <svg viewBox="0 0 760 392" width="100%" xmlns="http://www.w3.org/2000/svg" style="max-width:760px;height:auto;display:block;margin:0 auto;" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei', sans-serif">
    <defs>
      <marker id="ed-arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--ed-text-muted, #76808a)"/>
      </marker>
      <marker id="ed-arrow-accent" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--ed-accent, #234e70)"/>
      </marker>
    </defs>
    <!-- Layer 1: Client State Machine -->
    <rect x="16" y="16" width="728" height="140" rx="10" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border, #e5e3dc)" stroke-width="1.2"/>
    <text x="32" y="38" font-size="12" font-weight="600" fill="var(--ed-text-muted, #76808a)">前端状态机（Client State Machine）</text>
    <!-- Top arc: Streaming -> Done / Aborted -->
    <path d="M 304 78 C 304 48, 664 48, 664 74" fill="none" stroke="var(--ed-border-strong, #c7c4ba)" stroke-width="1.5" marker-end="url(#ed-arrow)"/>
    <text x="496" y="46" text-anchor="middle" font-size="10.5" fill="var(--ed-text-muted, #76808a)">done / abort / error</text>
    <!-- State Node 1: Idle -->
    <rect x="32" y="78" width="108" height="56" rx="8" fill="var(--ed-surface-subtle, #f1efe9)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="86" y="102" text-anchor="middle" font-size="13.5" font-weight="600" fill="var(--ed-text, #1f2328)">Idle</text>
    <text x="86" y="121" text-anchor="middle" font-size="10.5" fill="var(--ed-text-secondary, #57606a)">等待用户输入</text>
    <!-- Idle -> Streaming -->
    <path d="M 140 106 L 188 106" fill="none" stroke="var(--ed-border-strong, #c7c4ba)" stroke-width="1.5" marker-end="url(#ed-arrow)"/>
    <text x="165" y="98" text-anchor="middle" font-size="10" fill="var(--ed-text-muted, #76808a)">POST</text>
    <!-- State Node 2: Streaming -->
    <rect x="192" y="78" width="148" height="56" rx="8" fill="var(--ed-accent-soft, rgba(35,78,112,0.08))" stroke="var(--ed-accent, #234e70)" stroke-width="1.5"/>
    <text x="266" y="102" text-anchor="middle" font-size="13.5" font-weight="600" fill="var(--ed-accent, #234e70)">Streaming</text>
    <text x="266" y="121" text-anchor="middle" font-size="10.5" fill="var(--ed-text-secondary, #57606a)">rAF 合批 + 块级渲染</text>
    <!-- Streaming <-> Tool Running -->
    <path d="M 340 94 L 420 94" fill="none" stroke="var(--ed-border-strong, #c7c4ba)" stroke-width="1.5" marker-end="url(#ed-arrow)"/>
    <text x="382" y="86" text-anchor="middle" font-size="10.5" fill="var(--ed-text-muted, #76808a)">tool_start</text>
    <path d="M 420 118 L 344 118" fill="none" stroke="var(--ed-border-strong, #c7c4ba)" stroke-width="1.5" marker-end="url(#ed-arrow)"/>
    <text x="382" y="132" text-anchor="middle" font-size="10.5" fill="var(--ed-text-muted, #76808a)">tool_result</text>
    <!-- State Node 3: Tool Running -->
    <rect x="424" y="78" width="146" height="56" rx="8" fill="var(--ed-surface-subtle, #f1efe9)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="497" y="102" text-anchor="middle" font-size="13.5" font-weight="600" fill="var(--ed-text, #1f2328)">Tool Running</text>
    <text x="497" y="121" text-anchor="middle" font-size="10.5" fill="var(--ed-text-secondary, #57606a)">工具状态卡 / 心跳保活</text>
    <!-- Tool Running -> Done / Aborted -->
    <path d="M 570 106 L 612 106" fill="none" stroke="var(--ed-border-strong, #c7c4ba)" stroke-width="1.5" marker-end="url(#ed-arrow)"/>
    <text x="591" y="98" text-anchor="middle" font-size="10" fill="var(--ed-text-muted, #76808a)">abort</text>
    <!-- State Node 4: Done / Aborted -->
    <rect x="616" y="78" width="112" height="56" rx="8" fill="var(--ed-accent, #234e70)" stroke="var(--ed-accent, #234e70)" stroke-width="1.2"/>
    <text x="672" y="102" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--ed-surface, #ffffff)">Done / Aborted</text>
    <text x="672" y="120" text-anchor="middle" font-size="10.5" fill="var(--ed-surface, #ffffff)" fill-opacity="0.9">终态落盘可复现</text>
    <!-- Vertical Connectors: Client <-> BFF -->
    <path d="M 86 134 L 86 222" fill="none" stroke="var(--ed-border-strong, #c7c4ba)" stroke-width="1.5" marker-end="url(#ed-arrow)"/>
    <text x="94" y="182" text-anchor="start" font-size="10.5" font-weight="500" fill="var(--ed-text-secondary, #57606a)">POST + Auth</text>
    <text x="94" y="197" text-anchor="start" font-size="10" fill="var(--ed-text-muted, #76808a)">messages / context</text>
    <path d="M 216 226 L 216 138" fill="none" stroke="var(--ed-accent, #234e70)" stroke-width="1.8" marker-end="url(#ed-arrow-accent)"/>
    <text x="224" y="182" text-anchor="start" font-size="10.5" font-weight="600" fill="var(--ed-accent, #234e70)">SSE 事件流</text>
    <text x="224" y="197" text-anchor="start" font-size="10" fill="var(--ed-text-muted, #76808a)">delta / tool / ping</text>
    <!-- Cancel signal dashed flow: Client AbortController -> BFF req.signal -->
    <path d="M 672 134 L 672 186 Q 672 194 664 194 L 372 194 Q 364 194 364 202 L 364 222" fill="none" stroke="var(--ed-accent, #234e70)" stroke-width="1.6" stroke-dasharray="4 3" marker-end="url(#ed-arrow-accent)"/>
    <text x="518" y="184" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--ed-accent, #234e70)">AbortController.abort() 触发 HTTP 断连取消</text>
    <!-- Layer 2 Left: BFF / SSE Gateway -->
    <rect x="16" y="226" width="380" height="126" rx="10" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="32" y="250" font-size="12.5" font-weight="600" fill="var(--ed-text, #1f2328)">BFF / SSE 网关（Node / Edge）</text>
    <rect x="32" y="264" width="168" height="72" rx="6" fill="var(--ed-surface-subtle, #f1efe9)" stroke="var(--ed-border, #e5e3dc)" stroke-width="1"/>
    <text x="116" y="289" text-anchor="middle" font-size="12" font-weight="600" fill="var(--ed-text, #1f2328)">事件封装与心跳</text>
    <text x="116" y="308" text-anchor="middle" font-size="10" fill="var(--ed-text-secondary, #57606a)">X-Accel-Buffering: no</text>
    <text x="116" y="324" text-anchor="middle" font-size="10" fill="var(--ed-text-muted, #76808a)">id 序号 / : ping 保活</text>
    <rect x="212" y="264" width="168" height="72" rx="6" fill="var(--ed-surface-subtle, #f1efe9)" stroke="var(--ed-border, #e5e3dc)" stroke-width="1"/>
    <text x="296" y="289" text-anchor="middle" font-size="12" font-weight="600" fill="var(--ed-text, #1f2328)">信号穿透与落库</text>
    <text x="296" y="308" text-anchor="middle" font-size="10" fill="var(--ed-text-secondary, #57606a)">req.signal + TTFT 熔断</text>
    <text x="296" y="324" text-anchor="middle" font-size="10" fill="var(--ed-text-muted, #76808a)">finally 独立持久化终态</text>
    <!-- Horizontal Connectors: BFF <-> Upstream -->
    <path d="M 396 260 L 476 260" fill="none" stroke="var(--ed-border-strong, #c7c4ba)" stroke-width="1.5" marker-end="url(#ed-arrow)"/>
    <text x="438" y="252" text-anchor="middle" font-size="10" fill="var(--ed-text-secondary, #57606a)">上游请求</text>
    <path d="M 480 296 L 400 296" fill="none" stroke="var(--ed-accent, #234e70)" stroke-width="1.7" marker-end="url(#ed-arrow-accent)"/>
    <text x="438" y="288" text-anchor="middle" font-size="10" font-weight="600" fill="var(--ed-accent, #234e70)">流式分片</text>
    <path d="M 396 332 L 476 332" fill="none" stroke="var(--ed-accent, #234e70)" stroke-width="1.6" stroke-dasharray="4 3" marker-end="url(#ed-arrow-accent)"/>
    <text x="438" y="324" text-anchor="middle" font-size="10" font-weight="600" fill="var(--ed-accent, #234e70)">signal 穿透</text>
    <!-- Layer 2 Right: Upstream LLM & Tools -->
    <rect x="480" y="226" width="264" height="126" rx="10" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="496" y="250" font-size="12.5" font-weight="600" fill="var(--ed-text, #1f2328)">上游推理与工具层（Upstream）</text>
    <rect x="496" y="264" width="112" height="72" rx="6" fill="var(--ed-surface-subtle, #f1efe9)" stroke="var(--ed-border, #e5e3dc)" stroke-width="1"/>
    <text x="552" y="289" text-anchor="middle" font-size="12" font-weight="600" fill="var(--ed-text, #1f2328)">上游 LLM</text>
    <text x="552" y="308" text-anchor="middle" font-size="10" fill="var(--ed-text-secondary, #57606a)">Token 流输出</text>
    <text x="552" y="324" text-anchor="middle" font-size="10" fill="var(--ed-text-muted, #76808a)">取消即停止计费</text>
    <rect x="618" y="264" width="110" height="72" rx="6" fill="var(--ed-surface-subtle, #f1efe9)" stroke="var(--ed-border, #e5e3dc)" stroke-width="1"/>
    <text x="673" y="289" text-anchor="middle" font-size="12" font-weight="600" fill="var(--ed-text, #1f2328)">工具与存储</text>
    <text x="673" y="308" text-anchor="middle" font-size="10" fill="var(--ed-text-secondary, #57606a)">检索 / API 执行</text>
    <text x="673" y="324" text-anchor="middle" font-size="10" fill="var(--ed-text-muted, #76808a)">消息终态落盘</text>
    <!-- Legend -->
    <line x1="118" y1="376" x2="146" y2="376" stroke="var(--ed-border-strong, #c7c4ba)" stroke-width="1.6"/>
    <text x="154" y="380" font-size="10.5" fill="var(--ed-text-muted, #76808a)">请求与状态流转</text>
    <line x1="256" y1="376" x2="284" y2="376" stroke="var(--ed-accent, #234e70)" stroke-width="1.8"/>
    <text x="292" y="380" font-size="10.5" fill="var(--ed-text-muted, #76808a)">SSE 增量数据流</text>
    <line x1="404" y1="376" x2="432" y2="376" stroke="var(--ed-accent, #234e70)" stroke-width="1.6" stroke-dasharray="4 3"/>
    <text x="440" y="380" font-size="10.5" fill="var(--ed-text-muted, #76808a)">AbortController -&gt; req.signal 取消穿透</text>
  </svg>
</figure>

消费 `ReadableStream` 时有两个高频细节必须兜底：第一，三字节中文 UTF-8 字符可能被 TCP 切在相邻两个 `Uint8Array` 中，调用 `TextDecoder.decode` 必须传 `{ stream: true }` 避免乱码；第二，事件帧可能跨 chunk 拆分或粘连，必须用缓冲区按 `\n\n` 严格切帧，并在流结束后刷出残余字节。下面是带 TTFT 与空闲超时监控的类型安全解析器：

```typescript
export type AgentStreamEvent =
  | { type: 'text_delta'; partIndex: number; text: string }
  | { type: 'tool_start'; callId: string; toolName: string; summary: string }
  | { type: 'tool_result'; callId: string; ok: boolean; durationMs: number }
  | { type: 'citation'; sourceId: string; title: string; url: string }
  | { type: 'error'; code: string; message: string; retryable: boolean }
  | { type: 'done'; messageId: string; finishReason: 'stop' | 'length' | 'aborted' };

interface StreamOptions {
  endpoint: string;
  token: string;
  body: Record<string, unknown>;
  signal: AbortSignal;
  ttftTimeoutMs?: number;
  idleTimeoutMs?: number;
  onEvent: (event: AgentStreamEvent, eventId?: string) => void;
}

export async function consumeAgentStream({
  endpoint,
  token,
  body,
  signal,
  ttftTimeoutMs = 15_000,
  idleTimeoutMs = 30_000,
  onEvent,
}: StreamOptions): Promise<void> {
  const timeoutCtrl = new AbortController();
  const mergedSignal = AbortSignal.any([signal, timeoutCtrl.signal]);

  let timer = setTimeout(() => timeoutCtrl.abort(new Error('TTFT_TIMEOUT')), ttftTimeoutMs);
  const resetIdleTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => timeoutCtrl.abort(new Error('IDLE_TIMEOUT')), idleTimeoutMs);
  };

  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: mergedSignal,
    });

    if (!response.ok || !response.body) {
      throw new Error(`STREAM_HTTP_${response.status}`);
    }

    reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    const dispatchFrame = (rawFrame: string) => {
      let eventId: string | undefined;
      const dataLines: string[] = [];

      for (const line of rawFrame.split('\n')) {
        if (!line || line.startsWith(':')) continue; // 忽略 : ping 心跳注释帧
        if (line.startsWith('id:')) {
          eventId = line.slice(3).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }

      if (dataLines.length === 0) return;
      onEvent(JSON.parse(dataLines.join('\n')) as AgentStreamEvent, eventId);
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      resetIdleTimer();
      // stream: true 防止多字节 UTF-8 中文在分包边界被截断乱码
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        dispatchFrame(buffer.slice(0, boundary));
        buffer = buffer.slice(boundary + 2);
        boundary = buffer.indexOf('\n\n');
      }
    }

    buffer += decoder.decode().replace(/\r\n/g, '\n');
    if (buffer.trim()) dispatchFrame(buffer);
  } finally {
    clearTimeout(timer);
    reader?.releaseLock();
  }
}
```

## 三、前端流式渲染防抖动：Markdown 切片与自动滚底博弈

### 3.1 帧合批与按块切分 Markdown

高速推理引擎每秒可推送 80 到 150 个 token。若每个 `text_delta` 都直接触发 `setState` 并重解析整条数千字回复的 Markdown AST 与代码高亮，主线程很快掉帧，移动端甚至明显卡顿。

实测有效的解法分两层。首先是**帧级合批**：收到 `text_delta` 后先写入可变队列，通过 `requestAnimationFrame` 在下一帧前合并刷新一次 React 状态，把每秒上百次重绘封顶在 60fps 以内。其次是**块级切片冻结**：把 Markdown 按顶层段落和围栏代码块切成数组，除末尾正在追加的“活跃块”外，前面所有已闭合的“稳定块”全部用 `React.memo` 缓存，让每一帧的实际解析量始终停留在最后几行。

### 3.2 未闭合语法修补与自动吸底的克制策略

流式输出半途的 Markdown 天然不完整：代码块刚打出开头反引号还没闭合，或链接写到 `[文档](https://ex` 暂未结束。直接丢给解析器会让布局在普通文本和代码块之间反复横跳，引发剧烈高度抖动。在切片阶段对末尾活跃块做瞬态补齐，只修补渲染副本而不污染原始文本，即可彻底稳住排版：

```typescript
export interface MarkdownChunk {
  key: string;
  content: string;
  stable: boolean;
}

export function splitStreamingMarkdown(raw: string): MarkdownChunk[] {
  const lines = raw.split('\n');
  const blocks: string[] = [];
  let current: string[] = [];
  let inFence = false;

  for (const line of lines) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    current.push(line);

    if (!inFence && line.trim() === '' && current.length > 1) {
      blocks.push(current.join('\n'));
      current = [];
    }
  }
  if (current.length > 0) blocks.push(current.join('\n'));

  return blocks.map((content, idx) => {
    const isLast = idx === blocks.length - 1;
    const fixed = isLast && inFence ? content + '\n```' : content;
    return { key: `md-block-${idx}`, content: fixed, stable: !isLast };
  });
}
```

同样破坏体验的是“强行吸底”——用户刚想上滑回看前文代码，视口每隔几十毫秒就被拽回底端。正确做法是维护 `isPinnedToBottom` 状态锁：

- **准确识别用户意图**：监听 `wheel` 向上滚、移动端 `touchmove` 下滑，或在非程序滚动窗口期检测到距底超过 `48px` 时，立即解除吸底锁。
- **解锁后交还视口控制权**：解锁期间新分片到达不再改写 `scrollTop`，仅在输入框上方展示克制的“回到底部”悬浮按钮。
- **自然恢复跟随**：当用户手动滑回底部 `48px` 阈值内、点击悬浮按钮或发起下一轮提问时，再重新上锁。

## 四、中断穿透、超时分级与部分结果落库

### 4.1 让 AbortController 真正穿透到上游模型

不少应用点了“停止生成”后只是前端停掉渲染，后端既没监听连接关闭，也没取消上游请求，导致 BFF 继续拉完剩余上千个 token 并跑完外部工具调用，白烧费用且占满并发配额。完整的中断链路必须三段贯通：前端 `controller.abort()` 关闭连接，BFF 捕获 `req.signal`（传统 Express 路由则监听 `res.on('close')` 且判断 `!res.writableEnded`），再用 `AbortSignal.any` 合并超时信号后透传给上游模型 SDK 与工具执行器：

```typescript
// app/api/chat/stream/route.ts (Web Standard Fetch / Next.js Route Handler)
const encoder = new TextEncoder();

function formatSse(id: number, event: string, data: unknown): Uint8Array {
  return encoder.encode(`id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export async function POST(req: Request): Promise<Response> {
  const { conversationId, messages } = await req.json();
  const messageId = await db.messages.createPlaceholder({
    conversationId,
    role: 'assistant',
    status: 'streaming',
  });

  const ttftCtrl = new AbortController();
  const streamAbort = new AbortController();
  const upstreamSignal = AbortSignal.any([req.signal, streamAbort.signal, ttftCtrl.signal]);

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let seq = 0;
      let closed = false;
      let accumulated = '';
      let finishReason: 'stop' | 'aborted' | 'failed' = 'stop';

      const isClientGone = () => req.signal.aborted || streamAbort.signal.aborted;
      const safeEnqueue = (chunk: Uint8Array) => {
        if (closed || isClientGone()) return;
        try {
          controller.enqueue(chunk);
        } catch {
          closed = true;
        }
      };

      const ttftTimer = setTimeout(() => ttftCtrl.abort(new Error('UPSTREAM_TTFT')), 15_000);
      const heartbeat = setInterval(() => {
        safeEnqueue(encoder.encode(': ping\n\n'));
      }, 15_000);

      try {
        const upstream = await openUpstreamModelStream({
          messages,
          signal: upstreamSignal,
        });

        for await (const chunk of upstream) {
          clearTimeout(ttftTimer);
          if (isClientGone()) {
            finishReason = 'aborted';
            break;
          }
          if (chunk.type === 'text_delta') accumulated += chunk.text;
          safeEnqueue(formatSse(++seq, chunk.type, chunk));
        }

        if (!isClientGone()) {
          safeEnqueue(
            formatSse(++seq, 'done', { type: 'done', messageId, finishReason: 'stop' })
          );
        }
      } catch {
        if (isClientGone()) {
          finishReason = 'aborted';
        } else {
          finishReason = 'failed';
          const code = ttftCtrl.signal.aborted ? 'UPSTREAM_TTFT_TIMEOUT' : 'UPSTREAM_ERROR';
          safeEnqueue(
            formatSse(++seq, 'error', {
              type: 'error',
              code,
              message: '上游模型响应异常，请稍后重试',
              retryable: true,
            })
          );
        }
      } finally {
        clearTimeout(ttftTimer);
        clearInterval(heartbeat);

        // 持久化使用独立超时信号，切忌复用已取消的 req.signal
        await db.messages.finalize(
          messageId,
          {
            content: accumulated,
            status: finishReason === 'stop' ? 'completed' : finishReason,
          },
          { signal: AbortSignal.timeout(5_000) }
        );

        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            // 客户端已主动断开时忽略关闭异常
          }
        }
      }
    },
    cancel() {
      streamAbort.abort();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    },
  });
}
```

上面 `finally` 里有一个极易踩中的坑：**数据库落库绝对不能复用 `req.signal`**。用户主动中止时 `req.signal` 已经处于 aborted 状态，若直接传入 DB 客户端，落库写入会同步失败，刷新页面后已看到的一半内容随之蒸发。必须为持久化单独指定短超时信号（如 `AbortSignal.timeout(5_000)`）。

### 4.2 超时分级、部分落库与断线续传的工程边界

流式接口切忌一刀切地设置 30 秒整请求超时。多步工具分析跑满 60 到 90 秒很正常，只要心跳与分片持续到达就不该误杀。应当拆分两档控制：**首字超时（TTFT，建议 12–15 秒）**专门拦截上游排队假死，超时即中止并切换备用模型或提示重试；**流间空闲超时（Idle，建议 25–30 秒）**兜底静默断连，由 15 秒一次的 `: ping` 心跳保活。

数据落库推荐“流前预占位 + 终态落盘”：流开始前先写入 `status = 'streaming'` 的占位消息，结束或中断时在 `finally` 中更新正文并将状态收敛为 `completed`、`aborted` 或 `failed`。超过 30 秒的长任务可每 5 秒写一次内容快照，配合后台任务定期把因实例崩溃遗留的孤儿 `streaming` 记录修正为 `interrupted`。

至于基于 `Last-Event-ID` 的弱网断线续传，本质上是复杂度权衡。真正支持断点接续，需要把推理任务从 HTTP 响应剥离到独立 Worker，并用 Redis Stream 短时缓存带序号事件（TTL 3–5 分钟）。对于常规问答，“部分结果落库 + 标注已中断 + 一键继续生成”远比维护一套可回放队列稳健；只有耗时数分钟的深度研究或长报告生成，才值得投入断点续传基础设施。

## 五、上线前的压测、可观测性与工程边界取舍

核心代码完工后，上线前建议把以下四项检查固化为发布门禁与监控看板：

1. **全链路无缓冲实测**：上线前用 `curl -N -i` 穿透正式域名、CDN、WAF 与 Nginx，确认响应头完整保留 `X-Accel-Buffering: no` 且未被 gzip 劫持，源站吐出首包后 100 毫秒内客户端即能看到输出。
2. **面向流式体验的核心指标**：抛弃单一平均耗时，在看板拆分 **TTFT P50/P95**、**Token 吞吐率（tokens/s）**、**取消穿透率**（前端 abort 后上游 1 秒内停流的占比）以及**非预期断流率**（未收到 `done` 且非主动停止的占比）。
3. **长连接资源与连接池隔离**：SSE 连接存活时长是普通接口的几十倍，压测需紧盯活跃流堆内存与文件描述符上限，严守“流前查、流中纯内存转发、流后短连接落盘”原则，绝不在流推送期间持有数据库连接或事务锁。
4. **发版优雅停机排水**：滚动发布收到 `SIGTERM` 后先摘除新流量，为存量 SSE 流预留 15–30 秒排水窗口；窗口到期仍未结束时，由服务端主动下发 `code: 'SERVER_RESTARTING'` 的结构化 `error` 事件并将半截文本落库，再关闭流，避免粗暴断连留给用户一片空白。

把一个流式 AI 应用从原型打磨到生产可用，决定下限的往往不是炫目的交互动效，而是把每处边界条件收口为确定的状态转移：传输层不攒包、协议层不裸透传、渲染层不抢视口、中断层不漏算力。地基稳固之后，后续再叠加复杂工具编排与多模型路由，整个全栈架构依然可控。
