---
title: "RAG 为什么在生产环境不好用？一套可落地的检索与评测排查清单"
description: "为什么 Demo 阶段表现不错的 RAG 上线后频频翻车？本文从工程排查视角拆解生产级 RAG 的核心失分点，通过 Recall@K 与 Faithfulness 分离检索和生成故障，覆盖结构化切分、混合检索与精排、引用溯源拒答机制，以及轻量离线评测集与延迟成本控制。"
date: "2026-12-23T10:00:00.000Z"
updated: "2026-12-23T10:00:00.000Z"
permalink: "2026/12/23/production-rag-retrieval-evaluation-checklist"
category: "工具与检索评测"
tags: ["RAG与评测", "LLM", "架构设计"]
featured: true
pinned: false
badge: "L4 检索与评测"
words: "3.5k"
readingTime: 8
keySummary:
  - "八成生产 RAG 翻车出在检索层而非模型层：拿到坏例先用 Recall@K 与 Faithfulness 二分定位死因，再决定修召回还是改生成。"
  - "入库切分必须结构感知（保护表格表头与代码块），叠加标题前缀注入或父子索引解决指代悬空。"
  - "用 BM25 + Dense 双路混合召回与 RRF 融合补齐报错码/型号等词法盲区，并在精排后设置低分短路拒答门控。"
  - "沉淀 50~100 条含“必拒答样本”的真实 Bad Case 离线回归集，把检索与忠实度指标接进 CI 门禁。"
---

拿五份干净的 PDF 跑通一个 RAG Demo 往往只需一个下午，演示时对答如流。但把五万份 Confluence 页面、历史工单、接口文档和制度 PDF 接进生产库后，上线第一周就开始频繁翻车：查报错码答非所问、表格数值串行、把废止的旧规则当现行标准，甚至知识库压根没写的内容，模型也能编得有鼻子有眼。

不少团队第一反应是换更贵的基座模型或堆叠 Prompt，结果账单翻倍，准确率原地踏步。根源在于把 RAG 当成了纯大模型对话系统来调，忽略了它的本质是**信息检索系统（IR）叠加受控生成系统**——前面送进去的是错误或残缺的证据，后面换再强的模型也无力回天。

## 一、先定位死因：把检索故障和生成故障拆开

生产复盘显示，大约八成的 RAG 翻车不是模型推理弱，而是检索阶段压根没把正确证据送进上下文，或送进去的是一堆互相干扰的残缺碎片。

### 用 Recall@K 与 Faithfulness 切一刀

拿到一条线上 Bad Case，第一步永远不是改 Prompt，而是打印当次请求实际送给 LLM 的 `Top-K` 证据，用两个正交指标做二分定位：

- **检索层看 `Recall@K`**：包含正确答案的原文片段是否进入了前 `K` 条？若未命中，问题就在文档解析、切分、分词、召回、元数据过滤或精排截断，此时改提示词纯属白费力气。
- **生成层看 `Faithfulness`（忠实度）**：若正确证据已在上下文中，模型却漏掉关键条件、曲解数字或混入外部记忆，故障才落在生成侧——常见诱因是上下文噪音过多引发“中间迷失”、新旧版本冲突，以及缺少引用与拒答约束。

下图概括了生产级 RAG 的五段式链路与离线评测闭环，排查时可按阶段逐层定位：

<figure class="ed-diagram" role="img" aria-label="生产级 RAG 全链路与评测闭环架构图：从版面解析与结构化切分、父子索引，经过 BM25 与 Dense 双路混合检索及元数据硬过滤，进入 RRF 融合与 Cross-Encoder 精排门控，分支至带片段级引用的受控生成或低分短路拒答，并通过线上日志回流至离线评测集形成持续回归闭环">
  <svg viewBox="0 0 780 322" width="100%" xmlns="http://www.w3.org/2000/svg" font-family="var(--ed-font-sans, -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Noto Sans SC', sans-serif)" style="max-width:780px;height:auto;display:block;margin:0 auto;">
    <defs>
      <marker id="rag-arrow-muted" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--ed-text-muted, #76808a)"/>
      </marker>
      <marker id="rag-arrow-accent" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--ed-accent, #234e70)"/>
      </marker>
    </defs>
    <!-- Stage headers -->
    <text x="94" y="23" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--ed-text-muted, #76808a)">1. 入库与索引</text>
    <text x="291" y="23" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--ed-text-muted, #76808a)">2. 双路混合检索</text>
    <text x="488" y="23" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--ed-text-muted, #76808a)">3. 融合与精排</text>
    <text x="681" y="23" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--ed-text-muted, #76808a)">4. 受控生成</text>
    <!-- Column 2 & Column 4 subtle dashed frames -->
    <rect x="204" y="36" width="174" height="162" rx="10" fill="none" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.1" stroke-dasharray="4 3"/>
    <rect x="592" y="36" width="178" height="162" rx="10" fill="none" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.1" stroke-dasharray="4 3"/>
    <!-- Connectors: Col 1a -> Col 1b -->
    <path d="M 94 106 L 94 124" fill="none" stroke="var(--ed-border-strong, #c7c4ba)" stroke-width="1.5" marker-end="url(#rag-arrow-muted)"/>
    <!-- Connectors: Col 1b -> Col 2a, Col 2b -->
    <path d="M 174 152 C 192 152, 190 72, 210 72" fill="none" stroke="var(--ed-border-strong, #c7c4ba)" stroke-width="1.5" marker-end="url(#rag-arrow-muted)"/>
    <path d="M 174 162 C 192 162, 192 140, 210 140" fill="none" stroke="var(--ed-border-strong, #c7c4ba)" stroke-width="1.5" marker-end="url(#rag-arrow-muted)"/>
    <!-- Connectors: Col 2a, Col 2b -> Col 3a -->
    <path d="M 370 72 L 404 72" fill="none" stroke="var(--ed-border-strong, #c7c4ba)" stroke-width="1.5" marker-end="url(#rag-arrow-muted)"/>
    <path d="M 370 140 C 390 140, 386 84, 404 84" fill="none" stroke="var(--ed-border-strong, #c7c4ba)" stroke-width="1.5" marker-end="url(#rag-arrow-muted)"/>
    <!-- Connectors: Col 3a -> Col 3b -->
    <path d="M 488 106 L 488 124" fill="none" stroke="var(--ed-border-strong, #c7c4ba)" stroke-width="1.5" marker-end="url(#rag-arrow-muted)"/>
    <!-- Connectors: Col 3b -> Col 4a (pass) and Col 4b (abstain) -->
    <path d="M 570 148 C 587 148, 583 78, 598 78" fill="none" stroke="var(--ed-accent, #234e70)" stroke-width="1.6" marker-end="url(#rag-arrow-accent)"/>
    <path d="M 570 162 L 598 162" fill="none" stroke="var(--ed-border-strong, #c7c4ba)" stroke-width="1.5" stroke-dasharray="4 3" marker-end="url(#rag-arrow-muted)"/>
    <!-- Connectors: Col 4 -> Eval Loop, and Eval Loop -> Col 1/2/3 -->
    <path d="M 681 198 L 681 234" fill="none" stroke="var(--ed-text-muted, #76808a)" stroke-width="1.5" marker-end="url(#rag-arrow-muted)"/>
    <path d="M 94 236 L 94 194" fill="none" stroke="var(--ed-accent, #234e70)" stroke-width="1.4" stroke-dasharray="4 3" marker-end="url(#rag-arrow-accent)"/>
    <path d="M 291 236 L 291 200" fill="none" stroke="var(--ed-accent, #234e70)" stroke-width="1.4" stroke-dasharray="4 3" marker-end="url(#rag-arrow-accent)"/>
    <path d="M 488 236 L 488 194" fill="none" stroke="var(--ed-accent, #234e70)" stroke-width="1.4" stroke-dasharray="4 3" marker-end="url(#rag-arrow-accent)"/>
    <!-- Connector annotations -->
    <text x="192" y="220" text-anchor="middle" font-size="10.5" font-weight="500" fill="var(--ed-accent, #234e70)">按归因定向迭代</text>
    <text x="671" y="220" text-anchor="end" font-size="10.5" fill="var(--ed-text-muted, #76808a)">线上日志 / 点踩回流</text>
    <!-- Col 1 Nodes -->
    <rect x="14" y="40" width="160" height="66" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="94" y="67" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--ed-text, #1f2328)">版面解析与结构切分</text>
    <text x="94" y="87" text-anchor="middle" font-size="10.5" fill="var(--ed-text-secondary, #57606a)">保留表格 / 代码块边界</text>
    <rect x="14" y="126" width="160" height="66" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="94" y="153" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--ed-text, #1f2328)">上下文增强与父子索引</text>
    <text x="94" y="173" text-anchor="middle" font-size="10.5" fill="var(--ed-text-secondary, #57606a)">标题前缀 + 元数据标签</text>
    <!-- Col 2 Nodes -->
    <rect x="212" y="44" width="158" height="56" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="291" y="67" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--ed-text, #1f2328)">BM25 词法检索</text>
    <text x="291" y="85" text-anchor="middle" font-size="10.5" fill="var(--ed-text-secondary, #57606a)">报错码 / 专有名词 / 版本号</text>
    <rect x="212" y="112" width="158" height="56" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="291" y="135" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--ed-text, #1f2328)">Dense 向量检索</text>
    <text x="291" y="153" text-anchor="middle" font-size="10.5" fill="var(--ed-text-secondary, #57606a)">语义近义 / 跨表达匹配</text>
    <text x="291" y="187" text-anchor="middle" font-size="10.5" fill="var(--ed-text-muted, #76808a)">元数据硬过滤（权限 / 版本）</text>
    <!-- Col 3 Nodes -->
    <rect x="406" y="40" width="164" height="66" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="488" y="67" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--ed-text, #1f2328)">RRF 倒数排序融合</text>
    <text x="488" y="87" text-anchor="middle" font-size="10.5" fill="var(--ed-text-secondary, #57606a)">双路合并去重 -&gt; Top-20</text>
    <rect x="406" y="126" width="164" height="66" rx="8" fill="var(--ed-accent-soft, rgba(35,78,112,0.08))" stroke="var(--ed-accent, #234e70)" stroke-width="1.4"/>
    <text x="488" y="153" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--ed-accent, #234e70)">Cross-Encoder 精排</text>
    <text x="488" y="173" text-anchor="middle" font-size="10.5" fill="var(--ed-text-secondary, #57606a)">截断 Top-5 + 阈值门控</text>
    <!-- Col 4 Nodes -->
    <rect x="600" y="44" width="162" height="68" rx="8" fill="var(--ed-accent-soft, rgba(35,78,112,0.08))" stroke="var(--ed-accent, #234e70)" stroke-width="1.4"/>
    <text x="681" y="69" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--ed-text, #1f2328)">受控生成与引用溯源</text>
    <text x="681" y="87" text-anchor="middle" font-size="10.5" fill="var(--ed-text-secondary, #57606a)">强制 [1][2] 片段级引用</text>
    <text x="681" y="102" text-anchor="middle" font-size="10.5" fill="var(--ed-text-muted, #76808a)">编号后校验与原文锚点</text>
    <rect x="600" y="128" width="162" height="60" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2" stroke-dasharray="4 3"/>
    <text x="681" y="153" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--ed-text, #1f2328)">低分短路拒答</text>
    <text x="681" y="172" text-anchor="middle" font-size="10.5" fill="var(--ed-text-secondary, #57606a)">低于阈值拦截 / 反问澄清</text>
    <!-- Bottom Band: Offline Eval Loop -->
    <rect x="14" y="236" width="756" height="70" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-accent, #234e70)" stroke-width="1.2"/>
    <text x="32" y="262" text-anchor="start" font-size="12.5" font-weight="600" fill="var(--ed-accent, #234e70)">5. 离线评测与 Bad Case 回归闭环</text>
    <text x="32" y="284" text-anchor="start" font-size="11" fill="var(--ed-text-secondary, #57606a)">日志快照留存 -&gt; 沉淀 50~100 条真实样本 -&gt; CI 回归门禁</text>
    <rect x="476" y="250" width="134" height="42" rx="6" fill="var(--ed-surface-subtle, #f1efe9)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1"/>
    <text x="543" y="268" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--ed-text, #1f2328)">检索层指标</text>
    <text x="543" y="284" text-anchor="middle" font-size="10.5" fill="var(--ed-text-muted, #76808a)">Recall@K / MRR@K</text>
    <rect x="622" y="250" width="134" height="42" rx="6" fill="var(--ed-surface-subtle, #f1efe9)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1"/>
    <text x="689" y="268" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--ed-text, #1f2328)">生成层指标</text>
    <text x="689" y="284" text-anchor="middle" font-size="10.5" fill="var(--ed-text-muted, #76808a)">Faithfulness / 拒答率</text>
  </svg>
</figure>

### 生产排查清单：从症状反推根因

线上排查按症状对表检查，通常十分钟内就能锁定首要责任层：

<div class="table-wrap"><table><thead><tr><th>线上典型症状</th><th>优先定位层</th><th>关键诊断信号</th><th>优先工程修复动作</th></tr></thead><tbody><tr><td>搜报错码、字段名、型号或版本号搜不到</td><td>检索层（召回）</td><td><code>Recall@K</code> 低；未开 BM25 或分词切碎标识符</td><td>上线 BM25 + Dense 混合检索与 RRF，保留标识符分词</td></tr><tr><td>表格数值张冠李戴，代码示例缺头少尾</td><td>入库层（解析/切分）</td><td>召回片段丢表头，或从代码块中间截断</td><td>改结构感知切分，禁切表格与代码块，表格分片补表头</td></tr><tr><td>把废弃制度或旧版配置当成现行标准</td><td>索引层（元数据）</td><td>召回混入过期文档或跨租户文档</td><td>写入 <code>status</code>、<code>effective_at</code>、<code>tenant_id</code> 并在检索前硬过滤</td></tr><tr><td>知识库未收录，模型仍编出完整条款</td><td>精排门控 + 生成层</td><td><code>top1_score</code> 偏低仍生成；<code>Faithfulness</code> 低</td><td>增设精排低分短路拒答，Prompt 给拒答出口并校验引用</td></tr><tr><td>正确片段在列表内，回答却漏掉关键条件</td><td>精排 + 上下文编排</td><td><code>Recall@20</code> 高但 <code>MRR@5</code> 低，噪音片段多</td><td>接 Cross-Encoder 精排截断 Top-5，用父子文档补全上下文</td></tr><tr><td>首字延迟超 4 秒，单次调用账单飙升</td><td>链路编排层</td><td>全量请求串行跑改写、大批量精排和长上下文</td><td>改写改为低分按需触发，双路并行，收紧精排与 Token 上限</td></tr></tbody></table></div>

## 二、文档解析与切分：别在入库第一公里埋雷

许多团队花两周挑向量库，入库脚本却直接套用 `chunk_size=500`、`chunk_overlap=50` 一刀切。第一公里制造的垃圾数据，下游无论怎么调参都补不回来。

### 表格、代码块与复杂版面的“腰斩”问题

企业最有查询价值的信息集中在参数表、报错码表、限额表和配置代码里。按字符数硬切必然导致两类损毁：表格表头留在第一块，下半截只剩孤零零的数字，向量语义和模型理解同时崩塌；双栏 PDF 跨栏抽取把左右句拼成乱码，YAML 或 SQL 代码块被从中间劈开，参数定义和生效条件彻底失联。

入库切分必须升级为**结构感知（Structure-aware Chunking）**：Markdown 和 HTML 按 AST 标题与块边界切分，围栏代码块与表格作为原子块保护；超长表格按行拆片时，每片自动补齐表头行（或转写为“列名：值”的紧凑行文本）；PDF 引入版面分析还原多栏阅读顺序、剔除页眉页脚后再切分。

### 补齐上下文：标题前缀注入与父子文档策略

即便格式完整，孤立片段也常出现指代悬空——例如“该超时阈值在 3.2 版本后调整为 30 秒”，脱离章节后谁都不知道它指代哪个服务。生产实践有两套高性价比解法：

- **上下文前缀注入（Contextual Retrieval）**：轻量版直接将 `文档标题 > 一级标题 > 二级标题` 及服务名、版本号拼在 Chunk 头部一起建向量与倒排索引；高价值规则文档可在离线入库时用小模型为每个块补一两句背景定位摘要，把代词还原成明确实体。
- **父子文档检索（Parent-Child / Small-to-Big）**：把“检索粒度”和“阅读粒度”解耦——用 200 到 350 字的小子块建索引，避免主题混杂稀释向量；在线命中子块并去重后，回溯其所属父块（完整小节或 800 到 1,200 字上下文）送给 LLM，兼顾搜得准与读得全。

## 三、混合检索与精排：补齐纯向量的词法盲区

纯 Dense 向量检索在生产环境一定会遇到盲区。向量擅长捕捉“怎么退货”和“申请退款流程”这类语义近义，却对低频精确符号极度钝感：用户查 `ERR_QUOTA_4291`、`max_in_flight_requests` 或 `v2.14.3` 的默认行为，纯向量往往把泛泛介绍“限流最佳实践”的文章排在前面，写着精确报错码的那一页掉到第 30 名开外。

### BM25 + Dense 双路召回与 RRF 融合

生产检索的稳妥基线是 **BM25 与 Dense 并行双路召回**，并在两路查询前下推**元数据硬过滤**（租户 `tenant_id`、生效状态、产品线），别指望相似度去兜底权限与时效。同时给 BM25 配置贴合业务的词典与分词器，避免把报错码和版本号切碎。

两路分数尺度完全不同（BM25 为无界正实数，余弦相似度在 `[-1, 1]`），直接加权相加极易因分布漂移调崩。工程上优先用 **RRF（Reciprocal Rank Fusion，倒数排序融合）**，只依赖排名位次，公式为 `score(d) = sum(w / (k + rank(d)))`（默认 `k=60`），免去复杂归一化且对单路异常高分稳健。下面这段实现额外记录了 `sources` 各路原始名次，线上看日志即可分辨是 BM25 还是 Dense 命中了目标文档：

```python
from collections import defaultdict
from dataclasses import dataclass, field


@dataclass
class RetrievedChunk:
    chunk_id: str
    content: str
    metadata: dict[str, str]
    rrf_score: float = 0.0
    sources: dict[str, int] = field(default_factory=dict)


def reciprocal_rank_fusion(
    ranked_lists: dict[str, list[RetrievedChunk]],
    weights: dict[str, float] | None = None,
    k: int = 60,
    top_n: int = 20,
) -> list[RetrievedChunk]:
    """合并多路召回（如 bm25 + dense），保留各路原始排名便于线上排障。"""
    weights = weights or {name: 1.0 for name in ranked_lists}
    scores: dict[str, float] = defaultdict(float)
    merged: dict[str, RetrievedChunk] = {}

    for channel, chunks in ranked_lists.items():
        channel_weight = weights.get(channel, 1.0)
        for rank, chunk in enumerate(chunks, start=1):
            scores[chunk.chunk_id] += channel_weight / (k + rank)
            if chunk.chunk_id not in merged:
                merged[chunk.chunk_id] = RetrievedChunk(
                    chunk_id=chunk.chunk_id,
                    content=chunk.content,
                    metadata=chunk.metadata,
                )
            merged[chunk.chunk_id].sources[channel] = rank

    results = []
    for chunk_id, score in sorted(scores.items(), key=lambda x: x[1], reverse=True)[:top_n]:
        item = merged[chunk_id]
        item.rrf_score = round(score, 6)
        results.append(item)
    return results
```

### Cross-Encoder 精排与动态截断

双路召回加 RRF 解决“捞得全”，在送进 LLM 前还需 **Cross-Encoder Rerank** 解决“排得准”。双塔 Embedding 编码查询与文档时互不可见，而 Cross-Encoder 将 `(query, chunk)` 拼接做全注意力交互，能分辨“提到关键词但属于例外情况”这类细微语义。

典型漏斗配比是：**BM25 Top-30 + Dense Top-30 -> RRF 取 Top-20 -> Cross-Encoder 精排截断到 Top-5**。注意截断时配合最低分阈值动态收口，宁缺毋滥，不要为了凑满 5 条而把弱相关噪音塞给模型。

## 四、引用溯源与拒答机制：治好“一本正经胡说八道”

就算正确片段送进了上下文，生成侧仍会出两类致命事故：知识库没写时靠预训练记忆**越界脑补**，或者把 A 文档的前提条件和 B 文档的数值缝成一句看似通顺的错话。

### 片段级强制引用与后端校验

把“有据可查”落成硬协议需要三步配合：输入侧为每条精排片段分配短编号（`[1]`、`[2]`）并附带标题、章节和更新时间，辅助模型处理新旧版本冲突；Prompt 中要求**每条关键事实与数字后紧跟对应 `[n]` 标记**，禁止输出无法挂靠编号的断言；后端在输出返回前端前做轻量集合校验，检查所有 `[n]` 是否在合法召回范围内，并将其映射为可展开核对原文的锚点卡片。让用户一眼能点开原文核验，比在 Prompt 里写十遍“严禁编造”管用得多。

### 前置分数门控与可控拒答

生产场景下，坦白“当前知识库未收录”远好过自信地输出错误政策。但仅靠 Prompt 叮嘱“不知道就拒答”并不稳定，模型依然存在迎合用户的倾向。更可靠的做法是**前置硬门控 + 生成期软约束**双保险：

- **精排低分短路拦截**：观察 Cross-Encoder 最高分 `top1_score`，若低于离线标定的拒答阈值（例如归一化后 `< 0.35`），直接短路返回拒答话术并引导补充条件或转人工，顺带省下一次大模型调用。
- **结构化部分拒答**：对只覆盖部分子问题的场景，在 Prompt 中明确“已确认依据 + 未查到部分”的分离格式，允许模型只回答有证据支撑的那一半，防止为凑完整回答而自行脑补。

## 五、轻量离线评测集与延迟成本预算控制

没有评测集的 RAG 调优本质上是在盲调——今天为了修一个 Bad Case 改了切分长度，明天另外三十类精确查询悄悄退化，上线后只能靠用户投诉发现。

### 50 到 100 条真实 Bad Case，胜过空谈公开基准

别一开始就搭建重型评测平台或照搬公开学术基准。直接从线上日志、工单和内测踩坑里人工挑出 **50 到 100 条真实样本**，覆盖四类切片：精确标识查询（约 25%）、表格与多条件规则（约 25%）、口语化语义改写（约 30%），以及 **15% 到 20% 的知识库无答案负样本**（专门盯住拒答率，防止盲目提召回导致幻觉反弹）。

每条样本只记 `query`、`expected_doc_ids`、`category` 和 `must_abstain`。检索侧完全不调用 LLM，几秒钟就能算出 `Recall@K`、`MRR@K`、分桶召回率与无答案拒答拦截率，直接接入 CI 当回归门禁：

```python
from collections import defaultdict
from dataclasses import dataclass
from typing import Callable


@dataclass
class EvalCase:
    case_id: str
    category: str               # exact_code / table / semantic / unanswerable
    query: str
    expected_doc_ids: set[str]  # 负样本为空集合
    must_abstain: bool = False


@dataclass
class Hit:
    doc_id: str
    rerank_score: float


def evaluate_retrieval(
    cases: list[EvalCase],
    search_fn: Callable[[str], list[Hit]],
    k: int = 5,
    abstain_threshold: float = 0.35,
) -> dict[str, float]:
    """计算检索 Recall@K、MRR@K 与无答案拒答拦截率，并按问题类型分桶输出。"""
    answerable = [c for c in cases if not c.must_abstain]
    unanswerable = [c for c in cases if c.must_abstain]

    hits_at_k = 0
    mrr_sum = 0.0
    category_stats: dict[str, list[int]] = defaultdict(lambda: [0, 0])

    for case in answerable:
        top_hits = search_fn(case.query)[:k]
        category_stats[case.category][1] += 1
        first_rank = next(
            (i for i, h in enumerate(top_hits, start=1) if h.doc_id in case.expected_doc_ids),
            None,
        )
        if first_rank is not None:
            hits_at_k += 1
            mrr_sum += 1.0 / first_rank
            category_stats[case.category][0] += 1

    abstain_hits = 0
    for case in unanswerable:
        top_hits = search_fn(case.query)[:k]
        top1_score = top_hits[0].rerank_score if top_hits else 0.0
        if top1_score < abstain_threshold:
            abstain_hits += 1

    report = {
        f"recall@{k}": round(hits_at_k / max(len(answerable), 1), 4),
        f"mrr@{k}": round(mrr_sum / max(len(answerable), 1), 4),
        "abstain_hit_rate": round(abstain_hits / max(len(unanswerable), 1), 4),
    }
    for cat, (ok, total) in category_stats.items():
        report[f"recall@{k}:{cat}"] = round(ok / max(total, 1), 4)
    return report
```

待检索指标稳定后，再对生成结果抽样跑 `Faithfulness`（可用强模型做 LLM-as-a-Judge，每周人工抽检 15 到 20 条对齐裁判口径）。

### 生产链路的延迟与成本预算控制

RAG 链路很容易因为每层都叠加花哨技巧（全量 Query 改写、HyDE、大模型精排、多轮反思）而把首字延迟（TTFT）拖垮到 5 秒以上。上线前应定死**分阶段延迟预算**（以交互式问答 TTFT 控制在 1.5 到 2.0 秒内为例）：BM25 与 Dense 并行召回 80 到 150 毫秒；RRF 融合 5 毫秒内；轻量 Cross-Encoder 仅排 Top-20 且单片截断 512 tokens，控制在 150 到 300 毫秒；留出 800 到 1,200 毫秒给 LLM 首字流式返回。

守住成本和延迟的三条纪律同样简单直接：第一，**查询改写改为低分或指代省略时按需触发**，常规直白查询直连混合检索；第二，**为注入上下文设硬 Token 上限**（如 2,500 到 4,000 tokens）并启用 Prompt Caching 复用系统提示词；第三，**把完整检索快照写进可观测日志**（双路排名、精排分分布、是否拒答、阶段耗时）。线上每出现一次用户点踩，一分钟内就能复现归因并沉淀为评测集新用例——排查、修复与回归跑通闭环，生产环境的 RAG 才算真正站稳。
