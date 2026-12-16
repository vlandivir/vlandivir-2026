import Foundation
import SwiftData

private struct PlannedResponse {
    var result: Result<Data, Error>
    var delay: TimeInterval = 0
}

private final class StubProtocol: URLProtocol {
    static var handler: ((URLRequest) -> PlannedResponse)!
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let plan = Self.handler(request)
        let finish = { [self] in
            switch plan.result {
            case .success(let data):
                let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
                client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: data)
                client?.urlProtocolDidFinishLoading(self)
            case .failure(let error): client?.urlProtocol(self, didFailWithError: error)
            }
        }
        if plan.delay > 0 {
            DispatchQueue.global().asyncAfter(deadline: .now() + plan.delay, execute: finish)
        } else { finish() }
    }
    override func stopLoading() {}
}

private final class Server {
    private let lock = NSLock()
    private var tasks: [GtdTaskDTO]
    private var offline = false
    private var actions = 0
    private var taskReads = 0
    var delayFirstRead = false
    var delayFirstAction = false

    init(tasks: [GtdTaskDTO]) { self.tasks = tasks }
    var actionCount: Int { lock.lock(); defer { lock.unlock() }; return actions }
    var readCount: Int { lock.lock(); defer { lock.unlock() }; return taskReads }
    func setOffline(_ value: Bool) { lock.lock(); defer { lock.unlock() }; offline = value }

    private static func json(_ request: URLRequest) throws -> [String: String] {
        var body = request.httpBody ?? Data()
        if body.isEmpty, let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 1024)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }
                body.append(contentsOf: buffer.prefix(count))
            }
        }
        return try JSONSerialization.jsonObject(with: body) as! [String: String]
    }

    func respond(_ request: URLRequest) -> PlannedResponse {
        lock.lock()
        defer { lock.unlock() }
        if offline { return PlannedResponse(result: .failure(URLError(.notConnectedToInternet))) }
        let path = request.url!.path
        do {
            if path.hasSuffix("/actions") {
                let json = try Self.json(request)
                let action = GtdAction(rawValue: json["action"]!)!
                let id = request.url!.pathComponents.dropLast().last!
                guard let index = tasks.firstIndex(where: { $0.id == id }) else {
                    throw NSError(domain: "SnoozeUndoChecks", code: 1, userInfo: [NSLocalizedDescriptionKey: "Action used an unknown task id: \(id)"])
                }
                tasks[index].snoozedUntil = action.snoozeDate(from: .now).map(ISO8601.format)
                actions += 1
                return PlannedResponse(result: .success(try JSONEncoder().encode(tasks[index])), delay: delayFirstAction && actions == 1 ? 0.15 : 0)
            }
            if path.hasSuffix("/tasks"), request.httpMethod == "POST" {
                let json = try Self.json(request)
                let created = GtdTaskDTO(id: "created-task", content: json["content"]!, status: "ACTIVE", orderKey: "10")
                tasks.append(created)
                return PlannedResponse(result: .success(try JSONEncoder().encode(created)))
            }
            if path.hasSuffix("/tasks") {
                taskReads += 1
                let data = try JSONEncoder().encode(TaskListResponse(tasks: tasks, nextCursor: nil))
                return PlannedResponse(result: .success(data), delay: delayFirstRead && taskReads == 1 ? 0.15 : 0)
            }
            if path.hasSuffix("/projects") {
                return PlannedResponse(result: .success(try JSONEncoder().encode(ProjectListResponse(projects: []))))
            }
            return PlannedResponse(result: .failure(URLError(.unsupportedURL)))
        } catch { return PlannedResponse(result: .failure(error)) }
    }
}

@main
@MainActor
private enum SnoozeUndoChecks {
    struct Failure: Error, CustomStringConvertible { let description: String }
    static var checks = 0
    static func expect(_ value: @autoclosure () -> Bool, _ message: String) throws {
        guard value() else { throw Failure(description: message) }
        checks += 1
    }

    static func task(_ id: String, order: Int) -> GtdTaskDTO {
        GtdTaskDTO(id: id, content: "Task \(id)", status: "ACTIVE", orderKey: String(order))
    }

    struct Fixture {
        let container: ModelContainer
        let context: ModelContext
        let engine: SyncEngine
        let server: Server
        let api: APIClient
    }

    static func fixture(tasks: [GtdTaskDTO], url: URL? = nil) throws -> Fixture {
        let schema = Schema([LocalTask.self, LocalProject.self, PendingMutation.self, SyncMeta.self])
        let configuration = url.map { ModelConfiguration(schema: schema, url: $0) }
            ?? ModelConfiguration(schema: schema, isStoredInMemoryOnly: true)
        let container = try ModelContainer(for: schema, configurations: [configuration])
        let context = ModelContext(container)
        let server = Server(tasks: tasks)
        StubProtocol.handler = server.respond
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StubProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://snooze-checks.invalid")!, tokenProvider: { nil }, session: URLSession(configuration: config))
        let engine = SyncEngine(api: api, modelContext: context)
        for dto in tasks { engine.upsertTask(dto) }
        try context.save()
        return Fixture(container: container, context: context, engine: engine, server: server, api: api)
    }

    static func main() async throws {
        let a = task("a", order: 1), b = task("b", order: 2), c = task("c", order: 3)
        let f = try fixture(tasks: [a, b, c])
        try expect(f.engine.status == .syncing, "A new engine must not claim to be synced before its first request")
        let now = Date()
        let undo = try f.engine.stageSnooze(task: a, action: .snoozeTomorrow, now: now)
        try expect(f.engine.currentTask(scope: .all)?.id == b.id, "Snooze must show the next task immediately")
        try expect(f.engine.pendingCount == 1, "Snooze must be persisted before returning")
        let pending = try f.context.fetch(FetchDescriptor<PendingMutation>()).first!
        try expect(!pending.isReadyToSend(at: now.addingTimeInterval(4.99)), "No server action inside undo window")
        try expect(pending.isReadyToSend(at: undo.deadline), "Action becomes sendable at deadline")
        await f.engine.syncNow()
        try expect(f.engine.status == .pending(1), "A healthy connection with an undo window must show waiting changes, not Offline")
        try expect(f.server.actionCount == 0, "Manual sync must not send a snooze before its deadline")
        try expect(f.engine.currentTask(scope: .all)?.id == b.id, "Server refresh must not bring a pending task back")
        var remote = a
        remote.content = "Edited on another device"
        f.engine.upsertTask(remote)
        try expect(f.engine.currentTask(scope: .all)?.id == b.id, "Bootstrap upsert must preserve pending snooze")
        let undone = try f.engine.undoSnooze(id: undo.id, now: now.addingTimeInterval(1))
        try expect(undone, "Undo must succeed inside the window")
        try expect(f.engine.currentTask(scope: .all)?.id == a.id, "Undo must restore the same task and queue position")
        try expect(f.engine.currentTask(scope: .all)?.content == remote.content, "Undo must preserve edits from another device")
        try expect(f.engine.pendingCount == 0, "Undo must remove the server action")
        try expect(f.engine.status == .idle, "Undo must clear the waiting indicator immediately")
        await f.engine.syncNow()
        try expect(f.server.actionCount == 0, "Undone action must never reach the server")
        let twice = try f.engine.undoSnooze(id: undo.id)
        try expect(!twice, "Repeated Undo must be harmless")

        let sequential = try fixture(tasks: [a, b, c])
        let first = try sequential.engine.stageSnooze(task: a, action: .snoozeHour)
        let duplicate = try sequential.engine.stageSnooze(task: a, action: .snoozeHour)
        try expect(duplicate.id == first.id && sequential.engine.pendingCount == 1, "Double taps must not queue two actions")
        let second = try sequential.engine.stageSnooze(task: b, action: .snoozeDays7)
        try expect(sequential.engine.currentTask(scope: .all)?.id == c.id, "Consecutive snoozes must target their captured tasks")
        _ = try sequential.engine.undoSnooze(id: second.id)
        try expect(sequential.engine.currentTask(scope: .all)?.id == b.id, "Latest Undo restores only its task")
        _ = try sequential.engine.undoSnooze(id: first.id)
        try expect(sequential.engine.currentTask(scope: .all)?.id == a.id, "Earlier Undo stays valid during its window")

        let expired = try fixture(tasks: [a, b])
        let past = try expired.engine.stageSnooze(task: a, action: .snoozeHour, now: Date().addingTimeInterval(-6))
        let tooLate = try expired.engine.undoSnooze(id: past.id, now: past.deadline)
        try expect(!tooLate, "Undo must stop exactly when the action can be sent")
        expired.server.setOffline(true)
        await expired.engine.syncNow()
        try expect(expired.engine.status == .offline(pending: 1), "A failed connection must show unsent changes")
        try expect(expired.engine.pendingCount == 1, "Offline snooze must remain in the outbox after deadline")
        try expect(expired.engine.currentTask(scope: .all)?.id == b.id, "Offline task must stay snoozed")
        expired.server.setOffline(false)
        await expired.engine.syncNow()
        try expect(expired.server.actionCount == 1, "Snooze must be sent once after reconnecting")
        try expect(expired.engine.pendingCount == 0, "Successful sync must clear the outbox")
        try expect(expired.engine.status == .idle, "Reconnection must restore the synced indicator")
        expired.engine.recordFailure(APIError.transport(URLError(.notConnectedToInternet)))
        try expect(expired.engine.status == .offline(pending: 0), "A failed bootstrap must update status even after a successful sync")
        expired.engine.recordFailure(APIError.http(500, "Please try again"))
        try expect(expired.engine.status == .error("Server error 500: Please try again"), "Server errors must keep an explanatory detail")
        let stored = try expired.context.fetch(FetchDescriptor<LocalTask>()).first { $0.id == a.id }!
        try expect(stored.snoozedUntil != nil, "Successful server response must retain its final snooze date")

        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("gtd-undo-checks-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let url = directory.appendingPathComponent("undo.store")
        var prior = a
        prior.snoozedUntil = ISO8601.format(Date().addingTimeInterval(-60))
        let disk = try fixture(tasks: [prior, b], url: url)
        let persisted = try disk.engine.stageSnooze(task: prior, action: .snoozeEvening, duration: 10)
        try expect(persisted.deadline.timeIntervalSince(persisted.createdAt) == 10, "VoiceOver can use a longer undo window")
        let schema = Schema([LocalTask.self, LocalProject.self, PendingMutation.self, SyncMeta.self])
        let reopened = try ModelContainer(for: schema, configurations: [ModelConfiguration(schema: schema, url: url)])
        let resumedContext = ModelContext(reopened)
        let resumed = SyncEngine(api: disk.api, modelContext: resumedContext)
        try expect(resumed.pendingSnoozes().first?.id == persisted.id, "Undo window must survive reopening the on-disk store")
        try expect(resumed.currentTask(scope: .all)?.id == b.id, "Optimistic queue must survive reopening")
        _ = try resumed.undoSnooze(id: persisted.id)
        try expect(resumed.currentTask(scope: .all)?.id == prior.id, "Persisted Undo must restore the task")
        let restored = try resumedContext.fetch(FetchDescriptor<LocalTask>()).first { $0.id == prior.id }!
        try expect(restored.snoozedUntil == ISO8601.parse(prior.snoozedUntil), "Undo restores the previous snooze date exactly")

        let race = try fixture(tasks: [a, b])
        race.server.delayFirstRead = true
        let inFlight = Task { await race.engine.syncNow() }
        for _ in 0..<1000 {
            if race.server.readCount > 0 { break }
            try await Task.sleep(for: .milliseconds(1))
        }
        try expect(race.server.readCount > 0, "The first sync must be in flight for the race check")
        try race.engine.stageSnooze(task: a, action: .snoozeHour, now: Date().addingTimeInterval(-6))
        await race.engine.syncNow()
        await inFlight.value
        try expect(race.server.actionCount == 1 && race.engine.pendingCount == 0, "A sync requested during another sync must not lose an expired snooze")

        let deletion = try fixture(tasks: [a, b, c])
        deletion.server.delayFirstAction = true
        try deletion.engine.enqueue(.act, payload: ActPayload(taskId: c.id, action: GtdAction.snoozeHour.rawValue))
        let cancelWhileSyncing = try deletion.engine.stageSnooze(task: a, action: .snoozeHour)
        let sending = Task { await deletion.engine.syncNow() }
        for _ in 0..<1000 {
            if deletion.server.actionCount > 0 { break }
            try await Task.sleep(for: .milliseconds(1))
        }
        try expect(deletion.server.actionCount > 0, "An earlier outbox action must be in flight")
        _ = try deletion.engine.undoSnooze(id: cancelWhileSyncing.id)
        await sending.value
        try expect(deletion.server.actionCount == 1 && deletion.engine.pendingCount == 0, "Undo during another network request must remove the queued action safely")
        try expect(deletion.engine.currentTask(scope: .all)?.id == a.id, "Undo during sync must keep the original task available")

        let creation = try fixture(tasks: [b])
        let localNew = task("local-new", order: 0)
        creation.engine.upsertTask(localNew)
        try creation.engine.enqueue(.createTask, payload: CreateTaskPayload(localId: localNew.id, content: localNew.content))
        let newUndo = try creation.engine.stageSnooze(task: localNew, action: .snoozeTomorrow)
        await creation.engine.syncNow()
        try expect(creation.engine.pendingSnoozes().first?.taskId == "created-task", "Offline-created task must keep Undo after receiving its server id")
        try expect(creation.engine.currentTask(scope: .all)?.id == b.id, "Newly created task must stay snoozed during id remapping")
        _ = try creation.engine.undoSnooze(id: newUndo.id)
        try expect(creation.engine.pendingCount == 0 && creation.server.actionCount == 0, "Undo of an offline-created task must remove its remapped action")
        let created = try creation.context.fetch(FetchDescriptor<LocalTask>()).first { $0.id == "created-task" }!
        try expect(created.snoozedUntil == nil, "Undo must restore the task under its server id")

        let creationExpired = try fixture(tasks: [b])
        creationExpired.engine.upsertTask(localNew)
        try creationExpired.engine.enqueue(.createTask, payload: CreateTaskPayload(localId: localNew.id, content: localNew.content))
        // Creation happened before the snooze; simulate both actions having aged offline.
        try creationExpired.context.fetch(FetchDescriptor<PendingMutation>()).first?.createdAt = Date().addingTimeInterval(-10)
        try creationExpired.engine.stageSnooze(task: localNew, action: .snoozeTomorrow, now: Date().addingTimeInterval(-6))
        await creationExpired.engine.syncNow()
        try expect(creationExpired.server.actionCount == 1 && creationExpired.engine.pendingCount == 0, "Expired snooze must use the new server id when the offline-created task syncs")

        let legacy = try JSONDecoder().decode(ActPayload.self, from: Data(#"{"taskId":"a","action":"SNOOZE_HOUR"}"#.utf8))
        try expect(legacy.undo == nil, "Old outbox JSON must decode without a migration")
        print("Snooze Undo: \(checks) checks passed (no real network requests).")
    }
}
