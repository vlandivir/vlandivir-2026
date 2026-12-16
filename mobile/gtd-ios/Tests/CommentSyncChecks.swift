import Foundation
import SwiftData

private final class CommentProtocol: URLProtocol {
    static var handler: ((URLRequest) throws -> (Int, Data))!
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        do {
            let (status, data) = try Self.handler(request)
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch { client?.urlProtocol(self, didFailWithError: error) }
    }
    override func stopLoading() {}
}

private final class CommentServer {
    private let lock = NSLock()
    private var offline = false
    private var rejection = false
    private var loseResponse = false
    private var task: GtdTaskDTO
    private var notes: [String: GtdCommentDTO] = [:]
    init(task: GtdTaskDTO) { self.task = task }
    var count: Int { lock.lock(); defer { lock.unlock() }; return notes.count }
    func configure(offline: Bool = false, rejection: Bool = false, loseResponse: Bool = false) {
        lock.lock(); defer { lock.unlock() }
        self.offline = offline; self.rejection = rejection; self.loseResponse = loseResponse
    }
    private func body(_ request: URLRequest) throws -> [String: String] {
        var data = request.httpBody ?? Data()
        if let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }; var bytes = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let count = stream.read(&bytes, maxLength: bytes.count)
                if count <= 0 { break }; data.append(contentsOf: bytes.prefix(count))
            }
        }
        return try JSONSerialization.jsonObject(with: data) as! [String: String]
    }
    func respond(_ request: URLRequest) throws -> (Int, Data) {
        lock.lock(); defer { lock.unlock() }
        if offline { throw URLError(.notConnectedToInternet) }
        let path = request.url!.path
        if path.hasSuffix("/comments") {
            if rejection { return (503, Data("{\"message\":\"Try again\"}".utf8)) }
            let json = try body(request)
            let taskId = request.url!.pathComponents.dropLast().last!
            guard taskId == task.id else { return (404, Data("{}".utf8)) }
            let clientId = json["clientId"]!
            let note = notes[clientId] ?? GtdCommentDTO(id: "server-\(notes.count)", taskId: taskId, clientId: clientId, text: json["text"]!, createdAt: ISO8601.format(.now))
            notes[clientId] = note
            if loseResponse { loseResponse = false; throw URLError(.networkConnectionLost) }
            return (200, try JSONEncoder().encode(note))
        }
        if path.hasSuffix("/tasks"), request.httpMethod == "POST" {
            task.id = "server-created"
            return (200, try JSONEncoder().encode(task))
        }
        if path.hasSuffix("/projects") { return (200, Data("{\"projects\":[]}".utf8)) }
        task.comments = Array(notes.values)
        return (200, try JSONEncoder().encode(TaskListResponse(tasks: [task], nextCursor: nil)))
    }
}

@main @MainActor
private enum CommentSyncChecks {
    struct Failure: Error { var message: String }
    static var checks = 0
    static func expect(_ value: @autoclosure () throws -> Bool, _ message: String) throws {
        guard try value() else { throw Failure(message: message) }; checks += 1
    }
    struct Fixture {
        let container: ModelContainer
        let engine: SyncEngine
        let context: ModelContext
        let server: CommentServer
    }
    static func fixture(task: GtdTaskDTO, url: URL? = nil) throws -> Fixture {
        let schema = Schema([LocalTask.self, LocalProject.self, PendingMutation.self, SyncMeta.self])
        let config = url.map { ModelConfiguration(schema: schema, url: $0) } ?? ModelConfiguration(schema: schema, isStoredInMemoryOnly: true)
        let container = try ModelContainer(for: schema, configurations: [config])
        let context = ModelContext(container)
        let server = CommentServer(task: task)
        CommentProtocol.handler = server.respond
        let session = URLSessionConfiguration.ephemeral; session.protocolClasses = [CommentProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://comments-check.invalid")!, tokenProvider: { nil }, session: URLSession(configuration: session))
        let engine = SyncEngine(api: api, modelContext: context)
        engine.upsertTask(task); try context.save()
        return Fixture(container: container, engine: engine, context: context, server: server)
    }
    static func main() async throws {
        var task = GtdTaskDTO(id: "task", content: "Task title", status: "ACTIVE", orderKey: "1")
        task.attachments = [GtdAttachmentDTO(id: "file", originalName: "source.md", mimeType: "text/markdown", size: 20)]
        task.comments = []
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let f = try fixture(task: task, url: folder.appendingPathComponent("notes.store"))
        f.server.configure(offline: true)
        try f.engine.stageComment(task: task, text: "  First thought\nNext line  ")
        try f.engine.stageComment(task: task, text: "Вторая мысль 😀")
        try expect(f.engine.pendingCount == 2, "Both notes must enter the durable outbox")
        var local = f.engine.currentTask(scope: .all)!.asDTO()
        try expect(local.comments?.count == 2 && local.comments!.allSatisfy(\.isPending), "Notes must be immediately visible as local")
        try expect(local.comments?.first?.text == "First thought\nNext line", "Multiline text must be preserved")
        try expect(local.content == task.content && local.attachments == task.attachments && local.orderKey == "1", "Comments must not alter task fields or attachments")
        await f.engine.syncNow()
        try expect(f.engine.status == .offline(pending: 2), "Offline writes must remain in the queue")
        f.engine.upsertTask(task)
        try expect(f.engine.currentTask(scope: .all)?.comments.count == 2, "A stale bootstrap must not hide pending notes")
        let reopened = SyncEngine(api: APIClient(), modelContext: ModelContext(f.container))
        try expect(reopened.pendingCount == 2 && reopened.currentTask(scope: .all)?.comments.count == 2, "Pending notes and text must survive a new context")
        var rejected = 0
        for invalid in [" \n ", String(repeating: "x", count: 10_001), "a\0b"] {
            do { try f.engine.stageComment(task: task, text: invalid) } catch { rejected += 1 }
        }
        try expect(rejected == 3 && f.engine.pendingCount == 2, "Invalid input must not write a note or mutation")
        f.server.configure(rejection: true)
        for _ in 0..<4 { await f.engine.syncNow() }
        try expect(f.engine.pendingCount == 2, "Repeated server errors must never discard notes")
        try expect(f.engine.currentTask(scope: .all)?.comments.count == 2, "Rejected notes must stay readable on the device")
        if case .error = f.engine.status { checks += 1 } else { throw Failure(message: "Server failure must be visible in sync status") }
        f.server.configure(loseResponse: true)
        await f.engine.syncNow()
        try expect(f.server.count == 1 && f.engine.pendingCount == 2, "A lost response must retain the retry request")
        await f.engine.syncNow()
        local = f.engine.currentTask(scope: .all)!.asDTO()
        try expect(f.server.count == 2 && f.engine.pendingCount == 0, "Retry must create exactly two notes")
        try expect(local.comments?.count == 2 && local.comments!.allSatisfy { !$0.isPending }, "Server copies must replace local placeholders")
        try expect(Set(local.comments!.map(\.clientId)).count == 2, "A successful retry must not duplicate note identities")
        try expect(local.attachments == task.attachments, "Sync must keep original attachments")

        var newTask = task; newTask.id = "local-draft"; newTask.comments = []
        let g = try fixture(task: newTask)
        try g.engine.enqueue(.createTask, payload: CreateTaskPayload(localId: newTask.id, content: newTask.content))
        try g.engine.stageComment(task: newTask, text: "Note on offline-created task")
        await g.engine.syncNow()
        let created = g.engine.currentTask(scope: .all)!.asDTO()
        try expect(created.id == "server-created" && created.comments?.first?.taskId == created.id, "Comments must follow the remapped task id")
        try expect(g.server.count == 1 && g.engine.pendingCount == 0, "Offline creation and comment must both sync once")

        let oldJSON = Data("{\"id\":\"old\",\"content\":\"Old server\",\"status\":\"ACTIVE\",\"orderKey\":\"1\"}".utf8)
        let old = try JSONDecoder().decode(GtdTaskDTO.self, from: oldJSON)
        try expect(old.comments == nil, "Old task payloads must remain decodable")
        print("Comment sync: \(checks) checks passed (no real network requests).")
    }
}
