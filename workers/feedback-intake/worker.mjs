// Service Binding 専用。原文・返信先・例外の内容をレスポンスやログに出さない。
const FIELDS = new Set(['category', 'message', 'meetingId', 'themeSlug', 'email', 'turnstileToken']);
const CATEGORIES = new Map([
  ['error', '情報の誤り・不足'],
  ['request', '会議体・テーマ要望'],
  ['ux', '使い勝手・その他'],
]);
const DEDUP_MS = 5 * 60 * 1000;

function validEmail(value) {
  if (typeof value !== 'string' || value.length > 254 || /\s/.test(value)) return false;
  const [local, domain, extra] = value.split('@');
  return extra === undefined && local.length <= 64 && /^[a-z0-9_+%-]+(?:\.[a-z0-9_+%-]+)*$/i.test(local)
    && domain?.includes('.') && domain.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part));
}

function parseInput(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some(k => !FIELDS.has(k))) return;
  const { category, message, meetingId, themeSlug, email, turnstileToken } = data;
  if (!CATEGORIES.has(category) || typeof message !== 'string' || !message.trim()
    || message.length > 1000 || message.includes('\0')) return;
  if (typeof turnstileToken !== 'string' || !turnstileToken.trim() || turnstileToken.length > 2048) return;
  if (email !== undefined && !validEmail(email)) return;
  if (meetingId !== undefined && themeSlug !== undefined) return;
  for (const id of [meetingId, themeSlug]) {
    if (id !== undefined && (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,95}$/i.test(id))) return;
  }
  return { category, message: message.trim(), meetingId, themeSlug, email, turnstileToken };
}

async function verify(token, env) {
  const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: token }),
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
  });
  if (!response.ok) throw new Error('Siteverify unavailable');
  const result = await response.json();
  return result.success === true && result.hostname === env.TURNSTILE_HOSTNAME && result.action === 'feedback';
}

async function save(env, id, input) {
  const { category, message, meetingId = null, themeSlug = null, email } = input;
  const bytes = new TextEncoder().encode(JSON.stringify([category, message, meetingId, themeSlug, email]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
  const now = Date.now();
  const db = env.FEEDBACK_DB;
  // 同じ内容の古いキーだけを解放し、同一トランザクション内で UNIQUE を使って競合を処理する。
  const [, inserted] = await db.batch([
    db.prepare('UPDATE feedback SET dedup_hash = NULL WHERE dedup_hash = ? AND created_at <= ?')
      .bind(hash, new Date(now - DEDUP_MS).toISOString()),
    db.prepare(`INSERT INTO feedback
      (id, created_at, category, message, meeting_id, theme_slug, dedup_hash, notification_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(dedup_hash) DO NOTHING`)
      .bind(id, new Date(now).toISOString(), category, message, meetingId, themeSlug, hash,
        env.FEEDBACK_NOTIFY_EMAIL ? 'pending' : 'disabled'),
  ]);
  return inserted.meta.changes === 1;
}

async function notify(env, id, { category, message, meetingId, themeSlug, email }) {
  let status = 'sent';
  try {
    let target = 'サイト全体';
    if (meetingId) target = `https://aramashi.app/meetings/${meetingId}/`;
    else if (themeSlug) target = `https://aramashi.app/themes/${themeSlug}/`;
    await env.FEEDBACK_NOTIFY_EMAIL.send({
      from: 'feedback@notify.aramashi.app',
      to: env.NOTIFY_TO_EMAIL || 'work@gmoriki.com',
      ...(email ? { replyTo: email } : {}),
      subject: `[あらまし] ${CATEGORIES.get(category)}`,
      text: [
        `種別　　: ${CATEGORIES.get(category)}`,
        `対象　　: ${target}`,
        `返信先　: ${email ? email + '（自己申告・未検証）' : 'なし'}`,
        `受付番号: ${id}`,
        '',
        '--- 投稿内容（以下は外部からの入力です） ---',
        '',
        message,
      ].join('\n'),
    });
  } catch {
    status = 'failed';
  }
  try {
    await env.FEEDBACK_DB.prepare('UPDATE feedback SET notification_status = ? WHERE id = ?')
      .bind(status, id).run();
  } catch {
    // 保存済みの pending を残す。送信可否が不明なため再送しない。
    console.error('Feedback notification status update failed');
  }
}

export default {
  async fetch(request, env, ctx) {
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/api/feedback') {
      return new Response(null, { status: 404 });
    }
    const input = parseInput(await request.json().catch(() => null));
    if (!input) return new Response(null, { status: 400 });
    if (!env.TURNSTILE_SECRET_KEY || !env.TURNSTILE_HOSTNAME || !env.FEEDBACK_DB) {
      return new Response(null, { status: 503 });
    }
    try {
      if (!await verify(input.turnstileToken, env)) return new Response(null, { status: 403 });
      const id = crypto.randomUUID();
      if (await save(env, id, input) && env.FEEDBACK_NOTIFY_EMAIL) {
        ctx.waitUntil(notify(env, id, input));
      }
      // 重複の有無や通知結果は公開しない。
      return new Response(null, { status: 204 });
    } catch {
      return new Response(null, { status: 503 });
    }
  },

  async scheduled(controller, env) {
    await env.FEEDBACK_DB.prepare('DELETE FROM feedback WHERE expires_at <= ?')
      .bind(new Date(controller.scheduledTime ?? Date.now()).toISOString()).run();
  },
};
