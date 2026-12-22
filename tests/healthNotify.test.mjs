/** 日次パイプラインの Issue 通知が、同じ警告だけを抑止し、失敗は必ず知らせることの回帰テスト。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { notifyHealthIssue, TITLE } = require('../.github/scripts/notify-health-issue.cjs');
const FP = 'a'.repeat(64);
const bot = { type: 'Bot', login: 'github-actions[bot]' };
const context = { serverUrl: 'https://github.example', repo: { owner: 'o', repo: 'r' }, runId: 7 };

function fixture({ issues = [], comments = [], report = { status: 'warning', fingerprint: FP }, commentsFail = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-'));
  const reportJson = path.join(dir, 'h.json');
  const reportMd = path.join(dir, 'h.md');
  if (report !== null) fs.writeFileSync(reportJson, typeof report === 'string' ? report : JSON.stringify(report));
  fs.writeFileSync(reportMd, '# 警告の本文');
  const sent = [];
  const rest = {
    issues: {
      listForRepo: () => {},
      listComments: () => {},
      createComment: async (a) => sent.push({ type: 'comment', ...a }),
      create: async (a) => sent.push({ type: 'issue', ...a }),
    },
  };
  const github = {
    rest,
    paginate: async (fn, args) => {
      assert.equal(args.per_page, 100);
      if (fn === rest.issues.listForRepo) return issues;
      if (commentsFail) throw new Error('API down');
      return comments;
    },
  };
  const notices = [];
  const core = { notice: (m) => notices.push(m), warning: (m) => notices.push(m) };
  const run = (jobFailed = false) => notifyHealthIssue({ github, context, core, jobFailed, reportJson, reportMd });
  return { sent, notices, run };
}

const existing = (body = '') => ({ number: 2, title: TITLE, user: bot, labels: [], body });
/** 実際の投稿本文を次回の前回通知として使い、書式の往復を確かめる。 */
async function postedBody() {
  const f = fixture();
  await f.run();
  return f.sent[0].body;
}

test('初回は Issue を作り、目印・レポート・実行ログを入れる', async () => {
  const f = fixture();
  await f.run();
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].type, 'issue');
  for (const s of ['# 警告の本文', '/actions/runs/7', FP]) assert.ok(f.sent[0].body.includes(s));
});

test('前回と同じ警告は、Issue 本文でもコメントでも再投稿しない', async () => {
  const body = await postedBody();
  for (const f of [
    fixture({ issues: [existing(body)] }),
    fixture({ issues: [existing('古い本文')], comments: [{ user: bot, body: '別の警告' }, { user: bot, body }, { user: { type: 'User', login: 'human' }, body: '確認中です' }] }),
  ]) {
    await f.run();
    assert.equal(f.sent.length, 0);
    assert.equal(f.notices.length, 1);
  }
});

test('内容が変わった時、間に別の通知が挟まった時、人が目印を貼っただけの時は投稿する', async () => {
  const body = await postedBody();
  for (const f of [
    fixture({ issues: [existing(body)], report: { status: 'warning', fingerprint: 'b'.repeat(64) } }),
    fixture({ issues: [existing(body)], comments: [{ user: bot, body: '## デプロイジョブ失敗' }] }),
    fixture({ issues: [existing('')], comments: [{ user: { type: 'User', login: 'human' }, body }] }),
  ]) {
    await f.run();
    assert.deepEqual(f.sent.map((s) => [s.type, s.issue_number]), [['comment', 2]]);
  }
});

test('失敗・エラー・読めないレポート・APIの照会失敗では必ず知らせる', async () => {
  const body = await postedBody();
  const same = { issues: [existing(body)] };
  const cases = [
    [fixture(same), true],
    [fixture({ ...same, report: { status: 'error', fingerprint: FP } }), false],
    [fixture({ ...same, report: null }), false],
    [fixture({ ...same, report: '{broken' }), false],
    [fixture({ ...same, report: { status: 'warning' } }), false],
    [fixture({ ...same, commentsFail: true }), false],
  ];
  for (const [f, failed] of cases) {
    await f.run(failed);
    assert.equal(f.sent.length, 1);
  }
  // 失敗の通知には目印を付けず、翌日の警告が抑止されないようにする
  assert.ok(!cases[0][0].sent[0].body.includes(FP));
});

test('人が立てた同名の Issue と PR には書き込まない', async () => {
  const f = fixture({
    issues: [
      { ...existing(), number: 3, user: { type: 'User', login: 'x' } },
      { ...existing(), number: 4, labels: [{ name: 'origin:human' }] },
      { ...existing(), number: 5, pull_request: {} },
    ],
  });
  await f.run();
  assert.equal(f.sent[0].type, 'issue');
});
