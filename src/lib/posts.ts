import { getCollection, type CollectionEntry } from 'astro:content';

export type BlogPost = CollectionEntry<'posts'>;

export const SITE = {
  title: 'FullStack AI',
  subtitle: '生产级 Agent 系统工程',
  tagline: '把不可控的 LLM，封装进确定性的生产系统',
  description:
    '专注生产级 Agent 系统工程（TypeScript 全栈），深挖 Harness 驾驭骨架、Context 上下文预算、MCP 工具契约、RAG 检索评测与流式状态机落地。',
  url: 'https://liubojacob-lang.github.io',
  author: 'FullStack AI',
  github: 'https://github.com/liubojacob-lang',
  walineServerURL: 'https://waline-eight-lyart.vercel.app',
  gaId: 'G-GVV7BXBJPV',
};

export const CORE_CATEGORIES = [
  'Agent控制面与上下文',
  '工具与检索评测',
  '流式交付与实践',
] as const;

export const ARCHIVE_CATEGORY = '历史与跨界归档';

export const ROADMAP_TRACKS = [
  {
    id: 'control-context-track',
    stage: 'L1–L2',
    title: '执行骨架与上下文治理',
    subtitle:
      '把非确定性模型收束在确定性的控制边界内：涵盖有界执行循环、工具裁剪、高危写操作审批（HITL）、前缀缓存友好的上下文预算与三层记忆防污染。',
    slugs: [
      'harness-engineering-production-agent-architecture',
      'context-engineering-budget-memory-caching',
    ],
  },
  {
    id: 'tools-rag-track',
    stage: 'L3–L4',
    title: '工具契约与检索评测',
    subtitle:
      '打通模型与真实业务系统、私有知识库的可控接口：基于 Zod 的 MCP 工具契约、幂等鉴权限流，以及 Recall@K / Faithfulness 驱动的混合检索与 CI 评测排查。',
    slugs: [
      'mcp-server-backend-tool-design',
      'production-rag-retrieval-evaluation-checklist',
    ],
  },
  {
    id: 'delivery-practice-track',
    stage: 'L5 + 番外',
    title: '流式交付与研发实践',
    subtitle:
      '将底层 Agent 能力稳健交付到浏览器端并反哺研发流程：POST SSE 协议防腐与有限状态机、中止穿透落库，以及在真实仓库落地 Coding Agent 门禁的年度复盘。',
    slugs: [
      'fullstack-ai-streaming-state-management',
      'ai-coding-workflow-2026-retrospective',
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
  const ordered = [
    'Agent控制面与上下文',
    '工具与检索评测',
    '流式交付与实践',
    ARCHIVE_CATEGORY,
  ];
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
  const candidates = allPosts.filter((p) => {
    if (p.data.permalink === current.data.permalink) return false;
    if (current.data.featured) return p.data.featured === true;
    return true;
  });

  const scored = candidates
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
