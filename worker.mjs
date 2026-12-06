/**
 * aramashi.app Cloudflare Workers エントリポイント
 *
 * - Worker Secret `PREVIEW_BASIC_AUTH`（形式: `user:pass`）が設定されている間だけ、
 *   全ルートへ非公開ガード + `X-Robots-Tag: noindex, nofollow, noarchive` を適用する。
 * - ブラウザ（PC・スマホ iOS Safari 等）は 1Password 自動入力対応の HTML ログインフォーム＋
 *   30日間有効の HMAC-SHA256 署名済み Cookie（`__Host-aramashi_auth`）で認証でき、
 *   CI / MCP 等のクライアントは従来の `Authorization: Basic` でもそのまま認証できる。
 * - `wrangler secret delete PREVIEW_BASIC_AUTH` でシークレットを削除すると、
 *   コード変更なしで一般公開モードへ戻る。
 */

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
  if (typeof raw !== 'string') return '/';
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

function isCorsDataEndpoint(pathname) {
  return (
    pathname.startsWith('/api/v1/') ||
    pathname.startsWith('/md/') ||
    pathname === '/llms.txt' ||
    pathname === '/llms-full.txt' ||
    pathname === '/feed.xml'
  );
}

function ensureUtf8ContentType(pathname, headers) {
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

function applyPublicHeaders(pathname, headers) {
  ensureUtf8ContentType(pathname, headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'SAMEORIGIN');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (pathname.startsWith('/_astro/')) {
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  } else if (isCorsDataEndpoint(pathname)) {
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    headers.set('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
  } else if (pathname === '/sitemap.xml') {
    headers.set('Cache-Control', 'public, max-age=3600');
  } else if (
    pathname === '/favicon.svg' ||
    pathname === '/og.png' ||
    pathname === '/apple-touch-icon.png' ||
    pathname === '/manifest.webmanifest'
  ) {
    headers.set('Cache-Control', 'public, max-age=604800');
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const expectedCreds = typeof env?.PREVIEW_BASIC_AUTH === 'string' ? env.PREVIEW_BASIC_AUTH.trim() : '';

    // 一般公開モード（シークレット未設定時）
    if (!expectedCreds) {
      if (pathname === '/console' || pathname === '/console/') {
        return Response.redirect(`${url.origin}/timeline/${url.search}`, 301);
      }
      if (request.method === 'OPTIONS' && isCorsDataEndpoint(pathname)) {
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
      const pubRes = await env.ASSETS.fetch(request);
      const pubHeaders = new Headers(pubRes.headers);
      applyPublicHeaders(pathname, pubHeaders);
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

    if (pathname === '/console' || pathname === '/console/') {
      return new Response(null, {
        status: 301,
        headers: {
          Location: `/timeline/${url.search}`,
          ...BASE_PRIVATE_HEADERS,
        },
      });
    }

    const assetRes = await env.ASSETS.fetch(request);
    const headers = new Headers(assetRes.headers);
    ensureUtf8ContentType(pathname, headers);
    headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    if (pathname.startsWith('/_astro/')) {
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
