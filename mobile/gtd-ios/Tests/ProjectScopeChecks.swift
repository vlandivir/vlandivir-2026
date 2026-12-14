import Foundation
import SwiftData

@main
@MainActor
struct ProjectScopeChecks {
    struct Failure: Error, CustomStringConvertible { let description: String }
    static func main() throws {
        let schema = Schema([LocalTask.self, LocalProject.self, PendingMutation.self, SyncMeta.self])
        let container = try ModelContainer(for: schema, configurations: [ModelConfiguration(schema: schema, isStoredInMemoryOnly: true)])
        let context = ModelContext(container)
        let engine = SyncEngine(api: APIClient(), modelContext: context)
        let now = ISO8601.parse("2026-12-14T10:00:00Z")!
        var checks = 0
        func expect(_ ids: Set<String>, at date: Date? = nil, _ message: String) throws {
            let actual = engine.availableProjectIds(now: date ?? now)
            guard actual == ids else { throw Failure(description: "\(message): expected \(ids), got \(actual)") }
            checks += 1
        }
        func insert(_ id: String, project: String?, status: String = "ACTIVE", wake: Date? = nil) -> LocalTask {
            let task = LocalTask(id: id, projectId: project, content: id, status: status, orderKey: "1", snoozedUntil: wake)
            context.insert(task)
            return task
        }
        context.insert(LocalProject(id: "empty", name: "Empty"))
        _ = insert("inbox", project: nil)
        _ = insert("done", project: "done", status: "COMPLETED")
        _ = insert("canceled", project: "canceled", status: "CANCELED")
        _ = insert("sleeping", project: "sleeping", wake: now.addingTimeInterval(60))
        let first = insert("first", project: "ready")
        let second = insert("second", project: "ready")
        _ = insert("expired", project: "expired", wake: now.addingTimeInterval(-1))
        _ = insert("boundary", project: "boundary", wake: now)
        try context.save()
        try expect(["ready", "expired", "boundary"], "Only projects with available ACTIVE tasks")
        first.status = "COMPLETED"
        try expect(["ready", "expired", "boundary"], "Another available task keeps its project visible")
        second.status = "CANCELED"
        try expect(["expired", "boundary"], "Last completion/cancellation removes project")
        second.status = "ACTIVE"
        let undo = try engine.stageSnooze(task: second.asDTO(), action: .snoozeHour, now: now)
        try expect(["expired", "boundary"], "Pending offline snooze immediately hides last available task")
        _ = try engine.undoSnooze(id: undo.id, now: now.addingTimeInterval(1))
        try expect(["ready", "expired", "boundary"], "Undo restores project without network")
        second.projectId = "moved"
        try expect(["moved", "expired", "boundary"], "Moving last task updates both project shortcuts")
        _ = insert("local-new", project: "created")
        try expect(["moved", "created", "expired", "boundary"], "Offline creation makes project available")
        try expect(["moved", "created", "expired", "boundary"], at: now.addingTimeInterval(59.99), "Sleeping project stays hidden before wake")
        try expect(["moved", "created", "expired", "boundary", "sleeping"], at: now.addingTimeInterval(60), "Project reappears exactly when task wakes")
        let persisted = engine.availableProjectIds(now: now)
        try context.save()
        let reopened = SyncEngine(api: APIClient(), modelContext: ModelContext(container))
        guard reopened.availableProjectIds(now: now) == persisted else { throw Failure(description: "Availability must survive context reload") }
        checks += 1
        print("Passed \(checks) project scope checks")
    }
}
