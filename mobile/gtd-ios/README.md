# GTD for iPhone

Native SwiftUI client for the same GTD workspace as [https://vlandivir.com/gtd](https://vlandivir.com/gtd) and the Telegram Mini App (`/a`).

## What it does

- Sign in with Google (allowlisted account) via `ASWebAuthenticationSession` → `/auth/native-handoff` → JWT in Keychain
- Calls `/gtd-api` with `Authorization: Bearer <jwt>`
- One-current-task UI: scopes (all / inbox / today / project), complete / snooze / rotate / cancel
- Create & edit tasks, manage projects, browse archive
- Separate top action bar for **New task / Projects / Archive**; only **Settings** stays in the navigation bar.
- The small sync icon and caption below **GTD** show synced, syncing, waiting changes, offline or a sync error. Settings explains each state and offers **Sync now**. Waiting changes during the Snooze undo window are not reported as offline.
- Offline: SwiftData cache of ACTIVE tasks + projects; mutation outbox; SyncEngine pushes then pulls (`GET /gtd-api/tasks`, `GET /gtd-api/projects`)

Task attachments are shown as a list with file type, size, and the server-provided addition date (newest first). Missing dates are shown as unavailable. Files are fetched from `/gtd-api/attachments/:id` with the Google JWT (online); metadata stays in SwiftData after a local refresh. MP3 upload is available through Files. Image upload is available from Photos or Files (see below).

Markdown opens in a native MarkdownUI reader with headings, lists, task lists, quotes, tables, links, and scrollable code blocks. Reader / Source switches between rendered content and selectable text. UTF-8 and BOM-marked UTF-16/32 are supported. Images, PDFs, and other supported formats open in Quick Look; Share exports the original file. Private temporary preview copies are removed when the reader releases them. MarkdownUI stays on 2.4.1, the current release. The app requires iOS 27.

Attachment format, date, Unicode, and temporary-file checks:

```bash
swiftc -module-cache-path /private/tmp/gtd-attachment-module-cache \
  mobile/gtd-ios/Gtd/Models/APIModels.swift \
  mobile/gtd-ios/Gtd/Models/LocalModels.swift \
  mobile/gtd-ios/Gtd/Models/AttachmentFile.swift \
  mobile/gtd-ios/Tests/AttachmentFileChecks.swift \
  -o /private/tmp/gtd-attachment-checks
/private/tmp/gtd-attachment-checks
```

## Requirements

- Mac with **Xcode 27.3** (iOS 27.3 SDK). Deployment target is **iOS 27.0**. Command Line Tools are not enough: they have no iPhone SDK.
- Apple ID (free provisioning works ~7 days) or Apple Developer Program for longer / TestFlight
- Physical iPhone on iOS 27 (recommended) or the iOS 27 Simulator
- Deployed backend with Google auth enabled (`ALLOWED_GOOGLE_EMAILS` includes your account)

## Build on this Mac

Point the active developer directory at Xcode, then compile for the simulator. This checks that the app builds; it does not install it on a phone.

```bash
sudo xcode-select -s /Applications/Xcode.app
xcodebuild -project mobile/gtd-ios/Gtd.xcodeproj -scheme Gtd \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath /private/tmp/gtd-build \
  build
```

The first build resolves the Swift package MarkdownUI 2.4.1, so it needs network. A successful run ends with `** BUILD SUCCEEDED **`.

## Install on your phone

1. Open `Gtd.xcodeproj` in Xcode:
   ```bash
   open mobile/gtd-ios/Gtd.xcodeproj
   ```
2. Select the **Gtd** target → **Signing & Capabilities**:
   - Enable **Automatically manage signing**
   - Choose your Team (Apple ID)
   - Bundle ID is `com.vlandivir.gtd` (change if Xcode complains about uniqueness)
3. Plug in the iPhone, trust the computer, select the device as run destination.
4. Press **Run** (▶). On first launch, Settings → General → VPN & Device Management → trust the developer cert.
5. In the app: **Sign in with Google** with the allowlisted account.

URL scheme `vlandivir-gtd://` is registered in `Gtd/Info.plist` for the OAuth bounce.

## Project layout

```
mobile/gtd-ios/
  Gtd.xcodeproj/
  Gtd/
    GtdApp.swift          # entry + SwiftData container
    Info.plist            # URL scheme, portrait iPhone
    Models/               # API DTOs + SwiftData entities
    Services/             # Auth, API, SyncEngine, store
    Views/                # Login, home, editors, settings
    Assets.xcassets/
  README.md
```

## Comments

Version **1.10 (16)** adds a separate **Comments** section with multiline notes,
local addition dates and an inline composer. Notes are saved offline in the
outbox, survive refreshes and retry without duplication. Archived task details
also show comments. Requires the [comments backend migration](../../docs/gtd-comments.md).

## Attachment editor

Starting in **1.7 (13)**, the home task has a compact **Attach / Edit** row. **Attach** opens the file editor; **Edit** opens task fields and attachments.
New tasks also have an **Attachments** section with **Photos** and **Files**.
Select up to 10 files, inspect filenames, sizes and image thumbnails, remove
unwanted selections, then tap **Save** (or **Attach** for an existing task).
Files are sent only after saving, to that exact task even if the queue changes.

Supported Files types now also include Markdown/plain text, PDF, Word, Excel,
PowerPoint and the video formats accepted by the server (20 MiB each). Images
remain limited to 20 MiB, MP3 to 100 MiB. The same dated file list and viewers
open the uploaded attachments. No backend change or migration is needed.

Task creation without attachments still works offline. With selected files,
the task enters the local outbox once; the editor keeps the selections and waits
for its server id. **Retry upload** resolves that same local task after syncing,
skips completed files, and reuses MP3 upload receipts. A multipart image/document
response that may have been lost is never automatically resent: inspect **Saved
files**, then remove that selection or explicitly choose the file again if absent.

The editor cannot be dismissed while saving/uploading. Leaving with pending
selections asks before discarding them; an already saved task and completed
attachments remain. File drafts live only for this editing session, require the
app open to upload, and do not survive an app restart. Closing clears private
copies. New drafts and task text do not silently create tasks before Save.

## Attach images

Starting in **1.8 (14)**, image attachments
show small authenticated thumbnails in the file list, with the old icon as a
fallback when offline or unsupported. Opening still shows the original. The current
task's project is a prominent system-colored label, including Inbox when absent.

In a **New task**, select an image, then tap **Text from this image**. This only
fills a draft title and editable **Image details**; review them before **Save**.
The original remains selected and uploads after task creation. Image details are
saved as `image-context.md` through the normal task API and offline outbox. Cancel
reading ignores late results, and errors preserve the selected file/manual text.
The feature needs the backend endpoints in [GTD images](../../docs/gtd-images.md).

`Tests/ImageTaskChecks.swift` covers the authenticated thumbnail cache, compatible
PNG, unchanged originals, Unicode, draft-only recognition and context in the
outbox. Use the TaskAttachmentDraftChecks source list with this check file.

Tap **Attach**, then choose **Photos** or select an image in **Files**. The system Photos picker grants access only to the selected image;
full library authorization is not requested. The app makes a private file copy,
checks actual image bytes and the **20 MiB** limit, and shows an orientation-aware
thumbnail and file size before **Attach** (or **Save** for a new task) confirms the upload.

JPEG, PNG, GIF, WebP, AVIF and HEIC/HEIF are supported when the device can read
them. Photos requests a compatible representation; Files retains original bytes.
File MIME and extension come from ImageIO. Attached images use the existing dated
file list and Quick Look viewer, and are also available in web/Telegram.

The multipart upload uses the existing authenticated task attachment endpoint;
no backend change or migration is needed. Keep the app open while uploading.
Changing task/closing the screen cancels local work and clears the temporary
copy. A request already accepted by the server may still finish for its original
task. On an uncertain network response, the task is refreshed without automatic
resubmission, since this endpoint has no retry receipt. Check the file list before
attaching again. Image drafts do not persist across app restarts; offline-created
tasks must sync before their staged files can upload.

Image file, thumbnail, multipart, task ownership and error checks:

```bash
sources=(mobile/gtd-ios/Gtd/Models/{APIModels,LocalModels,AttachmentFile,SnoozeSchedule}.swift
  mobile/gtd-ios/Gtd/Services/{KeychainStore,APIClient,AudioAttachmentUpload,ImageAttachmentUpload,TaskAttachmentDraft,AudioDownloadDelegate,AudioLibrary,AudioPlaybackController,AudioSystemControls}.swift)
swiftc -parse-as-library "${sources[@]}" mobile/gtd-ios/Tests/ImageUploadChecks.swift \
  -o /private/tmp/gtd-image-checks
/private/tmp/gtd-image-checks
```

Draft selection, partial uploads, uncertain multipart responses, MP3 retries,
and offline task id resolution (local fixtures only): use the image-check source
list above, add `Gtd/Services/SyncEngine.swift`, and replace the check file with
`Tests/TaskAttachmentDraftChecks.swift`.

## Attach MP3

Tap **Attach → Files** (or **Attachments → Files** while creating a task) and select an MP3. Confirm with **Attach** or **Save**. The
app keeps a private temporary disk copy, then uploads the original bytes directly
to private storage. MP3 files can be up to **100 MiB**. Keep the app open until
completion; background transfers and persistent upload drafts are not supported.

The screen shows progress, cancellation, and Retry. Retrying an uncertain
completion reuses the same upload ticket and does not reupload or duplicate the
attachment. Switching tasks or closing the screen cancels the transfer; selecting
a different file starts a new upload. Tasks created offline must sync first.
The GTD JWT stays on API requests and is never forwarded to storage.

Native upload checks (local files and stubbed network only):

```bash
swiftc -module-cache-path /private/tmp/gtd-audio-upload-module-cache \
  mobile/gtd-ios/Gtd/Models/APIModels.swift \
  mobile/gtd-ios/Gtd/Models/LocalModels.swift \
  mobile/gtd-ios/Gtd/Services/KeychainStore.swift \
  mobile/gtd-ios/Gtd/Models/AttachmentFile.swift \
  mobile/gtd-ios/Gtd/Services/APIClient.swift \
  mobile/gtd-ios/Gtd/Services/ImageAttachmentUpload.swift \
  mobile/gtd-ios/Gtd/Services/TaskAttachmentDraft.swift \
  mobile/gtd-ios/Gtd/Services/AudioDownloadDelegate.swift \
  mobile/gtd-ios/Gtd/Services/AudioLibrary.swift \
  mobile/gtd-ios/Gtd/Services/AudioPlaybackController.swift \
  mobile/gtd-ios/Gtd/Services/AudioSystemControls.swift \
  mobile/gtd-ios/Gtd/Services/AudioAttachmentUpload.swift \
  mobile/gtd-ios/Tests/AudioUploadChecks.swift \
  -o /private/tmp/gtd-audio-upload-checks
/private/tmp/gtd-audio-upload-checks
```

## MP3 player and offline library (step 3)

Tap an MP3 attachment to download it once, then open the native player. It offers
Play/Pause, seeking, and repeat of the current file (off by default). A mini-player
above the home action bar appears only when the current ACTIVE, available task
contains the selected audio attachment (matched by ID). Snooze, switching to a
different task/scope, completion, or an empty queue hides it. Returning to the
owning task, including Undo Snooze, shows it again. Hiding the mini-player doesn't
stop audio or reset its position/repeat; system controls and Downloaded audio
remain available. Only one file plays at a time; opening another file
pauses the previous one. Downloads and reopening audio never autoplay.

Files are kept in private Application Support storage, excluded from backups.
Downloads use authenticated disk transfers, reject redirects and excess bytes,
and must match the attachment size and decode before entering the offline catalog.
IDs are hashed for disk filenames. Position and repeat are saved per file every
15 seconds during playback and on pause, seeking, repeat changes, and leaving the
app. Restart restores the last selected downloaded file paused, without internet.

**Settings → Downloaded audio** lists retained files and their storage size.
Remove a file or all downloads there; original task attachments remain on the
server. Sign-out stops playback, cancels downloads, and clears local audio and
preferences. Incomplete download fragments are removed on restart. Downloads do
not automatically expire or get evicted.

## Background audio and system controls (step 4)

Downloaded MP3 playback and repeat continue when the app is backgrounded or the
screen is locked. `UIBackgroundModes: audio` and a `.playback` / `.longFormAudio`
session enable this; the session activates only after explicit Play. Restoring or
opening a file never interrupts another music app or automatically starts audio.
Playback ignores the silent switch and uses the system-selected output, including
Bluetooth or AirPlay. This does not add a dedicated CarPlay app.

The app icon is the audio cover in the player, mini-player and Now Playing.
Now Playing also shows the filename, duration, elapsed time and playing/paused state.
Lock Screen / Control Center / headset commands support Play, Pause, toggle,
seeking, 15-second skips, and repeat when the system surface offers it. Skip
intervals are not next/previous tracks. In-app repeat and system repeat use the
same engine. Removing the selected download or signing out clears Now Playing
and disables commands; queued commands cannot revive a removed selection.

Interruptions pause and save position. A resumable interruption reactivates the
session only if this file was playing before it, unless the user paused, changed
files or disconnected an output in the meantime. Playback intent survives the
OS stopping the engine before delivering the interruption notification. Disconnecting
headphones or car audio pauses instead of automatically switching to the speaker. Media-server
loss/reset discards old engines, preserves progress, then rebuilds paused without
autoplay. Pausing/completing/removing audio releases the session so other audio
can resume. Unfinished uploads/downloads still require the app open; background
playback applies to completed local files.

Core system-event checks (macOS, no audio session or global media-key takeover):

```bash
sources=(mobile/gtd-ios/Gtd/Models/{APIModels,LocalModels,AttachmentFile}.swift
  mobile/gtd-ios/Gtd/Services/{KeychainStore,APIClient,AudioAttachmentUpload,ImageAttachmentUpload,TaskAttachmentDraft,AudioDownloadDelegate,AudioLibrary,AudioPlaybackController,AudioSystemControls}.swift)
swiftc -parse-as-library "${sources[@]}" mobile/gtd-ios/Tests/AudioBackgroundChecks.swift \
  -o /private/tmp/gtd-audio-background-checks
/private/tmp/gtd-audio-background-checks
```

Before release, check on a physical iPhone with a downloaded interview MP3:

- Play, lock the screen for several minutes, and switch between apps; audio and
  repeat must continue, including with no internet and with the silent switch on.
- Use Lock Screen / Control Center Play/Pause and scrub/skip; confirm the in-app
  clock and repeat stay consistent. Try headset and car Bluetooth controls.
- Receive/end a call, pause manually during an interruption, and disconnect the
  active headphones/car route. Verify there is no unexpected speaker playback.
- Remove the selected download or sign out; audio and system controls must clear.
  Restart the app and confirm a retained download restores paused at its position.

The simulator can verify native decoding, session/Now Playing configuration and
background continuation, plus synthetic notification routing. Physical lock,
real calls, silent switch and Bluetooth hardware require the device checks above.

Core playback checks and real native MP3/download integration checks (macOS):

```bash
sources=(mobile/gtd-ios/Gtd/Models/{APIModels,LocalModels,AttachmentFile}.swift
  mobile/gtd-ios/Gtd/Services/{KeychainStore,APIClient,AudioAttachmentUpload,ImageAttachmentUpload,TaskAttachmentDraft,AudioDownloadDelegate,AudioLibrary,AudioPlaybackController,AudioSystemControls}.swift)
swiftc -parse-as-library "${sources[@]}" mobile/gtd-ios/Tests/AudioPlaybackChecks.swift \
  -o /private/tmp/gtd-audio-playback-checks
/private/tmp/gtd-audio-playback-checks

# In another terminal, keep the isolated fixture running. Use a synthetic MP3:
ffmpeg -f lavfi -i 'sine=frequency=440:duration=1' -c:a libmp3lame /private/tmp/gtd-audio-fixture.mp3
node mobile/gtd-ios/Tests/audio-download-server.cjs /private/tmp/gtd-audio-fixture.mp3

# Back in the first terminal:
swiftc -parse-as-library "${sources[@]}" mobile/gtd-ios/Tests/AudioDownloadChecks.swift \
  -o /private/tmp/gtd-audio-download-checks
/private/tmp/gtd-audio-download-checks /private/tmp/gtd-audio-fixture.mp3
```

The integration fixture listens only on `127.0.0.1:5193`; stop it after checking.
It covers disk downloads, progress, byte limits, HTTP errors, cancellation,
redirect refusal and actual `AVAudioPlayer` decoding/restoration, without playing
sound. It never connects to the shared database or production API.

## Project shortcuts

The home scope bar shows only unarchived projects with at least one available
ACTIVE task across the entire local queue. Projects containing only future-snoozed,
completed, or canceled tasks are hidden. The list updates after local mutations,
synchronization, and every 30 seconds as tasks wake, including offline. If the
selected project loses its last available task, the next local refresh returns to
All. Project management and task editors retain the full project catalog.

Run the local SwiftData checks (no network calls):

```bash
swiftc -module-cache-path /private/tmp/gtd-project-scope-module-cache \
  mobile/gtd-ios/Gtd/Models/APIModels.swift \
  mobile/gtd-ios/Gtd/Models/LocalModels.swift \
  mobile/gtd-ios/Gtd/Models/SnoozeSchedule.swift \
  mobile/gtd-ios/Gtd/Services/KeychainStore.swift \
  mobile/gtd-ios/Gtd/Models/AttachmentFile.swift \
  mobile/gtd-ios/Gtd/Services/APIClient.swift \
  mobile/gtd-ios/Gtd/Services/ImageAttachmentUpload.swift \
  mobile/gtd-ios/Gtd/Services/TaskAttachmentDraft.swift \
  mobile/gtd-ios/Gtd/Services/AudioDownloadDelegate.swift \
  mobile/gtd-ios/Gtd/Services/AudioLibrary.swift \
  mobile/gtd-ios/Gtd/Services/AudioPlaybackController.swift \
  mobile/gtd-ios/Gtd/Services/AudioSystemControls.swift \
  mobile/gtd-ios/Gtd/Services/AudioAttachmentUpload.swift \
  mobile/gtd-ios/Gtd/Services/SyncEngine.swift \
  mobile/gtd-ios/Tests/ProjectScopeChecks.swift \
  -o /private/tmp/gtd-project-scope-checks
/private/tmp/gtd-project-scope-checks
```

## Archive restoration

Open an archived task and tap **Restore task** to return it to the front of the
active queue. Completed and canceled tasks are supported; attachments, deadline,
project and history are kept. Restoration clears the old snooze and terminal
dates. It requires internet and the matching backend `POST /tasks/:id/restore`.

The sync engine sends pending mutations before restoration and serializes the
request with normal sync. Network errors and stale archive versions leave the
local task unchanged; refresh the archive and retry. Pull to refresh and **Show
more** allow browsing older archive pages. Restoration is recorded in history.

Standalone checks use the same source list as SnoozeUndoChecks below, replacing
the test file with `Tests/ArchiveRestoreChecks.swift`.

## Snooze screen

Snooze opens a sheet with all 16 options visible in three groups (hours, days,
weekdays). Tapping a tile snoozes the task immediately and closes the sheet. An
Undo banner appears above the home action bar for 5 seconds (10 with VoiceOver).
The seven weekday buttons are sorted by their actual next return date and
kept in one horizontal row.
Each button shows the local weekday, date/month, and time. On narrow screens
or with large Dynamic Type, that row scrolls horizontally instead of wrapping;
minimum button width scales with the text. Ordering follows the same API
schedule, including today's 09:00 UTC boundary, week/year changes, and DST.
Layout expands for large text and
small screens; it uses system colors for light and dark appearances.

The action and undo snapshot are saved atomically in the existing outbox JSON.
The server action waits until the undo deadline; Undo removes it from the outbox
and restores the previous snooze date locally. Refreshes preserve the pending
local state, and the outbox survives closing the app and works offline. Only the
most recent pending snooze is shown; undoing it reveals the preceding one if its
window is still open. Returning to the foreground resumes synchronization.

The preview and offline cache share the API's schedule: elapsed hours, 09:00 UTC
for day/weekday presets, and the next 20:00 Europe/Berlin for evening. Run the
standalone schedule checks from the repository root:

```bash
swiftc -module-cache-path /private/tmp/gtd-snooze-module-cache \
  mobile/gtd-ios/Gtd/Models/APIModels.swift \
  mobile/gtd-ios/Gtd/Models/LocalModels.swift \
  mobile/gtd-ios/Gtd/Models/SnoozeSchedule.swift \
  mobile/gtd-ios/Tests/SnoozeScheduleChecks.swift \
  -o /private/tmp/gtd-snooze-checks
/private/tmp/gtd-snooze-checks
```

Undo/outbox checks use a local URLProtocol stub and a temporary SwiftData store;
they never call production:

```bash
swiftc -module-cache-path /private/tmp/gtd-snooze-undo-module-cache \
  mobile/gtd-ios/Gtd/Models/APIModels.swift \
  mobile/gtd-ios/Gtd/Models/LocalModels.swift \
  mobile/gtd-ios/Gtd/Models/SnoozeSchedule.swift \
  mobile/gtd-ios/Gtd/Services/KeychainStore.swift \
  mobile/gtd-ios/Gtd/Models/AttachmentFile.swift \
  mobile/gtd-ios/Gtd/Services/APIClient.swift \
  mobile/gtd-ios/Gtd/Services/ImageAttachmentUpload.swift \
  mobile/gtd-ios/Gtd/Services/TaskAttachmentDraft.swift \
  mobile/gtd-ios/Gtd/Services/AudioDownloadDelegate.swift \
  mobile/gtd-ios/Gtd/Services/AudioLibrary.swift \
  mobile/gtd-ios/Gtd/Services/AudioPlaybackController.swift \
  mobile/gtd-ios/Gtd/Services/AudioSystemControls.swift \
  mobile/gtd-ios/Gtd/Services/AudioAttachmentUpload.swift \
  mobile/gtd-ios/Gtd/Services/SyncEngine.swift \
  mobile/gtd-ios/Tests/SnoozeUndoChecks.swift \
  -o /private/tmp/gtd-snooze-undo-checks
/private/tmp/gtd-snooze-undo-checks
```

## TestFlight release

Version and build number are defined by `MARKETING_VERSION` and
`CURRENT_PROJECT_VERSION` in the Xcode project; `Info.plist` reads those settings.
Increment the build number for each new upload.

Archive and upload with the Apple Developer account configured in Xcode:

```bash
xcodebuild -project mobile/gtd-ios/Gtd.xcodeproj -scheme Gtd \
  -configuration Release -destination 'generic/platform=iOS' \
  -archivePath /private/tmp/gtd-release/Gtd.xcarchive \
  -derivedDataPath /private/tmp/gtd-release/DerivedData \
  -allowProvisioningUpdates archive

xcodebuild -exportArchive \
  -archivePath /private/tmp/gtd-release/Gtd.xcarchive \
  -exportOptionsPlist mobile/gtd-ios/ExportOptions.plist \
  -exportPath /private/tmp/gtd-release/Export \
  -allowProvisioningUpdates
```

`ExportOptions.plist` uploads to App Store Connect using automatic distribution
signing and preserves the configured version/build. The configured team must have
Apple Developer Program access and permission to upload the app. After a successful
upload, wait for processing and select the build for a TestFlight tester group.

### 1.11 (21)

- Keep a running pomodoro when a new current task appears, and show a banner under the project row that opens the timed task.
- Make the start and stop button the same height as the tomato and place it next to the clock.
- Show lock-screen seconds from the stored start time, and wrap the task title.
- Dismiss the comment keyboard with an outside tap or Done.
- Play a short CC0 chime when the 25-minute timer finishes.

### 1.11 (20)

- Show the current task project as an outline on the top filter row, and keep the selected filter blue.
- Put the current tomato, 25:00, and a compact start button on one row, with finished tomatoes below.
- Show a running pomodoro on the Lock Screen and Dynamic Island.

### 1.11 (19)

- Show pomodoro progress as tomatoes: a finished timer is a full tomato, and an unfinished timer fills from the bottom.
- Start and stop the timer with play and stop icons.

### 1.11 (18)

- Start a 25-minute pomodoro on the current task.
- Remember completed timers and seconds from timers that stopped early.
- Save an unfinished or finished timer offline and sync it with the same retry key.

### 1.10 (17)

- Require iOS 27 and build with the Xcode 27.3 / iOS 27.3 SDK.

### 1.10 (16)

- Add separate task comments with dates, multiline text and a quick inline composer.
- Save notes offline and sync without duplicates, including after a lost server response.
- Preserve pending comments during refresh and on offline-created tasks.
- Read comments in archived task details, independently of attachments.

### 1.9 (15)

- Move New task, Projects and Archive into a labeled top action bar; keep Settings in the header.
- Replace the Online circle with a compact sync icon and caption, including pending changes and offline status.
- Explain sync states in Settings and update the indicator immediately as the outbox changes.
- Distinguish the Snooze undo window from a lost connection.

### 1.8 (14)

- Make the current project easier to see, with a prominent folder label and explicit Inbox fallback.
- Show authenticated image thumbnails in the file list while keeping original-file previews.
- Draft a task from a selected image; review and edit its title and details before Save.
- Save image details as Markdown context and attach the original image after task creation.

### 1.7 (13)

- Replace large image/MP3 upload controls with a compact Attach / Edit row.
- Select attachments while creating or editing a task; show thumbnails, filenames and sizes before Save.
- Attach images, MP3, documents and video through Photos / Files with progress and cancellation.
- Keep the saved task and successful attachments when retrying partial uploads; resume MP3 with the same receipt.
- Resolve offline-created task ids before upload and avoid resending uncertain multipart requests automatically.

### 1.6.1 (12)

- Keep all seven weekday Snooze buttons in one row, ordered by the next return date.
- Show weekday, date, month and local time on each button.
- Use horizontal scrolling on narrow screens or with large Dynamic Type.

### 1.6 (11)

- Attach images from Photos or Files, with a preview before upload.
- Show upload progress, support images up to 20 MiB, and keep original image bytes from Files.
- Preserve Unicode filenames and display attached images in the existing file viewer.

### 1.5 (10)

- Restore canceled or completed tasks from the archive to the active queue.
- Keep attachments, deadline, project and history; record restoration in history.
- Browse older archive pages and pull to refresh. Restoration requires internet.

### 1.4.1 (9)

- Show the mini-player only for the current available task containing its MP3;
  hide it after Snooze and restore it after Undo without changing playback.
- Use the app icon as audio cover art in the player, mini-player and system controls.

### 1.4 (8)

- Attach MP3 from Files (up to 100 MiB), with upload progress, cancellation and retry.
- Play downloaded audio offline with seeking, repeat and a persistent mini-player.
- Continue playing in the background and while locked; use system media/headset
  controls, with safe interruption and output-disconnection handling.
- Keep per-file listening position/repeat; manage downloads in Settings.
- Show project shortcuts only for projects with currently available ACTIVE tasks.

### 1.3 (7)

- Added an attachment list with file type, size, and addition date.
- Added a native Markdown reader with tables, task lists, code blocks, and a
  Reader / Source switch.
- Added in-app Quick Look previews for images, PDFs, and supported files, plus
  sharing of the original attachment.

### 1.2.1 (6)

- Snooze now applies with one tap on an interval, without a confirmation step.
- Added a 5-second Undo banner (10 seconds with VoiceOver), with immediate queue
  updates and offline persistence.
- Deferred server actions during the Undo window and protected local state from
  refreshes, overlapping syncs, and task id changes after offline creation.

### 1.2 (5)

- Replaced the Snooze action list with a dedicated screen showing all 16 choices
  in hours, days, and weekdays, plus a return-time preview and confirmation.
- Added layouts for light/dark appearances and large text.
- Matched offline snooze dates to the backend, including evening and weekday
  rules and daylight-saving transitions.
- Kept the selected task as the action target while the Snooze sheet is open.

### 1.1 (4)

- Refreshed app icon: an ivory paper checklist with exactly one checkbox and task
  line, a metal clip, and a curled corner. The app continues to show one task at a time.
- Unified version metadata so the installed app uses the version from Xcode.
- Enabled Release dSYM generation for crash report symbolication.
- Declared exempt encryption (system HTTPS and Keychain) in `Info.plist` for
  TestFlight export compliance.

## Notes

- API base URL is hard-coded to `https://vlandivir.com` in `APIConfig` (`Gtd/Models/APIModels.swift`). Point it at a tunnel/local host only for debugging.
- After backend deploy, native handoff and sync list endpoints must be live before first login/sync works against production.
