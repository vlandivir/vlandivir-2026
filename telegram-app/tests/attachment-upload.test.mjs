import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AttachmentAPIError, attachmentJob, MAX_MP3_BYTES, signedUploadHeaders, uploadAttachmentJob, validateAttachment } from '../src/attachment-upload.ts';
const file = () => new File(['audio'], 'interview.mp3', { type: 'audio/mp3' });
const ticket = (size = 5) => ({ uploadId: 'ticket', method: 'PUT', uploadUrl: 'https://fra1.digitaloceanspaces.com/private?signature=secret', headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(size), 'x-amz-acl': 'private' }, expiresAt: new Date(Date.now() + 900000).toISOString() });
function fixture() {
  const calls = [], puts = [], progress = [];
  const api = async (path, options) => { calls.push({ path, options }); return path.endsWith('/attachment-uploads') ? ticket() : { attachment: { id: 'a' } }; };
  const put = async (value, bytes, signal, report) => { signal.throwIfAborted(); puts.push({ value, bytes }); report(50); report(100); };
  return { calls, puts, progress, api, put, signal: new AbortController().signal };
}
test('size limits distinguish MP3 and other files without reading their bytes', () => {
  assert.doesNotThrow(() => validateAttachment({ name: 'audio.MP3', size: MAX_MP3_BYTES }));
  assert.throws(() => validateAttachment({ name: 'audio.mp3', size: MAX_MP3_BYTES + 1 }), /100/);
  assert.throws(() => validateAttachment({ name: 'other.pdf', size: 20 * 1024 * 1024 + 1 }), /20/);
  assert.throws(() => validateAttachment({ name: 'empty.mp3', size: 0 }), /пустой/);
});
test('signed headers omit forbidden Content-Length and reject extra credentials/untrusted hosts', () => {
  assert.deepEqual(signedUploadHeaders(ticket(), 5), { 'Content-Type': 'audio/mpeg', 'x-amz-acl': 'private' });
  assert.throws(() => signedUploadHeaders({ ...ticket(), uploadUrl: 'https://other.invalid' }, 5));
  assert.throws(() => signedUploadHeaders({ ...ticket(), headers: { ...ticket().headers, Authorization: 'secret' } }, 5));
  assert.throws(() => signedUploadHeaders(ticket(), 6));
});
test('uploads raw File bytes and finalizes in the captured task', async () => {
  const f = fixture(), job = attachmentJob(file());
  await uploadAttachmentJob(job, 'original-task', f.api, f.signal, p => f.progress.push(p), f.put);
  assert.deepEqual(f.calls.map(c => c.path), ['/tasks/original-task/attachment-uploads', '/attachment-uploads/ticket/complete']);
  assert.equal(f.puts[0].bytes, job.file);
  assert.equal(job.completed, true);
  assert.deepEqual(f.progress.map(p => p.stage), ['preparing', 'uploading', 'uploading', 'uploading', 'finishing']);
});
test('retry after interrupted transfer reuses the same ticket', async () => {
  const f = fixture(), job = attachmentJob(file());
  await assert.rejects(uploadAttachmentJob(job, 'task', f.api, f.signal, () => {}, async () => { throw new Error('offline'); }));
  await uploadAttachmentJob(job, 'task', f.api, f.signal, () => {}, f.put);
  assert.equal(f.calls.filter(c => c.path.endsWith('/attachment-uploads')).length, 1);
  assert.equal(job.completed, true);
});
test('retry after lost completion response does not upload or prepare again', async () => {
  const f = fixture(), job = attachmentJob(file()); let failed = false;
  const api = async (path, options) => { if (path.endsWith('/complete') && !failed) { failed = true; throw new Error('response lost'); } return f.api(path, options); };
  await assert.rejects(uploadAttachmentJob(job, 'task', api, f.signal, () => {}, f.put));
  await uploadAttachmentJob(job, 'task', api, f.signal, () => {}, f.put);
  assert.equal(f.puts.length, 1);
  assert.equal(f.calls.filter(c => c.path.endsWith('/attachment-uploads')).length, 1);
});
test('an expired ticket is replaced on explicit Retry', async () => {
  const f = fixture(), job = attachmentJob(file()); let fail = true;
  const api = async (path, options) => { if (path.endsWith('/complete') && fail) { fail = false; throw new AttachmentAPIError(410, 'expired'); } return f.api(path, options); };
  await assert.rejects(uploadAttachmentJob(job, 'task', api, f.signal, () => {}, f.put));
  assert.equal(job.ticket, undefined);
  await uploadAttachmentJob(job, 'task', api, f.signal, () => {}, f.put);
  assert.equal(f.puts.length, 2);
});
test('cancel prevents finalization and leaves a retryable MP3', async () => {
  const f = fixture(), job = attachmentJob(file()), abort = new AbortController();
  await assert.rejects(uploadAttachmentJob(job, 'task', f.api, abort.signal, () => {}, async () => { abort.abort(); }), { name: 'AbortError' });
  assert.equal(f.calls.some(c => c.path.endsWith('/complete')), false);
  await uploadAttachmentJob(job, 'task', f.api, f.signal, () => {}, f.put);
  assert.equal(job.completed, true);
});
test('completed jobs are skipped after a later file in a batch fails', async () => {
  const f = fixture(), first = attachmentJob(file()), second = attachmentJob(file());
  await uploadAttachmentJob(first, 'task', f.api, f.signal, () => {}, f.put);
  await assert.rejects(uploadAttachmentJob(second, 'task', f.api, f.signal, () => {}, async () => { throw new Error('offline'); }));
  const before = f.calls.length;
  await uploadAttachmentJob(first, 'task', f.api, f.signal, () => {}, f.put);
  assert.equal(f.calls.length, before);
  await uploadAttachmentJob(second, 'task', f.api, f.signal, () => {}, f.put);
  assert.equal(second.completed, true);
});
test('legacy attachments keep the existing multipart endpoint', async () => {
  const f = fixture(), job = attachmentJob(new File(['text'], 'context.md'));
  await uploadAttachmentJob(job, 'task', f.api, f.signal, () => {}, f.put);
  assert.equal(f.calls[0].path, '/tasks/task/attachments');
  assert.ok(f.calls[0].options.body instanceof FormData);
  assert.equal(f.puts.length, 0);
});
