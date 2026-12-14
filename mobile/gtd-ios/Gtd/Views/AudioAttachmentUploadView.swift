import SwiftUI
import UniformTypeIdentifiers

struct AudioAttachmentUploadView: View {
    let taskId: String
    let api: APIClient
    let onUploaded: @MainActor () async -> Void
    @StateObject private var upload = AudioAttachmentUpload()
    @State private var choosing = false
    @State private var selectionError: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let selectionError { Text(selectionError).font(.caption).foregroundStyle(.red) }
            if upload.isBusy {
                VStack(alignment: .leading, spacing: 10) {
                    Label(upload.filename ?? "MP3", systemImage: "waveform")
                        .font(.subheadline.weight(.semibold)).lineLimit(2)
                    if upload.phase == .uploading {
                        ProgressView(value: upload.progress)
                        Text("Uploading · \(Int(upload.progress * 100))%")
                            .font(.caption).foregroundStyle(.secondary)
                    } else {
                        HStack {
                            ProgressView().controlSize(.small)
                            Text(upload.phase == .finishing ? "Finishing upload…" : "Preparing MP3…")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    Text("Keep the app open until upload finishes.").font(.caption).foregroundStyle(.secondary)
                    if upload.phase != .finishing {
                        Button("Cancel upload", role: .cancel) { upload.cancel() }
                            .font(.subheadline)
                    }
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14))
            } else {
                if (upload.phase == .failed || upload.phase == .cancelled), let name = upload.filename {
                    Label(name, systemImage: "waveform").font(.subheadline.weight(.semibold)).lineLimit(2)
                }
                if upload.phase == .failed {
                    Text(upload.errorMessage ?? "Couldn't upload the MP3.")
                        .font(.caption).foregroundStyle(.red)
                } else if upload.phase == .cancelled {
                    Text("Upload canceled").font(.caption).foregroundStyle(.secondary)
                } else if upload.phase == .done {
                    Label("MP3 attached", systemImage: "checkmark.circle")
                        .font(.caption).foregroundStyle(.secondary)
                }
                HStack(spacing: 12) {
                    Button { selectionError = nil; choosing = true } label: { Label("Attach MP3", systemImage: "paperclip") }
                        .buttonStyle(.bordered)
                        .disabled(taskId.hasPrefix("local-"))
                    if upload.canRetry {
                        Button("Retry") { upload.retry(taskId: taskId, client: api, onUploaded: onUploaded) }
                            .buttonStyle(.bordered)
                    }
                }
                Text(taskId.hasPrefix("local-") ? "Sync this task before adding audio." : "MP3 · up to 100 MiB")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .fileImporter(isPresented: $choosing, allowedContentTypes: [.mp3]) { result in
            switch result {
            case .success(let url): upload.select(url, taskId: taskId, client: api, onUploaded: onUploaded)
            case .failure(let error):
                if (error as NSError).code != NSUserCancelledError { selectionError = error.localizedDescription }
            }
        }
        .onDisappear { upload.cancel() }
    }
}
