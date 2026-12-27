export interface RoadmapMeetingItem {
  id: string;
  councilId: string;
  councilName: string;
  sessionNumber: number;
  termLabel?: string | null;
  date: string;
  headline: string;
  hasDetailedSummary?: boolean;
  summaryStale?: boolean;
  enrichedAt?: string | null;
  phase: string;
  agenda?: string[];
  minutesStatus: string;
  minutesType: string | null;
  diffFromPrevious?: {
    hasDiff: boolean;
    previousRef: string;
    points: string[];
  };
  documents?: { title: string; url: string; size: string; note: string }[];
  docCount?: number;
  actionItems?: { dept: string; action: string; deadline: string }[];
  summary?: string[];
}

export interface RoadmapRowInput {
  id?: string;
  title: string;
  phase: string;
  sub: string;
  stageIdx: number;
  href: string;
  external?: boolean;
  futureDate: string;
  futureLabel: string;
  councilIds?: string[];
  isPriority?: boolean;
  items: RoadmapMeetingItem[];
}

/** 'recent3m' (default, 1-screen fit), 'recent6m' ('recent' alias), 'all' (2001 onward), 'history' (including historical reports), or 4-digit year */
export type RoadmapWindow = 'recent3m' | 'recent6m' | 'recent' | 'all' | 'history' | string;

export interface RoadmapRenderOptions {
  rows: RoadmapRowInput[];
  phases: string[];
  todayIso: string;
  leftHeaderLabel: string;
  rightHeaderLabel?: string;
  axis: 'theme' | 'council';
  windowMode?: RoadmapWindow;
  showFooter?: boolean;
  showMilestoneColumn?: boolean;
  filterablePhases?: boolean;
  activePhase?: string;
  readIds?: Set<string>;
  pinnedIds?: Set<string>;
  newMeetingIds?: Set<string>;
  latestMeeting?: RoadmapMeetingItem | null;
  availableTrackWidth?: number;
}

const DAY_MS = 86400000;

const COUNCIL_SHORT_CUE: Record<string, string> = {
  'old-chukyo': '旧中教審',
  'old-daigaku': '旧大学審',
  'old-shokuin': '旧教養審',
  'old-gakujutsu': '旧学術審',
  'daigaku-bunkakai': '大学分科',
  'shitsu-hosho': '質保証',
  'arata-hyoka-wg': '評価WG',
  daigakuin: '大学院',
  'chiiki-daigaku': '地域大学',
  'kosen-kinou': '高専検討',
  'kokuritsu-koufukin': '交付金',
  'kokuritsu-hyoka': '国大評価',
  'shidai-2040': '私大検討',
  'daigaku-byoin': '大学病院',
  'chukyo-soukai': '中教審総会',
  'chukyo-kihonkeikaku': '基本計画',
  'koutou-arikata': '高等教育特',
  'tokurei-seido': '特例制度',
  'ninsho-shinsa': '認証審査',
  'digital-kiban': 'デジタル',
  'kyoin-yosei': '教員養成',
  'nyushi-kyogikai': '入試協議',
  'gakusei-chosa': '学生調査',
  'digital-jinzai': 'デジタル材',
  'shisan-unyo': '資産運用',
  'kokuritsu-kaikei': '国大会計',
  'governance-code': 'ガバナンス',
  'kokuritsu-kinou': '国大機能',
  'gakkou-kaikei': '私学会計',
  'gakkou-kaikei-wg': '私学会計WG',
  'shigaku-kyosai': '私学共済',
  'hakase-katsuyaku': '博士活躍',
  'job-intern': '研究ｲﾝﾀｰﾝ',
  'takuetsu-daigaku': '国際卓越',
  'ai-for-science': 'AI×科学',
  'digital-library': '図書館DX',
  'kagaku-saiko': '科学再興',
  'kokuritsu-shisetu': '国大施設',
  'kokuritsu-5ki-wg': '第5期WG',
  'kokuritsu-soshiki-wg': '組織見直',
  'kokuritsu-bunkakai': '国大分科',
  'gakujutsu-bunkakai': '学術分科',
  kenkyuhi: '研究費',
  'kenkyu-kankyo': '研究環境',
  'kyodou-kyoten': '共同拠点',
  'jinbun-shakai': '人社特別',
  'senshu-shitsu': '専修学校',
  'jinzai-ikusei': '人材育成',
  'csti-plenary': 'CSTI本会',
  'kyouiku-mirai': '教育未来',
  'ai-digital-kaikaku': 'AIデジタル',
  'digital-gyozai': 'デジタル行財',
  'zaisei-shingi': '財政審',
  'diet-mext': '国会',
};

const THEME_TAG_LABEL: Record<string, string> = {
  'quality-assurance': '質保証・評価',
  'university-finance': '経営・交付金',
  'chi-no-sowa': '大学制度改革',
  'ax-generative-ai': '生成AI・DX',
  'graduate-kosen': '大学院・科研費',
  'faculty-staff-sd': '教職員・教職',
};

export function councilShortCue(councilId: string, councilName: string): string {
  if (COUNCIL_SHORT_CUE[councilId]) return COUNCIL_SHORT_CUE[councilId];
  return (councilName || '').replace(/^中教審\s*/, '').slice(0, 5);
}

export function escHtml(str: unknown): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function fmtDateDot(iso: string): string {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return y && m && d ? `${y}.${m}.${d}` : iso;
}

export function fmtMonthDay(iso: string): string {
  if (!iso) return '';
  const [, m, d] = iso.split('-');
  if (!m || !d) return iso;
  return `${Number(m)}/${Number(d)}`;
}

export function isHistoricalCouncil(id: string): boolean {
  return ['old-chukyo', 'old-daigaku', 'old-shokuin', 'old-gakujutsu'].includes(id);
}

export function sessionText(
  m: Pick<RoadmapMeetingItem, 'councilId' | 'sessionNumber' | 'termLabel'>
): string {
  if (isHistoricalCouncil(m.councilId)) return m.termLabel || '答申';
  if (m.councilId === 'diet-mext') return `第${m.sessionNumber}回国会`;
  if (m.councilId === 'zaisei-shingi') return '分科会';
  if (m.termLabel) return `${m.termLabel} 第${m.sessionNumber}回`;
  return `第${m.sessionNumber}回`;
}

export function sessionShortCue(
  m: Pick<RoadmapMeetingItem, 'councilId' | 'sessionNumber' | 'termLabel' | 'headline'>
): string {
  if (isHistoricalCouncil(m.councilId)) {
    // 同日付の複数の答申も線表上で区別できるようにする。
    const cue = m.headline.match(/四六答申|接続答申|遠隔授業|通信制|一層の改善|大学入試|大学設置基準|グローバル化|大学像/);
    return cue?.[0] || sessionText(m);
  }
  if (m.councilId === 'diet-mext') return '国会';
  if (m.councilId === 'zaisei-shingi') return '財政審';
  if (m.termLabel) {
    const compactTerm = m.termLabel.replace(/^第/, '');
    return `${compactTerm}#${m.sessionNumber}`;
  }
  return `第${m.sessionNumber}回`;
}

export function normalizeWindowMode(w?: string | null): RoadmapWindow {
  if (!w) return 'recent3m';
  if (w === 'recent') return 'recent6m';
  if (w === 'history' || w === 'all' || w === 'recent3m' || w === 'recent6m' || /^\d{4}$/.test(w)) return w;
  return 'recent3m';
}

export function windowModeLabel(w: RoadmapWindow): string {
  const nw = normalizeWindowMode(w);
  if (nw === 'recent3m') return '直近3ヶ月';
  if (nw === 'recent6m') return '直近半年';
  if (nw === 'history') return '通史';
  if (nw === 'all') return '全期間';
  return `${nw}年`;
}

export function fmtYearMonthDayShort(iso: string): string {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  if (!y || !m || !d) return iso;
  return `'${y.slice(2)}.${Number(m)}/${Number(d)}`;
}

function shiftIsoDays(iso: string, deltaDays: number): string {
  const dt = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return iso;
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

export function statusGlyphSvg(stageIdx: number): string {
  if (stageIdx >= 3) {
    return `<svg class="rm-status-glyph is-stage-3" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.5" fill="none" /><circle cx="8" cy="8" r="3.2" fill="currentColor" /></svg>`;
  }
  if (stageIdx === 2) {
    return `<svg class="rm-status-glyph is-stage-2" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.5" fill="none" /><path d="M8 2 A6 6 0 1 1 2 8 L8 8 Z" fill="currentColor" /></svg>`;
  }
  if (stageIdx === 1) {
    return `<svg class="rm-status-glyph is-stage-1" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.5" fill="none" /><path d="M8 2 A6 6 0 0 1 8 14 Z" fill="currentColor" /></svg>`;
  }
  return `<svg class="rm-status-glyph is-stage-0" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.5" fill="none" /><path d="M8 2 A6 6 0 0 1 14 8 L8 8 Z" fill="currentColor" /></svg>`;
}

interface MonthBand {
  leftPct: number;
  widthPct: number;
  label: string;
  isYearStart: boolean;
  isAlt: boolean;
  hideLabel: boolean;
  subTicks?: { leftPct: number; label: string }[];
}

interface YearSegment {
  year: number;
  startTs: number;
  endTs: number;
  xStart: number;
  xEnd: number;
  padL: number;
  padR: number;
}

interface TimelineScale {
  startTs: number;
  endTs: number;
  todayTs: number;
  showToday: boolean;
  designWidth: number;
  padLeftPx: number;
  padRightPx: number;
  usableSpanPx: number;
  todayX: number;
  sameLaneGapPx: number;
  minOverallGapPx: number;
  windowMode: RoadmapWindow;
  bands: MonthBand[];
  yearSegments?: YearSegment[];
}

function isLongWindow(mode: RoadmapWindow): boolean {
  return mode === 'all' || mode === 'history';
}

function parseWindowBounds(
  windowMode: RoadmapWindow,
  todayIso: string,
  allItems?: { date?: string; minutesStatus?: string }[]
): {
  startDate: Date;
  endDate: Date;
  showToday: boolean;
  multiYear: boolean;
} {
  const nw = normalizeWindowMode(windowMode);
  const todayTs = Date.parse(`${todayIso}T12:00:00Z`);
  const todayDate = new Date(todayTs);
  const currentYear = todayDate.getUTCFullYear();

  if (isLongWindow(nw)) {
    const dated = (allItems || [])
      .filter((m) => m.minutesStatus !== 'scheduled' && Boolean(m.date) && (nw === 'history' || m.date! >= '2001-01-01'))
      .map((m) => m.date as string)
      .sort();
    const minIso = dated[0] || '2019-01-01';
    const maxIso = nw === 'history' ? todayIso : dated[dated.length - 1] || todayIso;
    const minDate = new Date(Date.parse(`${minIso}T12:00:00Z`));
    const maxDate = new Date(Date.parse(`${maxIso}T12:00:00Z`));
    const spanMonths =
      (todayDate.getUTCFullYear() - minDate.getUTCFullYear()) * 12 +
      (todayDate.getUTCMonth() - minDate.getUTCMonth());
    const startDate =
      spanMonths > 26
        ? new Date(Date.UTC(minDate.getUTCFullYear(), 0, 1))
        : new Date(Date.UTC(minDate.getUTCFullYear(), minDate.getUTCMonth(), 1));
    const endsInCurrentYear = maxDate.getUTCFullYear() >= currentYear;
    const endDate = endsInCurrentYear
      ? todayDate
      : new Date(Date.UTC(maxDate.getUTCFullYear(), maxDate.getUTCMonth() + 1, 0));
    const multiYear = startDate.getUTCFullYear() !== endDate.getUTCFullYear();
    return {
      startDate,
      endDate,
      showToday: endsInCurrentYear,
      multiYear,
    };
  }

  if (/^\d{4}$/.test(nw)) {
    const y = Number(nw);
    if (y === currentYear) {
      return {
        startDate: new Date(Date.UTC(y, 0, 1)),
        endDate: todayDate,
        showToday: true,
        multiYear: false,
      };
    }
    return {
      startDate: new Date(Date.UTC(y, 0, 1)),
      endDate: new Date(Date.UTC(y, 11, 31)),
      showToday: false,
      multiYear: false,
    };
  }

  const monthsBack = nw === 'recent6m' ? 6 : 3;
  const startDate = new Date(Date.UTC(todayDate.getUTCFullYear(), todayDate.getUTCMonth() - monthsBack, 1));
  return {
    startDate,
    endDate: todayDate,
    showToday: true,
    multiYear: startDate.getUTCFullYear() !== todayDate.getUTCFullYear(),
  };
}

const isoBoundsCache = new Map<string, { startIso: string; endIso: string; showToday: boolean }>();

function isUpcoming(date: string, todayIso: string): boolean {
  return !date || date >= todayIso;
}

export function scheduledLabel(date: string, todayIso = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)): string {
  return isUpcoming(date, todayIso) ? '開催予定' : '開催済（資料未公開）';
}

export function filterMeetingsByWindow<T extends { date: string; minutesStatus?: string }>(
  meetings: T[],
  windowMode: RoadmapWindow,
  todayIso: string
): T[] {
  const nw = normalizeWindowMode(windowMode);
  if (isLongWindow(nw)) {
    return meetings.filter((m) => (m.minutesStatus === 'scheduled' && isUpcoming(m.date, todayIso)) || (m.date && (nw === 'history' || m.date >= '2001-01-01')));
  }
  const cacheKey = `${nw}|${todayIso}`;
  let bounds = isoBoundsCache.get(cacheKey);
  if (!bounds) {
    const { startDate, endDate, showToday } = parseWindowBounds(nw, todayIso);
    bounds = {
      startIso: startDate.toISOString().slice(0, 10),
      endIso: endDate.toISOString().slice(0, 10),
      showToday,
    };
    isoBoundsCache.set(cacheKey, bounds);
  }
  const { startIso, endIso, showToday } = bounds;

  return meetings.filter((m) => {
    if (m.minutesStatus === 'scheduled' && isUpcoming(m.date, todayIso)) return showToday;
    if (!m.date) return false;
    return m.date >= startIso && m.date <= endIso;
  });
}

function buildTimelineScale(
  todayIso: string,
  windowMode: RoadmapWindow,
  showRightCol: boolean,
  rows: RoadmapRowInput[],
  compact = false,
  availableTrackWidth = 0
): TimelineScale & { multiYear: boolean } {
  const nw = normalizeWindowMode(windowMode);
  const allItems = rows.flatMap((r) => r.items);
  const todayTs = Date.parse(`${todayIso}T12:00:00Z`);
  const { startDate, endDate, showToday, multiYear } = parseWindowBounds(nw, todayIso, allItems);
  const startTs = startDate.getTime();
  const endTs = endDate.getTime();
  const spanDays = Math.max(60, (endTs - startTs) / DAY_MS);
  const spanMonths =
    (endDate.getUTCFullYear() - startDate.getUTCFullYear()) * 12 +
    (endDate.getUTCMonth() - startDate.getUTCMonth()) +
    1;
  const useYearBands = isLongWindow(nw) && spanMonths > 26;
  const viewportWidth =
    !compact && availableTrackWidth > 0 ? Math.min(2200, Math.round(availableTrackWidth)) : 0;
  const isWideViewport = viewportWidth >= 1200;

  const sameLaneGapPx = compact
    ? isLongWindow(nw)
      ? 68
      : 60
    : (isLongWindow(nw)
      ? 88
      : nw === 'recent3m'
        ? 80
        : 78) + (isWideViewport ? 8 : 0);
  const minOverallGapPx = compact ? 26 : isWideViewport ? 42 : 36;

  // Piecewise adaptive year-bounded layout for multi-year 'all' mode:
  // Every year gets width proportional to its peak row density so zero labels collide
  // and zero meetings ever drift across year boundaries.
  if (useYearBands) {
    const startY = startDate.getUTCFullYear();
    const endY = endDate.getUTCFullYear();
    const yearsList: number[] = [];
    for (let y = startY; y <= endY; y += 1) yearsList.push(y);

    const yearSegments: YearSegment[] = [];
    let cursorX = 0;

    for (let idx = 0; idx < yearsList.length; idx += 1) {
      const y = yearsList[idx];
      const yPrefix = `${y}-`;
      let maxInYear = 0;
      for (const r of rows) {
        const cnt = r.items.filter(
          (m) => m.minutesStatus !== 'scheduled' && (m.date || '').startsWith(yPrefix)
        ).length;
        if (cnt > maxInYear) maxInYear = cnt;
      }

      const isLast = idx === yearsList.length - 1;
      const isTodayYear = isLast && showToday;
      const yStartTs = Date.UTC(y, 0, 1);
      const yEndTs = isTodayYear ? endTs : Date.UTC(y, 11, 31);

      const padL = maxInYear === 0 ? 10 : compact ? 34 : 44;
      const padR = maxInYear === 0 ? 10 : isTodayYear ? (compact ? 60 : 78) : compact ? 34 : 44;
      let widthPx: number;
      if (maxInYear === 0) {
        widthPx = compact ? 58 : 76;
      } else {
        const lanesNeeded = Math.ceil(maxInYear / 2);
        widthPx = Math.max(compact ? 116 : 152, (lanesNeeded - 1) * sameLaneGapPx + padL + padR + (compact ? 22 : 32));
      }

      yearSegments.push({
        year: y,
        startTs: yStartTs,
        endTs: yEndTs,
        xStart: cursorX,
        xEnd: cursorX + widthPx,
        padL,
        padR,
      });
      cursorX += widthPx;
    }

    const designWidth = Math.max(compact ? 520 : Math.max(showRightCol ? 780 : 960, viewportWidth), cursorX);
    if (designWidth > cursorX && yearSegments.length > 0) {
      const extraScale = designWidth / Math.max(1, cursorX);
      for (const seg of yearSegments) {
        seg.xStart *= extraScale;
        seg.xEnd *= extraScale;
      }
    }

    const bands: MonthBand[] = yearSegments.map((seg, idx) => {
      const widthPx = seg.xEnd - seg.xStart;
      const tooCloseToToday = showToday && designWidth - seg.xStart < (compact ? 74 : 96);
      const subTicks: { leftPct: number; label: string }[] = [];
      if (widthPx >= (compact ? 360 : 520)) {
        const usable = Math.max(1, widthPx - seg.padL - seg.padR);
        const spanY = Math.max(DAY_MS, seg.endTs - seg.startTs);
        for (const mNum of [4, 7, 10]) {
          const mTs = Date.UTC(seg.year, mNum - 1, 1);
          if (mTs > seg.startTs && mTs < seg.endTs) {
            const relX = seg.padL + ((mTs - seg.startTs) / spanY) * usable;
            if (relX > 56 && widthPx - relX > (showToday && idx === yearSegments.length - 1 ? 66 : 36)) {
              subTicks.push({ leftPct: (relX / widthPx) * 100, label: `${mNum}月` });
            }
          }
        }
      }
      return {
        leftPct: (seg.xStart / designWidth) * 100,
        widthPct: (widthPx / designWidth) * 100,
        label: `${seg.year}年`,
        isYearStart: true,
        isAlt: idx % 2 === 0,
        hideLabel: tooCloseToToday,
        subTicks,
      };
    });

    return {
      startTs,
      endTs,
      todayTs,
      showToday,
      multiYear,
      designWidth,
      padLeftPx: yearSegments[0]?.padL ?? (compact ? 30 : 44),
      padRightPx: yearSegments[yearSegments.length - 1]?.padR ?? (compact ? 30 : 44),
      usableSpanPx: Math.max(200, designWidth - (compact ? 60 : 88)),
      todayX: showToday ? designWidth : designWidth - (compact ? 30 : 44),
      sameLaneGapPx,
      minOverallGapPx,
      windowMode: nw,
      bands,
      yearSegments,
    };
  }

  // Linear calendar layout for single-year, recent3m, recent6m, and short-span 'all' windows
  let maxRowItems = 0;
  for (const r of rows) {
    const cnt = filterMeetingsByWindow(r.items, nw, todayIso).filter((m) => m.minutesStatus !== 'scheduled').length;
    if (cnt > maxRowItems) maxRowItems = cnt;
  }
  const densityMinWidth =
    maxRowItems > 0
      ? Math.ceil(maxRowItems / 2) * (sameLaneGapPx + 4) + (showToday ? (compact ? 112 : 156) : compact ? 84 : 120)
      : compact
        ? 520
        : 760;

  let baseWidth: number;
  if (compact) {
    if (nw === 'recent3m') {
      baseWidth = 540;
    } else if (nw === 'recent6m') {
      baseWidth = 840;
    } else if (isLongWindow(nw)) {
      baseWidth = Math.max(540, Math.min(1300, spanMonths * 58));
    } else if (nw === todayIso.slice(0, 4)) {
      baseWidth = 1080;
    } else if (nw === '2025') {
      baseWidth = 960;
    } else {
      baseWidth = 760;
    }
  } else if (nw === 'recent3m') {
    baseWidth = showRightCol ? 680 : 880;
  } else if (nw === 'recent6m') {
    baseWidth = 1240;
  } else if (isLongWindow(nw)) {
    baseWidth = Math.max(showRightCol ? 780 : 940, Math.min(1800, spanMonths * 76));
  } else if (nw === todayIso.slice(0, 4)) {
    baseWidth = 1580;
  } else if (nw === '2025') {
    baseWidth = 1380;
  } else {
    baseWidth = 1080;
  }
  const designWidth = Math.max(baseWidth, densityMinWidth, viewportWidth);

  const padLeftPx = compact ? 34 : 44;
  const padRightPx = showToday ? (compact ? 60 : 68) : compact ? 34 : 44;
  const usableSpanPx = Math.max(200, designWidth - padLeftPx - padRightPx);
  const todayX = showToday ? designWidth : designWidth - padRightPx;

  const toDesignX = (ts: number) =>
    padLeftPx + ((ts - startTs) / (spanDays * DAY_MS)) * usableSpanPx;

  const monthStarts: { ts: number; y: number; m: number }[] = [];
  const endY = endDate.getUTCFullYear();
  const endM = endDate.getUTCMonth();
  let curY = startDate.getUTCFullYear();
  let curM = startDate.getUTCMonth();

  while (curY < endY || (curY === endY && curM <= endM)) {
    monthStarts.push({ ts: Date.UTC(curY, curM, 1), y: curY, m: curM + 1 });
    curM += 1;
    if (curM > 11) {
      curM = 0;
      curY += 1;
    }
  }

  const stepMonths = monthStarts.length > 15 ? 2 : 1;
  const bands: MonthBand[] = monthStarts.map((ms, idx) => {
    const xStart = idx === 0 ? 0 : Math.max(0, toDesignX(ms.ts));
    const nextTs =
      idx + 1 < monthStarts.length
        ? monthStarts[idx + 1].ts
        : endTs + (showToday ? 0 : DAY_MS);
    const xEnd = idx + 1 < monthStarts.length ? Math.min(designWidth, toDesignX(nextTs)) : designWidth;
    const widthPx = Math.max(0, xEnd - xStart);

    const isFirst = idx === 0;
    const isYearStart = ms.m === 1;
    const label = isFirst || isYearStart ? `${ms.y}年${ms.m}月` : `${ms.m}月`;
    const tooCloseToToday = showToday && designWidth - xStart < (compact ? 96 : 132);
    const hideByStep = !isFirst && !isYearStart && stepMonths > 1 && idx % stepMonths !== 0;

    return {
      leftPct: (xStart / designWidth) * 100,
      widthPct: (widthPx / designWidth) * 100,
      label,
      isYearStart,
      isAlt: idx % 2 === 0,
      hideLabel: tooCloseToToday || hideByStep,
    };
  });

  return {
    startTs,
    endTs,
    todayTs,
    showToday,
    multiYear,
    designWidth,
    padLeftPx,
    padRightPx,
    usableSpanPx,
    todayX,
    sameLaneGapPx,
    minOverallGapPx,
    windowMode: nw,
    bands,
  };
}

function dateToDesignX(iso: string, scale: TimelineScale): number {
  const ts = Date.parse(`${iso}T12:00:00Z`);
  if (Number.isNaN(ts)) return scale.padLeftPx;
  if (scale.yearSegments?.length) {
    const y = Number(iso.slice(0, 4));
    const seg =
      scale.yearSegments.find((s) => s.year === y) ||
      (y < scale.yearSegments[0].year
        ? scale.yearSegments[0]
        : scale.yearSegments[scale.yearSegments.length - 1]);
    const left = seg.xStart + seg.padL;
    const right = Math.max(left, seg.xEnd - seg.padR);
    const ratio = (ts - seg.startTs) / Math.max(DAY_MS, seg.endTs - seg.startTs);
    return Math.max(left, Math.min(right, left + Math.max(0, Math.min(1, ratio)) * (right - left)));
  }
  const ratio = (ts - scale.startTs) / Math.max(DAY_MS, scale.endTs - scale.startTs);
  const raw = scale.padLeftPx + ratio * scale.usableSpanPx;
  const maxX = scale.designWidth - scale.padRightPx;
  return Math.max(scale.padLeftPx, Math.min(maxX, raw));
}

interface PositionedNode {
  m: RoadmapMeetingItem;
  x: number;
  lane: 'top' | 'bottom';
}

function layoutBoundedPoints(
  pts: PositionedNode[],
  leftLimit: number,
  rightLimit: number,
  minGap: number,
  laneGap: number
): PositionedNode[] {
  if (!pts.length) return pts;

  // Pass 1: Separate same-day / next-day overlaps minimally
  for (let i = 1; i < pts.length; i += 1) {
    if (pts[i].x - pts[i - 1].x < minGap) {
      pts[i].x = pts[i - 1].x + minGap;
    }
  }
  if (pts[pts.length - 1].x > rightLimit) {
    pts[pts.length - 1].x = rightLimit;
    for (let i = pts.length - 2; i >= 0; i -= 1) {
      if (pts[i + 1].x - pts[i].x < minGap) {
        pts[i].x = Math.max(leftLimit, pts[i + 1].x - minGap);
      }
    }
  }

  // Pass 2: Greedy top-primary lane assignment
  let lastTop = -Infinity;
  let lastBottom = -Infinity;

  for (const p of pts) {
    if (p.x - lastTop >= laneGap) {
      p.lane = 'top';
      lastTop = p.x;
    } else if (p.x - lastBottom >= laneGap) {
      p.lane = 'bottom';
      lastBottom = p.x;
    } else if (lastTop <= lastBottom) {
      p.lane = 'top';
      p.x = Math.max(p.x, lastTop + laneGap);
      lastTop = p.x;
    } else {
      p.lane = 'bottom';
      p.x = Math.max(p.x, lastBottom + laneGap);
      lastBottom = p.x;
    }
  }

  // Pass 3: Per-lane backward clamp so no node ever crosses rightLimit
  for (const laneName of ['top', 'bottom'] as const) {
    const lanePts = pts.filter((p) => p.lane === laneName);
    if (!lanePts.length) continue;
    if (lanePts[lanePts.length - 1].x > rightLimit) {
      lanePts[lanePts.length - 1].x = rightLimit;
      for (let i = lanePts.length - 2; i >= 0; i -= 1) {
        if (lanePts[i + 1].x - lanePts[i].x < laneGap) {
          lanePts[i].x = Math.max(leftLimit, lanePts[i + 1].x - laneGap);
        }
      }
    }
  }

  return pts;
}

/**
 * Smart Top-Primary Anti-Collision Layout:
 * In piecewise multi-year 'all' mode, bounds every year strictly within its own year column
 * so dates never drift across year boundaries and labels never collide.
 */
function sampleDenseYearBucket(bucket: RoadmapMeetingItem[], maxNodes: number): RoadmapMeetingItem[] {
  if (bucket.length <= maxNodes) return bucket;
  const keepIdx = new Set<number>([0, bucket.length - 1]);
  // Always keep detailed/curated sessions
  for (let i = 0; i < bucket.length; i += 1) {
    if (bucket[i].hasDetailedSummary) keepIdx.add(i);
  }
  const remaining = maxNodes - keepIdx.size;
  if (remaining > 0) {
    const step = (bucket.length - 1) / (remaining + 1);
    for (let k = 1; k <= remaining; k += 1) {
      keepIdx.add(Math.round(k * step));
    }
  }
  return Array.from(keepIdx)
    .sort((a, b) => a - b)
    .map((i) => bucket[i]);
}

function layoutRowNodes(items: RoadmapMeetingItem[], scale: TimelineScale): PositionedNode[] {
  if (!items.length) return [];

  if (scale.yearSegments?.length) {
    const out: PositionedNode[] = [];
    for (const seg of scale.yearSegments) {
      const yPrefix = `${seg.year}-`;
      const rawBucket = items.filter((m) => (m.date || '').startsWith(yPrefix));
      if (!rawBucket.length) continue;
      const leftLimit = seg.xStart + seg.padL;
      const rightLimit = Math.max(leftLimit, seg.xEnd - seg.padR);
      // In dense multi-year 'all' mode, cap nodes per year column by available pixel width
      // so 927-session councils stay crisp, clickable, and render in <15ms (zooming a year shows 100%)
      const spanPx = Math.max(24, rightLimit - leftLimit);
      const maxNodesForSeg = Math.max(4, Math.min(20, Math.floor(spanPx / Math.max(12, scale.minOverallGapPx * 1.4))));
      const bucket = seg.year < 2001 ? rawBucket : sampleDenseYearBucket(rawBucket, maxNodesForSeg);
      const pts: PositionedNode[] = bucket.map((m) => ({
        m,
        x: dateToDesignX(m.date, scale),
        lane: 'top',
      }));
      out.push(...layoutBoundedPoints(pts, leftLimit, rightLimit, scale.minOverallGapPx, scale.sameLaneGapPx));
    }
    return out;
  }

  const leftLimit = scale.padLeftPx;
  const rightLimit = scale.designWidth - scale.padRightPx;
  const pts: PositionedNode[] = items.map((m) => ({
    m,
    x: dateToDesignX(m.date, scale),
    lane: 'top',
  }));
  return layoutBoundedPoints(pts, leftLimit, rightLimit, scale.minOverallGapPx, scale.sameLaneGapPx);
}

interface ScrubSegment {
  r0: number;
  r1: number;
  t0: number;
  t1: number;
}

export function ratioToDateLabel(
  ratio: number,
  scale: { startTs: number; endTs: number; padLeftRatio: number; usableRatio: number; segments?: ScrubSegment[] | null }
): string {
  if (scale.segments && scale.segments.length > 0) {
    // Clamp the padding between years to the start of the following year.
    const seg = scale.segments.find((s) => ratio <= s.r1) ?? scale.segments[scale.segments.length - 1];
    const local = Math.max(0, Math.min(1, (ratio - seg.r0) / Math.max(0.0001, seg.r1 - seg.r0)));
    const ts = seg.t0 + local * (seg.t1 - seg.t0);
    const d = new Date(ts);
    return `${d.getUTCFullYear()}.${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
  }
  const norm = Math.max(0, Math.min(1, (ratio - scale.padLeftRatio) / Math.max(0.01, scale.usableRatio)));
  const ts = scale.startTs + norm * (scale.endTs - scale.startTs);
  const d = new Date(ts);
  return `${d.getUTCFullYear()}.${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

// 通史を開いた直後に、最初の年の答申を画面上部で読めるようにする。
function orderedRows(opts: RoadmapRenderOptions): RoadmapRowInput[] {
  if (opts.windowMode !== 'history') return opts.rows;
  return opts.rows.map(row => ({
    row,
    first: row.items.reduce((first, m) => m.date && m.date < first ? m.date : first, '2001-01-01'),
  })).sort((a, b) => a.first.localeCompare(b.first)).map(({ row }) => row);
}

export function renderRoadmapMarkup(opts: RoadmapRenderOptions): string {
  const rows = orderedRows(opts);
  const {
    phases,
    todayIso,
    leftHeaderLabel,
    rightHeaderLabel = '今後の予定',
    axis,
    windowMode = 'recent3m',
    showFooter = true,
    showMilestoneColumn = true,
    filterablePhases = false,
    activePhase = '',
    readIds,
    pinnedIds,
    newMeetingIds,
    latestMeeting,
    availableTrackWidth = 0,
  } = opts;
  if (!rows.length) return '';

  const nw = normalizeWindowMode(windowMode);
  // Hide empty ステータス column when viewing council(s) with no phased summaries in the visible window
  const showStatusCol =
    axis === 'council' &&
    rows.some((row) => filterMeetingsByWindow(row.items, nw, todayIso).some((m) => Boolean(m.phase)));
  const showRightCol =
    showMilestoneColumn && (nw === 'recent3m' || nw === 'recent6m' || isLongWindow(nw) || nw === todayIso.slice(0, 4));
  const stickyRight = showRightCol && nw === 'recent3m';
  const scale = buildTimelineScale(todayIso, nw, showRightCol, rows, false, availableTrackWidth);

  const scrubSegmentsAttr = scale.yearSegments?.length
    ? escHtml(
        JSON.stringify(
          scale.yearSegments.map((s) => ({
            r0: Number(((s.xStart + s.padL) / scale.designWidth).toFixed(5)),
            r1: Number(((s.xEnd - s.padR) / scale.designWidth).toFixed(5)),
            t0: s.startTs,
            t1: s.endTs,
          }))
        )
      )
    : '';

  const bandsHeaderHtml = scale.bands
    .map(
      (b) => `
      <div
        class="rm-month-col${b.isAlt ? ' is-alt' : ''}${b.isYearStart ? ' is-year' : ''}"
        style="left:${b.leftPct.toFixed(3)}%;width:${b.widthPct.toFixed(3)}%;"
      >
        ${b.hideLabel ? '' : `<span class="rm-month-name">${escHtml(b.label)}</span>`}
        ${(b.subTicks || [])
          .map(
            (st) =>
              `<span class="rm-sub-month" style="left:${st.leftPct.toFixed(2)}%;">${escHtml(st.label)}</span>`
          )
          .join('')}
      </div>
    `
    )
    .join('');

  const bandsRowHtml = scale.bands
    .map(
      (b, idx) => `
      <div
        class="rm-band${b.isAlt ? ' is-alt' : ''}${idx > 0 ? ' has-edge' : ''}${b.isYearStart ? ' is-year' : ''}"
        style="left:${b.leftPct.toFixed(3)}%;width:${b.widthPct.toFixed(3)}%;"
      ></div>
    `
    )
    .join('');

  const gridCols = showStatusCol
    ? showRightCol
      ? `var(--rm-left-w) var(--rm-status-w) minmax(${scale.designWidth}px, 1fr) var(--rm-right-w)`
      : `var(--rm-left-w) var(--rm-status-w) minmax(${scale.designWidth}px, 1fr)`
    : showRightCol
      ? `var(--rm-left-w) minmax(${scale.designWidth}px, 1fr) var(--rm-right-w)`
      : `var(--rm-left-w) minmax(${scale.designWidth}px, 1fr)`;

  const headerHtml = `
    <div class="rm-header" style="grid-template-columns:${gridCols};">
      <div class="rm-h-left">${escHtml(leftHeaderLabel)}</div>
      ${showStatusCol ? '<div class="rm-h-status">ステータス</div>' : ''}
      <div class="rm-months tabular" data-scrub-header="true">
        ${bandsHeaderHtml}
        ${
          scale.showToday
            ? `
          <div class="rm-now-line" aria-hidden="true"></div>
          <div class="rm-now-tag">今日 ${fmtMonthDay(todayIso)}</div>
        `
            : ''
        }
        <div class="rm-scrub-badge" data-scrub-badge="true"></div>
      </div>
      ${showRightCol ? `<div class="rm-h-right">${escHtml(rightHeaderLabel)}</div>` : ''}
    </div>
  `;

  let maxNodeRatio = 0;
  const freshCutoffIso = shiftIsoDays(todayIso, -7);

  const renderDesktopRow = (row: RoadmapRowInput, rowIdx: number) => {
      const visibleItems = filterMeetingsByWindow(row.items, nw, todayIso);
      const pastItems = visibleItems.filter((m) => m.minutesStatus !== 'scheduled');
      const positioned = layoutRowNodes(pastItems, scale);

      if (positioned.length) {
        maxNodeRatio = Math.max(maxNodeRatio, positioned[positioned.length - 1].x / scale.designWidth);
      }

      const firstPct = positioned.length ? (positioned[0].x / scale.designWidth) * 100 : 0;
      const lastPct = positioned.length ? (positioned[positioned.length - 1].x / scale.designWidth) * 100 : 0;
      const latestPhased = showStatusCol ? [...visibleItems].reverse().find((m) => Boolean(m.phase)) : null;
      const rowPhase = showStatusCol ? latestPhased?.phase || '' : '';
      const rowStageIdx = rowPhase ? phases.indexOf(rowPhase) : -1;
      const stepNum = rowStageIdx >= 0 ? rowStageIdx + 1 : 1;

      const nodesHtml = positioned
        .map(({ m, x, lane }, i) => {
          const isLatest = i === positioned.length - 1;
          const isRead = readIds ? readIds.has(m.id) : false;
          const isPinned = pinnedIds ? pinnedIds.has(m.id) : false;
          const isNew = newMeetingIds ? newMeetingIds.has(m.id) : false;
          const isFresh = Boolean(scale.showToday && m.date && m.date >= freshCutoffIso && m.date <= todayIso);
          const leftPct = (x / scale.designWidth) * 100;
          const dateLabel = isLongWindow(nw) && scale.multiYear ? fmtYearMonthDayShort(m.date) : fmtMonthDay(m.date);
          const cueLabel = axis === 'council' || isHistoricalCouncil(m.councilId) ? sessionShortCue(m) : councilShortCue(m.councilId, m.councilName);

          return `
            <button
              type="button"
              class="rm-node"
              data-meeting-id="${escHtml(m.id)}"
              data-council-id="${escHtml(m.councilId)}"
              data-roadmap-dot="true"
              data-pending="${m.minutesStatus === 'pending'}"
              data-latest="${isLatest}"
              data-read="${isRead}"
              data-pinned="${isPinned}"
              data-new="${isNew}"
              data-fresh="${isFresh}"
              data-lane="${lane}"
              style="left:${leftPct.toFixed(3)}%;"
              aria-label="${escHtml(`${isNew ? '新着 ' : ''}${fmtDateDot(m.date)} ${m.councilName} ${sessionText(m)} ${m.headline}`)}"
            >
              <span class="rm-tick" aria-hidden="true"></span>
              <span class="rm-label">
                <span class="rm-date tabular">${escHtml(dateLabel)}${isNew && !isRead ? '<span class="rm-new-dot" aria-hidden="true"></span>' : ''}</span>
                <span class="rm-sub">${escHtml(cueLabel)}</span>
              </span>
            </button>
          `;
        })
        .join('');

      const rowHasNew = newMeetingIds
        ? positioned.some(({ m }) => newMeetingIds.has(m.id) && !(readIds && readIds.has(m.id)))
        : false;

      const emptyTrackNote =
        positioned.length === 0
          ? `<span class="rm-empty-track">この期間の開催記録はありません</span>`
          : '';

      const rowCouncils = Array.from(new Set(visibleItems.map((m) => m.councilId))).join(',');
      const hasBottom = positioned.some((p) => p.lane === 'bottom');
      const padLeftRatio = (scale.padLeftPx / scale.designWidth).toFixed(5);
      const usableRatio = (scale.usableSpanPx / scale.designWidth).toFixed(5);

      const rowHasPending = positioned.some(({ m }) => m.minutesStatus === 'pending');
      const displayTitle =
        axis === 'theme' && row.id && THEME_TAG_LABEL[row.id] ? THEME_TAG_LABEL[row.id] : row.title;

      return {
        isEmpty: positioned.length === 0,
        html: `
        <div
          class="rm-row"
          data-row-councils="${escHtml(rowCouncils)}"
          data-row-alt="${rowIdx % 2 === 1}"
          data-has-bottom="${hasBottom}"
          data-priority="${Boolean(row.isPriority)}"
          data-has-pending="${rowHasPending}"
          data-has-new="${rowHasNew}"
          style="grid-template-columns:${gridCols};"
        >
          <div class="rm-left">
            <a
              class="${axis === 'theme' ? 'rm-title rm-theme-tag' : 'rm-title'}"
              href="${escHtml(row.href)}"
              title="${escHtml(row.title)}"
              ${row.external ? 'target="_blank" rel="noopener noreferrer"' : ''}
            >
              ${row.isPriority ? '<span class="rm-priority-sq" title="おすすめ設定で上段に配置しているテーマ" aria-hidden="true"></span>' : ''}
              ${axis === 'theme' ? `<span class="rm-theme-dot${rowHasNew ? ' is-new' : ''}" aria-hidden="true"></span>` : ''}
              <span>${escHtml(displayTitle)}</span>
            </a>
          </div>

          ${
            showStatusCol
              ? `<div class="rm-status">
            ${
              rowPhase && rowStageIdx >= 0
                ? `<button
              type="button"
              class="rm-status-pill"
              data-phase-filter="${escHtml(rowPhase)}"
              data-phase-tip="${stepNum}"
              data-phase-name="${escHtml(rowPhase)}"
              data-filterable="${filterablePhases}"
              data-active="${filterablePhases && activePhase === rowPhase}"
              aria-label="ステータス：${escHtml(rowPhase)}"
            >
              ${statusGlyphSvg(rowStageIdx)}
              <span class="rm-status-text">${escHtml(rowPhase)}</span>
            </button>`
                : `<span class="rm-status-empty" title="この期間の会議記録にはステータスが付与されていません">—</span>`
            }
          </div>`
              : ''
          }

          <div
            class="rm-track"
            data-scrub-track="true"
            data-start-ts="${scale.startTs}"
            data-end-ts="${scale.endTs}"
            data-pad-left-ratio="${padLeftRatio}"
            data-usable-ratio="${usableRatio}"
            ${scrubSegmentsAttr ? `data-segments="${scrubSegmentsAttr}"` : ''}
          >
            ${bandsRowHtml}
            <div class="rm-rail-base"></div>
            ${
              positioned.length > 0
                ? `<div class="rm-rail-ribbon" style="left:${firstPct.toFixed(3)}%;width:${Math.max(0.8, lastPct - firstPct).toFixed(3)}%;"></div>`
                : ''
            }
            ${scale.showToday ? `<div class="rm-now-line" aria-hidden="true"></div>` : ''}
            <div class="rm-scrub-line" data-scrub-line="true"></div>
            ${emptyTrackNote}
            ${nodesHtml}
          </div>

          ${
            showRightCol
              ? `<div class="rm-right">
            ${row.futureDate ? `<span class="rm-future-date tabular">${escHtml(row.futureDate)}</span>` : ''}
            <span class="rm-future-label">${escHtml(row.futureLabel)}</span>
          </div>`
              : ''
          }
        </div>
      `,
      };
  };

  const renderedRows = rows.map((row, idx) => renderDesktopRow(row, idx));
  const activeRendered = renderedRows.filter((r) => !r.isEmpty);
  const inactiveRendered = renderedRows.filter((r) => r.isEmpty);
  const rowsHtml =
    axis === 'council' && activeRendered.length > 0 && inactiveRendered.length > 0
      ? `${activeRendered.map((r) => r.html).join('')}
        <details class="rm-inactive-group">
          <summary class="rm-inactive-summary">この期間に開催がない会議体（${inactiveRendered.length}件）を表示</summary>
          ${inactiveRendered.map((r) => r.html).join('')}
        </details>`
      : renderedRows.map((r) => r.html).join('');

  const defaultPreviewText = latestMeeting
    ? `最新：${fmtDateDot(latestMeeting.date)}　${latestMeeting.councilName} ${sessionText(latestMeeting)}　${latestMeeting.headline}`
    : '各日付をクリックすると要点・前回からの変化・公式資料が開きます。';

  const footerHtml = showFooter
    ? `
      <div class="rm-foot">
        <div id="roadmap-preview" class="rm-preview tabular" data-default-text="${escHtml(defaultPreviewText)}">
          ${escHtml(defaultPreviewText)}
        </div>
        <div class="rm-legend" aria-label="線表の凡例">
          <span class="rm-legend-item"><span class="rm-legend-tick is-published" aria-hidden="true"></span>議事録済</span>
          <span class="rm-legend-item"><span class="rm-legend-tick is-pending" aria-hidden="true"></span>資料公開</span>
          <span class="rm-legend-item"><span class="rm-legend-pill" aria-hidden="true"></span>直近7日の新着</span>
        </div>
      </div>
    `
    : '';

      const yearJumpHtml =
        scale.yearSegments && scale.yearSegments.length > 5
          ? `
            <div class="rm-year-jumps tabular" role="navigation" aria-label="年代へ移動">
              <span class="rm-year-jump-label">年代ジャンプ</span>
              ${scale.yearSegments
                .filter((_, idx, arr) => idx === 0 || idx === arr.length - 1 || (arr[idx].year < 2001 ? [1963, 1971, 1998, 2000].includes(arr[idx].year) : arr[idx].year % 5 === 0) || arr[idx].year >= arr[arr.length - 1].year - 1)
                .map((seg) => {
                  const ratio = (seg.xStart / scale.designWidth).toFixed(4);
                  return `<button type="button" class="rm-year-jump-btn" data-jump-ratio="${ratio}">${seg.year}</button>`;
                })
                .join('')}
            </div>
          `
          : '';

      const fillerHtml = `
        <div class="rm-canvas-filler" style="grid-template-columns:${gridCols};" aria-hidden="true">
          <div class="rm-filler-left"></div>
          ${showStatusCol ? '<div class="rm-filler-status"></div>' : ''}
          <div class="rm-filler-track">
            ${bandsRowHtml}
            ${scale.showToday ? '<div class="rm-now-line"></div>' : ''}
          </div>
          ${showRightCol ? '<div class="rm-filler-right"></div>' : ''}
        </div>
      `;

      return `
    ${yearJumpHtml}
    <div class="rm-frame" data-axis="${axis}" data-can-left="false" data-can-right="false" data-has-status="${showStatusCol}" data-has-right="${showRightCol}" data-sticky-right="${stickyRight}">
      <div
        class="rm-scroll"
        data-roadmap-scroll="true"
        data-show-today="${scale.showToday}"
        data-start-at-oldest="${nw === 'history'}"
        data-max-ratio="${maxNodeRatio.toFixed(3)}"
      >
        <div class="rm-grid">
          ${headerHtml}
          ${rowsHtml}
          ${fillerHtml}
        </div>
      </div>
    </div>
    ${footerHtml}
  `;
}

/**
 * Interactive Mobile Swimlane Timeline (<= 767px):
 * Preserves the full joy of cross-theme simultaneous timeline comparison on touch screens:
 * - All themes/councils stacked compactly on ONE shared horizontal calendar grid (zero prose clutter)
 * - Sticky lane headers stay pinned cleanly on the left while swiping horizontally across time
 * - Tappable anti-collision date nodes update a sleek bottom peek bar immediately; 2nd tap or peek tap opens full detail sheet.
 */
export function renderMobilePeekInner(m: RoadmapMeetingItem | null, axis: 'theme' | 'council'): string {
  if (!m) {
    return `
      <div class="rm-mob-peek-body">
        <div class="rm-mob-peek-hint">線表の日付をタップすると要点が表示されます</div>
      </div>
    `;
  }
  const isPending = m.minutesStatus === 'pending';
  const cue =
    m.councilId === 'diet-mext'
      ? sessionText(m)
      : `${councilShortCue(m.councilId, m.councilName)} ${sessionShortCue(m)}`;
  const statusLabel = isPending
    ? '資料公開'
    : m.minutesStatus === 'materials_only'
      ? '資料収録'
      : m.minutesType || '議事録';
  return `
    <div class="rm-mob-peek-body">
      <div class="rm-mob-peek-meta tabular">
        <span class="rm-mob-peek-date${isPending ? ' is-pending' : ''}">${escHtml(fmtDateDot(m.date))}</span>
        <span class="rm-mob-peek-council">${escHtml(cue)}</span>
        <span class="rm-mob-peek-status${isPending ? ' is-pending' : ''}">${escHtml(statusLabel)}</span>
      </div>
      <div class="rm-mob-peek-headline">${escHtml(m.headline)}</div>
    </div>
    <span class="rm-mob-peek-cta" aria-hidden="true">詳細 ›</span>
  `;
}

export interface MobileThemeChip {
  slug: string;
  shortTitle: string;
  title: string;
  nextMilestone?: { date: string; label?: string } | null;
}

export interface FeedRenderOptions {
  meetings: RoadmapMeetingItem[];
  totalScopedCount?: number;
  hasActiveFilters?: boolean;
  isLoadingArchive?: boolean;
  todayIso: string;
  windowMode?: RoadmapWindow;
  readIds?: Set<string>;
  newMeetingIds?: Set<string>;
  themes?: MobileThemeChip[];
  activeTheme?: string;
  activeCouncil?: string;
  councilGroupById?: Record<string, string>;
  councilOfficialUrl?: string;
  councilOfficialLabel?: string;
  limit?: number;
  basePath?: string;
}

function fmtFeedRelativeDate(iso: string, todayIso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  const t = /^(\d{4})-(\d{2})-(\d{2})/.exec(todayIso || '');
  if (!m) return iso || '';
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (t) {
    const msItem = Date.UTC(y, mo - 1, d);
    const msToday = Date.UTC(Number(t[1]), Number(t[2]) - 1, Number(t[3]));
    const diffDays = Math.round((msToday - msItem) / 86400000);
    if (diffDays === 0) return '今日';
    if (diffDays === 1) return '昨日';
    if (diffDays > 1 && diffDays <= 6) return `${diffDays}日前`;
    if (y === Number(t[1])) return `${mo}/${d}`;
  }
  return `${y}/${mo}/${d}`;
}

function councilAvatarInfo(councilId: string, councilName: string, groupId?: string): { glyph: string; cls: string } {
  if (groupId === 'diet' || councilId === 'diet-mext') return { glyph: '国', cls: 'is-diet' };
  if (groupId === 'chukyo') return { glyph: '中', cls: 'is-chukyo' };
  if (groupId === 'statutory') return { glyph: '科', cls: 'is-statutory' };
  if (groupId === 'cabinet') {
    if (councilName.includes('財務')) return { glyph: '財', cls: 'is-cabinet' };
    return { glyph: '内', cls: 'is-cabinet' };
  }
  if (groupId === 'mext-panels') return { glyph: '文', cls: 'is-mext' };
  return { glyph: (councilName || '会').slice(0, 1), cls: 'is-mext' };
}

/**
 * Shared X/Twitter-inspired Airy Chronological Feed (Desktop 740px column + Mobile full-bleed):
 * - Generous whitespace & open left avatar gutter (40px round monogram)
 * - Natural reading rhythm: author + handle·time -> unwrapped headline -> paragraph break -> 2-3 line summary
 * - Quote-post style card for diffFromPrevious; quiet monochrome icon meta row
 */
export function renderFeedMarkup(opts: FeedRenderOptions): string {
  const {
    meetings,
    totalScopedCount = 0,
    hasActiveFilters = false,
    isLoadingArchive = false,
    todayIso,
    windowMode = 'recent3m',
    readIds,
    newMeetingIds,
    themes = [],
    activeTheme = '',
    activeCouncil = '',
    councilGroupById = {},
    councilOfficialUrl = '',
    councilOfficialLabel = '公式ページ',
    limit = 60,
    basePath = '/',
  } = opts;

  const nw = normalizeWindowMode(windowMode);
  const allMeetings = meetings
    .filter((m) => m.minutesStatus !== 'scheduled')
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.sessionNumber - a.sessionNumber);

  // 1. X-style Underline Topic Tabs (or concise council bar when inspecting 1 council)
  let topBarHtml = '';
  if (activeCouncil) {
    topBarHtml = `
      <div class="xfeed-subbar">
        <span class="xfeed-council-count tabular">${allMeetings.length}回の記録</span>
        ${
          councilOfficialUrl
            ? `<a class="xfeed-official-link" href="${escHtml(councilOfficialUrl)}" target="_blank" rel="noopener noreferrer"><span>${escHtml(councilOfficialLabel)}</span><svg class="ext-ico" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 2.5h5v5"/><path d="M9.5 2.5L4 8"/></svg></a>`
            : ''
        }
      </div>
    `;
  } else if (themes.length > 0) {
    topBarHtml = `
      <div class="xfeed-tabbar-wrap">
        <div class="xfeed-tabbar" role="tablist" aria-label="テーマ">
          <button type="button" class="xfeed-tab" data-feed-theme="" role="tab" aria-selected="${activeTheme === ''}">すべて</button>
          ${themes
            .map(
              (t) => `
            <button
              type="button"
              class="xfeed-tab"
              data-feed-theme="${escHtml(t.slug)}"
              role="tab"
              aria-selected="${activeTheme === t.slug}"
            >${escHtml(t.shortTitle)}</button>
          `
            )
            .join('')}
        </div>
      </div>
    `;
  }

  // 2. Quiet Next Milestone Banner (Only when a specific theme is selected)
  let milestoneHtml = '';
  if (!activeCouncil && activeTheme) {
    const tObj = themes.find((t) => t.slug === activeTheme);
    if (tObj?.nextMilestone?.date) {
      const themeUrl = `${basePath.replace(/\/?$/, '/')}themes/${encodeURIComponent(tObj.slug)}/`;
      milestoneHtml = `
        <div class="xfeed-milestone">
          <div class="xfeed-milestone-head">
            <span class="xfeed-milestone-date tabular">今後の予定 · ${escHtml(tObj.nextMilestone.date)}</span>
            <a class="xfeed-milestone-link" href="${escHtml(themeUrl)}">テーマ解説 →</a>
          </div>
          ${tObj.nextMilestone.label ? `<div class="xfeed-milestone-text">${escHtml(tObj.nextMilestone.label)}</div>` : ''}
        </div>
      `;
    }
  }

  if (isLoadingArchive && !allMeetings.length) {
    return `
      <div class="xfeed-root">
        ${topBarHtml}
        ${milestoneHtml}
        <div class="mfeed-empty">
          <p>過去の会議記録を読み込んでいます…</p>
        </div>
      </div>
    `;
  }

  if (!allMeetings.length) {
    const hasOutsidePeriod = !isLongWindow(nw) && totalScopedCount > 0;
    return `
      <div class="xfeed-root">
        ${topBarHtml}
        ${milestoneHtml}
        <div class="mfeed-empty">
          ${
            hasOutsidePeriod
              ? `<p>この期間（${escHtml(windowModeLabel(nw))}）の開催記録はありません。</p>
                 <button type="button" class="flow-more-btn" data-jump-window="all">全期間を表示</button>`
              : hasActiveFilters
                ? `<p>現在の絞り込み条件に一致する会議はありません。</p>
                   <button type="button" class="flow-more-btn" data-feed-reset-filters="true">絞り込みを解除</button>`
                : `<p>条件に一致する会議が見つかりませんでした。</p>`
          }
        </div>
      </div>
    `;
  }

  const shownMeetings = allMeetings.slice(0, limit);
  const remaining = Math.max(0, allMeetings.length - shownMeetings.length);
  const currentYear = (todayIso || '2026-01-01').slice(0, 4);
  let lastYear = currentYear;

  const postsHtml = shownMeetings
    .map((m, idx) => {
      const itemYear = (m.date || '').slice(0, 4);
      let yearSep = '';
      if (itemYear && itemYear !== lastYear && (idx > 0 || itemYear !== currentYear)) {
        yearSep = `<div class="xfeed-year-sep tabular"><span>${escHtml(itemYear)}年</span></div>`;
      }
      if (itemYear) lastYear = itemYear;

      const isPending = m.minutesStatus === 'pending';
      const isMaterialsOnly = m.minutesStatus === 'materials_only';
      const isRead = readIds ? readIds.has(m.id) : false;
      const isNew = newMeetingIds ? newMeetingIds.has(m.id) : false;
      const sess = sessionText(m);
      const relTime = fmtFeedRelativeDate(m.date, todayIso);
      const av = councilAvatarInfo(m.councilId, m.councilName, councilGroupById[m.councilId]);
      const summaryText = m.summary && m.summary[0] ? m.summary[0] : '';
      const diffPoint = m.diffFromPrevious?.hasDiff && m.diffFromPrevious.points?.[0] ? m.diffFromPrevious.points[0] : '';
      const docCount = typeof m.docCount === 'number' ? m.docCount : (m.documents || []).length;

      return `${yearSep}
        <button
          type="button"
          class="xfeed-post"
          data-feed-open-meeting="${escHtml(m.id)}"
          data-meeting-id="${escHtml(m.id)}"
          data-pending="${isPending}"
          data-read="${isRead}"
        >
          <span class="xfeed-avatar-col" aria-hidden="true">
            <span class="xfeed-avatar ${av.cls}">${escHtml(av.glyph)}</span>
            ${isPending || (isNew && !isRead) ? `<span class="xfeed-av-dot${isPending ? ' is-pending' : ' is-new'}"></span>` : ''}
          </span>

          <span class="xfeed-body">
            <span class="xfeed-head">
              <span class="xfeed-author">${escHtml(m.councilName)}</span>
              <span class="xfeed-handle tabular">${sess ? `${escHtml(sess)} · ` : ''}${escHtml(relTime)}</span>
            </span>

            <span class="xfeed-headline">${escHtml(m.headline)}</span>

            ${m.summaryStale ? '<span class="xfeed-meta-item xfeed-stale is-pending">要約：要再確認（資料更新）</span>' : ''}
            ${summaryText ? `<span class="xfeed-summary">${escHtml(summaryText)}</span>` : ''}

            ${
              diffPoint
                ? `
                  <span class="xfeed-quote">
                    <span class="xfeed-quote-k">前回からの変化</span>
                    <span class="xfeed-quote-v">${escHtml(diffPoint)}</span>
                  </span>
                `
                : ''
            }

            <span class="xfeed-meta-row">
              ${
                isPending
                  ? '<span class="xfeed-meta-item is-pending"><i class="xfeed-meta-dot" aria-hidden="true"></i>資料公開</span>'
                  : isMaterialsOnly
                    ? '<span class="xfeed-meta-item">資料のみ</span>'
                    : '<span class="xfeed-meta-item">議事録済</span>'
              }
              ${
                docCount > 0
                  ? `<span class="xfeed-meta-item tabular">
                      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                        <path d="M4.5 2.5h5l3 3v8a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>
                        <path d="M9.5 2.5v3h3" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>
                      </svg>
                      ${docCount}
                    </span>`
                  : ''
              }
              ${m.phase ? `<span class="xfeed-meta-item">${escHtml(m.phase)}</span>` : ''}
            </span>
          </span>
        </button>
      `;
    })
    .join('');

  const loadMoreHtml =
    remaining > 0
      ? `
        <div class="mfeed-more-wrap">
          <button type="button" class="flow-more-btn" data-feed-load-more="true">
            さらに表示（残り ${remaining}回）
          </button>
        </div>
      `
      : '';

  return `
    <div class="xfeed-root">
      ${topBarHtml}
      ${milestoneHtml}
      <div class="xfeed-stream">
        ${postsHtml}
      </div>
      ${loadMoreHtml}
    </div>
  `;
}

/**
 * Clean Mobile Swimlane Timeline (<= 767px when user selects "線表"):
 * - Fixes category intrusion completely: .rm-mob-lane-head sits on an opaque header strip above .rm-mob-track,
 *   and vertical month bands & today line render strictly inside .rm-mob-track.
 */
export function renderMobileTimelineMarkup(
  opts: RoadmapRenderOptions & { selectedMeetingId?: string | null }
): string {
  const rows = orderedRows(opts);
  const {
    todayIso,
    axis,
    windowMode = 'recent3m',
    showMilestoneColumn = true,
    readIds,
    newMeetingIds,
    latestMeeting,
    selectedMeetingId,
  } = opts;
  if (!rows.length) return '';

  const nw = normalizeWindowMode(windowMode);
  const scale = buildTimelineScale(todayIso, nw, false, rows, true);

  const allVisible = rows
    .flatMap((r) => filterMeetingsByWindow(r.items, nw, todayIso))
    .filter((m) => m.minutesStatus !== 'scheduled');
  const activeMeeting =
    (selectedMeetingId ? allVisible.find((m) => m.id === selectedMeetingId) : null) ||
    (nw === 'history' && allVisible.length ? allVisible.reduce((a, b) => b.date < a.date ? b : a) : null) ||
    latestMeeting ||
    [...allVisible].sort((a, b) => (b.date || '').localeCompare(a.date || ''))[0] ||
    null;
  const activeId = activeMeeting?.id || '';
  const activeCouncilId = activeMeeting?.councilId || '';

  const bandsHeaderHtml = scale.bands
    .map(
      (b) => `
      <div
        class="rm-mob-month-col${b.isAlt ? ' is-alt' : ''}${b.isYearStart ? ' is-year' : ''}"
        style="left:${b.leftPct.toFixed(3)}%;width:${b.widthPct.toFixed(3)}%;"
      >
        ${b.hideLabel ? '' : `<span class="rm-mob-month-name">${escHtml(b.label)}</span>`}
        ${(b.subTicks || [])
          .map(
            (st) =>
              `<span class="rm-mob-sub-month" style="left:${st.leftPct.toFixed(2)}%;">${escHtml(st.label)}</span>`
          )
          .join('')}
      </div>
    `
    )
    .join('');

  const bandsTrackHtml = scale.bands
    .map(
      (b, idx) => `
      <div
        class="rm-mob-band${b.isAlt ? ' is-alt' : ''}${idx > 0 ? ' has-edge' : ''}${b.isYearStart ? ' is-year' : ''}"
        style="left:${b.leftPct.toFixed(3)}%;width:${b.widthPct.toFixed(3)}%;"
      ></div>
    `
    )
    .join('');

  let maxNodeRatio = 0;

  const renderedLanes = rows.map((row) => {
    const visibleItems = filterMeetingsByWindow(row.items, nw, todayIso).filter(
      (m) => m.minutesStatus !== 'scheduled'
    );
    const positioned = layoutRowNodes(visibleItems, scale);

    if (positioned.length) {
      maxNodeRatio = Math.max(maxNodeRatio, positioned[positioned.length - 1].x / scale.designWidth);
    }

    const firstPct = positioned.length ? (positioned[0].x / scale.designWidth) * 100 : 0;
    const lastPct = positioned.length ? (positioned[positioned.length - 1].x / scale.designWidth) * 100 : 0;
    const hasBottom = positioned.some((p) => p.lane === 'bottom');

    const nodesHtml = positioned
      .map(({ m, x, lane }, i) => {
        const isLatest = i === positioned.length - 1;
        const isSelected = m.id === activeId;
        const isCouncilMatch = !isSelected && Boolean(activeCouncilId && m.councilId === activeCouncilId);
        const isRead = readIds ? readIds.has(m.id) : false;
        const isNew = newMeetingIds ? newMeetingIds.has(m.id) : false;
        const leftPct = (x / scale.designWidth) * 100;
        const dateLabel = isLongWindow(nw) && scale.multiYear ? fmtYearMonthDayShort(m.date) : fmtMonthDay(m.date);
        const cueLabel = axis === 'council' || isHistoricalCouncil(m.councilId) ? sessionShortCue(m) : councilShortCue(m.councilId, m.councilName);

        return `
          <button
            type="button"
            class="rm-mob-node"
            data-mob-node="true"
            data-meeting-id="${escHtml(m.id)}"
            data-council-id="${escHtml(m.councilId)}"
            data-pending="${m.minutesStatus === 'pending'}"
            data-latest="${isLatest}"
            data-selected="${isSelected}"
            ${isCouncilMatch ? 'data-council-match="true"' : ''}
            data-read="${isRead}"
            data-new="${isNew}"
            data-lane="${lane}"
            style="left:${leftPct.toFixed(3)}%;"
            aria-label="${escHtml(`${isNew ? '新着 ' : ''}${fmtDateDot(m.date)} ${m.councilName} ${sessionText(m)} ${m.headline}`)}"
          >
            <span class="rm-mob-ntick" aria-hidden="true"></span>
            <span class="rm-mob-nlabel">
              <span class="rm-mob-ndate tabular">${escHtml(dateLabel)}${isNew && !isRead ? '<span class="rm-new-dot" aria-hidden="true"></span>' : ''}</span>
              <span class="rm-mob-ncue">${escHtml(cueLabel)}</span>
            </span>
          </button>
        `;
      })
      .join('');

    const dueChip =
      showMilestoneColumn && scale.showToday && row.futureDate
        ? `<span class="rm-mob-lane-due tabular">予定 ${escHtml(row.futureDate)}</span>`
        : '';

    const mobLatestPhased = axis === 'council' ? [...visibleItems].reverse().find((m) => Boolean(m.phase)) : null;
    const mobPhase = mobLatestPhased?.phase || '';
    const mobStageIdx = mobPhase ? opts.phases.indexOf(mobPhase) : -1;
    const mobPhaseHtml =
      axis === 'council' && mobPhase && mobStageIdx >= 0
        ? `<span class="rm-mob-lane-phase">${statusGlyphSvg(mobStageIdx)}<span>${escHtml(mobPhase)}</span></span>`
        : '';

    return {
      isEmpty: positioned.length === 0,
      html: `
      <div
        class="rm-mob-lane rm-mob-lane-clean"
        data-has-bottom="${hasBottom}"
        data-empty="${positioned.length === 0}"
        data-priority="${Boolean(row.isPriority)}"
      >
        <div class="rm-mob-lane-head rm-mob-lane-head-clean">
          <div class="rm-mob-lane-head-left">
            ${row.isPriority ? '<span class="rm-priority-sq" aria-hidden="true"></span>' : ''}
            <a
              class="rm-mob-lane-title"
              href="${escHtml(row.href)}"
              ${row.external ? 'target="_blank" rel="noopener noreferrer"' : ''}
            >${escHtml(row.title)}</a>
            ${mobPhaseHtml}
          </div>
          ${dueChip}
        </div>

        <div class="rm-mob-track rm-mob-track-clean">
          ${bandsTrackHtml}
          ${scale.showToday ? '<div class="rm-mob-now-line" aria-hidden="true"></div>' : ''}
          <div class="rm-mob-rail-base"></div>
          ${
            positioned.length > 0
              ? `<div class="rm-mob-rail-ribbon" style="left:${firstPct.toFixed(3)}%;width:${Math.max(1.2, lastPct - firstPct).toFixed(3)}%;"></div>`
              : '<span class="rm-mob-empty-track">開催なし</span>'
          }
          ${nodesHtml}
        </div>
      </div>
    `,
    };
  });

  const mobActive = renderedLanes.filter((l) => !l.isEmpty);
  const mobInactive = renderedLanes.filter((l) => l.isEmpty);
  const lanesHtml =
    axis === 'council' && mobActive.length > 0 && mobInactive.length > 0
      ? `${mobActive.map((l) => l.html).join('')}
        <details class="rm-inactive-group rm-inactive-mob">
          <summary class="rm-inactive-summary">この期間に開催がない会議体（${mobInactive.length}件）を表示</summary>
          ${mobInactive.map((l) => l.html).join('')}
        </details>`
      : renderedLanes.map((l) => l.html).join('');

  return `
    <div class="rm-mob-controls">
      <div class="rm-mob-seg" role="group" aria-label="表示軸">
        <button type="button" class="rm-mob-seg-btn" data-mob-axis="theme" aria-pressed="${axis === 'theme'}">テーマ別</button>
        <button type="button" class="rm-mob-seg-btn" data-mob-axis="council" aria-pressed="${axis === 'council'}">会議体別</button>
      </div>
      <div class="rm-mob-ctrl-right">
        <span class="rm-mob-micro-legend" aria-hidden="true">
          <span class="rm-mob-leg"><i class="is-pub"></i>議事録</span>
          <span class="rm-mob-leg"><i class="is-pen"></i>資料</span>
        </span>
        ${
          scale.showToday
            ? '<button type="button" class="rm-mob-today-btn" data-mob-jump-today="true">今日</button>'
            : ''
        }
      </div>
    </div>

    <div class="rm-frame rm-mob-frame" data-can-left="false" data-can-right="false">
      <div
        class="rm-mob-scroll"
        data-roadmap-scroll="true"
        data-show-today="${scale.showToday}"
        data-start-at-oldest="${nw === 'history'}"
        data-max-ratio="${maxNodeRatio.toFixed(3)}"
      >
        <div class="rm-mob-canvas" style="width:${scale.designWidth}px;">
          <div class="rm-mob-axis-bar tabular">
            ${bandsHeaderHtml}
            ${
              scale.showToday
                ? `<div class="rm-mob-now-line" aria-hidden="true"></div><div class="rm-mob-now-tag">今日 ${fmtMonthDay(todayIso)}</div>`
                : ''
            }
          </div>
          ${lanesHtml}
        </div>
      </div>
    </div>

    <div class="rm-mob-peek-wrap">
      <button
        type="button"
        id="rm-mob-peek"
        class="rm-mob-peek"
        data-peek-meeting-id="${escHtml(activeId)}"
      >
        ${renderMobilePeekInner(activeMeeting, axis)}
      </button>
    </div>
  `;
}

export interface RoadmapScrollApi {
  alignInitial: () => void;
  panBy: (direction: -1 | 1) => void;
  jumpToToday: () => void;
  syncScrollIndicators: () => void;
  destroy: () => void;
}

export function initRoadmapViewport(
  container: HTMLElement | null,
  onScrollState?: (state: { canLeft: boolean; canRight: boolean; isScrollable: boolean }) => void
): RoadmapScrollApi {
  const noop: RoadmapScrollApi = {
    alignInitial: () => {},
    panBy: () => {},
    jumpToToday: () => {},
    syncScrollIndicators: () => {},
    destroy: () => {},
  };
  if (!container) return noop;

  const frame = container.querySelector('.rm-frame') as HTMLElement | null;
  const scroller = container.querySelector('[data-roadmap-scroll]') as HTMLElement | null;
  if (!frame || !scroller) {
    onScrollState?.({ canLeft: false, canRight: false, isScrollable: false });
    return noop;
  }

  function syncScrollIndicators() {
    if (!frame || !scroller) return;
    if (scroller.clientWidth > 0) {
      frame.style.setProperty('--mob-vp-w', `${scroller.clientWidth}px`);
    }
    const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
    const isScrollable = maxScroll > 6;
    const canLeft = isScrollable && scroller.scrollLeft > 8;
    const canRight = isScrollable && scroller.scrollLeft < maxScroll - 8;
    frame.setAttribute('data-can-left', String(canLeft));
    frame.setAttribute('data-can-right', String(canRight));
    onScrollState?.({ canLeft, canRight, isScrollable });
  }

  function getTodayScrollLeft(): number {
    if (!scroller) return 0;
    return Math.max(0, scroller.scrollWidth - scroller.clientWidth);
  }

  function alignInitial() {
    if (!scroller) return;
    const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
    if (maxScroll <= 4) {
      scroller.scrollLeft = 0;
      syncScrollIndicators();
      return;
    }
    const showToday = scroller.getAttribute('data-show-today') === 'true';
    if (scroller.dataset.startAtOldest === 'true') {
      scroller.scrollLeft = 0;
    } else if (showToday) {
      scroller.scrollLeft = getTodayScrollLeft();
    } else {
      const maxRatio = Number(scroller.getAttribute('data-max-ratio') || '0.5');
      scroller.scrollLeft = Math.max(0, Math.min(maxScroll, Math.round(maxScroll * Math.min(1, maxRatio))));
    }
    syncScrollIndicators();
  }

  function panBy(direction: -1 | 1) {
    if (!scroller) return;
    const step = Math.max(240, Math.round(scroller.clientWidth * 0.45));
    scroller.scrollBy({ left: direction * step, behavior: 'smooth' });
  }

  function jumpToToday() {
    if (!scroller) return;
    scroller.scrollTo({ left: getTodayScrollLeft(), behavior: 'smooth' });
  }

  scroller.addEventListener('scroll', syncScrollIndicators, { passive: true });
  window.addEventListener('resize', syncScrollIndicators, { passive: true });

  // Quiet horizontal drag-to-pan on empty timeline track
  let dragging = false;
  let dragStartX = 0;
  let dragStartScroll = 0;
  let moved = false;

  const onMouseDown = (e: MouseEvent) => {
    if (e.button !== 0) return;
    const t = e.target instanceof Element ? e.target : null;
    if (!t || t.closest('button, a')) return;
    if (!t.closest('.rm-track, .rm-months')) return;
    dragging = true;
    moved = false;
    dragStartX = e.clientX;
    dragStartScroll = scroller.scrollLeft;
    scroller.setAttribute('data-dragging', 'true');
  };

  const onMouseMove = (e: MouseEvent) => {
    if (!dragging) return;
    const dx = e.clientX - dragStartX;
    if (Math.abs(dx) > 4) moved = true;
    scroller.scrollLeft = dragStartScroll - dx;
  };

  const onMouseUp = () => {
    if (!dragging) return;
    dragging = false;
    scroller.removeAttribute('data-dragging');
    if (moved) {
      const swallow = (ev: MouseEvent) => {
        ev.stopPropagation();
      };
      scroller.addEventListener('click', swallow, { capture: true, once: true });
      window.setTimeout(() => scroller.removeEventListener('click', swallow, { capture: true }), 40);
    }
  };

  const onJumpClick = (e: MouseEvent) => {
    const btn = (e.target instanceof Element ? e.target : null)?.closest('[data-jump-ratio]');
    if (!btn) return;
    const ratio = Number(btn.getAttribute('data-jump-ratio') || '0');
    const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
    const trackWidth = scroller.querySelector<HTMLElement>('.rm-months')?.offsetWidth || scroller.scrollWidth;
    scroller.scrollTo({ left: Math.max(0, Math.min(maxScroll, Math.round(trackWidth * ratio - 40))), behavior: 'smooth' });
  };

  container.addEventListener('click', onJumpClick);
  scroller.addEventListener('mousedown', onMouseDown);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);

  alignInitial();

  return {
    alignInitial,
    panBy,
    jumpToToday,
    syncScrollIndicators,
    destroy: () => {
      container.removeEventListener('click', onJumpClick);
      scroller.removeEventListener('scroll', syncScrollIndicators);
      scroller.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('resize', syncScrollIndicators);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    },
  };
}

export interface RoadmapInteractionCallbacks {
  getHoverMode?: () => 'popup' | 'inspector' | 'off';
  onInspectMeeting?: (m: RoadmapMeetingItem) => void;
  onPinMeeting?: (m: RoadmapMeetingItem) => void;
  isPinned?: (id: string) => boolean;
}

function cssAttrEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

export function bindRoadmapSpotlight(
  container: HTMLElement | null,
  meetingMap: Map<string, RoadmapMeetingItem>,
  options: {
    shouldKeepOnLeave?: (nextTarget?: EventTarget | null, kind?: 'mouse' | 'focus') => boolean;
    shouldDeferHover?: (target: Element) => boolean;
  } = {}
) {
  if (!container) {
    return {
      clear: () => {},
      cancelPending: () => {},
      flushPending: () => {},
    };
  }

  let pendingHoverTarget: Element | null = null;

  function clearSpotlight() {
    pendingHoverTarget = null;
    const frame = container!.querySelector('.rm-frame');
    if (frame) {
      frame.classList.remove('has-row-hover', 'has-node-hover');
    }
    container!.querySelectorAll('.is-row-active, .is-row-related').forEach((el) => {
      el.classList.remove('is-row-active', 'is-row-related');
    });
    container!.querySelectorAll('.is-node-active, .is-same-meeting, .is-same-council').forEach((el) => {
      el.classList.remove('is-node-active', 'is-same-meeting', 'is-same-council');
    });
    container!.querySelectorAll('[data-council-match="true"]').forEach((el) => {
      el.removeAttribute('data-council-match');
    });
    const preview = container!.querySelector('#roadmap-preview');
    if (preview) {
      const def = preview.getAttribute('data-default-text');
      if (def !== null) preview.textContent = def;
    }
  }

  function applyTarget(target: EventTarget | null) {
    if (!(target instanceof Element)) return;
    pendingHoverTarget = null;
    const frame = container!.querySelector('.rm-frame');
    if (!frame) return;

    const row = target.closest('.rm-row');
    if (!row) {
      clearSpotlight();
      return;
    }

    const rowCount = frame.querySelectorAll('.rm-row').length;
    const node = target.closest('[data-roadmap-dot]');

    frame.classList.remove('has-row-hover', 'has-node-hover');
    frame.querySelectorAll('.is-row-active, .is-row-related').forEach((el) => {
      el.classList.remove('is-row-active', 'is-row-related');
    });
    frame.querySelectorAll('.is-node-active, .is-same-meeting, .is-same-council').forEach((el) => {
      el.classList.remove('is-node-active', 'is-same-meeting', 'is-same-council');
    });
    frame.querySelectorAll('[data-council-match="true"]').forEach((el) => {
      el.removeAttribute('data-council-match');
    });

    if (node) {
      const mid = node.getAttribute('data-meeting-id') || '';
      const cid = node.getAttribute('data-council-id') || '';
      frame.classList.add('has-node-hover');
      node.classList.add('is-node-active');
      row.classList.add('is-row-related');

      let crossCount = 0;
      if (mid) {
        frame.querySelectorAll(`[data-roadmap-dot][data-meeting-id="${cssAttrEscape(mid)}"]`).forEach((el) => {
          crossCount += 1;
          const rEl = el.closest('.rm-row');
          if (rEl) rEl.classList.add('is-row-related');
          if (el !== node) el.classList.add('is-same-meeting');
        });
      }
      if (cid) {
        frame.querySelectorAll(`[data-roadmap-dot][data-council-id="${cssAttrEscape(cid)}"]`).forEach((el) => {
          if (el !== node && !el.classList.contains('is-same-meeting')) {
            el.classList.add('is-same-council');
            el.setAttribute('data-council-match', 'true');
            const rEl = el.closest('.rm-row');
            if (rEl) rEl.classList.add('is-row-related');
          }
        });
      }

      const preview = container!.querySelector('#roadmap-preview');
      const m = mid ? meetingMap.get(mid) : undefined;
      if (preview && m) {
        const crossTag = crossCount > 1 ? `[${crossCount}テーマ横断] ` : '';
        preview.textContent = `${crossTag}${fmtDateDot(m.date)}　${m.councilName} ${sessionText(m)}　${m.headline}`;
      }
      return;
    }

    if (rowCount > 1) {
      frame.classList.add('has-row-hover');
      row.classList.add('is-row-active');
    }
    const preview = container!.querySelector('#roadmap-preview');
    if (preview) {
      const def = preview.getAttribute('data-default-text');
      if (def !== null) preview.textContent = def;
    }
  }

  container.addEventListener('mouseover', (e) => {
    const t = e.target;
    if (!(t instanceof Element)) return;
    if (options.shouldDeferHover?.(t)) {
      pendingHoverTarget = t;
      return;
    }
    applyTarget(t);
  });
  container.addEventListener('focusin', (e) => applyTarget(e.target));
  container.addEventListener('mouseleave', (e) => {
    if (options.shouldKeepOnLeave?.(e.relatedTarget, 'mouse')) return;
    const active = document.activeElement;
    if (active instanceof Element && container.contains(active) && active.closest('.rm-row')) {
      applyTarget(active);
      return;
    }
    clearSpotlight();
  });
  container.addEventListener('focusout', (e) => {
    const next = e.relatedTarget;
    if (options.shouldKeepOnLeave?.(next, 'focus')) return;
    if (!(next instanceof Node) || !container.contains(next)) {
      clearSpotlight();
    }
  });

  return {
    clear: clearSpotlight,
    cancelPending: () => {
      pendingHoverTarget = null;
    },
    flushPending: () => {
      if (!pendingHoverTarget) return;
      const target = pendingHoverTarget;
      pendingHoverTarget = null;
      if (target.isConnected && container.contains(target)) {
        applyTarget(target);
      } else {
        clearSpotlight();
      }
    },
  };
}

export function bindRoadmapTooltips(
  container: HTMLElement | null,
  tooltipEl: HTMLElement | null,
  meetingMap: Map<string, RoadmapMeetingItem>,
  phases: string[],
  callbacks: RoadmapInteractionCallbacks = {}
) {
  if (!container || !tooltipEl) {
    return {
      hide: () => {},
      getHoveredMeeting: () => null as RoadmapMeetingItem | null,
    };
  }

  let hideTimer: number | null = null;
  let showTimer: number | null = null;
  let hoveredMeeting: RoadmapMeetingItem | null = null;
  let tooltipHovered = false;
  let tooltipFocused = false;
  let pointerInContainer = false;

  function hasFocusInside(): boolean {
    const active = document.activeElement;
    return active instanceof Node && (container!.contains(active) || tooltipEl!.contains(active));
  }

  const spotlight = bindRoadmapSpotlight(container, meetingMap, {
    shouldKeepOnLeave: (nextTarget, kind) =>
      tooltipHovered ||
      tooltipFocused ||
      (nextTarget instanceof Node && tooltipEl!.contains(nextTarget)) ||
      (kind === 'mouse' && tooltipEl!.getAttribute('data-visible') === 'true'),
    shouldDeferHover: (target) =>
      tooltipEl!.getAttribute('data-visible') === 'true' &&
      !target.closest('[data-roadmap-dot], .rm-left, .rm-status'),
  });

  function clearTimers() {
    if (hideTimer !== null) {
      window.clearTimeout(hideTimer);
      hideTimer = null;
    }
    if (showTimer !== null) {
      window.clearTimeout(showTimer);
      showTimer = null;
    }
  }

  function scheduleHide() {
    if (showTimer !== null) {
      window.clearTimeout(showTimer);
      showTimer = null;
    }
    if (hideTimer !== null) window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
      tooltipEl!.setAttribute('data-visible', 'false');
      tooltipEl!.setAttribute('aria-hidden', 'true');
      hoveredMeeting = null;
      if (pointerInContainer) {
        spotlight.flushPending();
      } else if (!tooltipHovered && !hasFocusInside()) {
        spotlight.clear();
      } else {
        spotlight.cancelPending();
      }
    }, 150);
  }

  function hideNow() {
    clearTimers();
    tooltipHovered = false;
    tooltipFocused = false;
    tooltipEl!.setAttribute('data-visible', 'false');
    tooltipEl!.setAttribute('aria-hidden', 'true');
    hoveredMeeting = null;
    spotlight.clear();
  }

  function showAt(el: Element, html: string, placement: 'top' | 'right' = 'top') {
    clearTimers();
    const isAlreadyVisible = tooltipEl!.getAttribute('data-visible') === 'true';

    const render = () => {
      const rect = el.getBoundingClientRect();
      tooltipEl!.innerHTML = html;

      if (placement === 'right') {
        const cell = el.closest('.rm-status, .rm-left') || el;
        const cellRect = cell.getBoundingClientRect();
        const canFitRight = cellRect.right + 330 < window.innerWidth;
        if (canFitRight) {
          const x = cellRect.right + 14;
          const y = Math.max(150, Math.min(window.innerHeight - 150, rect.top + rect.height / 2));
          tooltipEl!.setAttribute('data-placement', 'right');
          tooltipEl!.style.left = `${x}px`;
          tooltipEl!.style.top = `${y}px`;
        } else {
          const x = Math.max(195, Math.min(window.innerWidth - 195, rect.left + rect.width / 2));
          tooltipEl!.setAttribute('data-placement', 'bottom');
          tooltipEl!.style.left = `${x}px`;
          tooltipEl!.style.top = `${rect.bottom + 12}px`;
        }
      } else {
        const halfW = 198;
        const x = Math.max(halfW, Math.min(window.innerWidth - halfW, rect.left + rect.width / 2));
        const tipH = tooltipEl!.offsetHeight || 200;
        if (rect.top - tipH - 18 < 68) {
          tooltipEl!.setAttribute('data-placement', 'bottom');
          tooltipEl!.style.left = `${x}px`;
          tooltipEl!.style.top = `${rect.bottom + 12}px`;
        } else {
          tooltipEl!.setAttribute('data-placement', 'top');
          tooltipEl!.style.left = `${x}px`;
          tooltipEl!.style.top = `${rect.top - 10}px`;
        }
      }

      tooltipEl!.setAttribute('data-visible', 'true');
      tooltipEl!.setAttribute('aria-hidden', 'false');
    };

    if (isAlreadyVisible) {
      render();
    } else {
      showTimer = window.setTimeout(render, 60);
    }
  }

  tooltipEl.addEventListener('mouseenter', () => {
    tooltipHovered = true;
    spotlight.cancelPending();
    if (hideTimer !== null) {
      window.clearTimeout(hideTimer);
      hideTimer = null;
    }
  });
  tooltipEl.addEventListener('mouseleave', () => {
    tooltipHovered = false;
    scheduleHide();
  });
  tooltipEl.addEventListener('focusin', () => {
    tooltipFocused = true;
    spotlight.cancelPending();
    if (hideTimer !== null) {
      window.clearTimeout(hideTimer);
      hideTimer = null;
    }
  });
  tooltipEl.addEventListener('focusout', (e) => {
    const next = e.relatedTarget;
    if (!(next instanceof Node) || !tooltipEl!.contains(next)) {
      tooltipFocused = false;
      scheduleHide();
    }
  });
  tooltipEl.addEventListener('click', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    const pinBtn = t?.closest('[data-pin-meeting]');
    if (pinBtn && callbacks.onPinMeeting) {
      const mid = pinBtn.getAttribute('data-pin-meeting') || '';
      const m = meetingMap.get(mid);
      if (m) {
        callbacks.onPinMeeting(m);
        hideNow();
      }
    }
  });

  function handleOver(target: EventTarget | null) {
    if (!(target instanceof Element)) return;
    const mode = callbacks.getHoverMode ? callbacks.getHoverMode() : 'popup';

    const node = target.closest('[data-roadmap-dot]');
    if (node) {
      const m = meetingMap.get(node.getAttribute('data-meeting-id') || '');
      if (!m) return;
      hoveredMeeting = m;

      if (callbacks.onInspectMeeting) {
        callbacks.onInspectMeeting(m);
      }
      if (mode !== 'popup') {
        clearTimers();
        tooltipEl!.setAttribute('data-visible', 'false');
        tooltipEl!.setAttribute('aria-hidden', 'true');
        return;
      }

      const statusHtml =
        m.minutesStatus === 'published'
          ? `<span class="tt-status is-quiet">${escHtml(m.minutesType || '議事録')}</span>`
          : m.minutesStatus === 'scheduled'
            ? `<span class="tt-status is-future">${scheduledLabel(m.date)}</span>`
            : m.minutesStatus === 'materials_only'
              ? `<span class="tt-status is-quiet">資料収録</span>`
              : `<span class="tt-status is-pending">資料公開</span>`;

      const pinned = callbacks.isPinned ? callbacks.isPinned(m.id) : false;
      const pinBtnHtml = callbacks.onPinMeeting
        ? `<button type="button" class="tt-pin-btn" data-pin-meeting="${escHtml(m.id)}" title="比較トレイへ固定 (P)">${pinned ? '固定解除' : '比較固定'}</button>`
        : '';

      let detailBlock = '';
      if (m.diffFromPrevious?.hasDiff && m.diffFromPrevious.points?.[0]) {
        detailBlock = `
          <div class="tt-note-box">
            <div class="tt-note-label">前回からの変化</div>
            <p class="tt-note-text">${escHtml(m.diffFromPrevious.points[0])}</p>
          </div>
        `;
      } else if (m.summary && m.summary[0]) {
        detailBlock = `
          <div class="tt-note-box">
            <div class="tt-note-label">要点</div>
            <p class="tt-note-text">${escHtml(m.summary[0])}</p>
          </div>
        `;
      } else {
        const extraAgenda = (m.agenda || []).filter(
          (a) =>
            a &&
            !['その他', '開会', '閉会', '連絡事項', '議事'].includes(a.trim()) &&
            !(m.headline || '').includes(a.trim())
        );
        if (extraAgenda.length > 0) {
          detailBlock = `
            <div class="tt-note-box">
              <div class="tt-note-label">ほか議題</div>
              <p class="tt-note-text">${escHtml(extraAgenda.slice(0, 2).join(' ／ '))}</p>
            </div>
          `;
        }
      }

      const docCount = typeof m.docCount === 'number' ? m.docCount : (m.documents || []).length;
      const footHint = docCount > 0 ? `配付資料 ${docCount}件 ・ クリックで詳細を開く` : 'クリックで詳細を開く';

      const anchorEl = node.querySelector('.rm-label') || node;
      showAt(
        anchorEl,
        `
        <div class="tt-head tabular">
          <span class="tt-date">${escHtml(fmtDateDot(m.date))}</span>
          <span class="tt-head-right">
            ${statusHtml}
            ${pinBtnHtml}
          </span>
        </div>
        <div class="tt-council">${escHtml(m.councilName)} ${escHtml(sessionText(m))}</div>
        <div class="tt-headline">${escHtml(m.headline)}</div>
        ${detailBlock}
        <div class="tt-foot">${escHtml(footHint)}</div>
      `,
        'top'
      );
      return;
    }

    const pbtn = target.closest('[data-phase-tip]');
    if (pbtn) {
      if (mode === 'off') return;
      const curStep = Number(pbtn.getAttribute('data-phase-tip') || 1);
      const stepsHtml = phases
        .map((p, idx) => {
          const n = idx + 1;
          const st = n === curStep ? 'current' : n < curStep ? 'done' : 'upcoming';
          const icon = st === 'done' ? '✓' : String(n);
          const right =
            st === 'current'
              ? '<span class="tt-step-now">いまここ</span>'
              : st === 'done'
                ? '<span class="tt-step-done">済</span>'
                : '';
          return `
            <div class="tt-step" data-state="${st}">
              <span class="tt-step-left">
                <span class="tt-step-num tabular">${icon}</span>
                <span class="tt-step-name">${escHtml(p)}</span>
              </span>
              ${right}
            </div>
          `;
        })
        .join('');

      showAt(
        pbtn,
        `
        <div class="tt-head">
          <span class="tt-stage-title">いまの局面</span>
          <span class="tt-status is-quiet">編集目安</span>
        </div>
        <div class="tt-steps">${stepsHtml}</div>
      `,
        'right'
      );
    }
  }

  // Quiet vertical scrub hairline across the timeline (cached rect & parsed segments per track)
  let cachedTrack: HTMLElement | null = null;
  let cachedRect: DOMRect | null = null;
  let cachedMeta: { startTs: number; endTs: number; padLeftRatio: number; usableRatio: number; segments: ScrubSegment[] | null } | null = null;
  let cachedLines: HTMLElement[] = [];
  let cachedBadge: HTMLElement | null = null;

  const invalidateScrubCache = () => {
    cachedTrack = null;
    cachedRect = null;
    cachedMeta = null;
  };
  window.addEventListener('resize', invalidateScrubCache, { passive: true });
  container.addEventListener('scroll', invalidateScrubCache, { passive: true, capture: true });

  container.addEventListener('mousemove', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    const track = t?.closest('[data-scrub-track]') as HTMLElement | null;
    const overNode = Boolean(t?.closest('[data-roadmap-dot]'));
    if (!track || overNode) {
      if (cachedLines.length) cachedLines.forEach((l) => (l.style.opacity = '0'));
      if (cachedBadge) cachedBadge.style.opacity = '0';
      return;
    }

    if (track !== cachedTrack || !cachedRect || !cachedMeta) {
      const grid = container.querySelector('.rm-grid') as HTMLElement | null;
      if (!grid) return;
      cachedTrack = track;
      cachedRect = track.getBoundingClientRect();
      cachedLines = Array.from(grid.querySelectorAll('[data-scrub-line]')) as HTMLElement[];
      cachedBadge = grid.querySelector('[data-scrub-badge]') as HTMLElement | null;
      let segments: ScrubSegment[] | null = null;
      const segRaw = track.getAttribute('data-segments');
      if (segRaw) {
        try {
          segments = JSON.parse(segRaw);
        } catch {}
      }
      cachedMeta = {
        startTs: Number(track.getAttribute('data-start-ts') || '0'),
        endTs: Number(track.getAttribute('data-end-ts') || '0'),
        padLeftRatio: Number(track.getAttribute('data-pad-left-ratio') || '0.04'),
        usableRatio: Number(track.getAttribute('data-usable-ratio') || '0.92'),
        segments,
      };
    }

    const rect = cachedRect;
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const ratio = rect.width > 0 ? x / rect.width : 0;

    for (let i = 0; i < cachedLines.length; i += 1) {
      cachedLines[i].style.left = `${(ratio * 100).toFixed(3)}%`;
      cachedLines[i].style.opacity = '0.32';
    }
    if (cachedBadge) {
      const clampedPct = Math.max(6, Math.min(92, ratio * 100));
      cachedBadge.style.left = `${clampedPct.toFixed(2)}%`;
      cachedBadge.textContent = ratioToDateLabel(ratio, cachedMeta);
      cachedBadge.style.opacity = '1';
    }
  });

  container.addEventListener('mouseenter', () => {
    pointerInContainer = true;
  });

  container.addEventListener('mouseleave', () => {
    pointerInContainer = false;
    container.querySelectorAll('[data-scrub-line]').forEach((el) => {
      (el as HTMLElement).style.opacity = '0';
    });
    const badge = container.querySelector('[data-scrub-badge]') as HTMLElement | null;
    if (badge) badge.style.opacity = '0';
    scheduleHide();
  });

  container.addEventListener('mouseover', (e) => handleOver(e.target));
  container.addEventListener('focusin', (e) => handleOver(e.target));
  container.addEventListener('mouseout', (e) => {
    if (
      e.target instanceof Element &&
      (e.target.closest('[data-roadmap-dot]') || e.target.closest('[data-phase-tip]'))
    ) {
      scheduleHide();
    }
  });
  container.addEventListener('focusout', () => scheduleHide());

  return {
    hide: hideNow,
    getHoveredMeeting: () => hoveredMeeting,
  };
}
