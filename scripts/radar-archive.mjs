import fs from 'node:fs/promises';
import path from 'node:path';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAILY_FILE_RE = /^(\d{4}-\d{2}-\d{2})\.json$/;

function parseUtcDateMs(dateStr) {
  const m = DATE_RE.exec(String(dateStr || ''));
  if (!m) return NaN;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const ms = Date.UTC(year, month - 1, day);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return NaN;
  }
  return ms;
}

export function daysBetween(olderDateStr, refDateStr) {
  const olderMs = parseUtcDateMs(olderDateStr);
  const refMs = parseUtcDateMs(refDateStr);
  if (Number.isNaN(olderMs) || Number.isNaN(refMs)) {
    throw new Error(`Invalid date passed to daysBetween: ${olderDateStr}, ${refDateStr}`);
  }
  return Math.floor((refMs - olderMs) / 86400000);
}

function escapeMdCell(value) {
  return String(value || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

export function renderArchiveMarkdown(archiveData) {
  const items = Array.isArray(archiveData?.items) ? archiveData.items : [];
  const updatedAt = archiveData?.updatedAt || new Date().toISOString();
  const retentionDays = archiveData?.retentionDays || 90;

  const lines = [
    '# GitHub 昨日升星 Top 20 · 历史归档文档（超过 90 天）',
    '',
    `> - 最近更新：\`${updatedAt}\``,
    `> - 滚动窗口：保留最近 **${retentionDays}** 天完整每日 JSON 快照，超过 ${retentionDays} 天自动提取项目名称与地址至此文档`,
    `> - 累计归档项目：**${items.length}** 个`,
    '> - 在线查询：https://liubojacob-lang.github.io/radar/',
    '',
  ];

  if (items.length === 0) {
    lines.push('暂无超过 90 天的归档记录。所有历史快照目前均保留在近 90 天完整榜单窗口内，满 90 天后将自动转存至此文档。', '');
    return lines.join('\n');
  }

  lines.push(
    '| 项目名称 | 项目地址 | 首次上榜 | 最近上榜 | 归档上榜次数 |',
    '| --- | --- | --- | --- | --- |'
  );
  for (const item of items) {
    const name = escapeMdCell(item.fullName);
    const url = escapeMdCell(item.url || `https://github.com/${item.fullName}`);
    const firstSeen = escapeMdCell(item.firstSeen);
    const lastSeen = escapeMdCell(item.lastSeen);
    const appearances = Number(item.appearances) || 1;
    lines.push(`| \`${name}\` | ${url} | ${firstSeen} | ${lastSeen} | ${appearances} |`);
  }
  lines.push('');
  return lines.join('\n');
}

async function readJsonSafe(filePath) {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function computeRepoTrends(
  todayRepos,
  priorSnapshots,
  todayDate,
  archivedNameSet = new Set()
) {
  const validPriors = (Array.isArray(priorSnapshots) ? priorSnapshots : [])
    .filter((s) => s?.date && s.date < todayDate && Array.isArray(s.repos))
    .sort((a, b) => b.date.localeCompare(a.date));

  if (validPriors.length === 0) {
    return (Array.isArray(todayRepos) ? todayRepos : []).map((repo) => ({
      ...repo,
      streakDays: 1,
      appearances7d: 1,
      isNewEntry: false,
      hasHistoryContext: false,
    }));
  }

  const priorSets = validPriors.map((snap) => ({
    date: snap.date,
    set: new Set(
      snap.repos
        .map((r) => String(r?.fullName || '').trim().toLowerCase())
        .filter(Boolean)
    ),
  }));

  return (Array.isArray(todayRepos) ? todayRepos : []).map((repo) => {
    const key = String(repo?.fullName || '').trim().toLowerCase();
    if (!key) {
      return {
        ...repo,
        streakDays: 1,
        appearances7d: 1,
        isNewEntry: false,
        hasHistoryContext: true,
      };
    }

    let streakDays = 1;
    let prevCheckedDate = todayDate;
    for (const ps of priorSets) {
      const gap = daysBetween(ps.date, prevCheckedDate);
      if (gap <= 2 && ps.set.has(key)) {
        streakDays += 1;
        prevCheckedDate = ps.date;
      } else if (gap > 2) {
        break;
      } else {
        break;
      }
    }

    let appearances7d = 1;
    let seenBefore = false;
    for (const ps of priorSets) {
      if (ps.set.has(key)) {
        seenBefore = true;
        if (daysBetween(ps.date, todayDate) <= 6) {
          appearances7d += 1;
        }
      }
    }

    const isNewEntry = !seenBefore && !archivedNameSet.has(key);
    return {
      ...repo,
      streakDays,
      appearances7d,
      isNewEntry,
      hasHistoryContext: true,
    };
  });
}

export async function syncRadarHistory({
  historyDir,
  archiveDocPath = '',
  payload,
  retentionDays = 90,
}) {
  await fs.mkdir(historyDir, { recursive: true });

  const archiveJsonPath = path.join(historyDir, 'archive.json');
  const existingArchive = await readJsonSafe(archiveJsonPath);
  const archivedDates = new Set(
    Array.isArray(existingArchive?.archivedDates)
      ? existingArchive.archivedDates.filter((d) => !Number.isNaN(parseUtcDateMs(d)))
      : []
  );

  const archiveMap = new Map();
  if (Array.isArray(existingArchive?.items)) {
    for (const item of existingArchive.items) {
      if (!item?.fullName) continue;
      const key = String(item.fullName).toLowerCase();
      archiveMap.set(key, {
        fullName: String(item.fullName),
        url: String(item.url || `https://github.com/${item.fullName}`),
        firstSeen: String(item.firstSeen || ''),
        lastSeen: String(item.lastSeen || ''),
        appearances: Number(item.appearances) || 1,
      });
    }
  }

  const nowIso = payload?.updatedAt || new Date().toISOString();
  const payloadDateValid = !Number.isNaN(parseUtcDateMs(payload?.statDate));
  let annotatedRepos = Array.isArray(payload?.repos) ? payload.repos : [];

  if (payloadDateValid && annotatedRepos.length > 0) {
    // Load strictly prior snapshots before writing today's file to compute streak/new-entry trends
    const existingEntries = await fs.readdir(historyDir);
    const priorSnapshots = [];
    for (const name of existingEntries) {
      const m = DAILY_FILE_RE.exec(name);
      if (!m) continue;
      const date = m[1];
      if (Number.isNaN(parseUtcDateMs(date)) || date >= payload.statDate) continue;
      const snap = await readJsonSafe(path.join(historyDir, name));
      if (snap && Array.isArray(snap.repos)) {
        priorSnapshots.push({ date, repos: snap.repos });
      }
    }
    annotatedRepos = computeRepoTrends(
      annotatedRepos,
      priorSnapshots,
      payload.statDate,
      new Set(archiveMap.keys())
    );

    const dailyPath = path.join(historyDir, `${payload.statDate}.json`);
    const dailySnapshot = {
      statDate: payload.statDate,
      updatedAt: nowIso,
      repos: annotatedRepos,
    };
    await fs.writeFile(dailyPath, JSON.stringify(dailySnapshot, null, 2) + '\n', 'utf-8');
  }

  const dirEntries = await fs.readdir(historyDir);
  const dailyFiles = [];
  for (const name of dirEntries) {
    const m = DAILY_FILE_RE.exec(name);
    if (!m) continue;
    const date = m[1];
    if (Number.isNaN(parseUtcDateMs(date))) continue;
    dailyFiles.push({ date, name, filePath: path.join(historyDir, name) });
  }

  // Load valid daily files
  const validDaily = [];
  for (const entry of dailyFiles) {
    const snap = await readJsonSafe(entry.filePath);
    if (!snap || !Array.isArray(snap.repos)) continue;
    validDaily.push({ ...entry, repos: snap.repos });
  }

  // Determine reference date (max of payload statDate and newest valid daily file date)
  let refDate = payloadDateValid ? payload.statDate : '';
  for (const entry of validDaily) {
    if (!refDate || entry.date > refDate) {
      refDate = entry.date;
    }
  }

  const retained = [];
  const expired = [];
  for (const entry of validDaily) {
    if (refDate && daysBetween(entry.date, refDate) > retentionDays) {
      expired.push(entry);
    } else {
      retained.push(entry);
    }
  }

  // Sort expired ascending so chronological merge is deterministic
  expired.sort((a, b) => a.date.localeCompare(b.date));

  for (const entry of expired) {
    if (archivedDates.has(entry.date)) continue;
    const seenToday = new Set();
    for (const repo of entry.repos) {
      const fullName = String(repo?.fullName || '').trim();
      if (!fullName) continue;
      const key = fullName.toLowerCase();
      if (seenToday.has(key)) continue;
      seenToday.add(key);
      const url = String(repo?.url || `https://github.com/${fullName}`).trim();
      const prev = archiveMap.get(key);
      if (!prev) {
        archiveMap.set(key, {
          fullName,
          url,
          firstSeen: entry.date,
          lastSeen: entry.date,
          appearances: 1,
        });
      } else {
        if (!prev.firstSeen || entry.date < prev.firstSeen) prev.firstSeen = entry.date;
        if (!prev.lastSeen || entry.date > prev.lastSeen) prev.lastSeen = entry.date;
        if (!prev.url && url) prev.url = url;
        prev.appearances += 1;
      }
    }
    archivedDates.add(entry.date);
  }

  const sortedItems = [...archiveMap.values()].sort(
    (a, b) =>
      b.lastSeen.localeCompare(a.lastSeen) ||
      b.appearances - a.appearances ||
      a.fullName.localeCompare(b.fullName)
  );

  const archiveData = {
    updatedAt: nowIso,
    retentionDays,
    totalArchivedRepos: sortedItems.length,
    archivedDates: [...archivedDates].sort(),
    items: sortedItems,
  };

  const archiveMd = renderArchiveMarkdown(archiveData);

  // Safe write order: persist archive artifacts BEFORE unlinking expired daily JSON files
  await fs.writeFile(archiveJsonPath, JSON.stringify(archiveData, null, 2) + '\n', 'utf-8');
  if (archiveDocPath) {
    await fs.mkdir(path.dirname(archiveDocPath), { recursive: true });
    await fs.writeFile(archiveDocPath, archiveMd, 'utf-8');
  }
  await fs.writeFile(path.join(historyDir, 'archive.md'), archiveMd, 'utf-8');

  // Remove expired daily JSON files now that archive is safely persisted
  for (const entry of expired) {
    await fs.unlink(entry.filePath);
  }

  // Build & write index.json sorted descending by date
  const dates = retained
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((entry) => {
      const sortedRepos = [...entry.repos].sort(
        (a, b) => (Number(b.starsToday) || 0) - (Number(a.starsToday) || 0)
      );
      const top = sortedRepos[0];
      return {
        date: entry.date,
        repoCount: entry.repos.length,
        topRepo: top?.fullName || '',
        topGain: Number(top?.starsToday) || 0,
      };
    });

  const latestDate = dates[0]?.date || refDate || '';
  const indexData = {
    updatedAt: nowIso,
    retentionDays,
    latestDate,
    totalDays: dates.length,
    archivedRepoCount: sortedItems.length,
    dates,
  };
  await fs.writeFile(
    path.join(historyDir, 'index.json'),
    JSON.stringify(indexData, null, 2) + '\n',
    'utf-8'
  );

  return {
    latestDate,
    retainedDays: dates.length,
    expiredFilesCount: expired.length,
    archivedRepoCount: sortedItems.length,
    annotatedRepos,
  };
}
