import Foundation
import SwiftData

private final class RestoreStub: URLProtocol {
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

@main @MainActor
private enum ArchiveRestoreChecks {
    struct Failure: Error { let message: String }
    static var checks = 0
    static func expect(_ value: @autoclosure () throws -> Bool, _ message: String) throws {
        guard try value() else { throw Failure(message: message) }
        checks += 1
    }
    static func body(_ request: URLRequest) throws -> [String: String] {
        var data = request.httpBody ?? Data()
        if data.isEmpty, let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 1024)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }
                data.append(contentsOf: buffer.prefix(count))
            }
        }
        return try JSONSerialization.jsonObject(with: data) as? [String: String] ?? [:]
    }
    static func main() async throws {
        let schema = Schema([LocalTask.self, LocalProject.self, PendingMutation.self, SyncMeta.self])
        let container = try ModelContainer(for: schema, configurations: [ModelConfiguration(schema: schema, isStoredInMemoryOnly: true)])
        let context = ModelContext(container)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [RestoreStub.self]
        let api = APIClient(baseURL: URL(string: "https://restore-check.invalid")!, tokenProvider: { "fixture-token" }, session: URLSession(configuration: configuration))
        let engine = SyncEngine(api: api, modelContext: context)
        var archived = GtdTaskDTO(id: "task", content: "Keep my notes", status: "CANCELED", orderKey: "20")
        archived.updatedAt = "2026-12-15T11:35:19.513Z"
        archived.canceledAt = archived.updatedAt
        archived.attachments = [GtdAttachmentDTO(id: "notes", originalName: "notes.md", mimeType: "text/markdown", size: 20)]
        var restored = archived
        restored.status = "ACTIVE"
        restored.canceledAt = nil
        restored.orderKey = "-1"
        restored.updatedAt = "2026-12-15T12:00:00.000Z"
        engine.upsertTask(archived)
        try context.save()
        var paths: [String] = []
        RestoreStub.handler = { request in
            paths.append(request.url!.path)
            guard request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture-token" else { throw Failure(message: "Missing auth") }
            guard request.httpMethod == "POST", request.url!.path == "/gtd-api/tasks/task/restore" else { throw Failure(message: "Wrong restore route") }
            guard try body(request)["updatedAt"] == archived.updatedAt else { throw Failure(message: "Missing archive version") }
            throw URLError(.networkConnectionLost)
        }
        do { _ = try await engine.restoreTask(archived); throw Failure(message: "Offline restore succeeded") }
        catch is Failure { throw Failure(message: "Offline restore did not fail through transport") }
        catch { }
        try expect(try context.fetch(FetchDescriptor<LocalTask>()).first?.status == "CANCELED", "Failed request changed local status")

        RestoreStub.handler = { _ in (409, Data("{\"message\":\"Task changed\"}".utf8)) }
        do { _ = try await engine.restoreTask(archived); throw Failure(message: "Stale restore succeeded") }
        catch let error as APIError { guard case .http(409, _) = error else { throw error } }
        try expect(try context.fetch(FetchDescriptor<LocalTask>()).first?.status == "CANCELED", "Conflict changed local status")

        // Flush a pending cancel before sending restoration, so it cannot replay afterward.
        try engine.enqueue(.act, payload: ActPayload(taskId: "task", action: "CANCEL"))
        paths = []
        RestoreStub.handler = { request in
            paths.append(request.url!.path)
            if request.url!.path.hasSuffix("/actions") { return (200, try JSONEncoder().encode(archived)) }
            guard try body(request)["updatedAt"] == archived.updatedAt else { throw Failure(message: "Version lost after sync") }
            return (200, try JSONEncoder().encode(restored))
        }
        _ = try await engine.restoreTask(archived)
        try expect(paths == ["/gtd-api/tasks/task/actions", "/gtd-api/tasks/task/restore"], "Pending cancel must precede restoration")
        try expect(engine.pendingCount == 0, "Cancel remained in outbox")
        let local = try context.fetch(FetchDescriptor<LocalTask>()).first!
        try expect(local.status == "ACTIVE" && local.canceledAt == nil, "Restored task did not enter active cache")
        try expect(local.orderKey == "-1", "Restored queue order not saved")
        try expect(local.asDTO().attachments?.first?.id == "notes", "Restoration lost attachments")
        try expect(engine.currentTask(scope: .all)?.id == "task", "Restored task not current")

        var missingVersion = archived
        missingVersion.updatedAt = nil
        paths = []
        do { _ = try await engine.restoreTask(missingVersion); throw Failure(message: "Missing version accepted") }
        catch let error as APIError { guard case .http(409, _) = error else { throw error } }
        try expect(paths.isEmpty, "Missing version reached network")

        let event = try JSONDecoder().decode(TaskDetailsResponse.TaskEventDTO.self, from: Data("{\"id\":\"event\",\"type\":\"UPDATED\",\"createdAt\":\"2026-12-15T12:00:00Z\",\"metadata\":{\"action\":\"RESTORED\",\"previousStatus\":\"CANCELED\"}}".utf8))
        try expect(event.title == "Restored", "Restore event shown as text edit")
        print("Archive restore checks passed: \(checks)")
    }
}
