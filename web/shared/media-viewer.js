(() => {
  const viewer = document.querySelector('[data-media-viewer]');
  if (!viewer) return;

  const nav = {
    ArrowLeft: viewer.querySelector('[data-viewer-previous]'),
    ArrowRight: viewer.querySelector('[data-viewer-next]'),
    Escape: viewer.querySelector('[data-viewer-back]'),
  };
  document.addEventListener('keydown', (event) => {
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
