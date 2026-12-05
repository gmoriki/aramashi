import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_PUBLIC_API_DIR = path.join(REPO_ROOT, 'public', 'api', 'v1');
const DEFAULT_PUBLIC_MD_DIR = path.join(REPO_ROOT, 'public', 'md');
const DEFAULT_DATASET_PATH = path.join(REPO_ROOT, 'src', 'data', 'dataset.json');
const DEFAULT_REGULATORY_RAW_PATH = path.join(REPO_ROOT, 'data', 'raw', 'regulatory_raw.json');

const FALLBACK_ATTRIBUTION = {
  service: 'あらまし（非公式）',
  creator: '森木銀河 (gmoriki)',
  creatorUrl: 'https://gmoriki.com/',
  termsUrl: 'https://aramashi.app/terms/',
  officialAffiliation: '文部科学省・中央教育審議会・国会その他いかなる行政機関とも無関係です。',
  licenseBasis:
    '文部科学省・内閣府・内閣官房・財務省の各公開ページ（政府標準利用規約第2.0版・CC BY 4.0互換）、国立国会図書館 WARP、国会会議録検索システムAPIの公開情報に基づき、公式URLを参照・構造化しています。',
  originalPdfRedistribution: false,
  rssUsed: false,
  youtubeTranscribed: false,
  usageNotice:
    '要約・前回からの変化・確認実務は編集・AI補助による二次整理です。引用・学内判断の際は必ず同梱の公式URL（materialsUrl / minutesUrl / documents[].url）で一次資料を確認してください。',
};

function primaryOfficialUrl(m) {
  return m?.materialsUrl || m?.minutesUrl || m?.noticeUrl || m?.sourceIndexUrl || '';
}

function normalizeQuery(str) {
  return String(str || '')
    .normalize('NFKC')
    .toLowerCase()
    .trim();
}

function tokenizeQuery(query) {
  const norm = normalizeQuery(query);
  if (!norm) return [];
  return norm.split(/[\s　]+/).filter(Boolean);
}

function meetingSearchText(m) {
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
    ...(m.minutesHighlights || []),
    ...((m.actionItems || []).map((a) => `${a.dept || ''} ${a.action || ''} ${a.deadline || ''}`)),
    ...((m.documents || []).map((d) => `${d.title || ''} ${d.note || ''}`)),
  ];
  return normalizeQuery(parts.join(' '));
}

export class AramashiStore {
  constructor(options = {}) {
    this.apiBase = (options.apiBase ?? process.env.ARAMASHI_API_BASE ?? '').replace(/\/+$/, '');
    this.basicAuth = (options.basicAuth ?? process.env.ARAMASHI_BASIC_AUTH ?? '').trim();
    this.publicApiDir = options.publicApiDir ?? DEFAULT_PUBLIC_API_DIR;
    this.publicMdDir = options.publicMdDir ?? DEFAULT_PUBLIC_MD_DIR;
    this.datasetPath = options.datasetPath ?? DEFAULT_DATASET_PATH;
    this.regulatoryRawPath = options.regulatoryRawPath ?? DEFAULT_REGULATORY_RAW_PATH;
    this.cacheTtlMs = Number(options.cacheTtlMs ?? process.env.ARAMASHI_CACHE_TTL_MS ?? 15 * 60 * 1000);
    this._cache = new Map();
  }

  _remoteHeaders(accept) {
    const headers = {
      Accept: accept,
      'User-Agent': 'AramashiMCP/1.0',
    };
    if (this.basicAuth) {
      headers.Authorization = `Basic ${Buffer.from(this.basicAuth, 'utf-8').toString('base64')}`;
    }
    return headers;
  }

  _siteRootFromApiBase() {
    if (!this.apiBase) return '';
    return this.apiBase.replace(/\/api\/v1$/, '');
  }

  async _fetchText(fullUrl) {
    const res = await fetch(fullUrl, {
      headers: this._remoteHeaders('text/markdown, text/plain, */*'),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${fullUrl}`);
    }
    return res.text();
  }

  async _readCached(key, loader) {
    const now = Date.now();
    const hit = this._cache.get(key);
    if (hit && now - hit.ts < this.cacheTtlMs) {
      return hit.value;
    }
    const value = await loader();
    this._cache.set(key, { ts: now, value });
    return value;
  }

  async _fetchJson(relPath) {
    const url = `${this.apiBase}/${relPath.replace(/^\/+/, '')}`;
    const res = await fetch(url, {
      headers: this._remoteHeaders('application/json'),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    return res.json();
  }

  async _readLocalJson(filePath) {
    const raw = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(raw);
  }

  async _exists(filePath) {
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  async _loadBundle() {
    return this._readCached('bundle', async () => {
      if (this.apiBase) {
        const [index, themes, councils, meetings, actions] = await Promise.all([
          this._fetchJson('index.json'),
          this._fetchJson('themes.json'),
          this._fetchJson('councils.json'),
          this._fetchJson('meetings.json'),
          this._fetchJson('actions.json'),
        ]);
        return {
          mode: 'remote',
          source: this.apiBase,
          attribution: index.attribution || FALLBACK_ATTRIBUTION,
          site: index.site,
          generatedAt: index.generatedAt,
          collectedAt: index.collectedAt,
          stats: index.stats,
          themes: themes.themes || [],
          phases: themes.phases || [],
          departments: themes.departments || [],
          councilGroups: councils.councilGroups || [],
          councils: councils.councils || [],
          meetings: meetings.meetings || [],
          actions: actions.actions || [],
          hasInlineMeetingDetails: false,
        };
      }

      const localIndex = path.join(this.publicApiDir, 'index.json');
      if (await this._exists(localIndex)) {
        const [index, themes, councils, meetings, actions] = await Promise.all([
          this._readLocalJson(path.join(this.publicApiDir, 'index.json')),
          this._readLocalJson(path.join(this.publicApiDir, 'themes.json')),
          this._readLocalJson(path.join(this.publicApiDir, 'councils.json')),
          this._readLocalJson(path.join(this.publicApiDir, 'meetings.json')),
          this._readLocalJson(path.join(this.publicApiDir, 'actions.json')),
        ]);
        return {
          mode: 'local-api',
          source: this.publicApiDir,
          attribution: index.attribution || FALLBACK_ATTRIBUTION,
          site: index.site,
          generatedAt: index.generatedAt,
          collectedAt: index.collectedAt,
          stats: index.stats,
          themes: themes.themes || [],
          phases: themes.phases || [],
          departments: themes.departments || [],
          councilGroups: councils.councilGroups || [],
          councils: councils.councils || [],
          meetings: meetings.meetings || [],
          actions: actions.actions || [],
          hasInlineMeetingDetails: false,
        };
      }

      // Fallback directly to src/data/dataset.json so MCP works even before build_ai_exports.py
      const ds = await this._readLocalJson(this.datasetPath);
      const actions = [];
      for (const m of ds.meetings || []) {
        const officialUrl = primaryOfficialUrl(m);
        for (let i = 0; i < (m.actionItems || []).length; i += 1) {
          const act = m.actionItems[i];
          actions.push({
            id: `${m.id}#action-${i + 1}`,
            dept: act.dept || '',
            deadline: act.deadline || '',
            action: act.action || '',
            meetingId: m.id,
            meetingDate: m.date || '',
            councilId: m.councilId,
            councilName: m.councilName,
            sessionNumber: m.sessionNumber,
            headline: m.headline || '',
            themes: m.themes || [],
            officialUrl,
            isAiSummary: true,
          });
        }
      }
      return {
        mode: 'local-dataset',
        source: this.datasetPath,
        attribution: FALLBACK_ATTRIBUTION,
        site: ds.site,
        generatedAt: ds.generatedAt,
        collectedAt: ds.collectedAt,
        stats: ds.stats,
        themes: ds.themes || [],
        phases: ds.phases || [],
        departments: ds.departments || [],
        councilGroups: ds.councilGroups || [],
        councils: ds.councils || [],
        meetings: (ds.meetings || []).map((m) => ({
          ...m,
          isAiSummary: Boolean(m.hasDetailedSummary),
          officialUrl: primaryOfficialUrl(m),
          actionCount: (m.actionItems || []).length,
          documentCount: (m.documents || []).length,
        })),
        actions,
        hasInlineMeetingDetails: true,
      };
    });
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

    return this._readCached(`meeting:${cleanId}`, async () => {
      if (bundle.mode === 'remote') {
        try {
          return await this._fetchJson(`meetings/${cleanId}.json`);
        } catch (err) {
          if (String(err.message).includes('HTTP 404')) return null;
          throw err;
        }
      }
      const p = path.join(this.publicApiDir, 'meetings', `${cleanId}.json`);
      if (!(await this._exists(p))) return null;
      return this._readLocalJson(p);
    });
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
    if (tokens.length > 0) {
      items = items.filter((m) => {
        const hay = meetingSearchText(m);
        return tokens.every((tk) => hay.includes(tk));
      });
    }

    return {
      totalMatched: items.length,
      returned: Math.min(items.length, maxItems),
      filters: { query, theme, councilId, department, year, yearFrom, yearTo, sourceArchive, minutesStatus, detailedOnly },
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

  async getThemeTimeline({ themeSlug, limit = 15, detailedOnly = false } = {}) {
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
        summary: m.summary || [],
        diffPoints: m.diffFromPrevious?.points || [],
        officialUrl: m.officialUrl || primaryOfficialUrl(m),
      })),
      attribution: bundle.attribution,
    };
  }

  async listActionItems({ department = '', theme = '', query = '', limit = 25 } = {}) {
    const bundle = await this._loadBundle();
    const tokens = tokenizeQuery(query);
    const maxItems = Math.max(1, Math.min(60, Number(limit) || 25));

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

    return {
      totalMatched: items.length,
      returned: Math.min(items.length, maxItems),
      availableDepartments: bundle.departments,
      actions: items.slice(0, maxItems),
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

    const toStub = toMeetingId ? sessions.find((s) => s.id === toMeetingId) : sessions[0];
    const fromStub = fromMeetingId
      ? sessions.find((s) => s.id === fromMeetingId)
      : sessions.find((s) => s.id !== toStub?.id) || sessions[1];

    if (!toStub || !fromStub) {
      return {
        found: false,
        councilId,
        message: '指定された会議IDが見つかりませんでした。',
        recentSessionIds: sessions.slice(0, 6).map((s) => ({ id: s.id, date: s.date, sessionNumber: s.sessionNumber })),
        attribution: bundle.attribution,
      };
    }

    const [fromFull, toFull] = await Promise.all([
      this._loadMeetingDetail(fromStub.id),
      this._loadMeetingDetail(toStub.id),
    ]);

    const pack = (detail, stub) => {
      const m = detail?.meeting || stub;
      return {
        id: m.id,
        date: m.date,
        sessionNumber: m.sessionNumber,
        headline: m.headline,
        phase: m.phase,
        minutesStatus: m.minutesStatus,
        isAiSummary: Boolean(m.hasDetailedSummary),
        agenda: m.agenda || [],
        summary: m.summary || [],
        diffFromPrevious: m.diffFromPrevious || null,
        actionItems: m.actionItems || [],
        documentTitles: (m.documents || []).map((d) => ({ title: d.title, url: d.url })),
        officialUrl: primaryOfficialUrl(m),
      };
    };

    return {
      found: true,
      council: { id: council.id, fullName: council.fullName, indexUrl: council.indexUrl },
      from: pack(fromFull, fromStub),
      to: pack(toFull, toStub),
      attribution: bundle.attribution,
    };
  }

  async _loadRegulatory() {
    return this._readCached('regulatory', async () => {
      if (this.apiBase) {
        try {
          return await this._fetchJson('regulatory.json');
        } catch (err) {
          if (String(err.message).includes('HTTP 404')) return null;
          throw err;
        }
      }
      const localExport = path.join(this.publicApiDir, 'regulatory.json');
      if (await this._exists(localExport)) {
        return this._readLocalJson(localExport);
      }
      if (await this._exists(this.regulatoryRawPath)) {
        return this._readLocalJson(this.regulatoryRawPath);
      }
      return null;
    });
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
    const safeRel = relPath.replace(/^\/+/, '');
    if (safeRel.includes('..') || !/^[a-zA-Z0-9_./-]+\.md$/.test(safeRel)) {
      throw new Error(`Invalid markdown resource path: ${relPath}`);
    }
    return this._readCached(`md:${safeRel}`, async () => {
      if (this.apiBase) {
        const root = this._siteRootFromApiBase();
        try {
          return await this._fetchText(`${root}/md/${safeRel}`);
        } catch (err) {
          if (String(err.message).includes('HTTP 404')) return null;
          throw err;
        }
      }
      const fullPath = path.join(this.publicMdDir, safeRel);
      if (!(await this._exists(fullPath))) return null;
      return fs.readFile(fullPath, 'utf-8');
    });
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

export const TOOL_DEFINITIONS = [
  {
    name: 'get_overview',
    description:
      '「あらまし」が収録する文部科学省・内閣府（CSTI）・内閣官房・財務省の審議会、国立国会図書館 WARP、国会会議録の全体統計、全6政策テーマの現在局面と次回節目、全会議体一覧、直近の主要会議一覧を返します。最初に全体の状況を把握する用途に使います。',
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
      '2001年以降の全会議アーカイブ（文科省・内閣府・内閣官房・財務省・国立国会図書館 WARP・国会会議録）から、キーワード・政策テーマ・会議体・関連部署・開催年または年範囲・出典アーカイブ・議事録公開状態で検索し、要点・前回変化・公式URL付きで返します。',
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
      '疎結合の制度化データ（e-Gov パブリック・コメントの日次蓄積、および大学設置基準・学校教育法施行規則など主要6法令のe-Gov法令API v2改正履歴）を返します。',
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
          enum: ['open', 'result'],
          description: 'パブコメ状態フィルタ（open=意見募集中 / result=結果公示）',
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
    description: 'e-Govパブコメ日次蓄積と大学関連主要6法令の改正履歴JSON',
    mimeType: 'application/json',
  },
  {
    uri: 'aramashi://regulatory.md',
    name: '法令改正・パブコメ一覧 (Markdown)',
    description: 'e-Govパブコメ日次蓄積と大学関連主要6法令の改正履歴Markdown',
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
