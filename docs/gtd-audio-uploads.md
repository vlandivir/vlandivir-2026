# GTD MP3 uploads

Backend/MCP and client upload support for MP3 attachments. The iOS file picker
and web file controls use the direct upload flow. The native iOS player supports
repeat, a persistent offline library, background playback and system media controls.

## Limits and authorization

- Direct MP3 upload: 1 byte through **100 MiB** (104857600 bytes), `.mp3` filename,
  `audio/mpeg` (also accepts `audio/mp3` / `audio/x-mp3`, stored as `audio/mpeg`).
- Other files and the existing multipart endpoint retain the **20 MiB** limit.
  Small `audio/mpeg` MP3s also work through the existing multipart endpoint.
- HTTP routes keep `GtdAuthGuard` (Google cookie/Bearer JWT or Telegram initData).
  An MCP workspace key does **not** become a general HTTP API credential.
- MCP tools use the caller's GTD workspace key, without `X-Chat-Id`. Every prepare
  and completion checks task/workspace ownership. New attachments require an
  ACTIVE task, including at the final database transaction.

## Agent workflow

1. Find/create the intended GTD task. Obtain the local MP3's exact byte size.
2. Call `gtd_prepare_attachment_upload` with `taskId`, `name` (filename only),
   `mimeType: "audio/mpeg"`, and `size` (bytes).
3. The response contains `uploadId`, `method: "PUT"`, `uploadUrl`, `headers`, and
   ISO `expiresAt`. Send the original local file bytes with a normal HTTP PUT to
   that URL, using the supplied headers. **Do not use multipart or base64.**
4. After a successful PUT, call `gtd_complete_attachment_upload({ uploadId })`.
   It returns `{ attachment: { id, taskId, originalName, mimeType, size, createdAt } }`.
5. Repeating completion is safe for the ticket's retention window: the same
   attachment is returned without a second event. An in-progress concurrent
   completion returns a conflict; retry it shortly. An expired ticket requires
   a new preparation. Failed or interrupted PUTs can be retried before expiry;
   after finalization has started, changing source bytes requires a new ticket.

The MCP server cannot read a path on the agent's computer. The local HTTP client
performs the byte transfer; neither audio bytes nor base64 belong in model context.
Treat the signed upload URL as a temporary credential: do not print it in progress
messages or logs. Never forward the GTD key/JWT to Spaces. The signed URL authorizes
only one staging key, a private ACL, exact content length, and content type.

HTTP clients use the same service through:

- `POST /gtd-api/tasks/:id/attachment-uploads` with `{ name, mimeType, size }`.
- `POST /gtd-api/attachment-uploads/:id/complete` with no body required.

Browser clients use the raw `File` as the PUT body. The browser computes the signed
`Content-Length` itself; JavaScript must not try to set that forbidden header.
The existing Spaces CORS setup already permits site-origin PUTs and their headers.
Audio downloads use the existing authenticated `GET /gtd-api/attachments/:id`,
streamed from storage with a content length instead of buffering 100 MiB in Nest.
No HTTP Range/streaming-playback contract is introduced: clients download the file
first, then play it locally.

## Client upload UI

- iOS: **Attach MP3** on an existing synced task selects one file through Files,
  coordinates file-provider access, and creates a bounded temporary disk copy.
  Progress, Cancel, and Retry are shown. Switching away from the task cancels the
  current transfer; keep the app open until it finishes.
- Web: existing task attachments and the new-task form accept MP3 up to 100 MiB.
  Other formats keep their existing multipart endpoint and 20 MiB limit. A batch
  uploads sequentially and Retry skips already completed files.
- If file upload fails after task creation, the web modal retains that task id,
  locks its saved fields, and offers **Repeat upload** instead of creating another
  task. Closing the modal abandons remaining uploads but keeps the created task.
- Both clients retain the ticket and transfer stage for retries within the current
  screen. A lost completion response retries only the idempotent completion call.
  Expired tickets require a new preparation; switching files starts a new upload.
- Native uploads use a separate ephemeral session without cookies or stored
  credentials and refuse redirects. Clients allow only the expected Spaces HTTPS
  host and the signed content-type/content-length/private-ACL contract. A JWT or
  unexpected Authorization header is never forwarded to the upload URL.
- Uploads do not resume after app/page restart. This does not affect the planned
  separate persistent offline playback cache.

Web upload checks (Node 22+):

```bash
node --experimental-strip-types --test telegram-app/tests/attachment-upload.test.mjs
npm run build --prefix telegram-app
```

## iOS player and offline files

The MP3 attachment opens a native Play/Pause, seek and repeat player. Closing its
sheet retains the selected audio. The home mini-player appears only for the current
available ACTIVE task containing that attachment ID; Snooze or switching tasks
hides it, and Undo/returning to its task shows it again without changing playback. Downloads first go to a private `.partial`
file using an authenticated `URLSessionDownloadTask`, with progress, cancellation,
redirect refusal and an attachment-size limit. Successful responses must match
the declared size and decode with `AVAudioPlayer` before an atomic catalog update.
Audio bytes are not buffered in the app's general attachment `Data` cache.

The Application Support library keeps SHA-256 ID filenames, per-file position and
repeat, and the selected file. Files/index use iOS protection until first unlock
and are excluded from backup. Restore opens paused without network. Position is
saved every 15 seconds and on explicit controls/lifecycle changes. Interrupted
fragments and missing files are pruned on restart. Settings allows individual or
bulk removal; sign-out cancels all work and purges the library. A generation check
prevents late canceled transfers from restoring files after sign-out or switching.
The original server attachment is unaffected by local removal.

Step 4 adds the `audio` background mode and a playback/long-form audio session,
activated only on Play. Completed local files keep playing/repeating while the
screen is locked or the app is backgrounded. Unfinished downloads are still
canceled on background entry. Now Playing publishes the filename, duration,
elapsed time and rate; system commands support Play/Pause/toggle, seek, 15-second
skips and repeat where offered. Removing audio/sign-out clears metadata/commands.

Calls interrupt and save playback; resume only when iOS permits and the same file
was previously playing, with no intervening manual pause/route disconnection.
Output disconnect pauses to avoid surprise speaker audio. Media services reset
rebuilds a paused engine from the retained file/progress. Session deactivation on
pause/completion/removal notifies other audio apps. Native event tests and the
physical-device checklist are in [the iOS README](../mobile/gtd-ios/README.md#background-audio-and-system-controls-step-4).

## Storage, finalization and recovery

`GtdAttachmentUpload` stores a short-lived ticket: workspace/task, metadata,
staging key, final snapshot prefix, expiry, frozen source ETag, finalization lease,
and completed attachment id. These rows intentionally have no cascading task FK:
cleanup must still find temporary objects after task deletion.

- Upload URL lifetime: **15 minutes**. Finalization must commit before expiry.
- Source objects are private under `gtd-uploads/<workspace>/<task>/<ticket>.mp3`.
- Finalization claims a five-minute database lease, freezes the source ETag, and
  copies into a **unique per-attempt private snapshot** under
  `gtd/<workspace>/<task>/<ticket>/<attempt>.mp3`.
- A real Spaces check showed `CopySourceIfMatch` cannot be relied on by itself.
  Verify the snapshot's size, MIME and ETag after copying, then validate MPEG
  Layer III frames from that snapshot (bounded reads, skipping ID3v2 cover art).
  This is a structural format check, not a full decode of the entire recording.
- Attachment creation, one `ATTACHMENT_ADDED` event, task `updatedAt`, and ticket
  completion commit together. A late/expired worker cannot commit or overwrite
  another attempt's attached file. Network errors permit a retry with unchanged
  source bytes. A crashed worker's expired lease can be reclaimed.
- Run cleanup at startup and hourly, at most 100 oldest tickets per pass. Tickets
  older than **24 hours**, without a live lease, lose their staging objects and
  uncommitted snapshots. Preserve the attached original, then remove the ticket.
  Cleanup failures retain the row for the next pass. A ticket can therefore stay
  longer than 24 hours after storage errors or a large cleanup backlog.
- Existing attachment metadata/schema remain unchanged. No new runtime secrets.
  The existing Spaces credentials need private PUT/HEAD/GET/Copy/List/Delete access.

## Checks and rollout

Run focused checks without connecting to the shared database:

```bash
npm test -- --runInBand src/gtd src/mcp/mcp-tools.service.spec.ts src/services/storage-private-upload.spec.ts
npm run build
```

The PostgreSQL integration suite is opt-in. It requires a **disposable**, isolated
local database named `gtd_mp3_upload_test`, accessible only at `127.0.0.1`; it creates
minimal GTD fixtures, applies the actual new migration, and removes its test tables.
Do not point it at the shared database or a database with existing GTD tables.

```bash
GTD_UPLOAD_TEST_DATABASE_URL=postgresql://gtd_test@127.0.0.1:25473/gtd_mp3_upload_test \
  npm test -- --runInBand src/gtd/gtd-attachment-uploads.integration.spec.ts
```

Before production rollout, apply migration `20261214120000_gtd_attachment_uploads`
using the normal DB tunnel and `prisma migrate deploy`, then deploy the pushed
backend. The tools become available to connected agents after deployment and MCP
capability refresh/reconnection. Until that rollout, the live service is unchanged.
