import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AramashiEngine,
  FALLBACK_ATTRIBUTION,
  primaryOfficialUrl,
  RESOURCE_DEFINITIONS,
  RESOURCE_TEMPLATE_DEFINITIONS,
  TOOL_DEFINITIONS,
} from './engine.mjs';

export { RESOURCE_DEFINITIONS, RESOURCE_TEMPLATE_DEFINITIONS, TOOL_DEFINITIONS };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_PUBLIC_API_DIR = path.join(REPO_ROOT, 'public', 'api', 'v1');
const DEFAULT_PUBLIC_MD_DIR = path.join(REPO_ROOT, 'public', 'md');
const DEFAULT_DATASET_PATH = path.join(REPO_ROOT, 'src', 'data', 'dataset.json');
const DEFAULT_REGULATORY_RAW_PATH = path.join(REPO_ROOT, 'data', 'raw', 'regulatory_raw.json');

export class AramashiStore extends AramashiEngine {
  constructor(options = {}) {
    const apiBase = (options.apiBase ?? process.env.ARAMASHI_API_BASE ?? '').replace(/\/+$/, '');
    const basicAuth = (options.basicAuth ?? process.env.ARAMASHI_BASIC_AUTH ?? '').trim();
    const publicApiDir = options.publicApiDir ?? DEFAULT_PUBLIC_API_DIR;
    const publicMdDir = options.publicMdDir ?? DEFAULT_PUBLIC_MD_DIR;
    const datasetPath = options.datasetPath ?? DEFAULT_DATASET_PATH;
    const regulatoryRawPath = options.regulatoryRawPath ?? DEFAULT_REGULATORY_RAW_PATH;
    const cacheTtlMs = Number(options.cacheTtlMs ?? process.env.ARAMASHI_CACHE_TTL_MS ?? 15 * 60 * 1000);

    const remoteHeaders = (accept) => {
      const headers = {
        Accept: accept,
        'User-Agent': 'AramashiMCP/1.1',
      };
      if (basicAuth) {
        headers.Authorization = `Basic ${Buffer.from(basicAuth, 'utf-8').toString('base64')}`;
      }
      return headers;
    };

    const siteRootFromApiBase = () => (apiBase ? apiBase.replace(/\/api\/v1$/, '') : '');

    const fetchJson = async (relPath) => {
      const url = `${apiBase}/${relPath.replace(/^\/+/, '')}`;
      const res = await fetch(url, { headers: remoteHeaders('application/json') });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching ${url}`);
      }
      return res.json();
    };

    const fetchText = async (fullUrl) => {
      const res = await fetch(fullUrl, { headers: remoteHeaders('text/markdown, text/plain, */*') });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching ${fullUrl}`);
      }
      return res.text();
    };

    const readLocalJson = async (filePath) => JSON.parse(await fs.readFile(filePath, 'utf-8'));
    const exists = async (filePath) => {
      try {
        await fs.access(filePath);
        return true;
      } catch {
        return false;
      }
    };

    const loader = {
      async loadBundle() {
        if (apiBase) {
          const [index, themes, councils, meetings, actions] = await Promise.all([
            fetchJson('index.json'),
            fetchJson('themes.json'),
            fetchJson('councils.json'),
            fetchJson('meetings.json'),
            fetchJson('actions.json'),
          ]);
          return {
            mode: 'remote',
            source: apiBase,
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

        const localIndex = path.join(publicApiDir, 'index.json');
        if (await exists(localIndex)) {
          const [index, themes, councils, meetings, actions] = await Promise.all([
            readLocalJson(path.join(publicApiDir, 'index.json')),
            readLocalJson(path.join(publicApiDir, 'themes.json')),
            readLocalJson(path.join(publicApiDir, 'councils.json')),
            readLocalJson(path.join(publicApiDir, 'meetings.json')),
            readLocalJson(path.join(publicApiDir, 'actions.json')),
          ]);
          return {
            mode: 'local-api',
            source: publicApiDir,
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
        const ds = await readLocalJson(datasetPath);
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
          source: datasetPath,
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
      },

      async loadMeetingDetail(cleanId) {
        if (apiBase) {
          try {
            return await fetchJson(`meetings/${cleanId}.json`);
          } catch (err) {
            if (String(err.message).includes('HTTP 404')) return null;
            throw err;
          }
        }
        const p = path.join(publicApiDir, 'meetings', `${cleanId}.json`);
        if (!(await exists(p))) return null;
        return readLocalJson(p);
      },

      async loadRegulatory() {
        if (apiBase) {
          try {
            return await fetchJson('regulatory.json');
          } catch (err) {
            if (String(err.message).includes('HTTP 404')) return null;
            throw err;
          }
        }
        const localExport = path.join(publicApiDir, 'regulatory.json');
        if (await exists(localExport)) {
          return readLocalJson(localExport);
        }
        if (await exists(regulatoryRawPath)) {
          return readLocalJson(regulatoryRawPath);
        }
        return null;
      },

      async loadMarkdown(safeRel) {
        if (apiBase) {
          const root = siteRootFromApiBase();
          try {
            return await fetchText(`${root}/md/${safeRel}`);
          } catch (err) {
            if (String(err.message).includes('HTTP 404')) return null;
            throw err;
          }
        }
        const fullPath = path.join(publicMdDir, safeRel);
        if (!(await exists(fullPath))) return null;
        return fs.readFile(fullPath, 'utf-8');
      },
    };

    super({ loader, cacheTtlMs });
    this.apiBase = apiBase;
    this.basicAuth = basicAuth;
    this.publicApiDir = publicApiDir;
    this.publicMdDir = publicMdDir;
    this.datasetPath = datasetPath;
    this.regulatoryRawPath = regulatoryRawPath;
  }
}
