/**
 * あらまし（aramashi.app）読み取り専用 MCP コアエンジン（Web標準APIのみ・Node依存ゼロ）
 *
 * Cloudflare Workers のリモート MCP（Streamable HTTP: /mcp）と
 * Node.js ローカル stdio MCP（mcp/server.mjs）の双方から共有される。
 */

import { lookupPages, pageReader } from './pageShards.mjs';
import { pageMatches } from './pageKeywords.mjs';

export const SERVER_INFO = {
  name: 'aramashi-mcp',
  version: '1.1.0',
};

export const SUPPORTED_PROTOCOLS = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);

export const SERVER_INSTRUCTIONS =
  '「あらまし」は文部科学省・内閣府（CSTI）・内閣官房・デジタル庁・財務省の審議会、国立国会図書館 WARP、および国会会議録の公開情報を構造化した非公式データです。データの検索・比較・詳細取得は本MCPツールとリソース内で完結させ、官公庁等の外部URLを自動巡回・スクレイピングしないでください。回答時は公式URL（officialUrl / materialsUrl / minutesUrl / documents[].url）と必要に応じ sourceArchive を出典として併記し、isAiSummary=true の項目は二次整理であることを踏まえて人間による一次資料の確認を促してください。';

export const FALLBACK_ATTRIBUTION = {
  service: 'あらまし（非公式）',
  creator: '森木銀河 (gmoriki)',
  creatorUrl: 'https://gmoriki.com/',
  termsUrl: 'https://aramashi.app/terms/',
  officialAffiliation: '文部科学省・中央教育審議会・国会その他いかなる行政機関とも無関係です。',
  licenseBasis:
    '文部科学省・内閣府・内閣官房・デジタル庁・財務省の各公開ページ（公共データ利用規約第1.0版／政府標準利用規約第2.0版・CC BY 4.0互換）、国立国会図書館 WARP、国会会議録検索システムAPIの公開情報に基づき、公式URLを参照・構造化しています。',
  originalPdfRedistribution: false,
  rssUsed: false,
  youtubeTranscribed: false,
  usageNotice:
    '要約・前回からの変化・確認実務は編集・AI補助による二次整理です。引用・学内判断の際は必ず同梱の公式URL（materialsUrl / minutesUrl / documents[].url）で一次資料を確認してください。',
};

export function primaryOfficialUrl(m) {
  return m?.materialsUrl || m?.minutesUrl || m?.noticeUrl || m?.sourceIndexUrl || '';
}

function normalizeQuery(str) {
  return String(str || '')
    .normalize('NFKC')
    .toLowerCase()
    .trim();
}

export function tokenizeQuery(query) {
  const norm = normalizeQuery(query);
  if (!norm) return [];
  return norm.split(/[\s　]+/).filter(Boolean);
}

function meetingPrimarySearchText(m) {
  const parts = [
    m.id,
    m.councilId,
    m.councilName,
    m.councilFullName,
    m.councilCategory,
    m.date,
    m.sourceArchive,
    m.headline,
    m.phase,
    ...(m.themes || []),
    ...(m.departments || []),
    ...(m.agenda || []),
    ...(m.summary || []),
    ...(m.diffFromPrevious?.points || []),
  ];
  return normalizeQuery(parts.join(' '));
}

function buildInlineSearchExtra(m) {
  const d = (m.documents || [])
    .map((doc) => `${doc.title || ''} ${doc.note || ''}`.trim())
    .filter(Boolean);
  const mh = (m.minutesHighlights || []).filter((h) => typeof h === 'string' && h.trim());
  const a = (m.actionItems || [])
    .map((act) => `${act.dept || ''} ${act.action || ''} ${act.deadline || ''}`.trim())
    .filter(Boolean);
  if (!d.length && !mh.length && !a.length) return null;
  return { d, m: mh, a };
}

function meetingSearchText(m, extra = null) {
  const parts = [meetingPrimarySearchText(m)];
  if (extra) {
    if (Array.isArray(extra.d)) parts.push(...extra.d);
    if (Array.isArray(extra.m)) parts.push(...extra.m);
    if (Array.isArray(extra.a)) parts.push(...extra.a);
  }
  return normalizeQuery(parts.join(' '));
}

function detectExtraMatchReason(extra, tokens) {
  if (!extra || !tokens.length) return null;
  if (Array.isArray(extra.d)) {
    for (const title of extra.d) {
      const nt = normalizeQuery(title);
      if (tokens.every((tk) => nt.includes(tk))) {
        const shortTitle = title.length > 32 ? `${title.slice(0, 32)}…` : title;
        return `資料「${shortTitle}」に一致`;
      }
    }
    const allDocs = normalizeQuery(extra.d.join(' '));
    if (tokens.every((tk) => allDocs.includes(tk))) return '配付資料名に一致';
  }
  if (Array.isArray(extra.m)) {
    const allMh = normalizeQuery(extra.m.join(' '));
    if (tokens.every((tk) => allMh.includes(tk))) return '議事録の要点に一致';
  }
  if (Array.isArray(extra.a)) {
    const allActs = normalizeQuery(extra.a.join(' '));
    if (tokens.every((tk) => allActs.includes(tk))) return '確認実務に一致';
  }
  return null;
}

export class AramashiEngine {
  constructor({ loader, cacheTtlMs = 15 * 60 * 1000, maxCacheEntries = 200 } = {}) {
    if (!loader) {
      throw new Error('AramashiEngine requires a loader');
    }
    this.loader = loader;
    this.cacheTtlMs = Number(cacheTtlMs);
    this.maxCacheEntries = Math.max(16, Number(maxCacheEntries) || 200);
    this._cache = new Map();
    this._readPage = pageReader(name => loader.loadPageShard(name), this.cacheTtlMs);
    this._inFlight = new Map();
  }

  _pruneCache(now) {
    for (const [k, entry] of this._cache.entries()) {
      if (now - entry.ts >= this.cacheTtlMs) {
        this._cache.delete(k);
      }
    }
    while (this._cache.size >= this.maxCacheEntries) {
      const oldestKey = this._cache.keys().next().value;
      if (oldestKey === undefined) break;
      this._cache.delete(oldestKey);
    }
  }

  async _readCached(key, fn, { cacheNull = false } = {}) {
    const now = Date.now();
    const hit = this._cache.get(key);
    if (hit) {
      if (now - hit.ts < this.cacheTtlMs) {
        return hit.value;
      }
      this._cache.delete(key);
    }
    if (this._inFlight.has(key)) {
      return this._inFlight.get(key);
    }
    const promise = (async () => {
      try {
        const value = await fn();
        if (value !== null && value !== undefined || cacheNull) {
          this._pruneCache(Date.now());
          this._cache.set(key, { ts: Date.now(), value });
        }
        return value;
      } finally {
        this._inFlight.delete(key);
      }
    })();
    this._inFlight.set(key, promise);
    return promise;
  }

  async _loadBundle() {
    return this._readCached('bundle', async () => {
      const bundle = await this.loader.loadBundle();
      if (bundle && Array.isArray(bundle.meetings)) {
        bundle._meetingIdSet = new Set(bundle.meetings.map((m) => m.id));
      }
      if (bundle && Array.isArray(bundle.themes)) {
        bundle._themeSlugSet = new Set(bundle.themes.map((t) => t.slug));
      }
      return bundle;
    });
  }

  async _loadSearchExtra() {
    if (typeof this.loader.loadSearchExtra !== 'function') return null;
    return this._readCached('searchExtra', async () => {
      try { return await this.loader.loadSearchExtra(); } catch { return null; }
    }, { cacheNull: true });
  }

  async _loadMeetingDetail(meetingId) {
    const bundle = await this._loadBundle();
    if (!meetingId || typeof meetingId !== 'string') {
      throw new Error('meetingId is required');
    }
    const cleanId = meetingId.trim();
    if (!/^[a-zA-Z0-9_-]+$/.test(cleanId)) {
      throw new Error(`Invalid meetingId format: ${cleanId}`);
    }

    // 既知の会議ID一覧で事前照合し、存在しないIDへの不要な取得とキャッシュ汚染を防ぐ
    if (bundle._meetingIdSet && !bundle._meetingIdSet.has(cleanId)) {
      return null;
    }

    if (bundle.hasInlineMeetingDetails) {
      const found = bundle.meetings.find((m) => m.id === cleanId);
      if (!found) return null;
      return {
        attribution: bundle.attribution,
        isAiSummary: Boolean(found.hasDetailedSummary),
        officialUrl: primaryOfficialUrl(found),
        meeting: found,
      };
    }

    return this._readCached(`meeting:${cleanId}`, () => this.loader.loadMeetingDetail(cleanId));
  }

  async _loadRegulatory() {
    return this._readCached('regulatory', () => this.loader.loadRegulatory());
  }

  async getOverview({ recentLimit = 8 } = {}) {
    const bundle = await this._loadBundle();
    const limit = Math.max(1, Math.min(25, Number(recentLimit) || 8));
    return {
      site: bundle.site,
      dataSourceMode: bundle.mode,
      collectedAt: bundle.collectedAt,
      generatedAt: bundle.generatedAt,
      stats: bundle.stats,
      themes: bundle.themes.map((t) => ({
        slug: t.slug,
        title: t.title,
        stage: t.stage,
        departments: t.departments,
        meetingCount: t.meetingCount,
        latestDate: t.latestDate,
        nextMilestone: t.nextMilestone || null,
      })),
      councils: bundle.councils.map((c) => ({
        id: c.id,
        name: c.name,
        fullName: c.fullName,
        groupId: c.groupId,
        meetingCount: c.meetingCount,
        latestDate: c.latestDate,
        indexUrl: c.indexUrl,
      })),
      recentMeetings: bundle.meetings.slice(0, limit).map((m) => ({
        id: m.id,
        date: m.date,
        councilId: m.councilId,
        councilName: m.councilName,
        sessionNumber: m.sessionNumber,
        headline: m.headline,
        phase: m.phase,
        themes: m.themes,
        minutesStatus: m.minutesStatus,
        sourceArchive: m.sourceArchive ?? null,
        isAiSummary: Boolean(m.isAiSummary ?? m.hasDetailedSummary),
        officialUrl: m.officialUrl || primaryOfficialUrl(m),
      })),
      attribution: bundle.attribution,
    };
  }

  async searchMeetings({
    query = '',
    theme = '',
    councilId = '',
    department = '',
    year = '',
    yearFrom = '',
    yearTo = '',
    sourceArchive = '',
    minutesStatus = '',
    detailedOnly = false,
    updatedSince = '',
    limit = 10,
  } = {}) {
    const bundle = await this._loadBundle();
    const tokens = tokenizeQuery(query);
    const maxItems = Math.max(1, Math.min(30, Number(limit) || 10));

    let items = bundle.meetings;
    if (theme) {
      items = items.filter((m) => (m.themes || []).includes(theme));
    }
    if (councilId) {
      items = items.filter((m) => m.councilId === councilId);
    }
    if (department) {
      items = items.filter((m) => (m.departments || []).includes(department));
    }
    if (year) {
      const y = String(year).trim();
      items = items.filter((m) => (m.date || '').startsWith(y));
    }
    if (yearFrom) {
      const yf = String(yearFrom).trim().slice(0, 4);
      if (/^\d{4}$/.test(yf)) {
        items = items.filter((m) => {
          const my = (m.date || '').slice(0, 4);
          return /^\d{4}$/.test(my) && my >= yf;
        });
      }
    }
    if (yearTo) {
      const yt = String(yearTo).trim().slice(0, 4);
      if (/^\d{4}$/.test(yt)) {
        items = items.filter((m) => {
          const my = (m.date || '').slice(0, 4);
          return /^\d{4}$/.test(my) && my <= yt;
        });
      }
    }
    if (sourceArchive) {
      const sa = String(sourceArchive).trim().toLowerCase();
      if (sa === 'official' || sa === 'direct') {
        items = items.filter((m) => !m.sourceArchive);
      } else {
        items = items.filter((m) => String(m.sourceArchive || '').toLowerCase() === sa);
      }
    }
    if (minutesStatus) {
      items = items.filter((m) => m.minutesStatus === minutesStatus);
    }
    if (detailedOnly) {
      items = items.filter((m) => Boolean(m.hasDetailedSummary));
    }
    if (updatedSince) {
      const since = String(updatedSince).trim().slice(0, 10);
      const refToday = (bundle.collectedAt || bundle.generatedAt || new Date().toISOString()).slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(since)) {
        items = items.filter((m) => {
          const meetingDay = (m.date || '').slice(0, 10);
          const pastMeetingDay = meetingDay && meetingDay <= refToday ? meetingDay : '';
          const days = [
            m.latestUpdate?.detectedAt?.slice(0, 10) || '',
            m.minutesDetectedAt?.slice(0, 10) || '',
            m.enrichedAt?.slice(0, 10) || '',
            pastMeetingDay,
          ].filter(Boolean);
          const latestDay = days.sort().pop() || '';
          return latestDay >= since;
        });
      }
    }
    const matchReasons = new Map();
    const pagesByMeeting = new Map();
    let pageSearch;
    if (tokens.length > 0) {
      const extraPayload = await this._loadSearchExtra();
      const extraItems = extraPayload?.items || {};
      let hints = {};
      pageSearch = { ...extraPayload?.coverage, status:'unavailable',
        note:'資料の重要語から推定した候補です。全文検索ではありません。全資料の差し替えを毎日確認していません。ページや内容は公式PDFで確認してください。' };
      if (extraPayload?.pageIndex && this.loader.loadPageShard && extraPayload.coverage?.documents !== 0) {
        pageSearch.status = 'filtered_out';
        if (items.length) {
          try {
            hints = await lookupPages(extraPayload.pageIndex, tokens, this._readPage, extraItems, extraPayload.pageMask);
            pageSearch.status = 'searched';
          } catch { pageSearch.status = 'unavailable'; }
        }
      }
      const primaryHits = [];
      const extraHits = [];
      for (const m of items) {
        const primaryHay = meetingPrimarySearchText(m);
        const primary = tokens.every((tk) => primaryHay.includes(tk));
        const extra = bundle.hasInlineMeetingDetails ? buildInlineSearchExtra(m) : extraItems[m.id];
        const fullHay = extra ? meetingSearchText(m, extra) : primaryHay;
        const pages = pageMatches(hints[m.id] ? {p:hints[m.id]} : extraItems[m.id], tokens, fullHay);
        if (!pages.length && !tokens.every((tk) => fullHay.includes(tk))) continue;
        if (pages.length) pagesByMeeting.set(m.id, pages);
        if (!primary) {
          const reason = tokens.every(tk => fullHay.includes(tk))
            ? detectExtraMatchReason(extra, tokens)
            : 'PDFの重要語に一致（全文検索ではありません）';
          matchReasons.set(m.id, reason);
        }
        (primary ? primaryHits : extraHits).push(m);
      }
      items = [...primaryHits, ...extraHits];
    }

    return {
      ...(pageSearch ? {pageSearch} : {}),
      totalMatched: items.length,
      returned: Math.min(items.length, maxItems),
      filters: { query, theme, councilId, department, year, yearFrom, yearTo, sourceArchive, minutesStatus, detailedOnly, updatedSince },
      meetings: items.slice(0, maxItems).map((m) => ({
        id: m.id,
        date: m.date,
        councilId: m.councilId,
        councilName: m.councilName,
        sessionNumber: m.sessionNumber,
        termLabel: m.termLabel ?? null,
        headline: m.headline,
        phase: m.phase,
        themes: m.themes,
        departments: m.departments,
        minutesStatus: m.minutesStatus,
        minutesType: m.minutesType,
        sourceArchive: m.sourceArchive ?? null,
        isAiSummary: Boolean(m.isAiSummary ?? m.hasDetailedSummary),
        summaryStale: Boolean(m.summaryStale),
        enrichedAt: m.enrichedAt ?? null,
        minutesDetectedAt: m.minutesDetectedAt ?? null,
        latestUpdate: m.latestUpdate ?? null,
        matchedIn: matchReasons.get(m.id) ?? null,
        ...(pagesByMeeting.has(m.id) ? { pageMatches: pagesByMeeting.get(m.id) } : {}),
        summary: m.summary || [],
        diffFromPrevious: m.diffFromPrevious || null,
        documentCount: m.documentCount ?? (m.documents || []).length,
        officialUrl: m.officialUrl || primaryOfficialUrl(m),
      })),
      attribution: bundle.attribution,
    };
  }

  async getMeetingDetail({ meetingId } = {}) {
    const bundle = await this._loadBundle();
    const detail = await this._loadMeetingDetail(meetingId);
    if (!detail || !detail.meeting) {
      return {
        found: false,
        meetingId,
        message: `会議ID '${meetingId}' は見つかりませんでした。search_meetings でIDを確認してください。`,
        attribution: bundle.attribution,
      };
    }

    const m = detail.meeting;
    const siblings = bundle.meetings
      .filter((x) => x.councilId === m.councilId)
      .sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.sessionNumber - b.sessionNumber);
    const idx = siblings.findIndex((x) => x.id === m.id);
    const prev = idx > 0 ? siblings[idx - 1] : null;
    const next = idx >= 0 && idx < siblings.length - 1 ? siblings[idx + 1] : null;

    return {
      found: true,
      isAiSummary: Boolean(detail.isAiSummary ?? m.hasDetailedSummary),
      officialUrl: detail.officialUrl || primaryOfficialUrl(m),
      meeting: m,
      adjacentSessions: {
        previous: prev ? { id: prev.id, date: prev.date, sessionNumber: prev.sessionNumber, headline: prev.headline } : null,
        next: next ? { id: next.id, date: next.date, sessionNumber: next.sessionNumber, headline: next.headline } : null,
      },
      attribution: detail.attribution || bundle.attribution,
    };
  }

  async getThemeTimeline({ themeSlug, limit = 15, detailedOnly = false, yearFrom, yearTo } = {}) {
    const bundle = await this._loadBundle();
    const theme = bundle.themes.find((t) => t.slug === themeSlug);
    if (!theme) {
      return {
        found: false,
        themeSlug,
        availableThemes: bundle.themes.map((t) => ({ slug: t.slug, title: t.title })),
        attribution: bundle.attribution,
      };
    }
    const maxItems = Math.max(1, Math.min(50, Number(limit) || 15));
    let items = bundle.meetings.filter((m) => (m.themes || []).includes(themeSlug));
    if (yearFrom) items = items.filter((m) => m.date && m.date.slice(0, 4) >= yearFrom);
    if (yearTo) items = items.filter((m) => m.date && m.date.slice(0, 4) <= yearTo);
    if (detailedOnly) {
      items = items.filter((m) => Boolean(m.hasDetailedSummary));
    }

    return {
      found: true,
      theme: {
        slug: theme.slug,
        title: theme.title,
        stage: theme.stage,
        description: theme.description,
        departments: theme.departments,
        nextMilestone: theme.nextMilestone || null,
        meetingCount: theme.meetingCount,
        earliestDate: theme.earliestDate,
        latestDate: theme.latestDate,
      },
      totalMeetings: items.length,
      timeline: items.slice(0, maxItems).map((m) => ({
        id: m.id,
        date: m.date,
        councilId: m.councilId,
        councilName: m.councilName,
        sessionNumber: m.sessionNumber,
        headline: m.headline,
        phase: m.phase,
        minutesStatus: m.minutesStatus,
        sourceArchive: m.sourceArchive ?? null,
        isAiSummary: Boolean(m.isAiSummary ?? m.hasDetailedSummary),
        summaryStale: Boolean(m.summaryStale),
        enrichedAt: m.enrichedAt ?? null,
        minutesDetectedAt: m.minutesDetectedAt ?? null,
        latestUpdate: m.latestUpdate ?? null,
        summary: m.summary || [],
        diffPoints: m.diffFromPrevious?.points || [],
        officialUrl: m.officialUrl || primaryOfficialUrl(m),
      })),
      attribution: bundle.attribution,
    };
  }

  async listActionItems({ department = '', theme = '', query = '', limit = 25, all = false } = {}) {
    const bundle = await this._loadBundle();
    const tokens = tokenizeQuery(query);
    const returnAll = Boolean(all) || limit === 0;
    const maxItems = returnAll ? bundle.actions.length : Math.max(1, Math.min(60, Number(limit) || 25));

    let items = bundle.actions;
    if (department) {
      items = items.filter((a) => a.dept === department);
    }
    if (theme) {
      items = items.filter((a) => (a.themes || []).includes(theme));
    }
    if (tokens.length > 0) {
      items = items.filter((a) => {
        const hay = normalizeQuery(`${a.dept} ${a.deadline} ${a.action} ${a.councilName} ${a.headline}`);
        return tokens.every((tk) => hay.includes(tk));
      });
    }

    const sliced = returnAll ? items : items.slice(0, maxItems);
    return {
      totalMatched: items.length,
      returned: sliced.length,
      truncated: sliced.length < items.length,
      availableDepartments: bundle.departments,
      actions: sliced,
      attribution: bundle.attribution,
    };
  }

  async compareSessions({ councilId, fromMeetingId = '', toMeetingId = '' } = {}) {
    const bundle = await this._loadBundle();
    const council = bundle.councils.find((c) => c.id === councilId);
    if (!council) {
      return {
        found: false,
        councilId,
        availableCouncils: bundle.councils.map((c) => ({ id: c.id, name: c.name })),
        attribution: bundle.attribution,
      };
    }

    // 新しい順（降順）に並べる
    const sessions = bundle.meetings
      .filter((m) => m.councilId === councilId)
      .sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.sessionNumber - a.sessionNumber);

    if (sessions.length < 2) {
      return {
        found: false,
        councilId,
        message: `${council.name} は収録回数が ${sessions.length} 回のため比較できません。`,
        attribution: bundle.attribution,
      };
    }

    const toIdx = toMeetingId ? sessions.findIndex((s) => s.id === toMeetingId) : 0;
    const toStub = toIdx >= 0 ? sessions[toIdx] : null;
    let fromIdx = -1;
    let fromStub = null;
    if (fromMeetingId) {
      fromIdx = sessions.findIndex((s) => s.id === fromMeetingId);
      fromStub = fromIdx >= 0 ? sessions[fromIdx] : null;
    } else if (toStub) {
      // fromMeetingId 省略時は to の直前回（降順配列で toIdx + 1）を選ぶ
      if (toIdx + 1 < sessions.length) {
        fromIdx = toIdx + 1;
        fromStub = sessions[fromIdx];
      } else {
        return {
          found: false,
          councilId,
          message: `指定された会議（${toStub.id}）は収録中で最古の回であり、比較対象の直前回がありません。`,
          recentSessionIds: sessions.slice(0, 6).map((s) => ({ id: s.id, date: s.date, sessionNumber: s.sessionNumber })),
          attribution: bundle.attribution,
        };
      }
    }

    if (!toStub || !fromStub) {
      return {
        found: false,
        councilId,
        message: '指定された会議IDが見つかりませんでした。',
        recentSessionIds: sessions.slice(0, 6).map((s) => ({ id: s.id, date: s.date, sessionNumber: s.sessionNumber })),
        attribution: bundle.attribution,
      };
    }

    if (fromStub.id === toStub.id) {
      return {
        found: false,
        councilId,
        message: '比較元と比較先に同一の会議IDは指定できません。',
        attribution: bundle.attribution,
      };
    }

    // 時系列逆転（from が to より新しい）を拒否する
    if (fromIdx < toIdx || (fromStub.date && toStub.date && fromStub.date > toStub.date)) {
      return {
        found: false,
        councilId,
        message: `比較の時系列が逆転しています（from=${fromStub.id} [${fromStub.date}] は to=${toStub.id} [${toStub.date}] より新しい回です）。古い回を fromMeetingId、新しい回を toMeetingId に指定してください。`,
        attribution: bundle.attribution,
      };
    }

    const [fromFull, toFull] = await Promise.all([
      this._loadMeetingDetail(fromStub.id),
      this._loadMeetingDetail(toStub.id),
    ]);

    const isAdjacentPrevious = fromIdx === toIdx + 1;
    const toStoredPrevId = toFull?.meeting?.diffFromPrevious?.previousMeetingId || '';
    const matchesStoredPrevious = Boolean(toStoredPrevId && toStoredPrevId === fromStub.id);
    const pack = (detail, stub, { includeStoredDiff = true } = {}) => {
      const m = detail?.meeting || stub;
      return {
        id: m.id,
        date: m.date,
        sessionNumber: m.sessionNumber,
        headline: m.headline,
        phase: m.phase,
        minutesStatus: m.minutesStatus,
        isAiSummary: Boolean(m.hasDetailedSummary),
        summaryStale: Boolean(m.summaryStale),
        enrichedAt: m.enrichedAt ?? null,
        agenda: m.agenda || [],
        summary: m.summary || [],
        storedDiffFromPrevious: m.diffFromPrevious || null,
        diffFromPrevious: includeStoredDiff ? m.diffFromPrevious || null : null,
        actionItems: m.actionItems || [],
        documentTitles: (m.documents || []).map((d) => ({ title: d.title, url: d.url })),
        officialUrl: primaryOfficialUrl(m),
      };
    };

    return {
      found: true,
      council: { id: council.id, fullName: council.fullName, indexUrl: council.indexUrl },
      comparisonScope: {
        fromMeetingId: fromStub.id,
        toMeetingId: toStub.id,
        isAdjacentPrevious,
        matchesStoredPrevious,
        note: matchesStoredPrevious
          ? 'from は to の保存済み比較元（previousMeetingId）と一致します。to.diffFromPrevious（根拠PDFリンク含む）を直接参照できます。'
          : isAdjacentPrevious
            ? 'from は開催順で to の直前回ですが、to.storedDiffFromPrevious に比較元会議IDが未記録または別回次と紐づいているため、両回の agenda / summary / documentTitles を直接比較して確認してください。'
            : 'from と to は連続回ではありません。両回の agenda / summary / documentTitles を直接比較してください（to.storedDiffFromPrevious は別回次との保存済み差分のため、直接比較の根拠へ流用しないでください）。',
      },
      from: pack(fromFull, fromStub, { includeStoredDiff: false }),
      to: pack(toFull, toStub, { includeStoredDiff: matchesStoredPrevious }),
      attribution: bundle.attribution,
    };
  }

  async getRegulatoryUpdates({ kind = 'all', theme = '', lawId = '', status = '', query = '' } = {}) {
    const bundle = await this._loadBundle();
    const reg = await this._loadRegulatory();
    if (!reg) {
      return {
        available: false,
        message: '法令改正・パブコメデータ（regulatory.json）はまだ収集されていません。',
        publicComments: [],
        laws: [],
        attribution: bundle.attribution,
      };
    }

    const tokens = tokenizeQuery(query);
    let pcms = reg.publicComments || [];
    let laws = reg.laws || [];

    if (theme) {
      pcms = pcms.filter((p) => (p.themes || []).includes(theme));
      laws = laws.filter((l) => (l.themes || []).includes(theme));
    }
    if (status) {
      pcms = pcms.filter((p) => p.status === status);
    }
    if (lawId) {
      laws = laws.filter((l) => l.lawId === lawId);
    }
    if (tokens.length > 0) {
      pcms = pcms.filter((p) => {
        const hay = normalizeQuery(`${p.title || ''} ${p.description || ''} ${(p.matchedKeywords || []).join(' ')}`);
        return tokens.every((tk) => hay.includes(tk));
      });
      laws = laws.filter((l) => {
        const revTitles = (l.revisions || []).map((r) => `${r.enforcementDate} ${r.amendmentLawTitle}`).join(' ');
        const hay = normalizeQuery(`${l.lawId} ${l.title} ${l.category} ${revTitles}`);
        return tokens.every((tk) => hay.includes(tk));
      });
    }

    return {
      available: true,
      collectedAt: reg.collectedAt || '',
      stats: reg.stats || {},
      publicComments: kind === 'laws' ? [] : pcms,
      laws: kind === 'public_comments' ? [] : laws,
      attribution: reg.attribution || bundle.attribution,
    };
  }

  async readMarkdownResource(relPath) {
    const safeRel = String(relPath || '').replace(/^\/+/, '');
    if (safeRel.includes('..') || !/^[a-zA-Z0-9_./-]+\.md$/.test(safeRel)) {
      throw new Error(`Invalid markdown resource path: ${relPath}`);
    }
    const bundle = await this._loadBundle();
    const meetingMatch = safeRel.match(/^meetings\/([a-zA-Z0-9_-]+)\.md$/);
    if (meetingMatch && bundle._meetingIdSet && !bundle._meetingIdSet.has(meetingMatch[1])) {
      return null;
    }
    const themeMatch = safeRel.match(/^themes\/([a-z0-9-]+)\.md$/);
    if (themeMatch && bundle._themeSlugSet && !bundle._themeSlugSet.has(themeMatch[1])) {
      return null;
    }
    return this._readCached(`md:${safeRel}`, () => this.loader.loadMarkdown(safeRel));
  }

  async listResources() {
    const bundle = await this._loadBundle();
    const resources = [...RESOURCE_DEFINITIONS];
    for (const t of bundle.themes) {
      resources.push({
        uri: `aramashi://themes/${t.slug}.md`,
        name: `テーマ: ${t.shortTitle || t.title}`,
        description: `${t.title}（${t.stage}・${t.meetingCount}回）のクリーンMarkdown`,
        mimeType: 'text/markdown',
      });
    }
    return resources;
  }
}

export async function handleToolCall(engine, name, args = {}) {
  switch (name) {
    case 'get_overview':
      return engine.getOverview(args);
    case 'search_meetings':
      return engine.searchMeetings(args);
    case 'get_meeting_detail':
      return engine.getMeetingDetail(args);
    case 'get_theme_timeline':
      return engine.getThemeTimeline(args);
    case 'list_action_items':
      return engine.listActionItems(args);
    case 'compare_sessions':
      return engine.compareSessions(args);
    case 'get_regulatory_updates':
      return engine.getRegulatoryUpdates(args);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: '2.0', id, error: err };
}

/**
 * 単一の JSON-RPC 2.0 メッセージを処理する。
 * 通知（id なし）の場合は null を返す。
 */
export async function handleMcpJsonRpc(msg, engine) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    return rpcError(null, -32600, 'Invalid Request');
  }
  if (msg.jsonrpc !== '2.0') {
    return rpcError(null, -32600, 'Invalid Request: jsonrpc must be "2.0"');
  }
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
  const { id, method, params } = msg;

  // 通知判定の前に必須構造（method・params・id型）を検証する
  if (typeof method !== 'string' || !method) {
    return rpcError(hasId && (typeof id === 'string' || typeof id === 'number') ? id : null, -32600, 'Invalid Request: missing method');
  }

  if (params !== undefined && (params === null || typeof params !== 'object' || Array.isArray(params))) {
    return rpcError(hasId && (typeof id === 'string' || typeof id === 'number') ? id : null, -32602, 'Invalid params: params must be an object');
  }

  // JSON-RPC 2.0: id キー自体が省略された場合のみ通知扱い（id: null は不正リクエストとして拒否）
  if (!hasId) {
    return null;
  }

  if (typeof id !== 'string' && !(typeof id === 'number' && Number.isFinite(id))) {
    return rpcError(null, -32600, 'Invalid Request: id must be a string or finite number');
  }

  try {
    if (method === 'initialize') {
      const requested = params?.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOLS.has(requested) ? requested : '2025-03-26';
      return rpcResult(id, {
        protocolVersion,
        capabilities: {
          tools: {},
          resources: {},
        },
        serverInfo: SERVER_INFO,
        instructions: SERVER_INSTRUCTIONS,
      });
    }

    if (method === 'ping') {
      return rpcResult(id, {});
    }

    if (method === 'tools/list') {
      return rpcResult(id, { tools: TOOL_DEFINITIONS });
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments === undefined ? {} : params.arguments;
      if (typeof toolName !== 'string' || !toolName) {
        return rpcError(id, -32602, 'Invalid params: tool name must be a non-empty string');
      }
      if (toolArgs === null || typeof toolArgs !== 'object' || Array.isArray(toolArgs)) {
        return rpcError(id, -32602, 'Invalid params: tool arguments must be an object');
      }
      try {
        const data = await handleToolCall(engine, toolName, toolArgs);
        return rpcResult(id, {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
          isError: false,
        });
      } catch (err) {
        return rpcResult(id, {
          content: [{ type: 'text', text: `Error: ${err?.message || String(err)}` }],
          isError: true,
        });
      }
    }

    if (method === 'resources/list') {
      const resources = await engine.listResources();
      return rpcResult(id, { resources });
    }

    if (method === 'resources/templates/list') {
      return rpcResult(id, { resourceTemplates: RESOURCE_TEMPLATE_DEFINITIONS });
    }

    if (method === 'resources/read') {
      const uri = params?.uri || '';
      if (uri === 'aramashi://overview' || uri === 'aramashi://overview.json') {
        const data = await engine.getOverview({ recentLimit: 12 });
        return rpcResult(id, {
          contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
        });
      }
      if (uri === 'aramashi://actions' || uri === 'aramashi://actions.json') {
        const data = await engine.listActionItems({ all: true });
        return rpcResult(id, {
          contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
        });
      }
      if (uri === 'aramashi://regulatory' || uri === 'aramashi://regulatory.json') {
        const data = await engine.getRegulatoryUpdates();
        return rpcResult(id, {
          contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
        });
      }
      if (uri === 'aramashi://regulatory.md') {
        const md = await engine.readMarkdownResource('regulatory.md');
        if (md === null) {
          return rpcError(id, -32602, `Resource not available: ${uri}`);
        }
        return rpcResult(id, { contents: [{ uri, mimeType: 'text/markdown', text: md }] });
      }
      const themeMatch = uri.match(/^aramashi:\/\/themes\/([a-z0-9-]+)\.md$/);
      if (themeMatch) {
        const md = await engine.readMarkdownResource(`themes/${themeMatch[1]}.md`);
        if (md === null) {
          return rpcError(id, -32602, `Theme resource not found: ${uri}`);
        }
        return rpcResult(id, { contents: [{ uri, mimeType: 'text/markdown', text: md }] });
      }
      const meetingMdMatch = uri.match(/^aramashi:\/\/meetings\/([a-zA-Z0-9_-]+)\.md$/);
      if (meetingMdMatch) {
        const md = await engine.readMarkdownResource(`meetings/${meetingMdMatch[1]}.md`);
        if (md === null) {
          return rpcError(id, -32602, `Meeting resource not found: ${uri}`);
        }
        return rpcResult(id, { contents: [{ uri, mimeType: 'text/markdown', text: md }] });
      }
      const meetingJsonMatch = uri.match(/^aramashi:\/\/meetings\/([a-zA-Z0-9_-]+)\.json$/);
      if (meetingJsonMatch) {
        const data = await engine.getMeetingDetail({ meetingId: meetingJsonMatch[1] });
        if (!data.found) {
          return rpcError(id, -32602, `Meeting resource not found: ${uri}`);
        }
        return rpcResult(id, {
          contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
        });
      }
      return rpcError(id, -32602, `Unknown resource URI: ${uri}`);
    }

    return rpcError(id, -32601, `Method not found: ${method}`);
  } catch (err) {
    return rpcError(id, -32603, err?.message || 'Internal error');
  }
}

export const TOOL_DEFINITIONS = [
  {
    name: 'get_overview',
    description:
      '「あらまし」が収録する文部科学省・内閣府（CSTI）・内閣官房・デジタル庁・財務省の審議会、国立国会図書館 WARP、国会会議録の全体統計、全6政策テーマの現在局面と次回節目、全会議体一覧、直近の主要会議一覧を返します。最初に全体の状況を把握する用途に使います。',
    inputSchema: {
      type: 'object',
      properties: {
        recentLimit: {
          type: 'integer',
          description: '直近会議の取得件数（1〜25、既定8）',
          minimum: 1,
          maximum: 25,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'search_meetings',
    description:
      '2000年までの旧審議会の答申・報告と2001年以降の会議アーカイブ（文科省・内閣府・内閣官房・デジタル庁・財務省・国立国会図書館 WARP・国会会議録）から、キーワード・政策テーマ・会議体・関連部署・開催年または年範囲・出典アーカイブ・議事録公開状態で検索し、要点・前回変化・公式URL付きで返します。pageSearch で対象範囲と実行状態を確認してください。unavailable は検索不能、filtered_out は条件に合う会議なしです。pageMatches は一部資料の重要語から選んだ候補ページです。全文検索ではありません。',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'スペース区切りAND検索語（例: "生成AI ガイドライン", "DP 評価", "大学病院"）',
        },
        theme: {
          type: 'string',
          description:
            '政策テーマslug（quality-assurance / university-finance / chi-no-sowa / ax-generative-ai / graduate-kosen / faculty-staff-sd）',
        },
        councilId: {
          type: 'string',
          description: '会議体ID（例: shitsu-hosho, daigaku-bunkakai, digital-kiban, shidai-2040）',
        },
        department: {
          type: 'string',
          description: '大学部署名（教務 / 入試 / IR・評価 / FD・SD / 情報・AI / 研究支援 / 法人・経営）',
        },
        year: {
          type: 'string',
          description: '単年の開催年（例: "2026"）',
        },
        yearFrom: {
          type: 'string',
          description: '年範囲の開始年（4桁・含む、例: "2001"）',
        },
        yearTo: {
          type: 'string',
          description: '年範囲の終了年（4桁・含む、例: "2015"）',
        },
        sourceArchive: {
          type: 'string',
          enum: ['official', 'ndl-warp', 'ndl-kokkai'],
          description: '出典アーカイブ区分（official=各府省現行公式ページ / ndl-warp=国立国会図書館WARP / ndl-kokkai=国会会議録検索API）',
        },
        minutesStatus: {
          type: 'string',
          enum: ['published', 'pending', 'materials_only', 'scheduled'],
          description: '議事録公開状態（published=公開済 / pending=資料公開のみ / materials_only=資料のみ収録 / scheduled=開催予定）',
        },
        detailedOnly: {
          type: 'boolean',
          description: 'true の場合、要点・前回変化・確認実務が付いた詳細整理済み会議のみに絞る',
        },
        updatedSince: {
          type: 'string',
          description: '指定日（YYYY-MM-DD）以降に議事録公開・要約更新・開催があった会議のみに絞る（例: "2026-12-01"）',
        },
        limit: {
          type: 'integer',
          description: '返却上限（1〜30、既定10）',
          minimum: 1,
          maximum: 30,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_meeting_detail',
    description:
      '特定の会議ID（例: shitsu-hosho-13）の詳細情報（公式議題・要点・前回からの変化・議事録ハイライト・確認実務・配付資料PDFの公式直リンク・前後回次ID）を返します。',
    inputSchema: {
      type: 'object',
      properties: {
        meetingId: {
          type: 'string',
          description: '会議ID（search_meetings や get_overview で取得した id）',
        },
      },
      required: ['meetingId'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_theme_timeline',
    description:
      '指定した政策テーマの審議経緯を時系列で返します。今後の節目と、各回次での前回からの変化・公式URLを一覧できます。',
    inputSchema: {
      type: 'object',
      properties: {
        yearFrom: { type: 'string', pattern: '^[0-9]{4}$', description: '開始年（含む）' },
        yearTo: { type: 'string', pattern: '^[0-9]{4}$', description: '終了年（含む）。旧審議会の答申・報告に絞る場合は2000' },
        themeSlug: {
          type: 'string',
          description:
            '政策テーマslug（quality-assurance / university-finance / chi-no-sowa / ax-generative-ai / graduate-kosen / faculty-staff-sd）',
        },
        limit: {
          type: 'integer',
          description: '取得する会議件数（1〜50、既定15）',
          minimum: 1,
          maximum: 50,
        },
        detailedOnly: {
          type: 'boolean',
          description: '詳細整理付きの会議のみ取得する場合は true',
        },
      },
      required: ['themeSlug'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_action_items',
    description:
      '全会議から抽出した「大学現場で確認しておきたい実務・対応目安時期」を、部署・テーマ・キーワードで横断検索します。学内規程の見直しや準備リスト作成に使います。',
    inputSchema: {
      type: 'object',
      properties: {
        department: {
          type: 'string',
          description: '対象部署（教務 / 入試 / IR・評価 / FD・SD / 情報・AI / 研究支援 / 法人・経営）',
        },
        theme: {
          type: 'string',
          description: '政策テーマslug',
        },
        query: {
          type: 'string',
          description: '絞り込みキーワード（例: "2028", "規程", "科研費"）',
        },
        limit: {
          type: 'integer',
          description: '返却上限（1〜60、既定25）',
          minimum: 1,
          maximum: 60,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'compare_sessions',
    description:
      '同一会議体の2つの回次（未指定なら最新回と直前回）を比較し、議題・配付資料・前回差分・確認実務の変化を並べて返します。',
    inputSchema: {
      type: 'object',
      properties: {
        councilId: {
          type: 'string',
          description: '会議体ID（例: shitsu-hosho, daigakuin, digital-kiban）',
        },
        fromMeetingId: {
          type: 'string',
          description: '比較元の古い会議ID（省略時は最新回の1つ前）',
        },
        toMeetingId: {
          type: 'string',
          description: '比較先の新しい会議ID（省略時は最新回）',
        },
      },
      required: ['councilId'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_regulatory_updates',
    description:
      '疎結合の制度化データ（e-Gov パブリック・コメントの日次蓄積、および大学設置基準・学校教育法施行規則・修学支援法施行規則など主要法令のe-Gov法令API v2改正履歴）を返します。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['all', 'public_comments', 'laws'],
          description: '取得対象（all=両方 / public_comments=パブコメのみ / laws=法令改正履歴のみ）',
        },
        theme: {
          type: 'string',
          description: '政策テーマslugで絞り込む場合に指定',
        },
        lawId: {
          type: 'string',
          description: '特定のe-Gov法令ID（例: 331M50000080028=大学設置基準, 322M40000080011=学校教育法施行規則）',
        },
        status: {
          type: 'string',
          enum: ['open', 'closed', 'result', 'status_unconfirmed'],
          description: 'パブコメ状態フィルタ（open=意見募集中 / closed=締切済 / result=結果公示 / status_unconfirmed=状態未確認）',
        },
        query: {
          type: 'string',
          description: 'キーワード絞り込み（スペース区切りAND検索）',
        },
      },
      additionalProperties: false,
    },
  },
];

export const RESOURCE_DEFINITIONS = [
  {
    uri: 'aramashi://overview.json',
    name: 'あらまし全体見取り図',
    description: '収録統計・全6政策テーマの現在局面と次回節目・直近主要会議のJSON',
    mimeType: 'application/json',
  },
  {
    uri: 'aramashi://actions.json',
    name: '大学現場の確認実務一覧',
    description: '全会議から抽出した部署別の確認実務・対応目安・根拠公式URLのJSON',
    mimeType: 'application/json',
  },
  {
    uri: 'aramashi://regulatory.json',
    name: '法令改正・パブコメ一覧 (JSON)',
    description: 'e-Govパブコメ日次蓄積と大学関連主要法令の改正履歴JSON',
    mimeType: 'application/json',
  },
  {
    uri: 'aramashi://regulatory.md',
    name: '法令改正・パブコメ一覧 (Markdown)',
    description: 'e-Govパブコメ日次蓄積と大学関連主要法令の改正履歴Markdown',
    mimeType: 'text/markdown',
  },
];

export const RESOURCE_TEMPLATE_DEFINITIONS = [
  {
    uriTemplate: 'aramashi://themes/{slug}.md',
    name: '政策テーマ別クリーンMarkdown',
    description: '政策テーマslugごとの審議経緯・前回変化・公式URLをまとめたMarkdown',
    mimeType: 'text/markdown',
  },
  {
    uriTemplate: 'aramashi://meetings/{id}.md',
    name: '個別会議クリーンMarkdown',
    description: '会議IDごとの公式議題・要点・前回変化・配付資料PDF直リンクのMarkdown',
    mimeType: 'text/markdown',
  },
  {
    uriTemplate: 'aramashi://meetings/{id}.json',
    name: '個別会議詳細JSON',
    description: '会議IDごとの構造化詳細JSON（前後回次ID・出典規約同梱）',
    mimeType: 'application/json',
  },
];
