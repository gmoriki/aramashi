const MODAL_INERT_EXEMPT_IDS = new Set(['global-hud', 'key-hud', 'feedback-sheet']);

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

export function trapModalTab(e: KeyboardEvent, containerEl: HTMLElement): void {
  const focusables = getModalFocusables(containerEl);
  if (!focusables.length) {
    e.preventDefault();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const cur = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  let dest: HTMLElement | null = null;
  if (!cur || !focusables.includes(cur)) {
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

export function lockModalBackground(modalEl: HTMLElement, store: Set<HTMLElement>): void {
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

export function unlockModalBackground(store: Set<HTMLElement>): void {
  store.forEach((el) => {
    el.inert = false;
  });
  store.clear();
}

export function restoreFocusAfterModal(toFocus: HTMLElement | null): void {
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
