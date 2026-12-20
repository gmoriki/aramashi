const agencies = new Map([
  ['mext.go.jp', '文部科学省'],
  ['cao.go.jp', '内閣府'],
  ['cas.go.jp', '内閣官房'],
  ['chisou.go.jp', '内閣官房'],
  ['digital.go.jp', 'デジタル庁'],
  ['mof.go.jp', '財務省'],
]);

// Cabinet councils share one group. Their official index identifies the publishing agency.
export function councilAgencyLabels(council?: { indexUrl?: string } | null) {
  let host = '';
  try {
    const url = new URL(council?.indexUrl ?? '');
    if (url.protocol === 'https:' || url.protocol === 'http:') host = url.hostname;
  } catch {
    // Missing or malformed metadata has no reliable attribution.
  }

  if (host === 'warp.ndl.go.jp') {
    return { source: '国立国会図書館 WARP 収録', link: 'WARP 答申等一覧' };
  }
  if (host === 'kokkai.ndl.go.jp') {
    return { source: '国会会議録・公式審議記録', link: '国会会議録' };
  }
  const agency = agencies.get(host.replace(/^www\d*\./, ''));
  if (!agency) return { source: '公式資料', link: '公式ページ' };
  return { source: `${agency} 公開資料`, link: `${agency === '文部科学省' ? '文科省' : agency}公式` };
}
