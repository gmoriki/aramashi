import { aboutLength, motionClock, moveParts } from './tsunaguMotion';

export function initAboutFlowDiagram(consoleHref: string, githubHref: string): void {

  const root = document.getElementById('about-flow');
  const stageEl = document.getElementById('afStage');
  const captionEl = document.getElementById('afCaption');
  const roModeLabel = document.getElementById('afRoModeLabel');
  const actionLink = document.getElementById('afActionLink');
  const actionText = document.getElementById('afActionText');
  const actionArrow = document.getElementById('afActionArrow');
  const actionExt = document.getElementById('afActionExt');
  const playToggle = document.getElementById('afPlayToggle');
  const playLabel = document.getElementById('afPlayLabel');
  const iconPause = document.getElementById('afIconPause');
  const iconPlay = document.getElementById('afIconPlay');

  if (!root || !stageEl) return;

  const MODE_META = {
    human: {
      badge: '人が使う',
      caption: '国の会議資料を年表と要点でつかみ、教務・IR・経営など担当の目で公式PDFの原本へ戻ります。',
      linkHref: consoleHref,
      linkText: '年表をひらく',
      external: false,
    },
    ai: {
      badge: 'AI が使う',
      caption: 'Copilot・Gemini・Claude など職場の AI から直接照会し、学内資料をあらまし側へアップロードせず公式URL付きの根拠を返します。',
      linkHref: githubHref,
      linkText: 'GitHub で仕様を見る',
      external: true,
    },
  };

  type Mode = keyof typeof MODE_META;
  let currentMode: Mode = root.dataset.mode === 'ai' ||
    document.getElementById('tab-ai')?.getAttribute('aria-selected') === 'true' ? 'ai' : 'human';
  const draw = {
    human: moveParts(stageEl.querySelector('[data-for="human"].af-desktop')!),
    ai: moveParts(stageEl.querySelector('[data-for="ai"].af-desktop')!),
  };
  const drawMobile = {
    human: moveParts(stageEl.querySelector('[data-for="human"].af-mobile')!),
    ai: moveParts(stageEl.querySelector('[data-for="ai"].af-mobile')!),
  };
  const clock = motionClock(aboutLength, time => {
    const at = clock.reduced ? aboutLength : time;
    draw[currentMode](at);
    drawMobile[currentMode](at);
  }, () => {
    const label = clock.ended ? 'もう一度見る' : clock.playing ? '一時停止' : '再生';
    playToggle?.setAttribute('aria-pressed', String(!clock.playing));
    playToggle?.setAttribute('aria-label', label);
    if (playLabel) playLabel.textContent = label;
    if (iconPause) iconPause.style.display = clock.playing ? '' : 'none';
    if (iconPlay) iconPlay.style.display = clock.playing ? 'none' : '';
  });

  function syncChrome() {
    const cfg = MODE_META[currentMode];
    root!.setAttribute('data-mode', currentMode);
    if (roModeLabel) roModeLabel.textContent = cfg.badge;
    if (captionEl) captionEl.textContent = cfg.caption;
    if (actionLink) {
      actionLink.setAttribute('href', cfg.linkHref);
      if (cfg.external) {
        actionLink.setAttribute('target', '_blank');
        actionLink.setAttribute('rel', 'noopener noreferrer');
      } else {
        actionLink.removeAttribute('target');
        actionLink.removeAttribute('rel');
      }
    }
    if (actionText) actionText.textContent = cfg.linkText;
    if (actionArrow) actionArrow.style.display = cfg.external ? 'none' : '';
    if (actionExt) actionExt.style.display = cfg.external ? '' : 'none';
    clock.seek(0);
  }

  function toggleMode() {
    currentMode = currentMode === 'human' ? 'ai' : 'human';
    syncChrome();
    window.dispatchEvent(new CustomEvent('aramashi-flow-scenario-change', {
      detail: { scenario: currentMode === 'ai' ? 'ai' : 'overview' },
    }));
  }

  stageEl.addEventListener('click', toggleMode);
  stageEl.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!event.repeat) toggleMode();
    }
  });
  playToggle?.addEventListener('click', () => clock.toggle());
  window.addEventListener('aramashi-about-mode-change', event => {
    const mode = (event as CustomEvent).detail?.mode;
    if ((mode === 'ai' || mode === 'human') && mode !== currentMode) {
      currentMode = mode;
      syncChrome();
    }
  });

  syncChrome();
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(entries => {
      clock.show(entries[entries.length - 1].intersectionRatio >= 0.12);
    }, { threshold: 0.12 });
    observer.observe(stageEl);
  } else clock.show(true);
}
