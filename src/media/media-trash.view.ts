import { escapeHtml } from './media-catalog.view';
import type { MediaEntry } from './media-catalog.service';

export function renderTrash(entries: MediaEntry[]) {
  const items = entries
    .map((entry) => {
      const name = escapeHtml(entry.sourcePath.split('/').at(-1) ?? '');
      return `<li>
        <a href="/media/view/${entry.id}?trash=1">${name}</a>
        <form method="post" action="/media/trash/restore"><input type="hidden" name="id" value="${entry.id}" /><button type="submit">Вернуть</button></form>
        <form method="post" action="/media/trash/purge" data-confirm="Удалить оригинал «${name}» из Hetzner без возможности восстановления?"><input type="hidden" name="id" value="${entry.id}" /><button type="submit">Удалить навсегда</button></form>
      </li>`;
    })
    .join('');
  return `<section class="editor-card" aria-label="Корзина">
    <h2>Корзина</h2>
    <p>Файлы скрыты из архива. Окончательное удаление стирает объект из Hetzner.</p>
    ${entries.length ? `<ul class="media-files">${items}</ul>` : '<p>Корзина пуста.</p>'}
    <script src="/shared/media-trash.js?v=1" defer></script>
  </section>`;
}
