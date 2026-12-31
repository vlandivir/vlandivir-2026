import {
  MediaCatalogService,
  MediaFilters,
  isInlineMedia,
} from './media-catalog.service';
import { mediaKind } from './media-calendar';
import { needsBrowserCopy } from './media-playback';
import { archiveHref, escapeHtml } from './media-catalog.view';
import { hasViewerPreview } from './media-preview.service';
import { isYandexEntry, mediaSourceLabel } from './media-yandex';

export function renderViewer(
  view: NonNullable<Awaited<ReturnType<MediaCatalogService['viewer']>>>,
  filters: MediaFilters,
  browserCopyReady = false,
  rotation = 0,
) {
  const { entry, previous, next, position, total, page } = view;
  const source = `/media/files/${entry.id}`;
  const back = `${archiveHref('/media', filters, page)}#media-${entry.id}`;
  const title = escapeHtml(entry.sourcePath.split('/').at(-1) ?? '');
  const inline = isInlineMedia(entry);
  const remotePhoto = hasViewerPreview(entry) && !inline;
  const media =
    entry.contentType === 'video/mp4'
      ? `<video data-viewer-media src="${source}" controls preload="metadata" playsinline aria-label="${title}"></video>`
      : browserCopyReady
        ? `<video data-viewer-media src="/media/play/${entry.id}" controls preload="metadata" playsinline aria-label="${title}"></video>`
        : remotePhoto
          ? `<img data-viewer-media src="/media/preview/${entry.id}" alt="${title}" />`
          : `<img data-viewer-media src="${source}" alt="${title}" />`;
  const link = (id: string, label: string, direction: 'previous' | 'next') =>
    `<a class="ghost-btn" data-viewer-${direction} href="${archiveHref(`/media/view/${id}`, filters)}">${label}</a>`;
  const rotatable = mediaKind(entry) === 'photo';
  return `<section class="editor-card media-viewer" data-media-viewer data-media-id="${entry.id}" aria-label="Просмотр оригинала"${filters.day ? ` data-media-day="${filters.day}"` : ''}>
    <nav class="media-viewer-controls" aria-label="Навигация по файлам">
      <a class="ghost-btn" data-viewer-back href="${back}">К списку</a>
      ${rotatable ? '<button type="button" class="ghost-btn" data-rotate="-90">Повернуть влево</button><button type="button" class="ghost-btn" data-rotate="90">Повернуть вправо</button>' : ''}
      ${filters.day ? `<button type="button" class="ghost-btn" data-media-select data-media-id="${entry.id}" aria-pressed="false" aria-label="Выбрать ${title}">Выбрать <span data-select-num></span></button>` : ''}
      ${previous ? link(previous, '← Предыдущий', 'previous') : ''}
      <span class="media-viewer-position">${position} из ${total}</span>
      ${next ? link(next, 'Следующий →', 'next') : ''}
      ${inline || browserCopyReady ? '<button class="ghost-btn" data-viewer-fullscreen type="button" hidden>На весь экран</button>' : ''}
    </nav>
    ${
      inline || browserCopyReady || remotePhoto
        ? `<div class="media-stage" data-rotation="${rotation}">${media}</div><p data-viewer-error role="status" hidden>Не удалось открыть файл в браузере. Попробуйте скачать оригинал.</p>`
        : isYandexEntry(entry) && mediaKind(entry) === 'video'
          ? `<div class="media-stage"><img data-viewer-media src="/media/preview/${entry.id}" alt="${title}" /></div><p>Для этого видео доступно скачивание оригинала.</p>`
          : needsBrowserCopy(entry)
            ? '<p>Копия для просмотра в браузере ещё готовится. Оригинал можно скачать.</p>'
            : '<p>Для этого формата предпросмотр пока недоступен. Можно скачать оригинал.</p>'
    }
    <div class="media-viewer-details">
      <h2 class="media-viewer-title">${title}</h2>
      <p class="media-viewer-meta">${entry.captureDate ?? 'Без даты'} · ${escapeHtml(entry.sourcePath)} · <span class="badge media-source">${mediaSourceLabel(entry)}</span></p>
      <a class="ghost-btn" href="${source}?download=1">Скачать оригинал</a>
      ${
        rotatable
          ? `<form data-note-form class="media-note-form">
        <label>Дата заметки <input type="date" name="date" value="${entry.captureDate ?? ''}" required autocomplete="off" /></label>
        <label class="media-note-comment">Комментарий <textarea name="text" maxlength="4000" autocomplete="off"></textarea></label>
        <button type="submit" class="primary-btn">В заметки и Telegram</button>
        <p data-note-result role="status"></p>
      </form>`
          : ''
      }
    </div>
  </section>
  <script src="/shared/media-viewer.js?v=3" defer></script>
  ${filters.day ? '<script src="/shared/media-grid.js?v=8" defer></script>' : ''}`;
}
