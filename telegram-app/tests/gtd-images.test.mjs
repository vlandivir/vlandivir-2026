import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fetchThumbnail, suggestImageTask, isImageFile } from '../src/gtd-images.ts';
const realFetch = globalThis.fetch;
globalThis.window = { Telegram: { WebApp: { initData: 'fixture-init-data' } } };
afterEach(() => { globalThis.fetch = realFetch; });
const image = () => new File(['image'], 'screen.png', { type: 'image/png' });

test('recognizes supported images even when a file provider omits MIME', () => {
  assert.equal(isImageFile({name:'screen.HEIC',type:''}), true);
  assert.equal(isImageFile({name:'notes.md',type:'text/markdown'}), false);
});
test('thumbnail requests use private authenticated endpoints and support cancellation', async () => {
  const signal = new AbortController().signal;
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    calls += 1; assert.equal(url, '/gtd-api/attachments/image%2Fid/thumbnail');
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.headers.get('x-telegram-init-data'), 'fixture-init-data');
    assert.equal(options.signal, signal);
    return new Response('png', { headers: { 'Content-Type': 'image/png' } });
  };
  assert.equal((await fetchThumbnail('image/id', signal)).size, 3);
  assert.equal(calls, 1);
});
test('does not display errors or non-image responses as thumbnails', async () => {
  globalThis.fetch = async () => new Response('private', { status: 404 });
  await assert.rejects(fetchThumbnail('missing', new AbortController().signal));
  globalThis.fetch = async () => new Response('html', { headers: { 'Content-Type': 'text/html' } });
  await assert.rejects(fetchThumbnail('image', new AbortController().signal));
});
test('image recognition makes one draft request and never creates a task', async () => {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push(url); assert.equal(options.body.get('file').name, 'screen.png');
    assert.equal(options.headers.has('content-type'), false);
    assert.equal(options.headers.get('x-telegram-init-data'), 'fixture-init-data');
    return Response.json({ content: 'Записаться на интервью', context: 'В среду' });
  };
  assert.equal((await suggestImageTask(image(), new AbortController().signal)).content, 'Записаться на интервью');
  assert.deepEqual(calls, ['/gtd-api/task-suggestions/image']);
});
test('rejects invalid or oversized files before making any request', async () => {
  globalThis.fetch = async () => { assert.fail('Should not fetch'); };
  await assert.rejects(suggestImageTask({ name: 'huge.png', type: 'image/png', size: 20*1024*1024+1 }, new AbortController().signal));
  await assert.rejects(suggestImageTask(new File(['note'], 'note.md'), new AbortController().signal));
});
test('rejects malformed draft responses and keeps useful server error messages', async () => {
  globalThis.fetch = async () => Response.json({ content: '', context: '' });
  await assert.rejects(suggestImageTask(image(), new AbortController().signal), /черновик/);
  globalThis.fetch = async () => Response.json({ message: 'Добавьте описание вручную' }, { status: 400 });
  await assert.rejects(suggestImageTask(image(), new AbortController().signal), /вручную/);
});

test('file providers with a missing MIME still send a declared, decodable image format', async () => {
  globalThis.fetch = async (_url, options) => {
    assert.equal(options.body.get('file').type, 'image/heic');
    assert.equal(options.body.get('file').name, 'screen.HEIC');
    return Response.json({ content: 'Прочитать заметку', context: '' });
  };
  await suggestImageTask(new File(['image'], 'screen.HEIC'), new AbortController().signal);
  assert.equal(isImageFile({name:'vector.svg',type:'image/svg+xml'}), false);
});
