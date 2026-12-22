import { councilAgencyLabels } from './councilAgency';
import { escHtml, fmtDateDot, isHistoricalCouncil, scheduledLabel, sessionText, statusGlyphSvg } from './roadmap';

export interface DetailMeeting {
  id: string;
  councilId: string;
  councilName: string;
  councilFullName: string;
  sessionNumber: number;
  termLabel?: string | null;
  date: string;
  headline: string;
  phase?: string;
  minutesStatus: string;
  minutesType: string | null;
  departments?: string[];
  themes?: string[];
  materialsUrl?: string | null;
  minutesUrl?: string | null;
  noticeUrl?: string | null;
  sourceArchive?: string | null;
  agenda?: string[];
  documents?: { title: string; url: string; size?: string; note?: string }[];
  referenceLinks?: { title: string; url: string; note?: string }[];
  minutesHighlights?: string[];
  summary?: string[];
  summaryStale?: boolean;
  enrichedAt?: string | null;
  diffFromPrevious?: {
    hasDiff?: boolean;
    previousRef?: string;
    previousMeetingId?: string;
    points?: string[];
    evidence?: {
      pointIndex: number;
      previous?: { title?: string; url: string; pdfPage?: number };
      current?: { title?: string; url: string; pdfPage?: number };
    }[];
  };
  actionItems?: { dept: string; action: string; deadline: string }[];
}

export interface ScrubberSessionItem {
  id: string;
  councilId: string;
  sessionNumber: number;
  termLabel?: string | null;
  date: string;
  headline: string;
  minutesStatus: string;
}

const EXT_ICON_SVG =
  '<svg class="ext-ico" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 2.5h5v5"/><path d="M9.5 2.5L4 8"/></svg>';

export interface DetailCouncil {
  id: string;
  name: string;
  indexUrl: string;
}

export interface DetailTheme {
  slug: string;
  title: string;
  shortTitle: string;
}

function fmtCompactDate(iso: string): string {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  if (!y || !m || !d) return iso;
  return `${y.slice(2)}.${Number(m)}.${Number(d)}`;
}

function fmtYearMonth(iso: string): string {
  if (!iso) return '';
  const [y, m] = iso.split('-');
  return y && m ? `${y}.${Number(m)}` : iso.slice(0, 4);
}

/**
 * Renders a meaningful Focused Context-Window Timeline Scrubber:
 * - Always zooms cleanly to up to 9 neighboring sessions centered on the current session
 *   (so even 194-session councils never collapse into an unclickable barcode!).
 * - Blends real proportional time gaps with minimum separation so every node has a clear
 *   clickable hit target and crisp session number label.
 * - Provides Prev/Next steppers + a "全○回 ▾" popover with quick year chips for 2-click jumps
 *   across the full archive.
 */
export function renderScrubberPopoverInner(opts: {
  sessionsDesc: ScrubberSessionItem[];
  currentId: string;
  mode: 'sheet' | 'page';
  joinBase: (path: string) => string;
}): string {
  const { sessionsDesc, currentId, mode, joinBase } = opts;
  const total = sessionsDesc.length;
  if (!total) return '';
  const newest = sessionsDesc[0];
  const oldest = sessionsDesc[total - 1];
  const years = Array.from(new Set(sessionsDesc.map((s) => s.date?.slice(0, 4)).filter(Boolean))) as string[];
  const yearChipsHtml =
    years.length > 2
      ? `
        <div class="scrub-pop-years tabular" data-scrub-year-bar="true">
          <button type="button" class="scrub-yr-chip" data-scrub-year="" aria-pressed="true">すべて</button>
          ${years
            .map(
              (y) =>
                `<button type="button" class="scrub-yr-chip" data-scrub-year="${escHtml(y)}" aria-pressed="false">${escHtml(y)}</button>`
            )
            .join('')}
        </div>
      `
      : '';

  const rowsHtml = sessionsDesc
    .map((s) => {
      const isCur = s.id === currentId;
      const isPen = s.minutesStatus === 'pending';
      const yr = s.date?.slice(0, 4) || '';
      const inner = `
        <span class="scrub-pop-sess tabular">${escHtml(sessionText(s))}</span>
        <span class="scrub-pop-date tabular${isPen ? ' is-pending' : ''}">${escHtml(fmtDateDot(s.date))}</span>
        <span class="scrub-pop-title">${escHtml(s.headline)}</span>
      `;
      if (mode === 'page') {
        return `<a href="${escHtml(joinBase(`/meetings/${s.id}/`))}" class="scrub-pop-row" data-row-year="${escHtml(yr)}" aria-current="${isCur ? 'page' : 'false'}">${inner}</a>`;
      }
      return `<button type="button" class="scrub-pop-row" data-row-year="${escHtml(yr)}" data-sheet-session="${escHtml(s.id)}" aria-selected="${isCur}">${inner}</button>`;
    })
    .join('');

  return `
    <div class="scrub-pop-head">
      <span>全${total}回（新しい順）</span>
      <span class="tabular">${escHtml(oldest.date?.slice(0, 4) || '')}〜${escHtml(newest.date?.slice(0, 4) || '')}年</span>
    </div>
    ${yearChipsHtml}
    <div class="scrub-pop-scroll">${rowsHtml}</div>
  `;
}

export function renderSessionScrubberMarkup(opts: {
  siblings: ScrubberSessionItem[];
  currentId: string;
  mode: 'sheet' | 'page';
  joinBase: (path: string) => string;
  lazyPopover?: boolean;
}): string {
  const { siblings, currentId, mode, joinBase, lazyPopover = false } = opts;
  if (siblings.length <= 1) return '';

  const sorted = [...siblings].sort(
    (a, b) => (a.date || '').localeCompare(b.date || '') || a.sessionNumber - b.sessionNumber
  );
  const total = sorted.length;
  const curIdx = Math.max(0, sorted.findIndex((s) => s.id === currentId));
  const current = sorted[curIdx] || sorted[total - 1];
  const prev = curIdx > 0 ? sorted[curIdx - 1] : null;
  const next = curIdx < total - 1 ? sorted[curIdx + 1] : null;

  // Focused context window: max 9 nodes centered around curIdx
  const historical = isHistoricalCouncil(current.councilId);
  const WINDOW_SIZE = historical ? 5 : 9;
  let winStart = 0;
  let winEnd = total;
  if (total > WINDOW_SIZE) {
    winStart = Math.max(0, curIdx - Math.floor(WINDOW_SIZE / 2));
    winEnd = winStart + WINDOW_SIZE;
    if (winEnd > total) {
      winEnd = total;
      winStart = Math.max(0, winEnd - WINDOW_SIZE);
    }
  }
  const winItems = sorted.slice(winStart, winEnd);
  const hasOlder = winStart > 0;
  const hasNewer = winEnd < total;

  // Hybrid positioning inside [5%..95%]: proportional date spacing + guaranteed minimum gap
  const n = winItems.length;
  const minPos = 6;
  const maxPos = 94;
  const spanPct = maxPos - minPos;
  const minGapPct = n > 1 ? Math.min(10.5, spanPct / (n - 1) * 0.72) : 0;

  const winTs = winItems.map((s) => (s.date ? Date.parse(`${s.date}T12:00:00Z`) : NaN));
  const validTs = winTs.filter((t) => !Number.isNaN(t));
  const tMin = validTs.length >= 2 ? Math.min(...validTs) : 0;
  const tMax = validTs.length >= 2 ? Math.max(...validTs) : 1;
  const tSpan = Math.max(86400000, tMax - tMin);

  const positions = winItems.map((_, i) => {
    const evenPct = n > 1 ? minPos + (i / (n - 1)) * spanPct : 50;
    if (validTs.length >= 2 && !Number.isNaN(winTs[i])) {
      const propPct = minPos + ((winTs[i] - tMin) / tSpan) * spanPct;
      // 55% real calendar spacing + 45% even readability so dense weeks stay clearly clickable
      return propPct * 0.55 + evenPct * 0.45;
    }
    return evenPct;
  });

  // Enforce strict minimum separation (forward & backward clamp)
  for (let i = 1; i < n; i += 1) {
    if (positions[i] - positions[i - 1] < minGapPct) {
      positions[i] = positions[i - 1] + minGapPct;
    }
  }
  if (n > 0 && positions[n - 1] > maxPos) {
    positions[n - 1] = maxPos;
    for (let i = n - 2; i >= 0; i -= 1) {
      if (positions[i + 1] - positions[i] < minGapPct) {
        positions[i] = Math.max(minPos, positions[i + 1] - minGapPct);
      }
    }
  }

  const nodesHtml = winItems
    .map((s, i) => {
      const pct = positions[i];
      const isCur = s.id === current.id;
      const isPen = s.minutesStatus === 'pending';
      const numLabel =
        s.councilId === 'diet-mext'
          ? '国会'
          : s.councilId === 'zaisei-shingi'
            ? '分科会'
            : s.termLabel
              ? `${s.termLabel.replace(/^第/, '')}#${s.sessionNumber}`
              : `#${s.sessionNumber}`;
      const shortDate = s.date ? `${Number(s.date.slice(5, 7))}/${Number(s.date.slice(8, 10))}` : '';
      const hoverLabel = `${sessionText(s)}（${fmtCompactDate(s.date)}）`;
      const cls = `scrub-node${isCur ? ' is-current' : ''}${isPen ? ' is-pending' : ''}`;
      const inner = `
        <span class="scrub-node-num tabular">${escHtml(historical ? s.date.slice(0, 4) : isCur ? sessionText(s) : numLabel)}</span>
        <span class="scrub-node-dot" aria-hidden="true"></span>
        <span class="scrub-node-date tabular">${escHtml(shortDate)}</span>
      `;
      if (mode === 'page') {
        return `<a href="${escHtml(joinBase(`/meetings/${s.id}/`))}" class="${cls}" style="left:${pct.toFixed(2)}%;" data-scrub-label="${escHtml(hoverLabel)}" title="${escHtml(`${hoverLabel} ${s.headline}`)}"${isCur ? ' aria-current="page"' : ''}>${inner}</a>`;
      }
      return `<button type="button" class="${cls}" style="left:${pct.toFixed(2)}%;" data-sheet-session="${escHtml(s.id)}" data-scrub-label="${escHtml(hoverLabel)}" title="${escHtml(`${hoverLabel} ${s.headline}`)}" aria-pressed="${isCur}">${inner}</button>`;
    })
    .join('');

  const renderStep = (target: ScrubberSessionItem | null, dir: 'prev' | 'next') => {
    const arrow = dir === 'prev' ? '‹' : '›';
    const label = target && historical ? target.date.slice(0, 4) + '年' : target ? sessionText(target) : '';
    const text = target ? (dir === 'prev' ? `${arrow} ${label}` : `${label} ${arrow}`) : dir === 'prev' ? '‹ 最初' : '最新 ›';
    if (!target) {
      return `<span class="scrub-step is-disabled" aria-disabled="true">${escHtml(text)}</span>`;
    }
    if (mode === 'page') {
      return `<a href="${escHtml(joinBase(`/meetings/${target.id}/`))}" class="scrub-step tabular" title="${escHtml(`${sessionText(target)} (${fmtDateDot(target.date)})`)}">${escHtml(text)}</a>`;
    }
    return `<button type="button" class="scrub-step tabular" data-sheet-session="${escHtml(target.id)}" title="${escHtml(`${sessionText(target)} (${fmtDateDot(target.date)})`)}">${escHtml(text)}</button>`;
  };

  const winFirst = winItems[0];
  const winLast = winItems[winItems.length - 1];
  const winSpanLabel =
    winFirst.date?.slice(0, 4) === winLast.date?.slice(0, 4)
      ? `${winFirst.date?.slice(0, 4) || ''}年`
      : `${fmtYearMonth(winFirst.date)}〜${fmtYearMonth(winLast.date)}`;

  const descList = [...sorted].reverse();
  const popoverInnerHtml = lazyPopover
    ? `<div class="scrub-pop-loading">一覧を読み込み中…</div>`
    : renderScrubberPopoverInner({
        sessionsDesc: descList,
        currentId: current.id,
        mode,
        joinBase,
      });

  const lazyAttrs = lazyPopover
    ? ` data-lazy-council="${escHtml(current.councilId)}" data-current-id="${escHtml(current.id)}" data-base="${escHtml(joinBase('/'))}"`
    : '';

  return `
    <div class="scrub-bar" data-scrubber-root="true">
      ${renderStep(prev, 'prev')}
      <div class="scrub-rail-wrap">
        <div class="scrub-track${hasOlder ? ' has-older' : ''}${hasNewer ? ' has-newer' : ''}">
          <div class="scrub-line"></div>
          ${nodesHtml}
        </div>
      </div>
      ${renderStep(next, 'next')}
      <div class="scrub-list-wrap">
        <button type="button" class="scrub-list-btn tabular" data-scrub-toggle="true" aria-haspopup="true" aria-expanded="false" title="${escHtml(`${winSpanLabel}周辺を表示中（全${total}回から選択）`)}">
          <span>全${total}回</span>
          <span aria-hidden="true">▾</span>
        </button>
        <div class="scrub-popover hidden" data-scrub-popover="true"${lazyAttrs} role="dialog" aria-label="回次一覧">
          ${popoverInnerHtml}
        </div>
      </div>
    </div>
  `;
}

function parseDocLabel(rawTitle: string): { code: string; title: string; isRef: boolean } {
  const s = (rawTitle || '').trim();
  if (!s) return { code: '資料', title: '', isRef: false };

  // 【参考資料1-2】... / 【資料1】... / 【議事次第】...
  const bracketed = s.match(/^【([^】]+)】\s*(.*)$/);
  if (bracketed) {
    const rawTag = bracketed[1].trim();
    const rest = bracketed[2].trim();
    const isRef = /参考/.test(rawTag);
    const shortTag = rawTag
      .replace(/^参考資料\s*/, '参考')
      .replace(/\s+/g, '');
    return {
      code: shortTag.slice(0, 12),
      title: rest || rawTag,
      isRef,
    };
  }

  // 議事次第 / 委員名簿 / 開催要綱 など単体ラベル
  if (/^(議事次第|配付資料一覧|委員名簿|出席者名簿|開催要綱|座席表)$/.test(s)) {
    return { code: s, title: s, isRef: false };
  }

  // 参考資料1-1 ○○ / 資料1 ○○
  const prefixed = s.match(/^(参考資料|参考|資料)\s*([0-9０-９]+(?:[-－・][0-9０-９]+)?)\s*[：:　\s]+(.+)$/);
  if (prefixed) {
    const kind = prefixed[1] === '参考資料' || prefixed[1] === '参考' ? '参考' : '資料';
    const num = prefixed[2].replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/－/g, '-');
    return {
      code: `${kind}${num}`,
      title: prefixed[3].trim(),
      isRef: kind === '参考',
    };
  }

  const isRef = /^参考/.test(s);
  return { code: isRef ? '参考' : '資料', title: s, isRef };
}

function extractMeaningfulDocMemo(rawNote?: string): string {
  const note = (rawNote || '').trim();
  if (!note) return '';
  // 自動生成で「公式配付資料（102KB）」等とサイズ・種別のみを繰り返すメモは非表示にする
  if (/^(?:公式)?(?:配付資料|資料|議事次第|参考資料|添付資料|PDF)(?:[（(][^）)]*[）)])?$/i.test(note)) {
    return '';
  }
  return note;
}

/**
 * Renders the unified meeting body for BOTH Detail Sheet Modal and Standalone Page (/meetings/[id]/):
 * - Quiet single-column editorial dossier ("政策調書")
 * 1. Editorial masthead (council kicker + heading + hairline meta strip)
 * 2. Zone 01: Primary Official Sources FIRST (1 primary CTA + quiet inline links, numbered agenda, normalized document catalog)
 * 3. Zone 02: Secondary AI Notes SECOND on a calm flat paper-shift band
 */
export function renderMeetingBodyMarkup(opts: {
  meeting: DetailMeeting;
  council: DetailCouncil | null;
  phases: string[];
  themeBySlug: Map<string, DetailTheme>;
  joinBase: (path: string) => string;
  headingTag?: 'h1' | 'h2';
}): string {
  const { meeting: m, council: c, phases, themeBySlug, joinBase, headingTag = 'h2' } = opts;
  const zoneTag = headingTag === 'h1' ? 'h2' : 'h3';
  const subTag = headingTag === 'h1' ? 'h3' : 'h4';

  const historical = isHistoricalCouncil(m.councilId);
  const isWarp =
    m.sourceArchive === 'ndl-warp' ||
    Boolean(
      (m.materialsUrl && m.materialsUrl.includes('warp.ndl.go.jp')) ||
        (m.minutesUrl && m.minutesUrl.includes('warp.ndl.go.jp'))
    );

  // Publication status
  const noticeLabel = m.minutesStatus === 'scheduled' ? scheduledLabel(m.date) : '';
  const pubStatusHtml =
    m.minutesStatus === 'published'
      ? `<span class="meta-pub is-published"><span class="meta-dot is-published"></span>${escHtml(m.minutesType ? `${m.minutesType}公開済` : '議事録公開済')}</span>`
      : m.minutesStatus === 'scheduled'
        ? `<span class="meta-pub"><span class="meta-dot"></span>${noticeLabel}</span>`
        : m.minutesStatus === 'materials_only'
          ? `<span class="meta-pub is-archive"><span class="meta-dot"></span>資料のみ収録</span>`
          : `<span class="meta-pub is-pending"><span class="meta-dot is-pending"></span>資料公開（議事録前）</span>`;

  // Phase
  const phaseIdx = m.phase ? phases.indexOf(m.phase) : -1;
  const phaseHtml = m.phase
    ? `<span class="meta-phase">${statusGlyphSvg(phaseIdx)}<span>${escHtml(m.phase)}</span></span>`
    : '';

  // Themes & departments (structured sharp tags)
  const themeTagsHtml = (m.themes || [])
    .map((slug) => {
      const t = themeBySlug.get(slug);
      return t
        ? `<a class="meta-tag is-theme" href="${escHtml(joinBase(`/themes/${slug}/`))}">${escHtml(t.shortTitle)}</a>`
        : '';
    })
    .filter(Boolean)
    .join('');
  const deptTagsHtml = (m.departments || [])
    .map((dept) => `<span class="meta-tag is-dept">${escHtml(dept)}</span>`)
    .join('');

  // Official direct links: 1 primary CTA + quiet inline links
  const officialLinks: { label: string; url: string }[] = [];
  if (m.materialsUrl) {
    officialLinks.push({ label: historical ? '原資料を読む（WARP）' : '公式配付資料ページ', url: m.materialsUrl });
  }
  if (m.minutesUrl) {
    officialLinks.push({
      label: isWarp
        ? `WARP 公式${m.minutesType || '議事録'}`
        : `公式${m.minutesType || '議事録'}`,
      url: m.minutesUrl,
    });
  }
  if (m.noticeUrl) {
    officialLinks.push({ label: '開催案内', url: m.noticeUrl });
  }
  if (c?.indexUrl) {
    const idxLabel = historical ? '答申等一覧（WARP）' : m.councilId === 'diet-mext' ? '国会会議録検索（公式）' : `${c.name} トップ`;
    officialLinks.push({ label: idxLabel, url: c.indexUrl });
  }

  const primaryOfficial = officialLinks[0] || null;
  const subOfficials = officialLinks.slice(1);

  const minutesNoteText =
    m.minutesStatus === 'published'
      ? m.minutesUrl
        ? ''
        : '公式議事録公開済（直リンク未収録）'
      : m.minutesStatus === 'scheduled'
        ? noticeLabel === '開催済（資料未公開）'
          ? '開催済みですが、資料・議事録は未公開です'
          : '開催予定のため資料・議事録は公開後に追記'
        : m.minutesStatus === 'materials_only'
          ? historical ? '' : '過去アーカイブから配付資料のみ収録'
          : m.councilId === 'diet-mext'
            ? '国会会議録の公開前（審議中継アーカイブを参照）'
            : '議事録未公開のため配付資料を先行掲載';

  const officialBarHtml =
    primaryOfficial || minutesNoteText
      ? `
      <div class="official-bar">
        ${
          primaryOfficial
            ? `<a class="src-btn is-primary" href="${escHtml(primaryOfficial.url)}" target="_blank" rel="noopener noreferrer"><span>${escHtml(primaryOfficial.label)}</span>${EXT_ICON_SVG}</a>`
            : ''
        }
        ${
          subOfficials.length
            ? `<div class="official-inline-links">${subOfficials
                .map(
                  (lnk) =>
                    `<a class="official-inline-link" href="${escHtml(lnk.url)}" target="_blank" rel="noopener noreferrer"><span>${escHtml(lnk.label)}</span>${EXT_ICON_SVG}</a>`
                )
                .join('')}</div>`
            : ''
        }
        ${
          minutesNoteText
            ? `<span class="official-status-note${m.minutesStatus === 'pending' ? ' is-pending' : ''}">${escHtml(minutesNoteText)}</span>`
            : ''
        }
      </div>
    `
      : '';

  // Official Agenda (numbered 01, 02, ...)
  const agendaHtml = (m.agenda || []).length
    ? `
      <div class="doc-block">
        <${subTag} class="doc-subhead">${historical ? '主な構成' : '議題'}</${subTag}>
        <ol class="agenda-list">
          ${(m.agenda || [])
            .map(
              (a, i) =>
                `<li><span class="agenda-idx tabular">${String(i + 1).padStart(2, '0')}</span><span>${escHtml(a)}</span></li>`
            )
            .join('')}
        </ol>
      </div>
    `
    : '';

  // Official Documents (Normalized code | title + meaningful memo | size, >5 folded)
  const docs = m.documents || [];
  const visibleDocs = docs.slice(0, 5);
  const hiddenDocs = docs.slice(5);
  const renderDocRow = (d: { title: string; url: string; size?: string; note?: string }) => {
    const parsed = parseDocLabel(d.title);
    const memo = extractMeaningfulDocMemo(d.note);
    return `
      <a class="doc-row" href="${escHtml(d.url)}" target="_blank" rel="noopener noreferrer">
        <span class="doc-code tabular${parsed.isRef ? ' is-ref' : ''}">${escHtml(parsed.code)}</span>
        <div class="doc-row-main">
          <div class="doc-title">${escHtml(parsed.title)}</div>
          ${memo ? `<div class="doc-note">${escHtml(memo)}</div>` : ''}
        </div>
        <span class="doc-size tabular">${escHtml(d.size || 'PDF')}${EXT_ICON_SVG}</span>
      </a>
    `;
  };
  const docsHeading = historical
    ? '原資料'
    : m.councilId === 'diet-mext'
      ? `審議中継・記録<span class="doc-subhead-count tabular">${docs.length}件</span>`
      : `配付資料<span class="doc-subhead-count tabular">${docs.length}件</span>`;
  const docsHtml = docs.length
    ? `
      <div class="doc-block">
        <${subTag} class="doc-subhead">${docsHeading}</${subTag}>
        <div class="doc-list">
          ${visibleDocs.map(renderDocRow).join('')}
        </div>
        ${
          hiddenDocs.length > 0
            ? `
          <div class="doc-list doc-list-extra hidden" data-extra-docs="true">
            ${hiddenDocs.map(renderDocRow).join('')}
          </div>
          <button type="button" class="doc-more-toggle" data-toggle-extra-docs="true" data-extra-count="${hiddenDocs.length}" aria-expanded="false">
            <span>＋ ほか${hiddenDocs.length}件の資料を表示</span>
            <span aria-hidden="true">▾</span>
          </button>
        `
            : ''
        }
      </div>
    `
    : '';

  // Zone 02: Secondary AI Notes & Unofficial Reference Links (Strictly AFTER Primary Official Sources)
  const hasSummary = (m.summary || []).length > 0;
  const hasDiff = Boolean(m.diffFromPrevious?.hasDiff && (m.diffFromPrevious.points || []).length > 0);
  const hasMinutesHighlights = (m.minutesHighlights || []).length > 0;
  const hasActions = (m.actionItems || []).length > 0;
  const refLinks = m.referenceLinks || [];
  const hasAnyAi = hasSummary || hasDiff || hasMinutesHighlights || hasActions || refLinks.length > 0;

  const refLinksHtml = refLinks.length
    ? `
      <div class="ai-block">
        <${subTag} class="doc-subhead">参考リンク（民間・非公式）</${subTag}>
        <div class="doc-list">
          ${refLinks
            .map(
              (r) => `
            <a class="doc-row" href="${escHtml(r.url)}" target="_blank" rel="noopener noreferrer">
              <span class="doc-code is-ref">参考</span>
              <div class="doc-row-main">
                <div class="doc-title">${escHtml(r.title)}</div>
                ${r.note ? `<div class="doc-note">${escHtml(r.note)}</div>` : ''}
              </div>
              <span class="doc-size tabular">外部${EXT_ICON_SVG}</span>
            </a>
          `
            )
            .join('')}
        </div>
      </div>
    `
    : '';

  const aiZoneHtml = hasAnyAi
    ? `
      <section class="detail-zone detail-zone-ai" aria-label="議論のあらまし">
        <div class="zone-header">
          <div class="zone-heading-group">
            <${zoneTag} class="zone-title is-ai">議論のあらまし</${zoneTag}>
          </div>
          <span class="zone-caption">${historical ? '原資料をもとにした要約（参考）' : '公開資料・議事録をもとに自動整理（参考）'}</span>
        </div>
        ${
          m.summaryStale
            ? '<div class="ai-stale-note" role="note">要約作成後に収録情報が更新されました。最新の詳細は公式一次資料をご確認ください。</div>'
            : ''
        }

        ${
          hasSummary
            ? `
          <div class="ai-block">
            <${subTag} class="doc-subhead">要点</${subTag}>
            <ul class="prose-list">${(m.summary || []).map((s) => `<li>${escHtml(s)}</li>`).join('')}</ul>
          </div>
        `
            : ''
        }

        ${
          hasDiff
            ? `
          <div class="ai-block">
            <${subTag} class="doc-subhead">前回からの変化</${subTag}>
            ${m.diffFromPrevious?.previousRef ? `<div class="diff-ref">比較対象：${escHtml(m.diffFromPrevious.previousRef)}</div>` : ''}
            <ul class="prose-list">${(m.diffFromPrevious?.points || [])
              .map((p, idx) => {
                const ev = (m.diffFromPrevious?.evidence || []).find((e) => e.pointIndex === idx);
                const fmtSide = (label: string, side?: { title?: string; url: string; pdfPage?: number }) => {
                  if (!side?.url || !/^https?:\/\//i.test(side.url)) return '';
                  const isPdf = /\.pdf($|[?#])/i.test(side.url);
                  const href =
                    side.pdfPage && side.pdfPage >= 1 && isPdf && !side.url.includes('#')
                      ? `${side.url}#page=${side.pdfPage}`
                      : side.url;
                  const shortTitle = (side.title || '公式資料').length > 26 ? `${(side.title || '公式資料').slice(0, 26)}…` : side.title || '公式資料';
                  const pageSuffix = side.pdfPage && side.pdfPage >= 1 ? ` p.${side.pdfPage}` : '';
                  return `<span class="diff-ev-item"><span class="diff-ev-k">${label}</span><a class="diff-ev-link" href="${escHtml(href)}" target="_blank" rel="noopener noreferrer">${escHtml(shortTitle)}${escHtml(pageSuffix)}${EXT_ICON_SVG}</a></span>`;
                };
                const evParts = ev
                  ? [fmtSide('前回', ev.previous), fmtSide('今回', ev.current)].filter(Boolean)
                  : [];
                const evHtml = evParts.length
                  ? `<div class="diff-evidence">${evParts.join('<span class="diff-ev-sep" aria-hidden="true">→</span>')}</div>`
                  : '';
                return `<li>${escHtml(p)}${evHtml}</li>`;
              })
              .join('')}</ul>
          </div>
        `
            : ''
        }

        ${
          hasMinutesHighlights
            ? `
          <div class="ai-block">
            <${subTag} class="doc-subhead">議事録・要旨の主な指摘</${subTag}>
            <ul class="prose-list">${(m.minutesHighlights || []).map((h) => `<li>${escHtml(h)}</li>`).join('')}</ul>
          </div>
        `
            : ''
        }

        ${
          hasActions
            ? `
          <div class="ai-block">
            <${subTag} class="doc-subhead">確認しておきたい実務</${subTag}>
            <div class="action-list">
              ${(m.actionItems || [])
                .map(
                  (ai) => `
                <div class="action-row">
                  <span class="action-dept">${escHtml(ai.dept)}</span>
                  <span class="action-text">${escHtml(ai.action)}</span>
                  <span class="action-deadline tabular">${escHtml(ai.deadline)}</span>
                </div>
              `
                )
                .join('')}
            </div>
          </div>
        `
            : ''
        }
        ${refLinksHtml}
      </section>
    `
    : `
      <section class="detail-zone detail-zone-ai is-archive-only" aria-label="収録範囲">
        <div class="zone-header">
          <div class="zone-heading-group">
            <${zoneTag} class="zone-title is-ai">収録範囲</${zoneTag}>
          </div>
          <span class="zone-caption">${isWarp ? '国立国会図書館 WARP 過去アーカイブ収録' : '公式公開ページより自動収録'}</span>
        </div>
        <p class="muted-note">${historical ? '主な構成を抜粋しています。全文は上の原資料からご確認ください。' : 'この回次は公式の議題・配付資料・議事録リンクの一次情報のみを収録しています（自動整理は未生成）。'}</p>
      </section>
    `;

  const sourceAgency = isWarp
    ? '国立国会図書館 WARP 収録'
    : councilAgencyLabels(c).source;

  const titleClass = headingTag === 'h1' ? 'detail-h1' : 'sheet-title';
  const sessStr = sessionText(m);
  const fullLabel = m.councilFullName || m.councilName;
  const kickerHtml = fullLabel.includes(sessStr)
    ? `<span class="doc-kicker-council">${escHtml(fullLabel)}</span>`
    : `<span class="doc-kicker-council">${escHtml(fullLabel)}</span><span class="doc-kicker-sep" aria-hidden="true">·</span><span class="doc-kicker-sess tabular">${escHtml(sessStr)}</span>`;

  const hasMetaRow2 = Boolean(themeTagsHtml || deptTagsHtml);

  return `
    <div class="doc-hero">
      <div class="doc-kicker">${kickerHtml}</div>
      <${headingTag} id="${headingTag === 'h2' ? 'sheet-title' : 'detail-title'}" class="${titleClass}">${escHtml(m.headline)}</${headingTag}>

      <div class="meta-strip">
        <div class="meta-row-1">
          <span class="meta-date tabular">${escHtml(fmtDateDot(m.date))}</span>
          <span class="meta-divider" aria-hidden="true">·</span>
          ${pubStatusHtml}
          ${phaseHtml ? `<span class="meta-divider" aria-hidden="true">·</span>${phaseHtml}` : ''}
        </div>
        ${
          hasMetaRow2
            ? `
          <div class="meta-tags-grid">
            ${themeTagsHtml ? `<div class="meta-tag-row"><span class="meta-kv-label">テーマ</span><div class="meta-tag-list">${themeTagsHtml}</div></div>` : ''}
            ${deptTagsHtml ? `<div class="meta-tag-row"><span class="meta-kv-label">関係</span><div class="meta-tag-list">${deptTagsHtml}</div></div>` : ''}
          </div>
        `
            : ''
        }
      </div>
    </div>

    <section class="detail-zone detail-zone-primary" aria-label="${historical ? '原資料と構成' : '公式資料・議題'}">
      <div class="zone-header">
        <div class="zone-heading-group">
          <${zoneTag} class="zone-title">${historical ? '原資料と構成' : '公式資料・議題'}</${zoneTag}>
        </div>
        <span class="zone-caption">${escHtml(sourceAgency)}</span>
      </div>

      ${officialBarHtml}
      ${agendaHtml}
      ${docsHtml}
    </section>

    ${aiZoneHtml}
    ${headingTag === 'h2' ? `<button type="button" class="feedback-link" data-feedback data-feedback-meeting="${escHtml(m.id)}" aria-haspopup="dialog">この会議についてご意見を送る</button>` : ''}
  `;
}
