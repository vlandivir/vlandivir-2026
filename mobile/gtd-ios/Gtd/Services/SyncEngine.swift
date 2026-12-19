import Foundation
import SwiftData

enum SyncStatus: Equatable {
    case idle
    case syncing
    case pending(Int)
    case offline(pending: Int)
    case error(String)

    var label: String {
        switch self {
        case .idle: return "All changes synced"
        case .syncing: return "Syncing…"
        case .pending(let count): return "Waiting to sync · \(count)"
        case .offline(let pending):
            return pending > 0 ? "Offline · \(pending) pending" : "Offline"
        case .error: return "Sync failed"
        }
    }

    var systemImage: String {
        switch self {
        case .idle: return "checkmark.icloud"
        case .syncing: return "arrow.triangle.2.circlepath"
        case .pending: return "clock.arrow.circlepath"
        case .offline: return "icloud.slash"
        case .error: return "exclamationmark.icloud"
        }
    }

    var detail: String {
        switch self {
        case .idle: return "Your changes are saved to your account and available on other devices."
        case .syncing: return "Sending changes and checking for updates."
        case .pending: return "Changes are saved on this iPhone and waiting to sync, including actions you can still undo."
        case .offline: return "Showing saved tasks. Changes stay on this iPhone until a successful sync."
        case .error(let message): return message
        }
    }
}

@MainActor
final class SyncEngine: ObservableObject {
    @Published private(set) var status: SyncStatus = .syncing
    @Published private(set) var pendingCount = 0

    private let api: APIClient
    private let modelContext: ModelContext
    private var isRunning = false
    private var syncRequested = false
    private var createdTaskIds: [String: String] = [:]

    func serverTaskId(for id: String) -> String? {
        id.hasPrefix("local-") ? createdTaskIds[id] : id
    }

    init(api: APIClient, modelContext: ModelContext) {
        self.api = api
        self.modelContext = modelContext
        refreshPendingCount()
    }

    func refreshPendingCount() {
        let descriptor = FetchDescriptor<PendingMutation>(
            sortBy: [SortDescriptor(\.createdAt)]
        )
        pendingCount = (try? modelContext.fetch(descriptor))?.count ?? 0
        switch status {
        case .idle, .pending:
            status = pendingCount > 0 ? .pending(pendingCount) : .idle
        case .offline:
            status = .offline(pending: pendingCount)
        default: break
        }
    }

    func enqueue(_ kind: MutationKind, payload: some Encodable) throws {
        let data = try JSONEncoder().encode(payload)
        modelContext.insert(PendingMutation(kind: kind, payloadJSON: data))
        try modelContext.save()
        refreshPendingCount()
    }

    func stageComment(task: GtdTaskDTO, text: String, now: Date = .now) throws {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, text.utf16.count <= 10_000, !text.contains("\0") else {
            throw APIError.http(400, "A comment must contain 1–10,000 characters.")
        }
        let payload = AddCommentPayload(taskId: task.id, clientId: UUID().uuidString.lowercased(), text: trimmed, createdAt: ISO8601.format(now))
        let taskId = task.id
        let descriptor = FetchDescriptor<LocalTask>(predicate: #Predicate { $0.id == taskId })
        do {
            let existing = try modelContext.fetch(descriptor).first
            let local = existing ?? LocalTask.fromDTO(task)
            if existing == nil { modelContext.insert(local) }
            local.comments.append(payload.localComment)
            modelContext.insert(PendingMutation(kind: .addComment, payloadJSON: try JSONEncoder().encode(payload), createdAt: now))
            try modelContext.save()
        } catch {
            modelContext.rollback()
            throw error
        }
        refreshPendingCount()
    }

    func recordFailure(_ error: Error) {
        refreshPendingCount()
        if let apiError = error as? APIError, case .transport = apiError {
            status = .offline(pending: pendingCount)
        } else {
            status = .error(error.localizedDescription)
        }
    }

    func syncNow() async {
        guard !isRunning else {
            syncRequested = true
            return
        }
        isRunning = true
        defer { isRunning = false }

        repeat {
            syncRequested = false
            status = .syncing
            do {
                try await pushOutbox()
                try await pullRemote()
                refreshPendingCount()
                status = pendingCount > 0 ? .pending(pendingCount) : .idle
            } catch {
                recordFailure(error)
            }
        } while syncRequested
    }

    // The existing outbox JSON stores the undo window, so no schema migration is needed.
    @discardableResult
    func stageSnooze(task: GtdTaskDTO, action: GtdAction, duration: TimeInterval = 5, now: Date = .now) throws -> SnoozeUndo {
        if let existing = pendingSnoozes().first(where: { $0.taskId == task.id }) {
            return existing
        }
        guard let until = action.snoozeDate(from: now) else {
            throw APIError.http(0, "Invalid snooze interval")
        }
        let taskId = task.id
        let descriptor = FetchDescriptor<LocalTask>(predicate: #Predicate { $0.id == taskId })
        let existing = try modelContext.fetch(descriptor).first
        let local = existing ?? LocalTask.fromDTO(task)
        let undo = SnoozeUndo(
            id: UUID().uuidString,
            taskId: task.id,
            taskContent: task.content,
            snoozedUntil: until,
            previousSnoozedUntil: local.snoozedUntil,
            createdAt: now,
            deadline: now.addingTimeInterval(duration)
        )
        do {
            if existing == nil { modelContext.insert(local) }
            let payload = ActPayload(taskId: task.id, action: action.rawValue, undo: undo)
            modelContext.insert(PendingMutation(id: undo.id, kind: .act, payloadJSON: try JSONEncoder().encode(payload), createdAt: now))
            local.snoozedUntil = until
            local.updatedAt = now
            try modelContext.save()
        } catch {
            modelContext.rollback()
            throw error
        }
        refreshPendingCount()
        return undo
    }

    @discardableResult
    func undoSnooze(id: String, now: Date = .now) throws -> Bool {
        let mutationId = id
        let descriptor = FetchDescriptor<PendingMutation>(predicate: #Predicate { $0.id == mutationId })
        guard let mutation = try modelContext.fetch(descriptor).first,
              let undo = mutation.snoozeUndo, now < undo.deadline else { return false }
        let taskId = undo.taskId
        let taskDescriptor = FetchDescriptor<LocalTask>(predicate: #Predicate { $0.id == taskId })
        do {
            if let task = try modelContext.fetch(taskDescriptor).first {
                task.snoozedUntil = undo.previousSnoozedUntil
                task.updatedAt = now
            }
            modelContext.delete(mutation)
            try modelContext.save()
        } catch {
            modelContext.rollback()
            throw error
        }
        refreshPendingCount()
        return true
    }

    func pendingSnoozes() -> [SnoozeUndo] {
        let descriptor = FetchDescriptor<PendingMutation>(sortBy: [SortDescriptor(\.createdAt)])
        return ((try? modelContext.fetch(descriptor)) ?? []).compactMap(\.snoozeUndo)
    }

    /// Restoration is online-only and serialized with the normal outbox/pull cycle.
    /// Never let a pending cancel replay after a successful restore.
    func restoreTask(_ task: GtdTaskDTO) async throws -> GtdTaskDTO {
        guard !isRunning else { throw APIError.http(409, "Sync in progress. Try again in a moment.") }
        guard let version = task.updatedAt else { throw APIError.http(409, "Refresh the archive before restoring this task.") }
        isRunning = true
        status = .syncing
        defer {
            isRunning = false
            refreshPendingCount()
            if syncRequested {
                syncRequested = false
                Task { await self.syncNow() }
            }
        }
        do {
            try await pushOutbox()
            guard pendingCount == 0 else { throw APIError.http(409, "Wait for pending changes to sync, then refresh the archive.") }
            let restored = try await api.restoreTask(id: task.id, updatedAt: version)
            upsertTask(restored)
            try modelContext.save()
            status = .idle
            return restored
        } catch {
            recordFailure(error)
            throw error
        }
    }

    // MARK: - Push

    private func pushOutbox() async throws {
        let descriptor = FetchDescriptor<PendingMutation>(
            sortBy: [SortDescriptor(\.createdAt)]
        )
        let mutationIds = try modelContext.fetch(descriptor).map(\.id)
        for mutationId in mutationIds {
            // Undo can delete a deferred action while an earlier request is awaiting a response.
            let id = mutationId
            let live = FetchDescriptor<PendingMutation>(predicate: #Predicate { $0.id == id })
            guard let mutation = try modelContext.fetch(live).first else { continue }
            guard mutation.isReadyToSend(at: .now) else { continue }
            do {
                try await applyRemote(mutation)
                modelContext.delete(mutation)
                try modelContext.save()
            } catch let error as APIError {
                if case .unauthorized = error { throw error }
                if case .transport = error { throw error }
                // Server rejected (conflict / validation) — drop and refresh
                mutation.retries += 1
                mutation.lastError = error.localizedDescription
                // Never discard a user's note after repeated server errors.
                if mutation.kind == .addComment || mutation.kind == .pomodoro {
                    try modelContext.save()
                    throw error
                }
                if mutation.retries >= 3 {
                    modelContext.delete(mutation)
                }
                try modelContext.save()
            }
        }
        refreshPendingCount()
    }

    private func applyRemote(_ mutation: PendingMutation) async throws {
        let decoder = JSONDecoder()
        switch mutation.kind {
        case .pomodoro:
            let payload = try decoder.decode(PomodoroPayload.self, from: mutation.payloadJSON)
            let task = try await api.recordPomodoro(
                taskId: payload.taskId,
                clientId: payload.clientId,
                outcome: payload.outcome,
                elapsedSeconds: payload.elapsedSeconds
            )
            upsertTask(task, excludingMutationId: mutation.id)
        case .addComment:
            let payload = try decoder.decode(AddCommentPayload.self, from: mutation.payloadJSON)
            let comment = try await api.addComment(taskId: payload.taskId, text: payload.text, clientId: payload.clientId)
            guard comment.taskId == payload.taskId, comment.clientId == payload.clientId else {
                throw APIError.http(502, "Unexpected comment response. The note is kept on this iPhone.")
            }
            let taskId = payload.taskId
            let descriptor = FetchDescriptor<LocalTask>(predicate: #Predicate { $0.id == taskId })
            if let local = try modelContext.fetch(descriptor).first {
                local.comments.removeAll { $0.clientId == comment.clientId }
                local.comments.append(comment)
            }
        case .createTask:
            let payload = try decoder.decode(CreateTaskPayload.self, from: mutation.payloadJSON)
            let task = try await api.createTask(
                content: payload.content,
                projectId: payload.projectId,
                dueDate: payload.dueDate,
                context: payload.context,
                contextName: payload.contextName
            )
            if let localId = payload.localId {
                try remapPendingTaskId(from: localId, to: task.id)
                deleteTask(id: localId)
                createdTaskIds[localId] = task.id
            }
            upsertTask(task)
        case .patchTask:
            let payload = try decoder.decode(PatchTaskPayload.self, from: mutation.payloadJSON)
            let task = try await api.updateTask(
                id: payload.id,
                content: payload.content,
                projectId: payload.projectId,
                dueDate: payload.dueDate
            )
            upsertTask(task)
        case .act:
            let payload = try decoder.decode(ActPayload.self, from: mutation.payloadJSON)
            guard let action = GtdAction(rawValue: payload.action) else { return }
            let task = try await api.act(taskId: payload.taskId, action: action)
            upsertTask(task, excludingMutationId: mutation.id)
        case .createProject:
            let payload = try decoder.decode(CreateProjectPayload.self, from: mutation.payloadJSON)
            let project = try await api.createProject(name: payload.name)
            upsertProject(project)
            if let localId = payload.localId {
                deleteProject(id: localId)
            }
        case .updateProject:
            let payload = try decoder.decode(UpdateProjectPayload.self, from: mutation.payloadJSON)
            let project = try await api.updateProject(
                id: payload.id,
                name: payload.name,
                archived: payload.archived
            )
            upsertProject(project)
        }
        try modelContext.save()
    }

    // MARK: - Pull

    private func remapPendingTaskId(from localId: String, to serverId: String) throws {
        for mutation in try modelContext.fetch(FetchDescriptor<PendingMutation>()) {
            switch mutation.kind {
            case .addComment:
                guard var payload = try? JSONDecoder().decode(AddCommentPayload.self, from: mutation.payloadJSON),
                      payload.taskId == localId else { continue }
                payload.taskId = serverId
                mutation.payloadJSON = try JSONEncoder().encode(payload)
            case .pomodoro:
                guard var payload = try? JSONDecoder().decode(PomodoroPayload.self, from: mutation.payloadJSON),
                      payload.taskId == localId else { continue }
                payload.taskId = serverId
                mutation.payloadJSON = try JSONEncoder().encode(payload)
            case .act:
                guard var payload = try? JSONDecoder().decode(ActPayload.self, from: mutation.payloadJSON),
                      payload.taskId == localId else { continue }
                payload.taskId = serverId
                payload.undo?.taskId = serverId
                mutation.payloadJSON = try JSONEncoder().encode(payload)
            case .patchTask:
                guard var payload = try? JSONDecoder().decode(PatchTaskPayload.self, from: mutation.payloadJSON),
                      payload.id == localId else { continue }
                payload.id = serverId
                mutation.payloadJSON = try JSONEncoder().encode(payload)
            default: break
            }
        }
    }

    private func pullRemote() async throws {
        let meta = try metaRow()
        if !meta.seeded {
            try await seedAllActive()
            meta.seeded = true
            meta.lastTaskSyncAt = .now
            meta.lastProjectSyncAt = .now
            try modelContext.save()
            return
        }

        let sinceTasks = meta.lastTaskSyncAt.map(ISO8601.format)
        let sinceProjects = meta.lastProjectSyncAt.map(ISO8601.format)

        var cursor: String?
        var latestTask: Date = meta.lastTaskSyncAt ?? .distantPast
        repeat {
            let page = try await api.listTasks(
                status: "ALL",
                updatedSince: sinceTasks,
                cursor: cursor,
                limit: 100
            )
            for dto in page.tasks {
                upsertTask(dto)
                if let updated = ISO8601.parse(dto.updatedAt), updated > latestTask {
                    latestTask = updated
                }
            }
            cursor = page.nextCursor
        } while cursor != nil

        let projects = try await api.listProjects(updatedSince: sinceProjects)
        var latestProject: Date = meta.lastProjectSyncAt ?? .distantPast
        for dto in projects.projects {
            upsertProject(dto)
            if let updated = ISO8601.parse(dto.updatedAt), updated > latestProject {
                latestProject = updated
            }
        }

        meta.lastTaskSyncAt = latestTask
        meta.lastProjectSyncAt = latestProject
        try modelContext.save()
    }

    private func seedAllActive() async throws {
        var cursor: String?
        repeat {
            let page = try await api.listTasks(status: "ACTIVE", cursor: cursor, limit: 100)
            for dto in page.tasks {
                upsertTask(dto)
            }
            cursor = page.nextCursor
        } while cursor != nil

        let projects = try await api.listProjects()
        for dto in projects.projects {
            upsertProject(dto)
        }
    }

    // MARK: - Local helpers

    func upsertTask(_ dto: GtdTaskDTO, excludingMutationId: String? = nil) {
        let id = dto.id
        let descriptor = FetchDescriptor<LocalTask>(
            predicate: #Predicate { $0.id == id }
        )
        let local: LocalTask
        if let existing = try? modelContext.fetch(descriptor).first {
            // Server is source of truth after pull / successful mutation.
            let keepPomodoro = ((try? modelContext.fetch(FetchDescriptor<PendingMutation>())) ?? []).contains { mutation in
                guard mutation.kind == .pomodoro, mutation.id != excludingMutationId,
                      let payload = try? JSONDecoder().decode(PomodoroPayload.self, from: mutation.payloadJSON)
                else { return false }
                return payload.taskId == dto.id
            }
            let completed = existing.pomodoroCompletedCount
            let incomplete = existing.pomodoroIncompleteSeconds
            existing.apply(dto)
            if keepPomodoro {
                existing.pomodoroCompletedCount = completed
                existing.pomodoroIncompleteSeconds = incomplete
            }
            local = existing
        } else {
            local = LocalTask.fromDTO(dto)
            modelContext.insert(local)
        }
        // A refresh during the undo window must not bring the task back prematurely.
        // Keep the overlay while offline too, until this outbox action is actually sent.
        if local.status == "ACTIVE",
           let pending = pendingSnoozes().last(where: { $0.taskId == dto.id && $0.id != excludingMutationId }) {
            local.snoozedUntil = pending.snoozedUntil
        }
        // Pulls and other mutation responses must preserve notes still in the outbox.
        let queued = (try? modelContext.fetch(FetchDescriptor<PendingMutation>(sortBy: [SortDescriptor(\.createdAt)]))) ?? []
        for mutation in queued where mutation.kind == .addComment && mutation.id != excludingMutationId {
            guard let payload = try? JSONDecoder().decode(AddCommentPayload.self, from: mutation.payloadJSON),
                  payload.taskId == dto.id,
                  !local.comments.contains(where: { $0.clientId == payload.clientId }) else { continue }
            local.comments.append(payload.localComment)
        }
        if let project = dto.project {
            upsertProject(project)
        }
    }

    func upsertProject(_ dto: GtdProjectDTO) {
        let id = dto.id
        let descriptor = FetchDescriptor<LocalProject>(
            predicate: #Predicate { $0.id == id }
        )
        if let existing = try? modelContext.fetch(descriptor).first {
            existing.apply(dto)
        } else {
            modelContext.insert(LocalProject.fromDTO(dto))
        }
    }

    func deleteTask(id: String) {
        let descriptor = FetchDescriptor<LocalTask>(
            predicate: #Predicate { $0.id == id }
        )
        if let existing = try? modelContext.fetch(descriptor).first {
            modelContext.delete(existing)
        }
    }

    func deleteProject(id: String) {
        let descriptor = FetchDescriptor<LocalProject>(
            predicate: #Predicate { $0.id == id }
        )
        if let existing = try? modelContext.fetch(descriptor).first {
            modelContext.delete(existing)
        }
    }

    private func metaRow() throws -> SyncMeta {
        let descriptor = FetchDescriptor<SyncMeta>(
            predicate: #Predicate { $0.id == "default" }
        )
        if let existing = try modelContext.fetch(descriptor).first {
            return existing
        }
        let meta = SyncMeta()
        modelContext.insert(meta)
        try modelContext.save()
        return meta
    }

    // MARK: - Queue selection (mirrors server)

    func currentTask(scope: GtdScope, now: Date = .now) -> LocalTask? {
        let descriptor = FetchDescriptor<LocalTask>(
            predicate: #Predicate { $0.status == "ACTIVE" }
        )
        guard let tasks = try? modelContext.fetch(descriptor) else { return nil }

        let filtered = tasks.filter { task in
            if let snoozed = task.snoozedUntil, snoozed > now { return false }
            switch scope.kind {
            case .all:
                return true
            case .inbox:
                return task.projectId == nil
            case .project:
                return task.projectId == scope.projectId
            case .today:
                guard let due = task.dueDate else { return false }
                let tomorrow = Calendar.current.startOfDay(for: now).addingTimeInterval(86_400)
                return due < tomorrow
            }
        }

        return filtered.sorted { lhs, rhs in
            if scope.kind == .today {
                let ld = lhs.dueDate ?? .distantFuture
                let rd = rhs.dueDate ?? .distantFuture
                if ld != rd { return ld < rd }
            }
            let lo = Int64(lhs.orderKey) ?? 0
            let ro = Int64(rhs.orderKey) ?? 0
            if lo != ro { return lo < ro }
            return lhs.id < rhs.id
        }.first
    }

    /// Project shortcuts use the whole available queue, independently of the selected scope.
    func availableProjectIds(now: Date = .now) -> Set<String> {
        let descriptor = FetchDescriptor<LocalTask>(
            predicate: #Predicate { $0.status == "ACTIVE" }
        )
        let tasks = (try? modelContext.fetch(descriptor)) ?? []
        return Set(tasks.compactMap { task in
            guard task.snoozedUntil.map({ $0 <= now }) ?? true else { return nil }
            return task.projectId
        })
    }

    func activeProjects() -> [LocalProject] {
        let descriptor = FetchDescriptor<LocalProject>(
            sortBy: [SortDescriptor(\.name)]
        )
        let all = (try? modelContext.fetch(descriptor)) ?? []
        return all.filter { !$0.isArchived }
    }

    func allProjects() -> [LocalProject] {
        let descriptor = FetchDescriptor<LocalProject>(
            sortBy: [SortDescriptor(\.name)]
        )
        return (try? modelContext.fetch(descriptor)) ?? []
    }
}

// MARK: - Outbox payloads

struct AddCommentPayload: Codable {
    var taskId: String
    var clientId: String
    var text: String
    var createdAt: String

    var localComment: GtdCommentDTO {
        GtdCommentDTO(id: "local-comment-\(clientId)", taskId: taskId, clientId: clientId, text: text, createdAt: createdAt)
    }
}

struct CreateTaskPayload: Codable {
    var localId: String?
    var content: String
    var projectId: String?
    var dueDate: String?
    var context: String?
    var contextName: String?
}

struct PatchTaskPayload: Codable {
    var id: String
    var content: String?
    /// Nested optional: omit / set / clear
    var projectId: String??
    var dueDate: String??

    enum CodingKeys: String, CodingKey {
        case id, content, projectId, dueDate
    }

    init(id: String, content: String?, projectId: String??, dueDate: String??) {
        self.id = id
        self.content = content
        self.projectId = projectId
        self.dueDate = dueDate
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        content = try c.decodeIfPresent(String.self, forKey: .content)
        if c.contains(.projectId) {
            projectId = try c.decodeIfPresent(String.self, forKey: .projectId)
        } else {
            projectId = nil
        }
        if c.contains(.dueDate) {
            dueDate = try c.decodeIfPresent(String.self, forKey: .dueDate)
        } else {
            dueDate = nil
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encodeIfPresent(content, forKey: .content)
        if let projectId {
            try c.encode(projectId, forKey: .projectId)
        }
        if let dueDate {
            try c.encode(dueDate, forKey: .dueDate)
        }
    }
}

struct ActPayload: Codable {
    var taskId: String
    var action: String
    var undo: SnoozeUndo? = nil
}

struct SnoozeUndo: Codable, Identifiable {
    var id: String
    var taskId: String
    var taskContent: String
    var snoozedUntil: Date
    var previousSnoozedUntil: Date?
    var createdAt: Date
    var deadline: Date
}

extension PendingMutation {
    var snoozeUndo: SnoozeUndo? {
        guard kind == .act else { return nil }
        return (try? JSONDecoder().decode(ActPayload.self, from: payloadJSON))?.undo
    }

    func isReadyToSend(at now: Date) -> Bool {
        guard let undo = snoozeUndo else { return true }
        return now >= undo.deadline
    }
}

struct CreateProjectPayload: Codable {
    var localId: String?
    var name: String
}

struct UpdateProjectPayload: Codable {
    var id: String
    var name: String?
    var archived: Bool?
}
