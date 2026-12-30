---
title: "现代前端构建与性能优化复盘：2026 年的工程化取舍"
description: "复盘 2026 年前端构建与性能优化的工程化取舍：评估 Vite（含 Rolldown 统一构建趋势）与存量 Webpack 迁移 ROI，拆解过度 manualChunks 陷阱、LCP 与 INP 线上排查顺序、第三方脚本与字体隐形成本，以及 HTTP 缓存与 Service Worker 升级避坑实践。"
date: "2026-12-21T10:00:00.000Z"
updated: "2026-12-21T10:00:00.000Z"
permalink: "2026/12/21/modern-frontend-build-performance-2026"
category: "历史与跨界归档"
tags: []
featured: false
pinned: false
badge: "跨界归档"
words: "4k"
readingTime: 8
calloutType: "archive"
calloutHtml: "<strong>跨界工程归档</strong> · 本文记录现代前端构建与性能优化实践；本站现已聚焦「生产级 Agent 系统工程」，核心内容请见 <a href=\"/wiki/\">五层架构实战路线</a>。"
---

今年年初，我在博客整理过两篇偏清单式的参考文档：[Webpack 与 Vite 配置实战](/2026/01/21/frontend-engineering-webpack-vite/)和[前端性能优化完全指南](/2026/01/20/frontend-performance-optimization/)。但把一整年生产迭代跑下来，真正拉开交付质量差距的，从来不是配置清单有多长，而是面对存量代码、有限人力与复杂网络环境时做出的工程化取舍。

这篇复盘不再罗列插件用法，而是聚焦 2026 年最容易踩坑的五个现实判断：构建工具迁移值不值、拆包为什么会越拆越慢、Core Web Vitals 按什么顺序查、非业务资产如何拖垮首屏，以及缓存与 Service Worker 如何避免把用户锁死在旧版。

## 一、构建工具选型现实：Vite、Rolldown 与存量 Webpack 的迁移 ROI

### 1.1 Vite 与 Rolldown 统一构建的真正价值

Vite 过去几年最大的工程摩擦来自“双引擎”架构：开发期用 esbuild 做依赖预构建，生产期切回 Rollup 打包。项目模块数一旦过千，就会暴露两类问题：一是开发与生产在 CommonJS/ESM 互操作或插件钩子上存在细微行为漂移；二是 Rollup 生产打包重新成为 CI 瓶颈。

2026 年 Vite 生态推进 Rolldown 统一管线，真正解决的并不是跑分好看，而是在延续 Rollup 插件生态的前提下，把开发预构建和生产打包收敛到同一套 Rust 模块图里。对于新建 SPA、文档站或中大型业务仓库，直接选 Vite 已是默认基线，无需再从零维护一套 Webpack 配置。

### 1.2 存量 Webpack 项目的迁移账怎么算

存量系统切忌为了“技术栈够新”而迁移。是否立项，建议用投入产出比来卡关：

- **值得迁移**：五人以上长期共维护的高频业务仓库，本地 HMR 超过 5 秒、CI 构建超过 8 分钟，且依赖栈标准（常规 React/Vue + TypeScript），无重度魔改 Webpack 内部 API 的私有插件。
- **不建议折腾**：进入低频维护的内部后台；或深度耦合 Webpack 机制的老项目，如多应用 Module Federation 远程模块契约、大量自定义 Loader、以及充斥 `require.context` 与 CommonJS 循环引用的历史代码。强迁往往演变成三四周的兼容性排雷，线上体验却零收益。

如果存量 Webpack 仓库的唯一痛点只是构建慢，先做低风险增量优化通常更划算：核查 CI 是否真正复用了 Webpack 5 持久化 `filesystem` 缓存，把 `babel-loader`/`ts-loader` 换为 `swc-loader` 并把类型检查移到独立进程；若既要提速又要保留既有 Webpack 插件生态，评估配置兼容度更高的 Rspack，往往比重写整套工程划算得多。

## 二、包体积治理与拆包误区：走出过度 manualChunks 的陷阱

### 2.1 为什么过度 manualChunks 反而拖慢 HTTP/2 首屏

早年流传一条经验：“把 `node_modules` 里每个包单独拆成 chunk，缓存命中率最高。”但在 HTTP/2 与移动弱网环境下，过度细粒度的 `manualChunks` 经常带来负优化：

1. **破坏压缩字典效率**：Brotli 与 Gzip 依赖文件内跨模块重复模式。把 120 KB 共享依赖硬拆成二十多个 4 至 8 KB 小文件，叠加 HTTP/2 帧头开销后，首屏总传输字节反而可能上涨 15% 至 25%。
2. **制造请求瀑布与解析碎片**：几十个小 chunk 在弱网高 RTT 下会争抢拥塞窗口，浏览器解析和执行静态导入链的调度开销也随之放大。
3. **误把懒加载重依赖拉回首屏**：粗暴按 `id.includes('node_modules')` 归类，常把仅在弹窗或图表页用到的重型库（如 ECharts、富文本或 PDF 渲染器）拽进首屏公共 `vendor`，甚至引发 `vendor` 与业务块之间的循环依赖告警。

### 2.2 动态导入、依赖审计与 CI 体积预算红线

务实做法只有两步：按**路由边界**和**低频交互边界**（导出弹窗、编辑器、图表）坚持动态 `import()`；`manualChunks` 只抽离极少数高频共享且变动极少的框架核心，其余异步复用交给打包器默认依赖图切分。

改拆包前先做依赖审计（排查多版本重复打包、全量图标库、带完整语言包的旧日期库），再把体积预算写进 CI 门禁，超出首屏 Gzip 红线直接阻断构建，而不是生成一份没人看的本地体积报告：

```typescript
// vite.config.ts
import { gzipSync } from 'node:zlib';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

interface BudgetOptions {
  maxInitialJsKb: number;
  maxInitialCssKb: number;
}

function bundleBudgetPlugin(options: BudgetOptions): Plugin {
  return {
    name: 'ci-bundle-budget',
    apply: 'build',
    generateBundle(_outputOptions, bundle) {
      let initialJsBytes = 0;
      let initialCssBytes = 0;
      const visited = new Set<string>();

      const walkChunk = (fileName: string) => {
        if (visited.has(fileName)) return;
        visited.add(fileName);
        const item = bundle[fileName];
        if (!item || item.type !== 'chunk') return;

        initialJsBytes += gzipSync(Buffer.from(item.code)).byteLength;
        // 仅沿静态 imports 统计首屏载荷，排除 dynamicImports 异步块
        for (const dep of item.imports) {
          walkChunk(dep);
        }
        for (const cssFile of item.viteMetadata?.importedCss ?? []) {
          const cssAsset = bundle[cssFile];
          if (cssAsset && cssAsset.type === 'asset') {
            initialCssBytes += gzipSync(Buffer.from(cssAsset.source)).byteLength;
          }
        }
      };

      for (const item of Object.values(bundle)) {
        if (item.type === 'chunk' && item.isEntry) {
          walkChunk(item.fileName);
        }
      }

      const jsKb = +(initialJsBytes / 1024).toFixed(1);
      const cssKb = +(initialCssBytes / 1024).toFixed(1);
      if (jsKb > options.maxInitialJsKb || cssKb > options.maxInitialCssKb) {
        this.error(
          `[Budget Exceeded] initial JS=${jsKb}KB (limit ${options.maxInitialJsKb}KB), ` +
            `initial CSS=${cssKb}KB (limit ${options.maxInitialCssKb}KB)`
        );
      }
    }
  };
}

export default defineConfig({
  plugins: [
    react(),
    bundleBudgetPlugin({ maxInitialJsKb: 180, maxInitialCssKb: 35 })
  ],
  build: {
    rollupOptions: {
      output: {
        // 仅隔离极稳定的框架核心，异步重库交由动态 import 自动拆包
        manualChunks(id) {
          if (
            id.includes('/node_modules/react/') ||
            id.includes('/node_modules/react-dom/') ||
            id.includes('/node_modules/react-router')
          ) {
            return 'framework-core';
          }
        }
      }
    }
  }
});
```

## 三、Core Web Vitals 实战定位：LCP 与 INP 的排查顺序

脱离发布链路谈单点优化很容易反复回退，工程上应把构建预算、边缘缓存、首屏渲染、线上监测与 CI 门禁串成闭环：

<figure class="ed-diagram" role="img" aria-label="前端交付与运行时关键路径闭环图：从构建与体积预算出发，经由 CDN 与缓存头策略、HTML 与关键 CSS，进入线上 LCP 与 INP 监测，再回流至 CI 回归门禁并反馈约束构建阶段">
  <svg viewBox="0 0 720 286" width="100%" xmlns="http://www.w3.org/2000/svg" font-family="var(--ed-font-sans, -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Noto Sans SC', sans-serif)" style="max-width:720px;height:auto;display:block;margin:0 auto;">
    <defs>
      <marker id="ed-arrow-perf" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--ed-text-muted, #76808a)"/>
      </marker>
      <marker id="ed-arrow-perf-accent" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--ed-accent, #234e70)"/>
      </marker>
    </defs>
    <text x="360" y="24" text-anchor="middle" font-size="12" font-weight="500" fill="var(--ed-text-muted, #76808a)">前端交付与运行时关键路径闭环</text>
    <path d="M 220 83 L 258 83" fill="none" stroke="var(--ed-border-strong, #c7c4ba)" stroke-width="1.6" marker-end="url(#ed-arrow-perf)"/>
    <path d="M 458 83 L 496 83" fill="none" stroke="var(--ed-border-strong, #c7c4ba)" stroke-width="1.6" marker-end="url(#ed-arrow-perf)"/>
    <path d="M 598 122 L 598 178" fill="none" stroke="var(--ed-border-strong, #c7c4ba)" stroke-width="1.6" marker-end="url(#ed-arrow-perf)"/>
    <text x="586" y="155" text-anchor="end" font-size="11" fill="var(--ed-text-muted, #76808a)">线上真实访问</text>
    <path d="M 420 221 L 304 221" fill="none" stroke="var(--ed-border-strong, #c7c4ba)" stroke-width="1.6" marker-end="url(#ed-arrow-perf)"/>
    <text x="362" y="211" text-anchor="middle" font-size="11" fill="var(--ed-text-muted, #76808a)">指标回传归因</text>
    <path d="M 122 182 L 122 126" fill="none" stroke="var(--ed-accent, #234e70)" stroke-width="1.6" stroke-dasharray="4 3" marker-end="url(#ed-arrow-perf-accent)"/>
    <text x="134" y="155" text-anchor="start" font-size="11" font-weight="500" fill="var(--ed-accent, #234e70)">预算超标阻断合入</text>
    <rect x="24" y="44" width="196" height="78" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="122" y="64" text-anchor="middle" font-size="10.5" font-weight="600" letter-spacing="0.06em" fill="var(--ed-text-muted, #76808a)">01 · BUILD</text>
    <text x="122" y="87" text-anchor="middle" font-size="14" font-weight="600" fill="var(--ed-text, #1f2328)">构建与体积预算</text>
    <text x="122" y="108" text-anchor="middle" font-size="11" fill="var(--ed-text-secondary, #57606a)">拆包策略 · 依赖审计 · 体积红线</text>
    <rect x="262" y="44" width="196" height="78" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="360" y="64" text-anchor="middle" font-size="10.5" font-weight="600" letter-spacing="0.06em" fill="var(--ed-text-muted, #76808a)">02 · DELIVERY</text>
    <text x="360" y="87" text-anchor="middle" font-size="14" font-weight="600" fill="var(--ed-text, #1f2328)">CDN 与缓存头策略</text>
    <text x="360" y="108" text-anchor="middle" font-size="11" fill="var(--ed-text-secondary, #57606a)">HTML 协商 · 哈希长缓存 · SW</text>
    <rect x="500" y="44" width="196" height="78" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="598" y="64" text-anchor="middle" font-size="10.5" font-weight="600" letter-spacing="0.06em" fill="var(--ed-text-muted, #76808a)">03 · RENDER</text>
    <text x="598" y="87" text-anchor="middle" font-size="14" font-weight="600" fill="var(--ed-text, #1f2328)">HTML 与关键 CSS</text>
    <text x="598" y="108" text-anchor="middle" font-size="11" fill="var(--ed-text-secondary, #57606a)">LCP 预加载 · 字体与脚本隔离</text>
    <rect x="420" y="182" width="276" height="78" rx="8" fill="var(--ed-surface, #ffffff)" stroke="var(--ed-border-strong, #d4d1c7)" stroke-width="1.2"/>
    <text x="558" y="202" text-anchor="middle" font-size="10.5" font-weight="600" letter-spacing="0.06em" fill="var(--ed-text-muted, #76808a)">04 · RUNTIME RUM</text>
    <text x="558" y="225" text-anchor="middle" font-size="14" font-weight="600" fill="var(--ed-text, #1f2328)">LCP / INP 线上监测</text>
    <text x="558" y="246" text-anchor="middle" font-size="11" fill="var(--ed-text-secondary, #57606a)">分端 P75 统计 · LoAF 长帧与交互归因</text>
    <rect x="24" y="182" width="276" height="78" rx="8" fill="var(--ed-accent-soft, rgba(35,78,112,0.08))" stroke="var(--ed-accent, #234e70)" stroke-width="1.5"/>
    <text x="162" y="202" text-anchor="middle" font-size="10.5" font-weight="600" letter-spacing="0.06em" fill="var(--ed-accent, #234e70)">05 · CI GATE</text>
    <text x="162" y="225" text-anchor="middle" font-size="14.5" font-weight="600" fill="var(--ed-accent, #234e70)">CI 回归门禁</text>
    <text x="162" y="246" text-anchor="middle" font-size="11" fill="var(--ed-text-secondary, #57606a)">包体积预算 · Lighthouse 与基线对比</text>
  </svg>
</figure>

做 Core Web Vitals 治理切忌只看本机 Lighthouse 跑分，必须先看线上 RUM 分端、分路由的 P75 数据，再下钻到 DevTools 火焰图定位根因。

### 3.1 LCP 排查顺序：先砍发现延迟，再压缩图片字节

LCP（目标 P75 不超过 2.5 秒）按因果链拆成四段：**TTFB → 资源发现延迟 → 资源下载耗时 → 元素渲染延迟**。

实际排障中最常被忽略的是第二段**资源发现延迟**。很多团队花精力把头图从 90 KB 压到 60 KB，却没发现图片藏在 CSS `background-image` 里、等 JS 请求完接口才渲染，或被全局组件误加了 `loading="lazy"`。高回报做法是：确保 TTFB 稳定后，让首屏主图直出在初始 HTML 的 `<img>` 中，显式禁用懒加载并加上 `fetchpriority="high"` 与固定宽高（如走背景图则补齐 `<link rel="preload" as="image" fetchpriority="high">`）；再用 AVIF/WebP 配合 `srcset` 做响应式裁切，最后排查 `<head>` 阻塞样式表与首屏水合脚本。

### 3.2 INP 排查顺序：拆解长任务与交互卡顿

INP（目标 P75 不超过 200 毫秒）衡量页面全生命周期内最慢交互的响应，覆盖**输入延迟 + 事件处理耗时 + 渲染绘制耗时**。

排查时按三层剥离：输入延迟高，说明用户点击时主线程正被超过 50 ms 的长任务（水合风暴、三方脚本初始化）堵死；事件处理慢，通常是输入搜索或筛选时同步遍历大数组、深拷贝或密集格式化，应借助 `scheduler.yield()`（降级 `setTimeout`）分段让出主线程，并用框架并发能力降级非紧急列表更新；渲染绘制慢，则多见于超大 DOM 树重排或“写样式后立刻读几何属性”引发的强制同步布局，需用虚拟列表、`content-visibility: auto` 与读写分离收口。

线上可用 `PerformanceObserver` 配合 Long Animation Frames API（LoAF）直接把慢交互与卡顿脚本回传到监控端：

```typescript
// src/telemetry/cwv-observer.ts
interface MetricPayload {
  metric: 'LCP' | 'INP' | 'LoAF';
  value: number;
  target?: string;
  script?: string;
  path: string;
}

const buffer: MetricPayload[] = [];

export function initRuntimeTelemetry(endpoint: string): void {
  if (typeof PerformanceObserver === 'undefined') return;
  const path = window.location.pathname;

  // 1. 记录 LCP 与对应元素，排查发现延迟
  new PerformanceObserver((list) => {
    const entry = list.getEntries().at(-1) as PerformanceEntry & {
      element?: Element;
    };
    if (!entry) return;
    buffer.push({
      metric: 'LCP',
      value: Math.round(entry.startTime),
      target: entry.element?.tagName.toLowerCase(),
      path
    });
  }).observe({ type: 'largest-contentful-paint', buffered: true });

  // 2. 捕获慢交互事件，定位 INP 峰值
  new PerformanceObserver((list) => {
    for (const raw of list.getEntries()) {
      const entry = raw as PerformanceEventTiming;
      if (entry.interactionId && entry.duration >= 120) {
        buffer.push({
          metric: 'INP',
          value: Math.round(entry.duration),
          target: entry.name,
          path
        });
      }
    }
  }).observe({
    type: 'event',
    durationThreshold: 40,
    buffered: true
  } as PerformanceObserverInit);

  // 3. 借助 LoAF 把长帧卡顿归因到脚本 URL
  if (PerformanceObserver.supportedEntryTypes?.includes('long-animation-frame')) {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as Array<
        PerformanceEntry & { scripts?: Array<{ sourceURL?: string }> }
      >) {
        if (entry.duration >= 100) {
          buffer.push({
            metric: 'LoAF',
            value: Math.round(entry.duration),
            script: entry.scripts?.[0]?.sourceURL || 'inline',
            path
          });
        }
      }
    }).observe({ type: 'long-animation-frame', buffered: true });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && buffer.length > 0) {
      navigator.sendBeacon(endpoint, JSON.stringify(buffer.splice(0)));
    }
  });
}

// 拆解长计算时主动让出主线程
export function yieldToMain(): Promise<void> {
  const sched = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (sched?.yield) return sched.yield();
  return new Promise((resolve) => setTimeout(resolve, 0));
}
```

## 四、第三方脚本、字体与样式的隐形成本

### 4.1 第三方脚本与预连接的克制管理

统计 SDK、客服浮窗、A/B 实验和营销标签管理器完全绕过本地打包与 CI 预算，往往在首屏吃掉比业务代码更多的 CPU 与连接资源。底线做法是：非关键统计脚本一律 `async`/`defer` 或延后至首屏绘制后注入；客服、反馈等交互挂件改为点击或悬停时再加载；每季度清理一次过期营销脚本。同时 `<link rel="preconnect">` 只留给最核心的两到三个源站，避免低优第三方域名在建连阶段抢占主链路带宽。

### 4.2 WebFont 闪烁与中文字体陷阱

英文字体容易带来 FOIT（加载期无字）或 FOUT（切换回流），而完整中文字体动辄数 MB，即使转为 WOFF2 在移动端依然会直接拖垮 LCP。2026 年最务实的取舍是：正文优先使用系统原生字体栈，零网络开销且渲染最锐利；仅对品牌标题或关键数字引入 `woff2` 子集化字体（静态抽字或 `unicode-range` 分片），搭配 `font-display: swap` 与 `size-adjust` 减轻跳动，对零抖动敏感的内容页则直接用 `font-display: optional`。

### 4.3 冗余样式与未清理资产的持续熵增

CSS 属于渲染阻塞资源。多年迭代后，全量图标库样式、层层覆盖的历史主题补丁和已删组件遗留的静态资源会悄悄拖慢 CSSOM 构建。与其事后靠人工清扫，不如架构上用 CSS Modules 或按需扫描的原子化 CSS 让样式跟随组件消亡，图标改为按需内联 SVG，并定期用 Chrome DevTools Coverage 巡检首屏利用率低于 30% 的大样式表。

## 五、静态站与 SPA 缓存策略避坑：HTTP 头与 Service Worker 升级实战

### 5.1 黄金组合与 SPA 发版 404 陷阱

缓存配置中最容易误读的是 `Cache-Control: no-cache`——它并非“禁止缓存”，而是“允许缓存，但每次复用前必须凭 `ETag`/`Last-Modified` 向源站协商验证”（命中返回轻量 `304`）；真正不缓存的是 `no-store`。

静态站与 SPA 通用的分层契约非常明确：**HTML 入口**设 `Cache-Control: public, max-age=0, must-revalidate`（或 `no-cache`）；**带内容哈希的 JS/CSS/图片**设 `public, max-age=31536000, immutable`；**无哈希文件**（`sw.js`、`manifest.json`、固定命名的覆盖 CSS）严禁长缓存，`sw.js` 必须保持 `no-cache` 以确保更新被浏览器及时感知。

SPA 发版还要防“旧标签页懒加载 404”：上线覆盖旧产物后，停留在旧页的用户点击路由会请求已删除的旧 chunk；若网关还把 404 回退成了 `index.html`，浏览器就会直接抛出模块 MIME 错误。稳妥解法是两端配合：CDN/对象存储保留最近数个版本的历史哈希产物（如 14 天），前端监听 `vite:preloadError` 并在 `sessionStorage` 护栏保护下执行一次受控刷新。

### 5.2 Service Worker 版本升级与离线兜底的翻车点

如果站点并不需要强离线体验，其实不必强上 Service Worker；写得粗糙的 SW 反而容易把用户锁死在旧版。高频翻车点集中在四处：

1. **注释写网络优先，实现写成缓存优先**：把 HTML 导航放进 `cached || fetchPromise`（Stale-While-Revalidate），发版后用户首次打开永远看到旧页面。页面导航（`request.mode === 'navigate'`）必须严格采用 **Network-First**，失败时再回退缓存和 `/offline.html`。
2. **激活阶段漏清运行期缓存**：`activate` 里只删主缓存前缀，却放任未带版本号的 `image-cache`、`cdn-cache` 永久驻留，导致无哈希资源长期不更新。所有缓存名都应绑定统一 `CACHE_VERSION` 前缀并按白名单回收。
3. **`skipWaiting()` + `clients.claim()` 粗暴接管 SPA**：纯静态内容站立即接管问题不大，但多 chunk SPA 若瞬间删光旧缓存，可能让旧标签页异步路由直接白屏，应配合历史产物保留或温和提示刷新。
4. **SW 语法错误制造“僵尸旧版”**：一旦改动引入语法错误，新 `sw.js` 解析失败会被静默抛弃，旧 SW 继续无限期服务过期缓存。CI 务必执行 `node --check sw.js`，并预留清空全部 `caches` 且 `unregister()` 的紧急降级脚本。

下面是一份职责清晰的静态站 SW 升级与导航兜底示例：

```javascript
// sw.js —— 统一版本白名单 + 导航网络优先 + 离线兜底
const CACHE_VERSION = 'v2.0.0';
const STATIC_CACHE = `site-static-${CACHE_VERSION}`;
const RUNTIME_CACHE = `site-runtime-${CACHE_VERSION}`;
const VALID_CACHES = new Set([STATIC_CACHE, RUNTIME_CACHE]);
const PRECACHE_URLS = ['/offline.html', '/manifest.json'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then((cache) =>
      cache.addAll(PRECACHE_URLS.map((u) => new Request(u, { cache: 'reload' })))
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.map((key) => (!VALID_CACHES.has(key) ? caches.delete(key) : null))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith('http')) return;

  // 页面导航严格走网络优先，避免发版后命中旧 HTML
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(RUNTIME_CACHE).then((c) => c.put(request, copy));
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          return cached || caches.match('/offline.html');
        })
    );
  }
});
```

### 5.3 性能瓶颈与高 ROI 治理优先级

人力有限时，可按以下矩阵决定先修什么、避开哪些低回报动作：

| 典型性能瓶颈 | 优先定位手段 | 高 ROI 工程解法 | 常见误区与取舍 |
| --- | --- | --- | --- |
| 存量构建与 HMR 缓慢 | 分析 CI 耗时分布与 Loader 占比 | 开启持久化缓存、换 `swc-loader`；高频大团队再迁 Vite 或 Rspack | 低频仓库盲目推翻迁移，回收期过长 |
| 首屏 JS 膨胀、瀑布过深 | Bundle 可视化 + Network 瀑布图 | 路由与低频交互动态 `import()`；CI 卡死首屏 Gzip 红线 | 过度细碎 `manualChunks`，反损压缩率 |
| 首屏 LCP 长期高于 2.5 秒 | 拆解 TTFB、发现、下载、渲染四段 | 主图直出 `<img>` 加 `fetchpriority="high"`、AVIF/WebP 裁切 | 只压字节却漏查 `loading="lazy"` 或 JS 晚发现 |
| 交互卡顿、INP 超 200 毫秒 | 线上 RUM 分端 P75 + LoAF 脚本归因 | `scheduler.yield()` 拆长任务、非紧急更新降级、虚拟列表 | 迷信高配电脑 Lighthouse 满分，忽视中低端机 |
| 三方脚本与字体拖累首屏 | DevTools Coverage + 第三方耗时归因 | 非关键脚本延后或交互加载；正文用系统字体，标题子集 WOFF2 | 全量引入数 MB 中文字体或滥用低优 `preconnect` |
| 发版卡旧版或懒加载 404 | 查响应头 `Cache-Control` 与 SW 状态 | HTML 协商缓存 + 哈希产物 `immutable`；导航 Network-First | 把 `no-cache` 当不缓存；缺语法校验酿成僵尸 SW |

2026 年的构建工具底层越来越快，但前端工程的复杂度并未消失，只是转移到了依赖克制、关键路径管理和线上基线守护上。把体积预算门禁、RUM 分端归因和干净的缓存发布契约这三件事立稳，大部分性能事故在代码合入前就已经被挡在门外。
