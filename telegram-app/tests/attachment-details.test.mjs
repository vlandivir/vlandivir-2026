import assert from 'node:assert/strict';
import test from 'node:test';
import { attachmentDate, attachmentKind } from '../src/attachment-details.ts';

test('attachment dates use the device timezone and tolerate missing legacy dates', () => {
  const date = '2026-12-14T23:30:00Z';
  assert.match(
    attachmentDate(date, 'Europe/Belgrade'),
    /15 дек\. 2026 г\., 00:30/,
  );
  assert.match(
    attachmentDate(date, 'America/Los_Angeles'),
    /14 дек\. 2026 г\., 15:30/,
  );
  assert.equal(attachmentDate(null), null);
  assert.equal(attachmentDate('invalid'), null);
});

test('Markdown uploads are recognized by filename as well as MIME', () => {
  assert.equal(
    attachmentKind({ originalName: 'NOTES.MD', mimeType: 'text/plain' }),
    'markdown',
  );
  assert.equal(
    attachmentKind({ originalName: 'context', mimeType: 'text/x-markdown' }),
    'markdown',
  );
  assert.equal(
    attachmentKind({ originalName: 'notes.txt', mimeType: 'text/plain' }),
    'text',
  );
  assert.equal(
    attachmentKind({ originalName: 'notes.pdf', mimeType: 'application/pdf' }),
    'file',
  );
});
