export const MAX_MP3_BYTES = 100 * 1024 * 1024;
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export class AttachmentAPIError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export type AttachmentAPI = <T>(
  path: string,
  options?: RequestInit,
) => Promise<T>;
export type UploadProgress = {
  filename: string;
  stage: 'preparing' | 'uploading' | 'finishing';
  percent?: number;
};
export type UploadTicket = {
  uploadId: string;
  uploadUrl: string;
  method: string;
  headers: Record<string, string>;
  expiresAt: string;
};
export type AttachmentUploadJob = {
  file: File;
  ticket?: UploadTicket;
  sent: boolean;
  completed: boolean;
};
export const isMP3 = (file: File) => /\.mp3$/i.test(file.name);
export function validateAttachment(file: File) {
  if (file.size <= 0) throw new Error('Нельзя прикрепить пустой файл');
  const limit = isMP3(file) ? MAX_MP3_BYTES : MAX_ATTACHMENT_BYTES;
  if (file.size > limit)
    throw new Error(
      isMP3(file) ? 'MP3 может быть до 100 МиБ' : 'Файл может быть до 20 МиБ',
    );
}
export const attachmentJob = (file: File): AttachmentUploadJob => ({
  file,
  sent: false,
  completed: false,
});

export function signedUploadHeaders(ticket: UploadTicket, size: number) {
  const url = new URL(ticket.uploadUrl);
  const fields = Object.fromEntries(
    Object.entries(ticket.headers).map(([key, value]) => [
      key.toLowerCase(),
      value,
    ]),
  );
  if (
    ticket.method !== 'PUT' ||
    url.protocol !== 'https:' ||
    url.hostname !== 'fra1.digitaloceanspaces.com' ||
    url.username ||
    url.password ||
    url.hash ||
    Object.keys(fields).some(
      (key) => !['content-type', 'content-length', 'x-amz-acl'].includes(key),
    ) ||
    fields['content-type'] !== 'audio/mpeg' ||
    fields['content-length'] !== String(size) ||
    fields['x-amz-acl'] !== 'private'
  ) {
    throw new Error(
      'Не удалось подготовить защищённую загрузку. Попробуйте ещё раз.',
    );
  }
  // Content-Length is a forbidden browser header; XHR computes it from the raw File.
  return { 'Content-Type': 'audio/mpeg', 'x-amz-acl': 'private' };
}

export type PutAudio = (
  ticket: UploadTicket,
  file: File,
  signal: AbortSignal,
  progress: (percent: number) => void,
) => Promise<void>;
export const putAudio: PutAudio = (ticket, file, signal, progress) =>
  new Promise((resolve, reject) => {
    const headers = signedUploadHeaders(ticket, file.size);
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const cancel = () => xhr.abort();
    const finish = (error?: Error) => {
      signal.removeEventListener('abort', cancel);
      if (error) reject(error);
      else resolve();
    };
    xhr.open('PUT', ticket.uploadUrl);
    xhr.withCredentials = false;
    xhr.timeout = 15 * 60 * 1000;
    Object.entries(headers).forEach(([key, value]) =>
      xhr.setRequestHeader(key, value),
    );
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable)
        progress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
    };
    xhr.onload = () =>
      finish(
        xhr.status >= 200 && xhr.status < 300
          ? undefined
          : new AttachmentAPIError(
              xhr.status,
              'Не удалось отправить MP3. Повторите загрузку.',
            ),
      );
    xhr.onerror = () =>
      finish(
        new Error(
          'Нет соединения. Повторите загрузку, когда появится интернет.',
        ),
      );
    xhr.ontimeout = () =>
      finish(
        new AttachmentAPIError(
          410,
          'Время загрузки истекло. Повторите попытку.',
        ),
      );
    xhr.onabort = () =>
      finish(new DOMException('Загрузка отменена', 'AbortError'));
    signal.addEventListener('abort', cancel, { once: true });
    xhr.send(file);
  });

const delay = (signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const cancel = () => {
      clearTimeout(timer);
      reject(new DOMException('Загрузка отменена', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, 1000);
    signal.addEventListener('abort', cancel, { once: true });
  });

export async function uploadAttachmentJob(
  job: AttachmentUploadJob,
  taskId: string,
  api: AttachmentAPI,
  signal: AbortSignal,
  report: (progress: UploadProgress) => void,
  put: PutAudio = putAudio,
) {
  if (job.completed) return;
  validateAttachment(job.file);
  signal.throwIfAborted();
  const update = (stage: UploadProgress['stage'], percent?: number) =>
    report({ filename: job.file.name, stage, percent });
  if (!isMP3(job.file)) {
    update('uploading');
    const form = new FormData();
    form.append('file', job.file);
    await api(`/tasks/${taskId}/attachments`, {
      method: 'POST',
      body: form,
      signal,
    });
    job.completed = true;
    return;
  }
  try {
    if (
      !job.sent &&
      job.ticket &&
      Date.parse(job.ticket.expiresAt) <= Date.now()
    )
      job.ticket = undefined;
    update('preparing');
    if (!job.ticket)
      job.ticket = await api<UploadTicket>(
        `/tasks/${taskId}/attachment-uploads`,
        {
          method: 'POST',
          body: JSON.stringify({
            name: job.file.name,
            mimeType: 'audio/mpeg',
            size: job.file.size,
          }),
          signal,
        },
      );
    signal.throwIfAborted();
    if (!job.sent) {
      update('uploading', 0);
      await put(job.ticket, job.file, signal, (percent) =>
        update('uploading', percent),
      );
      signal.throwIfAborted();
      job.sent = true;
    }
    update('finishing');
    for (let attempt = 0; ; attempt++) {
      try {
        await api(`/attachment-uploads/${job.ticket.uploadId}/complete`, {
          method: 'POST',
          signal,
        });
        job.completed = true;
        return;
      } catch (error) {
        if (
          !(error instanceof AttachmentAPIError) ||
          error.status !== 409 ||
          attempt >= 3
        )
          throw error;
        await delay(signal);
      }
    }
  } catch (error) {
    if (
      error instanceof AttachmentAPIError &&
      (error.status === 410 || (!job.sent && error.status === 403))
    ) {
      job.ticket = undefined;
      job.sent = false;
    }
    throw error;
  }
}
