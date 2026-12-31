import { mediaKind } from './media-calendar';
import { dayLabel } from './media-calendar.view';
import {
  MediaCatalogService,
  MediaEntry,
  MediaFilters,
} from './media-catalog.service';
import { hasPhotoPreview } from './media-preview.service';
import { isYandexEntry, mediaSourceLabel } from './media-yandex';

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
      ${hasPhotoPreview(entry) || (isYandexEntry(entry) && mediaKind(entry) === 'video') ? `<img data-media-thumb src="/media/thumbnails/${entry.id}${rotations.get(entry.sha256) ? `?r=${rotations.get(entry.sha256)}` : ''}" loading="lazy" decoding="async" alt="" />` : ''}
      <span class="badge media-source">${mediaSourceLabel(entry)}</span>
    </span>
    <strong title="${name}">${name}</strong>
    <small class="media-card-path" title="${directory}">${directory}</small>
  </a>
  <div class="media-card-info">
    <small>${entry.captureDate ?? 'Без даты'} · ${formatNumber.format(entry.bytes)} Б · ${mediaSourceLabel(entry)}</small>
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
          return `<div class="media-year-heading"><h3>${groupYear}</h3><button type="button" class="ghost-btn" data-select-year="${groupYear}">Выбрать все</button></div>
            <p>Фото: ${stats.photos} · Видео: ${stats.videos}${other ? ` · Другие: ${other}` : ''}</p>
            ${renderList(items)}`;
        })
        .join('')
    : renderList(entries);
  const pageLink = (target: number, label: string) =>
    `<a class="ghost-btn" href="${archiveHref('/media', filters, target)}">${label}</a>`;
  const found = `Найдено: ${formatNumber.format(matches)} из ${formatNumber.format(total)}`;
  const searchForm = `<form method="get" action="/media" class="${day ? 'media-toolbar' : 'media-filters'}">
      ${day ? '<h3>Поиск</h3><div class="media-toolbar-fields">' : ''}
      ${day ? `<input type="hidden" name="day" value="${day}" />` : ''}
      <label>Имя или папка <input type="search" name="q" value="${escapeHtml(query)}" maxlength="160" autocomplete="off" /></label>
      <label>Год <select name="year"><option value="">Все годы</option>${yearOptions}</select></label>
      <button type="submit" class="ghost-btn">Найти</button>
      ${query || year ? `<a class="ghost-btn" href="/media${day ? `?day=${day}` : ''}">Сбросить</a>` : ''}
      ${day ? '</div>' : ''}
    </form>`;
  return `<section class="editor-card" aria-label="Каталог оригиналов"${day ? ` data-media-day="${day}" data-media-selection="${query || year ? 'filtered' : 'day'}"` : ''}>
    ${
      day
        ? `<div class="media-day-sticky">
        <div class="media-day-heading">
          <div>
            <h2 class="media-section-title">${dayLabel(day)} — все годы</h2>
            <p class="media-day-back"><a class="ghost-btn" href="/media/calendar?month=${Number(day.slice(0, 2))}">← К месяцу</a></p>
          </div>
          <p class="media-day-found">${found}</p>
        </div>
        <div class="media-toolbar media-selection-bar" role="group" aria-label="Выбранные файлы">
          <h3>Выбранные файлы</h3>
          <div class="media-toolbar-row">
            <p data-selection-count>Выбрано: 0</p>
            <button type="button" class="ghost-btn" data-clear-selection data-needs-selection disabled>Снять выбор</button>
            <button type="button" class="media-danger-btn" data-trash-selection data-needs-selection disabled>Удалить</button>
          </div>
          <p class="media-toolbar-hint">Кружок на карточке отмечает файл. «Удалить» переносит файлы Hetzner в корзину архива, а файлы Яндекс.Диска — в корзину Диска.</p>
          <p data-trash-result role="status"></p>
        </div>
      </div>
      ${searchForm}
      <details class="media-toolbar">
        <summary>Избранное</summary>
        <form data-favorite-form class="media-toolbar-fields">
          <label>Папка <select name="folder"><option value="">Выберите</option>${folders.map((folder) => `<option value="${escapeHtml(folder)}">${escapeHtml(folder)}</option>`).join('')}</select></label>
          <label>Новая папка <input name="folderName" maxlength="64" autocomplete="off" /></label>
          <button type="submit" class="primary-btn" data-needs-selection disabled>В избранное</button>
        </form>
        <p data-favorite-result role="status"></p>
      </details>
      <details class="media-toolbar">
        <summary>Слайдшоу</summary>
        <div class="media-toolbar-fields">
          <label>Видео <select data-slideshow-format><option value="vertical">Вертикальное</option><option value="horizontal">Горизонтальное</option></select></label>
          <label>Музыка <select data-slideshow-music><option value="">Без музыки</option></select></label>
          <button type="button" class="primary-btn" data-slideshow data-needs-selection disabled>Сделать видео</button>
        </div>
        <audio data-slideshow-preview controls hidden></audio>
        <details>
          <summary>Свой MP3</summary>
          <form data-music-upload class="media-toolbar-fields">
            <label>Файл <input type="file" name="file" accept=".mp3,audio/mpeg" required /></label>
            <label>Название <input name="title" maxlength="80" /></label>
            <button type="submit" class="ghost-btn">Добавить трек</button>
          </form>
        </details>
        <p data-slideshow-result role="status"></p>
      </details>`
        : `${searchForm}
    <p>${found}</p>`
    }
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
  ${day || entries.some(hasPhotoPreview) ? '<script src="/shared/media-grid.js?v=8" defer></script>' : ''}`;
}
