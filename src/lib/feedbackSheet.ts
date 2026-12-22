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
  const message = sheet.querySelector('textarea')!;
  const name = sheet.querySelector<HTMLInputElement>('#feedback-name')!;
  const organization = sheet.querySelector<HTMLInputElement>('#feedback-organization')!;
  const email = sheet.querySelector<HTMLInputElement>('#feedback-email')!;
  const chip = sheet.querySelector<HTMLButtonElement>('#feedback-context')!;
  const check = sheet.querySelector<HTMLElement>('#feedback-check')!;
  const error = sheet.querySelector<HTMLElement>('#feedback-error')!;
  const send = sheet.querySelector<HTMLButtonElement>('button[type=submit]')!;
  const done = sheet.querySelector<HTMLElement>('#feedback-done')!;
  const doneNote = sheet.querySelector<HTMLElement>('#feedback-done-note')!;
  const doneTime = sheet.querySelector<HTMLElement>('#feedback-done-time')!;
  const doneTagsRow = sheet.querySelector<HTMLElement>('#feedback-done-tags-row')!;
  const doneTags = sheet.querySelector<HTMLElement>('#feedback-done-tags')!;
  const doneContextRow = sheet.querySelector<HTMLElement>('#feedback-done-context-row')!;
  const doneContext = sheet.querySelector<HTMLElement>('#feedback-done-context')!;
  const doneAgain = sheet.querySelector<HTMLButtonElement>('#feedback-done-again');
  const tags = Array.from(form.querySelectorAll<HTMLInputElement>('input[name=tags]'));
  const selected = () => tags.filter(tag => tag.checked);
  const neutralPlaceholder = message.placeholder;
  let context: { meetingId?: string; themeSlug?: string } = {};
  let lastTrigger: HTMLElement | undefined;
  let token = '';
  let widget: { api: Turnstile; id: string } | undefined;
  let generation = 0;
  let sending = false;
  let backdropPressed = false;

  function updatePlaceholder() {
    const choices = selected();
    if (choices.length === 0) message.placeholder = neutralPlaceholder;
    else if (choices.length === 1) message.placeholder = choices[0].dataset.example!;
    else message.placeholder = '選んだタグについて、気づいたことやご希望を自由にお書きください。';
  }

  function refresh() {
    sheet.querySelector('#feedback-count')!.textContent = `${message.value.length} / 1,000`;
    send.disabled = sending || !token || !message.value.trim();
  }

  function removeWidget() {
    generation++;
    if (widget) widget.api.remove(widget.id);
    widget = undefined;
    token = '';
  }

  async function mountTurnstile(current: number) {
    const sitekey = sheet.dataset.sitekey;
    if (!sitekey) {
      error.textContent = '現在フォームは準備中です。メール窓口をご利用ください。';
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
        sitekey, action: 'feedback', size: check.clientWidth < 300 ? 'compact' : 'flexible',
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

  function prepareForm(trigger?: HTMLElement) {
    const { feedbackMeeting, feedbackTheme, feedback } = trigger?.dataset ?? {};
    context = feedbackMeeting ? { meetingId: feedbackMeeting } : feedbackTheme ? { themeSlug: feedbackTheme } : {};
    chip.hidden = !feedbackMeeting && !feedbackTheme;
    if (!chip.hidden) {
      const label = `対象：${feedbackMeeting || feedbackTheme}`;
      chip.querySelector('span')!.textContent = label;
      chip.setAttribute('aria-label', `${label} を添付から外す`);
    }
    for (const tag of tags) tag.checked = feedback === 'search' && tag.value === 'request';
    updatePlaceholder();
    if (feedback === 'search') message.placeholder = 'お探しの会議やテーマを教えてください。検索語は自動送信されません。';
    error.textContent = '';
    done.hidden = true;
    form.hidden = false;
    sending = false;
    send.textContent = '送信する';
    refresh();
    form.scrollTop = 0;
  }

  async function open(trigger: HTMLElement) {
    lastTrigger = trigger;
    const current = ++generation;
    prepareForm(trigger);
    sheet.showModal();
    form.scrollTop = 0;
    await mountTurnstile(current);
  }

  document.addEventListener('click', event => {
    const trigger = event.target instanceof Element && event.target.closest<HTMLElement>('[data-feedback]');
    if (trigger && !sheet.open) void open(trigger);
  });
  // 親の検索・会議シートのショートカットやフォーカス制御を発火させない。
  sheet.addEventListener('keydown', event => event.stopPropagation());
  sheet.querySelector('#feedback-close')!.addEventListener('click', () => sheet.close());
  sheet.querySelector('#feedback-done-close')?.addEventListener('click', () => sheet.close());
  doneAgain?.addEventListener('click', () => {
    const current = ++generation;
    form.reset();
    prepareForm(lastTrigger);
    message.focus();
    void mountTurnstile(current);
  });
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
    backdropPressed = false;
    send.textContent = '送信する';
  });
  chip.addEventListener('click', () => {
    context = {};
    chip.hidden = true;
    message.focus();
  });
  for (const tag of tags) tag.addEventListener('change', updatePlaceholder);
  message.addEventListener('input', refresh);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (send.disabled || sending) return;
    const current = generation;
    const chosenTags = selected();
    const chosenTagLabels = chosenTags.map(tag => tag.dataset.label || `#${tag.value}`);
    const submittedContext = context.meetingId || context.themeSlug || '';
    const hasEmail = Boolean(email.value.trim());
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
          tags: chosenTags.map(tag => tag.value),
          message: message.value.trim(), ...context,
          name: name.value.trim() || undefined,
          organization: organization.value.trim() || undefined,
          email: email.value.trim() || undefined,
          turnstileToken: token,
        }),
      });
      const result = await response.json();
      if (current !== generation) return;
      if (!response.ok || result.ok !== true) {
        error.textContent = result.error || '送信できませんでした。入力内容をご確認ください。';
      } else {
        const now = new Date();
        const hh = String(now.getHours()).padStart(2, '0');
        const mm = String(now.getMinutes()).padStart(2, '0');
        doneTime.textContent = `完了（${hh}:${mm}）`;
        doneNote.textContent = hasEmail
          ? '返信先をご記入いただいたため、内容を確認のうえお返事いたします。'
          : '使いながら気づいたことがあれば、いつでもまたお聞かせください。';
        if (chosenTagLabels.length > 0) {
          doneTags.textContent = chosenTagLabels.join('  ');
          doneTagsRow.hidden = false;
        } else {
          doneTagsRow.hidden = true;
        }
        if (submittedContext) {
          doneContext.textContent = submittedContext;
          doneContextRow.hidden = false;
        } else {
          doneContextRow.hidden = true;
        }
        removeWidget();
        form.reset();
        form.hidden = true;
        done.hidden = false;
        done.scrollTop = 0;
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
