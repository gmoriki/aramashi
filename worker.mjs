/**
 * aramashi.app Cloudflare Workers エントリポイント
 *
 * - Worker Secret `PREVIEW_BASIC_AUTH`（形式: `user:pass`）が設定されている間だけ、
 *   全ルートへ Basic 認証 + `X-Robots-Tag: noindex, nofollow, noarchive` を適用し、
 *   本人限定の非公開プレビューとして保護する。
 * - `wrangler secret delete PREVIEW_BASIC_AUTH` でシークレットを削除すると、
 *   コード変更なしでそのまま一般公開モードへ戻る。
 */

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

function unauthorizedResponse() {
  return new Response('Authentication required.\n', {
    status: 401,
    headers: {
      'WWW-Authenticate': 'Basic realm="aramashi (private preview)", charset="UTF-8"',
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
    },
  });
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
  }
}

export default {
  async fetch(request, env) {
    const expectedCreds = typeof env?.PREVIEW_BASIC_AUTH === 'string' ? env.PREVIEW_BASIC_AUTH.trim() : '';

    // 一般公開モード（シークレット未設定時）
    if (!expectedCreds) {
      return env.ASSETS.fetch(request);
    }

    // 非公開プレビューモード（Basic 認証を全パスへ強制）
    const authHeader = request.headers.get('Authorization') || '';
    const match = authHeader.match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
    if (!match) {
      return unauthorizedResponse();
    }

    let decoded = '';
    try {
      decoded = atob(match[1]);
    } catch {
      return unauthorizedResponse();
    }

    const ok = await timingSafeEqualText(decoded, expectedCreds);
    if (!ok) {
      return unauthorizedResponse();
    }

    const assetRes = await env.ASSETS.fetch(request);
    const headers = new Headers(assetRes.headers);
    const pathname = new URL(request.url).pathname;
    ensureUtf8ContentType(pathname, headers);
    headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    headers.set('Cache-Control', 'private, no-store');

    return new Response(assetRes.body, {
      status: assetRes.status,
      statusText: assetRes.statusText,
      headers,
    });
  },
};
