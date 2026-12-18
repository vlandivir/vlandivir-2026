(() => {
  const viewer = document.querySelector('[data-media-viewer]');
  if (!viewer) return;

  const nav = {
    ArrowLeft: viewer.querySelector('[data-viewer-previous]'),
    ArrowRight: viewer.querySelector('[data-viewer-next]'),
    Escape: viewer.querySelector('[data-viewer-back]'),
  };
  for (const button of viewer.querySelectorAll?.('[data-rotate]') ?? []) {
    button.addEventListener('click', async () => {
      const controls = [...viewer.querySelectorAll('[data-rotate]')];
      for (const control of controls) control.disabled = true;
      try {
        const response = await fetch(
          `/media/files/${viewer.dataset.mediaId}/rotation`,
          {
            method: 'POST',
            headers: {
              accept: 'application/json',
              'content-type': 'application/json',
            },
            body: JSON.stringify({ delta: Number(button.dataset.rotate) }),
          },
        );
        if (!response.ok) throw new Error('Rotation was not saved');
        const payload = await response.json();
        const stage = viewer.querySelector('.media-stage');
        if (stage) stage.dataset.rotation = String(payload.degrees);
      } catch {
        const notice = viewer.querySelector('[data-viewer-error]');
        if (notice) notice.hidden = false;
      } finally {
        for (const control of controls) control.disabled = false;
      }
    });
  }

  document.addEventListener('keydown', (event) => {
    if (
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      (event.key === 'r' || event.key === 'R') &&
      !event.target.closest?.('input, textarea, select, [contenteditable]')
    ) {
      const rotate = viewer.querySelector(
        `[data-rotate="${event.shiftKey ? '-90' : '90'}"]`,
      );
      if (!rotate) return;
      event.preventDefault();
      rotate.click();
      return;
    }
    if (
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      document.fullscreenElement ||
      (event.key !== 'Escape' &&
        event.target.closest?.(
          'video, input, textarea, select, [contenteditable]',
        ))
    )
      return;
    const target = Object.hasOwn(nav, event.key) && nav[event.key];
    if (!target) return;
    event.preventDefault();
    target.click();
  });

  const fullscreen = viewer.querySelector('[data-viewer-fullscreen]');
  if (fullscreen && document.fullscreenEnabled && viewer.requestFullscreen) {
    fullscreen.hidden = false;
    fullscreen.addEventListener('click', async () => {
      try {
        if (document.fullscreenElement === viewer)
          await document.exitFullscreen();
        else await viewer.requestFullscreen();
      } catch {
        // The large in-page preview remains available if fullscreen is denied.
      }
    });
    document.addEventListener('fullscreenchange', () => {
      fullscreen.textContent =
        document.fullscreenElement === viewer
          ? 'Выйти из полноэкранного режима'
          : 'На весь экран';
    });
  }

  const noteForm = viewer.querySelector('[data-note-form]');
  noteForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const result = viewer.querySelector('[data-note-result]');
    const show = (message) => {
      if (result) result.textContent = message;
    };
    const storageKey = `media-note-key:${viewer.dataset.mediaId}`;
    let idempotencyKey = sessionStorage.getItem(storageKey);
    if (!idempotencyKey) {
      idempotencyKey = crypto.randomUUID();
      sessionStorage.setItem(storageKey, idempotencyKey);
    }
    const button = noteForm.querySelector('button');
    if (button) button.disabled = true;
    try {
      const response = await fetch(
        `/media/files/${viewer.dataset.mediaId}/note`,
        {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            date: noteForm.date.value,
            text: noteForm.text.value,
            idempotencyKey,
          }),
        },
      );
      if (!response.ok) throw new Error('note');
      const payload = await response.json();
      show(
        payload.telegramSent
          ? `Заметка ${payload.noteId} отправлена в Telegram.`
          : `Заметка ${payload.noteId} сохранена. Telegram не отправлен, можно повторить.`,
      );
      if (payload.telegramSent) sessionStorage.removeItem(storageKey);
    } catch {
      show('Не удалось отправить заметку.');
    } finally {
      if (button) button.disabled = false;
    }
  });

  const media = viewer.querySelector('[data-viewer-media]');
  const notice = viewer.querySelector('[data-viewer-error]');
  if (!media || !notice) return;
  const showError = () => {
    notice.hidden = false;
  };
  media.addEventListener('error', showError, { once: true });
  if (
    media.error ||
    (media.tagName === 'IMG' && media.complete && !media.naturalWidth)
  ) {
    showError();
  }
})();
