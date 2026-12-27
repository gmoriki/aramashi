import { motionClock, moveParts } from './tsunaguMotion';

const PREF_KEY = 'aramashi:prefs:v1';
const SESSION_SEEN_KEY = 'aramashi:intro-seen-session:v1';
const sceneLength = 6000;

export function mountIntroModal() {
  const backdrop = document.getElementById('intro-modal-backdrop')!;
  const dialog = document.getElementById('intro-dialog')!;
  const stage = document.getElementById('intro-stage')!;
  const track = stage.querySelector<HTMLElement>('.intro-track')!;
  const pill = stage.querySelector<HTMLElement>('.intro-pause-pill')!;
  const dontShow = dialog.querySelector<HTMLInputElement>('#intro-dont-show');
  const chapters = Array.from(dialog.querySelectorAll<HTMLElement>('[data-intro-scene]'));
  const fills = dialog.querySelectorAll<HTMLElement>('[data-intro-fill]');
  const captions = dialog.querySelectorAll<HTMLElement>('.intro-caption');
  const scenes = Array.from(track.querySelectorAll('svg'), moveParts);
  const last = scenes.length - 1;
  let current = -1;
  let opener: HTMLElement | null = null;
  let drag: { id: number; x: number; y: number; dx: number } | null = null;
  let suppressClick = false;

  function position(dx = 0) {
    track.style.transform = `translateX(calc(${-100 * current}% + ${dx}px))`;
  }

  const clock = motionClock(sceneLength * scenes.length, time => {
    const index = Math.min(last, Math.floor(time / sceneLength));
    if (index !== current) {
      // Keep the existing caption IDs on the visible copy only.
      for (const id of ['intro-cap-step', 'intro-cap-title', 'intro-cap-sub']) {
        document.getElementById(id)?.removeAttribute('id');
        captions[index].querySelector('.' + id)!.id = id;
      }
      current = index;
      position();
      chapters.forEach((chapter, i) => {
        chapter.setAttribute('aria-current', String(i === current));
        chapter.dataset.done = String(i < current);
        captions[i].setAttribute('aria-hidden', String(i !== current));
        fills[i].style.transform = i < current ? 'scaleX(1)' : 'scaleX(0)';
      });
    }
    const elapsed = clock.reduced ? sceneLength : time - current * sceneLength;
    scenes[current](elapsed);
    fills[current].style.transform = `scaleX(${elapsed / sceneLength})`;
  }, () => {
    const action = clock.ended ? 'もう一度見る' : clock.playing ? '一時停止' : '再生';
    dialog.dataset.playing = String(clock.playing);
    stage.tabIndex = clock.reduced ? -1 : 0;
    stage.setAttribute('aria-disabled', String(clock.reduced));
    stage.setAttribute('aria-label', clock.reduced ? '案内図' : action);
    pill.textContent = clock.ended ? action : '一時停止中';
  });

  function select(index: number) {
    if (index >= 0 && index <= last) clock.seek(index * sceneLength);
  }

  // 矢印とスワイプ。本人が止めているあいだは動かさず、隣のシーンの完成図を見せる。
  function turn(way: number) {
    const index = current + way;
    if (index < 0 || index > last) return;
    if (clock.playing || clock.ended || clock.reduced) select(index);
    else clock.seek((index + 1) * sceneLength - (index < last ? 1 : 0), false);
  }

  function openModal() {
    if (backdrop.dataset.open === 'true') return;
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    try { sessionStorage.setItem(SESSION_SEEN_KEY, '1'); } catch {}
    if (dontShow) {
      dontShow.checked = false;
      try { dontShow.checked = Boolean(JSON.parse(localStorage.getItem(PREF_KEY) || '{}').hideIntroModal); } catch {}
    }
    backdrop.dataset.open = 'true';
    backdrop.setAttribute('aria-hidden', 'false');
    dialog.scrollTop = 0;
    select(0);
    clock.show(true);
    dialog.focus({ preventScroll: true });
    document.addEventListener('keydown', handleKey);
  }

  function closeModal() {
    document.removeEventListener('keydown', handleKey);
    clock.show(false);
    drag = null;
    track.classList.remove('is-dragging');
    position();
    if (dontShow) {
      try {
        const prefs = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
        prefs.hideIntroModal = dontShow.checked;
        localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
      } catch {}
    }
    backdrop.dataset.open = 'false';
    opener?.focus({ preventScroll: true });
    backdrop.setAttribute('aria-hidden', 'true');
  }

  function handleKey(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229 || event.metaKey || event.altKey || event.ctrlKey) return;
    if (event.key === 'Tab') {
      const controls = Array.from(dialog.querySelectorAll<HTMLElement>('button, a[href], input'))
        .filter(el => el.tabIndex >= 0 && el.getClientRects().length);
      const index = controls.indexOf(document.activeElement as HTMLElement);
      const next = index < 0 ? (event.shiftKey ? controls.length - 1 : 0)
        : (index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
      controls[next]?.focus();
    } else if (event.shiftKey) return;
    else if (event.key === 'Escape') closeModal();
    else if (event.key === 'ArrowRight') turn(1);
    else if (event.key === 'ArrowLeft') turn(-1);
    else if (event.key === ' ' && !clock.reduced) {
      if (event.target instanceof Element && event.target.closest('button, a, input, label')) {
        event.stopPropagation();
        return;
      }
      if (!event.repeat) clock.toggle();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  stage.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0 };
    stage.setPointerCapture(event.pointerId);
  });
  stage.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    if (!suppressClick) {
      if (Math.abs(dx) < 7 || Math.abs(dx) <= Math.abs(event.clientY - drag.y)) return;
      suppressClick = true;
      track.classList.add('is-dragging');
      clock.show(false);
    }
    drag.dx = dx;
    const edge = (current === 0 && dx > 0) || (current === last && dx < 0);
    if (!clock.reduced) position(edge ? dx * 0.22 : dx);
  });
  function release(event: PointerEvent) {
    if (drag?.id !== event.pointerId) return;
    const { dx } = drag;
    drag = null;
    track.classList.remove('is-dragging');
    if (event.type === 'pointerup' && Math.abs(dx) >= track.clientWidth * 0.13) {
      turn(-Math.sign(dx));
    }
    position();
    clock.show(true);
  }
  stage.addEventListener('pointerup', release);
  stage.addEventListener('pointercancel', release);
  stage.addEventListener('click', event => {
    if (event.detail && suppressClick) return;
    clock.toggle();
  });
  chapters.forEach((button, i) => button.addEventListener('click', () => select(i)));
  dialog.querySelector('#intro-close-x')?.addEventListener('click', closeModal);
  dialog.querySelector('#intro-enter-btn')?.addEventListener('click', closeModal);
  backdrop.addEventListener('click', event => {
    if (event.target === backdrop) closeModal();
  });
  return { openModal };
}
