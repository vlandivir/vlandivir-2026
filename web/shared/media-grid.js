(() => {
  for (const image of document.querySelectorAll('[data-media-thumb]')) {
    const fallback = () => {
      image.hidden = true;
    };
    image.addEventListener('error', fallback, { once: true });
    if (image.complete && !image.naturalWidth) fallback();
  }

  const root = document.querySelector('[data-media-day]');
  if (!root || !/^\d{2}-\d{2}$/.test(root.dataset.mediaDay || '')) return;
  const storageKey = `vlandivir-media-selection:${root.dataset.mediaDay}`;
  const buttons = [...root.querySelectorAll('[data-media-select]')];
  const listed = new Set(
    [...root.querySelectorAll('li[data-media-id]')].map(
      (item) => item.dataset.mediaId,
    ),
  );

  function read() {
    try {
      const value = JSON.parse(localStorage.getItem(storageKey) || '[]');
      if (!Array.isArray(value)) return [];
      return value.filter(
        (id) => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id),
      );
    } catch {
      return [];
    }
  }

  function write(ids) {
    if (ids.length) localStorage.setItem(storageKey, JSON.stringify(ids));
    else localStorage.removeItem(storageKey);
  }

  let selected = read();
  if (root.dataset.mediaSelection === 'day') {
    selected = selected.filter((id) => listed.has(id));
    write(selected);
  }

  function paint() {
    const position = new Map(selected.map((id, index) => [id, index + 1]));
    for (const button of buttons) {
      const number = position.get(button.dataset.mediaId);
      button.setAttribute('aria-pressed', number ? 'true' : 'false');
      const badge = button.querySelector('[data-select-num]');
      if (badge) badge.textContent = number ? String(number) : '';
      button.closest('li')?.classList.toggle('is-selected', Boolean(number));
    }
    const status = root.querySelector('[data-selection-count]');
    if (status) status.textContent = `Выбрано: ${selected.length}`;
    const hasSelection = selected.length > 0;
    for (const control of root.querySelectorAll('[data-needs-selection]')) {
      control.disabled = !hasSelection;
    }
  }

  function toggle(id) {
    const index = selected.indexOf(id);
    if (index >= 0) selected.splice(index, 1);
    else selected.push(id);
    write(selected);
    paint();
  }

  for (const button of buttons) {
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggle(button.dataset.mediaId);
    });
  }
  for (const button of root.querySelectorAll('[data-select-year]')) {
    button.addEventListener('click', () => {
      const year = CSS.escape(button.dataset.selectYear);
      for (const item of root.querySelectorAll(
        `li[data-media-year="${year}"]`,
      )) {
        if (!selected.includes(item.dataset.mediaId)) {
          selected.push(item.dataset.mediaId);
        }
      }
      write(selected);
      paint();
    });
  }
  root
    .querySelector('[data-clear-selection]')
    ?.addEventListener('click', () => {
      selected = [];
      write(selected);
      paint();
    });
  const musicSelect = root.querySelector('[data-slideshow-music]');
  const musicPreview = root.querySelector('[data-slideshow-preview]');
  if (musicSelect) {
    const saved = localStorage.getItem('vlandivir-media-music') || '';
    const applyMusic = () => {
      localStorage.setItem('vlandivir-media-music', musicSelect.value);
      if (!musicPreview) return;
      if (!musicSelect.value) {
        musicPreview.hidden = true;
        musicPreview.removeAttribute('src');
        return;
      }
      musicPreview.hidden = false;
      musicPreview.src = `/media/music/${musicSelect.value}/file`;
    };
    fetch('/media/music', { headers: { accept: 'application/json' } })
      .then((response) => (response.ok ? response.json() : { tracks: [] }))
      .then(({ tracks }) => {
        for (const track of tracks ?? []) {
          const option = document.createElement('option');
          option.value = track.id;
          option.textContent = track.title;
          musicSelect.append(option);
        }
        if ([...musicSelect.options].some((option) => option.value === saved)) {
          musicSelect.value = saved;
        }
        applyMusic();
      })
      .catch(() => undefined);
    musicSelect.addEventListener('change', applyMusic);
    root
      .querySelector('[data-music-upload]')
      ?.addEventListener('submit', async (event) => {
        event.preventDefault();
        const response = await fetch('/media/music', {
          method: 'POST',
          body: new FormData(event.currentTarget),
        });
        if (!response.ok) return;
        const track = await response.json();
        const option = document.createElement('option');
        option.value = track.id;
        option.textContent = track.title;
        musicSelect.append(option);
        musicSelect.value = track.id;
        applyMusic();
      });
  }
  root
    .querySelector('[data-slideshow]')
    ?.addEventListener('click', async () => {
      const result = root.querySelector('[data-slideshow-result]');
      const show = (message) => {
        if (result) result.textContent = message;
      };
      if (!selected.length) return show('Сначала отметьте фото.');
      const format =
        root.querySelector('[data-slideshow-format]')?.value || 'vertical';
      const response = await fetch('/media/slideshow', {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          ids: selected,
          format,
          musicId: root.querySelector('[data-slideshow-music]')?.value || '',
        }),
      });
      if (!response.ok) return show('Не удалось начать сборку.');
      const job = await response.json();
      const timer = setInterval(async () => {
        const status = await fetch(`/media/slideshow/${job.id}`, {
          headers: { accept: 'application/json' },
        });
        if (!status.ok) return;
        const next = await status.json();
        if (next.status === 'ready') {
          clearInterval(timer);
          show(`Готово, ${next.photoCount} фото, ${next.durationSec} с.`);
          result?.insertAdjacentHTML(
            'beforeend',
            ` <a href="/media/slideshow/${job.id}/file">Смотреть</a>`,
          );
        } else if (next.status === 'failed') {
          clearInterval(timer);
          show(next.error || 'Сборка не удалась.');
        } else show('Собираю видео…');
      }, 2000);
    });
  root
    .querySelector('[data-trash-selection]')
    ?.addEventListener('click', async () => {
      if (!selected.length) return;
      if (
        !confirm(
          `Удалить выбранные файлы: ${selected.length}? Файлы Яндекс.Диска попадут в корзину Диска.`,
        )
      )
        return;
      const result = root.querySelector('[data-trash-result]');
      const response = await fetch('/media/trash', {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ ids: selected }),
      });
      if (response.ok) location.reload();
      else if (result) {
        result.textContent = 'Не удалось перенести файлы в корзину.';
      }
    });
  const favoriteForm = root.querySelector('[data-favorite-form]');
  favoriteForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const result = root.querySelector('[data-favorite-result]');
    const show = (message) => {
      if (result) result.textContent = message;
    };
    try {
      let folder = favoriteForm.folder.value;
      const folderName = favoriteForm.folderName.value.trim();
      if (folderName) {
        const created = await fetch('/media/favorites/folders', {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ name: folderName }),
        });
        if (!created.ok) throw new Error('folder');
        folder = (await created.json()).folder;
      }
      if (!folder) return show('Выберите папку избранного.');
      if (!selected.length) return show('Сначала отметьте фото.');
      const response = await fetch('/media/favorites', {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ folder, ids: selected }),
      });
      if (!response.ok) throw new Error('copy');
      const payload = await response.json();
      const copied = payload.copied?.length ?? 0;
      const failed = payload.errors?.length ?? 0;
      show(
        `Скопировано: ${copied}${failed ? `. Не скопировано: ${failed}` : ''}.`,
      );
    } catch {
      show('Не удалось сохранить в избранное.');
    }
  });
  paint();
})();
