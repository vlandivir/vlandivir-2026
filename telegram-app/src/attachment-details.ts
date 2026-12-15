export type Attachment = {
  id: string;
  originalName: string;
  mimeType: string;
  size: number;
  createdAt?: string | null;
  description?: string | null;
};

export function attachmentKind(attachment: Attachment) {
  if (
    /^text\/(x-)?markdown$/i.test(attachment.mimeType) ||
    /\.(md|markdown)$/i.test(attachment.originalName)
  )
    return 'markdown';
  if (attachment.mimeType === 'text/plain') return 'text';
  if (attachment.mimeType.startsWith('image/')) return 'image';
  if (attachment.mimeType.startsWith('video/')) return 'video';
  return 'file';
}

export function attachmentSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} КБ`;
  return `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
}

export function attachmentDate(
  value: string | null | undefined,
  timeZone?: string,
) {
  if (!value || !Number.isFinite(Date.parse(value))) return null;
  return new Intl.DateTimeFormat('ru-RU', {
    dateStyle: 'medium',
    timeStyle: 'short',
    ...(timeZone ? { timeZone } : {}),
  }).format(new Date(value));
}
