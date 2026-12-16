import { lookupPages, pageReader } from '../../mcp/pageShards.mjs';
export { pageMatches } from '../../mcp/pageKeywords.mjs';

export interface SearchExtraEntry {
  p?: { url: string; title: string; page: number; terms: string[] }[];
  /** Document titles */
  d?: string[];
  /** Minutes highlights */
  m?: string[];
  /** Action items */
  a?: string[];
}

export type SearchExtraMap = Record<string, SearchExtraEntry>;

export function normSearchText(s: unknown): string {
  return String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .trim();
}

export function tokenizeSearchQuery(raw: string): string[] {
  const n = normSearchText(raw);
  return n ? n.split(/[\s　]+/).filter(Boolean) : [];
}

export function matchesSearchTokens(haystack: string, tokens: string[]): boolean {
  if (!tokens.length) return true;
  for (let i = 0; i < tokens.length; i += 1) {
    if (!haystack.includes(tokens[i])) return false;
  }
  return true;
}

export function extraEntryHaystack(entry: SearchExtraEntry | undefined): string {
  if (!entry) return '';
  const parts: string[] = [];
  if (Array.isArray(entry.d)) parts.push(...entry.d);
  if (Array.isArray(entry.m)) parts.push(...entry.m);
  if (Array.isArray(entry.a)) parts.push(...entry.a);
  return normSearchText(parts.join(' '));
}

export function findExtraMatchReason(entry: SearchExtraEntry | undefined, tokens: string[]): string | null {
  if (!entry || !tokens.length) return null;

  if (Array.isArray(entry.d)) {
    for (const title of entry.d) {
      if (matchesSearchTokens(normSearchText(title), tokens)) {
        const shortTitle = title.length > 26 ? `${title.slice(0, 26)}…` : title;
        return `資料「${shortTitle}」に一致`;
      }
    }
    if (matchesSearchTokens(normSearchText(entry.d.join(' ')), tokens)) {
      return '配付資料名に一致';
    }
  }

  if (Array.isArray(entry.m) && matchesSearchTokens(normSearchText(entry.m.join(' ')), tokens)) {
    return '議事録の要点に一致';
  }

  if (Array.isArray(entry.a) && matchesSearchTokens(normSearchText(entry.a.join(' ')), tokens)) {
    return '確認実務に一致';
  }

  return null;
}

const extraCache = new Map<string, SearchExtraMap>();
const extraInFlight = new Map<string, Promise<SearchExtraMap | null>>();

export function getCachedSearchExtra(url: string): SearchExtraMap | null {
  return extraCache.get(url) ?? null;
}

export function fetchSearchExtra(url: string): Promise<SearchExtraMap | null> {
  const cached = extraCache.get(url);
  if (cached) return Promise.resolve(cached);
  const existing = extraInFlight.get(url);
  if (existing) return existing;

  const promise = fetch(url)
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    })
    .then((json) => {
      const items = json && typeof json.items === 'object' && !Array.isArray(json.items) ? (json.items as SearchExtraMap) : null;
      if (items) {
        if (typeof json.pageIndex === 'string' && /^[a-f0-9]{64}$/.test(json.pageIndex)) {
          pageSources.set(items, {version:json.pageIndex, mask:json.pageMask, coverage:json.coverage, base:new URL(url, document.baseURI)});
        }
        extraCache.set(url, items);
      }
      return items;
    })
    .catch(() => null)
    .finally(() => {
      extraInFlight.delete(url);
    });

  extraInFlight.set(url, promise);
  return promise;
}

const pageSources = new WeakMap<SearchExtraMap, {version:string; mask?:string; coverage?:{documents:number;totalDocuments:number;pages:number;totalPages:number;asOf:string}; base:URL}>();
const readPart = pageReader(async (url: string) => {
  const response = await fetch(url);
  return response.ok ? response.json() : null;
});

// Share downloaded files, but never apply results from a previous search to a new one.
export function pageLookup(statusId?: string) {
  const note = statusId ? document.getElementById(statusId) : null;
  const show = (message: string) => {
    if (!note) return;
    note.hidden = !message;
    if (note.textContent !== message) note.textContent = message;
  };
  let current = '';
  let timer: ReturnType<typeof setTimeout>;
  let rows: Record<string, SearchExtraEntry['p']> = {};
  return (items: SearchExtraMap | null, tokens: string[], ready: () => void) => {
    const source = items && pageSources.get(items);
    const key = source && tokens.length ? JSON.stringify([source.version, tokens]) : '';
    if (!tokens.length) show('');
    else if (!source) show('PDFの重要語はまだ検索できていません。会議の検索結果を表示します。');
    if (key !== current) {
      current = key;
      clearTimeout(timer);
      rows = {};
      if (source && key) show('PDFの重要語を検索中…');
      if (source && key) timer = setTimeout(async () => {
        try {
          const c = source.coverage;
          if (c?.documents === 0) throw new Error('No verified PDFs');
          const result = await lookupPages(source.version, tokens, (name:string) =>
            readPart(new URL(name, source.base).href), items, source.mask);
          if (current === key) {
            rows = result;
            const counts = c ? `（${c.asOf}時点の${c.totalDocuments}資料中${c.documents}資料、${c.totalPages}ページ中${c.pages}ページ）` : '';
            show(`PDFの重要語検索は2025年以降の大学分科会・私立大学の在り方検討会議の一部${counts}が対象です。全文検索ではありません。資料の差し替えでページが変わることがあります。公式PDFでご確認ください。`);
            ready();
          }
        } catch {
          if (current === key) show('PDFの重要語を検索できませんでした。会議の検索結果のみ表示しています。');
        }
      }, 150);
    }
    return rows;
  };
}
