import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dataset, formatDateTimeShort, getThemeMap, withBase } from './data';

export type UpdateKind = 'summary' | 'materials' | 'minutes' | 'scheduled';
export type UpdateSourceType = 'curated' | 'official';
export type UpdateSubKind = 'meeting' | 'law';

export interface UpdateKindMeta {
  kind: UpdateKind;
  sourceType: UpdateSourceType;
  label: string;
  shortLabel: string;
  actionLabel: string;
  description: string;
}

export const UPDATE_KINDS: UpdateKind[] = ['summary', 'materials', 'minutes', 'scheduled'];

export const UPDATE_KIND_META: Record<UpdateKind, UpdateKindMeta> = {
  summary: {
    kind: 'summary',
    sourceType: 'curated',
    label: '要点整理',
    shortLabel: '要点整理',
    actionLabel: '要点・確認事項を整理',
    description: '配布資料や議事録を読み解き、要点・前回差分・確認事項を構造化した会議',
  },
  materials: {
    kind: 'materials',
    sourceType: 'official',
    label: '新着資料',
    shortLabel: '新着資料',
    actionLabel: '配布資料を公開',
    description: '会議が開かれ配布資料が公開されたもの（公式議事録は未公開）',
  },
  minutes: {
    kind: 'minutes',
    sourceType: 'official',
    label: '議事録公開',
    shortLabel: '議事録',
    actionLabel: '公式議事録を公開',
    description: '公式の議事録または議事要旨が公開された会議',
  },
  scheduled: {
    kind: 'scheduled',
    sourceType: 'official',
    label: '予定・法令',
    shortLabel: '予定・法令',
    actionLabel: '開催予定・法令施行',
    description: '今後の開催予定および主要法令の改正・施行',
  },
};

export interface UpdateEventItem {
  key: string;
  kind: UpdateKind;
  sourceType: UpdateSourceType;
  subKind?: UpdateSubKind;
  eventDate: string;
  eventTime?: string;
  councilName: string;
  actionText: string;
  headline: string;
  href: string;
  external: boolean;
  meetingDate?: string;
  sessionLabel?: string;
  docCount: number;
  hasDiff: boolean;
  actionCount: number;
  departments: string[];
  metaNotes: string[];
  themes: { slug: string; shortTitle: string }[];
}

export interface UpdateKindCounts {
  all: number;
  summary: number;
  materials: number;
  minutes: number;
  scheduled: number;
}

export interface UpdateCluster {
  id: string;
  date: string;
  kind: UpdateKind;
  sourceType: UpdateSourceType;
  count: number;
  isBundled: boolean;
  summaryTitle: string;
  summaryNote?: string;
  items: UpdateEventItem[];
}

export interface UpdateDayGroup {
  date: string;
  dateLabel: string;
  counts: UpdateKindCounts;
  clusters: UpdateCluster[];
  items: UpdateEventItem[];
}

export interface UpdatesFeedData {
  collectedAt: string;
  collectedLabel: string;
  latestUpdateKey: string;
  latestDate: string;
  latestDateLabel: string;
  latestCounts: UpdateKindCounts;
  recent14Counts: UpdateKindCounts;
  totalCounts: UpdateKindCounts;
  windowStart: string;
  days: UpdateDayGroup[];
  quickItems: UpdateEventItem[];
}

const WEEKDAYS_JA = ['日', '月', '火', '水', '木', '金', '土'];

function formatJapaneseDateWithWeekday(iso: string, referenceYear: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return iso;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  const wd = WEEKDAYS_JA[d.getUTCDay()] || '';
  if (m[1] !== referenceYear) {
    return `${year}年${month}月${day}日（${wd}）`;
  }
  return `${month}月${day}日（${wd}）`;
}

function shiftIsoDays(iso: string, deltaDays: number): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '2026-01-01';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays));
  return d.toISOString().slice(0, 10);
}

function emptyCounts(): UpdateKindCounts {
  return { all: 0, summary: 0, materials: 0, minutes: 0, scheduled: 0 };
}

function addCount(counts: UpdateKindCounts, kind: UpdateKind): void {
  counts.all += 1;
  counts[kind] += 1;
}

interface RawLawItem {
  lawId: string;
  title: string;
  category?: string;
  officialUrl?: string;
  latestEnforcementDate?: string;
  themes?: string[];
  revisions?: {
    enforcementDate?: string;
    amendmentLawTitle?: string;
    amendmentLawNum?: string;
  }[];
}

function loadTrackedLaws(): RawLawItem[] {
  const candidates: Array<string | URL> = [
    path.resolve(process.cwd(), 'public/api/v1/regulatory.json'),
    path.resolve(process.cwd(), 'data/raw/regulatory_raw.json'),
    new URL('../../public/api/v1/regulatory.json', import.meta.url),
    new URL('../../data/raw/regulatory_raw.json', import.meta.url),
  ];
  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      if (Array.isArray(parsed.laws)) return parsed.laws as RawLawItem[];
    } catch {
      // ignore and fall through
    }
  }
  return [];
}

function extractSessionLabel(sessionNumber: number, heading: string): string | undefined {
  if (sessionNumber > 0) return `第${sessionNumber}回`;
  const m = heading.match(/第[0-9０-９]+回/);
  return m ? m[0] : undefined;
}

function buildSummaryActionText(hasDiff: boolean, actionCount: number): string {
  if (hasDiff && actionCount > 0) return '要点・前回差分・確認事項を整理';
  if (hasDiff) return '要点・前回差分を整理';
  if (actionCount > 0) return '要点・確認事項を整理';
  return '要点を整理';
}

function buildClusterSummary(
  kind: UpdateKind,
  items: UpdateEventItem[],
): { summaryTitle: string; summaryNote?: string } {
  const n = items.length;
  if (kind === 'summary') {
    const diffCount = items.filter((i) => i.hasDiff).length;
    const totalActions = items.reduce((acc, i) => acc + i.actionCount, 0);
    const notes: string[] = [];
    if (diffCount > 0) notes.push(`前回差分あり ${diffCount}件`);
    if (totalActions > 0) notes.push(`確認事項 計${totalActions}件`);
    return {
      summaryTitle: `あらましが ${n}件の会議に要点・確認事項を整理`,
      summaryNote: notes.length > 0 ? notes.join(' · ') : undefined,
    };
  }
  if (kind === 'materials') {
    const totalDocs = items.reduce((acc, i) => acc + i.docCount, 0);
    return {
      summaryTitle: `${n}件の会議で配布資料が公開`,
      summaryNote: totalDocs > 0 ? `計 ${totalDocs}件の資料 · 議事録待ち` : '議事録待ち',
    };
  }
  if (kind === 'minutes') {
    return {
      summaryTitle: `${n}件の会議で公式議事録が公開`,
      summaryNote: '発言録・要旨が確定',
    };
  }
  const hasLaw = items.some((i) => i.subKind === 'law');
  const meetingItems = items.filter((i) => i.subKind !== 'law');
  const hasMeeting = meetingItems.length > 0;
  const hasUpcoming = meetingItems.some((i) => i.actionText === '開催予定');
  const hasPendingMaterials = meetingItems.some((i) => i.actionText !== '開催予定');
  if (hasLaw && hasMeeting) {
    if (hasUpcoming && !hasPendingMaterials) {
      return { summaryTitle: `開催予定と法令施行が ${n}件` };
    }
    if (!hasUpcoming && hasPendingMaterials) {
      return { summaryTitle: `資料未公開の会議と法令施行が ${n}件` };
    }
    return { summaryTitle: `開催予定・資料未公開と法令施行が ${n}件` };
  }
  if (hasLaw) {
    return { summaryTitle: `主要法令の改正・施行が ${n}件` };
  }
  if (hasUpcoming && hasPendingMaterials) {
    return { summaryTitle: `開催予定・資料未公開の会議が ${n}件` };
  }
  if (hasPendingMaterials) {
    return { summaryTitle: `${n}件の開催済会議が資料未公開` };
  }
  return { summaryTitle: `${n}件の開催予定を登録` };
}

let cachedFeed: UpdatesFeedData | null = null;

export function buildUpdatesFeed(): UpdatesFeedData {
  if (cachedFeed) return cachedFeed;

  const collectedAt = dataset.recentUpdates?.collectedAt || dataset.collectedAt || dataset.generatedAt || '';
  const collectedDate = collectedAt.slice(0, 10) || dataset.stats.maxDate || '2026-12-07';
  const referenceYear = collectedDate.slice(0, 4);
  const windowStart = shiftIsoDays(collectedDate, -120);
  const recent14Start = shiftIsoDays(collectedDate, -14);
  const themeMap = getThemeMap();

  const events: UpdateEventItem[] = [];

  for (const m of dataset.meetings) {
    const meetingThemes = (m.themes || [])
      .map((slug) => {
        const t = themeMap.get(slug);
        return t ? { slug: t.slug, shortTitle: t.shortTitle } : null;
      })
      .filter((t): t is { slug: string; shortTitle: string } => Boolean(t))
      .slice(0, 2);

    const sessionLabel = extractSessionLabel(m.sessionNumber, m.heading);
    const docCount = Array.isArray(m.documents) ? m.documents.length : 0;
    const departments = Array.isArray(m.departments) ? m.departments.slice(0, 2) : [];
    const hasDiff = Boolean(m.diffFromPrevious?.hasDiff);
    const actionCount = Array.isArray(m.actionItems) ? m.actionItems.length : 0;

    // 1. あらましによる要点整理（enrichedAt がある会議）
    if (m.hasDetailedSummary && m.enrichedAt) {
      const eventDate = m.enrichedAt.slice(0, 10);
      const timeMatch = m.enrichedAt.match(/T(\d{2}:\d{2})/);
      const metaNotes: string[] = [];
      if (hasDiff) metaNotes.push('前回差分');
      if (actionCount > 0) metaNotes.push(`確認事項 ${actionCount}件`);
      events.push({
        key: `summary:${m.id}:${eventDate}`,
        kind: 'summary',
        sourceType: 'curated',
        subKind: 'meeting',
        eventDate,
        eventTime: timeMatch ? timeMatch[1] : undefined,
        councilName: m.councilName,
        actionText: buildSummaryActionText(hasDiff, actionCount),
        headline: m.headline || m.heading,
        href: withBase(`/meetings/${m.id}/`),
        external: false,
        meetingDate: m.date,
        sessionLabel,
        docCount,
        hasDiff,
        actionCount,
        departments,
        metaNotes,
        themes: meetingThemes,
      });
    }

    // 2〜4. 公的機関の一次更新（直近120日 + 今後の予定／直近14日以内の未公開回）
    if (m.minutesStatus === 'scheduled') {
      // 過去の未更新ステータス（例: 数年前の開催案内のみ残存）は将来予定として扱わない
      if (m.date && m.date >= recent14Start) {
        const isFutureOrToday = m.date >= collectedDate;
        events.push({
          key: `scheduled:${m.id}:${isFutureOrToday ? 'upcoming' : 'pending_materials'}`,
          kind: 'scheduled',
          sourceType: 'official',
          subKind: 'meeting',
          eventDate: m.date,
          councilName: m.councilName,
          actionText: isFutureOrToday ? '開催予定' : '開催済（資料未公開）',
          headline: m.headline || m.heading,
          href: withBase(`/meetings/${m.id}/`),
          external: false,
          meetingDate: m.date,
          sessionLabel,
          docCount,
          hasDiff: false,
          actionCount: 0,
          departments,
          metaNotes: m.noticeUrl ? ['開催案内あり'] : [],
          themes: meetingThemes,
        });
      }
    } else if (m.minutesStatus === 'pending' || m.minutesStatus === 'materials_only') {
      if (m.date && m.date >= windowStart) {
        events.push({
          key: `materials:${m.id}`,
          kind: 'materials',
          sourceType: 'official',
          subKind: 'meeting',
          eventDate: m.date,
          councilName: m.councilName,
          actionText:
            m.minutesStatus === 'materials_only'
              ? '配布資料を公開（議事録なし）'
              : '配布資料を公開（議事録待ち）',
          headline: m.headline || m.heading,
          href: withBase(`/meetings/${m.id}/`),
          external: false,
          meetingDate: m.date,
          sessionLabel,
          docCount,
          hasDiff: false,
          actionCount: 0,
          departments,
          metaNotes: m.hasDetailedSummary ? ['要点整理済'] : [],
          themes: meetingThemes,
        });
      }
    } else if (m.minutesStatus === 'published') {
      const detectedIso = m.minutesPublishedAt || m.minutesDetectedAt || '';
      const detectedDate = detectedIso.slice(0, 10);
      const eventDate = detectedDate || m.date;
      if (eventDate && eventDate >= windowStart) {
        const minType = m.minutesType || '議事録';
        const timeMatch = detectedIso.match(/T(\d{2}:\d{2})/);
        const metaNotes: string[] = [];
        if (m.hasDetailedSummary) metaNotes.push('要点整理済');
        if (!detectedDate) metaNotes.push('開催日基準');
        events.push({
          key: `minutes:${m.id}:${eventDate}`,
          kind: 'minutes',
          sourceType: 'official',
          subKind: 'meeting',
          eventDate,
          eventTime: timeMatch ? timeMatch[1] : undefined,
          councilName: m.councilName,
          actionText: `${minType}を公開`,
          headline: m.headline || m.heading,
          href: withBase(`/meetings/${m.id}/`),
          external: false,
          meetingDate: m.date,
          sessionLabel,
          docCount,
          hasDiff: false,
          actionCount: 0,
          departments,
          metaNotes,
          themes: meetingThemes,
        });
      }
    }
  }

  // 4b. 主要法令の改正・施行（直近120日）
  const laws = loadTrackedLaws();
  for (const law of laws) {
    const enfDate = law.latestEnforcementDate || '';
    if (!enfDate || enfDate < windowStart) continue;
    const latestRev = Array.isArray(law.revisions) && law.revisions.length > 0 ? law.revisions[0] : null;
    const lawThemes = (law.themes || [])
      .map((slug) => {
        const t = themeMap.get(slug);
        return t ? { slug: t.slug, shortTitle: t.shortTitle } : null;
      })
      .filter((t): t is { slug: string; shortTitle: string } => Boolean(t))
      .slice(0, 2);
    events.push({
      key: `law:${law.lawId}:${enfDate}`,
      kind: 'scheduled',
      sourceType: 'official',
      subKind: 'law',
      eventDate: enfDate,
      councilName: 'e-Gov 法令検索',
      actionText: '法令改正・施行',
      headline: latestRev?.amendmentLawTitle
        ? `${law.title}（${latestRev.amendmentLawTitle}）`
        : `${law.title} の改正施行`,
      href: law.officialUrl || 'https://laws.e-gov.go.jp/',
      external: true,
      docCount: 0,
      hasDiff: false,
      actionCount: 0,
      departments: [],
      metaNotes: [law.category || '法令', '施行'],
      themes: lawThemes,
    });
  }

  const kindOrder: Record<UpdateKind, number> = {
    summary: 0,
    materials: 1,
    scheduled: 2,
    minutes: 3,
  };

  events.sort((a, b) => {
    if (a.eventDate !== b.eventDate) return b.eventDate.localeCompare(a.eventDate);
    if (a.kind !== b.kind) return kindOrder[a.kind] - kindOrder[b.kind];
    if (a.eventTime && b.eventTime && a.eventTime !== b.eventTime) {
      return b.eventTime.localeCompare(a.eventTime);
    }
    return a.councilName.localeCompare(b.councilName, 'ja');
  });

  const totalCounts = emptyCounts();
  const recent14Counts = emptyCounts();
  const byDate = new Map<string, { date: string; dateLabel: string; counts: UpdateKindCounts; items: UpdateEventItem[] }>();

  for (const ev of events) {
    addCount(totalCounts, ev.kind);
    if (ev.eventDate >= recent14Start) {
      addCount(recent14Counts, ev.kind);
    }
    let group = byDate.get(ev.eventDate);
    if (!group) {
      group = {
        date: ev.eventDate,
        dateLabel: formatJapaneseDateWithWeekday(ev.eventDate, referenceYear),
        counts: emptyCounts(),
        items: [],
      };
      byDate.set(ev.eventDate, group);
    }
    addCount(group.counts, ev.kind);
    group.items.push(ev);
  }

  const days: UpdateDayGroup[] = Array.from(byDate.values())
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((group) => {
      const clusters: UpdateCluster[] = [];
      for (const kind of UPDATE_KINDS) {
        const itemsOfKind = group.items.filter((ev) => ev.kind === kind);
        if (itemsOfKind.length === 0) continue;
        const isBundled = itemsOfKind.length >= 2;
        const { summaryTitle, summaryNote } = isBundled
          ? buildClusterSummary(kind, itemsOfKind)
          : { summaryTitle: itemsOfKind[0].actionText, summaryNote: undefined };
        clusters.push({
          id: `${group.date}:${kind}`,
          date: group.date,
          kind,
          sourceType: UPDATE_KIND_META[kind].sourceType,
          count: itemsOfKind.length,
          isBundled,
          summaryTitle,
          summaryNote,
          items: itemsOfKind,
        });
      }
      return {
        date: group.date,
        dateLabel: group.dateLabel,
        counts: group.counts,
        clusters,
        items: group.items,
      };
    });

  // Quick popover items: up to 3 latest curated summaries + up to 3 latest official moves
  const quickSummaries = events.filter((e) => e.kind === 'summary').slice(0, 3);
  const quickOfficial = events.filter((e) => e.kind !== 'summary').slice(0, 3);
  const quickItems = [...quickSummaries, ...quickOfficial];

  const latestDay = days[0];
  const latestDate = latestDay?.date || collectedDate;
  const fingerprintSource = [
    dataset.recentUpdates?.latestEnrichedAt || '',
    ...events.map((ev) => `${ev.key}|${ev.eventDate}|${ev.eventTime || ''}|${ev.actionText}`),
  ].join('\n');
  const feedDigest = crypto.createHash('sha256').update(fingerprintSource).digest('hex').slice(0, 12);
  const latestUpdateKey = `${latestDate}#${feedDigest}`;

  cachedFeed = {
    collectedAt,
    collectedLabel: formatDateTimeShort(collectedAt),
    latestUpdateKey,
    latestDate,
    latestDateLabel: latestDay?.dateLabel || formatJapaneseDateWithWeekday(collectedDate, referenceYear),
    latestCounts: latestDay?.counts || emptyCounts(),
    recent14Counts,
    totalCounts,
    windowStart,
    days,
    quickItems,
  };

  return cachedFeed;
}
