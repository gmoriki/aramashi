/**
 * aramashi.app Cloudflare Workers エントリポイント
 *
 * - リモート MCP サーバー（Streamable HTTP: `/mcp`）を提供し、
 *   Cloudflare Workers Static Assets（`/api/v1/*`, `/md/*`）のみを参照して応答する（外部・官公庁への通信ゼロ）。
 * - AI エージェント向けの Content Negotiation（`Accept: text/markdown` / `.md` ショートカット）に対応。
 * - Worker Secret `PREVIEW_BASIC_AUTH`（形式: `user:pass`）が設定されている間だけ、
 *   全ルートへ非公開ガード + `X-Robots-Tag: noindex, nofollow, noarchive` を適用する。
 * - ブラウザ（PC・スマホ iOS Safari 等）は 1Password 自動入力対応の HTML ログインフォーム＋
 *   30日間有効の HMAC-SHA256 署名済み Cookie（`__Host-aramashi_auth`）で認証でき、
 *   CI / MCP 等のクライアントは従来の `Authorization: Basic` でもそのまま認証できる。
 * - `wrangler secret delete PREVIEW_BASIC_AUTH` でシークレットを削除すると、
 *   コード変更なしで一般公開モードへ戻る。
 */

import {
  AramashiEngine,
  FALLBACK_ATTRIBUTION,
  handleMcpJsonRpc,
  MODERN_PROTOCOL,
  requestProtocol,
  SERVER_INFO,
  SUPPORTED_PROTOCOLS,
  TOOL_DEFINITIONS,
} from './mcp/engine.mjs';

const COOKIE_NAME = '__Host-aramashi_auth';
const SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 30; // 30 days
const LOGIN_PATH = '/__auth/login';
const LOGOUT_PATH = '/__auth/logout';

const BASE_PRIVATE_HEADERS = {
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'Cache-Control': 'private, no-store',
};

async function sha256Bytes(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return new Uint8Array(digest);
}

async function timingSafeEqualText(a, b) {
  const [ha, hb] = await Promise.all([sha256Bytes(a), sha256Bytes(b)]);
  let diff = 0;
  for (let i = 0; i < ha.length; i += 1) {
    diff |= ha[i] ^ hb[i];
  }
  return diff === 0;
}

function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function importHmacKey(secret) {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(`aramashi-session-v1:${secret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

async function signSessionToken(secret, expSec) {
  const payload = String(expSec);
  const key = await importHmacKey(secret);
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return `${payload}.${toBase64Url(new Uint8Array(sigBuf))}`;
}

async function verifySessionToken(secret, token) {
  if (!token || typeof token !== 'string') return false;
  const dot = token.indexOf('.');
  if (dot <= 0) return false;
  const expStr = token.slice(0, dot);
  if (!/^\d+$/.test(expStr)) return false;
  const expSec = Number(expStr);
  if (!Number.isFinite(expSec) || expSec < Math.floor(Date.now() / 1000)) {
    return false;
  }
  const expected = await signSessionToken(secret, expSec);
  return timingSafeEqualText(token, expected);
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

async function hasValidBasicAuth(request, expectedCreds) {
  const authHeader = request.headers.get('Authorization') || '';
  const match = authHeader.match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
  if (!match) return false;
  let decoded = '';
  try {
    decoded = atob(match[1]);
  } catch {
    return false;
  }
  return timingSafeEqualText(decoded, expectedCreds);
}

function sanitizeNextPath(raw) {
  if (typeof raw !== 'string' || /[\\\x00-\x1f\x7f-\x9f]/.test(raw)) return '/';
  const s = raw.trim();
  if (!s.startsWith('/') || s.startsWith('//') || s.startsWith(LOGIN_PATH) || s.startsWith(LOGOUT_PATH)) {
    return '/';
  }
  return s;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wantsHtmlLogin(request, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false;
  if (
    pathname.startsWith('/api/') ||
    pathname.startsWith('/md/') ||
    pathname === '/llms.txt' ||
    pathname === '/llms-full.txt' ||
    pathname === '/feed.xml' ||
    pathname === '/sitemap.xml' ||
    pathname === '/robots.txt' ||
    pathname === '/manifest.webmanifest' ||
    pathname.endsWith('.png') ||
    pathname.endsWith('.svg') ||
    pathname.endsWith('.json') ||
    pathname.endsWith('.js') ||
    pathname.endsWith('.css')
  ) {
    return false;
  }
  const accept = (request.headers.get('Accept') || '').toLowerCase();
  return accept.includes('text/html');
}

function renderLoginHtml(nextPath, errorMessage = '') {
  const safeNext = escapeHtml(sanitizeNextPath(nextPath));
  const errHtml = errorMessage
    ? `<p class="err" role="alert">${escapeHtml(errorMessage)}</p>`
    : '';
  return `<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow, noarchive" />
  <title>あらまし — プレビュー認証</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #fcfcfa;
      --surface: #f2f5f1;
      --ink-1: #171b18;
      --ink-2: #455249;
      --line: #d5dfd8;
      --brand: #165940;
      --brand-hover: #114732;
      --err: #b42318;
      --err-bg: #fef3f2;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0d1210;
        --surface: #141b17;
        --ink-1: #f1f4f2;
        --ink-2: #b6c2ba;
        --line: #283830;
        --brand: #5cc498;
        --brand-hover: #79d4ad;
        --err: #fda29b;
        --err-bg: rgba(180, 35, 24, 0.18);
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100svh;
      display: grid;
      place-items: center;
      padding: 24px 16px;
      background: var(--bg);
      color: var(--ink-1);
      font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Noto Sans JP", sans-serif;
    }
    main {
      width: 100%;
      max-width: 360px;
      padding: 28px 24px;
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: 8px;
    }
    h1 {
      margin: 0 0 6px;
      font-size: 18px;
      font-weight: 700;
      letter-spacing: -0.01em;
    }
    p.lead {
      margin: 0 0 20px;
      font-size: 13.5px;
      line-height: 1.6;
      color: var(--ink-2);
    }
    .err {
      margin: 0 0 16px;
      padding: 10px 12px;
      border-radius: 6px;
      background: var(--err-bg);
      color: var(--err);
      font-size: 13px;
      line-height: 1.5;
    }
    label {
      display: block;
      margin: 0 0 6px;
      font-size: 13px;
      font-weight: 600;
      color: var(--ink-2);
    }
    input[type="text"],
    input[type="password"] {
      width: 100%;
      margin: 0 0 14px;
      padding: 11px 12px;
      font-size: 16px;
      color: var(--ink-1);
      background: var(--bg);
      border: 1px solid var(--line);
      border-radius: 6px;
      outline: none;
    }
    input:focus {
      border-color: var(--brand);
    }
    button {
      width: 100%;
      margin-top: 6px;
      padding: 12px 16px;
      font-size: 15px;
      font-weight: 600;
      color: #ffffff;
      background: var(--brand);
      border: none;
      border-radius: 6px;
      cursor: pointer;
    }
    @media (prefers-color-scheme: dark) {
      button { color: #0d1210; }
    }
    button:hover { background: var(--brand-hover); }
  </style>
</head>
<body>
  <main>
    <h1>あらまし</h1>
    <p class="lead">非公開プレビュー中です。1Password の認証情報でサインインしてください（30日間保持されます）。</p>
    ${errHtml}
    <form method="POST" action="${LOGIN_PATH}">
      <input type="hidden" name="next" value="${safeNext}" />
      <label for="username">ユーザー名</label>
      <input id="username" name="username" type="text" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required autofocus />
      <label for="password">パスワード</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required />
      <button type="submit">サインイン</button>
    </form>
  </main>
</body>
</html>`;
}

function unauthorizedApiResponse() {
  return new Response('Authentication required.\n', {
    status: 401,
    headers: {
      'WWW-Authenticate': 'Basic realm="aramashi"',
      'Content-Type': 'text/plain; charset=utf-8',
      ...BASE_PRIVATE_HEADERS,
    },
  });
}

function unauthorizedLoginHtmlResponse(nextPath, errorMessage = '') {
  return new Response(renderLoginHtml(nextPath, errorMessage), {
    status: 401,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      ...BASE_PRIVATE_HEADERS,
    },
  });
}

const MCP_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, Mcp-Session-Id, MCP-Protocol-Version, Mcp-Method, Mcp-Name',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id, MCP-Protocol-Version',
  'Access-Control-Max-Age': '86400',
};

let cachedAssetsEngine = null;
let cachedAssetsOrigin = '';

function getAssetsEngine(env, origin) {
  if (cachedAssetsEngine && cachedAssetsOrigin === origin) {
    return cachedAssetsEngine;
  }

  const fetchAssetJson = async (assetPath) => {
    const res = await env.ASSETS.fetch(new Request(`${origin}${assetPath}`, { method: 'GET' }));
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} loading asset ${assetPath}`);
    }
    return res.json();
  };

  const fetchAssetText = async (assetPath) => {
    const res = await env.ASSETS.fetch(new Request(`${origin}${assetPath}`, { method: 'GET' }));
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} loading asset ${assetPath}`);
    }
    return res.text();
  };

  const loader = {
    async loadBundle() {
      const [index, themes, councils, meetings, actions] = await Promise.all([
        fetchAssetJson('/api/v1/index.json'),
        fetchAssetJson('/api/v1/themes.json'),
        fetchAssetJson('/api/v1/councils.json'),
        fetchAssetJson('/api/v1/meetings.json'),
        fetchAssetJson('/api/v1/actions.json'),
      ]);
      if (!index || !themes || !councils || !meetings || !actions) {
        throw new Error('Static API bundle is incomplete');
      }
      return {
        mode: 'remote-mcp',
        source: `${origin}/api/v1`,
        attribution: index.attribution || FALLBACK_ATTRIBUTION,
        site: index.site,
        generatedAt: index.generatedAt,
        collectedAt: index.collectedAt,
        stats: index.stats,
        themes: themes.themes || [],
        phases: themes.phases || [],
        departments: themes.departments || [],
        councilGroups: councils.councilGroups || [],
        councils: councils.councils || [],
        meetings: meetings.meetings || [],
        actions: actions.actions || [],
        hasInlineMeetingDetails: false,
      };
    },
    async loadMeetingDetail(cleanId) {
      return fetchAssetJson(`/api/v1/meetings/${cleanId}.json`);
    },
    async loadPageShard(name) {
      return fetchAssetJson('/api/v1/' + name);
    },
    async loadSearchExtra() {
      return fetchAssetJson('/api/v1/search-extra.json');
    },
    async loadRegulatory() {
      return fetchAssetJson('/api/v1/regulatory.json');
    },
    async loadMarkdown(safeRel) {
      return fetchAssetText(`/md/${safeRel}`);
    },
  };

  cachedAssetsEngine = new AramashiEngine({ loader, cacheTtlMs: 60 * 1000 });
  cachedAssetsOrigin = origin;
  return cachedAssetsEngine;
}

function isMcpEndpoint(pathname) {
  return pathname === '/mcp' || pathname === '/mcp/';
}

const MCP_MAX_BODY_BYTES = 64 * 1024; // 64 KiB
const MCP_MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MiB

function isAllowedMcpOrigin(originHeader) {
  if (!originHeader) return true;
  if (originHeader === 'null') return false;
  try {
    const parsed = new URL(originHeader);
    // パス・クエリ・末尾スラッシュ等を含む不正な Origin 値を拒否する
    if (parsed.origin !== originHeader) return false;
    if (parsed.protocol === 'https:') return true;
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function readBodyTextWithLimit(request, maxBytes) {
  if (!request.body || typeof request.body.getReader !== 'function') {
    const buf = await request.arrayBuffer();
    if (buf.byteLength > maxBytes) return { tooLarge: true, text: '' };
    return { tooLarge: false, text: new TextDecoder('utf-8').decode(buf) };
  }
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      total += chunk.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel('Payload Too Large');
        } catch {
          // ignore cancel errors
        }
        return { tooLarge: true, text: '' };
      }
      chunks.push(chunk);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore lock errors
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return { tooLarge: false, text: new TextDecoder('utf-8').decode(merged) };
}

// フォームは同一 Origin のみ。MCP や公開データの CORS 設定は適用しない。
const FEEDBACK_ORIGINS = new Set([
  'https://aramashi.app',
  'http://localhost:8787', 'http://127.0.0.1:8787',
  'http://localhost:4321', 'http://127.0.0.1:4321',
]);
const FEEDBACK_MAX_BYTES = 12 * 1024;

async function handleFeedback(request, env, url) {
  const respond = (status, error) => Response.json(error ? { error } : { ok: true }, {
    status,
    headers: { ...BASE_PRIVATE_HEADERS, ...(status === 405 ? { Allow: 'POST' } : {}) },
  });
  const unavailable = () => respond(503, '現在フォームを利用できません。info@gmoriki.com でも受け付けています。');
  if (request.method !== 'POST') return respond(405, 'POST で送信してください。');
  if (!FEEDBACK_ORIGINS.has(url.origin) || request.headers.get('Origin') !== url.origin) {
    return respond(403, 'あらましのフォームから送信してください。');
  }
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('Content-Type') || '')) {
    return respond(415, 'JSON 形式で送信してください。');
  }
  const oversized = () => respond(413, '送信できるデータ量を超えています。');
  if (Number(request.headers.get('Content-Length')) > FEEDBACK_MAX_BYTES) return oversized();
  let body;
  try {
    const read = await readBodyTextWithLimit(request, FEEDBACK_MAX_BYTES);
    if (read.tooLarge) return oversized();
    JSON.parse(read.text);
    body = read.text;
  } catch {
    return respond(400, '入力内容を読み取れませんでした。');
  }
  if (!env.FEEDBACK_INTAKE) return unavailable();
  try {
    // URL、認証ヘッダー、Cookie、参照元を引き継がない。応答にも原文や内部エラーを出さない。
    const result = await env.FEEDBACK_INTAKE.fetch(new Request('https://intake.internal/api/feedback', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
    }));
    if (result.ok) return respond(200);
    if (result.status === 400) return respond(400, '内容の長さ、タグ、お名前・ご所属・メールアドレスの入力をご確認ください。');
    if (result.status === 403) return respond(403, '不正送信防止の確認に失敗しました。もう一度お試しください。');
  } catch {
    // Service Binding の例外内容は記録しない。
  }
  return unavailable();
}

function sanitizeMetricLabel(raw, maxLen = 64) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\r\n\t\x00-\x1f\x7f]/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function classifyMcpResourceTarget(uri) {
  if (typeof uri !== 'string' || !uri) return 'resource:unknown';
  if (uri === 'aramashi://overview' || uri === 'aramashi://overview.json') return 'resource:overview';
  if (uri === 'aramashi://actions' || uri === 'aramashi://actions.json') return 'resource:actions';
  if (uri === 'aramashi://regulatory' || uri === 'aramashi://regulatory.json' || uri === 'aramashi://regulatory.md') {
    return 'resource:regulatory';
  }
  if (uri.startsWith('aramashi://themes/')) return 'resource:themes';
  if (uri.startsWith('aramashi://meetings/')) return 'resource:meetings';
  return 'resource:other';
}

function extractMcpClientLabel(request, body) {
  const protoHeader = (request.headers.get('MCP-Protocol-Version') || '').trim() || null;
  const clientInfoName = body?.method === 'initialize' ? body.params?.clientInfo?.name
    : requestProtocol(body, protoHeader) === MODERN_PROTOCOL
      ? body?.params?._meta?.['io.modelcontextprotocol/clientInfo']?.name : '';
  if (typeof clientInfoName === 'string' && clientInfoName.trim()) {
    return sanitizeMetricLabel(clientInfoName, 64);
  }
  const ua = request.headers.get('User-Agent') || '';
  const firstToken = ua.trim().split(/[\s(;]+/)[0] || '';
  return sanitizeMetricLabel(firstToken, 64);
}

/**
 * リモート MCP（/mcp）の集計メトリクスを Cloudflare Workers Analytics Engine へ記録する。
 * プライバシー保護のため、検索語やツール引数の中身・IPアドレス・認証情報は一切記録しない。
 */
function recordMcpAnalytics(env, request, info) {
  const dataset = env?.MCP_ANALYTICS;
  if (!dataset || typeof dataset.writeDataPoint !== 'function') return;
  try {
    const rpcMethod = sanitizeMetricLabel(info.rpcMethod || 'unknown', 64);
    const target = sanitizeMetricLabel(info.target || '', 64);
    const outcome = sanitizeMetricLabel(info.outcome || 'unknown', 32);
    const clientName = sanitizeMetricLabel(info.clientName || '', 64);
    const protocolVersion = sanitizeMetricLabel(info.protocolVersion || '', 32);
    const country = sanitizeMetricLabel(typeof request?.cf?.country === 'string' ? request.cf.country : '', 8);
    const indexKey = (target || rpcMethod || 'unknown').slice(0, 64);
    const durationMs = Number.isFinite(info.durationMs) ? Math.max(0, Math.round(info.durationMs)) : 0;
    const statusCode = Number.isFinite(info.statusCode) ? info.statusCode : 0;
    const responseBytes = Number.isFinite(info.responseBytes) ? Math.max(0, info.responseBytes) : 0;

    dataset.writeDataPoint({
      indexes: [indexKey],
      blobs: [rpcMethod, target, outcome, clientName, protocolVersion, country],
      doubles: [durationMs, statusCode, responseBytes],
    });
  } catch {
    // 計測失敗で MCP 応答を妨げない
  }
}

function mcpJsonError(status, code, message, extraHeaders) {
  return new Response(
    JSON.stringify({
      jsonrpc: '2.0',
      id: null,
      error: { code, message },
    }),
    {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        ...MCP_CORS_HEADERS,
        ...extraHeaders,
      },
    },
  );
}

const MCP_METHODS = new Set([
  'initialize', 'ping', 'server/discover', 'tools/list', 'tools/call', 'resources/list',
  'resources/templates/list', 'resources/read', 'notifications/initialized', 'notifications/cancelled',
  'notifications/progress', 'notifications/roots/list_changed',
]);

function headerMatches(value, expected) {
  // 必須ヘッダの欠落でも -32020 を返すとクライアントが旧方式へ戻れないため、欠落は許容する。
  if (value === null) return true;
  if (value.startsWith('=?base64?')) {
    if (!value.endsWith('?=')) return false;
    try {
      const bytes = Uint8Array.from(atob(value.slice(9, -2)), c => c.charCodeAt(0));
      value = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return false;
    }
  }
  return value === expected;
}

async function handleMcpHttpRequest(request, env, url, isPrivateMode) {
  const extraHeaders = isPrivateMode ? BASE_PRIVATE_HEADERS : { 'Cache-Control': 'no-store' };

  const startedAt = Date.now();
  const protocolHeader = request.headers.get('MCP-Protocol-Version') || null; // 空の値は未指定と同じ
  let body;
  function record(outcome, statusCode, responseBytes) {
    const rpcMethod = !body?.method ? 'unknown' : MCP_METHODS.has(body.method) ? body.method : 'other';
    let target = '';
    if (rpcMethod === 'tools/call') {
      const name = body.params?.name;
      target = TOOL_DEFINITIONS.some(t => t.name === name) ? name : 'other';
    } else if (rpcMethod === 'resources/read') {
      target = classifyMcpResourceTarget(body.params?.uri);
    }
    const version = requestProtocol(body, protocolHeader);
    recordMcpAnalytics(env, request, {
      rpcMethod, target, outcome, statusCode, responseBytes,
      clientName: extractMcpClientLabel(request, body),
      protocolVersion: version == null ? '' : typeof version === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(version) ? version : 'other',
      durationMs: Date.now() - startedAt,
    });
  }
  async function reject(outcome, response) {
    record(outcome, response.status, (await response.clone().arrayBuffer()).byteLength);
    return response;
  }

  const originHeader = request.headers.get('Origin');
  if (!isAllowedMcpOrigin(originHeader)) {
    return reject('bad_origin', mcpJsonError(403, -32000, 'Forbidden: invalid Origin header', extraHeaders));
  }

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: { ...MCP_CORS_HEADERS, ...extraHeaders },
    });
  }

  if (request.method === 'DELETE') {
    return new Response(null, {
      status: 204,
      headers: { ...MCP_CORS_HEADERS, ...extraHeaders },
    });
  }

  if (request.method === 'GET') {
    const accept = (request.headers.get('Accept') || '').toLowerCase();
    // MCP Streamable HTTP: stateless server does not open GET SSE streams -> 405
    if (accept.includes('text/event-stream')) {
      return reject('method_not_allowed', new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          error: { code: -32000, message: 'Method Not Allowed: stateless MCP server supports POST JSON-RPC.' },
          id: null,
        }),
        {
          status: 405,
          headers: {
            Allow: 'POST, OPTIONS, DELETE',
            'Content-Type': 'application/json; charset=utf-8',
            ...MCP_CORS_HEADERS,
            ...extraHeaders,
          },
        },
      ));
    }
    if (accept.includes('text/html')) {
      return Response.redirect(`${url.origin}/about/#ai`, 302);
    }
    return new Response(
      JSON.stringify(
        {
          name: SERVER_INFO.name,
          version: SERVER_INFO.version,
          transport: 'streamable-http',
          endpoint: `${url.origin}/mcp`,
          protocolVersions: Array.from(SUPPORTED_PROTOCOLS),
          readOnly: true,
          tools: TOOL_DEFINITIONS.map((t) => ({ name: t.name, description: t.description })),
          docs: `${url.origin}/about/#ai`,
          llmsTxt: `${url.origin}/llms.txt`,
        },
        null,
        2,
      ),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          ...MCP_CORS_HEADERS,
          ...extraHeaders,
        },
      },
    );
  }

  if (request.method !== 'POST') {
    return reject('method_not_allowed', new Response('Method Not Allowed\n', {
      status: 405,
      headers: {
        Allow: 'POST, GET, DELETE, OPTIONS',
        'Content-Type': 'text/plain; charset=utf-8',
        ...MCP_CORS_HEADERS,
        ...extraHeaders,
      },
    }));
  }

  // MCP Streamable HTTP 境界検証: Content-Type (厳密メディアタイプ) / Content-Length
  const mediaType = (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    return reject('unsupported_media_type', mcpJsonError(415, -32600, 'Unsupported Media Type: Content-Type must be application/json', extraHeaders));
  }

  const contentLengthHeader = request.headers.get('Content-Length');
  const contentLength = contentLengthHeader !== null ? Number(contentLengthHeader) : NaN;
  if (Number.isFinite(contentLength) && contentLength > MCP_MAX_BODY_BYTES) {
    return reject('payload_too_large', mcpJsonError(413, -32600, `Payload Too Large: max ${MCP_MAX_BODY_BYTES} bytes`, extraHeaders));
  }

  let rawText;
  try {
    const readRes = await readBodyTextWithLimit(request, MCP_MAX_BODY_BYTES);
    if (readRes.tooLarge) {
      return reject('payload_too_large', mcpJsonError(413, -32600, `Payload Too Large: max ${MCP_MAX_BODY_BYTES} bytes`, extraHeaders));
    }
    rawText = readRes.text;
  } catch (err) {
    return reject('parse_error', mcpJsonError(400, -32700, `Parse error: ${err?.message || 'unable to read request body'}`, extraHeaders));
  }

  try {
    body = JSON.parse(rawText);
  } catch (err) {
    return reject('parse_error', mcpJsonError(400, -32700, `Parse error: ${err?.message || 'invalid JSON'}`, extraHeaders));
  }

  // 現行 MCP 仕様（2025-06-18以降）でバッチは非対応・処理増幅防止のため明示拒否
  if (Array.isArray(body)) {
    return reject('batch_rejected', mcpJsonError(400, -32600, 'Invalid Request: JSON-RPC batching is not supported', extraHeaders));
  }

  const method = body?.method;
  const metaVersion = body?.params?._meta?.['io.modelcontextprotocol/protocolVersion'];
  const modern = method !== 'initialize' && requestProtocol(body, protocolHeader) === MODERN_PROTOCOL;
  const versionMismatch = protocolHeader !== null && metaVersion != null && protocolHeader !== metaVersion;
  const name = method === 'tools/call' ? body.params?.name : method === 'resources/read' ? body.params?.uri : undefined;
  const mismatch = method !== 'initialize' && (versionMismatch || (modern && (
    !headerMatches(request.headers.get('Mcp-Method'), method) ||
    (name !== undefined && !headerMatches(request.headers.get('Mcp-Name'), name))
  )));
  const result = mismatch
    ? { jsonrpc: '2.0', id: body?.id ?? null, error: { code: -32020, message: 'Header mismatch' } }
    : await handleMcpJsonRpc(body, getAssetsEngine(env, url.origin), { protocolVersion: protocolHeader });

  if (result === null) {
    record('notification', 202, 0);
    return new Response(null, { status: 202, headers: { ...MCP_CORS_HEADERS, ...extraHeaders } });
  }
  const serialized = JSON.stringify(result);
  const responseBytes = new TextEncoder().encode(serialized).byteLength;
  if (responseBytes > MCP_MAX_RESPONSE_BYTES) {
    record('response_too_large', 500, responseBytes);
    return mcpJsonError(500, -32603, 'Response size limit exceeded', extraHeaders);
  }
  const code = result.error?.code;
  const badRequest = {
    '-32600': 'invalid_request', '-32020': 'header_mismatch', '-32021': 'invalid_request',
    '-32022': 'unsupported_protocol', '-32700': 'parse_error',
  }[code];
  const responseStatus = badRequest ? 400 : modern && code === -32601 ? 404 : 200;
  const outcome = badRequest || (responseStatus === 404 ? 'method_not_found'
    : result.error ? 'rpc_error' : result.result?.isError ? 'tool_error' : 'ok');
  record(outcome, responseStatus, responseBytes);
  return new Response(serialized, {
    status: responseStatus,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...MCP_CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function acceptQuality(acceptHeader, targetType) {
  if (!acceptHeader) return 0;
  let best = 0;
  for (const part of acceptHeader.split(',')) {
    const [rawType, ...params] = part.trim().toLowerCase().split(';');
    if (rawType.trim() !== targetType) continue;
    let q = 1;
    for (const p of params) {
      const m = p.trim().match(/^q=([0-9.]+)$/);
      if (m) {
        const parsed = Number(m[1]);
        if (Number.isFinite(parsed)) q = parsed;
      }
    }
    if (q > best) best = q;
  }
  return best;
}

function prefersMarkdown(request) {
  const accept = request.headers.get('Accept') || '';
  if (!accept.toLowerCase().includes('text/markdown')) return false;
  const mdQ = acceptQuality(accept, 'text/markdown');
  const htmlQ = acceptQuality(accept, 'text/html');
  return mdQ > 0 && mdQ >= htmlQ;
}

function resolveMarkdownAssetPath(pathname, byAcceptHeader) {
  const meetingMd = pathname.match(/^\/meetings\/([a-zA-Z0-9_-]+)\.md$/);
  if (meetingMd) return `/md/meetings/${meetingMd[1]}.md`;
  const themeMd = pathname.match(/^\/themes\/([a-z0-9-]+)\.md$/);
  if (themeMd) return `/md/themes/${themeMd[1]}.md`;

  if (!byAcceptHeader) return null;

  const meetingPage = pathname.match(/^\/meetings\/([a-zA-Z0-9_-]+)\/?$/);
  if (meetingPage) return `/md/meetings/${meetingPage[1]}.md`;
  const themePage = pathname.match(/^\/themes\/([a-z0-9-]+)\/?$/);
  if (themePage) return `/md/themes/${themePage[1]}.md`;
  if (pathname === '/regulatory' || pathname === '/regulatory/') return '/md/regulatory.md';
  if (
    pathname === '/' ||
    pathname === '/about' ||
    pathname === '/about/' ||
    pathname === '/timeline' ||
    pathname === '/timeline/' ||
    pathname === '/visuals' ||
    pathname === '/visuals/' ||
    pathname.startsWith('/visuals/') ||
    pathname === '/updates' ||
    pathname === '/updates/' ||
    pathname === '/themes' ||
    pathname === '/themes/'
  ) {
    return '/llms.txt';
  }
  return null;
}

async function tryServeMarkdownNegotiation(request, env, url, isPrivateMode) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const targetAsset = resolveMarkdownAssetPath(url.pathname, prefersMarkdown(request));
  if (!targetAsset) return null;

  const mdRes = await env.ASSETS.fetch(new Request(`${url.origin}${targetAsset}`, { method: request.method }));
  if (!mdRes.ok) return null;

  const headers = new Headers(mdRes.headers);
  headers.set('Content-Type', 'text/markdown; charset=utf-8');
  headers.set('Vary', 'Accept');
  headers.set('X-Content-Type-Options', 'nosniff');
  if (isPrivateMode) {
    headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    headers.set('Cache-Control', 'private, no-store');
  } else {
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
  }
  return new Response(mdRes.body, {
    status: mdRes.status,
    statusText: mdRes.statusText,
    headers,
  });
}

function isCorsDataEndpoint(pathname) {
  return (
    pathname.startsWith('/api/v1/') ||
    pathname.startsWith('/md/') ||
    pathname === '/llms.txt' ||
    pathname === '/llms-full.txt' ||
    pathname === '/feed.xml'
  );
}

function ensureUtf8ContentType(pathname, headers, status = 200) {
  if (status >= 400) return;
  const cur = (headers.get('Content-Type') || '').toLowerCase();
  if (pathname === '/llms.txt' || pathname === '/llms-full.txt' || (pathname.startsWith('/md/') && pathname.endsWith('.md'))) {
    if (!cur.includes('charset=')) {
      headers.set('Content-Type', 'text/plain; charset=utf-8');
    }
  } else if (pathname.startsWith('/api/v1/') && pathname.endsWith('.json')) {
    if (!cur.includes('charset=')) {
      headers.set('Content-Type', 'application/json; charset=utf-8');
    }
  } else if (pathname === '/feed.xml') {
    headers.set('Content-Type', 'application/atom+xml; charset=utf-8');
  } else if (pathname === '/sitemap.xml') {
    if (!cur.includes('charset=')) {
      headers.set('Content-Type', 'application/xml; charset=utf-8');
    }
  } else if (pathname === '/manifest.webmanifest') {
    headers.set('Content-Type', 'application/manifest+json; charset=utf-8');
  }
}

function apiNotFoundResponse(pathname, isPrivateMode) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    ...(isPrivateMode
      ? BASE_PRIVATE_HEADERS
      : {
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store',
        }),
  };
  return new Response(
    JSON.stringify({ error: 'Not Found', status: 404, path: pathname }),
    { status: 404, headers },
  );
}

function applyPublicHeaders(pathname, headers, status = 200) {
  ensureUtf8ContentType(pathname, headers, status);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'SAMEORIGIN');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (isCorsDataEndpoint(pathname)) {
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  }
  if (status >= 400) {
    headers.set('Cache-Control', 'no-store');
  } else if (pathname.startsWith('/_astro/') || pathname.startsWith('/fonts/')) {
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  } else if (isCorsDataEndpoint(pathname)) {
    headers.set('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
  } else if (pathname === '/sitemap.xml') {
    headers.set('Cache-Control', 'public, max-age=3600');
  } else if (
    pathname === '/favicon.svg' ||
    pathname === '/og.png' ||
    pathname === '/apple-touch-icon.png' ||
    pathname === '/manifest.webmanifest' ||
    pathname.endsWith('.svg')
  ) {
    headers.set('Cache-Control', 'public, max-age=604800');
  }
  const ct = (headers.get('Content-Type') || '').toLowerCase();
  if (ct.includes('text/html')) {
    headers.set('Vary', 'Accept');
    headers.set('Link', '</llms.txt>; rel="describedby"; type="text/markdown", </mcp>; rel="service"; title="Aramashi MCP"');
    if (status === 200 && !headers.has('Cache-Control')) {
      headers.set('Cache-Control', 'public, max-age=120, stale-while-revalidate=3600');
    }
  }
}

export async function triggerDailyUpdateWorkflow(env, fetchImpl = fetch) {
  const token = typeof env?.WORKFLOW_DISPATCH_TOKEN === 'string' ? env.WORKFLOW_DISPATCH_TOKEN.trim() : '';
  if (!token) {
    throw new Error('WORKFLOW_DISPATCH_TOKEN is not configured on Cloudflare Workers');
  }
  const repo = (typeof env?.GITHUB_REPO === 'string' && env.GITHUB_REPO.trim()) || 'gmoriki/aramashi';
  const workflow = (typeof env?.GITHUB_WORKFLOW === 'string' && env.GITHUB_WORKFLOW.trim()) || 'daily-update.yml';
  const ref = (typeof env?.GITHUB_REF === 'string' && env.GITHUB_REF.trim()) || 'main';
  const endpoint = `https://api.github.com/repos/${repo}/actions/workflows/${workflow}/dispatches`;
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'aramashi-worker-cron',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ref }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`GitHub workflow_dispatch failed (${res.status}): ${detail.slice(0, 300)}`);
  }
  return { ok: true, status: res.status, repo, workflow, ref };
}

export default {
  async scheduled(controller, env) {
    const result = await triggerDailyUpdateWorkflow(env);
    console.log(
      `[cron:${controller?.cron || 'manual'}] dispatched ${result.repo}/${result.workflow}@${result.ref} (${result.status})`,
    );
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const expectedCreds = typeof env?.PREVIEW_BASIC_AUTH === 'string' ? env.PREVIEW_BASIC_AUTH.trim() : '';

    // 一般公開モード（シークレット未設定時）
    if (!expectedCreds) {
      if (pathname === '/api/feedback') return handleFeedback(request, env, url);
      if (isMcpEndpoint(pathname)) {
        return handleMcpHttpRequest(request, env, url, false);
      }
      if (pathname === '/console' || pathname === '/console/') {
        return Response.redirect(`${url.origin}/timeline/${url.search}`, 301);
      }
      if (request.method === 'OPTIONS' && (isCorsDataEndpoint(pathname) || resolveMarkdownAssetPath(pathname, false))) {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Accept',
            'Access-Control-Max-Age': '86400',
          },
        });
      }
      const negotiatedMd = await tryServeMarkdownNegotiation(request, env, url, false);
      if (negotiatedMd) return negotiatedMd;

      const pubRes = await env.ASSETS.fetch(request);
      if (pubRes.status === 404 && pathname.startsWith('/api/v1/')) {
        return apiNotFoundResponse(pathname, false);
      }
      const pubHeaders = new Headers(pubRes.headers);
      applyPublicHeaders(pathname, pubHeaders, pubRes.status);
      return new Response(pubRes.body, {
        status: pubRes.status,
        statusText: pubRes.statusText,
        headers: pubHeaders,
      });
    }

    // ログアウト処理
    if (pathname === LOGOUT_PATH && request.method === 'POST') {
      return new Response(null, {
        status: 303,
        headers: {
          Location: '/',
          'Set-Cookie': `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
          ...BASE_PRIVATE_HEADERS,
        },
      });
    }

    // フォームログイン処理（PC・スマホ共通、1Password 自動入力対応）
    if (pathname === LOGIN_PATH && request.method === 'POST') {
      let formData;
      try {
        formData = await request.formData();
      } catch {
        return unauthorizedLoginHtmlResponse('/', '入力を読み取れませんでした。もう一度お試しください。');
      }
      const user = String(formData.get('username') || '').trim();
      const pass = String(formData.get('password') || '').trim();
      const nextPath = sanitizeNextPath(String(formData.get('next') || '/'));
      const candidate = `${user}:${pass}`;
      const ok = await timingSafeEqualText(candidate, expectedCreds);
      if (!ok) {
        return unauthorizedLoginHtmlResponse(nextPath, 'ユーザー名またはパスワードが一致しません。');
      }
      const expSec = Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_SEC;
      const token = await signSessionToken(expectedCreds, expSec);
      return new Response(null, {
        status: 303,
        headers: {
          Location: nextPath,
          'Set-Cookie': `${COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SEC}`,
          ...BASE_PRIVATE_HEADERS,
        },
      });
    }

    // Cookie セッションまたは Basic 認証の検証
    const cookies = parseCookies(request.headers.get('Cookie') || '');
    const cookieOk = await verifySessionToken(expectedCreds, cookies[COOKIE_NAME]);
    const basicOk = cookieOk || (await hasValidBasicAuth(request, expectedCreds));

    if (!basicOk) {
      const targetPath = pathname === '/console' || pathname === '/console/' ? '/timeline/' : pathname;
      const nextTarget = `${targetPath}${url.search}`;
      if (wantsHtmlLogin(request, pathname)) {
        return unauthorizedLoginHtmlResponse(nextTarget);
      }
      return unauthorizedApiResponse();
    }

    if (pathname === '/api/feedback') return handleFeedback(request, env, url);
    if (isMcpEndpoint(pathname)) {
      return handleMcpHttpRequest(request, env, url, true);
    }

    if (pathname === '/console' || pathname === '/console/') {
      return new Response(null, {
        status: 301,
        headers: {
          Location: `/timeline/${url.search}`,
          ...BASE_PRIVATE_HEADERS,
        },
      });
    }

    const negotiatedPrivateMd = await tryServeMarkdownNegotiation(request, env, url, true);
    if (negotiatedPrivateMd) return negotiatedPrivateMd;

    const assetRes = await env.ASSETS.fetch(request);
    if (assetRes.status === 404 && pathname.startsWith('/api/v1/')) {
      return apiNotFoundResponse(pathname, true);
    }
    const headers = new Headers(assetRes.headers);
    ensureUtf8ContentType(pathname, headers, assetRes.status);
    headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    if (assetRes.status < 400 && pathname.startsWith('/_astro/')) {
      headers.set('Cache-Control', 'private, max-age=31536000, immutable');
    } else {
      headers.set('Cache-Control', 'private, no-store');
    }

    return new Response(assetRes.body, {
      status: assetRes.status,
      statusText: assetRes.statusText,
      headers,
    });
  },
};
