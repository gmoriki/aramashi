import assert from 'node:assert/strict';
import test from 'node:test';
import dataset from '../src/data/dataset.json' with { type: 'json' };
import { councilAgencyLabels } from '../src/lib/councilAgency.ts';
import { ratioToDateLabel, renderFeedMarkup, renderRoadmapMarkup } from '../src/lib/roadmap.ts';

test('all council labels agree with both official URLs', () => {
  const agencies = new Map([
    ['www.mext.go.jp', ['文部科学省 公開資料', '文科省公式']],
    ['www8.cao.go.jp', ['内閣府 公開資料', '内閣府公式']],
    ['www5.cao.go.jp', ['内閣府 公開資料', '内閣府公式']],
    ['www.cas.go.jp', ['内閣官房 公開資料', '内閣官房公式']],
    ['www.chisou.go.jp', ['内閣官房 公開資料', '内閣官房公式']],
    ['www.digital.go.jp', ['デジタル庁 公開資料', 'デジタル庁公式']],
    ['www.mof.go.jp', ['財務省 公開資料', '財務省公式']],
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
    rows: [{ title: '全期間', items: [items.at(-1), items[0]], href: '/', phase: '', sub: '', stageIdx: 0 }],
    phases: dataset.phases, todayIso, axis: 'theme', windowMode: 'all', leftHeaderLabel: 'テーマ',
  });
  const segments = JSON.parse(markup.match(/data-segments="([^"]+)"/)[1].replaceAll('&quot;', '"'));
  assert.ok(segments.length > 2);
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
