import { getCollection, type CollectionEntry } from 'astro:content';

export type BlogPost = CollectionEntry<'posts'>;

export const SITE = {
  title: 'FullStack AI',
  subtitle: '生产级 AI 应用工程',
  tagline: '把 AI Agent、MCP 与 RAG 从 Demo 跑进生产环境',
  description: '专注生产级 AI 应用工程，拆解 AI Agent、MCP 协议、RAG 检索评测、流式状态管理与 AI 编程工作流落地实践。',
  url: 'https://liubojacob-lang.github.io',
  author: 'FullStack AI',
  github: 'https://github.com/liubojacob-lang',
  walineServerURL: 'https://waline-eight-lyart.vercel.app',
  gaId: 'G-GVV7BXBJPV',
};

export const CORE_CATEGORIES = ['AI应用工程', 'AI研发工作流', 'Web工程底座'] as const;

export const ROADMAP_TRACKS = [
  {
    id: 'ai-app-track',
    stage: 'PART I',
    title: 'AI 应用工程（核心主轴）',
    subtitle:
      '面向真实线上流量的 LLM 与 Agent 端到端交付：从流式协议与状态机、RAG 检索评测，到 MCP 后端工具安全与多智能体架构边界。',
    slugs: [
      'harness-engineering-production-agent-architecture',
      'context-engineering-budget-memory-caching',
      'mcp-server-backend-tool-design',
      'production-rag-retrieval-evaluation-checklist',
      'fullstack-ai-streaming-state-management',
      'build-ai-applications-from-llm-to-agent',
      'ai-agent-software-development-paradigm',
    ],
  },
  {
    id: 'ai-workflow-track',
    stage: 'PART II',
    title: 'AI 研发工作流（差异化轴）',
    subtitle:
      '聚焦从个人编码提效到团队工程防线：如何用会话拆分、AGENTS.md 规约与自动化校验脚本把编码 Agent 纳入可控交付闭环。',
    slugs: [
      'ai-coding-workflow-2026-retrospective',
      'claude-code-complete-guide',
      'fullstack-toolchain-productivity',
    ],
  },
  {
    id: 'web-foundation-track',
    stage: 'PART III',
    title: 'Web 工程底座（支撑副轴）',
    subtitle:
      'AI 应用最终要落到高可用的浏览器与交付链路上。本板块只收录生产环境中的构建取舍、Core Web Vitals 排障与缓存治理。',
    slugs: [
      'modern-frontend-build-performance-2026',
      'frontend-engineering-webpack-vite',
      'frontend-performance-optimization',
    ],
  },
];

export async function getAllPosts(): Promise<BlogPost[]> {
  const posts = await getCollection('posts');
  return posts.sort((a, b) => b.data.date.getTime() - a.data.date.getTime());
}

export function getPostUrl(post: BlogPost): string {
  return `/${post.data.permalink.replace(/^\/|\/$/g, '')}/`;
}

export function getPostSlug(post: BlogPost): string {
  return post.data.permalink.split('/').pop() || post.id;
}

export function formatDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getReadingMetrics(post: BlogPost): { wordsLabel: string; minutes: number } {
  const plain = (post.body || '')
    .replace(/<svg[\s\S]*?<\/svg>/g, ' ')
    .replace(/```[\s\S]*?```/g, (m) => m.slice(0, 240))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const cjkCount = (plain.match(/[\u4e00-\u9fff]/g) || []).length;
  const latinWords = (plain.replace(/[\u4e00-\u9fff]/g, ' ').match(/[A-Za-z0-9_]+/g) || []).length;
  const totalUnits = cjkCount + latinWords;

  const wordsLabel =
    post.data.words ||
    (totalUnits >= 1000 ? `${(totalUnits / 1000).toFixed(1)}k` : `${totalUnits}`);
  const minutes = Math.max(3, Math.round(totalUnits / 300));
  return { wordsLabel, minutes };
}

export function getCategoryCounts(posts: BlogPost[]) {
  const map = new Map<string, number>();
  for (const post of posts) {
    map.set(post.data.category, (map.get(post.data.category) || 0) + 1);
  }
  const ordered = ['AI应用工程', 'AI研发工作流', 'Web工程底座', '通识归档'];
  const rest = [...map.keys()].filter((k) => !ordered.includes(k));
  return [...ordered, ...rest]
    .filter((k) => map.has(k))
    .map((name) => ({ name, count: map.get(name) || 0 }));
}

export function getTagCounts(posts: BlogPost[]) {
  const map = new Map<string, number>();
  for (const post of posts) {
    for (const tag of post.data.tags) {
      map.set(tag, (map.get(tag) || 0) + 1);
    }
  }
  return [...map.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));
}

export function getRelatedPosts(current: BlogPost, allPosts: BlogPost[], count = 2): BlogPost[] {
  const scored = allPosts
    .filter((p) => p.data.permalink !== current.data.permalink)
    .map((p) => {
      let score = 0;
      if (p.data.category === current.data.category) score += 3;
      if (p.data.featured) score += 2;
      for (const t of p.data.tags) {
        if (current.data.tags.includes(t)) score += 2;
      }
      return { post: p, score };
    })
    .sort((a, b) => b.score - a.score || b.post.data.date.getTime() - a.post.data.date.getTime());

  return scored.slice(0, count).map((s) => s.post);
}
