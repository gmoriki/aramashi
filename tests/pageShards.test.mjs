import test from 'node:test';
import assert from 'node:assert/strict';
import { splitPages } from '../pipeline/build_page_shards.mjs';
import { lookupPages } from '../mcp/pageShards.mjs';
import { AramashiEngine } from '../mcp/engine.mjs';

const row = {url:'https://www.mext.go.jp/content/test.pdf',title:'資料',page:3,
  sha256:'a'.repeat(64), terms:['学生募集停止','リスキリング','ＡＩ']};
const source = {items:{m:{d:[row.title],p:[row,{...row,page:4,terms:['資金ショート']}]}}};
const {extra,files} = splitPages(source);
const read = name => JSON.parse(files.get(name));
function client(loadPageShard) {
  return new AramashiEngine({loader:{
    loadBundle:()=>({meetings:[{id:'m',headline:'会議'}]}),
    loadSearchExtra:()=>extra,loadPageShard,
  }});
}

test('no page payload at startup and only matching shards fetched, cached by version',async()=>{
  const paths=[];
  const engine=client(name=>{paths.push(name);return read(name)});
  await engine.searchMeetings({});
  assert.equal(paths.length,0);
  assert.equal(extra.items.m.p,undefined);
  for (let i=0;i<2;i++) {
    const hits=await engine.searchMeetings({query:'募集停止'});
    assert.deepEqual(hits.meetings[0].pageMatches,[{url:row.url+'#page=3',title:row.title,page:3}]);
  }
  assert.equal(paths.length,2);
  assert.equal((await engine.searchMeetings({query:'募集停止 資金ショート'})).returned,0);
  for (const query of ['会議 リ・スキリング AI','募','募集','学生募集停止']) {
    assert.equal((await engine.searchMeetings({query})).meetings[0].pageMatches[0].page,3);
  }
});

test('unavailable and stale shards never replace meeting results',async()=>{
  for (const reader of [()=>{throw Error('missing')},name=>({...read(name),version:'b'.repeat(64)})]) {
    const engine=client(reader);
    const fallback = await engine.searchMeetings({query:'会議'});
    assert.equal(fallback.returned,1);
    // No bucket exists for 会議. 募集停止 forces an actual read of the broken part.
    const broken = await engine.searchMeetings({query:'募集停止'});
    assert.equal(broken.pageSearch.status,'unavailable');
    assert.equal(broken.returned,0);
  }
  assert.deepEqual(await lookupPages('../bad',['募集'],read),{});
  assert.throws(()=>splitPages({items:{m:{p:[row,{...row,sha256:'b'.repeat(64)}]}}}));
});

test('separate caches, negative reads and prefiltering', async () => {
  let bundleReads=0, extraReads=0, partReads=0;
  const engine = new AramashiEngine({maxCacheEntries:16, loader:{
    loadBundle:()=>{bundleReads++;return {meetings:[{id:'m',headline:'会議'}]}},
    loadSearchExtra:()=>{extraReads++;return {pageIndex:'a'.repeat(64),items:{}}},
    loadPageShard:()=>{partReads++;return null},
  }});
  await engine.searchMeetings({query:'大学',councilId:'absent'});
  assert.equal(partReads,0);
  for (let i=0;i<35;i++) {
    const query='学'+String.fromCodePoint(0x4e00+i);
    await engine.searchMeetings({query});
    await engine.searchMeetings({query});
  }
  assert.deepEqual([bundleReads,extraReads,partReads],[1,1,35]);
});

test('single characters stay out of pair files, bad references fail closed', async () => {
  const {bucket} = await import('../mcp/pageShards.mjs');
  assert.notEqual(bucket('大'),bucket('大学'));
  assert.ok(files.size < 100);
  for (const terms of [['生'],['募集','学生'],['学生','資金'],['募集停止','AI']]) {
    const hints = await lookupPages(extra.pageIndex,terms,read,extra.items,extra.pageMask);
    const {pageMatches} = await import('../mcp/pageKeywords.mjs');
    assert.deepEqual(pageMatches({p:hints.m},terms),pageMatches(source.items.m,terms));
  }
  await assert.rejects(lookupPages(extra.pageIndex,['募集'],name =>
    name.includes('docs-') ? {...read(name),docs:[]} : read(name),extra.items),/Unknown page document/);
});

test('cache fast path respects expiry and eviction without triggering a read', async () => {
  const {pageReader} = await import('../mcp/pageShards.mjs');
  let calls = 0;
  const part = pageReader(async name => { calls++; return {name}; });
  assert.equal(part.has('0'), false);
  assert.equal(calls, 0);
  await part('0');
  assert.equal(part.has('0'), true);
  for (let i=1;i<=48;i++) await part(String(i));
  assert.equal(part.has('0'), false);
  const expired = pageReader(async () => ({}), 0);
  await expired('x');
  assert.equal(expired.has('x'), false);
});
