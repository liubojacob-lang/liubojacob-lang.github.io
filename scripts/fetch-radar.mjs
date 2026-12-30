import fs from 'node:fs/promises';
import path from 'node:path';

const DATA_PATH = path.resolve(process.cwd(), 'src/data/radar.json');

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

function classifyRepo(repo) {
  const hay = [
    repo.full_name,
    repo.description || '',
    ...(repo.topics || []),
  ]
    .join(' ')
    .toLowerCase();

  if (hay.includes('mcp') || hay.includes('model-context-protocol') || hay.includes('model context protocol')) {
    return 'MCP 生态';
  }
  if (
    hay.includes('eval') ||
    hay.includes('observ') ||
    hay.includes('tracing') ||
    hay.includes('promptfoo') ||
    hay.includes('langfuse') ||
    hay.includes('benchmark')
  ) {
    return '评测与可观测';
  }
  if (
    hay.includes('rag') ||
    hay.includes('retriev') ||
    hay.includes('vector') ||
    hay.includes('memory') ||
    hay.includes('context') ||
    hay.includes('rerank')
  ) {
    return '上下文与检索';
  }
  return 'Agent 运行时';
}

function getPushedAfterDate(daysAgo = 45) {
  const d = new Date(Date.now() - daysAgo * 86400 * 1000);
  return d.toISOString().slice(0, 10);
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 15000) {
  const signal = AbortSignal.timeout(timeoutMs);
  const res = await fetch(url, { ...options, signal });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.json();
}

async function fetchRepos() {
  const since = getPushedAfterDate(45);
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'FullStack-AI-Radar',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  const queries = [
    `topic:model-context-protocol pushed:>${since} stars:>200`,
    `ai-agent pushed:>${since} stars:>500`,
    `llm-evaluation pushed:>${since} stars:>200`,
    `context-engineering pushed:>${since} stars:>200`,
  ];

  const byName = new Map();
  for (const q of queries) {
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=8`;
    try {
      const data = await fetchJsonWithTimeout(url, { headers });
      for (const item of data.items || []) {
        if (!item?.full_name || item.archived) continue;
        if (!byName.has(item.full_name)) {
          byName.set(item.full_name, {
            fullName: item.full_name,
            url: item.html_url,
            description: (item.description || '暂无简介').trim(),
            language: item.language || 'Unknown',
            stars: item.stargazers_count || 0,
            forks: item.forks_count || 0,
            pushedAt: (item.pushed_at || '').slice(0, 10),
            topics: (item.topics || []).slice(0, 5),
            category: classifyRepo(item),
          });
        }
      }
    } catch (err) {
      console.warn(`[radar] GitHub query warning: ${err.message}`);
    }
  }

  return [...byName.values()]
    .sort((a, b) => b.stars - a.stars)
    .slice(0, 18);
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

async function readExisting() {
  try {
    const raw = await fs.readFile(DATA_PATH, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return { updatedAt: '', repos: [], advisories: [] };
  }
}

async function main() {
  const previous = await readExisting();
  const [repos, advisories] = await Promise.all([fetchRepos(), fetchAdvisories()]);

  const nextRepos = repos.length > 0 ? repos : previous.repos || [];
  const nextAdvisories = advisories.length > 0 ? advisories : previous.advisories || [];

  const updated = repos.length > 0 || advisories.length > 0;
  const payload = {
    updatedAt: updated ? new Date().toISOString() : previous.updatedAt || new Date().toISOString(),
    sources: ['GitHub Search API', 'OSV.dev Security Advisories'],
    repos: nextRepos,
    advisories: nextAdvisories,
  };

  await fs.mkdir(path.dirname(DATA_PATH), { recursive: true });
  await fs.writeFile(DATA_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf-8');
  console.log(
    `[radar] Saved ${nextRepos.length} repos (fetched ${repos.length}) and ${nextAdvisories.length} advisories (fetched ${advisories.length}) to ${DATA_PATH}`
  );
}

main().catch((err) => {
  console.error(`[radar] Fatal error (keeping existing data): ${err.message}`);
  process.exit(0);
});
