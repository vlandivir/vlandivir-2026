import { dayLabel } from './media-calendar.view';
import {
  isInlineMedia,
  MediaCatalogService,
  MediaEntry,
  MediaFilters,
} from './media-catalog.service';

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

function renderEntry(entry: MediaEntry, filters: MediaFilters) {
  const name = escapeHtml(entry.sourcePath.split('/').at(-1) ?? '');
  const directory = escapeHtml(
    entry.sourcePath.split('/').slice(0, -1).join('/'),
  );
  const file = `/media/files/${entry.id}`;
  const view = archiveHref(`/media/view/${entry.id}`, filters);
  const label = isInlineMedia(entry) ? 'Открыть' : 'Сведения';
  return `<li id="media-${entry.id}"><div><strong>${name}</strong><small>${directory}</small></div>
    <div>${entry.captureDate ?? 'Без даты'} · ${formatNumber.format(entry.bytes)} Б</div>
    <div><a href="${view}">${label}</a> · <a href="${file}?download=1">Скачать</a></div></li>`;
}

export function renderCatalog(
  catalog: Awaited<ReturnType<MediaCatalogService['list']>>,
  filters: MediaFilters,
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
    `<ul class="media-files">${items.map((entry) => renderEntry(entry, filters)).join('')}</ul>`;
  const originals = day
    ? [...yearStats]
        .map(([groupYear, stats]) => {
          const items = entries.filter((entry) =>
            entry.captureDate?.startsWith(`${groupYear}-`),
          );
          if (!items.length) return '';
          const other = stats.count - stats.photos - stats.videos;
          return `<h3>${groupYear}</h3>
            <p>Фото: ${stats.photos} · Видео: ${stats.videos}${other ? ` · Другие: ${other}` : ''}</p>
            ${renderList(items)}`;
        })
        .join('')
    : renderList(entries);
  const pageLink = (target: number, label: string) =>
    `<a href="${archiveHref('/media', filters, target)}">${label}</a>`;
  return `<section class="editor-card" aria-label="Каталог оригиналов">
    ${day ? `<h2>${dayLabel(day)} — все годы</h2><p><a href="/media/calendar?month=${Number(day.slice(0, 2))}">← К месяцу</a></p>` : ''}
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
  </section>`;
}
