import Foundation
import Combine
import SwiftData
import SwiftUI

@MainActor
final class GtdStore: ObservableObject {
    @Published var scope: GtdScope = .all
    @Published var currentTask: GtdTaskDTO?
    @Published var focusedTaskId: String?
    @Published var projects: [GtdProjectDTO] = []
    @Published var counts = BootstrapResponse.Counts(available: 0, active: 0)
    @Published var identity: GtdIdentityDTO?
    @Published var isLoading = false
    @Published var errorMessage: String?
    @Published var archiveTasks: [GtdTaskDTO] = []
    @Published private(set) var archiveNextCursor: String?
    @Published private(set) var isLoadingArchive = false
    @Published private(set) var snoozeUndos: [SnoozeUndo] = []

    let auth: AuthService
    let api: APIClient
    let pomodoro = PomodoroController()
    private(set) var sync: SyncEngine?
    private var pomodoroObservation: AnyCancellable?
    private var syncObservation: AnyCancellable?
    private var modelContext: ModelContext?
    private var snoozeCommitTask: Task<Void, Never>?

    init(auth: AuthService, api: APIClient = APIClient()) {
        self.auth = auth
        self.api = api
        pomodoroObservation = pomodoro.objectWillChange.sink { [weak self] _ in
            self?.objectWillChange.send()
        }
    }

    func attach(modelContext: ModelContext) {
        self.modelContext = modelContext
        self.sync = SyncEngine(api: api, modelContext: modelContext)
        // ObservableObject does not forward changes from nested objects itself.
        syncObservation = sync?.objectWillChange.sink { [weak self] _ in
            self?.objectWillChange.send()
        }
        refreshSnoozeUndos()
    }

    var syncLabel: String {
        syncStatus.label
    }

    var syncStatus: SyncStatus { sync?.status ?? .syncing }

    var pendingCount: Int {
        sync?.pendingCount ?? 0
    }

    func bootstrap() async {
        guard auth.isSignedIn else { return }
        isLoading = true
        errorMessage = nil
        defer {
            isLoading = false
            refreshSnoozeUndos()
        }

        if let sync {
            await sync.syncNow()
            refreshFromLocal()
        }

        do {
            let response = try await api.bootstrap(scope: scope)
            identity = response.identity
            projects = response.projects
            currentTask = response.currentTask
            counts = response.counts
            if let sync {
                for project in response.projects {
                    sync.upsertProject(project)
                }
                if let task = response.currentTask {
                    sync.upsertTask(task)
                }
                try? modelContext?.save()
                if sync.pendingCount > 0 {
                    refreshFromLocal()
                } else {
                    applyFocusedTask()
                }
            } else {
                applyFocusedTask()
            }
        } catch let error as APIError {
            sync?.recordFailure(error)
            if case .unauthorized = error {
                auth.signOut()
                errorMessage = error.localizedDescription
                return
            }
            if case .transport = error {
                refreshFromLocal()
                return
            }
            errorMessage = error.localizedDescription
            refreshFromLocal()
        } catch {
            sync?.recordFailure(error)
            errorMessage = error.localizedDescription
            refreshFromLocal()
        }
    }

    func refreshFromLocal() {
        guard let sync else { return }
        projects = sync.allProjects().map {
            GtdProjectDTO(
                id: $0.id,
                workspaceId: nil,
                name: $0.name,
                archivedAt: $0.archivedAt.map(ISO8601.format),
                archived: $0.isArchived,
                createdAt: ISO8601.format($0.createdAt),
                updatedAt: ISO8601.format($0.updatedAt)
            )
        }
        if scope.kind == .project, !scopeProjects().contains(where: { $0.id == scope.projectId }) {
            scope = .all
        }
        if let local = sync.currentTask(scope: scope) {
            let project = local.projectId.flatMap { id in
                sync.allProjects().first { $0.id == id }
            }
            currentTask = local.asDTO(project: project)
        } else {
            currentTask = nil
        }
        let active = (try? modelContext?.fetch(
            FetchDescriptor<LocalTask>(predicate: #Predicate { $0.status == "ACTIVE" })
        )) ?? []
        let available = active.filter { task in
            if let snoozed = task.snoozedUntil, snoozed > Date() { return false }
            return true
        }
        counts = .init(available: available.count, active: active.count)
        applyFocusedTask()
    }

    func focusTimedTask() {
        guard let taskId = pomodoro.run?.taskId else { return }
        focusedTaskId = taskId
        refreshFromLocal()
        if currentTask?.id != taskId {
            Task { await bootstrap() }
        }
    }

    func finishCompletedPomodoroIfNeeded(now: Date = .now) {
        guard let run = pomodoro.run,
              PomodoroClock.remaining(startedAt: run.startedAt, now: now) == 0
        else { return }
        finishPomodoro(now: now)
    }

    private func applyFocusedTask() {
        guard let focusedTaskId else { return }
        if let task = activeTaskDTO(id: focusedTaskId) {
            currentTask = task
        } else {
            self.focusedTaskId = nil
        }
    }

    private func activeTaskDTO(id: String) -> GtdTaskDTO? {
        let taskId = id
        let descriptor = FetchDescriptor<LocalTask>(predicate: #Predicate { $0.id == taskId })
        guard let local = try? modelContext?.fetch(descriptor).first, local.status == "ACTIVE" else {
            return nil
        }
        let project = local.projectId.flatMap { projectId in
            sync?.allProjects().first { $0.id == projectId }
        }
        return local.asDTO(project: project)
    }

    func scopeProjects(now: Date = .now) -> [GtdProjectDTO] {
        let availableIds = sync?.availableProjectIds(now: now) ?? []
        return projects.filter {
            !($0.archived ?? false) && $0.archivedAt == nil && availableIds.contains($0.id)
        }
    }

    func setScope(_ kind: GtdScopeKind, projectId: String? = nil) async {
        focusedTaskId = nil
        scope = GtdScope(kind: kind, projectId: projectId)
        await bootstrap()
    }

    func finishPomodoro(now: Date = .now) {
        guard let record = pomodoro.finish(now: now) else { return }
        if record.outcome == "completed" {
            PomodoroSound.playCompleted()
        }
        recordPomodoro(record)
    }

    private func finishPomodoroIfActing(on taskId: String?) {
        guard let taskId, pomodoro.run?.taskId == taskId else { return }
        finishPomodoro()
    }

    func recordPomodoro(_ record: (taskId: String, clientId: String, outcome: String, elapsedSeconds: Int)) {
        guard let sync, let modelContext else { return }
        let taskId = record.taskId
        let descriptor = FetchDescriptor<LocalTask>(predicate: #Predicate { $0.id == taskId })
        do {
            if let local = try modelContext.fetch(descriptor).first {
                if record.outcome == "completed" {
                    local.pomodoroCompletedCount += 1
                } else {
                    local.pomodoroIncompleteSeconds += record.elapsedSeconds
                }
            }
            try sync.enqueue(
                .pomodoro,
                payload: PomodoroPayload(
                    taskId: record.taskId,
                    clientId: record.clientId,
                    outcome: record.outcome,
                    elapsedSeconds: record.elapsedSeconds
                )
            )
            refreshFromLocal()
            Task {
                await sync.syncNow()
                await bootstrap()
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func perform(_ action: GtdAction, taskId: String? = nil) async {
        let taskId = taskId ?? currentTask?.id
        finishPomodoroIfActing(on: taskId)
        guard let taskId else { return }
        applyOptimisticAction(taskId: taskId, action: action)
        refreshFromLocal()

        do {
            try sync?.enqueue(.act, payload: ActPayload(taskId: taskId, action: action.rawValue))
            await sync?.syncNow()
            await bootstrap()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func snooze(_ action: GtdAction, task: GtdTaskDTO, undoDuration: TimeInterval = 5) {
        finishPomodoroIfActing(on: task.id)
        guard let sync else { return }
        do {
            try sync.stageSnooze(task: task, action: action, duration: undoDuration)
            refreshFromLocal()
            refreshSnoozeUndos()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func undoSnooze(id: String) {
        do {
            try sync?.undoSnooze(id: id)
            refreshFromLocal()
            refreshSnoozeUndos()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func refreshSnoozeUndos() {
        snoozeCommitTask?.cancel()
        snoozeCommitTask = nil
        let now = Date()
        snoozeUndos = (sync?.pendingSnoozes() ?? []).filter { $0.deadline > now }
        guard let deadline = snoozeUndos.map(\.deadline).min() else { return }
        let delay = max(0, deadline.timeIntervalSince(now))
        snoozeCommitTask = Task { [weak self] in
            do {
                try await Task.sleep(for: .seconds(delay))
            } catch { return }
            guard let self, !Task.isCancelled else { return }
            self.snoozeCommitTask = nil
            self.snoozeUndos = self.snoozeUndos.filter { $0.deadline > Date() }
            await self.bootstrap()
        }
    }

    @discardableResult
    func createTask(content: String, projectId: String?, dueDate: String?, context: String? = nil) async -> String? {
        guard let modelContext, let sync else {
            errorMessage = "Couldn't save the task on this device."
            return nil
        }
        let localId = "local-\(UUID().uuidString)"
        let local = LocalTask(
            id: localId,
            projectId: projectId,
            content: content,
            orderKey: "0",
            dueDate: ISO8601.parse(dueDate)
        )
        modelContext.insert(local)
        refreshFromLocal()

        do {
            try sync.enqueue(
                .createTask,
                payload: CreateTaskPayload(
                    localId: localId,
                    content: content,
                    projectId: projectId,
                    dueDate: dueDate,
                    context: context,
                    contextName: context == nil ? nil : "image-context.md"
                )
            )
            await sync.syncNow()
            await bootstrap()
            return localId
        } catch {
            errorMessage = error.localizedDescription
            return nil
        }
    }

    @discardableResult
    func addComment(task: GtdTaskDTO, text: String) -> Bool {
        guard let sync else {
            errorMessage = "Couldn't save the comment on this device."
            return false
        }
        do {
            try sync.stageComment(task: task, text: text)
            refreshFromLocal()
            Task {
                await sync.syncNow()
                await bootstrap()
            }
            return true
        } catch {
            errorMessage = error.localizedDescription
            return false
        }
    }

    func attachmentTaskId(for reference: String) async -> String? {
        if let id = sync?.serverTaskId(for: reference) { return id }
        await sync?.syncNow()
        return sync?.serverTaskId(for: reference)
    }

    @discardableResult
    func updateTask(id: String, content: String, projectId: String?, dueDate: String?) async -> Bool {
        if let sync {
            let taskId = id
            let descriptor = FetchDescriptor<LocalTask>(predicate: #Predicate { $0.id == taskId })
            if let existing = try? modelContext?.fetch(descriptor).first {
                existing.content = content
                existing.projectId = projectId
                existing.dueDate = ISO8601.parse(dueDate)
                existing.updatedAt = .now
                try? modelContext?.save()
            }
            refreshFromLocal()
            do {
                try sync.enqueue(
                    .patchTask,
                    payload: PatchTaskPayload(
                        id: id,
                        content: content,
                        projectId: .some(projectId),
                        dueDate: .some(dueDate)
                    )
                )
                await sync.syncNow()
                await bootstrap()
                return true
            } catch {
                errorMessage = error.localizedDescription
                return false
            }
        }
        errorMessage = "Couldn't save the task on this device."
        return false
    }

    func createProject(name: String) async {
        do {
            try sync?.enqueue(
                .createProject,
                payload: CreateProjectPayload(name: name)
            )
            await sync?.syncNow()
            await bootstrap()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func setProjectArchived(id: String, archived: Bool) async {
        do {
            try sync?.enqueue(
                .updateProject,
                payload: UpdateProjectPayload(id: id, name: nil, archived: archived)
            )
            await sync?.syncNow()
            await bootstrap()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func loadArchive(more: Bool = false) async {
        guard !isLoadingArchive else { return }
        let cursor = more ? archiveNextCursor : nil
        if more && cursor == nil { return }
        isLoadingArchive = true
        defer { isLoadingArchive = false }
        do {
            let response = try await api.archive(cursor: cursor)
            archiveTasks = more ? archiveTasks + response.tasks.filter { task in !archiveTasks.contains(where: { $0.id == task.id }) } : response.tasks
            archiveNextCursor = response.nextCursor
        } catch {
            if more { errorMessage = error.localizedDescription; return }
            archiveNextCursor = nil
            // Fall back to local completed/canceled
            let descriptor = FetchDescriptor<LocalTask>(
                sortBy: [SortDescriptor(\.updatedAt, order: .reverse)]
            )
            let all = (try? modelContext?.fetch(descriptor)) ?? []
            archiveTasks = all
                .filter { $0.status == "COMPLETED" || $0.status == "CANCELED" }
                .prefix(50)
                .map { $0.asDTO() }
            if archiveTasks.isEmpty {
                errorMessage = error.localizedDescription
            }
        }
    }

    func restoreTask(_ task: GtdTaskDTO) async throws {
        guard let sync else { throw APIError.http(409, "Sync is not ready. Please reopen the app.") }
        _ = try await sync.restoreTask(task)
        archiveTasks.removeAll { $0.id == task.id }
        archiveNextCursor = nil
        scope = .all
        refreshFromLocal()
        await loadArchive()
    }

    private func applyOptimisticAction(taskId: String, action: GtdAction) {
        let id = taskId
        let descriptor = FetchDescriptor<LocalTask>(predicate: #Predicate { $0.id == id })
        guard let task = try? modelContext?.fetch(descriptor).first else { return }
        switch action {
        case .complete:
            task.status = "COMPLETED"
            task.completedAt = .now
            task.updatedAt = .now
        case .cancel:
            task.status = "CANCELED"
            task.canceledAt = .now
            task.updatedAt = .now
        case .rotate:
            // Push to back with a high order key string (lexicographic approx)
            if let maxKey = ((try? modelContext?.fetch(
                FetchDescriptor<LocalTask>(predicate: #Predicate { $0.status == "ACTIVE" })
            )) ?? []).compactMap({ Int64($0.orderKey) }).max() {
                task.orderKey = String(maxKey + 1)
            }
            task.updatedAt = .now
        default:
            task.snoozedUntil = action.snoozeDate(from: .now)
            task.updatedAt = .now
        }
        try? modelContext?.save()
    }
}
