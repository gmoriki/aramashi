const fs = require('node:fs');
const TITLE = '[あらまし自動保守] 日次パイプライン要確認';
const isBot = (item) => item.user?.type === 'Bot' || item.user?.login === 'github-actions[bot]';
const isHumanOrForm = (issue) => (issue.labels || []).some((label) =>
  ['origin:human', 'origin:user-form'].includes(typeof label === 'string' ? label : label?.name));

function neutralize(text) {
  const cleaned = text
    .replace(/@(?=[A-Za-z0-9])/g, '＠')
    .replace(/&(?=#|commat;|num;)/gi, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/#(?=\d)/g, '＃')
    .replace(/^([ \t]*)\[(?=[^\]\r\n]+\]:)/gm, '$1\\[')
    .replace(/(?<!\\)((?:\\\\)*)(!\[|\]\()/g, '$1\\$2');
  const limit = 60000;
  const suffix = '\n\n（長いため、以降を省略しました。）';
  return cleaned.length <= limit ? cleaned : cleaned.slice(0, limit - suffix.length) + suffix;
}

async function notifyHealthIssue({
  github, context, core, jobFailed,
  reportJson = 'data/health_report.json', reportMd = 'data/health_report.md',
}) {
  const { owner, repo } = context.repo;
  const runUrl = `${context.serverUrl}/${owner}/${repo}/actions/runs/${context.runId}`;
  let report = '';
  let marker = '';
  try {
    report = fs.readFileSync(reportMd, 'utf8');
    const { status, fingerprint } = JSON.parse(fs.readFileSync(reportJson, 'utf8'));
    if (!jobFailed && report.trim() && status === 'warning' &&
        typeof fingerprint === 'string' && /^[0-9a-f]{64}$/i.test(fingerprint)) {
      marker = `<!-- aramashi-health:${fingerprint} -->`;
    }
  } catch (error) {
    core.warning(String(error));
  }
  if (!report.trim()) report = '健全性レポート生成前にステップが失敗しました。Actionsログを確認してください。';
  const body = `${neutralize(report)}\n\n---\n実行ログ: ${runUrl}\n${marker}`;
  const api = github.rest.issues;
  const query = { owner, repo, per_page: 100 };
  let existing;
  try {
    const issues = await github.paginate(api.listForRepo, { ...query, state: 'open' });
    existing = issues.find((i) => i.title === TITLE && !i.pull_request && !isHumanOrForm(i) && isBot(i));
    if (existing && marker) {
      const comments = await github.paginate(api.listComments, { ...query, issue_number: existing.number });
      const latest = comments.reverse().find(isBot) || existing;
      if (latest.body?.includes(marker)) {
        core.notice('前回と同じ健全性警告のため、投稿を省略しました。');
        return;
      }
    }
  } catch (error) {
    core.warning(String(error));
  }
  if (existing) {
    await api.createComment({ owner, repo, issue_number: existing.number, body });
  } else {
    await api.create({ owner, repo, title: TITLE, body });
  }
}

module.exports = { notifyHealthIssue, neutralize, TITLE };
