// Shared by browser search and both MCP loaders. Never concatenate keywords across pages.
export function pageMatches(entry, tokens, meetingText = '') {
  if (!tokens.length || !Array.isArray(entry?.p)) return [];
  const fold = text => text.replace(/([ァ-ヺー])・(?=[ァ-ヺー])/gu, '$1');
  const required = tokens.filter(token => !meetingText.includes(token)).map(fold);
  const query = tokens.map(fold);
  // Metadata can satisfy part of the query. Require at least one actual page term.
  const hits = new Map();
  for (const row of entry.p) {
    if (!Number.isSafeInteger(row?.page) || row.page < 1 || typeof row.title !== 'string' ||
        typeof row.url !== 'string' || !Array.isArray(row.terms)) continue;
    const terms = fold(row.terms.filter((term) => typeof term === 'string').join(' ').normalize('NFKC').toLowerCase());
    if (!required.every(token => terms.includes(token)) || !query.some(token => terms.includes(token))) continue;
    let pdf;
    try {
      pdf = new URL(row.url);
    } catch {
      continue;
    }
    if (pdf.protocol !== 'https:' || pdf.port || pdf.username || pdf.password ||
        !pdf.hostname.endsWith('.go.jp') || !/\.pdf$/i.test(pdf.pathname)) continue;
    pdf.hash = 'page=' + row.page;
    hits.set(pdf.href, { title: row.title, page: row.page, url: pdf.href });
  }
  return [...hits.values()];
}
