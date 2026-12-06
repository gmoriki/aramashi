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
    assert.ok(ov.attribution.licenseBasis.includes('政府標準利用規約'));
    assert.ok(ov.attribution.licenseBasis.includes('WARP'));
    assert.ok(ov.attribution.licenseBasis.includes('内閣府'));
    assert.ok('sourceArchive' in ov.recentMeetings[0]);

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

    // 6. compare_sessions
    const cmpRes = await client.request('tools/call', {
      name: 'compare_sessions',
      arguments: { councilId: 'shitsu-hosho' },
    });
    const cmp = JSON.parse(cmpRes.result.content[0].text);
    assert.equal(cmp.found, true);
    assert.notEqual(cmp.from.id, cmp.to.id);

    // 6b. get_regulatory_updates (Route 1 loosely coupled)
    const regRes = await client.request('tools/call', {
      name: 'get_regulatory_updates',
      arguments: { kind: 'all' },
    });
    const reg = JSON.parse(regRes.result.content[0].text);
    assert.equal(reg.available, true);
    assert.equal(reg.laws.length, 6);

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

  const env = {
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

  console.log('[mcp-test] PASS (worker-remote-mcp & content-negotiation)');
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
