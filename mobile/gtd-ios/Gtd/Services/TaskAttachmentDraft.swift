import Foundation
import Combine
import ImageIO
import UniformTypeIdentifiers

/// A private copy for the document/video types already accepted by the GTD API.
final class DocumentUploadFile: @unchecked Sendable {
    static let mimeTypes = [
        "txt": "text/plain", "md": "text/markdown", "markdown": "text/markdown",
        "pdf": "application/pdf", "doc": "application/msword",
        "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls": "application/vnd.ms-excel",
        "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt": "application/vnd.ms-powerpoint",
        "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "mp4": "video/mp4", "mov": "video/quicktime", "webm": "video/webm",
        "m4v": "video/x-m4v", "3gp": "video/3gpp",
    ]
    let url: URL
    let name: String
    let mimeType: String
    let size: Int
    let uploadId = UUID()
    private let directory: URL

    init(source: URL) throws {
        guard let mime = Self.mimeTypes[source.pathExtension.lowercased()] else {
            throw AttachmentDraftFailure.unsupportedFile
        }
        mimeType = mime
        name = String(source.lastPathComponent.unicodeScalars.filter {
            !CharacterSet.controlCharacters.contains($0) && $0 != "\"" && $0 != "\\"
        }.prefix(180))
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("GtdDocumentUpload-\(UUID())", isDirectory: true)
        url = directory.appendingPathComponent("file")
        let destination = url
        let access = source.startAccessingSecurityScopedResource()
        defer { if access { source.stopAccessingSecurityScopedResource() } }
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            var coordinatorError: NSError?
            var copyError: Error?
            var count = 0
            NSFileCoordinator().coordinate(readingItemAt: source, options: [], error: &coordinatorError) { coordinated in
                do {
                    let values = try coordinated.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
                    guard values.isRegularFile == true, let bytes = values.fileSize, bytes > 0 else { throw AttachmentDraftFailure.emptyFile }
                    guard bytes <= maxImageAttachmentBytes else { throw AttachmentDraftFailure.fileTooLarge }
                    try FileManager.default.copyItem(at: coordinated, to: destination)
                    count = try destination.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
                    guard count > 0, count <= maxImageAttachmentBytes else { throw AttachmentDraftFailure.fileTooLarge }
                    #if os(iOS)
                    try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: destination.path)
                    #endif
                } catch { copyError = error }
            }
            if let error = coordinatorError ?? copyError { throw error }
            size = count
        } catch {
            try? FileManager.default.removeItem(at: directory)
            throw error
        }
    }

    func multipart(boundary: String) throws -> Data {
        let safe = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
        let encoded = name.addingPercentEncoding(withAllowedCharacters: safe)!
        let fallback = "File.\((name as NSString).pathExtension)"
        var body = Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(fallback)\"; filename*=UTF-8''\(encoded)\r\nContent-Type: \(mimeType)\r\n\r\n".utf8)
        body.append(try Data(contentsOf: url, options: .mappedIfSafe))
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        return body
    }

    deinit { try? FileManager.default.removeItem(at: directory) }
}

enum AttachmentDraftFailure: LocalizedError {
    case unsupportedFile, emptyFile, fileTooLarge, tooManyFiles, notSynced, wrongTask
    var errorDescription: String? {
        switch self {
        case .unsupportedFile: return "Choose an image, MP3, document or video."
        case .emptyFile: return "Choose a non-empty file."
        case .fileTooLarge: return "Files can be up to 20 MiB; MP3 up to 100 MiB."
        case .tooManyFiles: return "You can select up to 10 files at a time."
        case .notSynced: return "Task saved on this device. Connect to the internet and retry to attach the files."
        case .wrongTask: return "These files belong to another task."
        }
    }
}

enum PreparedTaskAttachment: Sendable {
    case image(ImageUploadFile), audio(AudioUploadFile), document(DocumentUploadFile)
    static func prepare(_ url: URL) throws -> Self {
        if url.pathExtension.lowercased() == "mp3" { return .audio(try AudioUploadFile(source: url)) }
        if UTType(filenameExtension: url.pathExtension)?.conforms(to: .image) == true {
            return .image(try ImageUploadFile(source: url))
        }
        return .document(try DocumentUploadFile(source: url))
    }
    var name: String {
        switch self { case .image(let f): return f.name; case .audio(let f): return f.name; case .document(let f): return f.name }
    }
    var size: Int {
        switch self { case .image(let f): return f.size; case .audio(let f): return f.size; case .document(let f): return f.size }
    }
    var symbol: String {
        switch self { case .image: return "photo"; case .audio: return "waveform"; case .document: return "doc" }
    }
}

protocol TaskAttachmentClient: AudioUploadClient, ImageUploadClient {
    func uploadDocument(taskId: String, file: DocumentUploadFile, progress: @escaping @Sendable (Double) -> Void) async throws -> GtdTaskDTO
}

@MainActor
final class TaskAttachmentDraft: ObservableObject {
    enum Phase { case queued, uploading, uploaded, failed, uncertain }
    struct Entry: Identifiable {
        let id = UUID()
        let file: PreparedTaskAttachment
        let thumbnail: CGImage?
        var phase: Phase = .queued
        var progress = 0.0
        var message: String?
        var audioTicket: AudioUploadTicket?
        var audioSent = false
    }
    @Published private(set) var entries: [Entry] = []
    @Published private(set) var isPreparing = false
    @Published private(set) var isUploading = false
    @Published var errorMessage: String?
    private var targetTaskId: String?
    private var generation = UUID()
    var isBusy: Bool { isPreparing || isUploading }
    var hasPending: Bool { entries.contains { $0.phase != .uploaded } }
    var hasUncertain: Bool { entries.contains { $0.phase == .uncertain } }

    func add(_ loader: @escaping @Sendable () async throws -> [PreparedTaskAttachment]) async {
        guard !isBusy else { return }
        let generation = self.generation
        isPreparing = true; errorMessage = nil
        defer { if self.generation == generation { isPreparing = false } }
        do {
            let files = try await loader()
            try Task.checkCancellation()
            guard self.generation == generation else { return }
            guard entries.count + files.count <= 10 else { throw AttachmentDraftFailure.tooManyFiles }
            var additions: [Entry] = []
            for file in files {
                let thumbnail = await Task.detached { () -> CGImage? in
                    if case .image(let image) = file { return image.thumbnail(maxPixelSize: 120) }
                    return nil
                }.value
                additions.append(Entry(file: file, thumbnail: thumbnail))
            }
            guard self.generation == generation, !Task.isCancelled else { return }
            entries.append(contentsOf: additions)
        } catch {
            if self.generation == generation, !Task.isCancelled { errorMessage = error.localizedDescription }
        }
    }

    func remove(_ id: UUID) {
        guard !isBusy else { return }
        entries.removeAll { $0.id == id && $0.phase != .uploaded }
    }

    func cancelPreparation() {
        guard isPreparing else { return }
        generation = UUID(); isPreparing = false
    }

    func clear() {
        generation = UUID(); entries = []; errorMessage = nil
        isPreparing = false; isUploading = false; targetTaskId = nil
    }

    func upload(taskId: String, client: any TaskAttachmentClient) async -> Bool {
        guard !isBusy else { return false }
        guard !taskId.hasPrefix("local-") else { errorMessage = AttachmentDraftFailure.notSynced.localizedDescription; return false }
        guard targetTaskId == nil || targetTaskId == taskId else { errorMessage = AttachmentDraftFailure.wrongTask.localizedDescription; return false }
        targetTaskId = taskId
        let generation = self.generation
        isUploading = true; errorMessage = nil
        defer { if self.generation == generation { isUploading = false } }
        for index in entries.indices {
            guard self.generation == generation, !Task.isCancelled else { return false }
            if entries[index].phase == .uploaded { continue }
            // Multipart POSTs have no retry receipt. Never resend an uncertain one automatically.
            if entries[index].phase == .uncertain { return false }
            entries[index].phase = .uploading; entries[index].progress = 0; entries[index].message = nil
            let progress: @Sendable (Double) -> Void = { [weak self] value in
                Task { @MainActor in
                    guard let self, self.generation == generation, self.entries.indices.contains(index), self.entries[index].phase == .uploading else { return }
                    self.entries[index].progress = value
                }
            }
            let file = entries[index].file
            do {
                switch file {
                case .image(let image): _ = try await client.uploadImage(taskId: taskId, file: image, progress: progress)
                case .document(let document): _ = try await client.uploadDocument(taskId: taskId, file: document, progress: progress)
                case .audio(let audio):
                    if !entries[index].audioSent,
                       let ticket = entries[index].audioTicket,
                       (ISO8601.parse(ticket.expiresAt) ?? .distantPast) <= .now { entries[index].audioTicket = nil }
                    if entries[index].audioTicket == nil {
                        let ticket = try await client.prepareAudioUpload(taskId: taskId, name: audio.name, size: audio.size)
                        guard self.generation == generation else { return false }
                        entries[index].audioTicket = ticket
                    }
                    guard let ticket = entries[index].audioTicket else { return false }
                    if !entries[index].audioSent {
                        try await client.sendAudioFile(audio, ticket: ticket, progress: progress)
                        guard self.generation == generation else { return false }
                        entries[index].audioSent = true
                    }
                    for attempt in 0..<4 {
                        do { _ = try await client.completeAudioUpload(id: ticket.uploadId); break }
                        catch APIError.http(409, _) where attempt < 3 { try await Task.sleep(for: .seconds(1)) }
                    }
                }
                guard self.generation == generation, !Task.isCancelled else { return false }
                entries[index].phase = .uploaded; entries[index].progress = 1
            } catch {
                guard self.generation == generation else { return false }
                if case .audio = file {
                    if case APIError.http(410, _) = error { entries[index].audioTicket = nil; entries[index].audioSent = false }
                    if case AudioUploadFailure.storageRejected(403) = error { entries[index].audioTicket = nil; entries[index].audioSent = false }
                    entries[index].phase = .failed
                    entries[index].message = Task.isCancelled ? "Upload canceled. Retry to continue." : error.localizedDescription
                } else {
                    let rejected: Bool
                    if case APIError.http(let code, _) = error { rejected = (400..<500).contains(code) }
                    else if case APIError.unauthorized = error { rejected = true }
                    else { rejected = false }
                    entries[index].phase = rejected ? .failed : .uncertain
                    entries[index].message = rejected ? error.localizedDescription : "The upload may have finished. Check the task's files below before selecting it again."
                }
                return false
            }
        }
        return true
    }
}
