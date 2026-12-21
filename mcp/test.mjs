#!/usr/bin/env node
/**
 * あらまし MCP サーバー E2E 自動テスト
 * 1. ローカルモードで stdio JSON-RPC の全プロトコル・全6ツール・全2リソース・異常系を検証
 * 2. 一時HTTPサーバーを立てて ARAMASHI_API_BASE リモート配信モードでも全動作を検証
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SERVER_PATH = path.join(__dirname, 'server.mjs');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');

function createMcpClient(envOverrides = {}) {
  const child = spawn(process.execPath, [SERVER_PATH], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...envOverrides },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let nextId = 1;
  let stdoutBuf = '';
  let stderrText = '';
  const pending = new Map();

  child.stderr.on('data', (d) => {
    stderrText += d.toString('utf-8');
  });

  child.stdout.on('data', (d) => {
    stdoutBuf += d.toString('utf-8');
    let nl;
    while ((nl = stdoutBuf.indexOf('\n')) !== -1) {
      const line = stdoutBuf.slice(0, nl).trim();
      stdoutBuf = stdoutBuf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const handler = pending.get(msg.id);
      if (handler) {
        pending.delete(msg.id);
        handler.resolve(msg);
      }
    }
  });

  function request(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout waiting for ${method} (stderr: ${stderrText})`));
      }, 8000);
      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  function notify(method, params = {}) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async function close() {
    child.stdin.end();
    await new Promise((r) => child.once('exit', r));
  }

  return { request, notify, close };
}

async function checkKeywords(call) {
  const {coverage} = JSON.parse(await fs.readFile(path.join(PUBLIC_DIR,'api/v1/search-extra.json'),'utf8'));
  assert.equal(coverage.totalDocuments, 215);
  for (const [query,mid,file] of [
    ['学生募集停止','daigaku-bunkakai-194','20261112-mxt_koutou01-000053084_003.pdf'],
    ['資金ショート','shidai-2040-2','20250424-mxt-sigakugy-000041754_07.pdf'],
    ['該当なしテスト92471',null,null],
  ]) {
    const body = await call({name:'search_meetings', arguments:{query, limit:30}});
    const data = JSON.parse(body.result.content[0].text);
    assert.equal(data.pageSearch.pages, coverage.pages);
    assert.equal(data.pageSearch.status, coverage.documents ? 'searched' : 'unavailable');
    if (!mid) assert.equal(data.totalMatched,0);
    if (mid && coverage.documents === coverage.totalDocuments) {
      const hits = data.meetings.find(m=>m.id===mid)?.pageMatches ?? [];
      assert.ok(hits.some(h=>h.url==='https://www.mext.go.jp/content/'+file+'#page=2'),query);
      for (const hit of hits) assert.deepEqual(Object.keys(hit).sort(),['page','title','url']);
    }
  }
}

async function runSuite(label, envOverrides, expectedMode) {
  const client = createMcpClient(envOverrides);
  try {
    const init = await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'aramashi-test', version: '1.0.0' },
    });
    assert.equal(init.result.protocolVersion, '2025-03-26');
    assert.equal(init.result.serverInfo.name, 'aramashi-mcp');

    client.notify('notifications/initialized', {});

    const ping = await client.request('ping');
    assert.deepEqual(ping.result, {});

    const toolsRes = await client.request('tools/list');
    assert.equal(toolsRes.result.tools.length, 7);

    // 1. get_overview
    const ovRes = await client.request('tools/call', { name: 'get_overview', arguments: { recentLimit: 5 } });
    assert.equal(ovRes.result.isError, false);
    const ov = JSON.parse(ovRes.result.content[0].text);
    assert.equal(ov.dataSourceMode, expectedMode);
    assert.equal(ov.themes.length, 6);
    assert.equal(ov.recentMeetings.length, 5);
    assert.ok(ov.attribution.licenseBasis.includes('公共データ利用規約'));
    assert.ok(ov.attribution.licenseBasis.includes('政府標準利用規約'));
    assert.ok(ov.attribution.licenseBasis.includes('WARP'));
    assert.ok(ov.attribution.licenseBasis.includes('内閣府'));
    assert.ok('sourceArchive' in ov.recentMeetings[0]);

    assert.equal(ov.stats.minDate, '1953-07-25');
    assert.equal(ov.councils.filter(c => c.groupId === 'historical').length, 4);
    for (const [query, id, date, label] of [
      ['四六答申', 'old-chukyo-1309492', '1971-06-11'],
      ['21世紀の大学像', 'old-daigaku-1315932', '1998-10-26'],
      ['新たな時代に向けた教員養成', 'old-shokuin-1315369', '1997-07-28', '第1次答申'],
      ['学術研究における評価の在り方', 'old-gakujutsu-1314927', '1997-12-09', '建議'],
    ]) {
      const result = await client.request('tools/call', {
        name: 'search_meetings', arguments: { query, sourceArchive: 'ndl-warp', yearTo: '2000' },
      });
      const hit = JSON.parse(result.result.content[0].text).meetings[0];
      assert.equal(hit.id, id);
      assert.equal(hit.date, date);
      assert.ok(hit.officialUrl.startsWith('https://warp.ndl.go.jp/info:ndljp/pid/11293659/'));
      const response = await client.request('tools/call', {
        name: 'get_meeting_detail', arguments: { meetingId: id },
      });
      const item = JSON.parse(response.result.content[0].text);
      assert.equal(item.meeting.documents[0].url, hit.officialUrl);
      if (label) assert.equal(hit.termLabel, label);
      assert.equal(item.meeting.summary.length, label ? 0 : 2);
    }
    const secondReport = await client.request('tools/call', {
      name: 'search_meetings', arguments: { query: '社会科教育の改善', year: '1953' },
    });
    const secondHit = JSON.parse(secondReport.result.content[0].text).meetings[0];
    assert.equal(secondHit.id, 'old-chukyo-1309416');
    assert.equal(secondHit.headline, '社会科教育の改善に関する答申');
    const historyRes = await client.request('tools/call', {
      name: 'get_theme_timeline', arguments: { themeSlug: 'chi-no-sowa', yearFrom: '1971', yearTo: '1971' },
    });
    const history = JSON.parse(historyRes.result.content[0].text);
    assert.deepEqual(history.timeline.map(m => m.id), ['old-chukyo-1309492']);

    // 2. search_meetings (keyword + sourceArchive + year range + materials_only)
    const searchRes = await client.request('tools/call', {
      name: 'search_meetings',
      arguments: { query: '生成AI', limit: 5 },
    });
    const search = JSON.parse(searchRes.result.content[0].text);
    assert.ok(search.totalMatched >= 1, 'Expected at least 1 match for 生成AI');
    assert.ok(search.meetings[0].officialUrl.startsWith('http'));
    assert.ok('sourceArchive' in search.meetings[0]);

    const warpRes = await client.request('tools/call', {
      name: 'search_meetings',
      arguments: { sourceArchive: 'ndl-warp', limit: 5 },
    });
    const warp = JSON.parse(warpRes.result.content[0].text);
    assert.ok(warp.totalMatched >= 500, `Expected >= 500 WARP meetings, got ${warp.totalMatched}`);
    assert.ok(warp.meetings.every((m) => m.sourceArchive === 'ndl-warp'));

    const kokkaiRes = await client.request('tools/call', {
      name: 'search_meetings',
      arguments: { sourceArchive: 'ndl-kokkai', limit: 5 },
    });
    const kokkai = JSON.parse(kokkaiRes.result.content[0].text);
    assert.ok(kokkai.totalMatched >= 500, `Expected >= 500 Kokkai meetings, got ${kokkai.totalMatched}`);
    assert.ok(kokkai.meetings.every((m) => m.sourceArchive === 'ndl-kokkai'));

    const officialRes = await client.request('tools/call', {
      name: 'search_meetings',
      arguments: { sourceArchive: 'official', limit: 5 },
    });
    const official = JSON.parse(officialRes.result.content[0].text);
    assert.ok(official.totalMatched >= 300, `Expected >= 300 official meetings, got ${official.totalMatched}`);
    assert.ok(official.meetings.every((m) => m.sourceArchive === null));

    const rangeRes = await client.request('tools/call', {
      name: 'search_meetings',
      arguments: { yearFrom: '2001', yearTo: '2010', limit: 5 },
    });
    const range = JSON.parse(rangeRes.result.content[0].text);
    assert.ok(range.totalMatched >= 100, `Expected >= 100 meetings in 2001-2010, got ${range.totalMatched}`);
    assert.ok(range.meetings.every((m) => {
      const y = (m.date || '').slice(0, 4);
      return y >= '2001' && y <= '2010';
    }));

    const matOnlyRes = await client.request('tools/call', {
      name: 'search_meetings',
      arguments: { minutesStatus: 'materials_only', limit: 5 },
    });
    const matOnly = JSON.parse(matOnlyRes.result.content[0].text);
    assert.ok(matOnly.totalMatched >= 10);
    assert.ok(matOnly.meetings.every((m) => m.minutesStatus === 'materials_only'));

    // 3. get_meeting_detail
    const detailRes = await client.request('tools/call', {
      name: 'get_meeting_detail',
      arguments: { meetingId: 'shitsu-hosho-13' },
    });
    const detail = JSON.parse(detailRes.result.content[0].text);
    assert.equal(detail.found, true);
    assert.equal(detail.isAiSummary, true);
    assert.ok(detail.meeting.documents.length >= 3);
    assert.ok(detail.adjacentSessions.previous?.id === 'shitsu-hosho-12');

    // 4. get_theme_timeline
    const tlRes = await client.request('tools/call', {
      name: 'get_theme_timeline',
      arguments: { themeSlug: 'quality-assurance', limit: 6, detailedOnly: true },
    });
    const tl = JSON.parse(tlRes.result.content[0].text);
    assert.equal(tl.found, true);
    assert.ok(tl.timeline.length >= 1);

    // 5. list_action_items
    const actRes = await client.request('tools/call', {
      name: 'list_action_items',
      arguments: { department: 'IR・評価', limit: 10 },
    });
    const act = JSON.parse(actRes.result.content[0].text);
    assert.ok(act.totalMatched >= 1);
    assert.ok(act.actions.every((a) => a.dept === 'IR・評価'));
    assert.ok(act.actions.every((a) => typeof a.summaryStale === 'boolean'));

    await checkKeywords(params=>client.request('tools/call',params));

    // 5b. search_meetings with search-extra (document title) & updatedSince
    const extraRes = await client.request('tools/call', {
      name: 'search_meetings',
      arguments: { query: '定員割れ', limit: 5 },
    });
    const extraSearch = JSON.parse(extraRes.result.content[0].text);
    assert.ok(extraSearch.totalMatched >= 1, 'Document title keyword 定員割れ should match via search-extra');
    assert.ok(extraSearch.meetings.some((m) => typeof m.matchedIn === 'string' && m.matchedIn.includes('資料')));

    const updRes = await client.request('tools/call', {
      name: 'search_meetings',
      arguments: { updatedSince: '2026-12-09', limit: 20 },
    });
    const updSearch = JSON.parse(updRes.result.content[0].text);
    assert.ok(updSearch.totalMatched >= 1, 'updatedSince should match recent updates');
    assert.ok(updSearch.meetings.every((m) => typeof m.summaryStale === 'boolean'));

    // 6. compare_sessions (default, toMeetingId only -> adjacent previous, reversed rejected)
    const cmpRes = await client.request('tools/call', {
      name: 'compare_sessions',
      arguments: { councilId: 'shitsu-hosho' },
    });
    const cmp = JSON.parse(cmpRes.result.content[0].text);
    assert.equal(cmp.found, true);
    assert.notEqual(cmp.from.id, cmp.to.id);
    assert.ok((cmp.from.date || '') <= (cmp.to.date || ''), 'Default compare_sessions must be chronological');

    const cmpPrevRes = await client.request('tools/call', {
      name: 'compare_sessions',
      arguments: { councilId: 'shitsu-hosho', toMeetingId: 'shitsu-hosho-12' },
    });
    const cmpPrev = JSON.parse(cmpPrevRes.result.content[0].text);
    assert.equal(cmpPrev.found, true);
    assert.equal(cmpPrev.to.id, 'shitsu-hosho-12');
    assert.equal(cmpPrev.from.id, 'shitsu-hosho-11');
    assert.equal(cmpPrev.comparisonScope.isAdjacentPrevious, true);

    const cmpRevRes = await client.request('tools/call', {
      name: 'compare_sessions',
      arguments: { councilId: 'shitsu-hosho', fromMeetingId: 'shitsu-hosho-13', toMeetingId: 'shitsu-hosho-12' },
    });
    const cmpRev = JSON.parse(cmpRevRes.result.content[0].text);
    assert.equal(cmpRev.found, false);

    // 6b. get_regulatory_updates (Route 1 loosely coupled)
    const regRes = await client.request('tools/call', {
      name: 'get_regulatory_updates',
      arguments: { kind: 'all' },
    });
    const reg = JSON.parse(regRes.result.content[0].text);
    assert.equal(reg.available, true);
    assert.equal(reg.laws.length, 8);
    assert.ok(reg.laws.some((l) => l.lawId === '501M60000080006'));

    // 7. Unknown meeting returns graceful found=false
    const missRes = await client.request('tools/call', {
      name: 'get_meeting_detail',
      arguments: { meetingId: 'does-not-exist-999' },
    });
    const miss = JSON.parse(missRes.result.content[0].text);
    assert.equal(miss.found, false);

    // 8. Resources & Resource Templates (mcpfs-friendly hierarchical URIs)
    const rList = await client.request('resources/list');
    assert.equal(rList.result.resources.length, 10);
    const tList = await client.request('resources/templates/list');
    assert.equal(tList.result.resourceTemplates.length, 3);
    const rRead = await client.request('resources/read', { uri: 'aramashi://actions.json' });
    const rJson = JSON.parse(rRead.result.contents[0].text);
    assert.ok(rJson.totalMatched >= 40);
    assert.equal(rJson.returned, rJson.totalMatched, 'aramashi://actions.json must return all matched actions without truncation');
    assert.equal(rJson.actions.length, rJson.totalMatched);
    const rRegMd = await client.request('resources/read', { uri: 'aramashi://regulatory.md' });
    assert.ok(rRegMd.result.contents[0].text.includes('大学設置基準'));
    const rMeetingMd = await client.request('resources/read', { uri: 'aramashi://meetings/shitsu-hosho-13.md' });
    assert.ok(rMeetingMd.result.contents[0].text.includes('学校教育法施行規則'));

    console.log(
      `[mcp-test] PASS (${label}: mode=${expectedMode}, meetings=${ov.stats.meetingCount}, actions=${rJson.totalMatched}, laws=${reg.laws.length})`
    );
  } finally {
    await client.close();
  }
}

async function startStaticMockServer() {
  const server = http.createServer(async (req, res) => {
    try {
      const rel = (req.url || '/').split('?')[0].replace(/^\/+/, '');
      const fullPath = path.resolve(PUBLIC_DIR, rel);
      if (!fullPath.startsWith(PUBLIC_DIR)) {
        res.writeHead(403).end();
        return;
      }
      const data = await fs.readFile(fullPath);
      const ctype = fullPath.endsWith('.md')
        ? 'text/markdown; charset=utf-8'
        : 'application/json; charset=utf-8';
      res.writeHead(200, { 'Content-Type': ctype });
      res.end(data);
    } catch {
      res.writeHead(404).end('Not Found');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  return { server, baseUrl: `http://127.0.0.1:${addr.port}/api/v1` };
}

async function runWorkerRemoteMcpSuite() {
  const { default: worker } = await import('../worker.mjs');

  const analyticsPoints = [];
  const env = {
    MCP_ANALYTICS: {
      writeDataPoint(dp) {
        analyticsPoints.push(dp);
      },
    },
    ASSETS: {
      async fetch(req) {
        const u = new URL(req.url);
        let rel = u.pathname.replace(/^\/+/, '');
        if (!rel || rel.endsWith('/')) rel += 'index.html';
        const candidates = [path.resolve(REPO_ROOT, 'dist', rel), path.resolve(PUBLIC_DIR, rel)];
        for (const fullPath of candidates) {
          if (!fullPath.startsWith(REPO_ROOT)) continue;
          try {
            const buf = await fs.readFile(fullPath);
            let ct = 'application/octet-stream';
            if (fullPath.endsWith('.json')) ct = 'application/json; charset=utf-8';
            else if (fullPath.endsWith('.md') || fullPath.endsWith('.txt')) ct = 'text/plain; charset=utf-8';
            else if (fullPath.endsWith('.html')) ct = 'text/html; charset=utf-8';
            return new Response(buf, { status: 200, headers: { 'Content-Type': ct } });
          } catch {
            // try next candidate
          }
        }
        return new Response('Not Found', { status: 404 });
      },
    },
  };

  const rpc = async (payload) => {
    const res = await worker.fetch(
      new Request('https://aramashi.app/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }),
      env,
    );
    return res;
  };

  // 1. OPTIONS CORS preflight
  const optRes = await worker.fetch(new Request('https://aramashi.app/mcp', { method: 'OPTIONS' }), env);
  assert.equal(optRes.status, 204);
  assert.equal(optRes.headers.get('Access-Control-Allow-Origin'), '*');

  // 2. GET /mcp discovery JSON & SSE 405 & HTML redirect
  const getJsonRes = await worker.fetch(
    new Request('https://aramashi.app/mcp', { method: 'GET', headers: { Accept: 'application/json' } }),
    env,
  );
  assert.equal(getJsonRes.status, 200);
  const info = await getJsonRes.json();
  assert.equal(info.transport, 'streamable-http');
  assert.equal(info.tools.length, 7);

  const sseRes = await worker.fetch(
    new Request('https://aramashi.app/mcp', { method: 'GET', headers: { Accept: 'text/event-stream' } }),
    env,
  );
  assert.equal(sseRes.status, 405);

  const htmlRedirect = await worker.fetch(
    new Request('https://aramashi.app/mcp', { method: 'GET', headers: { Accept: 'text/html' } }),
    env,
  );
  assert.equal(htmlRedirect.status, 302);
  assert.equal(htmlRedirect.headers.get('Location'), 'https://aramashi.app/about/#ai');

  // 3. POST /mcp JSON-RPC initialize / notification / tools/list / tools/call / resources/read
  const initRes = await rpc({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'worker-test', version: '1.0' } },
  });
  assert.equal(initRes.status, 200);
  const initBody = await initRes.json();
  assert.equal(initBody.result.serverInfo.name, 'aramashi-mcp');

  const notifRes = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
  assert.equal(notifRes.status, 202);

  const toolsRes = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const toolsBody = await toolsRes.json();
  assert.equal(toolsBody.result.tools.length, 7);

  const ovRes = await rpc({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'get_overview', arguments: { recentLimit: 3 } },
  });
  const ovBody = await ovRes.json();
  assert.equal(ovBody.result.isError, false);
  const ov = JSON.parse(ovBody.result.content[0].text);
  assert.equal(ov.dataSourceMode, 'remote-mcp');
  assert.equal(ov.themes.length, 6);

  const mdReadRes = await rpc({
    jsonrpc: '2.0',
    id: 4,
    method: 'resources/read',
    params: { uri: 'aramashi://meetings/shitsu-hosho-13.md' },
  });
  const mdReadBody = await mdReadRes.json();
  assert.ok(mdReadBody.result.contents[0].text.includes('学校教育法施行規則'));

  await checkKeywords(async params => (await rpc({jsonrpc:'2.0',id:73,method:'tools/call',params})).json());

  // 3b. MCP Analytics Engine: records tool/resource stats without leaking search query text
  const secretQuery = '極秘自大学規程テストXYZ';
  const searchRes = await rpc({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'search_meetings', arguments: { query: secretQuery, limit: 2 } },
  });
  assert.equal(searchRes.status, 200);

  const initMetric = analyticsPoints.find((p) => p.blobs[0] === 'initialize');
  assert.ok(initMetric, 'initialize must be recorded to MCP_ANALYTICS');
  assert.equal(initMetric.blobs[2], 'ok');
  assert.equal(initMetric.blobs[3], 'worker-test');

  const searchMetric = analyticsPoints.find((p) => p.blobs[0] === 'tools/call' && p.blobs[1] === 'search_meetings');
  assert.ok(searchMetric, 'tools/call search_meetings must be recorded to MCP_ANALYTICS');
  assert.equal(searchMetric.indexes[0], 'search_meetings');
  assert.equal(searchMetric.blobs[2], 'ok');
  assert.equal(searchMetric.doubles[1], 200);
  assert.ok(!JSON.stringify(analyticsPoints).includes(secretQuery), 'Search query text must never be written to analytics');

  const resMetric = analyticsPoints.find((p) => p.blobs[0] === 'resources/read');
  assert.ok(resMetric, 'resources/read must be recorded to MCP_ANALYTICS');
  assert.equal(resMetric.blobs[1], 'resource:meetings');

  // Analytics failure must never break MCP responses
  const throwingEnv = {
    ...env,
    MCP_ANALYTICS: {
      writeDataPoint() {
        throw new Error('analytics down');
      },
    },
  };
  const safeRes = await worker.fetch(
    new Request('https://aramashi.app/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'ping' }),
    }),
    throwingEnv,
  );
  assert.equal(safeRes.status, 200);

  // 4. Content Negotiation (Accept: text/markdown) & .md shortcut
  const negMeeting = await worker.fetch(
    new Request('https://aramashi.app/meetings/shitsu-hosho-13/', {
      headers: { Accept: 'text/markdown, text/plain;q=0.9' },
    }),
    env,
  );
  assert.equal(negMeeting.status, 200);
  assert.ok((negMeeting.headers.get('Content-Type') || '').includes('text/markdown'));
  assert.ok((await negMeeting.text()).includes('学校教育法施行規則'));

  const dotMdMeeting = await worker.fetch(new Request('https://aramashi.app/meetings/shitsu-hosho-13.md'), env);
  assert.equal(dotMdMeeting.status, 200);
  assert.ok((dotMdMeeting.headers.get('Content-Type') || '').includes('text/markdown'));

  const negRoot = await worker.fetch(
    new Request('https://aramashi.app/', { headers: { Accept: 'text/markdown' } }),
    env,
  );
  assert.equal(negRoot.status, 200);
  assert.ok((await negRoot.text()).includes('https://aramashi.app/mcp'));

  // Normal browser Accept still receives HTML + discovery Link header
  const browserHtml = await worker.fetch(
    new Request('https://aramashi.app/about/', { headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } }),
    env,
  );
  assert.equal(browserHtml.status, 200);
  assert.ok((browserHtml.headers.get('Content-Type') || '').includes('text/html'));
  assert.ok((browserHtml.headers.get('Link') || '').includes('/mcp'));

  // 5. Security & MCP protocol boundary checks
  const batchRes = await rpc([{ jsonrpc: '2.0', id: 1, method: 'ping' }]);
  assert.equal(batchRes.status, 400, 'JSON-RPC batching must be rejected');

  const badCtRes = await worker.fetch(
    new Request('https://aramashi.app/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain; x=application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    }),
    env,
  );
  assert.equal(badCtRes.status, 415);

  const badVerRes = await worker.fetch(
    new Request('https://aramashi.app/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'MCP-Protocol-Version': '2099-01-01' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    }),
    env,
  );
  assert.equal(badVerRes.status, 400);

  const badOriginRes = await worker.fetch(
    new Request('https://aramashi.app/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'null' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    }),
    env,
  );
  assert.equal(badOriginRes.status, 403);

  const badPathOriginRes = await worker.fetch(
    new Request('https://aramashi.app/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://example.com/evil' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    }),
    env,
  );
  assert.equal(badPathOriginRes.status, 403);

  // Content-Length なしの巨大ストリームが全量読み込み前に中断されることを検証
  let chunksPulled = 0;
  let streamCancelled = false;
  const hugeStream = new ReadableStream({
    pull(controller) {
      chunksPulled += 1;
      if (chunksPulled > 200) {
        controller.close();
        return;
      }
      controller.enqueue(new Uint8Array(16 * 1024)); // 16KB per chunk -> 3.2MB total if uncancelled
    },
    cancel() {
      streamCancelled = true;
    },
  });
  const bigBodyRes = await worker.fetch(
    new Request('https://aramashi.app/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: hugeStream,
      duplex: 'half',
    }),
    env,
  );
  assert.equal(bigBodyRes.status, 413);
  assert.equal(streamCancelled, true, 'Oversized stream must be cancelled early');
  assert.ok(chunksPulled <= 10, `Expected early stream abort (<=10 chunks), got ${chunksPulled}`);

  const badRpcVer = await rpc({ jsonrpc: '1.0', id: 1, method: 'ping' });
  assert.equal(badRpcVer.status, 400);

  const badRpcId = await rpc({ jsonrpc: '2.0', id: [1], method: 'ping' });
  assert.equal(badRpcId.status, 400);

  const badRpcNullId = await rpc({ jsonrpc: '2.0', id: null, method: 'ping' });
  assert.equal(badRpcNullId.status, 400);

  const badRpcNoMethod = await rpc({ jsonrpc: '2.0' });
  assert.equal(badRpcNoMethod.status, 400);

  // 6. API 404 returns small JSON error (not HTML)
  const api404 = await worker.fetch(new Request('https://aramashi.app/api/v1/not-found.json'), env);
  assert.equal(api404.status, 404);
  assert.ok((api404.headers.get('Content-Type') || '').includes('application/json'));
  const api404Body = await api404.json();
  assert.equal(api404Body.error, 'Not Found');
  assert.equal(api404Body.status, 404);

  // 7. Engine in-flight deduplication & unknown-ID cache protection
  const { AramashiEngine } = await import('./engine.mjs');
  let bundleLoads = 0;
  let detailLoads = 0;
  const mockEngine = new AramashiEngine({
    loader: {
      async loadBundle() {
        bundleLoads += 1;
        await new Promise((r) => setTimeout(r, 10));
        return {
          mode: 'test',
          site: 'https://aramashi.app',
          collectedAt: '',
          generatedAt: '',
          attribution: {},
          stats: { meetingCount: 1 },
          themes: [],
          councils: [],
          departments: [],
          meetings: [{ id: 'known-1', councilId: 'c1', date: '2026-01-01', sessionNumber: 1, headline: 'h' }],
          actions: [],
          hasInlineMeetingDetails: false,
        };
      },
      async loadMeetingDetail() {
        detailLoads += 1;
        return null;
      },
      async loadRegulatory() {
        return null;
      },
      async loadMarkdown() {
        return null;
      },
    },
  });
  await Promise.all([mockEngine.getOverview(), mockEngine.getOverview(), mockEngine.getOverview()]);
  assert.equal(bundleLoads, 1, 'Concurrent getOverview must deduplicate in-flight loadBundle');
  for (let i = 0; i < 10; i++) {
    const res = await mockEngine.getMeetingDetail({ meetingId: `unknown-${i}` });
    assert.equal(res.found, false);
  }
  assert.equal(detailLoads, 0, 'Unknown meeting IDs must not hit loadMeetingDetail');
  assert.equal(mockEngine._cache.size, 1, 'Unknown meeting IDs must not pollute cache');

  // 8. Local dataset fallback for markdown resources when public/md is absent
  const { AramashiStore } = await import('./core.mjs');
  const fallbackDs = new AramashiStore({
    publicApiDir: path.join(REPO_ROOT, '.nonexistent-api-dir'),
    publicMdDir: path.join(REPO_ROOT, '.nonexistent-md-dir'),
  });
  const fallbackMd = await fallbackDs.readMarkdownResource('meetings/shitsu-hosho-13.md');
  assert.ok(fallbackMd && fallbackMd.includes('shitsu-hosho-13'), 'Local markdown fallback should synthesize from dataset.json');
  const fallbackThemeMd = await fallbackDs.readMarkdownResource('themes/quality-assurance.md');
  assert.ok(
    fallbackThemeMd &&
      fallbackThemeMd.includes('## 概要（二次整理）') &&
      fallbackThemeMd.includes('公式URL:') &&
      fallbackThemeMd.includes('審議経緯'),
    'Theme fallback markdown must include overview description, meetings, and official URLs',
  );
  const fallbackRegMd = await fallbackDs.readMarkdownResource('regulatory.md');
  assert.ok(fallbackRegMd && fallbackRegMd.includes('大学設置基準') && fallbackRegMd.includes('施行 `'), 'Regulatory fallback markdown must include law revisions');

  console.log('[mcp-test] PASS (worker-remote-mcp, security-boundaries, cache-safety & content-negotiation)');
}

async function main() {
  // Suite 1: Local public/api/v1 mode
  await runSuite('local-api', { ARAMASHI_API_BASE: '' }, 'local-api');

  // Suite 2: Remote HTTP API mode
  const mock = await startStaticMockServer();
  try {
    await runSuite('remote-http', { ARAMASHI_API_BASE: mock.baseUrl }, 'remote');
  } finally {
    await new Promise((r) => mock.server.close(r));
  }

  // Suite 3: Cloudflare Worker Remote MCP (Streamable HTTP) & Content Negotiation
  await runWorkerRemoteMcpSuite();
}

main().catch((err) => {
  console.error('[mcp-test] FAIL:', err);
  process.exit(1);
});
