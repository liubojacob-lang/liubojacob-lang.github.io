import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { computeRepoTrends, daysBetween, syncRadarHistory } from './radar-archive.mjs';

async function runTests() {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'radar-archive-test-'));
  try {
    const historyDir = path.join(tmpRoot, 'history');
    const archiveDocPath = path.join(tmpRoot, 'docs', 'radar-archive.md');
    await fs.mkdir(historyDir, { recursive: true });

    // Sanity check daysBetween boundaries relative to 2026-12-29
    assert.equal(daysBetween('2026-10-01', '2026-12-29'), 89);
    assert.equal(daysBetween('2026-09-30', '2026-12-29'), 90);
    assert.equal(daysBetween('2026-09-29', '2026-12-29'), 91);
    assert.equal(daysBetween('2026-08-31', '2026-12-29'), 120);

    // Pre-existing archive entry to test dedup & appearance increment
    await fs.writeFile(
      path.join(historyDir, 'archive.json'),
      JSON.stringify({
        updatedAt: '2026-11-15T00:00:00.000Z',
        retentionDays: 90,
        totalArchivedRepos: 1,
        archivedDates: ['2026-08-15'],
        items: [
          {
            fullName: 'acme/shared-agent',
            url: 'https://github.com/acme/shared-agent',
            firstSeen: '2026-08-15',
            lastSeen: '2026-08-15',
            appearances: 1,
          },
        ],
      }),
      'utf-8'
    );

    const writeDay = async (date, repos) => {
      await fs.writeFile(
        path.join(historyDir, `${date}.json`),
        JSON.stringify({ statDate: date, updatedAt: `${date}T01:00:00.000Z`, repos }),
        'utf-8'
      );
    };

    // Day 120 (expired)
    await writeDay('2026-08-31', [
      { fullName: 'acme/shared-agent', url: 'https://github.com/acme/shared-agent', starsToday: 420 },
      { fullName: 'old-org/legacy-tool', url: 'https://github.com/old-org/legacy-tool', starsToday: 310 },
      // Duplicate inside the same day should only count once
      { fullName: 'old-org/legacy-tool', url: 'https://github.com/old-org/legacy-tool', starsToday: 300 },
    ]);

    // Day 91 (expired)
    await writeDay('2026-09-29', [
      { fullName: 'acme/shared-agent', url: 'https://github.com/acme/shared-agent', starsToday: 510 },
      { fullName: 'edge/day91-repo', url: 'https://github.com/edge/day91-repo', starsToday: 290 },
    ]);

    // Day 90 (MUST be retained)
    await writeDay('2026-09-30', [
      { fullName: 'keep/day90-exact', url: 'https://github.com/keep/day90-exact', starsToday: 600 },
    ]);

    // Day 89 (MUST be retained)
    await writeDay('2026-10-01', [
      { fullName: 'keep/day89-repo', url: 'https://github.com/keep/day89-repo', starsToday: 700 },
    ]);

    const payload = {
      updatedAt: '2026-12-30T01:00:00.000Z',
      statDate: '2026-12-29',
      repos: [
        { fullName: 'today/top-repo', url: 'https://github.com/today/top-repo', starsToday: 1200 },
      ],
    };

    const res1 = await syncRadarHistory({
      historyDir,
      archiveDocPath,
      payload,
      retentionDays: 90,
    });

    assert.equal(res1.latestDate, '2026-12-29');
    assert.equal(res1.retainedDays, 3); // 12-29, 10-01, 09-30
    assert.equal(res1.expiredFilesCount, 2); // 09-29, 08-31
    assert.equal(res1.archivedRepoCount, 3); // shared-agent, legacy-tool, day91-repo

    // Verify retained vs deleted files
    const filesAfter = await fs.readdir(historyDir);
    assert.ok(filesAfter.includes('2026-12-29.json'), 'today snapshot must exist');
    assert.ok(filesAfter.includes('2026-10-01.json'), 'day 89 snapshot must be retained');
    assert.ok(filesAfter.includes('2026-09-30.json'), 'day 90 exact snapshot must be retained');
    assert.ok(!filesAfter.includes('2026-09-29.json'), 'day 91 snapshot must be deleted');
    assert.ok(!filesAfter.includes('2026-08-31.json'), 'day 120 snapshot must be deleted');
    assert.ok(filesAfter.includes('archive.json'), 'archive.json must exist');
    assert.ok(filesAfter.includes('archive.md'), 'archive.md copy must exist');
    assert.ok(filesAfter.includes('index.json'), 'index.json must exist');

    // Verify deduplication & appearances count
    const archive = JSON.parse(await fs.readFile(path.join(historyDir, 'archive.json'), 'utf-8'));
    assert.equal(archive.items.length, 3);
    assert.deepEqual(archive.archivedDates, ['2026-08-15', '2026-08-31', '2026-09-29']);

    const shared = archive.items.find((i) => i.fullName === 'acme/shared-agent');
    assert.ok(shared);
    assert.equal(shared.firstSeen, '2026-08-15');
    assert.equal(shared.lastSeen, '2026-09-29');
    assert.equal(shared.appearances, 3);

    const legacy = archive.items.find((i) => i.fullName === 'old-org/legacy-tool');
    assert.ok(legacy);
    assert.equal(legacy.appearances, 1);

    const day91 = archive.items.find((i) => i.fullName === 'edge/day91-repo');
    assert.ok(day91);
    assert.equal(day91.firstSeen, '2026-09-29');
    assert.equal(day91.lastSeen, '2026-09-29');
    assert.equal(day91.appearances, 1);

    // Verify Markdown doc contains exact names/URLs and zero duplicate rows
    const docMd = await fs.readFile(archiveDocPath, 'utf-8');
    const webMd = await fs.readFile(path.join(historyDir, 'archive.md'), 'utf-8');
    assert.equal(docMd, webMd);
    assert.equal((docMd.match(/`acme\/shared-agent`/g) || []).length, 1);
    assert.equal((docMd.match(/`old-org\/legacy-tool`/g) || []).length, 1);
    assert.equal((docMd.match(/`edge\/day91-repo`/g) || []).length, 1);
    assert.ok(docMd.includes('https://github.com/acme/shared-agent'));
    assert.ok(docMd.includes('https://github.com/old-org/legacy-tool'));
    assert.ok(docMd.includes('https://github.com/edge/day91-repo'));
    assert.ok(!docMd.includes('keep/day90-exact'), 'day 90 repo must not be archived yet');
    assert.ok(!docMd.includes('keep/day89-repo'), 'day 89 repo must not be archived yet');

    // Verify index.json
    const index = JSON.parse(await fs.readFile(path.join(historyDir, 'index.json'), 'utf-8'));
    assert.deepEqual(
      index.dates.map((d) => d.date),
      ['2026-12-29', '2026-10-01', '2026-09-30']
    );
    assert.equal(index.totalDays, 3);
    assert.equal(index.archivedRepoCount, 3);

    // Scenario 4: Same-day rerun idempotency
    const res2 = await syncRadarHistory({
      historyDir,
      archiveDocPath,
      payload,
      retentionDays: 90,
    });
    assert.equal(res2.retainedDays, 3);
    assert.equal(res2.expiredFilesCount, 0);
    assert.equal(res2.archivedRepoCount, 3);

    const archiveAfter = JSON.parse(await fs.readFile(path.join(historyDir, 'archive.json'), 'utf-8'));
    assert.equal(archiveAfter.items.find((i) => i.fullName === 'acme/shared-agent').appearances, 3);
    assert.deepEqual(archiveAfter.archivedDates, ['2026-08-15', '2026-08-31', '2026-09-29']);

    // Scenario 5: Clean empty-archive initial state check
    const emptyDir = path.join(tmpRoot, 'empty-history');
    const emptyDoc = path.join(tmpRoot, 'empty-docs', 'radar-archive.md');
    const resEmpty = await syncRadarHistory({
      historyDir: emptyDir,
      archiveDocPath: emptyDoc,
      payload,
      retentionDays: 90,
    });
    assert.equal(resEmpty.retainedDays, 1);
    assert.equal(resEmpty.expiredFilesCount, 0);
    assert.equal(resEmpty.archivedRepoCount, 0);
    const emptyMd = await fs.readFile(emptyDoc, 'utf-8');
    assert.ok(emptyMd.includes('暂无超过 90 天的归档记录'));

    // Scenario 6: Trend computation (Day-1, 3-day streak, 7d repeater, brand-new entry)
    const day1Trends = computeRepoTrends(
      [{ fullName: 'a/one' }, { fullName: 'b/two' }],
      [],
      '2026-12-29',
      new Set()
    );
    assert.equal(day1Trends[0].hasHistoryContext, false);
    assert.equal(day1Trends[0].isNewEntry, false);
    assert.equal(day1Trends[0].streakDays, 1);
    assert.equal(day1Trends[0].appearances7d, 1);

    const multiTrends = computeRepoTrends(
      [
        { fullName: 'hot/streak3' },
        { fullName: 'wave/repeat7d' },
        { fullName: 'fresh/new-today' },
        { fullName: 'acme/old-archived' },
      ],
      [
        { date: '2026-12-28', repos: [{ fullName: 'hot/streak3' }] },
        { date: '2026-12-27', repos: [{ fullName: 'hot/streak3' }] },
        { date: '2026-12-24', repos: [{ fullName: 'wave/repeat7d' }] },
      ],
      '2026-12-29',
      new Set(['acme/old-archived'])
    );
    const byName = Object.fromEntries(multiTrends.map((r) => [r.fullName, r]));
    assert.deepEqual(
      { s: byName['hot/streak3'].streakDays, a: byName['hot/streak3'].appearances7d, n: byName['hot/streak3'].isNewEntry, h: byName['hot/streak3'].hasHistoryContext },
      { s: 3, a: 3, n: false, h: true }
    );
    assert.deepEqual(
      { s: byName['wave/repeat7d'].streakDays, a: byName['wave/repeat7d'].appearances7d, n: byName['wave/repeat7d'].isNewEntry },
      { s: 1, a: 2, n: false }
    );
    assert.deepEqual(
      { s: byName['fresh/new-today'].streakDays, a: byName['fresh/new-today'].appearances7d, n: byName['fresh/new-today'].isNewEntry },
      { s: 1, a: 1, n: true }
    );
    assert.equal(byName['acme/old-archived'].isNewEntry, false);

    console.log('ALL RADAR ARCHIVE TESTS PASSED (6/6 scenarios verified)');
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
