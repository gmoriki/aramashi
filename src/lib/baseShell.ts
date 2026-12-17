// Shared App Shell controller (bundled & immutable-cached across all pages instead of 31KB inline script per HTML)

interface AramashiWindow extends Window {
  __aramashiCopyText?: (text: string, anchorEl?: Element | null) => Promise<boolean>;
}

const PREF_KEY = 'aramashi:prefs:v1';
const LEGACY_PREF_KEY = 'mitooshi:prefs:v1';
const UPDATES_SEEN_KEY = 'aramashi:updates-seen:v1';
const LEGACY_UPDATES_SEEN_KEY = 'mitooshi:updates-seen:v1';

import { VISUAL_PLATES, visualPlateUrl } from './visualsCatalog';
import {
  bindSearchInput,
  pageLookup,
  pageMatches,
  extraEntryHaystack,
  fetchSearchExtra,
  findExtraMatchReason,
  type SearchExtraMap,
} from './meetingSearch';

export function initBaseShell(): void {
  const shellEl = document.getElementById('app-shell');
  const basePrefix = shellEl?.getAttribute('data-base-prefix') || '/';
  const latestUpdateKey = shellEl?.getAttribute('data-latest-update-key') || '';

  function readPrefs(): Record<string, any> {
    try {
      let raw = localStorage.getItem(PREF_KEY);
      if (raw === null) {
        raw = localStorage.getItem(LEGACY_PREF_KEY);
        if (raw !== null) {
          localStorage.setItem(PREF_KEY, raw);
          localStorage.removeItem(LEGACY_PREF_KEY);
        }
      }
      return JSON.parse(raw || '{}');
    } catch {
      return {};
    }
  }

  function writePrefs(patch: Record<string, any>): void {
    const next = { ...readPrefs(), ...patch };
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify(next));
    } catch {}
    if (next.theme) document.documentElement.setAttribute('data-theme', next.theme);
    if (next.density) document.documentElement.setAttribute('data-density', next.density);
    syncSettingsUi(next);
    window.dispatchEvent(new CustomEvent('aramashi-prefs-change', { detail: { ...next, patch } }));
  }

  // Global Display Settings Modal (⌘,)
  const settingsBtn = document.getElementById('dock-settings-btn');
  const settingsBackdrop = document.getElementById('settings-backdrop');
  const settingsClose = document.getElementById('settings-close');
  let lastSettingsTrigger: HTMLElement | null = null;

  function syncSettingsUi(p: Record<string, any> = readPrefs()): void {
    if (!settingsBackdrop) return;
    const theme = p.theme === 'dark' ? 'dark' : 'light';
    const density = p.density === 'compact' ? 'compact' : 'comfortable';
    const axis = p.defaultAxis === 'council' ? 'council' : 'theme';
    const period = p.defaultPeriod === 'recent6m' || p.defaultPeriod === 'all' ? p.defaultPeriod : 'recent3m';
    const skipLp = Boolean(p.skipLp);
    settingsBackdrop.querySelectorAll('[data-pref-theme]').forEach((b) =>
      b.setAttribute('aria-pressed', String(b.getAttribute('data-pref-theme') === theme))
    );
    settingsBackdrop.querySelectorAll('[data-pref-density]').forEach((b) =>
      b.setAttribute('aria-pressed', String(b.getAttribute('data-pref-density') === density))
    );
    settingsBackdrop.querySelectorAll('[data-pref-axis]').forEach((b) =>
      b.setAttribute('aria-pressed', String(b.getAttribute('data-pref-axis') === axis))
    );
    settingsBackdrop.querySelectorAll('[data-pref-period]').forEach((b) =>
      b.setAttribute('aria-pressed', String(b.getAttribute('data-pref-period') === period))
    );
    settingsBackdrop.querySelectorAll('[data-pref-skip-lp]').forEach((b) =>
      b.setAttribute('aria-pressed', String(b.getAttribute('data-pref-skip-lp') === String(skipLp)))
    );
  }

  const MODAL_INERT_EXEMPT_IDS = new Set(['global-hud', 'key-hud']);

  function getModalFocusables(containerEl: HTMLElement): HTMLElement[] {
    const sel =
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.from(containerEl.querySelectorAll<HTMLElement>(sel)).filter((el) => {
      if (el.closest('[inert], [aria-hidden="true"], .hidden')) return false;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
  }

  function trapModalTab(e: KeyboardEvent, containerEl: HTMLElement): void {
    const focusables = getModalFocusables(containerEl);
    if (!focusables.length) {
      e.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const cur = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let dest: HTMLElement | null = null;
    if (!cur || !containerEl.contains(cur)) {
      dest = e.shiftKey ? last : first;
    } else if (e.shiftKey && cur === first) {
      dest = last;
    } else if (!e.shiftKey && cur === last) {
      dest = first;
    }
    if (dest) {
      e.preventDefault();
      dest.focus({ preventScroll: true });
      dest.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function lockModalBackground(modalEl: HTMLElement, store: Set<HTMLElement>): void {
    store.forEach((el) => {
      el.inert = false;
    });
    store.clear();
    let cur: HTMLElement | null = modalEl;
    while (cur && cur !== document.body) {
      const parent = cur.parentElement;
      if (!parent) break;
      for (const sib of Array.from(parent.children)) {
        if (sib === cur || !(sib instanceof HTMLElement)) continue;
        if (MODAL_INERT_EXEMPT_IDS.has(sib.id)) continue;
        if (sib.inert) continue;
        sib.inert = true;
        store.add(sib);
      }
      cur = parent;
    }
  }

  function unlockModalBackground(store: Set<HTMLElement>): void {
    store.forEach((el) => {
      el.inert = false;
    });
    store.clear();
  }

  function restoreFocusAfterModal(toFocus: HTMLElement | null): void {
    let restored = false;
    if (
      toFocus &&
      toFocus !== document.body &&
      toFocus !== document.documentElement &&
      document.contains(toFocus) &&
      !toFocus.closest('[inert], [aria-hidden="true"]')
    ) {
      try {
        toFocus.focus({ preventScroll: true });
        restored = document.activeElement === toFocus;
      } catch {}
    }
    if (!restored && document.documentElement.hasAttribute('data-vg-fullscreen')) {
      document
        .querySelector<HTMLElement>('.vg-section.vg-is-fullscreen [data-vg-fs-close]')
        ?.focus({ preventScroll: true });
    }
  }

  const settingsInertEls = new Set<HTMLElement>();
  let closeGlobalCmdRef: (() => void) | null = null;

  function openSettings(): void {
    if (!settingsBackdrop) return;
    if (document.getElementById('global-cmd-backdrop')?.getAttribute('data-open') === 'true') {
      closeGlobalCmdRef?.();
    }
    lastSettingsTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    window.dispatchEvent(new CustomEvent('aramashi-close-popovers', { detail: { except: 'settings' } }));
    syncSettingsUi();
    settingsBackdrop.inert = false;
    settingsBackdrop.setAttribute('data-open', 'true');
    settingsBackdrop.setAttribute('aria-hidden', 'false');
    lockModalBackground(settingsBackdrop, settingsInertEls);
    window.setTimeout(() => settingsClose?.focus({ preventScroll: true }), 20);
  }

  function closeSettings(): void {
    if (!settingsBackdrop) return;
    if (document.activeElement instanceof HTMLElement && settingsBackdrop.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    settingsBackdrop.setAttribute('data-open', 'false');
    settingsBackdrop.setAttribute('aria-hidden', 'true');
    settingsBackdrop.inert = true;
    unlockModalBackground(settingsInertEls);
    const toFocus = lastSettingsTrigger;
    lastSettingsTrigger = null;
    restoreFocusAfterModal(toFocus);
  }

  if (settingsBackdrop) {
    if (settingsBackdrop.getAttribute('data-open') !== 'true') {
      settingsBackdrop.inert = true;
    }
    syncSettingsUi();
    settingsBtn?.addEventListener('click', openSettings);
    settingsClose?.addEventListener('click', closeSettings);
    settingsBackdrop.addEventListener('click', (e) => {
      if (e.target === settingsBackdrop) {
        closeSettings();
        return;
      }
      const t = e.target instanceof Element ? e.target : null;
      const th = t?.closest('[data-pref-theme]');
      if (th) {
        writePrefs({ theme: th.getAttribute('data-pref-theme') === 'dark' ? 'dark' : 'light' });
        return;
      }
      const dn = t?.closest('[data-pref-density]');
      if (dn) {
        writePrefs({ density: dn.getAttribute('data-pref-density') === 'compact' ? 'compact' : 'comfortable' });
        return;
      }
      const ax = t?.closest('[data-pref-axis]');
      if (ax) {
        writePrefs({ defaultAxis: ax.getAttribute('data-pref-axis') === 'council' ? 'council' : 'theme' });
        return;
      }
      const pr = t?.closest('[data-pref-period]');
      if (pr) {
        const val = pr.getAttribute('data-pref-period') || 'recent3m';
        writePrefs({ defaultPeriod: val === 'recent6m' || val === 'all' ? val : 'recent3m' });
        return;
      }
      const sl = t?.closest('[data-pref-skip-lp]');
      if (sl) {
        writePrefs({ skipLp: sl.getAttribute('data-pref-skip-lp') === 'true' });
        return;
      }
    });

    document.addEventListener('keydown', (e) => {
      const active = document.activeElement;
      const isTyping =
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          (active instanceof HTMLElement && active.isContentEditable));
      if (!isTyping && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key === ',') {
        e.preventDefault();
        if (settingsBackdrop.getAttribute('data-open') === 'true') closeSettings();
        else openSettings();
        return;
      }
      if (settingsBackdrop.getAttribute('data-open') === 'true') {
        if (e.key === 'Tab') {
          trapModalTab(e, settingsBackdrop);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          closeSettings();
        }
      }
    });
  }

  document.getElementById('theme-toggle-btn')?.addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    writePrefs({ theme: cur === 'dark' ? 'light' : 'dark' });
  });

  // Sidebar Open / Collapse, Drag-to-Resize & Mobile Drawer Controller
  const sidebarEl = document.getElementById('app-sidebar') as HTMLElement | null;
  const sbResizeHandle = document.getElementById('sb-resize-handle') as HTMLElement | null;
  const sbCollapseBtn = document.getElementById('sb-collapse-btn');
  const sbExpandBtn = document.getElementById('sb-expand-btn');
  const sbBackdrop = document.getElementById('sb-backdrop');
  const drawerMq = window.matchMedia('(max-width: 960px)');

  const SB_DEFAULT_W = 274;
  const SB_MIN_W = 200;
  const SB_MAX_W = 360;
  const SB_COLLAPSE_THRESHOLD = 140;

  function clampSidebarWidth(w: number): number {
    return Math.round(Math.max(SB_MIN_W, Math.min(SB_MAX_W, w)));
  }

  function getCurrentSidebarWidth(): number {
    const raw = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w'));
    return Number.isFinite(raw) && raw > 0 ? clampSidebarWidth(raw) : SB_DEFAULT_W;
  }

  function applySidebarWidth(w: number): number {
    const clamped = clampSidebarWidth(w);
    document.documentElement.style.setProperty('--sidebar-w', `${clamped}px`);
    sbResizeHandle?.setAttribute('aria-valuenow', String(clamped));
    return clamped;
  }

  function emitSidebarResize(): void {
    window.dispatchEvent(new CustomEvent('aramashi-sidebar-toggle'));
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent('aramashi-sidebar-toggle'));
    }, 220);
  }

  function isSidebarOpen(): boolean {
    if (drawerMq.matches) {
      return document.documentElement.getAttribute('data-sidebar-mobile') === 'open';
    }
    return document.documentElement.getAttribute('data-sidebar') !== 'collapsed';
  }

  function syncSidebarInert(): void {
    if (!sidebarEl) return;
    const open = isSidebarOpen();
    sidebarEl.inert = !open;
    sbExpandBtn?.setAttribute('aria-expanded', String(open));
  }

  function setSidebarOpen(open: boolean, persist = true): void {
    if (drawerMq.matches) {
      document.documentElement.setAttribute('data-sidebar-mobile', open ? 'open' : 'closed');
    } else {
      document.documentElement.setAttribute('data-sidebar', open ? 'open' : 'collapsed');
      if (persist) {
        writePrefs({ sidebarCollapsed: !open });
      }
      emitSidebarResize();
    }
    syncSidebarInert();
  }

  if (sidebarEl) {
    const storedSbW = readPrefs().sidebarWidth;
    if (typeof storedSbW === 'number' && Number.isFinite(storedSbW)) {
      applySidebarWidth(storedSbW);
    } else {
      sbResizeHandle?.setAttribute('aria-valuenow', String(getCurrentSidebarWidth()));
    }
    syncSidebarInert();
    drawerMq.addEventListener('change', syncSidebarInert);

    sbCollapseBtn?.addEventListener('click', () => setSidebarOpen(false, true));
    sbExpandBtn?.addEventListener('click', () => setSidebarOpen(true, true));
    sbBackdrop?.addEventListener('click', () => setSidebarOpen(false, false));

    if (sbResizeHandle) {
      let resizing = false;
      let activePointerId: number | null = null;
      let startW = SB_DEFAULT_W;
      let lastValidW = SB_DEFAULT_W;
      let willCollapse = false;
      let didDrag = false;

      const finishResize = (commit: boolean) => {
        if (!resizing) return;
        const hadDrag = didDrag;
        const shouldCollapse = commit && willCollapse;
        resizing = false;
        willCollapse = false;
        didDrag = false;
        if (activePointerId !== null && sbResizeHandle.hasPointerCapture(activePointerId)) {
          try {
            sbResizeHandle.releasePointerCapture(activePointerId);
          } catch {}
        }
        activePointerId = null;
        document.documentElement.removeAttribute('data-sb-resizing');
        document.documentElement.removeAttribute('data-sb-will-collapse');

        if (shouldCollapse) {
          applySidebarWidth(startW);
          writePrefs({ sidebarWidth: startW });
          setSidebarOpen(false, true);
          return;
        }
        if (commit && hadDrag) {
          writePrefs({ sidebarWidth: lastValidW });
          emitSidebarResize();
        } else if (!commit) {
          applySidebarWidth(startW);
          if (hadDrag) {
            emitSidebarResize();
          }
        }
      };

      sbResizeHandle.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || drawerMq.matches || !isSidebarOpen()) return;
        e.preventDefault();
        resizing = true;
        activePointerId = e.pointerId;
        startW = getCurrentSidebarWidth();
        lastValidW = startW;
        willCollapse = false;
        didDrag = false;
        try {
          sbResizeHandle.setPointerCapture(e.pointerId);
        } catch {}
        document.documentElement.setAttribute('data-sb-resizing', 'true');
      });

      sbResizeHandle.addEventListener('pointermove', (e) => {
        if (!resizing || e.pointerId !== activePointerId) return;
        const rect = sidebarEl.getBoundingClientRect();
        const rawW = e.clientX - rect.left;
        if (Math.abs(rawW - startW) > 2) didDrag = true;

        if (rawW < SB_COLLAPSE_THRESHOLD) {
          willCollapse = true;
          document.documentElement.setAttribute('data-sb-will-collapse', 'true');
          applySidebarWidth(SB_MIN_W);
        } else {
          willCollapse = false;
          document.documentElement.removeAttribute('data-sb-will-collapse');
          lastValidW = applySidebarWidth(rawW);
        }
      });

      sbResizeHandle.addEventListener('pointerup', (e) => {
        if (e.pointerId !== activePointerId) return;
        finishResize(true);
      });

      sbResizeHandle.addEventListener('pointercancel', (e) => {
        if (e.pointerId !== activePointerId) return;
        finishResize(false);
      });

      sbResizeHandle.addEventListener('lostpointercapture', () => {
        finishResize(false);
      });

      window.addEventListener('blur', () => {
        finishResize(false);
      });

      document.addEventListener('visibilitychange', () => {
        if (document.hidden) finishResize(false);
      });

      drawerMq.addEventListener('change', () => {
        if (drawerMq.matches) finishResize(false);
      });

      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && resizing) {
          e.preventDefault();
          finishResize(false);
        }
      });

      sbResizeHandle.addEventListener('dblclick', (e) => {
        if (drawerMq.matches || !isSidebarOpen()) return;
        e.preventDefault();
        const nextW = applySidebarWidth(SB_DEFAULT_W);
        writePrefs({ sidebarWidth: nextW });
        emitSidebarResize();
        window.dispatchEvent(new CustomEvent('aramashi-hud', { detail: 'サイドバー幅を初期値に戻しました' }));
      });

      sbResizeHandle.addEventListener('keydown', (e) => {
        if (drawerMq.matches || !isSidebarOpen()) return;
        const cur = getCurrentSidebarWidth();
        let next: number | null = null;
        if (e.key === 'ArrowLeft') {
          if (cur <= SB_MIN_W) {
            e.preventDefault();
            setSidebarOpen(false, true);
            return;
          }
          next = cur - 16;
        } else if (e.key === 'ArrowRight') {
          next = cur + 16;
        } else if (e.key === 'Home') {
          next = SB_MIN_W;
        } else if (e.key === 'End') {
          next = SB_MAX_W;
        } else if (e.key === '0' || e.key === 'Enter') {
          next = SB_DEFAULT_W;
        }
        if (next !== null) {
          e.preventDefault();
          const applied = applySidebarWidth(next);
          writePrefs({ sidebarWidth: applied });
          emitSidebarResize();
        }
      });
    }

    const sbReturnMobileBtn = document.getElementById('sb-return-mobile-btn');
    sbReturnMobileBtn?.addEventListener('click', () => {
      try {
        localStorage.removeItem('aramashi:force-desktop:v1');
      } catch {}
      document.documentElement.removeAttribute('data-force-desktop');
      setSidebarOpen(false, false);
      if (document.getElementById('mobile-app-shell')) {
        try {
          const u = new URL(window.location.href);
          u.searchParams.delete('desktop');
          window.history.replaceState({}, '', u.pathname + u.search + u.hash);
        } catch {}
        window.dispatchEvent(new CustomEvent('aramashi-return-mobile'));
      } else {
        const target = sbReturnMobileBtn.getAttribute('data-mobile-home') || '/timeline/?mobile=1';
        window.location.href = target;
      }
    });

    sidebarEl.addEventListener('click', (e) => {
      const target = e.target instanceof Element ? e.target : null;
      const condTrigger = target?.closest('[data-cond-trigger]');
      if (condTrigger) {
        e.stopPropagation();
        const key = condTrigger.getAttribute('data-cond-trigger');
        const wasOpen = condTrigger.getAttribute('aria-expanded') === 'true';
        sidebarEl.querySelectorAll('[data-cond-trigger]').forEach((b) =>
          b.setAttribute('aria-expanded', 'false')
        );
        sidebarEl.querySelectorAll('[data-cond-drawer]').forEach((d) =>
          d.classList.remove('is-open')
        );
        if (!wasOpen && key) {
          condTrigger.setAttribute('aria-expanded', 'true');
          sidebarEl.querySelector(`[data-cond-drawer="${key}"]`)?.classList.add('is-open');
        }
        return;
      }
      const toggleBtn = target?.closest('[data-tree-toggle]');
      if (toggleBtn) {
        e.stopPropagation();
        const gid = toggleBtn.getAttribute('data-tree-toggle');
        const groupEl = sidebarEl.querySelector(`[data-tree-group="${gid}"]`);
        if (groupEl) {
          const next = groupEl.getAttribute('data-expanded') !== 'true';
          groupEl.setAttribute('data-expanded', String(next));
          groupEl.querySelectorAll(`[data-tree-toggle="${gid}"]`).forEach((b) =>
            b.setAttribute('aria-expanded', String(next))
          );
        }
        return;
      }
      if (
        drawerMq.matches &&
        target?.closest('.sb-item, .sb-child-item, .sb-nav-item, .sb-theme-link, .sb-sub-chip, .sb-info-main, .sb-terms-link')
      ) {
        setSidebarOpen(false, false);
      }
    });

    document.addEventListener('keydown', (e) => {
      const active = document.activeElement;
      const isTyping =
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          (active instanceof HTMLElement && active.isContentEditable));
      if (!isTyping && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setSidebarOpen(!isSidebarOpen(), true);
        return;
      }
      if (e.key === 'Escape' && drawerMq.matches && isSidebarOpen()) {
        const hasBlockingOverlay = Boolean(
          document.querySelector(
            '#updates-popover:not(.hidden), #council-popover:not(.hidden), #period-popover:not(.hidden), .cmd-backdrop[data-open="true"], .sheet-backdrop[data-open="true"]'
          )
        );
        if (!hasBlockingOverlay) {
          e.stopPropagation();
          setSidebarOpen(false, false);
        }
      }
    });
  }

  // Updates Bell Popover
  const updatesBtn = document.getElementById('updates-trigger-btn');
  const updatesPop = document.getElementById('updates-popover');
  const updatesStatusText = document.getElementById('updates-pop-status-text');
  if (updatesBtn && updatesPop) {
    let seenKey = '';
    try {
      seenKey = localStorage.getItem(UPDATES_SEEN_KEY) || '';
      if (!seenKey) {
        const legacySeen = localStorage.getItem(LEGACY_UPDATES_SEEN_KEY) || '';
        if (legacySeen) {
          seenKey = legacySeen;
          localStorage.setItem(UPDATES_SEEN_KEY, legacySeen);
          localStorage.removeItem(LEGACY_UPDATES_SEEN_KEY);
        }
      }
    } catch {}
    const sbUpdatesLink = document.getElementById('sb-updates-link');
    const hasUnseen = Boolean(latestUpdateKey && seenKey !== latestUpdateKey);
    if (hasUnseen) {
      updatesBtn.setAttribute('data-unread', 'true');
      sbUpdatesLink?.setAttribute('data-unread', 'true');
    } else if (updatesStatusText && seenKey) {
      updatesStatusText.textContent = `確認済 · ${updatesStatusText.textContent}`;
    }

    function setUpdatesOpen(open: boolean): void {
      if (open) {
        window.dispatchEvent(new CustomEvent('aramashi-close-popovers', { detail: { except: 'updates' } }));
      }
      updatesPop!.classList.toggle('hidden', !open);
      updatesBtn!.setAttribute('aria-expanded', String(open));
      if (open && latestUpdateKey) {
        const wasUnread = updatesBtn!.getAttribute('data-unread') === 'true';
        updatesBtn!.setAttribute('data-unread', 'false');
        sbUpdatesLink?.setAttribute('data-unread', 'false');
        if (updatesStatusText && !wasUnread && !(updatesStatusText.textContent || '').startsWith('確認済')) {
          updatesStatusText.textContent = `確認済 · ${updatesStatusText.textContent}`;
        }
        try {
          localStorage.setItem(UPDATES_SEEN_KEY, latestUpdateKey);
        } catch {}
      } else if (!open && updatesStatusText && !(updatesStatusText.textContent || '').startsWith('確認済')) {
        updatesStatusText.textContent = `確認済 · ${updatesStatusText.textContent}`;
      }
    }

    window.addEventListener('aramashi-close-popovers', (e) => {
      const detail = (e as CustomEvent<{ except?: string }>).detail;
      if (detail?.except !== 'updates' && !updatesPop.classList.contains('hidden')) {
        setUpdatesOpen(false);
      }
    });

    updatesBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = !updatesPop.classList.contains('hidden');
      setUpdatesOpen(!isOpen);
    });

    updatesPop.querySelectorAll('[data-updates-close]').forEach((el) => {
      el.addEventListener('click', (e) => {
        setUpdatesOpen(false);
        if (!(el instanceof HTMLAnchorElement)) return;
        const url = new URL(el.href, window.location.origin);
        if (
          url.pathname === window.location.pathname &&
          url.hash &&
          url.hash.startsWith('#vg-plate-') &&
          document.getElementById('workspace-root')
        ) {
          e.preventDefault();
          window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
          window.dispatchEvent(new CustomEvent('open-visuals-plate', { detail: { hash: url.hash } }));
        }
      });
    });

    document.addEventListener('click', (e) => {
      if (updatesPop.classList.contains('hidden')) return;
      const target = e.target;
      if (target instanceof Node && !updatesPop.contains(target) && !updatesBtn.contains(target)) {
        setUpdatesOpen(false);
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !updatesPop.classList.contains('hidden')) {
        e.stopPropagation();
        e.stopImmediatePropagation();
        setUpdatesOpen(false);
        updatesBtn.focus();
      }
    });
  }

  // Global Cross-Site Search Modal (Non-Workspace Pages)
  const gCmdBackdrop = document.getElementById('global-cmd-backdrop');
  const gCmdInput = document.getElementById('global-cmd-input') as HTMLInputElement | null;
  const gCmdList = document.getElementById('global-cmd-list');
  const gDockSearchBtn = document.getElementById('global-dock-search-btn');
  const gHud = document.getElementById('global-hud');
  let gHudTimer: number | null = null;
  if (gHud) {
    window.addEventListener('aramashi-hud', (e) => {
      const msg = (e as CustomEvent<string>).detail;
      if (!msg) return;
      gHud.textContent = msg;
      gHud.setAttribute('data-visible', 'true');
      if (gHudTimer) window.clearTimeout(gHudTimer);
      gHudTimer = window.setTimeout(() => gHud.setAttribute('data-visible', 'false'), 1700);
    });
  }

  if (gCmdBackdrop && gCmdInput && gCmdList) {
    const joinPath = (p: string) => `${basePrefix.replace(/\/$/, '')}${p.startsWith('/') ? p : `/${p}`}`;
    const norm = (s: string) => (s || '').normalize('NFKC').toLowerCase();
    const escHtml = (s: unknown) =>
      String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const staticPages = [
      { group: '移動', label: '年表（線表・フィード・一覧表）', sub: '/timeline/', href: joinPath('/timeline/') },
      { group: '移動', label: '図解ギャラリー', sub: `全${VISUAL_PLATES.length}図 · /visuals/`, href: joinPath('/visuals/') },
      { group: '移動', label: 'テーマ一覧', sub: '/themes/', href: joinPath('/themes/') },
      { group: '移動', label: 'お知らせ', sub: '/updates/', href: joinPath('/updates/') },
      { group: '移動', label: 'あらましについて', sub: '使い方・AI接続・出典', href: joinPath('/about/') },
      { group: '移動', label: '利用規約・プライバシー', sub: '/terms/', href: joinPath('/terms/') },
      ...VISUAL_PLATES.map((p) => ({
        group: '図解',
        label: `${p.num} ${p.title}`,
        sub: p.desc,
        href: visualPlateUrl(p.slug, basePrefix),
      })),
    ];

    let gThemes: any[] = [];
    let gCouncils: any[] = [];
    let gMeetings: any[] = [];
    let gMetaLoaded = false;
    let gMetaLoading = false;
    let gMeetingsLoaded = false;
    let gMeetingsLoading = false;
    let gMeetingsError = false;
    let gSearchExtra: SearchExtraMap | null = null;
    let gEntries: { group: string; label: string; sub: string; href: string }[] = [];
    let gActiveIdx = 0;
    let gLastTrigger: HTMLElement | null = null;

    async function ensureSearchData(): Promise<void> {
      if (!gMetaLoaded && !gMetaLoading) {
        gMetaLoading = true;
        try {
          const [tRes, cRes] = await Promise.all([
            fetch(joinPath('/api/v1/themes.json')),
            fetch(joinPath('/api/v1/councils.json')),
          ]);
          let themesOk = false;
          let councilsOk = false;
          if (tRes.ok) {
            const tj = await tRes.json();
            if (Array.isArray(tj?.themes)) {
              gThemes = tj.themes;
              themesOk = true;
            }
          }
          if (cRes.ok) {
            const cj = await cRes.json();
            if (Array.isArray(cj?.councils)) {
              gCouncils = cj.councils;
              councilsOk = true;
            }
          }
          if (themesOk && councilsOk) {
            gMetaLoaded = true;
          }
          if (gCmdBackdrop!.getAttribute('data-open') === 'true') {
            renderGlobalCmd(gCmdInput!.value);
          }
        } catch {
          // Retryable on next search open
        } finally {
          gMetaLoading = false;
        }
      }
      if (!gMeetingsLoaded && !gMeetingsLoading) {
        gMeetingsLoading = true;
        gMeetingsError = false;
        try {
          const mRes = await fetch(joinPath('/api/v1/meetings.json'));
          if (!mRes.ok) throw new Error(`HTTP ${mRes.status}`);
          const mj = await mRes.json();
          if (!Array.isArray(mj?.meetings)) throw new Error('Invalid meetings payload');
          gMeetings = mj.meetings;
          gMeetingsLoaded = true;
        } catch {
          gMeetingsError = true;
        } finally {
          gMeetingsLoading = false;
          if (gCmdBackdrop!.getAttribute('data-open') === 'true') {
            renderGlobalCmd(gCmdInput!.value);
          }
        }
      }
      if (!gSearchExtra) {
        fetchSearchExtra(joinPath('/api/v1/search-extra.json')).then((items) => {
          if (items) {
            gSearchExtra = items;
            if (gCmdBackdrop!.getAttribute('data-open') === 'true' && gCmdInput!.value.trim()) {
              renderGlobalCmd(gCmdInput!.value);
            }
          }
        });
      }
    }

    const globalPages = pageLookup('global-coverage');
    function renderGlobalCmd(rawQ: string): void {
      if (composingGlobal()) return;
      const tokens = norm(rawQ).trim().split(/\s+/).filter(Boolean);
      const hints = globalPages(gSearchExtra, tokens, () => renderGlobalCmd(gCmdInput!.value));
      const matches = (hay: string) => {
        if (!tokens.length) return true;
        const nh = norm(hay);
        return tokens.every((tk) => nh.includes(tk));
      };
      const list: { group: string; label: string; sub: string; href: string }[] = [];

      if (!tokens.length) {
        staticPages.forEach((p) => list.push(p));
        gThemes.forEach((t) =>
          list.push({
            group: 'テーマ',
            label: t.title,
            sub: t.meetingCount ? `${t.meetingCount}回` : '',
            href: joinPath(`/themes/${t.slug}/`),
          })
        );
      } else {
        gThemes.forEach((t) => {
          if (matches(`${t.title} ${t.shortTitle || ''} ${t.description || ''}`)) {
            list.push({
              group: 'テーマ',
              label: t.title,
              sub: t.meetingCount ? `${t.meetingCount}回` : '',
              href: joinPath(`/themes/${t.slug}/`),
            });
          }
        });
        gCouncils.forEach((c) => {
          if (matches(`${c.name} ${c.fullName || ''} ${c.category || ''}`)) {
            list.push({
              group: '会議体',
              label: c.name,
              sub: c.meetingCount ? `${c.meetingCount}回` : '',
              href: joinPath(`/timeline/?council=${c.id}`),
            });
          }
        });
        let hitCount = 0;
        const previews = new Map<string, { label:string; sub:string; href:string }[]>();
        const extraHits: { group: string; label: string; sub: string; href: string }[] = [];
        for (let i = 0; i < gMeetings.length && hitCount < 24; i++) {
          const m = gMeetings[i];
          const hay = `${m.councilName || ''} ${m.headline || ''} ${(m.agenda || []).join(' ')} ${(m.summary || []).join(' ')}`;
          const primary = matches(hay);
          const extra = gSearchExtra?.[m.id];
          const full = norm(`${hay} ${extraEntryHaystack(extra)}`);
          const pages = pageMatches(hints[m.id] ? {p:hints[m.id]} : extra, tokens, full);
          if (!primary && !pages.length && !matches(full)) continue;
          const reason = primary ? null : findExtraMatchReason(extra, tokens) || (pages.length ? 'PDFの重要語に一致' : null);
          const target = primary ? list : extraHits;
          if (primary) hitCount += 1;
          target.push({
            group: '会議',
            label: m.headline || m.councilName,
            sub: `${m.date || ''} · ${m.councilName || ''}${reason ? ` · ${reason}` : ''}`,
            href: joinPath(`/meetings/${m.id}/`),
          });
          if (pages.length) {
            previews.set(joinPath(`/meetings/${m.id}/`), pages.slice(0, 4).map(({title, page, url}) =>
              ({label: `公式PDF ${page}ページ · ${title}`, sub: m.councilName, href: url})));
          }
        }
        for (const eh of extraHits) {
          if (hitCount >= 24 && eh.group === '会議') break;
          if (eh.group === '会議') hitCount += 1;
          list.push(eh);
        }
        const candidates = list.flatMap(item => previews.get(item.href) || []);
        for (const item of candidates.slice(0, 3)) list.push({group:'重要語に一致', ...item});
        if (candidates.length > 3) {
          list.push({
            group: '一覧表', label: '候補ページをすべて見る', sub: '一覧表で表示',
            href: joinPath(`/timeline/?q=${encodeURIComponent(rawQ)}#archive`),
          });
        }
        staticPages.forEach((p) => {
          if (matches(`${p.label} ${p.sub}`)) list.push(p);
        });
      }

      const priority = (group: string) => group === '一覧表' ? 2 : group === '重要語に一致' ? 1 : 0;
      list.sort((a, b) => priority(a.group) - priority(b.group));
      gEntries = list;
      gActiveIdx = 0;

      if (!list.length) {
        gCmdList!.innerHTML = `<div class="cmd-empty">${
          tokens.length && !gMeetingsLoaded
            ? gMeetingsError
              ? '会議データの読み込みに失敗しました（再度開くと再取得します）'
              : '会議データを読み込み中…'
            : '一致する項目がありません'
        }</div>`;
        return;
      }

      let html = '';
      let lastGroup = '';
      list.forEach((item, i) => {
        if (item.group !== lastGroup) {
          lastGroup = item.group;
          html += `<div class="cmd-group-label">${escHtml(item.group)}</div>`;
        }
        html += `<button type="button" class="cmd-item" data-gcmd-idx="${i}" aria-selected="${i === 0 ? 'true' : 'false'}">
          <span class="cmd-item-label">${escHtml(item.label)}</span>
          <span class="cmd-item-sub tabular">${escHtml(item.sub)}</span>
        </button>`;
      });
      if (tokens.length && !gMeetingsLoaded) {
        html += `<div class="cmd-empty">${
          gMeetingsError
            ? '会議データの読み込みに失敗しました（再度開くと再取得します）'
            : '会議データを読み込み中…'
        }</div>`;
      }
      gCmdList!.innerHTML = html;
    }

    if (gCmdBackdrop.getAttribute('data-open') !== 'true') {
      gCmdBackdrop.inert = true;
    }
    const gCmdInertEls = new Set<HTMLElement>();

    function openGlobalCmd(): void {
      if (settingsBackdrop?.getAttribute('data-open') === 'true') {
        closeSettings();
      }
      gLastTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      window.dispatchEvent(new CustomEvent('aramashi-close-popovers', { detail: { except: 'cmd' } }));
      gCmdBackdrop!.inert = false;
      gCmdBackdrop!.setAttribute('data-open', 'true');
      gCmdBackdrop!.setAttribute('aria-hidden', 'false');
      lockModalBackground(gCmdBackdrop!, gCmdInertEls);
      gCmdInput!.value = '';
      renderGlobalCmd('');
      ensureSearchData();
      window.setTimeout(() => gCmdInput!.focus({ preventScroll: true }), 20);
    }

    function closeGlobalCmd(): void {
      globalPages(null, [], () => {});
      if (document.activeElement instanceof HTMLElement && gCmdBackdrop!.contains(document.activeElement)) {
        document.activeElement.blur();
      }
      gCmdBackdrop!.setAttribute('data-open', 'false');
      gCmdBackdrop!.setAttribute('aria-hidden', 'true');
      gCmdBackdrop!.inert = true;
      unlockModalBackground(gCmdInertEls);
      const toFocus = gLastTrigger;
      gLastTrigger = null;
      restoreFocusAfterModal(toFocus);
    }
    closeGlobalCmdRef = closeGlobalCmd;

    gDockSearchBtn?.addEventListener('click', openGlobalCmd);
    const composingGlobal = bindSearchInput(gCmdInput, renderGlobalCmd);
    gCmdList.addEventListener('focusin', (e) => {
      const btn = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-gcmd-idx]') : null;
      if (!btn) return;
      const idx = Number(btn.getAttribute('data-gcmd-idx') || '-1');
      if (Number.isNaN(idx) || idx < 0 || idx >= gEntries.length) return;
      gActiveIdx = idx;
      gCmdList.querySelectorAll('.cmd-item').forEach((el, i) => {
        el.setAttribute('aria-selected', String(i === gActiveIdx));
      });
      btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    gCmdBackdrop.addEventListener('click', (e) => {
      if (e.target === gCmdBackdrop) {
        closeGlobalCmd();
        return;
      }
      const btn = e.target instanceof Element ? e.target.closest('[data-gcmd-idx]') : null;
      if (btn) {
        const idx = Number(btn.getAttribute('data-gcmd-idx') || '-1');
        const item = gEntries[idx];
        if (item?.href) {
          closeGlobalCmd();
          if (item.group === '重要語に一致') window.open(item.href, '_blank', 'noopener,noreferrer');
          else window.location.href = item.href;
        }
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      const isOpen = gCmdBackdrop.getAttribute('data-open') === 'true';
      if (isOpen) {
        if (e.key === 'Tab') {
          trapModalTab(e, gCmdBackdrop);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          closeGlobalCmd();
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          if (!gEntries.length) return;
          const focusInList = Boolean(document.activeElement && gCmdList.contains(document.activeElement));
          gActiveIdx = (gActiveIdx + (e.key === 'ArrowDown' ? 1 : -1) + gEntries.length) % gEntries.length;
          let activeBtn: HTMLElement | null = null;
          gCmdList.querySelectorAll<HTMLElement>('.cmd-item').forEach((el, i) => {
            const active = i === gActiveIdx;
            el.setAttribute('aria-selected', String(active));
            if (active) activeBtn = el;
          });
          if (activeBtn) {
            if (focusInList) (activeBtn as HTMLElement).focus({ preventScroll: true });
            (activeBtn as HTMLElement).scrollIntoView({ block: 'nearest', inline: 'nearest' });
          }
        } else if (e.key === 'Enter') {
          const focusedBtn =
            document.activeElement instanceof Element ? document.activeElement.closest('[data-gcmd-idx]') : null;
          const idx = focusedBtn ? Number(focusedBtn.getAttribute('data-gcmd-idx') || '-1') : gActiveIdx;
          const item = gEntries[idx];
          if (item?.href) {
            e.preventDefault();
            closeGlobalCmd();
            if (item.group === '重要語に一致') window.open(item.href, '_blank', 'noopener,noreferrer');
            else window.location.href = item.href;
          }
        }
        return;
      }

      const active = document.activeElement;
      const isTyping =
        active &&
        !active.closest('[inert], [aria-hidden="true"]') &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          (active instanceof HTMLElement && active.isContentEditable));
      if (isTyping) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openGlobalCmd();
      } else if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        openGlobalCmd();
      } else if (e.key.toLowerCase() === 'd' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
        writePrefs({ theme: cur === 'dark' ? 'light' : 'dark' });
      }
    });
  }

  // Shared Clipboard Helper
  async function copyTextToClipboard(text: string, anchorEl?: Element | null): Promise<boolean> {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {}
    }
    const host = anchorEl?.closest?.('dialog, [role="dialog"]') || document.body;
    const prevActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '0';
    ta.style.width = '1px';
    ta.style.height = '1px';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    host.appendChild(ta);
    let ok = false;
    try {
      ta.focus({ preventScroll: true });
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    } finally {
      ta.remove();
      if (prevActive && prevActive.isConnected) {
        try {
          prevActive.focus({ preventScroll: true });
        } catch {}
      }
    }
    return ok;
  }
  (window as AramashiWindow).__aramashiCopyText = copyTextToClipboard;

  // Shared 1-Click Clean Markdown Copy
  const mdCache = new Map<string, string>();
  document.addEventListener('click', async (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const btn = target?.closest('[data-copy-md]');
    if (!btn) return;
    const mdUrl = btn.getAttribute('data-copy-md');
    if (!mdUrl) return;
    const labelEl = btn.querySelector('[data-copy-md-label]');
    const origLabel = labelEl?.getAttribute('data-orig-label') || labelEl?.textContent || 'AI用Markdownをコピー';
    if (labelEl && !labelEl.hasAttribute('data-orig-label')) {
      labelEl.setAttribute('data-orig-label', origLabel);
    }
    try {
      let copied = false;
      if (
        !mdCache.has(mdUrl) &&
        typeof ClipboardItem !== 'undefined' &&
        navigator.clipboard &&
        typeof navigator.clipboard.write === 'function'
      ) {
        try {
          const textPromise = fetch(mdUrl).then(async (res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const body = await res.text();
            mdCache.set(mdUrl, body);
            return new Blob([body], { type: 'text/plain' });
          });
          await navigator.clipboard.write([new ClipboardItem({ 'text/plain': textPromise })]);
          copied = true;
        } catch {
          copied = false;
        }
      }
      if (!copied) {
        let text = mdCache.get(mdUrl);
        if (!text) {
          const res = await fetch(mdUrl);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          text = await res.text();
          mdCache.set(mdUrl, text);
        }
        copied = await copyTextToClipboard(text, btn);
      }
      if (!copied) throw new Error('Clipboard write failed');
      btn.setAttribute('data-copied', 'true');
      if (labelEl) labelEl.textContent = 'コピーしました';
      window.dispatchEvent(new CustomEvent('aramashi-hud', { detail: 'AI用Markdownをコピーしました' }));
      window.setTimeout(() => {
        btn.removeAttribute('data-copied');
        if (labelEl) labelEl.textContent = origLabel;
      }, 1800);
    } catch {
      window.dispatchEvent(
        new CustomEvent('aramashi-hud', {
          detail: 'コピーできませんでした（右の .md から開けます）',
        })
      );
    }
  });

  // Lightweight Hover Prefetch for Same-Origin Internal Pages (instant perceived navigation)
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (!conn?.saveData && conn?.effectiveType !== '2g') {
    const prefetched = new Set<string>([window.location.pathname + window.location.search]);
    const maybePrefetch = (el: EventTarget | null) => {
      if (!(el instanceof Element)) return;
      const a = el.closest<HTMLAnchorElement>('a[href]');
      if (!a || a.target === '_blank' || a.hasAttribute('download')) return;
      let url: URL;
      try {
        url = new URL(a.href, window.location.origin);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;
      const p = url.pathname;
      if (p.startsWith('/api/') || p.startsWith('/md/') || p.endsWith('.xml') || p.endsWith('.txt') || p.endsWith('.json')) return;
      const key = p + url.search;
      if (prefetched.has(key) || prefetched.size > 16) return;
      prefetched.add(key);
      const link = document.createElement('link');
      link.rel = 'prefetch';
      link.href = url.href;
      document.head.appendChild(link);
    };
    document.addEventListener('pointerenter', (e) => maybePrefetch(e.target), { capture: true, passive: true });
  }
}
