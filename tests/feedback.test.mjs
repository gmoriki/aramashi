import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../worker.mjs';

const origin = 'https://aramashi.app';
const body = JSON.stringify({
  tags: ['like', 'request'], message: '架空の投稿', name: 'テスト太郎', organization: 'テスト大学',
  email: 'test@example.org', turnstileToken: 'token',
});
const intake = { fetch: async () => new Response(null, { status: 204 }) };

function post({ url = origin, method = 'POST', headers, payload = body } = {}, env = {}) {
  return worker.fetch(new Request(url + '/api/feedback', {
    method, body: method === 'POST' ? payload : undefined,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
  }), env);
}

test('feedback requires POST and exact same-site Origin, independent of MCP/CORS', async () => {
  for (const method of ['GET', 'OPTIONS', 'PUT']) {
    const response = await post({ method });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('Allow'), 'POST');
    assert.equal(response.headers.has('Access-Control-Allow-Origin'), false);
  }
  for (const value of ['', 'null', origin + '/', origin + '.example.org', 'https://evil.example', 'http://localhost:8787']) {
    assert.equal((await post({ headers: { Origin: value } })).status, 403);
  }
  const missing = new Request(origin + '/api/feedback', { method: 'POST', body });
  assert.equal((await worker.fetch(missing, {})).status, 403);
  for (const url of ['http://localhost:8787', 'http://127.0.0.1:4321', 'https://evil.example']) {
    const result = await post({ url, headers: { Origin: url } }, { FEEDBACK_INTAKE: intake });
    assert.equal(result.status, url.startsWith('http:') ? 200 : 403);
  }
});

test('feedback validates media type, JSON, advertised and actual byte size before forwarding', async () => {
  for (const type of ['text/plain', 'application/jsonp', 'application/json; charset=shift_jis', '']) {
    assert.equal((await post({ headers: { 'Content-Type': type } })).status, 415);
  }
  assert.equal((await post({ payload: '{' })).status, 400);
  assert.equal((await post({ headers: { 'Content-Length': '99999' } })).status, 413);
  assert.equal((await post({ payload: JSON.stringify('あ'.repeat(4096)) })).status, 413);
});

test('feedback returns a private 503 JSON response for unavailable bindings', async () => {
  for (const service of [undefined, { fetch() { throw new Error('internal'); } }, { fetch: () => new Response(body, { status: 500 }) }]) {
    const response = await post({}, { FEEDBACK_INTAKE: service });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /info@gmoriki\.com/);
    assert.match(response.headers.get('Cache-Control'), /no-store/);
    assert.equal(response.headers.has('Access-Control-Allow-Origin'), false);
  }
});

test('public and authenticated preview forward only JSON and strip upstream headers and content', async () => {
  const requests = [];
  const env = {
    FEEDBACK_INTAKE: { fetch(request) {
      requests.push(request);
      return new Response('private', { headers: { 'Access-Control-Allow-Origin': '*', 'Set-Cookie': 'private' } });
    } },
  };
  const headers = {
    'Content-Type': 'Application/JSON; charset=UTF-8', Cookie: 'other=test',
    'CF-Connecting-IP': '192.0.2.1', Referer: origin + '/?q=private',
  };
  const pub = await post({ headers }, env);
  env.PREVIEW_BASIC_AUTH = 'demo:test';
  assert.equal((await post({}, env)).status, 401);
  assert.equal((await post({ headers: { Authorization: 'Basic ' + btoa('incorrect') } }, env)).status, 401);
  const preview = await post({ headers: { ...headers, Authorization: 'Basic ' + btoa('demo:test') } }, env);
  for (const result of [pub, preview]) {
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { ok: true });
    assert.equal(result.headers.has('Access-Control-Allow-Origin'), false);
    assert.equal(result.headers.has('Set-Cookie'), false);
  }
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.method, 'POST');
    assert.equal(request.url, 'https://intake.internal/api/feedback');
    assert.deepEqual([...request.headers], [['content-type', 'application/json']]);
    assert.equal(await request.text(), body);
  }
});

test('public endpoint forwards an empty tag list and does not echo rejected fields', async () => {
  const payload = JSON.stringify({ tags: [], message: '本文だけ', turnstileToken: 'token' });
  let received;
  const response = await post({ payload }, { FEEDBACK_INTAKE: { fetch: async request => {
    received = await request.text();
    return new Response(null, { status: 204 });
  } } });
  assert.equal(response.status, 200);
  assert.equal(received, payload);

  const rejected = await post({}, { FEEDBACK_INTAKE: { fetch: () => new Response(body, { status: 400 }) } });
  assert.equal(rejected.status, 400);
  assert.deepEqual(await rejected.json(), { error: '内容の長さ、タグ、お名前・ご所属・メールアドレスの入力をご確認ください。' });
});
