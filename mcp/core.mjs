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

function sessionLabel(m) {
  return ['old-chukyo', 'old-daigaku', 'old-shokuin', 'old-gakujutsu'].includes(m.councilId) ? m.termLabel : '第' + m.sessionNumber + '回';
}

export class AramashiStore extends AramashiEngine {
  constructor(options = {}) {
    const apiBase = (options.apiBase ?? (options.localSearchDir ? '' : process.env.ARAMASHI_API_BASE) ?? '').replace(/\/+$/, '');
    const basicAuth = (options.basicAuth ?? process.env.ARAMASHI_BASIC_AUTH ?? '').trim();
    const publicApiDir = options.publicApiDir ?? DEFAULT_PUBLIC_API_DIR;
    const searchDir = options.localSearchDir ?? publicApiDir;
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
              summaryStale: Boolean(m.summaryStale),
              enrichedAt: m.enrichedAt ?? null,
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

      async loadPageShard(name) {
        return apiBase ? fetchJson(name) : readLocalJson(path.join(searchDir, name));
      },
      async loadSearchExtra() {
        if (apiBase) {
          try {
            return await fetchJson('search-extra.json');
          } catch {
            return null;
          }
        }
        const p = path.join(searchDir, 'search-extra.json');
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
        if (await exists(fullPath)) {
          return fs.readFile(fullPath, 'utf-8');
        }
        // clone直後など public/md 未生成時は dataset.json / regulatory_raw.json からオンザフライ生成する
        if (safeRel === 'regulatory.md') {
          const reg = await loader.loadRegulatory();
          if (!reg) return null;
          const stats = reg.stats || {};
          const lines = [
            '# 法令改正・パブリックコメント（制度化・介入窓アーカイブ）',
            '',
            '> 注記: `public/md/regulatory.md` 未生成のためローカル生データから動的生成しています（完全な静的配信物は `python3 pipeline/build_ai_exports.py` で生成）。',
            '',
            `- 収集日時: ${reg.collectedAt || ''}`,
            `- パブリック・コメント蓄積: ${stats.publicCommentCount ?? (reg.publicComments || []).length}件`,
            `- 監視対象の大学関連法令: ${stats.lawCount ?? (reg.laws || []).length}法令`,
            '',
            '## 1. パブリック・コメント（e-Gov RSS 日次蓄積）',
          ];
          const pcms = reg.publicComments || [];
          if (pcms.length === 0) {
            lines.push('- 現在蓄積されている高等教育関連案件はありません。');
          } else {
            const stMap = {
              open: '意見募集中',
              closed: '募集終了（結果公示前）',
              status_unconfirmed: '状態未確認（公式ページ要確認）',
              result: '結果公示',
            };
            for (const p of pcms) {
              const st = stMap[p.status] || '状態未確認（公式ページ要確認）';
              const dt = (p.publishedAt || p.firstSeenAt || '').slice(0, 10);
              lines.push(`- [${st} / ${dt}] [${p.title || ''}](${p.url || ''})`);
            }
          }
          lines.push('', '## 2. 大学運営に関わる主要法令の改正履歴（e-Gov 法令API v2）');
          for (const law of reg.laws || []) {
            lines.push(
              `### ${law.title || ''}（法令ID: \`${law.lawId || ''}\` / 最新施行: ${law.latestEnforcementDate || '-'}）`,
              `- e-Gov公式ページ: ${law.officialUrl || ''}`,
            );
            for (const rv of (law.revisions || []).slice(0, 5)) {
              lines.push(`- 施行 \`${rv.enforcementDate || '-'}\` [${rv.status || ''}]: ${rv.amendmentLawTitle || '(改正名未記載)'}`);
            }
            lines.push('');
          }
          return `${lines.join('\n')}\n`;
        }
        if (await exists(datasetPath)) {
          const ds = await readLocalJson(datasetPath);
          const meetingMatch = safeRel.match(/^meetings\/([a-zA-Z0-9_-]+)\.md$/);
          if (meetingMatch) {
            const m = (ds.meetings || []).find((x) => x.id === meetingMatch[1]);
            if (!m) return null;
            const lines = [
              `# ${m.councilFullName || m.councilName} ${sessionLabel(m)}（${m.date || '日付未記載'}）`,
              '',
              `> 見出し: ${m.headline || ''}`,
              '',
              '## 基本情報（公式メタデータ）',
              `- 会議ID: \`${m.id}\``,
              `- 開催日: ${m.date || '日付未記載'}`,
              `- 公開状態: ${m.minutesStatus || ''}`,
              `- 編集要約の有無: ${m.hasDetailedSummary ? 'あり（AI補助・編集による二次整理／一次資料は同梱URLで要確認）' : 'なし（公式議題と配付資料リンクのみ）'}`,
              '',
              '## 公式リンク（一次資料）',
            ];
            if (m.materialsUrl) lines.push(`- 配付資料ページ: ${m.materialsUrl}`);
            if (m.minutesUrl) lines.push(`- 議事録ページ: ${m.minutesUrl}`);
            if (m.agenda?.length) {
              lines.push('', '## 公式議題', ...m.agenda.map((a) => `- ${a}`));
            }
            if (m.summary?.length) {
              lines.push('', '## 要点（二次整理）', ...m.summary.map((s) => `- ${s}`));
            }
            if (m.documents?.length) {
              lines.push('', `## 公式配付資料一覧（${m.documents.length}件・原本直リンク）`);
              for (const d of m.documents) {
                lines.push(`- [${d.title}](${d.url})${d.note ? ` — 編集メモ: ${d.note}` : ''}`);
              }
            }
            return `${lines.join('\n')}\n`;
          }
          const themeMatch = safeRel.match(/^themes\/([a-z0-9-]+)\.md$/);
          if (themeMatch) {
            const t = (ds.themes || []).find((x) => x.slug === themeMatch[1]);
            if (!t) return null;
            const related = (ds.meetings || [])
              .filter((m) => (m.themes || []).includes(t.slug))
              .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.sessionNumber || 0) - (a.sessionNumber || 0));
            const nm = t.nextMilestone || {};
            const lines = [
              `# ${t.title}`,
              '',
              '> 注記: `public/md/themes/` 未生成のため `src/data/dataset.json` から動的生成しています（完全な静的配信物は `python3 pipeline/build_ai_exports.py` で生成）。',
              '',
              `- テーマslug: \`${t.slug}\``,
              `- 局面: ${t.stage || ''}`,
              `- 収録会議数: ${related.length}回`,
            ];
            if (nm.date || nm.label) {
              lines.push(`- 次回節目目安: ${nm.date || ''} ${nm.label || ''}`.trim());
            }
            const overviewText = t.description || t.summary || '';
            if (overviewText) {
              lines.push('', '## 概要（二次整理）', overviewText);
            }
            lines.push('', `## 審議経緯・直近の関連会議（上位15件 / 全${related.length}件）`);
            for (const m of related.slice(0, 15)) {
              const officialUrl = primaryOfficialUrl(m);
              lines.push(
                '',
                `### ${m.date || '日付未記載'}｜${m.councilFullName || m.councilName} ${sessionLabel(m)}（\`${m.id}\`）`,
                `- 見出し: ${m.headline || ''}`,
              );
              if (officialUrl) lines.push(`- 公式URL: ${officialUrl}`);
              if (m.summary?.length) {
                for (const s of m.summary.slice(0, 2)) lines.push(`- 要点: ${s}`);
              }
              if (m.diffFromPrevious?.hasDiff && m.diffFromPrevious.points?.length) {
                for (const p of m.diffFromPrevious.points.slice(0, 2)) lines.push(`- 前回からの変化: ${p}`);
              }
            }
            return `${lines.join('\n')}\n`;
          }
        }
        return null;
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
