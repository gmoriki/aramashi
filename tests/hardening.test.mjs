/** 検索語の上限、返却件数、計測値の分類、投稿の総量、開発サーバー、配信ヘッダー、壊れた端末設定の回帰テスト。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import intake from '../workers/feedback-intake/worker.mjs';
import worker from '../worker.mjs';
import { AramashiStore } from '../mcp/core.mjs';
import { handleMcpJsonRpc, tokenizeQuery } from '../mcp/engine.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const store = new AramashiStore();
const call = async (name, args) => {
  const res = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, store);
  const text = res.result.content[0].text;
  return { isError: res.result.isError, text, data: res.result.isError ? null : JSON.parse(text) };
};

test('検索語は重複を除き、語数と長さの上限を超えたら理由を返す', async () => {
  assert.deepEqual(tokenizeQuery('大学　大学 AI ai ＡＩ'), ['大学', 'ai']);
  assert.deepEqual(tokenizeQuery(''), []);
  assert.deepEqual(tokenizeQuery(null), []);
  const words = (n) => Array.from({ length: n }, (_, i) => `語${i}`).join(' ');
  assert.equal(tokenizeQuery(words(16)).length, 16);
  assert.throws(() => tokenizeQuery(words(17)), /16語/);
  assert.throws(() => tokenizeQuery('あ'.repeat(513)), /512文字/);
  assert.equal(tokenizeQuery('あ'.repeat(512)).length, 1);
  // 同じ語の反復は上限の語数に数えない
  assert.equal(tokenizeQuery('大学 '.repeat(100)).length, 1);
  for (const name of ['search_meetings', 'list_action_items', 'get_regulatory_updates']) {
    const started = performance.now();
    const res = await call(name, { query: Array.from({ length: 20000 }, (_, i) => `${i % 97}`).join(' ') });
    assert.equal(res.isError, true, name);
    assert.match(res.text, /512文字/, name);
    assert.ok(performance.now() - started < 1000, name);
  }
});

test('外部の呼び出しは件数の上限を外せないが、リソースは全件を返す', async () => {
  const total = (await call('list_action_items', {})).data.totalMatched;
  assert.ok(total > 60);
  for (const args of [{ all: true }, { limit: 0 }, { limit: '0' }, { limit: -5 }, { limit: 1e9 }, { all: true, limit: 0 }, { limit: null }]) {
    const { data } = await call('list_action_items', args);
    assert.ok(data.returned <= 60, JSON.stringify(args));
    assert.ok(data.returned >= 1, JSON.stringify(args));
    assert.equal(data.truncated, true);
  }
  assert.equal((await call('list_action_items', { limit: 60 })).data.returned, 60);
  assert.equal((await call('list_action_items', { limit: '10' })).data.returned, 10);
  const res = await handleMcpJsonRpc({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: 'aramashi://actions' } }, store);
  assert.equal(JSON.parse(res.result.contents[0].text).returned, total);
});

test('計測のクライアント名は製品名の形だけを残す', async () => {
  const points = [];
  const env = { MCP_ANALYTICS: { writeDataPoint: (p) => points.push(p) }, ASSETS: { fetch: async () => new Response('', { status: 404 }) } };
  const label = async (name, ua = 'Go-http-client/2.0') => {
    points.length = 0;
    await worker.fetch(new Request('https://aramashi.app/mcp', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': ua },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name, version: '1' } } }),
    }), env);
    return points[0].blobs[3];
  };
  for (const ok of ['claude-ai', 'Claude Code', 'cursor-vscode', 'mcp-remote (via @x/y 1.0)'.replace('@x/y ', ''), '社内エージェント', 'a.b_c+d/1.2']) {
    assert.equal(await label(ok), ok);
  }
  for (const bad of ['taro@example.jp', 'https://attacker.example/', '<script>', 'a=b&token=c', '"; DROP']) {
    assert.equal(await label(bad), 'other', bad);
  }
  assert.equal(await label('', 'taro@example.jp'), 'other');
  assert.equal(await label(''), 'Go-http-client/2.0');
  assert.equal(await label('', ''), '');
});

test('ご意見は24時間の総量で止まり、通知メールはそれより先に止まる', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(read('workers/feedback-intake/schema.sql'));
  const emails = [];
  const env = {
    TURNSTILE_HOSTNAME: 'aramashi.app', TURNSTILE_SECRET_KEY: 'test-only',
    FEEDBACK_NOTIFY_EMAIL: { send: async (m) => { emails.push(m); } },
    FEEDBACK_DB: {
      prepare: (sql) => ({ bind: (...v) => ({
        run: () => ({ meta: db.prepare(sql).run(...v) }),
        first: (col) => { const row = db.prepare(sql).get(...v) ?? null; return row && col ? row[col] : row; },
      }) }),
      batch: (qs) => qs.map((q) => q.run()),
    },
  };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ success: true, hostname: 'aramashi.app', action: 'feedback' }));
  let n = 0;
  const post = async () => {
    const tasks = [];
    const res = await intake.fetch(new Request('https://intake.internal/api/feedback', {
      method: 'POST', body: JSON.stringify({ message: `投稿${n++}`, turnstileToken: 'x' }),
    }), env, { waitUntil: (p) => tasks.push(p) });
    await Promise.all(tasks);
    return res.status;
  };
  const fill = (count, at) => {
    const q = db.prepare("INSERT INTO feedback (id, created_at, message, notification_status) VALUES (?, ?, 'x', 'disabled')");
    for (let i = 0; i < count; i++) q.run(`f${n++}`, at);
  };
  const rows = () => db.prepare('SELECT count(*) c FROM feedback').get().c;
  const recent = new Date(Date.now() - 3600e3).toISOString();
  fill(1000, new Date(Date.now() - 25 * 3600e3).toISOString()); // 24時間より前は数えない
  assert.equal(await post(), 204);
  assert.equal(emails.length, 1);
  fill(48, recent);
  assert.equal(await post(), 204); // 直近50件目
  assert.equal(emails.length, 2);
  assert.equal(await post(), 204); // 51件目は保存だけ
  assert.equal(emails.length, 2);
  assert.equal(db.prepare("SELECT count(*) c FROM feedback WHERE notification_status = 'disabled' AND message LIKE '投稿%'").get().c, 1);
  fill(448, recent);
  assert.equal(await post(), 204); // 500件目
  const before = rows();
  assert.equal(await post(), 503);
  assert.equal(rows(), before);
  assert.equal(emails.length, 2);
});

test('開発サーバーはこの端末だけで待ち受け、Host の検査を外さない', async () => {
  const src = read('astro.config.mjs');
  assert.doesNotMatch(src, /allowedHosts/);
  const { default: config } = await import('../astro.config.mjs');
  assert.equal(config.server.host, '127.0.0.1');
  assert.equal(config.server.port, 4321);
});

test('全ページの CSP に base-uri と object-src があり、既存の許可を保つ', () => {
  const csp = read('public/_headers').match(/^\/\*\n(?: {2}.*\n)*? {2}Content-Security-Policy: (.*)$/m)[1];
  const map = Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v.join(' ')]));
  assert.equal(map['base-uri'], "'self'");
  assert.equal(map['object-src'], "'none'");
  assert.match(map['script-src'], /'self' 'unsafe-inline' https:\/\/challenges\.cloudflare\.com https:\/\/static\.cloudflareinsights\.com/);
  assert.match(map['frame-src'], /'self' https:\/\/challenges\.cloudflare\.com/);
});

test('端末に残った設定が JSON の null・配列・文字列でも、空の設定として扱う', async () => {
  const { parsePrefs } = await import('../src/lib/prefs.ts');
  for (const raw of ['null', '[]', '"x"', '5', 'true', '{', '', null, undefined]) {
    assert.deepEqual(parsePrefs(raw), {}, String(raw));
  }
  assert.deepEqual(parsePrefs('{"theme":"dark","skipLp":true}'), { theme: 'dark', skipLp: true });
  // 読み込んだ値をそのまま返していた2か所は、この関数を通す
  for (const file of ['src/lib/baseShell.ts', 'src/pages/index.astro']) {
    const src = read(file);
    assert.doesNotMatch(src, /return JSON\.parse\(raw \|\| '\{\}'\)/, file);
    assert.match(src, /parsePrefs\(raw\)/, file);
  }
});
