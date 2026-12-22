import { scheduledLabel } from './roadmap';
import { initLpGalaxy, type LpGalaxyController } from './lpGalaxyEngine';
import {
  initMobileFlowCanvas,
  type MobileFlowController,
  type MobileFlowMode,
  type MobileFlowSkin,
} from './mobileFlowCanvas';
import {
  bindSearchInput,
  searchFeedbackLink,
  pageLookup,
  pageMatches,
  extraEntryHaystack,
  fetchSearchExtra,
  findExtraMatchReason,
  matchesSearchTokens,
  normSearchText,
  tokenizeSearchQuery,
  type SearchExtraMap,
} from './meetingSearch';

interface MobDoc {
  title: string;
  url: string;
}

interface MobMeeting {
  id: string;
  date: string;
  mmdd: string;
  short: string;
  councilLabel: string;
  councilName: string;
  status: string;
  amber: boolean;
  headline: string;
  themes: string[];
  summary: string[];
  summaryStale?: boolean;
  diff: string[];
  agenda: string[];
  docs: MobDoc[];
  docCount: number;
  primaryUrl: string;
  detailUrl: string;
  needsFullFetch?: boolean;
}

interface MobSearchExtra {
  id: string;
  date: string;
  councilName: string;
  headline: string;
  agenda?: string[];
}

interface SlimMobPayload {
  base: string;
  archiveUrl: string;
  councilCount?: number;
  defaultIdx: number;
  horizon: MobMeeting[];
  links: {
    updates: string;
    themes: string;
    about: string;
    terms: string;
    timelineCanonical: string;
    mcpUrl: string;
    llmsUrl: string;
    skillCmd: string;
    githubUrl: string;
  };
}

interface FullMobPayload extends SlimMobPayload {
  feed: MobMeeting[];
  recentSearchExtras: MobSearchExtra[];
  themes: { slug: string; shortTitle: string; title: string; href: string }[];
  councils: { id: string; name: string; shortLabel: string; meetingCount: number }[];
}

const STATUS_NAMES = ['published', 'pending', 'materials_only', 'scheduled'];

function statusMeta(status: string, date: string): { label: string; amber: boolean } {
  if (status === 'pending') return { label: '資料公開', amber: true };
  if (status === 'scheduled') return { label: scheduledLabel(date), amber: true };
  if (status === 'materials_only') return { label: '資料のみ', amber: false };
  return { label: '議事録済', amber: false };
}

function formatMmDd(iso: string): string {
  if (!iso || iso.length < 10) return iso || '';
  return `${iso.slice(5, 7)}.${iso.slice(8, 10)}`;
}

function shortCouncilLabel(shortLabel: string, councilName: string): string {
  const raw = (shortLabel || councilName || '')
    .replace(/^中教審\s*/, '')
    .replace(/^文科省\s*/, '')
    .replace(/^財務省\s*/, '')
    .replace(/^国会\s*/, '国会');
  const trimmed = raw.replace(/(部会|委員会|会議|分科会|検討会|小委員会|WG).*$/, '').trim() || raw;
  return trimmed.length > 5 ? trimmed.slice(0, 5) : trimmed;
}

function hydrateFromWorkspace(slim: SlimMobPayload): FullMobPayload {
  const base = slim.base.endsWith('/') ? slim.base : `${slim.base}/`;
  const joinBase = (p: string) => `${base}${p.replace(/^\//, '')}`;
  const wsEl = document.getElementById('workspace-data');
  let ws: any = null;
  if (wsEl?.textContent) {
    try {
      ws = JSON.parse(wsEl.textContent);
    } catch {}
  }

  const horizonById = new Map(slim.horizon.map((m) => [m.id, m]));
  const themes: FullMobPayload['themes'] = Array.isArray(ws?.themes)
    ? ws.themes.map((t: any) => ({
        slug: t.slug,
        shortTitle: t.shortTitle,
        title: t.title,
        href: joinBase(`/themes/${t.slug}/`),
      }))
    : [];
  const councils: FullMobPayload['councils'] = Array.isArray(ws?.councils)
    ? ws.councils.map((c: any) => ({
        id: c.id,
        name: c.name,
        shortLabel: c.shortLabel || '',
        meetingCount: c.meetingCount || 0,
      }))
    : [];

  const packed: any[] = Array.isArray(ws?.packedMeetings) ? ws.packedMeetings : [];
  const unpacked = packed
    .map((row) => {
      const c = ws.councils?.[row[1]] || {};
      const stRaw = row[9];
      const stStr = typeof stRaw === 'number' ? STATUS_NAMES[stRaw] || 'published' : String(stRaw || 'published');
      const tIdxs: number[] = Array.isArray(row[8]) ? row[8] : [];
      const diffTuple = row[14];
      const sessionNum = Number(row[2] || 0);
      const councilName = c.name || '';
      const id = String(row[0] || '');
      const date = String(row[4] || '');
      const st = statusMeta(stStr, date);
      return {
        id,
        date,
        mmdd: formatMmDd(date),
        short: shortCouncilLabel(c.shortLabel || '', councilName),
        councilLabel: sessionNum > 0 ? `${councilName} 第${sessionNum}回` : councilName,
        councilName,
        status: st.label,
        amber: st.amber,
        headline: String(row[5] || ''),
        themes: tIdxs.map((ti) => ws.themes?.[ti]?.slug).filter(Boolean),
        summary: row[13] ? [String(row[13])] : [],
        summaryStale: Boolean(row[18]),
        diff: diffTuple && diffTuple[1] ? [String(diffTuple[1])] : [],
        agenda: Array.isArray(row[12]) ? row[12] : [],
        docs: [] as MobDoc[],
        docCount: Number(row[11] || 0),
        primaryUrl: c.indexUrl || '',
        detailUrl: joinBase(`/meetings/${id}/`),
        needsFullFetch: true,
      } as MobMeeting;
    })
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));

  const feed: MobMeeting[] = unpacked.slice(0, 48).map((m) => horizonById.get(m.id) || m);
  const recentSearchExtras: MobSearchExtra[] = unpacked.slice(48).map((m) => ({
    id: m.id,
    date: m.date,
    councilName: m.councilName,
    headline: m.headline,
  }));

  return {
    ...slim,
    feed: feed.length ? feed : slim.horizon,
    recentSearchExtras,
    themes,
    councils,
  };
}

let mounted = false;
let currentApplySkin: ((skin: MobileFlowSkin) => void) | null = null;
let currentGetSkin: (() => MobileFlowSkin) | null = null;

export function bootMobileAppShell(): void {
  if (mounted) {
    if (currentApplySkin && currentGetSkin) currentApplySkin(currentGetSkin());
    return;
  }

  const shell = document.getElementById('mobile-app-shell');
  const dataEl = document.getElementById('mob-app-data');
  if (!shell || !dataEl) return;
  mounted = true;

  const slimPayload = JSON.parse(dataEl.textContent || '{}') as SlimMobPayload;
  const payload = hydrateFromWorkspace(slimPayload);
  const SKIN_KEY = 'aramashi:mobile-skin:v1';

  let galaxyCtrl: LpGalaxyController | null = null;
  let flowCtrl: MobileFlowController | null = null;
  let assembled = false;
  let activeIdx = payload.defaultIdx ?? Math.max(0, payload.horizon.length - 1);
  let curTopic = 'all';
  let archiveCache: MobSearchExtra[] | null = null;
  let archiveLoading = false;
  const fullDetailCache = new Map<string, MobMeeting>();
  let activeDetailId: string | null = null;

  function esc(s: string): string {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function copyText(text: string): Promise<boolean> {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }

  function applySkin(skin: MobileFlowSkin): void {
    shell!.setAttribute('data-mobile-skin', skin);
    try {
      localStorage.setItem(SKIN_KEY, skin);
    } catch {}
    flowCtrl?.setSkin(skin);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', skin === 'paper' ? '#edf1ea' : '#081c14');
    }
  }

  function getSkin(): 'evergreen' | 'paper' {
    try {
      const saved = localStorage.getItem(SKIN_KEY);
      if (saved === 'paper' || saved === 'evergreen') return saved;
    } catch {}
    return 'evergreen';
  }

  currentApplySkin = applySkin;
  currentGetSkin = getSkin;
  applySkin(getSkin());

  // 1. Mount Real 銀河 → 大学 Canvas Engine
  const galaxyCanvas = document.getElementById('mob-galaxy-canvas') as HTMLCanvasElement | null;
  const galaxyBtn = document.getElementById('mob-galaxy-btn');
  if (galaxyCanvas) {
    galaxyCtrl = initLpGalaxy(galaxyCanvas, false);
    galaxyBtn?.setAttribute('data-canvas-ready', 'true');
  }
  galaxyBtn?.addEventListener('click', () => {
    assembled = !assembled;
    galaxyBtn.setAttribute('aria-pressed', String(assembled));
    galaxyCtrl?.setAssembled(assembled);
  });

  // 2. Mount Borderless Voxel-Morph Flow Canvas + Animated Diff Tabs on PC・AI Tab
  const bridgeWrap = document.getElementById('mob-bridge-wrap');
  const flowCanvas = document.getElementById('mob-flow-canvas') as HTMLCanvasElement | null;
  const flowStage = document.getElementById('mob-flow-stage');
  const tabInkEl = document.getElementById('mob-bridge-tab-ink');
  const bmodeBtns = Array.from(shell.querySelectorAll<HTMLButtonElement>('[data-mob-bmode]'));
  const decks = Array.from(shell.querySelectorAll<HTMLElement>('[data-mob-deck]'));
  let curBridgeMode: MobileFlowMode = 'pc';

  function syncBridgeTabInk(animate: boolean): void {
    if (!tabInkEl) return;
    const activeBtn = bmodeBtns.find((b) => b.getAttribute('data-mob-bmode') === curBridgeMode);
    if (!activeBtn || activeBtn.offsetWidth === 0) return;
    if (!animate) tabInkEl.classList.add('no-anim');
    tabInkEl.style.width = `${activeBtn.offsetWidth}px`;
    tabInkEl.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
    if (!animate) {
      void tabInkEl.offsetWidth;
      tabInkEl.classList.remove('no-anim');
    }
  }

  function setBridgeMode(mode: MobileFlowMode, animate = true): void {
    const next: MobileFlowMode = mode === 'ai' ? 'ai' : 'pc';
    const prev = curBridgeMode;
    curBridgeMode = next;

    bridgeWrap?.setAttribute('data-bridge-mode', next);
    bmodeBtns.forEach((b) => b.setAttribute('aria-selected', String(b.getAttribute('data-mob-bmode') === next)));
    syncBridgeTabInk(animate);

    const enterCls = next === 'ai' ? 'is-enter-right' : 'is-enter-left';
    decks.forEach((d) => {
      const isMatch = d.getAttribute('data-mob-deck') === next;
      d.classList.remove('is-enter-right', 'is-enter-left');
      d.hidden = !isMatch;
      if (isMatch && animate && prev !== next) {
        void d.offsetWidth;
        d.classList.add(enterCls);
      }
    });
    flowCtrl?.setMode(next);
  }

  function ensureFlowCanvas(): void {
    const skin: MobileFlowSkin = shell!.getAttribute('data-mobile-skin') === 'paper' ? 'paper' : 'evergreen';
    if (!flowCtrl && flowCanvas) {
      const count = payload.councilCount || payload.councils.length || 72;
      flowCtrl = initMobileFlowCanvas(flowCanvas, curBridgeMode, skin, count);
    } else {
      flowCtrl?.setSkin(skin);
      flowCtrl?.setMode(curBridgeMode);
    }
  }

  bmodeBtns.forEach((b) => {
    b.addEventListener('click', () => {
      ensureFlowCanvas();
      setBridgeMode(b.getAttribute('data-mob-bmode') === 'ai' ? 'ai' : 'pc', true);
    });
  });

  flowStage?.addEventListener('click', () => {
    ensureFlowCanvas();
    setBridgeMode(curBridgeMode === 'pc' ? 'ai' : 'pc', true);
  });

  window.addEventListener('resize', () => syncBridgeTabInk(false), { passive: true });
  document.fonts?.ready?.then(() => syncBridgeTabInk(false));

  // 3. Horizon Wire Scrubber
  const wireTrack = document.getElementById('mob-wire-track');
  const wireNodes = document.getElementById('mob-wire-nodes');
  const wireLabels = document.getElementById('mob-wire-labels');
  const bigDateEl = document.getElementById('mob-big-date');
  const bigStatusEl = document.getElementById('mob-big-status');
  const focusCouncilEl = document.getElementById('mob-focus-council');
  const focusHeadlineEl = document.getElementById('mob-focus-headline');

  function selectHorizon(idx: number, converge: boolean): void {
    if (!payload.horizon.length) return;
    activeIdx = Math.max(0, Math.min(payload.horizon.length - 1, idx));
    const s = payload.horizon[activeIdx];
    if (bigDateEl) bigDateEl.textContent = s.mmdd;
    if (bigStatusEl) {
      bigStatusEl.innerHTML = `<span class="mob-status-dot" aria-hidden="true"></span><span>${esc(s.status)}</span>`;
      bigStatusEl.className = `mob-big-tag${s.amber ? '' : ' is-normal'}`;
    }
    if (focusCouncilEl) focusCouncilEl.textContent = s.councilLabel;
    if (focusHeadlineEl) focusHeadlineEl.textContent = s.headline;
    wireTrack?.setAttribute('aria-valuenow', String(activeIdx + 1));

    if (wireNodes) {
      const dots = wireNodes.querySelectorAll('.mob-wire-dot');
      dots.forEach((d, i) => d.classList.toggle('is-active', i === activeIdx));
    }
    if (wireLabels) {
      const btns = wireLabels.querySelectorAll<HTMLButtonElement>('[data-mob-stop]');
      btns.forEach((b, i) => b.setAttribute('aria-pressed', String(i === activeIdx)));
    }
    if (converge && !assembled) {
      assembled = true;
      galaxyBtn?.setAttribute('aria-pressed', 'true');
      galaxyCtrl?.setAssembled(true);
    }
  }

  wireLabels?.querySelectorAll<HTMLButtonElement>('[data-mob-stop]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-mob-stop') || 0);
      selectHorizon(idx, true);
    });
  });

  if (wireTrack) {
    let dragging = false;
    const scrubFromX = (clientX: number): void => {
      const rect = wireTrack.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(0.999, (clientX - rect.left) / rect.width));
      const idx = Math.floor(ratio * payload.horizon.length);
      if (idx !== activeIdx) selectHorizon(idx, true);
    };
    wireTrack.addEventListener('pointerdown', (e) => {
      dragging = true;
      wireTrack.setPointerCapture(e.pointerId);
      scrubFromX(e.clientX);
    });
    wireTrack.addEventListener('pointermove', (e) => {
      if (dragging) scrubFromX(e.clientX);
    });
    wireTrack.addEventListener('pointerup', () => {
      dragging = false;
    });
    wireTrack.addEventListener('pointercancel', () => {
      dragging = false;
    });
  }

  // 4. Feed Tab (読む)
  const feedListEl = document.getElementById('mob-feed-list');
  const topicBtns = Array.from(shell.querySelectorAll<HTMLButtonElement>('[data-mob-topic]'));

  function renderFeed(): void {
    if (!feedListEl) return;
    const items = payload.feed.filter((m) => curTopic === 'all' || m.themes.includes(curTopic));
    if (!items.length) {
      feedListEl.innerHTML = `<p class="mob-sheet-p" style="padding:24px 0">該当する直近の会議はありません。</p>`;
      return;
    }
    feedListEl.innerHTML = items
      .map(
        (m) => `
      <button type="button" class="mob-feed-row" data-mob-mid="${esc(m.id)}">
        <div class="mob-fr-top">
          <span class="mono">${esc(m.mmdd)} · ${esc(m.councilLabel)}</span>
          ${m.amber ? `<span class="mob-fr-amber">${esc(m.status)}</span>` : ''}
        </div>
        <div class="mob-fr-title">${esc(m.headline)}</div>
        ${m.summary[0] ? `<div class="mob-fr-sum">${esc(m.summary[0])}</div>` : ''}
      </button>`,
      )
      .join('');
  }

  feedListEl?.addEventListener('click', (e) => {
    const row = (e.target as Element | null)?.closest<HTMLButtonElement>('[data-mob-mid]');
    if (!row) return;
    const mid = row.getAttribute('data-mob-mid');
    const found = payload.feed.find((m) => m.id === mid) || payload.horizon.find((m) => m.id === mid);
    if (found) openDetailSheet(found);
  });

  topicBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      curTopic = btn.getAttribute('data-mob-topic') || 'all';
      topicBtns.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      renderFeed();
    });
  });

  // 5. Floating Pill Dock Navigation
  const tabBtns = Array.from(shell.querySelectorAll<HTMLButtonElement>('[data-mob-tab]'));
  const panels = Array.from(shell.querySelectorAll<HTMLElement>('[data-mob-panel]'));

  function switchTab(name: 'now' | 'read' | 'bridge'): void {
    tabBtns.forEach((b) => b.setAttribute('aria-selected', String(b.getAttribute('data-mob-tab') === name)));
    panels.forEach((p) => p.classList.toggle('hidden', p.getAttribute('data-mob-panel') !== name));
    if (name === 'bridge') {
      requestAnimationFrame(() => {
        syncBridgeTabInk(false);
        ensureFlowCanvas();
      });
    }
  }

  tabBtns.forEach((b) => {
    b.addEventListener('click', () => {
      const t = b.getAttribute('data-mob-tab');
      if (t === 'now' || t === 'read' || t === 'bridge') switchTab(t);
    });
  });

  const params = new URLSearchParams(window.location.search);
  const qView = params.get('view');
  const qTab = params.get('tab');
  const qMode = params.get('mode');
  const qTheme = params.get('theme');
  if (qTab === 'bridge' || qView === 'visuals') {
    switchTab('bridge');
    const initialBridgeMode: MobileFlowMode = qMode === 'ai' ? 'ai' : 'pc';
    requestAnimationFrame(() => {
      ensureFlowCanvas();
      setBridgeMode(initialBridgeMode, false);
    });
  } else if (qTab === 'read' || qTheme) {
    if (qTheme && payload.themes.some((t) => t.slug === qTheme)) {
      curTopic = qTheme;
      topicBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.getAttribute('data-mob-topic') === curTopic)));
    }
    switchTab('read');
  }

  // 6. Clipboard Copy Handlers on PC・AI Tab
  function openCopyFallbackSheet(text: string): void {
    openSheet(`
      <div class="mob-sheet-head">
        <span class="mob-sheet-kicker">手動コピー</span>
        <button type="button" class="mob-sheet-close" data-mob-close aria-label="閉じる">×</button>
      </div>
      <p class="mob-sheet-p">クリップボードへの自動コピーに失敗しました。下の文字列を選択してコピーしてください。</p>
      <input id="mob-copy-fallback-input" class="mob-sheet-input mono" type="text" readonly value="${esc(text)}" data-mob-autofocus />
    `);
    const inp = document.getElementById('mob-copy-fallback-input') as HTMLInputElement | null;
    if (inp) {
      inp.focus();
      inp.select();
    }
  }

  shell.querySelectorAll<HTMLButtonElement>('[data-mob-copy-row]').forEach((btn) => {
    const lbl = btn.querySelector<HTMLElement>('[data-mob-copy-lbl]');
    if (!lbl) return;
    const orig = lbl.textContent || 'コピー';
    btn.addEventListener('click', async () => {
      const val = btn.getAttribute('data-mob-copy-row') || '';
      const ok = await copyText(val);
      if (ok) {
        lbl.textContent = 'コピー済';
      } else {
        lbl.textContent = 'コピー失敗';
        openCopyFallbackSheet(val);
      }
      setTimeout(() => {
        lbl.textContent = orig;
      }, 1500);
    });
  });

  const pcCopyBtn = document.getElementById('mob-copy-pc-url');
  pcCopyBtn?.addEventListener('click', async () => {
    const sp = pcCopyBtn.querySelector('span');
    const orig = sp?.textContent || 'URLコピー';
    const ok = await copyText(payload.links.timelineCanonical);
    if (ok) {
      if (sp) sp.textContent = 'コピー済';
    } else {
      if (sp) sp.textContent = 'コピー失敗';
      openCopyFallbackSheet(payload.links.timelineCanonical);
    }
    setTimeout(() => {
      if (sp) sp.textContent = orig;
    }, 1500);
  });

  const FORCE_DESKTOP_KEY = 'aramashi:force-desktop:v1';
  function enableDesktopSite(persist = true): void {
    if (persist) {
      try {
        localStorage.setItem(FORCE_DESKTOP_KEY, 'true');
      } catch {}
    }
    document.documentElement.setAttribute('data-force-desktop', 'true');
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', '#165940');
    window.dispatchEvent(new CustomEvent('aramashi-force-desktop'));
    requestAnimationFrame(() => {
      window.dispatchEvent(new Event('resize'));
    });
  }

  document.getElementById('mob-switch-desktop-btn')?.addEventListener('click', () => enableDesktopSite(true));

  // 7. Slide-Up Sheet Engine (Detail / Full Search / Menu)
  const sheetWrap = document.getElementById('mob-sheet-wrap') as HTMLElement | null;
  const sheetContent = document.getElementById('mob-sheet-content') as HTMLElement | null;
  let lastSheetTrigger: HTMLElement | null = null;

  function setSheetBackgroundInert(inert: boolean): void {
    if (!shell || !sheetWrap) return;
    Array.from(shell.children).forEach((child) => {
      if (child !== sheetWrap && child instanceof HTMLElement) {
        child.inert = inert;
      }
    });
  }

  function getSheetFocusables(): HTMLElement[] {
    if (!sheetContent) return [];
    const sel =
      'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.from(sheetContent.querySelectorAll<HTMLElement>(sel)).filter(
      (el) => !el.hasAttribute('hidden') && el.offsetParent !== null,
    );
  }

  let cancelSearch: (() => void) | undefined;

  function closeSheet(): void {
    if (!sheetWrap?.classList.contains('is-open')) return;
    activeDetailId = null;
    sheetWrap.classList.remove('is-open');
    cancelSearch?.();
    cancelSearch = undefined;
    sheetWrap.setAttribute('aria-hidden', 'true');
    sheetWrap.inert = true;
    setSheetBackgroundInert(false);
    const toFocus = lastSheetTrigger;
    lastSheetTrigger = null;
    if (toFocus && toFocus.isConnected) {
      requestAnimationFrame(() => toFocus.focus());
    }
  }

  function openSheet(innerHtml: string): void {
    if (!sheetWrap || !sheetContent) return;
    if (!sheetWrap.classList.contains('is-open')) {
      const active = document.activeElement;
      lastSheetTrigger =
        active instanceof HTMLElement && !sheetWrap.contains(active) ? active : null;
    }
    cancelSearch?.();
    cancelSearch = undefined;
    sheetContent.setAttribute('tabindex', '-1');
    sheetContent.innerHTML = `<div class="mob-sheet-handle" aria-hidden="true"></div>` + innerHtml;
    setSheetBackgroundInert(true);
    sheetWrap.inert = false;
    sheetWrap.classList.add('is-open');
    sheetWrap.setAttribute('aria-hidden', 'false');
    sheetContent.querySelectorAll('[data-mob-close]').forEach((el) => el.addEventListener('click', closeSheet));
    requestAnimationFrame(() => {
      const autoFocusEl = sheetContent.querySelector<HTMLElement>('[data-mob-autofocus], #mob-search-input');
      const closeBtn = sheetContent.querySelector<HTMLElement>('[data-mob-close]');
      const target = autoFocusEl || closeBtn || getSheetFocusables()[0] || sheetContent;
      target.focus();
    });
  }

  sheetWrap?.addEventListener('click', (e) => {
    if (e.target === sheetWrap) closeSheet();
  });

  document.addEventListener('keydown', (e) => {
    if (!sheetWrap?.classList.contains('is-open')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeSheet();
      return;
    }
    if (e.key === 'Tab') {
      const focusables = getSheetFocusables();
      if (!focusables.length) {
        e.preventDefault();
        sheetContent?.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const cur = document.activeElement;
      if (e.shiftKey) {
        if (cur === first || !sheetContent?.contains(cur)) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (cur === last || !sheetContent?.contains(cur)) {
          e.preventDefault();
          first.focus();
        }
      }
    }
  });

  function renderDetailSheetHtml(m: MobMeeting): string {
    const points = m.summary.length ? m.summary : m.agenda;
    const docsHtml = m.docs.length
      ? `<div class="mob-sheet-sec-k">公式配付資料（${m.docCount}件）</div>
         <div class="mob-sheet-docs">
           ${m.docs
             .map(
               (d) =>
                 `<a class="mob-sheet-doc" href="${esc(d.url)}" target="_blank" rel="noopener noreferrer"><span>${esc(d.title)}</span><svg class="ext-ico" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 2.5h5v5"/><path d="M9.5 2.5L4 8"/></svg></a>`,
             )
             .join('')}
         </div>`
      : '';
    const diffHtml = m.diff.length
      ? `<div class="mob-sheet-sec-k">前回からの変化</div><ul class="mob-sheet-ul">${m.diff.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>`
      : '';

    const primaryCta = m.primaryUrl
      ? `<a class="mob-sheet-cta" href="${esc(m.primaryUrl)}" target="_blank" rel="noopener noreferrer"><span>公式ページをひらく</span><svg class="ext-ico" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 2.5h5v5"/><path d="M9.5 2.5L4 8"/></svg></a>`
      : `<a class="mob-sheet-cta" href="${esc(m.detailUrl)}">会議ページをひらく</a>`;

    return `
      <div class="mob-sheet-head">
        <span class="mob-sheet-kicker mono">${esc(m.date)} · ${esc(m.status)}</span>
        <button type="button" class="mob-sheet-close" data-mob-close aria-label="閉じる">×</button>
      </div>
      <h3 class="mob-sheet-h">${esc(m.headline)}</h3>
      <p class="mob-sheet-p">${esc(m.councilLabel)}</p>
      ${m.summaryStale ? '<p class="mob-sheet-stale" role="note">要約作成後に収録情報が更新されました。公式資料で最新の内容をご確認ください。</p>' : ''}
      ${points.length ? `<ul class="mob-sheet-ul">${points.map((pt) => `<li>${esc(pt)}</li>`).join('')}</ul>` : ''}
      ${diffHtml}
      ${docsHtml}
      ${primaryCta}
      <div class="mob-sheet-sub-row">
        <a class="mob-sheet-sub-btn" href="${esc(m.detailUrl)}">詳細ページ</a>
        <button type="button" class="mob-sheet-sub-btn" id="mob-sheet-go-pcai">PC・AI</button>
      </div>
      <button type="button" class="feedback-link" data-feedback data-feedback-meeting="${esc(m.id)}" aria-haspopup="dialog">この会議についてご意見を送る</button>
    `;
  }

  function wireDetailSheetBtns(): void {
    document.getElementById('mob-sheet-go-pcai')?.addEventListener('click', () => {
      closeSheet();
      switchTab('bridge');
    });
  }

  function openDetailSheet(m: MobMeeting): void {
    const cached = fullDetailCache.get(m.id);
    const target = cached || m;
    activeDetailId = target.id;
    openSheet(renderDetailSheetHtml(target));
    wireDetailSheetBtns();

    if (target.needsFullFetch && !cached) {
      const base = payload.base.endsWith('/') ? payload.base : `${payload.base}/`;
      fetch(`${base}api/v1/meetings/${encodeURIComponent(target.id)}.json`)
        .then((res) => (res.ok ? res.json() : null))
        .then((json) => {
          const full = json?.meeting;
          if (!full) return;
          const hydrated: MobMeeting = {
            ...target,
            summary: Array.isArray(full.summary) ? full.summary.slice(0, 4) : target.summary,
            summaryStale: Boolean(full.summaryStale),
            diff: full.diffFromPrevious?.hasDiff ? (full.diffFromPrevious.points || []).slice(0, 2) : target.diff,
            agenda: !full.hasDetailedSummary && Array.isArray(full.agenda) ? full.agenda.slice(0, 3) : target.agenda,
            docs: Array.isArray(full.documents)
              ? full.documents.slice(0, 6).map((d: any) => ({ title: d.title, url: d.url }))
              : [],
            docCount: Array.isArray(full.documents) ? full.documents.length : target.docCount,
            primaryUrl: full.materialsUrl || full.minutesUrl || full.noticeUrl || full.sourceIndexUrl || target.primaryUrl,
            needsFullFetch: false,
          };
          fullDetailCache.set(target.id, hydrated);
          if (activeDetailId === target.id && sheetWrap?.classList.contains('is-open')) {
            openSheet(renderDetailSheetHtml(hydrated));
            wireDetailSheetBtns();
          }
        })
        .catch(() => {});
    }
  }

  document.getElementById('mob-open-focus')?.addEventListener('click', () => {
    const s = payload.horizon[activeIdx];
    if (s) openDetailSheet(s);
  });

  // Full-Archive Search Sheet
  async function ensureArchiveLoaded(): Promise<void> {
    if (archiveCache || archiveLoading) return;
    archiveLoading = true;
    try {
      const res = await fetch(payload.archiveUrl);
      if (res.ok) {
        const json = await res.json();
        if (json && Array.isArray(json.meetings)) archiveCache = json.meetings as MobSearchExtra[];
      }
    } catch {} finally {
      archiveLoading = false;
    }
  }

  document.getElementById('mob-open-search')?.addEventListener('click', () => {
    openSheet(`
      <div class="mob-sheet-head">
        <span class="mob-sheet-kicker">検索</span>
        <button type="button" class="mob-sheet-close" data-mob-close aria-label="閉じる">×</button>
      </div>
      <input id="mob-search-input" class="mob-sheet-input" type="search" placeholder="認証評価、生成AI、交付金…" autocomplete="off" />
      <div id="mobile-coverage" class="keyword-coverage" role="status" hidden></div>
    <div id="mob-search-results" class="mob-search-results"></div>
    `);

    const input = document.getElementById('mob-search-input') as HTMLInputElement | null;
    const resultsEl = document.getElementById('mob-search-results');

    let mobSearchExtra: SearchExtraMap | null = null;
    const basePrefix = payload.base.endsWith('/') ? payload.base : `${payload.base}/`;
    fetchSearchExtra(`${basePrefix}api/v1/search-extra.json`).then((items) => {
      if (items) {
        mobSearchExtra = items;
        if (input && input.value.trim()) renderSearch(input.value);
      }
    });

    const mobilePages = pageLookup('mobile-coverage');
    const cancel = () => mobilePages(null, [], () => {});
    cancelSearch = cancel;
    function renderSearch(qRaw: string): void {
      if (cancelSearch !== cancel || !resultsEl || composingMobile()) return;
      const tokens = tokenizeSearchQuery(qRaw);
      const hints = mobilePages(mobSearchExtra, tokens, () => renderSearch(input?.value || ''));
      if (!tokens.length) {
        resultsEl.innerHTML = payload.themes
          .map(
            (t) =>
              `<a class="mob-sr-item" href="${esc(t.href)}"><span class="mob-sr-k">テーマ</span><span class="mob-sr-t">${esc(t.shortTitle)}</span></a>`,
          )
          .join('');
        return;
      }

      const out: string[] = [];
      for (const t of payload.themes) {
        if (matchesSearchTokens(normSearchText(`${t.title} ${t.shortTitle}`), tokens)) {
          out.push(
            `<a class="mob-sr-item" href="${esc(t.href)}"><span class="mob-sr-k">テーマ</span><span class="mob-sr-t">${esc(t.shortTitle)}</span></a>`,
          );
        }
      }

      const seenIds = new Set<string>();
      const extraMatchedRows: string[] = [];
      function addMeeting(m: MobSearchExtra, hay: string, inFeed: boolean): void {
        if (!m?.id || seenIds.has(m.id)) return;
        const primary = matchesSearchTokens(hay, tokens);
        const extra = mobSearchExtra?.[m.id];
        const full = `${hay} ${extraEntryHaystack(extra)}`;
        const pages = pageMatches(hints[m.id] ? {p:hints[m.id]} : extra, tokens, full);
        if (!primary && !pages.length && !matchesSearchTokens(full, tokens)) return;
        seenIds.add(m.id);
        const reason = primary ? null : findExtraMatchReason(extra, tokens) || (pages.length ? 'PDFの重要語に一致' : null);
        const label = `<span class="mob-sr-k mono">${esc(m.date)} · ${esc(m.councilName)}${reason ? ` · ${esc(reason)}` : ''}</span><span class="mob-sr-t">${esc(m.headline)}</span>`;
        const meeting = inFeed
          ? `<button type="button" class="mob-sr-item" data-sr-mid="${esc(m.id)}">${label}</button>`
          : `<a class="mob-sr-item" href="${esc(`${payload.base}meetings/${m.id}/`)}">${label}</a>`;
        const links = pages.map(({ title, page, url }) =>
          `<a class="mob-sr-item" href="${esc(url)}" target="_blank" rel="noopener noreferrer"><span class="mob-sr-k">重要語に一致 · 公式PDF ${page}ページ</span><span class="mob-sr-t">${esc(title)}</span></a>`
        );
        const more = links.length > 3
          ? `<details><summary class="mob-sr-item">ほかの候補ページを表示（${links.length - 3}件）</summary>${links.slice(3).join('')}</details>`
          : '';
        (primary ? out : extraMatchedRows).push(meeting + links.slice(0, 3).join('') + more);
      }

      for (const m of payload.feed) {
        if (out.length >= 24) break;
        addMeeting(m, normSearchText(`${m.councilLabel} ${m.headline} ${m.summary.join(' ')}`), true);
      }
      for (const row of [...(payload.recentSearchExtras || []), ...(archiveCache || [])]) {
        if (out.length >= 24) break;
        if (!row?.id) continue;
        addMeeting(row, normSearchText(`${row.councilName || ''} ${row.headline || ''} ${row.date || ''} ${(row.agenda || []).join(' ')}`), false);
      }
      for (const rowHtml of extraMatchedRows) {
        if (out.length >= 24) break;
        out.push(rowHtml);
      }

      resultsEl.innerHTML = out.length
        ? out.join('')
        : `<p class="mob-sheet-p" style="padding:12px 0">該当する会議が見つかりませんでした。</p>${searchFeedbackLink}`;
    }

    resultsEl?.addEventListener('click', (e) => {
      const btn = (e.target as Element | null)?.closest<HTMLButtonElement>('[data-sr-mid]');
      if (!btn) return;
      const mid = btn.getAttribute('data-sr-mid');
      const m = payload.feed.find((x) => x.id === mid);
      if (m) openDetailSheet(m);
    });

    const composingMobile = input ? bindSearchInput(input, renderSearch) : () => false;
    renderSearch('');
    input?.focus();
    ensureArchiveLoaded().then(() => {
      if (input && input.value.trim()) renderSearch(input.value);
    });
  });

  // Quiet Menu Sheet (•••)
  document.getElementById('mob-open-menu')?.addEventListener('click', () => {
    const curSkin = shell.getAttribute('data-mobile-skin') === 'paper' ? 'paper' : 'evergreen';
    openSheet(`
      <div class="mob-sheet-head">
        <span class="mob-sheet-kicker">あらまし</span>
        <button type="button" class="mob-sheet-close" data-mob-close aria-label="閉じる">×</button>
      </div>
      <div class="mob-skin-seg" role="group" aria-label="背景トーン">
        <button type="button" class="mob-skin-opt" data-set-skin="evergreen" aria-pressed="${curSkin === 'evergreen'}">深緑</button>
        <button type="button" class="mob-skin-opt" data-set-skin="paper" aria-pressed="${curSkin === 'paper'}">和紙</button>
      </div>
      <nav class="mob-menu-links" aria-label="ページ一覧">
        <button type="button" class="mob-menu-link" id="mob-menu-desktop-btn" style="width:100%;border-left:0;border-right:0;border-top:0;background:transparent;font-family:inherit;cursor:pointer"><span>PCサイトを表示</span><span aria-hidden="true">›</span></button>
        <a class="mob-menu-link" href="${esc(payload.links.updates)}"><span>お知らせ</span><span aria-hidden="true">›</span></a>
        <a class="mob-menu-link" href="${esc(payload.links.themes)}"><span>テーマ一覧</span><span aria-hidden="true">›</span></a>
        <a class="mob-menu-link" href="${esc(payload.links.about)}"><span>あらましについて</span><span aria-hidden="true">›</span></a>
        <a class="mob-menu-link" href="${esc(payload.links.githubUrl)}" target="_blank" rel="noopener noreferrer"><span>GitHub（gmoriki/aramashi）</span><svg class="ext-ico" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 2.5h5v5"/><path d="M9.5 2.5L4 8"/></svg></a>
        <button type="button" class="mob-menu-link" data-feedback aria-haspopup="dialog"><span>ご意見箱</span><span aria-hidden="true">›</span></button>
        <a class="mob-menu-link" href="${esc(payload.links.terms)}"><span>利用規約</span><span aria-hidden="true">›</span></a>
      </nav>
    `);

    document.getElementById('mob-menu-desktop-btn')?.addEventListener('click', () => {
      closeSheet();
      enableDesktopSite();
    });

    sheetContent?.querySelectorAll<HTMLButtonElement>('[data-set-skin]').forEach((b) => {
      b.addEventListener('click', () => {
        const next = b.getAttribute('data-set-skin') === 'paper' ? 'paper' : 'evergreen';
        applySkin(next);
        sheetContent.querySelectorAll<HTMLButtonElement>('[data-set-skin]').forEach((x) => {
          x.setAttribute('aria-pressed', String(x === b));
        });
      });
    });
  });

  renderFeed();
  selectHorizon(activeIdx, false);
}
