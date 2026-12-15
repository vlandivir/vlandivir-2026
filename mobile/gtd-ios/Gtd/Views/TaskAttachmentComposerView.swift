import SwiftUI
import PhotosUI
import CoreTransferable
import UniformTypeIdentifiers

private struct PickedDraftImage: Transferable {
    let file: ImageUploadFile
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .image) { received in
            PickedDraftImage(file: try ImageUploadFile(source: received.file))
        }
    }
}

struct TaskAttachmentComposerView: View {
    @ObservedObject var draft: TaskAttachmentDraft
    var disabled = false
    var onCancelUpload: (() -> Void)?
    var onSuggestImage: ((ImageUploadFile) -> Void)?
    @State private var choosingFiles = false
    @State private var photo: PhotosPickerItem?
    @State private var selectionTask: Task<Void, Never>?

    private var fileTypes: [UTType] {
        [.image, .mp3] + DocumentUploadFile.mimeTypes.keys.compactMap { UTType(filenameExtension: $0) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                PhotosPicker(selection: $photo, matching: .images, preferredItemEncoding: .compatible) {
                    Label("Photos", systemImage: "photo.on.rectangle")
                        .frame(minHeight: 44)
                }
                .accessibilityIdentifier("attach-photos")
                Button { choosingFiles = true } label: {
                    Label("Files", systemImage: "folder")
                        .frame(minHeight: 44)
                }
                .accessibilityIdentifier("attach-files")
            }
            .buttonStyle(.borderless)
            .disabled(disabled || draft.isBusy)
            Text("Images, documents and video · 20 MiB\nMP3 · 100 MiB")
                .font(.caption).foregroundStyle(.secondary)
            if draft.isPreparing {
                HStack { ProgressView().controlSize(.small); Text("Preparing files…").font(.caption) }
                Button("Cancel preparation", role: .cancel) {
                    selectionTask?.cancel(); draft.cancelPreparation()
                }
                .buttonStyle(.borderless)
            }
            ForEach(draft.entries) { entry in
                HStack(alignment: .top, spacing: 12) {
                    Group {
                        if let thumbnail = entry.thumbnail {
                            Image(decorative: thumbnail, scale: 1).resizable().scaledToFill()
                        } else {
                            Image(systemName: entry.file.symbol).font(.title3).foregroundStyle(Color.accentColor)
                        }
                    }
                    .frame(width: 40, height: 40)
                    .clipped()
                    .background(.quaternary, in: RoundedRectangle(cornerRadius: 8))
                    VStack(alignment: .leading, spacing: 4) {
                        Text(entry.file.name).font(.subheadline.weight(.semibold)).lineLimit(2)
                        Text(ByteCountFormatter.string(fromByteCount: Int64(entry.file.size), countStyle: .file))
                            .font(.caption).foregroundStyle(.secondary)
                        if let onSuggestImage, case .image(let image) = entry.file {
                            Button { onSuggestImage(image) } label: {
                                Label("Text from this image", systemImage: "text.viewfinder")
                                    .font(.caption).frame(minHeight: 44)
                            }
                            .buttonStyle(.borderless)
                            .disabled(disabled || draft.isBusy)
                            .accessibilityIdentifier("suggest-task-from-image")
                        }
                        if entry.phase == .uploading {
                            ProgressView(value: entry.progress)
                            Text(entry.progress >= 1 ? "Saving attachment…" : "Uploading · \(Int(entry.progress * 100))%")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        if let message = entry.message {
                            Text(message).font(.caption).foregroundStyle(.red)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if entry.phase == .uploaded {
                        Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                            .accessibilityLabel("Attached")
                    } else {
                        Button { draft.remove(entry.id) } label: {
                            Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                                .frame(minWidth: 44, minHeight: 44)
                        }
                        .buttonStyle(.borderless)
                        .disabled(disabled || draft.isBusy)
                        .accessibilityLabel("Remove \(entry.file.name) from selection")
                    }
                }
                .padding(.vertical, 4)
            }
            if let error = draft.errorMessage { Text(error).font(.caption).foregroundStyle(.red) }
            if draft.isUploading {
                Text("Keep the app open until upload finishes.").font(.caption).foregroundStyle(.secondary)
                if let onCancelUpload {
                    Button("Cancel upload", role: .cancel, action: onCancelUpload)
                        .buttonStyle(.borderless)
                }
            }
        }
        .fileImporter(isPresented: $choosingFiles, allowedContentTypes: fileTypes, allowsMultipleSelection: true) { result in
            switch result {
            case .success(let urls):
                selectionTask = Task {
                    await draft.add {
                        try await Task.detached { try urls.map(PreparedTaskAttachment.prepare) }.value
                    }
                }
            case .failure(let error):
                if (error as NSError).code != NSUserCancelledError { draft.errorMessage = error.localizedDescription }
            }
        }
        .onChange(of: photo) { _, item in
            guard let item else { return }
            photo = nil
            selectionTask = Task {
                await draft.add {
                    guard let image = try await item.loadTransferable(type: PickedDraftImage.self) else { throw ImageUploadFailure.invalidFile }
                    return [.image(image.file)]
                }
            }
        }
        .onDisappear { selectionTask?.cancel() }
    }
}
