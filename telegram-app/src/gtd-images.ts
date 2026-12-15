export type ImageTaskSuggestion = { content: string; context: string };
const imageMimes: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  heic: 'image/heic',
  heif: 'image/heif',
};
export const isImageFile = (file: Pick<File, 'name' | 'type'>) =>
  Object.values(imageMimes).includes(file.type) ||
  /\.(jpe?g|png|gif|webp|avif|heic|heif)$/i.test(file.name);

export function gtdImageHeaders() {
  const headers = new Headers();
  const initData = window.Telegram?.WebApp?.initData;
  if (initData) headers.set('x-telegram-init-data', initData);
  return headers;
}

export async function fetchThumbnail(id: string, signal: AbortSignal) {
  const response = await fetch(
    `/gtd-api/attachments/${encodeURIComponent(id)}/thumbnail`,
    {
      headers: gtdImageHeaders(),
      credentials: 'same-origin',
      signal,
    },
  );
  if (!response.ok) throw new Error('Превью недоступно');
  const blob = await response.blob();
  if (blob.size > 512 * 1024 || blob.type !== 'image/png')
    throw new Error('Некорректное превью');
  return blob;
}

export async function suggestImageTask(
  file: File,
  signal: AbortSignal,
): Promise<ImageTaskSuggestion> {
  if (file.size <= 0 || file.size > 20 * 1024 * 1024)
    throw new Error('Выберите непустую картинку до 20 МиБ');
  if (!isImageFile(file)) throw new Error('Выберите картинку');
  const body = new FormData();
  const extension = file.name.split('.').pop()?.toLowerCase() || '';
  const mime = Object.values(imageMimes).includes(file.type)
    ? file.type
    : imageMimes[extension];
  body.append(
    'file',
    mime && file.type !== mime
      ? new File([file], file.name, { type: mime })
      : file,
  );
  const response = await fetch('/gtd-api/task-suggestions/image', {
    method: 'POST',
    headers: gtdImageHeaders(),
    credentials: 'same-origin',
    body,
    signal,
  });
  if (!response.ok) {
    const error = (await response.json().catch(() => null)) as {
      message?: unknown;
    } | null;
    throw new Error(
      typeof error?.message === 'string'
        ? error.message
        : 'Не удалось составить текст из картинки',
    );
  }
  const result = (await response.json()) as ImageTaskSuggestion;
  if (
    !result ||
    typeof result.content !== 'string' ||
    !result.content.trim() ||
    result.content.length > 240 ||
    typeof result.context !== 'string' ||
    result.context.length > 12000
  ) {
    throw new Error('Некорректный черновик задачи');
  }
  return result;
}
