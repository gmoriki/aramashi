export interface SearchExtraEntry {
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
