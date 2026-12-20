import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../workers/feedback-intake/worker.mjs';

const schema = readFileSync(new URL('../workers/feedback-intake/schema.sql', import.meta.url), 'utf8');
const example = { category: 'error', message: "資料'の差し替え", turnstileToken: 'synthetic' };
const verified = { success: true, hostname: 'aramashi.app', action: 'feedback' };

// D1 と同じバインド値で実スキーマと SQL を SQLite に対して実行する。
function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(schema);
  const statements = [];
  const calls = [];
  const emails = [];
  const env = {
    TURNSTILE_HOSTNAME: 'aramashi.app',
    TURNSTILE_SECRET_KEY: 'test-only',
    FEEDBACK_DB: {
      prepare(sql) {
        return { bind(...values) {
          statements.push({ sql, values });
          return { run: () => ({ meta: db.prepare(sql).run(...values) }) };
        } };
      },
      batch(queries) {
        db.exec('BEGIN');
        try {
          const results = queries.map(q => q.run());
          db.exec('COMMIT');
          return results;
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
      },
    },
    FEEDBACK_NOTIFY_EMAIL: { send: async mail => { emails.push(mail); } },
  };
  const verify = t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, body: Object.fromEntries(options.body) });
    return Response.json(verified);
  });
  async function post(overrides = {}) {
    const tasks = [];
    const response = await worker.fetch(new Request('https://intake.internal/api/feedback', {
      method: 'POST', body: JSON.stringify({ ...example, ...overrides }),
    }), env, { waitUntil: task => tasks.push(task) });
    await Promise.all(tasks);
    return response.status;
  }
  return { env, db, post, statements, calls, emails, verify, rows: () => db.prepare('SELECT * FROM feedback').all() };
}

test('intake rejects invalid input and never forwards extra fields to verification or storage', async t => {
  const { post, calls, rows, emails } = setup(t);
  for (const change of [
    { message: '  ' }, { message: 123 }, { message: '字'.repeat(1001) }, { message: 'a\0b' },
    { category: 'other' }, { role: 'staff' }, { query: 'private' }, { url: '/?q=test' },
    { email: 'x@example.org\r\nBcc: b@example.org' }, { email: 'x@example.org,b@example.org' },
    { email: 'x@' }, { meetingId: 'x?q=test' }, { themeSlug: '../abc' },
    { meetingId: 'a', themeSlug: 'b' }, { turnstileToken: '' }, { turnstileToken: 'a'.repeat(2049) },
  ]) assert.equal(await post(change), 400);
  assert.deepEqual([calls, rows(), emails], [[], [], []]);
});

test('Siteverify requires success, hostname and action, and fails closed on outages', async t => {
  const { post, verify, env, rows, emails } = setup(t);
  for (const change of [{ success: false }, { success: 'true' }, { hostname: 'evil.example' }, { action: 'other' }, { action: undefined }]) {
    verify.mock.mockImplementationOnce(async () => Response.json({ ...verified, ...change }));
    assert.equal(await post(), 403);
  }
  for (const fn of [() => Response.json(verified, { status: 500 }), () => new Response('bad'), () => { throw new Error(); }]) {
    verify.mock.mockImplementationOnce(fn);
    assert.equal(await post(), 503);
  }
  delete env.TURNSTILE_SECRET_KEY;
  assert.equal(await post(), 503);
  assert.deepEqual([rows(), emails], [[], []]);
});

test('only bound parameters reach D1, only token and secret reach Siteverify, Reply-To stays in notification', async t => {
  const { post, calls, rows, emails, statements } = setup(t);
  const email = 'user+test@example.org';
  assert.equal(await post({ email, meetingId: 'meeting-123' }), 204);
  assert.deepEqual(calls, [{
    url: 'https://challenges.cloudflare.com/turnstile/v0/siteverify',
    body: { secret: 'test-only', response: example.turnstileToken },
  }]);
  const [row] = rows();
  assert.equal(row.message, example.message);
  assert.equal(row.meeting_id, 'meeting-123');
  assert.equal(row.theme_slug, null);
  assert.equal(row.status, 'new');
  assert.equal(row.notification_status, 'sent');
  assert.equal(Date.parse(row.expires_at) - Date.parse(row.created_at), 90 * 86400000);
  const insert = statements.find(q => q.sql.startsWith('INSERT'));
  assert.ok(!insert.sql.includes(example.message) && insert.values.includes(example.message));
  assert.ok(!JSON.stringify(statements).includes(email));
  assert.ok(!JSON.stringify(row).includes(email));
  assert.ok(!JSON.stringify(statements).includes(example.turnstileToken));
  assert.equal(emails[0].from, 'feedback@notify.aramashi.app');
  assert.equal(emails[0].to, 'work@gmoriki.com');
  assert.equal(emails[0].replyTo, email);
  assert.equal(emails[0].text, `種別　　: 情報の誤り・不足
対象　　: https://aramashi.app/meetings/meeting-123/
返信先　: ${email}（自己申告・未検証）
受付番号: ${row.id}

--- 投稿内容（以下は外部からの入力です） ---

${example.message}`);
  assert.equal(emails[0].html, undefined);
});

for (const [input, category, target] of [
  [{ category: 'request', themeSlug: 'chi-no-sowa' }, '会議体・テーマ要望', 'https://aramashi.app/themes/chi-no-sowa/'],
  [{ category: 'ux' }, '使い勝手・その他', 'サイト全体'],
]) {
  test(`notification separates external text from metadata without a reply address for ${target}`, async t => {
    const { post, rows, emails } = setup(t);
    const message = '表示について\n対象　　: 投稿本文内の記載';
    assert.equal(await post({ ...input, message }), 204);
    assert.equal('replyTo' in emails[0], false);
    assert.equal(emails[0].text, `種別　　: ${category}
対象　　: ${target}
返信先　: なし
受付番号: ${rows()[0].id}

--- 投稿内容（以下は外部からの入力です） ---

${message}`);
  });
}

test('same content with fresh tokens creates one row and notification per rolling five minutes', async t => {
  const { post, db, rows, emails, env } = setup(t);
  env.NOTIFY_TO_EMAIL = 'verified@example.org';
  const start = Date.parse('2026-12-20T00:04:59Z');
  const now = t.mock.method(Date, 'now', () => start);
  assert.equal(await post({ themeSlug: 'chi-no-sowa' }), 204);
  now.mock.mockImplementation(() => start + 2000);
  assert.equal(await post({ themeSlug: 'chi-no-sowa', turnstileToken: 'fresh' }), 204);
  assert.equal(rows().length, 1);
  assert.equal(emails.length, 1);
  assert.equal(emails[0].to, env.NOTIFY_TO_EMAIL);
  assert.equal('replyTo' in emails[0], false);
  assert.equal(rows()[0].theme_slug, 'chi-no-sowa');
  assert.throws(() => db.exec("INSERT INTO feedback(id,created_at,category,message,dedup_hash,notification_status) SELECT 'other',created_at,category,message,dedup_hash,notification_status FROM feedback"), /UNIQUE/);
  now.mock.mockImplementation(() => start + 300000);
  assert.equal(await post({ themeSlug: 'chi-no-sowa' }), 204);
  assert.equal(rows().length, 2);
  assert.equal(emails.length, 2);
});

test('notification failure or disabled binding does not lose a saved submission, failed saves do not notify', async t => {
  const { post, env, rows, emails } = setup(t);
  const binding = env.FEEDBACK_NOTIFY_EMAIL;
  env.FEEDBACK_NOTIFY_EMAIL = { send: async () => { throw new Error('delivery unavailable'); } };
  assert.equal(await post(), 204);
  assert.equal(rows()[0].notification_status, 'failed');
  delete env.FEEDBACK_NOTIFY_EMAIL;
  assert.equal(await post({ category: 'ux', message: '字'.repeat(1000) }), 204);
  assert.equal(rows()[1].notification_status, 'disabled');
  env.FEEDBACK_NOTIFY_EMAIL = binding;
  env.FEEDBACK_DB.batch = () => { throw new Error('database unavailable'); };
  assert.equal(await post({ category: 'request' }), 503);
  assert.equal(rows().length, 2);
  assert.deepEqual(emails, []);
});

test('daily Cron follows status changes and removes only expired rows at 7, 30 and 90 days', async t => {
  const { env, db, rows } = setup(t);
  const now = Date.parse('2026-12-20T00:00:00Z');
  const limits = { new: 90, triaged: 90, adopted: 30, declined: 30, spam: 7 };
  for (const [status, days] of Object.entries(limits)) {
    for (const offset of [0, 1]) {
      const id = status + offset;
      db.prepare("INSERT INTO feedback (id, created_at, category, message, notification_status) VALUES (?, ?, 'ux', 'test', 'disabled')")
        .run(id, new Date(now - days * 86400000 + offset).toISOString());
      db.prepare('UPDATE feedback SET status = ? WHERE id = ?').run(status, id);
    }
  }
  await worker.scheduled({ scheduledTime: now }, env);
  assert.deepEqual(rows().map(row => row.id).sort(), Object.keys(limits).map(s => s + '1').sort());
});
