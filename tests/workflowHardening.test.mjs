/** GitHub Actions の版固定・時間上限と、Issue へ載せる外部由来の文字の無害化の回帰テスト。 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const DIR = path.join(ROOT, '.github/workflows');
const files = fs.readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f));
const text = (f) => fs.readFileSync(path.join(DIR, f), 'utf8');
// 2026-12-22 に各公式リポジトリのタグを git ls-remote で確かめた値。
const PINS = {
  'actions/checkout': ['11d5960a326750d5838078e36cf38b85af677262', 'v4.4.0'],
  'actions/setup-python': ['a26af69be951a213d495a4c3e4e4022e16d87065', 'v5.6.0'],
  'actions/setup-node': ['49933ea5288caeca8642d1e84afbd3f7d6820020', 'v4.4.0'],
  'actions/github-script': ['f28e40c7f34bde8b3046d885e986cb6290c5673b', 'v7.1.0'],
  'actions/cache/restore': ['0057852bfaa89a56745cba8c7296529d2fc39830', 'v4.3.0'],
  'actions/cache/save': ['0057852bfaa89a56745cba8c7296529d2fc39830', 'v4.3.0'],
  'actions/upload-artifact': ['ea165f8d65b6e75b540449e92b4886f43607fa02', 'v4.6.2'],
  'actions/download-artifact': ['d3f86a106a0bac45b974a628896c90dbdf5c8093', 'v4.3.0'],
  'cloudflare/wrangler-action': ['9acf94ace14e7dc412b076f2c5c20b8ce93c79cd', 'v3.15.0'],
};
const WRANGLER = '4.176.2';

test('外部の action は確認済みのコミットに固定し、版名を添える', () => {
  let seen = 0;
  for (const f of files) {
    for (const [, spec, comment] of text(f).matchAll(/^\s*(?:- )?uses:\s*(\S+)(?:\s+#\s*(\S+))?\s*$/gm)) {
      if (spec.startsWith('./')) continue;
      const [name, ref] = spec.split('@');
      assert.ok(PINS[name], `${f}: 未確認の action ${name}`);
      assert.deepEqual([ref, comment], PINS[name], `${f}: ${name}`);
      seen += 1;
    }
    assert.equal((text(f).match(/uses:/g) || []).length, (text(f).match(/^\s*(?:- )?uses:\s*\S+/gm) || []).length, f);
  }
  assert.ok(seen >= 20);
});

test('wrangler は一つの版に固定する', () => {
  const deploy = text('deploy.yml');
  assert.match(deploy, new RegExp(`wranglerVersion: '${WRANGLER.replaceAll('.', '\\.')}'`));
  for (const f of files) {
    for (const [, v] of text(f).matchAll(/wrangler@(\S+)/g)) assert.equal(v, WRANGLER, f);
    assert.doesNotMatch(text(f), /npx (?:--yes )?wrangler(?!@)/, f);
    assert.doesNotMatch(text(f), /pip install(?![^\n]*-r pipeline\/requirements\.txt)/, f);
  }
  assert.match(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts.deploy, new RegExp(`npx wrangler@${WRANGLER.replaceAll('.', '\\.')} deploy`));
  for (const line of fs.readFileSync(path.join(ROOT, 'pipeline/requirements.txt'), 'utf8').split('\n').filter((l) => l.trim() && !l.startsWith('#'))) {
    assert.match(line, /^[A-Za-z0-9_-]+==\d[\w.]*$/);
  }
});

test('実行環境を持つ全ジョブに時間の上限がある', () => {
  const limits = {};
  for (const f of files) {
    const jobs = text(f).split(/^jobs:\s*$/m)[1];
    for (const block of jobs.split(/^(?= {2}[\w-]+:\s*$)/m).filter((b) => /^ {4}runs-on:/m.test(b))) {
      const name = `${f}:${block.match(/^ {2}([\w-]+):/)[1]}`;
      const m = block.match(/^ {4}timeout-minutes: (\d+)\s*$/m);
      assert.ok(m, name);
      limits[name] = Number(m[1]);
    }
  }
  // 日次更新の実績は最長およそ51分、デプロイは2分未満（2026-12-10〜21 の実行履歴）。
  assert.equal(limits['daily-update.yml:update'], 90);
  assert.equal(limits['deploy.yml:deploy'], 20);
  assert.ok(limits['daily-update.yml:notify_deploy_failure'] <= 10);
});

const HOSTILE = [
  '@octocat', 'a @org/team b', '&#64;octocat &#x0040;octocat &commat;octocat', '@&#x6f;ctocat &#x23;12 &num;12', '![x](https://attacker.example/p.png)', '[公式](https://attacker.example/login)', '<img src=x>',
  '<!-- aramashi-health:' + 'b'.repeat(64) + ' -->', '![x][r]\n[r]: https://attacker.example/p.png', 'fixes #12', 'owner/repo#3',
].join('\n');

test('健全性通知は、外部由来の文字でメンション・画像・リンク・HTML・Issue参照を作らない', async () => {
  const { notifyHealthIssue, neutralize } = require('../.github/scripts/notify-health-issue.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-'));
  const fp = 'a'.repeat(64);
  fs.writeFileSync(path.join(dir, 'h.json'), JSON.stringify({ status: 'warning', fingerprint: fp }));
  fs.writeFileSync(path.join(dir, 'h.md'), `# 見出し（\`WARNING\`）\n\n- 点検日時: \`2026\`\n- 不正なURL: ${HOSTILE}\n- https://www.mext.go.jp/a_b.htm`);
  const sent = [];
  const issues = { listForRepo() {}, listComments() {}, create: async (a) => sent.push(a), createComment: async (a) => sent.push(a) };
  await notifyHealthIssue({
    github: { rest: { issues }, paginate: async () => [] }, core: { notice() {}, warning() {} }, jobFailed: false,
    context: { serverUrl: 'https://github.example', repo: { owner: 'o', repo: 'r' }, runId: 7 },
    reportJson: path.join(dir, 'h.json'), reportMd: path.join(dir, 'h.md'),
  });
  const { body } = sent[0];
  assert.doesNotMatch(body, /@(?=[A-Za-z0-9])/);
  assert.doesNotMatch(body, /&(?:#|commat;|num;)/i);
  assert.doesNotMatch(body, /(?<!\\)\]\(/);
  assert.doesNotMatch(body, /(?<!\\)!\[/);
  assert.doesNotMatch(body, /^\s*\[[^\]]+\]:/m);
  assert.doesNotMatch(body, /<img/);
  assert.doesNotMatch(body, /(?<![\\&])#\d/);
  // 印は本物の1つだけ。見出し・箇条書き・コード・公式URLは読める形で残る
  assert.deepEqual(body.match(/<!--.*?-->/g), [`<!-- aramashi-health:${fp} -->`]);
  assert.match(body, /^# 見出し（`WARNING`）$/m);
  assert.ok(body.includes('- https://www.mext.go.jp/a_b.htm'));
  assert.ok(body.includes('実行ログ: https://github.example/o/r/actions/runs/7'));
  assert.equal(neutralize(''), '');
  assert.ok(neutralize('x'.repeat(200000)).length <= 60000);
});

test('自己改善の Issue も、画像と HTML を埋め込まない（出典リンクは残す）', () => {
  const py = [
    'import sys, json', 'sys.path.insert(0, "pipeline")', 'import self_improve_common as s',
    'print(json.dumps([s.sanitize_text_for_issue(t) for t in json.loads(sys.stdin.read())]))',
  ].join('\n');
  const input = ['![x](https://attacker.example/p.png)', '<img src=x onerror=1> 本文', '![x][r]', '[出典](https://www.mext.go.jp/a) @octocat', 'A < B かつ 3 > 2', '`<details>` と <br>', '&#64;octocat &#X40;octocat &commat;octocat', '@&#x6f;ctocat'];
  const out = JSON.parse(execFileSync('python3', ['-c', py], { cwd: ROOT, input: JSON.stringify(input) }));
  assert.doesNotMatch(out[0], /(?<!\\)!\[/);
  assert.doesNotMatch(out[1], /<img/);
  assert.match(out[1], /本文/);
  assert.doesNotMatch(out[2], /(?<!\\)!\[/);
  assert.equal(out[3], '[出典](https://www.mext.go.jp/a) ＠octocat');
  assert.equal(out[4], 'A < B かつ 3 > 2');
  assert.doesNotMatch(out[5], /<br>/);
  assert.equal(out[6], '&amp;#64;octocat &amp;#X40;octocat &amp;commat;octocat');
  assert.equal(out[7], '@&amp;#x6f;ctocat');
});
