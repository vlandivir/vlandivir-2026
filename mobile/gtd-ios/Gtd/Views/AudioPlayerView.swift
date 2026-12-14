import SwiftUI

func audioTime(_ seconds: TimeInterval) -> String {
    let total = Int(seconds.isFinite ? min(1_000_000_000, max(0, seconds)) : 0)
    let minutes = (total / 60) % 60
    let tail = String(format: "%02d:%02d", minutes, total % 60)
    return total >= 3600 ? "\(total / 3600):\(tail)" : "\(total / 60):\(String(format: "%02d", total % 60))"
}

struct AudioPlayerView: View {
    let attachment: GtdAttachmentDTO
    @EnvironmentObject private var audio: AudioPlaybackController
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var scrubbing = false
    @State private var scrubPosition = 0.0
    private var selected: Bool { audio.attachment?.id == attachment.id }
    private var ready: Bool { selected && audio.ready }
    private var offline: Bool { audio.library.fileURL(attachment.id) != nil }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 24) {
                    VStack(spacing: 18) {
                        Image(systemName: "waveform")
                            .font(.system(size: 58, weight: .medium))
                            .foregroundStyle(Color.accentColor)
                            .frame(width: 136, height: 136)
                            .background(Color.accentColor.opacity(0.12), in: RoundedRectangle(cornerRadius: 34))
                            .symbolEffect(.variableColor, isActive: selected && audio.isPlaying && !reduceMotion)
                            .accessibilityHidden(true)
                        Text(attachment.originalName)
                            .font(.title2.weight(.semibold))
                            .multilineTextAlignment(.center)
                            .textSelection(.enabled)
                        Text("MP3 · \(attachment.formattedSize)")
                            .font(.subheadline).foregroundStyle(.secondary)
                        if offline {
                            Label("Available offline", systemImage: "checkmark.circle.fill")
                                .font(.caption.weight(.medium)).foregroundStyle(.secondary)
                        }
                    }
                    .frame(maxWidth: .infinity)

                    if selected && audio.loading {
                        VStack(spacing: 12) {
                            ProgressView(value: audio.progress)
                            Text("Downloading · \(Int(audio.progress * 100))%")
                                .font(.subheadline).foregroundStyle(.secondary)
                            Text("Keep the app open. Once downloaded, this MP3 will play without internet.")
                                .font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.center)
                            Button("Cancel download", role: .cancel) { audio.cancelDownload() }
                        }
                    } else if ready {
                        playbackControls
                    } else {
                        Button { audio.open(attachment) } label: {
                            Label(offline ? "Open audio" : "Download MP3", systemImage: offline ? "play.fill" : "arrow.down.circle")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent).controlSize(.large)
                    }
                    if (selected || audio.attachment == nil), let error = audio.errorMessage {
                        Text(error).font(.subheadline).foregroundStyle(.red).multilineTextAlignment(.center)
                    }
                    if offline {
                        Button(role: .destructive) { audio.removeDownload(attachment.id) } label: {
                            Label("Remove download", systemImage: "trash")
                        }
                        .font(.subheadline)
                    }
                }
                .padding(24)
                .padding(.vertical, 12)
            }
            .background(Color(uiColor: .systemGroupedBackground))
            .navigationTitle("Audio")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
            .task(id: attachment.id) { audio.open(attachment) }
        }
    }

    private var playbackControls: some View {
        VStack(spacing: 24) {
            VStack(spacing: 8) {
                Slider(value: Binding(
                    get: { scrubbing ? scrubPosition : audio.position },
                    set: { scrubPosition = $0; if !scrubbing { audio.seek($0) } }
                ), in: 0...max(1, audio.duration), onEditingChanged: { editing in
                    if editing { scrubPosition = audio.position; scrubbing = true }
                    else { audio.seek(scrubPosition); scrubbing = false }
                })
                .accessibilityLabel("Playback position")
                .accessibilityValue("\(audioTime(audio.position)) of \(audioTime(audio.duration))")
                HStack {
                    Text(audioTime(scrubbing ? scrubPosition : audio.position))
                    Spacer()
                    Text(audioTime(audio.duration))
                }
                .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
            }
            Button { audio.togglePlayback() } label: {
                Image(systemName: audio.isPlaying ? "pause.fill" : "play.fill")
                    .font(.system(size: 30, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 82, height: 82)
                    .background(Color.accentColor, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(audio.isPlaying ? "Pause" : "Play")
            .accessibilityIdentifier("audio-play-pause")
            Button { audio.setRepeating(!audio.repeating) } label: {
                Label(audio.repeating ? "Repeat on" : "Repeat off", systemImage: "repeat.1")
                    .font(.subheadline.weight(.semibold))
                    .padding(.horizontal, 8).padding(.vertical, 4)
            }
            .buttonStyle(.bordered)
            .tint(audio.repeating ? .accentColor : .secondary)
            .accessibilityLabel("Repeat this file")
            .accessibilityValue(audio.repeating ? "On" : "Off")
            .accessibilityIdentifier("audio-repeat")
        }
        .padding(20)
        .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 24))
    }
}

struct AudioMiniPlayer: View {
    let task: GtdTaskDTO?
    @EnvironmentObject private var audio: AudioPlaybackController
    @State private var opened: GtdAttachmentDTO?

    private var visibleAttachment: GtdAttachmentDTO? {
        guard let task, task.status == "ACTIVE", let attachment = audio.attachment,
              task.attachments?.contains(where: { $0.id == attachment.id }) == true,
              ISO8601.parse(task.snoozedUntil).map({ $0 <= Date() }) ?? true else { return nil }
        return attachment
    }

    var body: some View {
        Group {
            if let attachment = visibleAttachment {
                HStack(spacing: 12) {
                    Button { opened = attachment } label: {
                        HStack(spacing: 12) {
                            Image(systemName: "waveform")
                                .font(.title3).foregroundStyle(Color.accentColor)
                                .frame(width: 42, height: 42)
                                .background(Color.accentColor.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
                            VStack(alignment: .leading, spacing: 4) {
                                Text(attachment.originalName)
                                    .font(.subheadline.weight(.semibold)).lineLimit(2)
                                Text(audio.loading ? "Downloading · \(Int(audio.progress * 100))%" : audio.ready ? "\(audioTime(audio.position)) / \(audioTime(audio.duration))" : "Tap to retry download")
                                    .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .multilineTextAlignment(.leading)
                        }
                    }
                    .buttonStyle(.plain).accessibilityHint("Opens the audio player")
                    if audio.loading {
                        Button { audio.cancelDownload() } label: { Image(systemName: "xmark") }
                            .accessibilityLabel("Cancel audio download")
                            .frame(minWidth: 44, minHeight: 44)
                    } else {
                        Button { if audio.ready { audio.togglePlayback() } else { audio.open(attachment) } } label: {
                            Image(systemName: audio.ready ? (audio.isPlaying ? "pause.fill" : "play.fill") : "arrow.clockwise")
                                .font(.title3)
                        }
                        .accessibilityLabel(audio.ready ? (audio.isPlaying ? "Pause" : "Play") : "Retry download")
                        .frame(minWidth: 44, minHeight: 44)
                    }
                }
                .padding(12)
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18))
                .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(Color(uiColor: .separator).opacity(0.25)))
                .padding(.horizontal, 16).padding(.bottom, 8)
                .sheet(item: $opened) { AudioPlayerView(attachment: $0) }
                .accessibilityIdentifier("audio-mini-player")
            }
        }
        .onChange(of: visibleAttachment?.id) { _, id in
            if id == nil { opened = nil }
        }
    }
}

struct DownloadedAudioView: View {
    @EnvironmentObject private var audio: AudioPlaybackController
    @ObservedObject var library: AudioLibrary
    @State private var opened: GtdAttachmentDTO?
    @State private var confirmClear = false
    var body: some View {
        List {
            if let error = library.errorMessage ?? audio.errorMessage {
                Text(error).font(.subheadline).foregroundStyle(.red)
            }
            if library.tracks.isEmpty {
                ContentUnavailableView("No downloaded audio", systemImage: "waveform", description: Text("Open an MP3 attachment to save it for offline listening."))
            } else {
                Section {
                    ForEach(library.tracks) { track in
                        Button { opened = track.attachment } label: {
                            HStack(spacing: 12) {
                                AttachmentFileIcon(attachment: track.attachment, size: 42)
                                VStack(alignment: .leading, spacing: 6) {
                                    Text(track.attachment.originalName).font(.subheadline.weight(.semibold)).foregroundStyle(.primary)
                                    Text("\(track.attachment.formattedSize) · \(audioTime(track.position)) / \(audioTime(track.duration))")
                                        .font(.caption).foregroundStyle(.secondary)
                                }
                            }
                        }
                        .buttonStyle(.plain)
                        .swipeActions {
                            Button("Remove", role: .destructive) { audio.removeDownload(track.id) }
                        }
                    }
                } header: {
                    Text("On this iPhone · \(ByteCountFormatter.string(fromByteCount: library.totalBytes, countStyle: .file))")
                } footer: {
                    Text("Removing a download keeps the original attachment in your task.")
                }
            }
        }
        .navigationTitle("Downloaded audio")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                if !library.tracks.isEmpty || library.errorMessage != nil {
                    Button("Remove all", role: .destructive) { confirmClear = true }
                }
            }
        }
        .confirmationDialog("Remove all downloaded audio?", isPresented: $confirmClear, titleVisibility: .visible) {
            Button("Remove downloads", role: .destructive) { audio.clearDownloads() }
        } message: { Text("You can download these files again when online.") }
        .sheet(item: $opened) { AudioPlayerView(attachment: $0) }
    }
}
