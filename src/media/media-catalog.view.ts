import { mediaKind } from './media-calendar';
import { dayLabel } from './media-calendar.view';
import {
  MediaCatalogService,
  MediaEntry,
  MediaFilters,
} from './media-catalog.service';
import { hasPhotoPreview } from './media-preview.service';

export const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const formatNumber = new Intl.NumberFormat('ru-RU');

export function archiveHref(base: string, filters: MediaFilters, page = 1) {
  const params = new URLSearchParams();
  if (page > 1) params.set('page', String(page));
  if (filters.query) params.set('q', filters.query);
  if (filters.year) params.set('year', filters.year);
  if (filters.day) params.set('day', filters.day);
  return escapeHtml(`${base}${params.size ? `?${params}` : ''}`);
}

function renderEntry(
  entry: MediaEntry,
  filters: MediaFilters,
  rotations: ReadonlyMap<string, number>,
) {
  const name = escapeHtml(entry.sourcePath.split('/').at(-1) ?? '');
  const directory = escapeHtml(
    entry.sourcePath.split('/').slice(0, -1).join('/'),
  );
  const file = `/media/files/${entry.id}`;
  const view = archiveHref(`/media/view/${entry.id}`, filters);
  const selectable = Boolean(filters.day);
  const groupYear = entry.captureDate?.slice(0, 4) ?? 'undated';
  const select = selectable
    ? `<button type="button" class="media-select" data-media-select data-media-id="${entry.id}" aria-pressed="false" aria-label="Выбрать ${name}"><span data-select-num></span></button>`
    : '';
  const kind = mediaKind(entry);
  const [icon, label] =
    kind === 'video'
      ? ['▶', 'Видео']
      : kind === 'photo'
        ? ['▧', 'Фото']
        : ['▤', 'Файл'];
  return `<li id="media-${entry.id}"${selectable ? ` data-media-id="${entry.id}" data-media-year="${groupYear}"` : ''}>${select}<a class="media-card-link" href="${view}">
    <span class="media-card-preview">
      <span class="media-card-placeholder" aria-hidden="true"><span>${icon}</span>${label}</span>
      ${hasPhotoPreview(entry) ? `<img data-media-thumb src="/media/thumbnails/${entry.id}${rotations.get(entry.sha256) ? `?r=${rotations.get(entry.sha256)}` : ''}" loading="lazy" decoding="async" alt="" />` : ''}
    </span>
    <strong title="${name}">${name}</strong>
    <small class="media-card-path" title="${directory}">${directory}</small>
  </a>
  <div class="media-card-info">
    <small>${entry.captureDate ?? 'Без даты'} · ${formatNumber.format(entry.bytes)} Б</small>
    <a href="${file}?download=1" aria-label="Скачать ${name}" title="Скачать оригинал">↓</a>
  </div></li>`;
}

export function renderCatalog(
  catalog: Awaited<ReturnType<MediaCatalogService['list']>>,
  filters: MediaFilters,
  rotations: ReadonlyMap<string, number> = new Map(),
  folders: readonly string[] = [],
) {
  const { query, year, day } = filters;
  const { entries, years, total, matches, page, pageCount, yearStats } =
    catalog;
  const yearOptions = years
    .map(
      (option) =>
        `<option value="${option}"${option === year ? ' selected' : ''}>${option === 'undated' ? 'Без даты' : option}</option>`,
    )
    .join('');
  const renderList = (items: MediaEntry[]) =>
    `<ul class="media-files">${items.map((entry) => renderEntry(entry, filters, rotations)).join('')}</ul>`;
  const originals = day
    ? [...yearStats]
        .map(([groupYear, stats]) => {
          const items = entries.filter((entry) =>
            entry.captureDate?.startsWith(`${groupYear}-`),
          );
          if (!items.length) return '';
          const other = stats.count - stats.photos - stats.videos;
          return `<div class="media-year-heading"><h3>${groupYear}</h3><button type="button" data-select-year="${groupYear}">Выбрать все</button></div>
            <p>Фото: ${stats.photos} · Видео: ${stats.videos}${other ? ` · Другие: ${other}` : ''}</p>
            ${renderList(items)}`;
        })
        .join('')
    : renderList(entries);
  const pageLink = (target: number, label: string) =>
    `<a href="${archiveHref('/media', filters, target)}">${label}</a>`;
  return `<section class="editor-card" aria-label="Каталог оригиналов"${day ? ` data-media-day="${day}" data-media-selection="${query || year ? 'filtered' : 'day'}"` : ''}>
    ${
      day
        ? `<h2>${dayLabel(day)} — все годы</h2><p><a href="/media/calendar?month=${Number(day.slice(0, 2))}">← К месяцу</a></p><div class="media-filters"><p data-selection-count>Выбрано: 0</p><button type="button" data-clear-selection>Сбросить выбранное</button><button type="button" data-trash-selection>В корзину</button>
        <label>Видео <select data-slideshow-format><option value="vertical">Вертикальное</option><option value="horizontal">Горизонтальное</option></select></label>
        <label>Музыка <select data-slideshow-music><option value="">Без музыки</option></select></label>
        <audio data-slideshow-preview controls hidden></audio>
        <form data-music-upload class="media-filters">
          <label>Свой MP3 <input type="file" name="file" accept=".mp3,audio/mpeg" required /></label>
          <label>Название <input name="title" maxlength="80" /></label>
          <button type="submit">Добавить трек</button>
        </form>
        <button type="button" data-slideshow>Сделать видео</button>
        <p data-slideshow-result role="status"></p></div>
      <form data-favorite-form class="media-filters">
        <label>Папка избранного <select name="folder"><option value="">Выберите</option>${folders.map((folder) => `<option value="${escapeHtml(folder)}">${escapeHtml(folder)}</option>`).join('')}</select></label>
        <label>Новая папка <input name="folderName" maxlength="64" autocomplete="off" /></label>
        <button type="submit">В избранное</button>
        <p data-favorite-result role="status"></p>
      </form>`
        : ''
    }
    <form method="get" action="/media" class="media-filters">
      ${day ? `<input type="hidden" name="day" value="${day}" />` : ''}
      <label>Имя или папка <input type="search" name="q" value="${escapeHtml(query)}" maxlength="160" /></label>
      <label>Год <select name="year"><option value="">Все годы</option>${yearOptions}</select></label>
      <button type="submit">Найти</button>
      ${query || year ? `<a href="/media${day ? `?day=${day}` : ''}">Сбросить</a>` : ''}
    </form>
    <p>Найдено: ${formatNumber.format(matches)} из ${formatNumber.format(total)}</p>
    ${entries.length ? originals : '<p>По этим фильтрам ничего не найдено.</p>'}
    ${
      pageCount > 1
        ? `<nav class="media-filters media-pagination" aria-label="Страницы каталога">
      ${page > 1 ? pageLink(page - 1, '← Назад') : ''}
      <span>Страница ${page} из ${pageCount}</span>
      ${page < pageCount ? pageLink(page + 1, 'Дальше →') : ''}
    </nav>`
        : ''
    }
  </section>
  ${day || entries.some(hasPhotoPreview) ? '<script src="/shared/media-grid.js?v=5" defer></script>' : ''}`;
}
