import Foundation
import SwiftData
import ImageIO
import UniformTypeIdentifiers
import CoreGraphics

private struct Failure: Error { let message: String }
private actor DraftClient: TaskAttachmentClient {
    var targets: [String] = []
    var documents = 0, images = 0, prepares = 0, sends = 0, completes = 0
    var failComplete = false, failImage = false, delaySend = false
    func configure(complete: Bool = false, image: Bool = false, delay: Bool = false) { failComplete = complete; failImage = image; delaySend = delay }
    func counts() -> [Int] { [documents, images, prepares, sends, completes] }
    func taskIds() -> [String] { targets }
    func uploadImage(taskId: String, file: ImageUploadFile, progress: @escaping @Sendable (Double) -> Void) async throws -> GtdTaskDTO {
        targets.append(taskId); images += 1
        if failImage { throw APIError.transport(URLError(.networkConnectionLost)) }
        return GtdTaskDTO(id: taskId, content: "Task", status: "ACTIVE", orderKey: "1")
    }
    func uploadDocument(taskId: String, file: DocumentUploadFile, progress: @escaping @Sendable (Double) -> Void) async throws -> GtdTaskDTO {
        targets.append(taskId); documents += 1; progress(1)
        return GtdTaskDTO(id: taskId, content: "Task", status: "ACTIVE", orderKey: "1")
    }
    func prepareAudioUpload(taskId: String, name: String, size: Int) async throws -> AudioUploadTicket {
        targets.append(taskId); prepares += 1
        return AudioUploadTicket(uploadId: "ticket-1", method: "PUT", uploadUrl: URL(string: "https://fra1.digitaloceanspaces.com/test")!, headers: [:], expiresAt: ISO8601.format(.now.addingTimeInterval(900)))
    }
    func sendAudioFile(_ file: AudioUploadFile, ticket: AudioUploadTicket, progress: @escaping @Sendable (Double) -> Void) async throws {
        sends += 1
        if delaySend { try await Task.sleep(for: .seconds(5)) }
        progress(1)
    }
    func completeAudioUpload(id: String) async throws -> GtdAttachmentDTO {
        completes += 1
        if failComplete { throw APIError.transport(URLError(.networkConnectionLost)) }
        return GtdAttachmentDTO(id: "audio", originalName: "sample.mp3", mimeType: "audio/mpeg", size: 3)
    }
}

private final class DraftStub: URLProtocol {
    static var online = false
    static var creations = 0
    static var requests: [URLRequest] = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.requests.append(request)
        guard Self.online else { client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet)); return }
        let body: Data
        if request.httpMethod == "POST", request.url!.path == "/gtd-api/tasks" {
            Self.creations += 1
            body = Data("{\"id\":\"server-created\",\"content\":\"Draft\",\"status\":\"ACTIVE\",\"orderKey\":\"1\"}".utf8)
        } else if request.url!.path.hasSuffix("/attachments") {
            body = Data("{\"id\":\"server-created\",\"content\":\"Draft\",\"status\":\"ACTIVE\",\"orderKey\":\"1\"}".utf8)
        } else if request.url!.path.hasSuffix("/projects") { body = Data("{\"projects\":[]}".utf8) }
        else { body = Data("{\"tasks\":[],\"nextCursor\":null}".utf8) }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@main @MainActor
private enum TaskAttachmentDraftChecks {
    static var checks = 0
    static func check(_ result: Bool, _ message: String) throws { guard result else { throw Failure(message: message) }; checks += 1 }
    static func main() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("gtd-draft-checks-\(UUID())")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let document = directory.appendingPathComponent("План.md")
        let audio = directory.appendingPathComponent("sample.mp3")
        let image = directory.appendingPathComponent("screen.png")
        try Data("# Interview\n- One thing at a time".utf8).write(to: document)
        try Data([1,2,3]).write(to: audio)
        let cg = CGContext(data: nil, width: 4, height: 4, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        let dest = CGImageDestinationCreateWithURL(image as CFURL, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(dest, cg.makeImage()!, nil)
        try check(CGImageDestinationFinalize(dest), "Could not write fixture")

        var copy: DocumentUploadFile? = try DocumentUploadFile(source: document)
        let privateURL = copy!.url
        try check(copy!.mimeType == "text/markdown" && copy!.name == "План.md", "Document MIME or Unicode name lost")
        try check(try Data(contentsOf: privateURL) == Data(contentsOf: document), "Document bytes changed")
        let multipart = String(data: try copy!.multipart(boundary: "bound"), encoding: .utf8)!
        try check(multipart.contains("filename*=UTF-8''") && multipart.contains("Content-Type: text/markdown"), "Multipart metadata missing")
        copy = nil
        try check(!FileManager.default.fileExists(atPath: privateURL.path), "Private document copy leaked")
        let invalid = directory.appendingPathComponent("run.exe")
        try Data([1]).write(to: invalid)
        do { _ = try PreparedTaskAttachment.prepare(invalid); throw Failure(message: "Executable accepted") }
        catch AttachmentDraftFailure.unsupportedFile { checks += 1 }
        let empty = directory.appendingPathComponent("empty.pdf")
        try Data().write(to: empty)
        do { _ = try DocumentUploadFile(source: empty); throw Failure(message: "Empty file accepted") }
        catch AttachmentDraftFailure.emptyFile { checks += 1 }
        let large = directory.appendingPathComponent("large.pdf")
        FileManager.default.createFile(atPath: large.path, contents: nil)
        let handle = try FileHandle(forWritingTo: large)
        try handle.truncate(atOffset: UInt64(maxImageAttachmentBytes + 1)); try handle.close()
        do { _ = try DocumentUploadFile(source: large); throw Failure(message: "Oversized document accepted") }
        catch AttachmentDraftFailure.fileTooLarge { checks += 1 }

        let draft = TaskAttachmentDraft()
        let client = DraftClient()
        await draft.add { [try PreparedTaskAttachment.prepare(document), try PreparedTaskAttachment.prepare(audio)] }
        try check(draft.entries.count == 2 && draft.hasPending, "New-task files were not staged")
        try check(await draft.upload(taskId: "local-unsynced", client: client) == false, "Local id reached upload")
        try check(await client.taskIds().isEmpty, "Unsynced task made network requests")
        await client.configure(complete: true)
        try check(await draft.upload(taskId: "saved-task", client: client) == false, "Uncertain audio completion should stay open")
        try check(draft.entries[0].phase == .uploaded && draft.entries[1].phase == .failed, "Partial success not retained")
        try check(await client.counts() == [1,0,1,1,1], "Initial upload sequence wrong")
        await client.configure()
        try check(await draft.upload(taskId: "saved-task", client: client), "Retry did not finish")
        try check(await client.counts() == [1,0,1,1,2], "Retry duplicated successful file, upload ticket or MP3 bytes")
        try check(await draft.upload(taskId: "different-task", client: client) == false, "Draft can switch target task")
        try check(await client.taskIds().allSatisfy { $0 == "saved-task" }, "File sent to wrong task")

        draft.clear()
        await draft.add { [try PreparedTaskAttachment.prepare(image)] }
        try check(draft.entries.first?.thumbnail != nil, "Staged image missing thumbnail")
        await client.configure(image: true)
        try check(await draft.upload(taskId: "image-task", client: client) == false && draft.hasUncertain, "Lost multipart response must be marked uncertain")
        _ = await draft.upload(taskId: "image-task", client: client)
        try check(await client.counts()[1] == 1, "Uncertain multipart was resent automatically")
        draft.remove(draft.entries[0].id)
        try check(!draft.hasPending, "User cannot discard uncertain selection after checking saved files")
        draft.clear()
        await draft.add { try (0..<11).map { _ in try PreparedTaskAttachment.prepare(document) } }
        try check(draft.entries.isEmpty && draft.errorMessage != nil, "File limit failed or partially staged files")
        draft.clear()

        let preparing = Task {
            await draft.add {
                try await Task.sleep(for: .milliseconds(30))
                return [try PreparedTaskAttachment.prepare(document)]
            }
        }
        await Task.yield()
        draft.cancelPreparation()
        await preparing.value
        try check(draft.entries.isEmpty && !draft.isBusy, "Canceled preparation added stale files")
        await draft.add { [try PreparedTaskAttachment.prepare(audio)] }
        await client.configure(delay: true)
        let sending = Task { await draft.upload(taskId: "cancel-task", client: client) }
        for _ in 0..<100 {
            if draft.entries.first?.phase == .uploading { break }
            try await Task.sleep(for: .milliseconds(2))
        }
        sending.cancel()
        try check(await sending.value == false && !draft.isBusy, "Canceled upload stayed busy")
        try check(draft.entries.first?.phase == .failed, "Canceled MP3 lost retry state")
        await client.configure()
        try check(await draft.upload(taskId: "cancel-task", client: client), "Canceled MP3 cannot resume")
        draft.clear()
        await draft.add { [try PreparedTaskAttachment.prepare(document)] }
        let stagedURL: URL = try {
            guard case .document(let temp) = draft.entries[0].file else { throw Failure(message: "Wrong staging type") }
            return temp.url
        }()
        try check(stagedURL != document, "Draft did not use a private copy")
        draft.clear()
        try check(!FileManager.default.fileExists(atPath: stagedURL.path), "Clearing draft leaked a private copy")

        // Reconnect after offline creation: resolve exactly the same queued task,
        // rather than creating another task when the attachment form retries.
        let schema = Schema([LocalTask.self, LocalProject.self, PendingMutation.self, SyncMeta.self])
        let container = try ModelContainer(for: schema, configurations: [ModelConfiguration(schema: schema, isStoredInMemoryOnly: true)])
        let context = ModelContext(container)
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [DraftStub.self]
        let api = APIClient(baseURL: URL(string: "https://fixture.invalid")!, tokenProvider: { "fixture-token" }, session: URLSession(configuration: config))
        let sync = SyncEngine(api: api, modelContext: context)
        context.insert(LocalTask(id: "local-draft", content: "Draft", orderKey: "0"))
        try sync.enqueue(.createTask, payload: CreateTaskPayload(localId: "local-draft", content: "Draft"))
        await sync.syncNow()
        try check(sync.serverTaskId(for: "local-draft") == nil && sync.pendingCount == 1, "Offline task reference not retained")
        DraftStub.online = true
        await sync.syncNow()
        try check(sync.serverTaskId(for: "local-draft") == "server-created", "Offline id not resolved for attachments")
        await sync.syncNow()
        try check(DraftStub.creations == 1 && sync.pendingCount == 0, "Retry created a duplicate task")
        await draft.add { [try PreparedTaskAttachment.prepare(document)] }
        try check(await draft.upload(taskId: sync.serverTaskId(for: "local-draft")!, client: api), "Document upload through real API client failed")
        let request = DraftStub.requests.last!
        try check(request.url!.path == "/gtd-api/tasks/server-created/attachments", "Multipart used wrong task route")
        try check(request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture-token", "Document upload lost API authorization")
        try check(request.value(forHTTPHeaderField: "Content-Type")?.hasPrefix("multipart/form-data; boundary=GtdFile-") == true, "Document body not multipart")
        draft.clear()
        print("Task attachment draft checks passed: \(checks)")
    }
}
