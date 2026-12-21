import assert from 'node:assert/strict';
import test from 'node:test';
import dataset from '../src/data/dataset.json' with { type: 'json' };
import { findVisualPlate, withVisualStats } from '../src/lib/visualsCatalog.ts';
import { councilAgencyLabels } from '../src/lib/councilAgency.ts';
import { councilShortCue, sessionText, ratioToDateLabel, renderFeedMarkup, renderMobileTimelineMarkup, renderRoadmapMarkup } from '../src/lib/roadmap.ts';

test('vocabulary labels use the plotted years and topics, excluding historical reports', () => {
  const plate = findVisualPlate('vocabulary-shift');
  const data = { years: [2025, 2026, 2027], matrixRows: [{}, {}] };
  const { desc, seoDescription } = withVisualStats(plate, data);
  assert.match(desc, /主要2論点の3年間/);
  assert.match(seoDescription, /2025年から2027年までの3年間/);
  assert.equal(withVisualStats(plate, { ...data, years: [] }), plate);
});

test('all council labels agree with both official URLs', () => {
  const agencies = new Map([
    ['www.mext.go.jp', ['文部科学省 公開資料', '文科省公式']],
    ['www8.cao.go.jp', ['内閣府 公開資料', '内閣府公式']],
    ['www5.cao.go.jp', ['内閣府 公開資料', '内閣府公式']],
    ['www.cas.go.jp', ['内閣官房 公開資料', '内閣官房公式']],
    ['www.chisou.go.jp', ['内閣官房 公開資料', '内閣官房公式']],
    ['www.digital.go.jp', ['デジタル庁 公開資料', 'デジタル庁公式']],
    ['www.mof.go.jp', ['財務省 公開資料', '財務省公式']],
    ['warp.ndl.go.jp', ['国立国会図書館 WARP 収録', 'WARP 答申等一覧']],
    ['kokkai.ndl.go.jp', ['国会会議録・公式審議記録', '国会会議録']],
  ]);
  assert.ok(dataset.councils.length >= 70);
  for (const council of dataset.councils) {
    const { source, link } = councilAgencyLabels(council);
    for (const url of [council.indexUrl, council.gijiListUrl]) {
      assert.deepEqual([source, link], agencies.get(new URL(url).hostname), council.id);
    }
  }
});

test('missing, invalid or unfamiliar council URLs never imply MEXT', () => {
  for (const indexUrl of [undefined, 'broken', 'https://www.mext.go.jp.example.org/', 'https://unknown.go.jp/']) {
    assert.deepEqual(councilAgencyLabels({ indexUrl }), { source: '公式資料', link: '公式ページ' });
  }
});

test('feed flags only stale summaries', () => {
  const sample = dataset.meetings.find(m => m.hasDetailedSummary && m.minutesStatus !== 'scheduled');
  for (const summaryStale of [false, true]) {
    const markup = renderFeedMarkup({ meetings: [{ ...sample, summaryStale }], todayIso: sample.date });
    assert.equal(markup.includes('要再確認'), summaryStale);
  }
});

test('scrubbing across every adjacent year stays monotonic, including both pads', () => {
  const todayIso = dataset.collectedAt.slice(0, 10);
  const items = dataset.meetings.filter(m => m.minutesStatus !== 'scheduled' && m.date);
  const markup = renderRoadmapMarkup({
    rows: [{ title: '全期間', items: [items.at(-1), items.findLast(m => m.date >= '2001'), items[0]], href: '/', phase: '', sub: '', stageIdx: 0 }],
    phases: dataset.phases, todayIso, axis: 'theme', windowMode: 'all', leftHeaderLabel: 'テーマ',
  });
  const segments = JSON.parse(markup.match(/data-segments="([^"]+)"/)[1].replaceAll('&quot;', '"'));
  assert.equal(new Date(segments[0].t0).getUTCFullYear(), 2001);
  assert.equal(segments.length, Number(todayIso.slice(0, 4)) - 2001 + 1);
  assert.doesNotMatch(markup, /data-meeting-id="old-/);
  const at = ratio => {
    const label = ratioToDateLabel(ratio, { segments });
    const [year, month, day] = label.split(/[./]/).map(Number);
    return Date.UTC(year, month - 1, day);
  };
  for (let i = 1; i < segments.length; i++) {
    const prev = segments[i - 1];
    const next = segments[i];
    assert.ok(prev.r1 < next.r0);
    const dates = [prev.r1, prev.r1 + 1e-8, (prev.r1 + next.r0) / 2, next.r0 - 1e-8, next.r0].map(at);
    assert.equal(dates[0], prev.t1);
    assert.equal(dates.at(-1), next.t0);
    assert.deepEqual(dates, [...dates].sort((a, b) => a - b));
  }
});

test('all four historical councils use document labels and short cues', () => {
  const group = dataset.councilGroups.find(g => g.id === 'historical');
  assert.equal(group.name, '旧審議会（〜2000）');
  assert.deepEqual(group.councilIds.map(id => councilShortCue(id, '')), ['旧中教審', '旧大学審', '旧教養審', '旧学術審']);
  const reports = dataset.meetings.filter(m => group.councilIds.includes(m.councilId));
  assert.equal(reports.length, 60);
  for (const m of reports) assert.equal(sessionText(m), m.termLabel);
});

test('history shows the entire range and brings old councils to the top', () => {
  const todayIso = dataset.collectedAt.slice(0, 10);
  const items = dataset.meetings.filter(m => m.councilId === 'old-chukyo');
  const markup = renderRoadmapMarkup({
    rows: [
      { id: 'modern', title: '現行', items: [dataset.meetings.find(m => m.minutesStatus === 'published')] },
      { id: 'old-chukyo', title: '旧中教審', items },
    ],
    phases: dataset.phases, todayIso, axis: 'council', windowMode: 'history', leftHeaderLabel: '会議体',
  });
  const segments = JSON.parse(markup.match(/data-segments="([^"]+)"/)[1].replaceAll('&quot;', '"'));
  assert.equal(new Date(segments[0].t0).getUTCFullYear(), 1953);
  assert.equal(segments.length, Number(todayIso.slice(0, 4)) - 1953 + 1);
  assert.ok(markup.indexOf('旧中教審') < markup.indexOf('現行'));
  assert.match(markup, /data-meeting-id="old-chukyo-1309492"/);
  assert.doesNotMatch(markup, /第0回/);
});

test('mobile history opens on the first available report and its theme', () => {
  const latestMeeting = dataset.meetings.find(m => m.minutesStatus === 'published');
  const markup = renderMobileTimelineMarkup({
    rows: [
      { title: '現行のみ', items: [latestMeeting] },
      { title: '将来像', items: dataset.meetings.filter(m => m.councilId === 'old-chukyo') },
    ],
    phases: dataset.phases, todayIso: dataset.collectedAt.slice(0, 10), axis: 'theme',
    windowMode: 'history', latestMeeting,
  });
  assert.ok(markup.indexOf('将来像') < markup.indexOf('現行のみ'));
  assert.match(markup, /data-peek-meeting-id="old-chukyo-1309413"/);
});
