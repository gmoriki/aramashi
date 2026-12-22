// Service Binding 専用。投稿内容・連絡先・例外の詳細をレスポンスやログに出さない。
const FIELDS = new Set(['tags', 'message', 'name', 'organization', 'email', 'meetingId', 'themeSlug', 'turnstileToken']);
const TAGS = new Map([
  ['like', '#いいね'],
  ['request', '#会議・テーマ要望'],
  ['ux', '#使い勝手'],
  ['error', '#誤り・不足'],
  ['other', '#その他'],
]);
const DEDUP_MS = 5 * 60 * 1000;

function validEmail(value) {
  if (typeof value !== 'string' || value.length > 254 || /\s/.test(value)) return false;
  const [local, domain, extra] = value.split('@');
  return extra === undefined && local.length <= 64 && /^[a-z0-9_+%-]+(?:\.[a-z0-9_+%-]+)*$/i.test(local)
    && domain?.includes('.') && domain.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part));
}

function validProfileField(value, limit) {
  return value === undefined || (typeof value === 'string' && value.length <= limit
    && !/[\p{Cc}\u2028\u2029]/u.test(value));
}

function parseInput(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some(k => !FIELDS.has(k))) return;
  const { tags = [], message, name, organization, email, meetingId, themeSlug, turnstileToken } = data;
  if (!Array.isArray(tags) || !tags.every(tag => TAGS.has(tag))) return;
  if (!validProfileField(name, 80) || !validProfileField(organization, 120)) return;
  if (typeof message !== 'string' || !message.trim()
    || message.length > 1000 || message.includes('\0')) return;
  if (typeof turnstileToken !== 'string' || !turnstileToken.trim() || turnstileToken.length > 2048) return;
  if (email !== undefined && !validEmail(email)) return;
  if (meetingId !== undefined && themeSlug !== undefined) return;
  for (const id of [meetingId, themeSlug]) {
    if (id !== undefined && (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,95}$/i.test(id))) return;
  }
  return {
    // 表示順にそろえ、選択順・重複にかかわらず同じ投稿と判定する。
    tags: [...TAGS.keys()].filter(tag => tags.includes(tag)),
    message: message.trim(), name: name?.trim() || undefined, organization: organization?.trim() || undefined,
    email, meetingId, themeSlug, turnstileToken,
  };
}

async function verify(token, env) {
  const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: token }),
    signal: AbortSignal.timeout(5000),
    // Cloudflare Workers (workerd) は redirect: 'error' 未実装のため 'manual' で 3xx を非 2xx として拒否する。
    redirect: 'manual',
  });
  if (!response.ok) throw new Error('Siteverify unavailable');
  const result = await response.json();
  return result.success === true && result.hostname === env.TURNSTILE_HOSTNAME && result.action === 'feedback';
}

async function save(env, id, input, shouldNotify) {
  const { tags, message, meetingId = null, themeSlug = null, name, organization, email } = input;
  const bytes = new TextEncoder().encode(JSON.stringify([tags, message, meetingId, themeSlug, name, organization, email]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
  const now = Date.now();
  const db = env.FEEDBACK_DB;
  // 同じ内容の古いキーだけを解放し、同一トランザクション内で UNIQUE を使って競合を処理する。
  const [, inserted] = await db.batch([
    db.prepare('UPDATE feedback SET dedup_hash = NULL WHERE dedup_hash = ? AND created_at <= ?')
      .bind(hash, new Date(now - DEDUP_MS).toISOString()),
    db.prepare(`INSERT INTO feedback
      (id, created_at, tags, message, meeting_id, theme_slug, dedup_hash, notification_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(dedup_hash) DO NOTHING`)
      .bind(id, new Date(now).toISOString(), JSON.stringify(tags), message, meetingId, themeSlug, hash,
        shouldNotify ? 'pending' : 'disabled'),
  ]);
  return inserted.meta.changes === 1;
}

async function notify(env, id, { tags, message, meetingId, themeSlug, name, organization, email }) {
  let status = 'sent';
  try {
    const labels = tags.map(tag => TAGS.get(tag)).join(' ');
    let target = 'サイト全体';
    if (meetingId) target = `https://aramashi.app/meetings/${meetingId}/`;
    else if (themeSlug) target = `https://aramashi.app/themes/${themeSlug}/`;
    await env.FEEDBACK_NOTIFY_EMAIL.send({
      from: 'feedback@notify.aramashi.app',
      to: env.NOTIFY_TO_EMAIL || 'work@gmoriki.com',
      ...(email ? { replyTo: email } : {}),
      subject: `[あらまし] ${labels || 'ご意見'}`,
      text: [
        `タグ　　: ${labels || 'なし'}`,
        `対象　　: ${target}`,
        `お名前　: ${name || 'なし'}`,
        `ご所属　: ${organization || 'なし'}`,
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
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const count = await env.FEEDBACK_DB.prepare('SELECT COUNT(*) AS n FROM feedback WHERE created_at >= ?')
        .bind(since).first('n');
      if (!Number.isInteger(count) || count >= 500) return new Response(null, { status: 503 });
      const shouldNotify = count < 50 && Boolean(env.FEEDBACK_NOTIFY_EMAIL);
      const id = crypto.randomUUID();
      if (await save(env, id, input, shouldNotify) && shouldNotify) {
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
