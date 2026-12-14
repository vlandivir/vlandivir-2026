import Foundation
import Combine

let maxAudioAttachmentBytes = 100 * 1024 * 1024

struct AudioUploadTicket: Codable {
    let uploadId: String
    let method: String
    let uploadUrl: URL
    let headers: [String: String]
    let expiresAt: String

    func request(size: Int) throws -> URLRequest {
        let fields = Dictionary(headers.map { ($0.key.lowercased(), $0.value) }, uniquingKeysWith: { first, _ in first })
        guard method == "PUT", uploadUrl.scheme == "https", uploadUrl.host == "fra1.digitaloceanspaces.com",
              uploadUrl.user == nil, uploadUrl.password == nil, uploadUrl.fragment == nil,
              fields.keys.allSatisfy({ ["content-type", "content-length", "x-amz-acl"].contains($0) }),
              fields["content-type"] == "audio/mpeg", fields["content-length"] == String(size), fields["x-amz-acl"] == "private"
        else { throw AudioUploadFailure.invalidTicket }
        var request = URLRequest(url: uploadUrl)
        request.httpMethod = "PUT"
        request.timeoutInterval = 15 * 60
        for (name, value) in fields { request.setValue(value, forHTTPHeaderField: name) }
        return request
    }
}

struct AudioUploadResult: Decodable { let attachment: GtdAttachmentDTO }

enum AudioUploadFailure: LocalizedError {
    case invalidFile, tooLarge, invalidTicket, transferFailed
    case storageRejected(Int)
    var errorDescription: String? {
        switch self {
        case .invalidFile: return "Choose a non-empty MP3 file."
        case .tooLarge: return "MP3 files can be up to 100 MiB."
        case .invalidTicket: return "Couldn't prepare a secure upload. Please try again."
        case .transferFailed, .storageRejected: return "Couldn't upload the MP3. Please try again."
        }
    }
}

/// A private disk copy keeps file-provider access and 100 MiB buffers out of the upload.
final class AudioUploadFile: @unchecked Sendable {
    let url: URL
    let name: String
    let size: Int
    private let directory: URL

    init(source: URL) throws {
        guard source.pathExtension.lowercased() == "mp3" else { throw AudioUploadFailure.invalidFile }
        name = source.lastPathComponent
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("GtdAudioUpload-\(UUID().uuidString)", isDirectory: true)
        let destination = directory.appendingPathComponent("audio.mp3")
        url = destination
        let access = source.startAccessingSecurityScopedResource()
        defer { if access { source.stopAccessingSecurityScopedResource() } }
        var coordinatorError: NSError?
        var copyError: Error?
        var copiedSize = 0
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            NSFileCoordinator().coordinate(readingItemAt: source, options: [], error: &coordinatorError) { coordinated in
                do {
                    let values = try coordinated.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
                    guard values.isRegularFile == true, let bytes = values.fileSize, bytes > 0 else { throw AudioUploadFailure.invalidFile }
                    guard bytes <= maxAudioAttachmentBytes else { throw AudioUploadFailure.tooLarge }
                    try FileManager.default.copyItem(at: coordinated, to: destination)
                    copiedSize = try destination.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
                    guard copiedSize > 0 else { throw AudioUploadFailure.invalidFile }
                    guard copiedSize <= maxAudioAttachmentBytes else { throw AudioUploadFailure.tooLarge }
                    #if os(iOS)
                    try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: destination.path)
                    #endif
                } catch { copyError = error }
            }
            if let error = coordinatorError ?? copyError { throw error }
            size = copiedSize
        } catch {
            try? FileManager.default.removeItem(at: directory)
            throw error
        }
    }
    deinit { try? FileManager.default.removeItem(at: directory) }
}

protocol AudioUploadClient: Sendable {
    func prepareAudioUpload(taskId: String, name: String, size: Int) async throws -> AudioUploadTicket
    func sendAudioFile(_ file: AudioUploadFile, ticket: AudioUploadTicket, progress: @escaping @Sendable (Double) -> Void) async throws
    func completeAudioUpload(id: String) async throws -> GtdAttachmentDTO
}

final class AudioTransferDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    let progress: @Sendable (Double) -> Void
    init(progress: @escaping @Sendable (Double) -> Void) { self.progress = progress }
    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        guard totalBytesExpectedToSend > 0 else { return }
        progress(min(1, max(0, Double(totalBytesSent) / Double(totalBytesExpectedToSend))))
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

@MainActor
final class AudioAttachmentUpload: ObservableObject {
    enum Phase { case idle, preparing, uploading, finishing, failed, cancelled, done }
    @Published private(set) var phase: Phase = .idle
    @Published private(set) var progress = 0.0
    @Published private(set) var filename: String?
    @Published private(set) var errorMessage: String?
    private(set) var file: AudioUploadFile?
    private var ticket: AudioUploadTicket?
    private var sent = false
    private var task: Task<Void, Never>?
    private var generation = UUID()
    var isBusy: Bool { phase == .preparing || phase == .uploading || phase == .finishing }
    var canRetry: Bool { file != nil && !isBusy }

    func select(_ url: URL, taskId: String, client: any AudioUploadClient, onUploaded: @escaping @MainActor () async -> Void) {
        cancel()
        let generation = UUID()
        self.generation = generation
        file = nil; ticket = nil; sent = false; filename = url.lastPathComponent
        phase = .preparing; errorMessage = nil; progress = 0
        task = Task { [weak self] in
            do {
                let prepared = try await Task.detached(priority: .userInitiated) { try AudioUploadFile(source: url) }.value
                try Task.checkCancellation()
                guard let self, self.generation == generation else { return }
                self.file = prepared
                await self.upload(taskId: taskId, client: client, generation: generation, onUploaded: onUploaded)
            } catch {
                guard let self, self.generation == generation else { return }
                self.fail(error)
            }
        }
    }

    func retry(taskId: String, client: any AudioUploadClient, onUploaded: @escaping @MainActor () async -> Void) {
        guard canRetry else { return }
        let generation = UUID(); self.generation = generation
        phase = .preparing; progress = 0; errorMessage = nil
        task = Task { [weak self] in
            await self?.upload(taskId: taskId, client: client, generation: generation, onUploaded: onUploaded)
        }
    }

    func cancel() {
        generation = UUID()
        task?.cancel(); task = nil
        if isBusy { phase = .cancelled }
    }

    private func upload(taskId: String, client: any AudioUploadClient, generation: UUID, onUploaded: @escaping @MainActor () async -> Void) async {
        guard let file else { return }
        do {
            if !sent, let ticket, (ISO8601.parse(ticket.expiresAt) ?? .distantPast) <= .now { self.ticket = nil }
            if ticket == nil { ticket = try await client.prepareAudioUpload(taskId: taskId, name: file.name, size: file.size) }
            try Task.checkCancellation()
            guard self.generation == generation, let ticket else { return }
            if !sent {
                phase = .uploading
                try await client.sendAudioFile(file, ticket: ticket) { [weak self] value in
                    Task { @MainActor in
                        guard self?.generation == generation, self?.phase == .uploading else { return }
                        self?.progress = value
                    }
                }
                try Task.checkCancellation()
                sent = true
            }
            phase = .finishing
            for attempt in 0..<4 {
                do { _ = try await client.completeAudioUpload(id: ticket.uploadId); break }
                catch APIError.http(409, _) where attempt < 3 { try await Task.sleep(for: .seconds(1)) }
            }
            try Task.checkCancellation()
            guard self.generation == generation else { return }
            phase = .done; progress = 1
            self.file = nil; self.ticket = nil; sent = false
            await onUploaded()
        } catch {
            guard self.generation == generation else { return }
            if case APIError.http(410, _) = error { ticket = nil; sent = false }
            if case AudioUploadFailure.storageRejected(403) = error { ticket = nil; sent = false }
            fail(error)
        }
    }

    private func fail(_ error: Error) {
        if Task.isCancelled || (error as? URLError)?.code == .cancelled { phase = .cancelled; return }
        if case APIError.http(_, let body) = error,
           let json = try? JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any],
           let message = json["message"] as? String {
            errorMessage = message
        } else {
            errorMessage = error.localizedDescription
        }
        phase = .failed
    }
}
