import fs from 'node:fs/promises';
import path from 'node:path';
import { syncRadarHistory } from './radar-archive.mjs';

const DATA_PATH = path.resolve(process.cwd(), 'src/data/radar.json');
const CACHE_PATH = path.resolve(process.cwd(), '.cache/radar-last-good.json');
const HISTORY_DIR = path.resolve(process.cwd(), process.env.RADAR_HISTORY_DIR || 'public/radar-history');
const ARCHIVE_DOC_PATH = process.env.RADAR_ARCHIVE_DOC
  ? path.resolve(process.cwd(), process.env.RADAR_ARCHIVE_DOC)
  : '';

const CURATED_PACKAGES = [
  { name: '@modelcontextprotocol/sdk', ecosystem: 'npm' },
  { name: 'mcp', ecosystem: 'PyPI' },
  { name: 'langchain-core', ecosystem: 'PyPI' },
  { name: 'langgraph', ecosystem: 'PyPI' },
  { name: 'litellm', ecosystem: 'PyPI' },
  { name: 'ai', ecosystem: 'npm' },
  { name: 'llamaindex', ecosystem: 'PyPI' },
  { name: 'chromadb', ecosystem: 'PyPI' },
  { name: 'promptfoo', ecosystem: 'npm' },
  { name: '@anthropic-ai/sdk', ecosystem: 'npm' },
];

const TRENDING_LANGUAGES = [
  '',
  'python',
  'typescript',
  'javascript',
  'rust',
  'go',
  'c++',
  'c',
  'java',
  'shell',
  'c#',
  'unknown',
];

const HTML_ENTITY_MAP = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
};

function decodeHtmlEntities(str) {
  return String(str || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    const lower = entity.toLowerCase();
    if (lower in HTML_ENTITY_MAP) return HTML_ENTITY_MAP[lower];
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return match;
  });
}

function getYesterdayShanghaiDate() {
  const yesterday = new Date(Date.now() - 86400 * 1000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(yesterday);
  const get = (type) => parts.find((p) => p.type === type)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function classifyRepo(repo) {
  const hay = [
    repo.fullName || repo.full_name || '',
    repo.description || '',
    ...(repo.topics || []),
  ]
    .join(' ')
    .toLowerCase();

  if (/\b(mcp|agent|agents|agentic|claude|codex|copilot|harness|skill|skills|langgraph|promptfoo|dify|langflow|autonomous)\b|model-context-protocol/.test(hay)) {
    return 'Agent / MCP';
  }
  if (/\b(llm|llms|rag|vector|embedding|rerank|eval|benchmark|tts|asr|speech|ocr|pdf|diffusion|vision|transformer|inference|openai|anthropic|ai)\b|multimodal|retriev|video/.test(hay)) {
    return '模型与多模态';
  }
  if (/\b(cli|ide|editor|browser|terminal|sdk|framework|ui|design|react|vue|next|git|docker|workflow|radar|news)\b|devtools|desktop/.test(hay)) {
    return '开发与效率工具';
  }
  return '系统与基础设施';
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 15000) {
  const signal = AbortSignal.timeout(timeoutMs);
  const res = await fetch(url, { ...options, signal });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.json();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchTextWithRetry(url, options = {}, { timeoutMs = 12000, maxRetries = 2 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const signal = AbortSignal.timeout(timeoutMs);
      const res = await fetch(url, { ...options, signal });
      if (res.ok) {
        return res.text();
      }
      const retryable = res.status === 429 || res.status >= 500;
      lastErr = new Error(`HTTP ${res.status} for ${url}`);
      if (!retryable || attempt === maxRetries) {
        throw lastErr;
      }
      const retryAfterRaw = res.headers.get('retry-after');
      const retryAfterSec = retryAfterRaw && /^\d+$/.test(retryAfterRaw.trim())
        ? Number(retryAfterRaw.trim())
        : null;
      const baseDelay = retryAfterSec !== null
        ? Math.min(retryAfterSec * 1000, 10000)
        : (attempt === 0 ? 1500 : 3500);
      const delay = baseDelay + Math.floor(Math.random() * 400);
      console.warn(`[radar] Retrying (${attempt + 1}/${maxRetries}) after ${delay}ms: ${lastErr.message}`);
      await sleep(delay);
    } catch (err) {
      lastErr = err;
      if (attempt === maxRetries) {
        throw lastErr;
      }
      if (/^HTTP 4\d\d\b/.test(err.message) && !/^HTTP 429\b/.test(err.message)) {
        throw err;
      }
      const delay = (attempt === 0 ? 1500 : 3500) + Math.floor(Math.random() * 400);
      console.warn(`[radar] Retrying (${attempt + 1}/${maxRetries}) after ${delay}ms: ${err.message}`);
      await sleep(delay);
    }
  }
  throw lastErr;
}

async function runPool(items, concurrency, fn) {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (queue.length > 0) {
      const item = queue.shift();
      await fn(item);
    }
  });
  await Promise.all(workers);
}

function parseTrendingHtml(html) {
  const articles = [...html.matchAll(/<article class="Box-row"[\s\S]*?<\/article>/g)].map((m) => m[0]);
  const results = [];
  for (const article of articles) {
    const repoMatch = article.match(/<h2[^>]*>[\s\S]*?<a[^>]*href="\/([^"#?]+)"/);
    const fullName = repoMatch ? repoMatch[1].trim() : '';
    const gainMatch = article.match(/([\d,]+)\s+stars\s+today/i);
    const starsToday = gainMatch ? Number(gainMatch[1].replace(/,/g, '')) : 0;
    if (!fullName || !(starsToday > 0)) continue;

    const descMatch = article.match(/<p class="col-9[^"]*"[^>]*>([\s\S]*?)<\/p>/);
    const rawDesc = descMatch
      ? descMatch[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
      : '';
    const description = decodeHtmlEntities(rawDesc) || '暂无简介';

    const langMatch = article.match(/itemprop="programmingLanguage">([^<]+)</);
    const language = langMatch ? decodeHtmlEntities(langMatch[1].trim()) : 'Unknown';

    const starsMatch = article.match(/href="\/[^"]+\/stargazers"[^>]*>[\s\S]*?<\/svg>\s*([\d,]+)/);
    const stars = starsMatch ? Number(starsMatch[1].replace(/,/g, '')) : 0;

    const forksMatch = article.match(/href="\/[^"]+\/forks"[^>]*>[\s\S]*?<\/svg>\s*([\d,]+)/);
    const forks = forksMatch ? Number(forksMatch[1].replace(/,/g, '')) : 0;

    results.push({
      fullName,
      url: `https://github.com/${fullName}`,
      description,
      language,
      stars,
      forks,
      starsToday,
      pushedAt: '',
      topics: [],
    });
  }
  return results;
}

async function enrichTopRepos(repos) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'FullStack-AI-Radar',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  let enrichedCount = 0;
  await runPool(repos, 5, async (repo) => {
    try {
      const data = await fetchJsonWithTimeout(
        `https://api.github.com/repos/${repo.fullName}`,
        { headers },
        8000
      );
      if (data.description && String(data.description).trim()) {
        repo.description = String(data.description).trim();
      }
      if (data.language) repo.language = data.language;
      if (typeof data.stargazers_count === 'number') repo.stars = data.stargazers_count;
      if (typeof data.forks_count === 'number') repo.forks = data.forks_count;
      if (data.pushed_at) repo.pushedAt = String(data.pushed_at).slice(0, 10);
      if (Array.isArray(data.topics)) repo.topics = data.topics.slice(0, 5);
      enrichedCount += 1;
    } catch {
      // Silently fall back to parsed GitHub Trending HTML fields
    }
  });
  if (enrichedCount > 0) {
    console.log(`[radar] Enriched ${enrichedCount}/${repos.length} repos via GitHub REST API`);
  }
}

async function fetchRepos() {
  const headers = {
    'User-Agent': 'Mozilla/5.0',
    Accept: 'text/html,application/xhtml+xml',
    'Accept-Language': 'en-US,en;q=0.9',
  };

  const byName = new Map();
  let okFeeds = 0;
  await runPool(TRENDING_LANGUAGES, 3, async (lang) => {
    const url = lang
      ? `https://github.com/trending/${encodeURIComponent(lang)}?since=daily`
      : 'https://github.com/trending?since=daily';
    try {
      const html = await fetchTextWithRetry(url, { headers }, { timeoutMs: 12000, maxRetries: 2 });
      okFeeds += 1;
      for (const item of parseTrendingHtml(html)) {
        const prev = byName.get(item.fullName);
        if (!prev || prev.starsToday < item.starsToday) {
          byName.set(item.fullName, item);
        }
      }
    } catch (err) {
      console.warn(`[radar] Trending feed warning (${lang || 'all'}): ${err.message}`);
    } finally {
      await sleep(200 + Math.floor(Math.random() * 200));
    }
  });

  console.log(`[radar] Parsed ${byName.size} unique repos from ${okFeeds}/${TRENDING_LANGUAGES.length} Trending feeds`);

  const top20 = [...byName.values()]
    .sort((a, b) => b.starsToday - a.starsToday || b.stars - a.stars)
    .slice(0, 20);

  if (top20.length > 0) {
    await enrichTopRepos(top20);
  }

  return top20.map((repo, idx) => ({
    rank: idx + 1,
    fullName: repo.fullName,
    url: repo.url,
    description: repo.description,
    language: repo.language,
    stars: repo.stars,
    forks: repo.forks,
    starsToday: repo.starsToday,
    pushedAt: repo.pushedAt || '',
    topics: repo.topics || [],
    category: classifyRepo(repo),
  }));
}

function normalizeSeverity(vuln) {
  const raw = String(vuln?.database_specific?.severity || '').toUpperCase();
  if (['CRITICAL', 'HIGH', 'MODERATE', 'LOW'].includes(raw)) return raw;
  if (raw === 'MEDIUM') return 'MODERATE';
  const scoreArr = Array.isArray(vuln?.severity) ? vuln.severity : [];
  for (const entry of scoreArr) {
    const m = String(entry?.score || '').match(/CVSS:3\.\d/i);
    if (m) return 'HIGH';
  }
  return 'UNKNOWN';
}

function extractFixedVersion(vuln, packageName) {
  for (const aff of vuln?.affected || []) {
    if (aff?.package?.name && aff.package.name.toLowerCase() !== packageName.toLowerCase()) {
      continue;
    }
    for (const range of aff?.ranges || []) {
      for (const ev of range?.events || []) {
        if (ev?.fixed) return ev.fixed;
      }
    }
  }
  return '';
}

function pickAdvisoryUrl(vuln) {
  const refs = Array.isArray(vuln?.references) ? vuln.references : [];
  const ghsa = refs.find((r) => String(r?.url || '').includes('github.com/advisories/'));
  if (ghsa?.url) return ghsa.url;
  const nvd = refs.find((r) => String(r?.url || '').includes('nvd.nist.gov/'));
  if (nvd?.url) return nvd.url;
  if (vuln?.id && String(vuln.id).startsWith('GHSA-')) {
    return `https://github.com/advisories/${vuln.id}`;
  }
  return `https://osv.dev/vulnerability/${vuln?.id || ''}`;
}

async function fetchAdvisories() {
  const settled = await Promise.allSettled(
    CURATED_PACKAGES.map(async (pkg) => {
      const data = await fetchJsonWithTimeout('https://api.osv.dev/v1/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ package: { name: pkg.name, ecosystem: pkg.ecosystem } }),
      });
      return (data.vulns || []).map((v) => {
        const aliases = Array.isArray(v.aliases) ? v.aliases : [];
        const cve = aliases.find((a) => /^CVE-\d{4}-\d+$/i.test(a)) || '';
        const publishedRaw = v.published || v.modified || '';
        const summary = (v.summary || v.details || '安全公告').replace(/\s+/g, ' ').trim();
        return {
          id: v.id,
          cve,
          packageName: pkg.name,
          ecosystem: pkg.ecosystem,
          severity: normalizeSeverity(v),
          summary: summary.length > 180 ? `${summary.slice(0, 177)}...` : summary,
          fixedVersion: extractFixedVersion(v, pkg.name),
          published: publishedRaw.slice(0, 10),
          url: pickAdvisoryUrl(v),
        };
      });
    })
  );

  const byId = new Map();
  for (const r of settled) {
    if (r.status === 'fulfilled') {
      for (const adv of r.value) {
        if (adv?.id && !byId.has(adv.id)) {
          byId.set(adv.id, adv);
        }
      }
    } else {
      console.warn(`[radar] OSV query warning: ${r.reason?.message || r.reason}`);
    }
  }

  return [...byId.values()]
    .sort((a, b) => (b.published || '').localeCompare(a.published || '') || a.id.localeCompare(b.id))
    .slice(0, 16);
}

async function readJsonFile(filePath) {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isValidSnapshot(data) {
  if (!data || typeof data !== 'object') return false;
  const hasRepos = Array.isArray(data.repos) && data.repos.length > 0;
  const hasAdvisories = Array.isArray(data.advisories) && data.advisories.length > 0;
  return hasRepos || hasAdvisories;
}

async function readExisting() {
  const [gitSnap, cacheSnap] = await Promise.all([
    readJsonFile(DATA_PATH),
    readJsonFile(CACHE_PATH),
  ]);
  const candidates = [gitSnap, cacheSnap].filter(isValidSnapshot);
  if (candidates.length === 0) {
    return { updatedAt: '', statDate: '', repos: [], advisories: [] };
  }
  candidates.sort((a, b) => (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0));
  return candidates[0];
}

async function main() {
  const previous = await readExisting();
  const [repos, advisories] = await Promise.all([fetchRepos(), fetchAdvisories()]);

  const nextRepos = repos.length > 0 ? repos : previous.repos || [];
  const nextAdvisories = advisories.length > 0 ? advisories : previous.advisories || [];

  const updated = repos.length > 0 || advisories.length > 0;
  const statDate = repos.length > 0
    ? getYesterdayShanghaiDate()
    : previous.statDate || getYesterdayShanghaiDate();
  const payload = {
    updatedAt: updated ? new Date().toISOString() : previous.updatedAt || new Date().toISOString(),
    statDate,
    sources: ['GitHub Trending Daily', 'GitHub REST API', 'OSV.dev Security Advisories'],
    repos: nextRepos,
    advisories: nextAdvisories,
  };

  const serialized = JSON.stringify(payload, null, 2) + '\n';
  await fs.mkdir(path.dirname(DATA_PATH), { recursive: true });
  await fs.writeFile(DATA_PATH, serialized, 'utf-8');
  await fs.mkdir(path.dirname(CACHE_PATH), { recursive: true });
  await fs.writeFile(CACHE_PATH, serialized, 'utf-8');
  console.log(
    `[radar] Saved ${nextRepos.length} repos (fetched ${repos.length}) and ${nextAdvisories.length} advisories (fetched ${advisories.length}) to ${DATA_PATH} and ${CACHE_PATH}`
  );

  const hist = await syncRadarHistory({
    historyDir: HISTORY_DIR,
    archiveDocPath: ARCHIVE_DOC_PATH,
    payload,
    retentionDays: 90,
  });
  console.log(
    `[radar] History synced: ${hist.retainedDays}d retained, ${hist.expiredFilesCount} expired rolled over, ${hist.archivedRepoCount} archived repos`
  );
}

main().catch((err) => {
  console.error(`[radar] Fatal error (keeping existing data): ${err.message}`);
  process.exit(0);
});
