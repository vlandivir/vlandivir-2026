import { escapeHtml } from './media-catalog.view';
import type { MediaEntry } from './media-catalog.service';

export function renderFavorites(
  folders: string[],
  folder: string | undefined,
  files: MediaEntry[],
) {
  const links = folders
    .map(
      (name) =>
        `<a class="ghost-btn" href="/media/favorites?folder=${encodeURIComponent(name)}"${name === folder ? ' aria-current="page"' : ''}>${escapeHtml(name)}</a>`,
    )
    .join('');
  const cards = files
    .map((entry) => {
      const name = escapeHtml(entry.sourcePath.split('/').at(-1) ?? '');
      return `<li><a href="/media/view/${entry.id}">${name}</a> <a class="ghost-btn" href="/media/files/${entry.id}?download=1">Скачать</a></li>`;
    })
    .join('');
  return `<section class="editor-card" aria-label="Избранное">
    <h2 class="media-section-title">Избранное</h2>
    <nav class="media-filters" aria-label="Папки избранного">${links || '<p>Папок пока нет.</p>'}</nav>
    ${folder ? `<h3>${escapeHtml(folder)}</h3>${files.length ? `<ul class="media-list">${cards}</ul>` : '<p>В этой папке пока нет фото.</p>'}` : '<p>Выберите папку.</p>'}
  </section>`;
}
