/**
 * リモート MCP（/mcp）の HTTP 境界・新旧プロトコル・計測の回帰テスト。
 * Worker の fetch を直接呼び、ASSETS は public/ のビルド済みファイルで代用する。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import worker from '../worker.mjs';
import { AramashiStore } from '../mcp/core.mjs';
import { handleMcpJsonRpc } from '../mcp/engine.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const MODERN = '2026-07-28';
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const META = {
  'io.modelcontextprotocol/protocolVersion': MODERN,
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 'modern-test', version: '1' },
};
const TOOLS = {
  get_overview: {},
  search_meetings: { query: '認証評価', limit: 2 },
  get_meeting_detail: { meetingId: 'shitsu-hosho-13' },
  get_theme_timeline: { themeSlug: 'quality-assurance', limit: 2 },
  list_action_items: { limit: 2 },
  compare_sessions: { councilId: 'shitsu-hosho' },
  get_regulatory_updates: { kind: 'laws' },
};

function setup(extraEnv = {}) {
  const points = [];
  const env = {
    MCP_ANALYTICS: { writeDataPoint: (p) => points.push(p) },
    ASSETS: {
      async fetch(req) {
        const rel = new URL(req.url).pathname.replace(/^\/+/, '');
        const file = path.resolve(PUBLIC, rel);
        try {
          const body = await fs.readFile(file);
          const type = file.endsWith('.json') ? 'application/json' : file.endsWith('.svg') ? 'image/svg+xml' : 'text/plain';
          return new Response(body, { headers: { 'Content-Type': type } });
        } catch {
          return new Response('<h1>404</h1>', { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
        }
      },
    },
    ...extraEnv,
  };
  const raw = (init, url = 'https://aramashi.app/mcp') => worker.fetch(new Request(url, init), env);
  const post = (body, headers = {}) =>
    raw({
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Go-http-client/2.0', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  const modern = (method, params = {}, headers = {}, id = 1) =>
    post({ jsonrpc: '2.0', id, method, params: { ...params, _meta: META } }, { 'MCP-Protocol-Version': MODERN, 'Mcp-Method': method, ...headers });
  return { env, points, raw, post, modern };
}

const toolJson = (body) => JSON.parse(body.result.content[0].text);

test('2026-07-28: discover から全ツール・全リソース経路までステートレスで完走する', async () => {
  const { modern, points } = setup();
  const discoverRes = await modern('server/discover');
  assert.equal(discoverRes.status, 200);
  const discover = (await discoverRes.json()).result;
  assert.equal(discover.resultType, 'complete');
  assert.equal(discover.supportedVersions[0], MODERN);
  for (const v of LEGACY) assert.ok(discover.supportedVersions.includes(v));
  assert.deepEqual(discover.capabilities, { tools: {}, resources: {} });
  assert.ok(discover.instructions);
  assert.equal(discover._meta['io.modelcontextprotocol/serverInfo'].name, 'aramashi-mcp');

  const cacheable = [discover];
  const list = (await (await modern('tools/list')).json()).result;
  assert.equal(list.tools.length, 7);
  cacheable.push(list);
  for (const [name, args] of Object.entries(TOOLS)) {
    const res = await modern('tools/call', { name, arguments: args }, { 'Mcp-Name': name });
    assert.equal(res.status, 200, name);
    const { result } = await res.json();
    assert.equal(result.resultType, 'complete', name);
    assert.equal(result.isError, false, name);
    assert.ok(JSON.parse(result.content[0].text), name);
  }
  const resources = (await (await modern('resources/list')).json()).result;
  assert.equal(resources.resources.length, 10);
  const templates = (await (await modern('resources/templates/list')).json()).result;
  assert.equal(templates.resourceTemplates.length, 3);
  cacheable.push(resources, templates);
  for (const uri of ['aramashi://overview.json', 'aramashi://actions.json', 'aramashi://regulatory.md', 'aramashi://themes/quality-assurance.md', 'aramashi://meetings/shitsu-hosho-13.md', 'aramashi://meetings/shitsu-hosho-13.json']) {
    const res = await modern('resources/read', { uri }, { 'Mcp-Name': uri });
    assert.equal(res.status, 200, uri);
    const { result } = await res.json();
    assert.ok(result.contents[0].text.length > 50, uri);
    cacheable.push(result);
  }
  for (const r of cacheable) {
    assert.equal(r.resultType, 'complete');
    assert.equal(typeof r.ttlMs, 'number');
    assert.equal(r.cacheScope, 'public');
  }
  assert.ok(points.every((p) => p.blobs[2] === 'ok' && p.blobs[3] === 'modern-test' && p.blobs[4] === MODERN));
});

test('2026-07-28: 未知メソッドは404、廃止されたpingも404、通知は202', async () => {
  const { modern, post, points } = setup();
  for (const method of ['no/such', 'ping']) {
    const res = await modern(method);
    assert.equal(res.status, 404, method);
    assert.equal((await res.json()).error.code, -32601);
    assert.equal(points.at(-1).blobs[2], 'method_not_found');
    assert.equal(points.at(-1).doubles[1], 404);
  }
  const note = await post({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { _meta: META } }, { 'MCP-Protocol-Version': MODERN });
  assert.equal(note.status, 202);
});

test('2026-07-28: ヘッダと本文の値の不一致は拒否し、補助ヘッダの欠落とbase64表記は受け入れる', async () => {
  const { post, modern, points } = setup();
  const cases = [
    modern('tools/list', {}, { 'MCP-Protocol-Version': '2025-11-25' }),
    modern('tools/list', {}, { 'Mcp-Method': 'tools/call' }),
    modern('tools/call', { name: 'get_overview' }, { 'Mcp-Name': 'search_meetings' }),
    modern('tools/call', { name: 'get_overview' }, { 'Mcp-Name': '=?base64?%%%?=' }),
  ];
  for (const res of await Promise.all(cases)) {
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error.code, -32020);
    assert.equal(body.id, 1);
  }
  assert.ok(points.every((p) => p.blobs[2] === 'header_mismatch' && p.doubles[1] === 400));
  const bare = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: META } });
  assert.equal(bare.status, 200);
  assert.equal((await bare.json()).result.resultType, 'complete');
  const headerOnly = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { 'MCP-Protocol-Version': MODERN });
  assert.equal(headerOnly.status, 200);
  assert.equal((await headerOnly.json()).result.resultType, 'complete');
  const encoded = `=?base64?${Buffer.from('get_overview').toString('base64')}?=`;
  assert.equal((await modern('tools/call', { name: 'get_overview' }, { 'Mcp-Name': encoded })).status, 200);
  assert.equal((await modern('tools/list', {}, { 'Mcp-Name': 'anything' })).status, 200, '名前を持たないメソッドでは照合しない');
});

test('未知の版は -32022 と対応版一覧を返し、要求IDを保つ（initialize だけは本文で交渉する）', async () => {
  const { post, points } = setup();
  const viaHeader = await post({ jsonrpc: '2.0', id: 'x', method: 'tools/list' }, { 'MCP-Protocol-Version': '2099-01-01' });
  const viaMeta = await post({ jsonrpc: '2.0', id: 'x', method: 'server/discover', params: { _meta: { ...META, 'io.modelcontextprotocol/protocolVersion': '2099-01-01' } } });
  for (const res of [viaHeader, viaMeta]) {
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.id, 'x');
    assert.equal(body.error.code, -32022);
    assert.equal(body.error.data.requested, '2099-01-01');
    assert.ok(body.error.data.supported.includes(MODERN) && body.error.data.supported.includes('2025-11-25'));
  }
  assert.ok(points.every((p) => p.blobs[2] === 'unsupported_protocol' && p.blobs[4] === '2099-01-01'));
  for (const version of ['2099-01-01', MODERN]) {
    const init = await post(
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: version, capabilities: {}, clientInfo: { name: 'c', version: '1' } } },
      { 'MCP-Protocol-Version': version },
    );
    assert.equal(init.status, 200);
    assert.equal((await init.json()).result.protocolVersion, '2025-11-25');
  }
});

test('旧方式の応答形は変えない: ヘッダなしと全対応版', async () => {
  const { post } = setup();
  for (const version of [undefined, ...LEGACY]) {
    const headers = version ? { 'MCP-Protocol-Version': version } : {};
    const init = await (await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: version ?? '2025-03-26', capabilities: {}, clientInfo: { name: 'legacy', version: '1' } } }, headers)).json();
    assert.equal(init.result.protocolVersion, version ?? '2025-03-26');
    assert.equal(init.result.resultType, undefined);
    const ping = await post({ jsonrpc: '2.0', id: 2, method: 'ping' }, headers);
    assert.deepEqual(await ping.json(), { jsonrpc: '2.0', id: 2, result: {} });
    const list = await (await post({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, headers)).json();
    assert.deepEqual(Object.keys(list.result), ['tools']);
    const unknown = await post({ jsonrpc: '2.0', id: 4, method: 'no/such' }, headers);
    assert.equal(unknown.status, 200);
    assert.equal((await unknown.json()).error.code, -32601);
  }
});

test('空の版ヘッダは未指定と同じに扱う', async () => {
  const { post } = setup();
  assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { 'MCP-Protocol-Version': '' })).status, 200);
});

test('null の params・arguments とクライアントからの応答メッセージを正当に扱う', async () => {
  const { post } = setup();
  assert.equal((await (await post({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: null })).json()).result.tools.length, 7);
  const call = await (await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_overview', arguments: null } })).json();
  assert.equal(call.result.isError, false);
  assert.equal((await post({ jsonrpc: '2.0', id: 1, result: {} })).status, 202);
  assert.equal((await post({ jsonrpc: '2.0', id: 1, error: { code: -1, message: 'x' } })).status, 202);
  assert.equal((await post({ jsonrpc: '2.0', id: 1 })).status, 400);
  const badUri = await (await post({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: 5 } })).json();
  assert.equal(badUri.error.code, -32602);
});

test('前段で弾いた要求も種類別に計測し、内容は記録しない', async () => {
  const { raw, post, points } = setup();
  const secret = '極秘の本文XYZ';
  const json = { 'Content-Type': 'application/json' };
  // 逐次に送り、1要求につき1点だけ記録されることを確かめる
  const cases = [
    [() => raw({ method: 'POST', headers: { ...json, Origin: 'null' }, body: '{}' }), 403, 'bad_origin'],
    [() => raw({ method: 'GET', headers: { Accept: 'text/event-stream' } }), 405, 'method_not_allowed'],
    [() => raw({ method: 'PUT', headers: json, body: '{}' }), 405, 'method_not_allowed'],
    [() => raw({ method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: secret }), 415, 'unsupported_media_type'],
    [() => post(JSON.stringify({ a: 'x'.repeat(70 * 1024) })), 413, 'payload_too_large'],
    [() => post(`{"${secret}`), 400, 'parse_error'],
    [() => post([{ jsonrpc: '2.0', id: 1, method: 'ping' }]), 400, 'batch_rejected'],
    [() => post({ jsonrpc: '1.0', id: 1, method: 'ping' }), 400, 'invalid_request'],
    [() => post({ jsonrpc: '2.0', id: null, method: 'ping' }), 400, 'invalid_request'],
  ];
  for (const [send, status, outcome] of cases) {
    points.length = 0;
    assert.equal((await send()).status, status, outcome);
    assert.equal(points.length, 1, outcome);
    const [p] = points;
    assert.equal(p.blobs.length, 6);
    assert.equal(p.doubles.length, 3);
    assert.equal(p.blobs[2], outcome);
    assert.equal(p.doubles[1], status);
    assert.equal(p.blobs[0], outcome === 'invalid_request' ? 'ping' : 'unknown');
    assert.ok(!JSON.stringify(p).includes('極秘'));
  }
  // メソッド名・ツール名・版の自由文字列も、そのまま記録しない
  points.length = 0;
  await post({ jsonrpc: '2.0', id: 1, method: secret }, { 'MCP-Protocol-Version': 'secret-version' });
  await post({ jsonrpc: '2.0', id: 1, method: secret });
  await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: secret } });
  assert.equal(points.length, 3);
  assert.equal(points[0].blobs[4], 'other');
  assert.equal(points[1].blobs[0], 'other');
  assert.equal(points[2].blobs[1], 'other');
  assert.ok(!/極秘|secret-version/.test(JSON.stringify(points)));
  assert.equal(points[0].blobs[3], 'Go-http-client/2.0');
});

test('CORS は新方式のヘッダも許可する', async () => {
  const { raw } = setup();
  const allow = (await raw({ method: 'OPTIONS' })).headers.get('Access-Control-Allow-Headers');
  for (const h of ['MCP-Protocol-Version', 'Mcp-Method', 'Mcp-Name']) assert.ok(allow.includes(h));
});

test('stdio と共有するエンジンも新方式の server/discover に答える', async () => {
  const res = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: META } }, new AramashiStore());
  assert.equal(res.result.resultType, 'complete');
  const old = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, new AramashiStore());
  assert.equal(old.result.resultType, undefined);
});

test('get_overview は整形空白を含まず、compact 指定で大幅に小さくなる。既定の項目は保つ', async () => {
  const { post } = setup();
  const call = async (args) => (await (await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_overview', arguments: args } })).json()).result.content[0].text;
  const full = await call({});
  const compact = await call({ detail: 'compact' });
  assert.ok(!full.includes('\n'));
  const f = JSON.parse(full);
  assert.ok(f.councils.every((c) => 'fullName' in c && 'indexUrl' in c && 'groupId' in c));
  assert.equal(f.recentMeetings.length, 8);
  assert.ok(compact.length < full.length / 2, `${compact.length} vs ${full.length}`);
  const c = JSON.parse(compact);
  assert.equal(c.councils.length, f.councils.length);
  assert.ok(c.councils.every((x) => x.id && x.name));
  assert.equal(c.themes.length, 6);
  assert.ok(c.attribution);
});

test('各ツールは、そのまま実行できる次の手順を返す', async () => {
  const { post } = setup();
  const call = async (name, args = {}) => (await (await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).json()).result;
  const seen = new Set();
  for (const [name, args] of Object.entries(TOOLS)) {
    const data = JSON.parse((await call(name, args)).content[0].text);
    assert.ok(Array.isArray(data.nextSteps) && data.nextSteps.length >= 1 && data.nextSteps.length <= 4, name);
    for (const step of data.nextSteps) {
      assert.ok(step.why, name);
      if (step.tool) {
        seen.add(step.tool);
        const result = await call(step.tool, step.arguments);
        assert.equal(result.isError, false, `${name} -> ${step.tool}`);
        assert.notEqual(JSON.parse(result.content[0].text).found, false, `${name} -> ${step.tool} ${JSON.stringify(step.arguments)}`);
      } else {
        const read = await (await post({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: step.resource } })).json();
        assert.ok(read.result?.contents?.[0]?.text, step.resource);
        seen.add('resource');
      }
    }
  }
  for (const t of ['compare_sessions', 'list_action_items', 'resource']) assert.ok(seen.has(t), t);
});

test('get_meeting_detail は表記ゆれを吸収し、誤ったIDには候補を返す', async () => {
  const { post } = setup();
  const call = async (args) => (await (await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_meeting_detail', arguments: args } })).json()).result;
  for (const meetingId of [' shitsu-hosho-13 ', 'https://aramashi.app/meetings/shitsu-hosho-13/', 'aramashi://meetings/shitsu-hosho-13.md', '/meetings/shitsu-hosho-13', 'shitsu-hosho-13.json', 'ｓｈｉｔｓｕ－ｈｏｓｈｏ－１３']) {
    const r = await call({ meetingId });
    assert.equal(r.isError, false, meetingId);
    assert.equal(JSON.parse(r.content[0].text).meeting.id, 'shitsu-hosho-13', meetingId);
  }
  const near = await call({ meetingId: 'shitsu-hosho-9999' });
  assert.equal(near.isError, false);
  const nearData = JSON.parse(near.content[0].text);
  assert.equal(nearData.found, false);
  assert.ok(nearData.suggestions.length >= 1 && nearData.suggestions.length <= 5);
  assert.ok(nearData.suggestions.every((s) => s.id.startsWith('shitsu-hosho-') && s.date && s.headline));
  for (const args of [{}, { meetingId: 13 }, { meetingId: '質保証 第13回' }]) {
    const r = await call(args);
    assert.equal(r.isError, true);
    const text = r.content[0].text;
    assert.match(text, /search_meetings/);
    assert.match(text, /shitsu-hosho-13/);
  }
});

test('存在しない絞り込み値は、0件の理由と使える値を返す', async () => {
  const { post } = setup();
  const call = async (name, args) => toolJson(await (await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).json());
  const s = await call('search_meetings', { theme: 'nope', councilId: 'nope', department: 'nope' });
  assert.equal(s.totalMatched, 0);
  assert.equal(s.warnings.length, 3);
  assert.ok(s.warnings.join().includes('quality-assurance'));
  const a = await call('list_action_items', { theme: 'nope', department: 'nope' });
  assert.equal(a.warnings.length, 2);
  const r = await call('get_regulatory_updates', { theme: 'nope', lawId: 'nope' });
  assert.equal(r.warnings.length, 2);
  assert.equal((await call('search_meetings', { theme: 'quality-assurance', limit: 1 })).warnings, undefined);
});

test('404 は長期キャッシュさせず、正常な静的ファイルのキャッシュは保つ', async () => {
  for (const auth of [{}, { PREVIEW_BASIC_AUTH: 'u:p' }]) {
    const { raw } = setup(auth);
    const init = { headers: { Authorization: `Basic ${btoa('u:p')}` } };
    for (const p of ['/_astro/none.js', '/fonts/none.woff2', '/md/none.md', '/none.svg', '/api/v1/none.json']) {
      const res = await raw(init, `https://aramashi.app${p}`);
      assert.equal(res.status, 404, p);
      if (!auth.PREVIEW_BASIC_AUTH && p === '/md/none.md') assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
      assert.match(res.headers.get('Cache-Control'), /no-store/, p);
      assert.doesNotMatch(res.headers.get('Cache-Control'), /immutable|max-age=[1-9]/, p);
    }
  }
  const { raw } = setup();
  assert.match((await raw({}, 'https://aramashi.app/md/regulatory.md')).headers.get('Cache-Control'), /max-age=300/);
  const preflight = await raw({ method: 'OPTIONS' }, 'https://aramashi.app/meetings/shitsu-hosho-13.md');
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), '*');
});

test('ログイン後の移動先に外部サイトを指定できない', async () => {
  const { raw } = setup({ PREVIEW_BASIC_AUTH: 'u:p' });
  const login = async (next) => {
    const res = await raw({ method: 'POST', body: new URLSearchParams({ username: 'u', password: 'p', next }) }, 'https://aramashi.app/__auth/login');
    assert.equal(res.status, 303);
    return res.headers.get('Location');
  };
  for (const bad of ['/\\evil.example', '//evil.example', '/\t/evil.example', '/\n/evil.example', 'https://evil.example']) assert.equal(await login(bad), '/', JSON.stringify(bad));
  assert.equal(await login('/timeline/?year=2026'), '/timeline/?year=2026');
});
