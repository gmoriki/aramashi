import { escHtml, fmtDateDot, sessionText, statusGlyphSvg } from './roadmap';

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
  diffFromPrevious?: {
    hasDiff?: boolean;
    previousRef?: string;
    points?: string[];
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
 *   across 2001–2026.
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
  const WINDOW_SIZE = 9;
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
        <span class="scrub-node-num tabular">${escHtml(isCur ? sessionText(s) : numLabel)}</span>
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
    const text = target ? (dir === 'prev' ? `${arrow} ${sessionText(target)}` : `${sessionText(target)} ${arrow}`) : dir === 'prev' ? '‹ 最初' : '最新 ›';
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

/**
 * Renders the unified meeting body for BOTH Detail Sheet Modal and Standalone Page (/meetings/[id]/):
 * 1. Formal council subtitle + Title
 * 2. Chunked 4-column Metadata Table (2x2 on mobile)
 * 3. Zone 01: Primary Official Sources FIRST (Direct links, Official Agenda, Official PDFs with >5 fold, Official Minutes)
 * 4. Zone 02: Secondary AI Notes SECOND on a calm flat surface with generous heading-to-heading breathing room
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

  const isWarp =
    m.sourceArchive === 'ndl-warp' ||
    Boolean(
      (m.materialsUrl && m.materialsUrl.includes('warp.ndl.go.jp')) ||
        (m.minutesUrl && m.minutesUrl.includes('warp.ndl.go.jp'))
    );

  // Status cell
  const pubStatusHtml =
    m.minutesStatus === 'published'
      ? `<span class="meta-pub is-published"><span class="meta-dot is-published"></span>${escHtml(m.minutesType || '議事録公開済')}</span>`
      : m.minutesStatus === 'scheduled'
        ? `<span class="meta-pub"><span class="meta-dot"></span>開催予定</span>`
        : m.minutesStatus === 'materials_only'
          ? `<span class="meta-pub is-archive"><span class="meta-dot"></span>資料のみ収録</span><span class="meta-sub">議事録未収録</span>`
          : `<span class="meta-pub is-pending"><span class="meta-dot is-pending"></span>資料公開</span><span class="meta-sub">議事録未公開</span>`;

  // Phase cell
  const phaseIdx = m.phase ? phases.indexOf(m.phase) : -1;
  const phaseHtml = m.phase
    ? `<span class="meta-phase">${statusGlyphSvg(phaseIdx)}<span>${escHtml(m.phase)}</span></span>`
    : `<span class="meta-muted">—</span>`;

  // Themes & departments cell
  const themeLinks = (m.themes || [])
    .map((slug) => {
      const t = themeBySlug.get(slug);
      return t
        ? `<a class="text-link" href="${escHtml(joinBase(`/themes/${slug}/`))}">${escHtml(t.shortTitle)}</a>`
        : '';
    })
    .filter(Boolean)
    .join('<span class="meta-sep"> / </span>');
  const deptSub = (m.departments || []).length
    ? `<span class="meta-sub">${escHtml((m.departments || []).join('、'))}</span>`
    : '';

  // Official direct links bar
  const officialBtns: string[] = [];
  if (m.materialsUrl) {
    officialBtns.push(
      `<a class="src-btn is-primary" href="${escHtml(m.materialsUrl)}" target="_blank" rel="noopener noreferrer"><span>公式配付資料ページ</span>${EXT_ICON_SVG}</a>`
    );
  }
  if (m.minutesUrl) {
    officialBtns.push(
      `<a class="src-btn${!m.materialsUrl ? ' is-primary' : ''}" href="${escHtml(m.minutesUrl)}" target="_blank" rel="noopener noreferrer"><span>公式${escHtml(m.minutesType || '議事録')}</span>${EXT_ICON_SVG}</a>`
    );
  }
  if (m.noticeUrl) {
    officialBtns.push(
      `<a class="src-btn" href="${escHtml(m.noticeUrl)}" target="_blank" rel="noopener noreferrer"><span>開催案内</span>${EXT_ICON_SVG}</a>`
    );
  }
  if (c?.indexUrl) {
    const idxLabel = m.councilId === 'diet-mext' ? '国会会議録検索（公式）' : `${c.name} トップ`;
    officialBtns.push(
      `<a class="src-btn${!m.materialsUrl && !m.minutesUrl ? ' is-primary' : ''}" href="${escHtml(c.indexUrl)}" target="_blank" rel="noopener noreferrer"><span>${escHtml(idxLabel)}</span>${EXT_ICON_SVG}</a>`
    );
  }

  // Official Agenda
  const agendaHtml = (m.agenda || []).length
    ? `
      <div class="doc-block">
        <h3 class="doc-subhead">公式議題</h3>
        <ol class="prose-list">${(m.agenda || []).map((a) => `<li>${escHtml(a)}</li>`).join('')}</ol>
      </div>
    `
    : '';

  // Official Documents (Top 5 visible by default, rest disclosed inline on 1 tap/click)
  const docs = m.documents || [];
  const visibleDocs = docs.slice(0, 5);
  const hiddenDocs = docs.slice(5);
  const renderDocRow = (d: { title: string; url: string; size?: string; note?: string }) => `
    <a class="doc-row" href="${escHtml(d.url)}" target="_blank" rel="noopener noreferrer">
      <div class="doc-row-main">
        <div class="doc-title">${escHtml(d.title)}</div>
        ${d.note ? `<div class="doc-note">編集メモ：${escHtml(d.note)}</div>` : ''}
      </div>
      <span class="doc-size tabular">${escHtml(d.size || 'PDF')}${EXT_ICON_SVG}</span>
    </a>
  `;
  const docsHeading = m.councilId === 'diet-mext' ? `公式審議中継・記録（${docs.length}件）` : `公式配付資料（全${docs.length}件）`;
  const docsHtml = docs.length
    ? `
      <div class="doc-block">
        <h3 class="doc-subhead">${docsHeading}</h3>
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

  // Official Minutes (Primary official link & publication status only; editorial highlights live in Zone 02)
  const minutesHtml = `
    <div class="doc-block">
      <h3 class="doc-subhead">公式${escHtml(m.minutesType || '議事録')}</h3>
      ${
        m.minutesStatus === 'published'
          ? `${
              m.minutesUrl
                ? `<p class="minutes-link-row"><a class="text-link inline-ext-link" href="${escHtml(m.minutesUrl)}" target="_blank" rel="noopener noreferrer"><span>${isWarp ? '国立国会図書館 WARP で' : m.councilId === 'diet-mext' ? '' : '文部科学省 '}公式${escHtml(m.minutesType || '議事録')}を開く</span>${EXT_ICON_SVG}</a></p>`
                : '<p class="muted-note">公式議事録が公開されています（直リンク未収録）。</p>'
            }`
          : m.minutesStatus === 'scheduled'
            ? '<p class="muted-note">開催予定の会議です。配付資料・議事録は公開後に追記されます。</p>'
            : m.minutesStatus === 'materials_only'
              ? '<p class="muted-note">過去アーカイブから配付資料ページのみ収録しています（議事録リンクは未収録）。</p>'
              : m.councilId === 'diet-mext'
                ? '<p class="muted-note">公式会議録（国会会議録検索システム）の公開前です。上記の公式審議中継アーカイブをご参照ください。</p>'
                : '<p class="muted-note">議事録はまだ公開されていません。開催時に公開された公式配付資料を先に掲載しています。</p>'
      }
    </div>
  `;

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
        <h3 class="doc-subhead">参考リンク（民間・非公式）</h3>
        <div class="doc-list">
          ${refLinks
            .map(
              (r) => `
            <a class="doc-row" href="${escHtml(r.url)}" target="_blank" rel="noopener noreferrer">
              <div class="doc-row-main">
                <div class="doc-title">${escHtml(r.title)}</div>
                ${r.note ? `<div class="doc-note">${escHtml(r.note)}</div>` : ''}
              </div>
              <span class="doc-size tabular">参考${EXT_ICON_SVG}</span>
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
      <section class="detail-zone detail-zone-ai" aria-label="AIによる整理メモ">
        <div class="zone-header">
          <span class="zone-badge is-ai">02 · AIによる整理メモ（参考）</span>
          <span class="zone-caption">公式配付資料・議事録をもとに自動整理</span>
        </div>

        ${
          hasSummary
            ? `
          <div class="ai-block">
            <h3 class="doc-subhead">要点</h3>
            <ul class="prose-list">${(m.summary || []).map((s) => `<li>${escHtml(s)}</li>`).join('')}</ul>
          </div>
        `
            : ''
        }

        ${
          hasDiff
            ? `
          <div class="ai-block">
            <h3 class="doc-subhead">前回からの変化</h3>
            ${m.diffFromPrevious?.previousRef ? `<div class="diff-ref">比較対象：${escHtml(m.diffFromPrevious.previousRef)}</div>` : ''}
            <ul class="prose-list">${(m.diffFromPrevious?.points || []).map((p) => `<li>${escHtml(p)}</li>`).join('')}</ul>
          </div>
        `
            : ''
        }

        ${
          hasMinutesHighlights
            ? `
          <div class="ai-block">
            <h3 class="doc-subhead">議事録・要旨の主な指摘（二次整理）</h3>
            <ul class="prose-list">${(m.minutesHighlights || []).map((h) => `<li>${escHtml(h)}</li>`).join('')}</ul>
          </div>
        `
            : ''
        }

        ${
          hasActions
            ? `
          <div class="ai-block">
            <h3 class="doc-subhead">確認しておきたい実務</h3>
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
          <span class="zone-badge is-ai">収録メモ</span>
          <span class="zone-caption">${isWarp ? '国立国会図書館 WARP 過去アーカイブ収録' : '公式公開ページより自動収録'}</span>
        </div>
        <p class="muted-note">この回次は公式の議題・配付資料・議事録リンクの一次情報のみを収録しています（AI整理メモは未生成）。</p>
      </section>
    `;

  const sourceAgency =
    m.councilId === 'csti-plenary'
      ? '内閣府 公開資料'
      : m.councilId === 'kyouiku-mirai' || m.councilId === 'digital-gyozai'
        ? '内閣官房 公開資料'
        : m.councilId === 'zaisei-shingi'
          ? '財務省 公開資料'
          : '文部科学省 公開資料';
  const sourceTag = isWarp
    ? '01 · 公式の一次情報（国立国会図書館 WARP 収録）'
    : m.councilId === 'diet-mext'
      ? '01 · 公式の一次情報（国会会議録・公式審議記録）'
      : `01 · 公式の一次情報（${sourceAgency}）`;

  const titleClass = headingTag === 'h1' ? 'detail-h1' : 'sheet-title';
  const sessStr = sessionText(m);
  const fullLabel = m.councilFullName || m.councilName;
  const kickerText = fullLabel.includes(sessStr) ? fullLabel : `${fullLabel} ${sessStr}`;

  return `
    <div class="doc-hero">
      <div class="doc-kicker-row">
        <div class="doc-kicker">${escHtml(kickerText)}</div>
        <div class="doc-ai-tools no-print">
          <button
            type="button"
            class="md-copy-btn"
            data-copy-md="${escHtml(joinBase(`/md/meetings/${m.id}.md`))}"
            title="手元のAIや議事メモにそのまま貼れる出典URL付きMarkdownをコピー"
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.4" stroke="currentColor" stroke-width="1.35" />
              <path d="M10.5 5.5V3.8C10.5 3.1 9.9 2.5 9.2 2.5H3.8C3.1 2.5 2.5 3.1 2.5 3.8V9.2C2.5 9.9 3.1 10.5 3.8 10.5H5.5" stroke="currentColor" stroke-width="1.35" />
            </svg>
            <span data-copy-md-label>AI用Markdownをコピー</span>
          </button>
          <a
            class="md-raw-link tabular"
            href="${escHtml(joinBase(`/md/meetings/${m.id}.md`))}"
            target="_blank"
            rel="noopener noreferrer"
            title="クリーンMarkdown（.md）を別タブで開く"
          >.md</a>
        </div>
      </div>
      <${headingTag} id="${headingTag === 'h2' ? 'sheet-title' : 'detail-title'}" class="${titleClass}">${escHtml(m.headline)}</${headingTag}>

      <div class="meta-table-wrap">
        <div class="meta-cell">
          <div class="meta-th">開催日</div>
          <div class="meta-td tabular meta-date">${escHtml(fmtDateDot(m.date))}</div>
        </div>
        <div class="meta-cell">
          <div class="meta-th">公開状況</div>
          <div class="meta-td">${pubStatusHtml}</div>
        </div>
        <div class="meta-cell">
          <div class="meta-th">ステータス</div>
          <div class="meta-td">${phaseHtml}</div>
        </div>
        <div class="meta-cell">
          <div class="meta-th">テーマ・関係分野</div>
          <div class="meta-td">${themeLinks || '<span class="meta-muted">—</span>'}${deptSub}</div>
        </div>
      </div>
    </div>

    <section class="detail-zone detail-zone-primary" aria-label="公式の一次情報">
      <div class="zone-header">
        <span class="zone-badge">${escHtml(sourceTag)}</span>
        <span class="zone-caption">原本を先に確認できます</span>
      </div>

      ${officialBtns.length ? `<div class="src-btn-row">${officialBtns.join('')}</div>` : ''}
      ${agendaHtml}
      ${docsHtml}
      ${minutesHtml}
    </section>

    ${aiZoneHtml}
  `;
}
