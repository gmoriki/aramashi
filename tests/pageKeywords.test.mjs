import assert from 'node:assert/strict';
import test from 'node:test';
import { AramashiEngine } from '../mcp/engine.mjs';
import { pageMatches, tokenizeSearchQuery } from '../src/lib/meetingSearch.ts';

const pdf = 'https://www.mext.go.jp/content/example.pdf';
const first = { title: '試験資料', url: pdf + '#page=1', page: 4, terms: ['学生募集停止', 'ＡＩ'] };
const second = { ...first, page: 8, terms: ['資金ショート', 'ＡＩ'] };
const entry = { d: ['配付資料名'], p: [first, second, first] };

test('Web search accepts only a single physical page as evidence for extra terms', () => {
  const match = (q) => pageMatches(entry, tokenizeSearchQuery(q), '大学分科会');
  assert.deepEqual(match('学生募集停止 資金ショート'), []);
  assert.deepEqual(match('大学分科会　募集停止 AI'), [
    { title: first.title, url: pdf + '#page=4', page: 4 },
  ]);
  assert.deepEqual(match('ai').map((p) => p.page), [4, 8]);
  assert.deepEqual(match('大学分科会'), []);
  assert.deepEqual(match(''), []);
});

test('ignore malformed page numbers, unrelated hosts and active content', () => {
  const bad = [
    { page: 0 }, { page: -1 }, { page: 4.2 }, { page: '1' }, { terms: [{}] }, { title: null },
    { url: 'javascript:alert(1)' }, { url: 'invalid' }, { url: 'https://www.mext.go.jp.evil.test/x.pdf' },
    { url: 'http://www.mext.go.jp/x.pdf' }, { url: 'https://other@example.go.jp/x.pdf' },
    { url: 'https://www.mext.go.jp/x.html#file.pdf' },
  ];
  assert.deepEqual(pageMatches({ p: [null, ...bad.map((v) => ({ ...first, ...v }))] }, ['学生']), []);
});

for (const inline of [true, false]) {
  test(`MCP search with inline details=${inline} preserves baseline + returns page hints without terms`, async () => {
    const engine = new AramashiEngine({ loader: {
      loadBundle: () => ({
        meetings: [{ id: 'a', councilName: '大学分科会', documents: [{ title: '配付資料名' }] },
                   { id: 'b', headline: '既存会議' }],
        hasInlineMeetingDetails: inline,
      }),
      loadSearchExtra: () => ({ items: { a: entry } }),
    } });
    const search = async (query) => (await engine.searchMeetings({ query })).meetings;
    const [match] = await search('大学分科会 募集停止');
    assert.match(match.matchedIn, /重要語/);
    assert.deepEqual(match.pageMatches, [{ title: first.title, page: 4, url: pdf + '#page=4' }]);
    assert.deepEqual(await search('学生募集停止 資金ショート'), []);
    assert.equal((await search('配付資料名'))[0].id, 'a');
    assert.equal('pageMatches' in (await search('既存会議'))[0], false);
    assert.equal((await search('')).length, 2);
  });
}

test('meeting and document hits keep their reason and include supporting page links', async () => {
  const engine = new AramashiEngine({ loader: {
    loadBundle: () => ({meetings: [{ id: 'a', councilName: '大学分科会', headline: '学生募集停止' }]}),
    loadSearchExtra: () => ({items: {a: {...entry, d:['資金ショート']}}}),
  }});
  const [main] = (await engine.searchMeetings({query:'大学分科会 募集停止'})).meetings;
  assert.equal(main.matchedIn, null);
  assert.deepEqual(main.pageMatches.map(p => p.page), [4]);
  const [doc] = (await engine.searchMeetings({query:'資金ショート'})).meetings;
  assert.match(doc.matchedIn, /資料/);
  assert.equal(doc.pageMatches[0].page, 8);
});

test('optional extra index failure does not block inline search or trigger repeated loads', async () => {
  let calls = 0;
  const engine = new AramashiEngine({loader: {
    loadBundle: () => ({hasInlineMeetingDetails:true, meetings:[{id:'a',headline:'大学'}]}),
    loadSearchExtra: () => { calls++; throw new Error('offline'); },
  }});
  for (let i = 0; i < 2; i++) assert.equal((await engine.searchMeetings({query:'大学'})).returned, 1);
  assert.equal(calls, 1);
});

test('middle dots in katakana work in both directions', () => {
  for (const term of ['リスキリング', 'リ・スキリング']) {
    for (const query of ['リスキリング', 'リ・スキリング']) {
      assert.equal(pageMatches({p:[{...first, terms:[term]}]}, [query]).length, 1);
    }
  }
});

test('cancelled requests cannot replace newer results or repaint a cleared query', async (t) => {
  const {pageLookup, fetchSearchExtra} = await import('../src/lib/meetingSearch.ts');
  const {splitPages} = await import('../pipeline/build_page_shards.mjs');
  const {extra,files} = splitPages({items:{m:{p:[{...first,sha256:'a'.repeat(64)}]}}});
  const oldDocument = globalThis.document;
  globalThis.document = {baseURI:'https://local.test/'};
  t.after(()=>{if (oldDocument) globalThis.document=oldDocument; else delete globalThis.document;});
  let release, started;
  const gate = new Promise(resolve=>{release=resolve;});
  const read = new Promise(resolve=>{started=resolve;});
  const requests=[];
  t.mock.method(globalThis, 'fetch', async url=>{
    if (url === 'race.json') return Response.json(extra);
    const path = new URL(url).pathname.slice(1);
    requests.push(path);
    started();
    await gate;
    return new Response(files.get(path));
  });
  const items = await fetchSearchExtra('race.json');
  const search = pageLookup();
  let paints=0;
  search(items,['学生募集停止'],()=>paints++);
  await read;
  search(items,['ai'],()=>paints++);
  search(items,[],()=>paints++);
  release();
  await new Promise(resolve=>setTimeout(resolve,180));
  assert.equal(paints,0);
  assert.equal(requests.length,1);
});
