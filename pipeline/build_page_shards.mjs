// Offline only. A version covers the whole set of keywords, document URLs and PDF digests.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bucket, foldPageTerm, DOCS_PER_PART, MEXT_CONTENT } from '../mcp/pageShards.mjs';

export function splitPages(extra) {
  const parts = new Map();
  const items = {};
  const hash = createHash('sha256').update('page-terms-v3');
  const documents = new Map();
  const catalog = [];
  for (const [mid, {p = [], ...fields}] of Object.entries(extra.items)) {
    items[mid] = fields;
    for (const {url, title, sha256, page, terms} of p) {
      const key = JSON.stringify([mid, url]);
      if (!/^[a-f0-9]{64}$/.test(sha256) || !Number.isSafeInteger(page) || page < 1 ||
          (documents.has(key) && documents.get(key).sha256 !== sha256)) throw new Error('Invalid PDF version or page');
      if (!documents.has(key)) {
        const pos = fields.d?.indexOf(title) ?? -1;
        const address = url.startsWith(MEXT_CONTENT) ? '/' + url.slice(MEXT_CONTENT.length) : url;
        hash.update(JSON.stringify([mid, pos]));
        documents.set(key, {sha256, doc:catalog.push([mid,address,pos < 0 ? title : pos])-1});
      }
      const {doc} = documents.get(key);
      hash.update(JSON.stringify([mid, url, title, sha256, page, terms]));
      function add(id, value) {
        if (!parts.has(id)) parts.set(id, new Map());
        const index = parts.get(id);
        if (!index.has(value)) index.set(value, new Map());
        const pages = index.get(value);
        if (!pages.has(doc)) pages.set(doc, new Set());
        pages.get(doc).add(page);
      }
      const singles = new Set();
      for (const term of terms) {
        const word = foldPageTerm(term);
        const chars = [...word];
        for (const c of chars) singles.add(c);
        for (const id of new Set(chars.slice(1).map((c, i) => bucket(chars[i] + c)))) add(id,word);
      }
      for (const c of singles) add(bucket(c), c);
    }
  }
  const version = hash.digest('hex');
  const files = new Map();
  const mask = new Uint8Array(320);
  for (const [id,index] of parts) {
    const n = parseInt(id,16);
    mask[n >> 2] |= 1 << (n % 4);
    const terms = [...index].map(([word, pages]) => [word, [...pages].map(([doc, numbers]) => [doc,...numbers])]);
    files.set(`page-terms/${version}/${id}.json`, JSON.stringify({version,id,terms}));
  }
  for (let n = 0; n < catalog.length; n += DOCS_PER_PART) {
    const id = 'docs-' + (n / DOCS_PER_PART);
    files.set(`page-terms/${version}/${id}.json`, JSON.stringify({version,id,docs:catalog.slice(n,n+DOCS_PER_PART)}));
  }
  return {extra:{...extra,items,pageIndex:version,pageMask:Array.from(mask, digit => digit.toString(16)).join('')}, files};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const publish = process.argv[2] === '--publish';
  const root = resolve(publish ? process.argv[3] : '.local/sharded');
  const {extra,files} = splitPages(JSON.parse(readFileSync(publish ? 0 : '.local/pilot-extra.json', 'utf8')));
  mkdirSync(resolve(root,'page-terms',extra.pageIndex), {recursive:true});
  for (const [name, data] of files) writeFileSync(resolve(root,name), data);
  writeFileSync(resolve(root,'search-extra.json'), JSON.stringify(extra));
}
