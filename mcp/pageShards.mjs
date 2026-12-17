// A token occurs inside a stored term only if its leading pair occurs there.
// Single-character searches have a separate routing key. Always recheck full tokens.
export function foldPageTerm(text) {
  return text.normalize('NFKC').toLowerCase().replace(/([ァ-ヺー])・(?=[ァ-ヺー])/gu, '$1');
}

export function bucket(token) {
  const [a, b] = Array.from(token, c => c.codePointAt(0));
  return (b === undefined ? 1024 + a % 256 : (a * 137 + b) % 1024).toString(16).padStart(3, '0');
}

export const DOCS_PER_PART = 1024;
export const MEXT_CONTENT = 'https://www.mext.go.jp/content/';

// Keep page files out of the main metadata cache. Coalesce reads and retry a missing part after 30s.
export function pageReader(load, ttl = 900000) {
  const cache = new Map();
  const pending = new Map();
  const read = async name => {
    const entry = cache.get(name);
    if (entry) {
      cache.delete(name);
      if (entry.until > Date.now()) {
        cache.set(name, entry);
        return entry.data;
      }
    }
    if (pending.has(name)) return pending.get(name);
    const task = Promise.resolve().then(() => load(name)).catch(() => null).then(data => {
      if (cache.size >= 48) cache.delete(cache.keys().next().value);
      cache.set(name, {data, until: Date.now() + (data ? ttl : Math.min(ttl, 30000))});
      return data;
    }).finally(() => pending.delete(name));
    pending.set(name, task);
    return task;
  };
  read.has = name => (cache.get(name)?.until ?? 0) > Date.now();
  return read;
}

export async function lookupPages(version, tokens, read, items, mask) {
  if (!/^[a-f0-9]{64}$/.test(version) || !tokens.length) return {};
  const keys = [...new Set(tokens.filter(Boolean).map(foldPageTerm))];
  const groups = new Map();
  for (const token of keys) {
    const id = bucket(token);
    const n = parseInt(id, 16);
    if (mask?.length === 320 && !(parseInt(mask[n >> 2],16) & (1 << (n % 4)))) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(token);
  }
  if (groups.size > 16) throw new Error('Page query too large');
  const found = new Map();
  const catalog = new Map();
  await Promise.all([...groups].map(async ([id, wanted]) => {
    const path = `page-terms/${version}/${id}.json`;
    const part = await read(path);
    if (part?.version !== version || part.id !== id) throw new Error('Stale page index');
    for (const [word, postings] of part.terms) {
      if (!wanted.some(token => word.includes(token))) continue;
      for (const [doc, ...numbers] of postings) {
        if (!Number.isSafeInteger(doc) || doc < 0) throw new Error('Invalid document');
        const group = Math.floor(doc / DOCS_PER_PART);
        if (!catalog.has(group)) catalog.set(group, null);
        for (const page of numbers) {
          const key = doc + ":" + page;
          if (!found.has(key)) found.set(key, {doc, page, terms: new Set()});
          found.get(key).terms.add(word);
        }
      }
    }
  }));
  const groupsToRead = [...catalog.keys()];
  for (let i=0; i<groupsToRead.length; i+=6) {
    await Promise.all(groupsToRead.slice(i,i+6).map(async group => {
      const id = 'docs-' + group;
      const part = await read(`page-terms/${version}/${id}.json`);
      if (part?.version !== version || part.id !== id) throw new Error('Stale document catalog');
      catalog.set(group, part.docs);
    }));
  }
  const result = Object.create(null);
  for (const {doc, page, terms} of [...found.values()].sort((a,b) => a.doc-b.doc || a.page-b.page)) {
    const record = catalog.get(Math.floor(doc/DOCS_PER_PART))?.[doc % DOCS_PER_PART];
    if (!Array.isArray(record) || record.length !== 3) throw new Error('Unknown page document');
    const [mid,address,label] = record;
    const url = address.startsWith('/') ? MEXT_CONTENT + address.slice(1) : address;
    const title = typeof label === 'number' ? items?.[mid]?.d?.[label] : label;
    if (typeof title !== 'string') throw new Error('Missing document label');
    (result[mid] ??= []).push({url, title, page, terms:[...terms]});
  }
  return result;
}
