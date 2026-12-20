import { dataset, withBase } from './data';

function isWarpMeeting(m: (typeof dataset.meetings)[number]): boolean {
  const urls = [m.sourceIndexUrl, m.materialsUrl, m.minutesUrl, m.noticeUrl];
  const hasWarpUrl = urls.some(
    (u) => typeof u === 'string' && (u.includes('warp.ndl.go.jp') || u.includes('warp.da.ndl.go.jp')),
  );
  const isWarpArchive = typeof m.sourceArchive === 'string' && m.sourceArchive.toLowerCase().includes('warp');
  return hasWarpUrl || isWarpArchive;
}

function isKokkaiMeeting(
  m: (typeof dataset.meetings)[number],
  councilById: Map<string, (typeof dataset.councils)[number]>,
): boolean {
  const isKokkaiArchive = typeof m.sourceArchive === 'string' && m.sourceArchive.toLowerCase() === 'ndl-kokkai';
  const cInfo = councilById.get(m.councilId);
  return isKokkaiArchive || cInfo?.groupId === 'diet';
}

function getLayerIdx(
  m: (typeof dataset.meetings)[number],
  councilById: Map<string, (typeof dataset.councils)[number]>,
): number {
  if (m.minutesStatus === 'pending') return 0;
  if (m.hasDetailedSummary) return 1;
  if (isWarpMeeting(m)) return 4;
  if (isKokkaiMeeting(m, councilById)) return 3;
  return 2;
}

export function buildArchiveMapData() {
  const minYear = dataset.stats.minDate ? Number(dataset.stats.minDate.slice(0, 4)) : 2001;
  const maxYear = dataset.stats.maxDate ? Number(dataset.stats.maxDate.slice(0, 4)) : 2026;

  const councilById = new Map(dataset.councils.map((c) => [c.id, c]));
  const groupIdToIdx = new Map(dataset.councilGroups.map((g, i) => [g.id, i]));
  const themeSlugToIdx = new Map(dataset.themes.map((t, i) => [t.slug, i]));
  const themeFreq = new Map(dataset.themes.map((t) => [t.slug, t.meetingCount]));

  const councilsList = dataset.councils.map((c) => ({
    id: c.id,
    name: c.shortLabel || c.name,
    groupId: c.groupId,
  }));
  const councilIdxMap = new Map(councilsList.map((c, i) => [c.id, i]));

  const sortedMeetings = [...dataset.meetings].sort((a, b) => {
    const da = a.date || '9999-99-99';
    const db = b.date || '9999-99-99';
    return da.localeCompare(db) || a.id.localeCompare(b.id);
  });

  const otherThemeIdx = dataset.themes.length;
  const groupMeetingCounts = new Array(dataset.councilGroups.length).fill(0);
  const layerCounts = [0, 0, 0, 0, 0];
  const yearCounts = new Map<number, number>();

  const packedMeetings = sortedMeetings.map((m) => {
    const dt = m.date || `${maxYear}-01-01`;
    // 先頭列は「〜2000」。詳細・ツールチップには原資料の日付 dt を保持する。
    const year = Math.min(maxYear, Math.max(2000, Number(dt.slice(0, 4)) || maxYear));
    yearCounts.set(year, (yearCounts.get(year) || 0) + 1);

    const cInfo = councilById.get(m.councilId);
    const gIdx = cInfo ? (groupIdToIdx.get(cInfo.groupId) ?? 0) : 0;
    groupMeetingCounts[gIdx] = (groupMeetingCounts[gIdx] || 0) + 1;

    const validThemes = (m.themes || []).filter((slug) => themeSlugToIdx.has(slug));
    let tIdx = otherThemeIdx;
    if (validThemes.length > 0) {
      let best = validThemes[0];
      let bestFreq = themeFreq.get(best) ?? 99999;
      for (const s of validThemes) {
        const f = themeFreq.get(s) ?? 99999;
        if (f < bestFreq) {
          best = s;
          bestFreq = f;
        }
      }
      tIdx = themeSlugToIdx.get(best) ?? otherThemeIdx;
    }

    let tMask = 0;
    for (const s of validThemes) {
      const idx = themeSlugToIdx.get(s);
      if (idx !== undefined) tMask |= 1 << idx;
    }

    const lIdx = getLayerIdx(m, councilById);
    layerCounts[lIdx]++;

    const hasDetail = m.hasDetailedSummary ? 1 : 0;
    const cIdx = councilIdxMap.get(m.councilId) ?? 0;
    const rawTitle = (cInfo?.groupId === 'historical' ? m.headline : m.heading || m.headline || '').trim();
    const title = rawTitle.length > 42 ? `${rawTitle.slice(0, 41)}…` : rawTitle;

    return [year, dt, gIdx, tIdx, tMask, lIdx, hasDetail, cIdx, title, m.id];
  });

  let peakYear = maxYear;
  let peakCount = 0;
  for (const [yr, cnt] of yearCounts.entries()) {
    if (cnt > peakCount) {
      peakCount = cnt;
      peakYear = yr;
    }
  }

  const groupsPayload = dataset.councilGroups.map((g, idx) => ({
    id: g.id,
    name: g.name,
    councilCount: g.councilIds.length,
    meetingCount: groupMeetingCounts[idx] || 0,
  }));

  const themesPayload = [
    ...dataset.themes.map((t) => ({
      slug: t.slug,
      name:
        t.shortTitle.length > 10
          ? t.shortTitle.replace('・大学制度改革', '・制度改革').replace('・交付金・地域', '・交付金')
          : t.shortTitle,
      fullName: t.shortTitle,
      totalCount: t.meetingCount,
    })),
    {
      slug: '',
      name: 'その他・総括回',
      fullName: 'その他・総括回',
      totalCount: packedMeetings.filter((r) => r[3] === otherThemeIdx).length,
    },
  ];

  const stats = {
    meetings: packedMeetings.length,
    councils: dataset.councils.length,
    detailed: dataset.stats.detailedCount,
    pending: layerCounts[0],
    detailedPub: layerCounts[1],
    current: layerCounts[2],
    kokkai: layerCounts[3],
    warp: layerCounts[4],
  };

  const payload = {
    minYear,
    maxYear,
    peakYear,
    peakCount,
    stats,
    urls: {
      console: withBase('/timeline/'),
      themes: withBase('/themes/'),
      meetingsBase: withBase('/meetings/'),
    },
    councils: councilsList.map((c) => [c.id, c.name]),
    groups: groupsPayload,
    themes: themesPayload,
    meetings: packedMeetings,
  };

  return payload;
}
