interface Turnstile {
  render(container: HTMLElement, options: {
    sitekey: string;
    action: string;
    size: 'flexible' | 'compact';
    callback: (token: string) => void;
    'error-callback': () => void;
    'expired-callback': () => void;
  }): string;
  remove(id: string): void;
  reset(id: string): void;
}

let loading: Promise<Turnstile> | undefined;
function loadTurnstile() {
  if (loading) return loading;
  loading = new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      script.remove();
      loading = undefined;
      reject(new Error('Turnstile unavailable'));
    };
    const timeout = window.setTimeout(fail, 15000);
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.referrerPolicy = 'no-referrer';
    script.onload = () => {
      clearTimeout(timeout);
      const api = (window as Window & { turnstile?: Turnstile }).turnstile;
      if (api) resolve(api);
      else fail();
    };
    script.onerror = () => { clearTimeout(timeout); fail(); };
    document.head.append(script);
  });
  return loading;
}

export function initFeedbackSheet() {
  const sheet = document.querySelector<HTMLDialogElement>('#feedback-sheet')!;
  const form = sheet.querySelector('form')!;
  const body = sheet.querySelector<HTMLElement>('.fb-body')!;
  const message = sheet.querySelector('textarea')!;
  const email = sheet.querySelector<HTMLInputElement>('#feedback-email')!;
  const details = sheet.querySelector('details')!;
  const chip = sheet.querySelector<HTMLButtonElement>('#feedback-context')!;
  const check = sheet.querySelector<HTMLElement>('#feedback-check')!;
  const error = sheet.querySelector<HTMLElement>('#feedback-error')!;
  const send = sheet.querySelector<HTMLButtonElement>('button[type=submit]')!;
  const done = sheet.querySelector<HTMLElement>('#feedback-done')!;
  const selected = () => form.querySelector<HTMLInputElement>('input:checked')!;
  let context: { meetingId?: string; themeSlug?: string } = {};
  let token = '';
  let widget: { api: Turnstile; id: string } | undefined;
  let generation = 0;
  let sending = false;
  let backdropPressed = false;

  function refresh() {
    sheet.querySelector('#feedback-count')!.textContent = `${message.value.length} / 1,000文字`;
    send.disabled = sending || !token || !message.value.trim();
  }

  function removeWidget() {
    generation++;
    if (widget) widget.api.remove(widget.id);
    widget = undefined;
    token = '';
  }

  async function open(trigger: HTMLElement) {
    const current = ++generation;
    const { feedbackMeeting, feedbackTheme, feedback } = trigger.dataset;
    context = feedbackMeeting ? { meetingId: feedbackMeeting } : feedbackTheme ? { themeSlug: feedbackTheme } : {};
    chip.hidden = !feedbackMeeting && !feedbackTheme;
    if (!chip.hidden) {
      const label = feedbackMeeting ? `会議ID：${feedbackMeeting}` : `テーマ：${feedbackTheme}`;
      chip.querySelector('span')!.textContent = label;
      chip.setAttribute('aria-label', `${label} を添付から外す`);
    }
    if (feedback === 'search') form.querySelector<HTMLInputElement>('[value=request]')!.checked = true;
    message.placeholder = feedback === 'search'
      ? 'お探しの会議やテーマを教えてください。検索語は自動送信されません。'
      : selected().dataset.example!;
    error.textContent = '';
    done.hidden = true;
    form.hidden = false;
    sending = false;
    refresh();
    sheet.showModal();
    body.scrollTop = 0;

    const sitekey = sheet.dataset.sitekey;
    if (!sitekey) {
      error.textContent = '現在フォームは準備中です。下記のメール窓口をご利用ください。';
      return;
    }
    const checkError = '不正送信防止の確認ができません。フォームを開き直すか、メールをご利用ください。';
    const failed = () => {
      if (current !== generation) return;
      token = '';
      refresh();
      error.textContent = checkError;
    };
    try {
      const api = await loadTurnstile();
      if (current !== generation || !sheet.open) return;
      const id = api.render(check, {
        sitekey, action: 'feedback', size: form.clientWidth < 300 ? 'compact' : 'flexible',
        callback: (value) => {
          if (current !== generation) return;
          token = value;
          if (error.textContent === checkError) error.textContent = '';
          refresh();
        },
        'error-callback': failed,
        'expired-callback': () => { if (current === generation) { token = ''; refresh(); } },
      });
      widget = { api, id };
    } catch { failed(); }
  }

  document.addEventListener('click', event => {
    const trigger = event.target instanceof Element && event.target.closest<HTMLElement>('[data-feedback]');
    if (trigger && !sheet.open) void open(trigger);
  });
  // 親の検索・会議シートのショートカットやフォーカス制御を発火させない。
  sheet.addEventListener('keydown', event => event.stopPropagation());
  sheet.querySelector('#feedback-close')!.addEventListener('click', () => sheet.close());
  sheet.querySelector('#feedback-done-close')?.addEventListener('click', () => sheet.close());
  // 文字選択を背景で終えると、共通の祖先である dialog に click が届く。
  sheet.addEventListener('pointerdown', event => {
    backdropPressed = event.target === sheet;
  });
  sheet.addEventListener('pointercancel', () => { backdropPressed = false; });
  sheet.addEventListener('click', event => {
    if (backdropPressed && event.target === sheet) sheet.close();
    backdropPressed = false;
  });
  sheet.addEventListener('close', () => {
    removeWidget();
    form.reset();
    details.open = false;
    email.disabled = true;
    backdropPressed = false;
    send.textContent = '送信する';
  });
  chip.addEventListener('click', () => {
    context = {};
    chip.hidden = true;
    message.focus();
  });
  form.addEventListener('change', event => {
    if (event.target instanceof HTMLInputElement && event.target.name === 'category') {
      message.placeholder = selected().dataset.example!;
    }
  });
  message.addEventListener('input', refresh);
  // 自動入力された返信先を閉じたまま送信しない。
  details.addEventListener('toggle', () => {
    email.disabled = !details.open;
    if (details.open) details.scrollIntoView({ block: 'nearest' });
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (send.disabled || sending) return;
    const current = generation;
    sending = true;
    refresh();
    send.textContent = '送信中…';
    error.textContent = '';
    try {
      const response = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({
          category: selected().value, message: message.value.trim(), ...context,
          email: details.open ? email.value.trim() || undefined : undefined,
          turnstileToken: token,
        }),
      });
      const result = await response.json();
      if (current !== generation) return;
      if (!response.ok || result.ok !== true) {
        error.textContent = result.error || '送信できませんでした。入力内容をご確認ください。';
      } else {
        removeWidget();
        form.reset();
        form.hidden = true;
        done.hidden = false;
        done.focus();
        return;
      }
    } catch {
      if (current !== generation) return;
      error.textContent = '受付を確認できませんでした。時間をおいてもう一度お試しください。';
    }
    sending = false;
    send.textContent = '送信する';
    token = '';
    refresh();
    if (widget) widget.api.reset(widget.id);
  });
}
