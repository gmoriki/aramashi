import fs from 'node:fs';
import rawDataset from '../data/dataset.json';

export interface MeetingDoc {
  title: string;
  url: string;
  size: string;
  note: string;
}

export interface ReferenceLink {
  title: string;
  url: string;
  note?: string;
}

export interface DiffEvidenceSide {
  title?: string;
  url: string;
  pdfPage?: number;
}

export interface DiffEvidence {
  pointIndex: number;
  previous?: DiffEvidenceSide;
  current?: DiffEvidenceSide;
}

export interface MeetingDiff {
  hasDiff: boolean;
  previousRef: string;
  previousMeetingId?: string;
  points: string[];
  evidence?: DiffEvidence[];
}

export interface ActionItem {
  dept: string;
  action: string;
  deadline: string;
}

export interface MeetingUpdate {
  kind: 'minutes' | 'materials' | 'summary';
  detectedAt: string;
  revision: string;
}

export interface Meeting {
  id: string;
  councilId: string;
  councilName: string;
  councilFullName: string;
  councilCategory: string;
  sessionNumber: number;
  termLabel?: string | null;
  date: string;
  heading: string;
  headline: string;
  hasDetailedSummary: boolean;
  summaryStale?: boolean;
  enrichedAt?: string | null;
  minutesDetectedAt?: string | null;
  minutesPublishedAt?: string | null;
  latestUpdate?: MeetingUpdate | null;
  summary: string[];
  phase: string;
  departments: string[];
  themes: string[];
  agenda: string[];
  minutesStatus: 'pending' | 'published' | 'scheduled' | 'materials_only' | string;
  minutesType: string | null;
  noticeUrl: string | null;
  materialsUrl: string | null;
  minutesUrl: string | null;
  sourceIndexUrl: string | null;
  sourceArchive?: string | null;
  diffFromPrevious: MeetingDiff;
  actionItems: ActionItem[];
  documents: MeetingDoc[];
  referenceLinks?: ReferenceLink[];
  minutesHighlights: string[];
}

export interface CouncilGroup {
  id: string;
  parent: string;
  name: string;
  description: string;
  officialUrl: string;
  councilIds: string[];
}

export interface CouncilInfo {
  id: string;
  groupId: string;
  role: string;
  shortLabel?: string;
  name: string;
  fullName: string;
  indexUrl: string;
  gijiListUrl?: string;
  category: string;
  summary: string;
  meetingCount: number;
  pendingCount: number;
  latestDate: string;
  earliestDate?: string;
  latestSession: number | null;
}

export interface PolicyTheme {
  slug: string;
  title: string;
  shortTitle: string;
  stage: string;
  description: string;
  departments: string[];
  dietLink: string;
  nextMilestone?: {
    date: string;
    label: string;
  };
  meetingIds: string[];
  meetingCount: number;
  latestDate: string;
  earliestDate?: string;
}

export interface RecentUpdateItem {
  id: string;
  kind: 'summary' | 'meeting' | string;
  councilName: string;
  heading: string;
  date: string;
  headline: string;
  enrichedAt?: string;
}

export interface RecentUpdateDay {
  date: string;
  count: number;
  items: RecentUpdateItem[];
}

export interface RecentMeetingItem {
  id: string;
  councilName: string;
  heading: string;
  date: string;
  headline: string;
  hasDetailedSummary: boolean;
}

export interface DailyActivityPoint {
  date: string;
  meetingCount: number;
  detailedCount: number;
  basicCount: number;
}

export interface RecentUpdates {
  collectedAt: string;
  latestEnrichedAt: string;
  latestEnrichedDate: string;
  latestMeetingDate: string;
  coverage?: {
    year: string;
    total: number;
    detailed: number;
    pct: number;
  };
  daily14?: DailyActivityPoint[];
  days: RecentUpdateDay[];
  recentMeetings: RecentMeetingItem[];
}

export interface Dataset {
  site: {
    title: string;
    subtitle: string;
    disclaimer: string;
  };
  generatedAt: string;
  collectedAt: string;
  recentUpdates?: RecentUpdates;
  stats: {
    meetingCount: number;
    detailedCount: number;
    pendingMinutesCount: number;
    materialsOnlyCount?: number;
    publishedMinutesCount: number;
    scheduledCount?: number;
    councilCount: number;
    documentCount: number;
    minDate?: string;
    maxDate?: string;
    years?: string[];
  };
  councilGroups: CouncilGroup[];
  councils: CouncilInfo[];
  phases: string[];
  departments: string[];
  themes: PolicyTheme[];
  coverage?: {
    policySummary: string;
    parentIndexes: { id: string; name: string; url: string }[];
    pendingLaunch: { path: string; name: string; reason: string }[];
    excludedCount: number;
    excludedByCategory: { category: string; count: number; examples: string[] }[];
  };
  meetings: Meeting[];
}

export const dataset = rawDataset as Dataset;

export function withBase(path: string): string {
  const base = import.meta.env.BASE_URL || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const cleanPath = path.startsWith('/') ? path.slice(1) : path;
  return `${normalizedBase}${cleanPath}`;
}

export function formatDateShort(iso: string): string {
  if (!iso) return '日付未記載';
  const [y, m, d] = iso.split('-');
  if (!y || !m || !d) return iso;
  return `${y}.${m}.${d}`;
}

export function formatDateMonthDay(iso: string): string {
  if (!iso) return '—';
  const [, m, d] = iso.split('-');
  if (!m || !d) return iso;
  return `${m}.${d}`;
}

export function formatDateJa(iso: string): string {
  if (!iso) return '日付未記載';
  const [y, m, d] = iso.split('-');
  if (!y || !m || !d) return iso;
  return `${y}年${Number(m)}月${Number(d)}日`;
}

export function formatMonthDayJa(iso: string): string {
  if (!iso) return '—';
  const [, m, d] = iso.split('-');
  if (!m || !d) return iso;
  return `${Number(m)}月${Number(d)}日`;
}

export function formatDateTimeShort(iso: string): string {
  if (!iso) return '—';
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return formatDateShort(iso.slice(0, 10));
  return `${Number(m[2])}/${Number(m[3])} ${m[4]}:${m[5]}`;
}

export function getThemeMap(): Map<string, PolicyTheme> {
  return new Map(dataset.themes.map((t) => [t.slug, t]));
}

/** Escape JSON safely for embedding inside `<script type="application/json">` (prevents `</script>` breakout). */
export function safeJsonForScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export interface PublicCommentItem {
  url: string;
  title: string;
  description: string;
  status: 'open' | 'result' | string;
  publishedAt: string;
  themes: string[];
  deadlineDate?: string;
  resultDate?: string;
  opinionCount?: string;
  ministryDept?: string;
}

export interface LawRevisionItem {
  revisionId: string;
  enforcementDate: string;
  promulgateDate: string;
  amendmentLawNum: string;
  amendmentLawTitle: string;
  status: string;
}

export interface TrackedLawItem {
  lawId: string;
  title: string;
  category: string;
  themes: string[];
  officialUrl: string;
  latestEnforcementDate: string;
  revisionCountCaptured: number;
  revisions: LawRevisionItem[];
}

function parsePcmMeta(desc: string): {
  deadlineDate?: string;
  resultDate?: string;
  opinionCount?: string;
  ministryDept?: string;
} {
  const plain = String(desc || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  const pick = (re: RegExp) => {
    const m = plain.match(re);
    return m?.[1]?.trim() || undefined;
  };
  const rawDeadline = pick(/受付締切日時\s*[:：]\s*([0-9/\-\s:]+)/);
  const deadlineDate = rawDeadline ? rawDeadline.trim().slice(0, 10).replace(/\//g, '.') : undefined;
  const rawResult = pick(/結果の公示日\s*[:：]\s*([0-9/\-]+)/);
  const resultDate = rawResult ? rawResult.trim().slice(0, 10).replace(/\//g, '.') : undefined;
  const rawCount = pick(/提出意見数\s*[:：]\s*([0-9,]+)/);
  const opinionCount = rawCount ? Number(rawCount.replace(/,/g, '')).toLocaleString('ja-JP') : undefined;
  const rawDept = pick(/問合せ先[^:：]*[:：]\s*([^\n]+)/);
  const ministryDept = rawDept ? rawDept.replace(/\s*電話.*$/, '').trim() : undefined;
  return { deadlineDate, resultDate, opinionCount, ministryDept };
}

let cachedRegulatory: { publicComments: PublicCommentItem[]; laws: TrackedLawItem[] } | null = null;

export function loadRegulatoryData(): { publicComments: PublicCommentItem[]; laws: TrackedLawItem[] } {
  if (cachedRegulatory) return cachedRegulatory;
  const candidates = [
    // Astro の静的ビルドでは import.meta.url が出力先のチャンクを指す。
    `${process.cwd()}/public/api/v1/regulatory.json`,
    `${process.cwd()}/data/raw/regulatory_raw.json`,
    new URL('../../public/api/v1/regulatory.json', import.meta.url),
    new URL('../../data/raw/regulatory_raw.json', import.meta.url),
  ];
  for (const fileUrl of candidates) {
    try {
      if (!fs.existsSync(fileUrl)) continue;
      const parsed = JSON.parse(fs.readFileSync(fileUrl, 'utf-8'));
      const publicComments: PublicCommentItem[] = Array.isArray(parsed.publicComments)
        ? parsed.publicComments.map((item: any) => ({
            url: String(item.url || ''),
            title: String(item.title || ''),
            description: String(item.description || ''),
            status: String(item.status || 'result'),
            publishedAt: String(item.publishedAt || ''),
            themes: Array.isArray(item.themes) ? item.themes : [],
            ...parsePcmMeta(String(item.description || '')),
          }))
        : [];
      const laws: TrackedLawItem[] = Array.isArray(parsed.laws) ? parsed.laws : [];
      cachedRegulatory = { publicComments, laws };
      return cachedRegulatory;
    } catch {
      // ignore and fall through
    }
  }
  cachedRegulatory = { publicComments: [], laws: [] };
  return cachedRegulatory;
}

export function getThemeRegulatory(themeSlug: string): {
  publicComments: PublicCommentItem[];
  laws: TrackedLawItem[];
} {
  const reg = loadRegulatoryData();
  const publicComments = reg.publicComments
    .filter((p) => p.themes.includes(themeSlug))
    .sort((a, b) => (a.status === 'open' ? -1 : 1) - (b.status === 'open' ? -1 : 1));
  const laws = reg.laws
    .filter((l) => l.themes.includes(themeSlug))
    .sort((a, b) => (b.latestEnforcementDate || '').localeCompare(a.latestEnforcementDate || ''));
  return { publicComments, laws };
}
