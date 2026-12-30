import { escapeHtml } from './media-catalog.view';
import type { MediaEntry } from './media-catalog.service';
import { isYandexEntry, mediaSourceLabel } from './media-yandex';

export function renderTrash(entries: MediaEntry[]) {
  const items = entries
    .map((entry) => {
      const name = escapeHtml(entry.sourcePath.split('/').at(-1) ?? '');
      const remote = isYandexEntry(entry);
      const confirm = remote
        ? `Убрать «${name}» из архива? Файл останется на Яндекс.Диске.`
        : `Удалить оригинал «${name}» из Hetzner без возможности восстановления?`;
      const purgeLabel = remote ? 'Убрать из архива' : 'Удалить навсегда';
      return `<li>
        <a href="/media/view/${entry.id}?trash=1">${name}</a>
        <span class="badge media-source">${mediaSourceLabel(entry)}</span>
        <form method="post" action="/media/trash/restore"><input type="hidden" name="id" value="${entry.id}" /><button type="submit">Вернуть</button></form>
        <form method="post" action="/media/trash/purge" data-confirm="${confirm}"><input type="hidden" name="id" value="${entry.id}" /><button type="submit">${purgeLabel}</button></form>
      </li>`;
    })
    .join('');
  return `<section class="editor-card" aria-label="Корзина">
    <h2>Корзина</h2>
    <p>Файлы скрыты из архива. Окончательное удаление стирает объект из Hetzner. Файлы Яндекс.Диска только убираются из архива и остаются на Диске.</p>
    ${entries.length ? `<ul class="media-files">${items}</ul>` : '<p>Корзина пуста.</p>'}
    <script src="/shared/media-trash.js?v=1" defer></script>
  </section>`;
}
