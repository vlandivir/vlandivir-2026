import {
  MediaCatalogService,
  MediaFilters,
  isInlineMedia,
} from './media-catalog.service';
import { needsBrowserCopy } from './media-playback';
import { archiveHref, escapeHtml } from './media-catalog.view';

export function renderViewer(
  view: NonNullable<Awaited<ReturnType<MediaCatalogService['viewer']>>>,
  filters: MediaFilters,
  browserCopyReady = false,
) {
  const { entry, previous, next, position, total, page } = view;
  const source = `/media/files/${entry.id}`;
  const back = `${archiveHref('/media', filters, page)}#media-${entry.id}`;
  const title = escapeHtml(entry.sourcePath.split('/').at(-1) ?? '');
  const inline = isInlineMedia(entry);
  const media =
    entry.contentType === 'video/mp4'
      ? `<video data-viewer-media src="${source}" controls preload="metadata" playsinline aria-label="${title}"></video>`
      : browserCopyReady
        ? `<video data-viewer-media src="/media/play/${entry.id}" controls preload="metadata" playsinline aria-label="${title}"></video>`
        : `<img data-viewer-media src="${source}" alt="${title}" />`;
  const link = (id: string, label: string, direction: 'previous' | 'next') =>
    `<a data-viewer-${direction} href="${archiveHref(`/media/view/${id}`, filters)}">${label}</a>`;
  return `<section class="editor-card media-viewer" data-media-viewer aria-label="Просмотр оригинала">
    <nav class="media-viewer-controls" aria-label="Навигация по файлам">
      <a data-viewer-back href="${back}">К списку</a>
      ${previous ? link(previous, '← Предыдущий', 'previous') : ''}
      <span>${position} из ${total}</span>
      ${next ? link(next, 'Следующий →', 'next') : ''}
      ${inline || browserCopyReady ? '<button data-viewer-fullscreen type="button" hidden>На весь экран</button>' : ''}
    </nav>
    ${
      inline || browserCopyReady
        ? `<div class="media-stage">${media}</div><p data-viewer-error role="status" hidden>Не удалось открыть файл в браузере. Попробуйте скачать оригинал.</p>`
        : needsBrowserCopy(entry)
          ? '<p>Копия для просмотра в браузере ещё готовится. Оригинал можно скачать.</p>'
          : '<p>Для этого формата предпросмотр пока недоступен. Можно скачать оригинал.</p>'
    }
    <div class="media-viewer-details">
      <h2>${title}</h2>
      <p>${entry.captureDate ?? 'Без даты'} · ${escapeHtml(entry.sourcePath)}</p>
      <a href="${source}?download=1">Скачать оригинал</a>
    </div>
  </section>
  <script src="/shared/media-viewer.js?v=1" defer></script>`;
}
