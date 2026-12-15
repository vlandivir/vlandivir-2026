import SwiftUI
import PhotosUI
import CoreTransferable
import UniformTypeIdentifiers

private struct PickedTaskImage: Transferable {
    let file: ImageUploadFile
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .image) { received in
            PickedTaskImage(file: try ImageUploadFile(source: received.file))
        }
    }
}

struct ImageAttachmentUploadView: View {
    let taskId: String
    let api: APIClient
    let onUploaded: @MainActor () async -> Void
    @StateObject private var upload = ImageAttachmentUpload()
    @State private var choosingPhoto = false
    @State private var choosingFile = false
    @State private var photo: PhotosPickerItem?
    @State private var selectionError: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let image = upload.thumbnail {
                Image(decorative: image, scale: 1)
                    .resizable().scaledToFit().frame(maxWidth: .infinity, maxHeight: 180)
                    .clipShape(RoundedRectangle(cornerRadius: 12))
            }
            if let file = upload.file {
                Label(file.name, systemImage: "photo").font(.subheadline.weight(.semibold)).lineLimit(2)
                Text(ByteCountFormatter.string(fromByteCount: Int64(file.size), countStyle: .file))
                    .font(.caption).foregroundStyle(.secondary)
            }
            if upload.phase == .preparing {
                HStack { ProgressView().controlSize(.small); Text("Preparing image…").font(.caption) }
                Button("Cancel", role: .cancel) { upload.discard() }
            } else if upload.phase == .uploading {
                ProgressView(value: upload.progress)
                Text(upload.progress >= 1 ? "Saving image…" : "Uploading · \(Int(upload.progress * 100))%")
                    .font(.caption).foregroundStyle(.secondary)
                Text("Keep the app open until upload finishes.").font(.caption).foregroundStyle(.secondary)
            } else if upload.phase == .ready {
                HStack {
                    Button { upload.send(taskId: taskId, client: api, onUploaded: onUploaded) } label: { Label("Attach image", systemImage: "arrow.up.circle") }
                        .buttonStyle(.borderedProminent)
                        .disabled(taskId.hasPrefix("local-"))
                    Button("Remove", role: .cancel) { upload.discard() }.buttonStyle(.bordered)
                }
            } else {
                if upload.phase == .done { Label("Image attached", systemImage: "checkmark.circle").font(.caption).foregroundStyle(.secondary) }
                if let error = upload.errorMessage ?? selectionError {
                    Text(error).font(.caption).foregroundStyle(.red)
                }
                Menu {
                    Button { selectionError = nil; choosingPhoto = true } label: { Label("Photo library", systemImage: "photo.on.rectangle") }
                    Button { selectionError = nil; choosingFile = true } label: { Label("Image from Files", systemImage: "folder") }
                } label: { Label("Attach image", systemImage: "photo.badge.plus") }
                .buttonStyle(.bordered)
                .disabled(taskId.hasPrefix("local-"))
                Text(taskId.hasPrefix("local-") ? "Sync this task before adding images." : "Photos or Files · up to 20 MiB")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .photosPicker(isPresented: $choosingPhoto, selection: $photo, matching: .images, preferredItemEncoding: .compatible)
        .onChange(of: photo) { _, item in
            guard let item else { return }
            photo = nil
            upload.prepare {
                guard let picked = try await item.loadTransferable(type: PickedTaskImage.self) else { throw ImageUploadFailure.invalidFile }
                return picked.file
            }
        }
        .fileImporter(isPresented: $choosingFile, allowedContentTypes: [.image]) { result in
            switch result {
            case .success(let url): upload.prepare { try await Task.detached { try ImageUploadFile(source: url) }.value }
            case .failure(let error):
                if (error as NSError).code != NSUserCancelledError { selectionError = error.localizedDescription }
            }
        }
        .onDisappear { upload.discard() }
    }
}
