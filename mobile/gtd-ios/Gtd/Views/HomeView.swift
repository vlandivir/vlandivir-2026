import SwiftUI
import UIKit

struct HomeView: View {
    @ObservedObject var store: GtdStore
    @State private var showCreate = false
    @State private var editTask: GtdTaskDTO?
    @State private var attachmentTask: GtdTaskDTO?
    @State private var showProjects = false
    @State private var showArchive = false
    @State private var showSettings = false
    @State private var snoozeTask: GtdTaskDTO?
    @State private var commentDrafts: [String: String] = [:]
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                navigationActionBar
                Divider()
                // Refresh shortcuts as snoozed tasks wake, including while offline.
                TimelineView(.periodic(from: .now, by: 30)) { context in
                    scopeBar(now: context.date)
                }
                if let run = store.pomodoro.run, run.taskId != store.currentTask?.id {
                    pomodoroBanner(run)
                }
                Divider()
                taskCard
                if let undo = store.snoozeUndos.last {
                    SnoozeUndoBanner(undo: undo) {
                        store.undoSnooze(id: undo.id)
                    }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 8)
                }
                AudioMiniPlayer(task: store.currentTask)
                actionBar
            }
            .navigationTitle("GTD")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    VStack(spacing: 2) {
                        Text("GTD").font(.headline)
                        Label(store.syncLabel, systemImage: store.syncStatus.systemImage)
                            .labelStyle(.titleAndIcon)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                            .accessibilityIdentifier("sync-status")
                            .accessibilityHint(store.syncStatus.detail + " Open Settings for sync details.")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showSettings = true } label: {
                        Image(systemName: "gearshape")
                    }
                    .accessibilityLabel("Settings")
                }
            }
            .task { await store.bootstrap() }
            .task(id: store.pomodoro.run?.clientId) {
                guard let run = store.pomodoro.run else { return }
                let remaining = PomodoroClock.remaining(startedAt: run.startedAt)
                if remaining > 0 {
                    try? await Task.sleep(for: .seconds(remaining))
                }
                store.finishCompletedPomodoroIfNeeded()
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active {
                    store.finishCompletedPomodoroIfNeeded()
                    store.pomodoro.restoreLiveActivity(title: store.pomodoro.run?.title)
                    Task { await store.bootstrap() }
                }
            }
            .onChange(of: store.snoozeUndos.last?.id) { _, id in
                if id != nil {
                    UIAccessibility.post(notification: .announcement, argument: "Task snoozed. Undo is available.")
                }
            }
            .refreshable { await store.bootstrap() }
            .sheet(isPresented: $showCreate) {
                TaskEditorView(store: store, mode: .create)
            }
            .sheet(item: $editTask) { task in
                TaskEditorView(store: store, mode: .edit(task))
            }
            .sheet(item: $attachmentTask) { task in
                TaskEditorView(store: store, mode: .edit(task), attachmentsOnly: true)
            }
            .sheet(isPresented: $showProjects) {
                ProjectsView(store: store)
            }
            .sheet(isPresented: $showArchive) {
                ArchiveView(store: store)
            }
            .sheet(isPresented: $showSettings) {
                SettingsView(store: store)
            }
            .sheet(item: $snoozeTask) { task in
                SnoozeView(taskContent: task.content) { action in
                    store.snooze(action, task: task, undoDuration: UIAccessibility.isVoiceOverRunning ? 10 : 5)
                }
            }
            .alert(
                "Error",
                isPresented: Binding(
                    get: { store.errorMessage != nil },
                    set: { if !$0 { store.errorMessage = nil } }
                )
            ) {
                Button("OK", role: .cancel) { store.errorMessage = nil }
            } message: {
                Text(store.errorMessage ?? "")
            }
        }
    }

    private func pomodoroBanner(_ run: PomodoroRun) -> some View {
        TimelineView(.periodic(from: .now, by: 0.5)) { context in
            let remaining = PomodoroClock.remaining(startedAt: run.startedAt, now: context.date)
            Button {
                store.focusTimedTask()
            } label: {
                HStack(spacing: 10) {
                    TomatoMarkView(mark: PomodoroClock.sessionMark(
                        liveElapsed: PomodoroClock.elapsed(startedAt: run.startedAt, now: context.date)
                    ))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(run.title?.isEmpty == false ? run.title! : "Timed task")
                            .font(.subheadline.weight(.semibold))
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                        Text(PomodoroClock.label(seconds: remaining))
                            .font(.caption.monospacedDigit().weight(.semibold))
                            .foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .background(Color.accentColor.opacity(0.12))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Open timed task")
            .accessibilityIdentifier("pomodoro-task-banner")
        }
    }

    private func hideKeyboard() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    private func scopeBar(now: Date) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach([GtdScopeKind.all, .inbox, .today], id: \.self) { kind in
                    scopeChip(
                        kind.title,
                        selected: store.scope.kind == kind && kind != .project,
                        outlined: kind == .inbox && store.currentTask?.project == nil && store.currentTask != nil
                    ) {
                        Task { await store.setScope(kind) }
                    }
                }
                ForEach(store.scopeProjects(now: now)) { project in
                    scopeChip(
                        project.name,
                        selected: store.scope.kind == .project && store.scope.projectId == project.id,
                        outlined: store.currentTask?.project?.id == project.id
                    ) {
                        Task { await store.setScope(.project, projectId: project.id) }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
        }
    }

    private func scopeChip(
        _ title: String,
        selected: Bool,
        outlined: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(selected ? Color.accentColor : Color(.secondarySystemBackground))
                .foregroundStyle(selected ? Color.white : Color.primary)
                .clipShape(Capsule())
                .overlay {
                    Capsule()
                        .strokeBorder(outlined ? Color.accentColor : Color.clear, lineWidth: 2)
                }
        }
        .buttonStyle(.plain)
        .accessibilityHint(outlined ? "Project of the current task" : "")
        .accessibilityIdentifier(outlined ? "current-task-project" : "scope-\(title)")
    }

    private var taskCard: some View {
        Group {
            if store.isLoading && store.currentTask == nil {
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let task = store.currentTask {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        Text(task.content)
                            .font(.title2.weight(.semibold))
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if let due = task.dueDate {
                            Label(due.prefix(10), systemImage: "calendar")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                        TaskAttachmentsView(
                            attachments: task.attachments ?? [],
                            api: store.api
                        )
                        PomodoroView(task: task, pomodoro: store.pomodoro) {
                            store.finishPomodoro()
                        }
                        HStack(spacing: 12) {
                            Button { attachmentTask = task } label: {
                                Label("Attach", systemImage: "paperclip").frame(minHeight: 44)
                            }
                            .accessibilityIdentifier("task-attach")
                            Button { editTask = task } label: {
                                Label("Edit", systemImage: "pencil").frame(minHeight: 44)
                            }
                            .accessibilityIdentifier("task-edit")
                        }
                        .buttonStyle(.borderless)
                        .font(.subheadline.weight(.medium))
                        Divider()
                        TaskCommentsView(
                            taskId: task.id,
                            comments: task.comments ?? [],
                            draft: Binding(
                                get: { commentDrafts[task.id] ?? "" },
                                set: { commentDrafts[task.id] = $0 }
                            ),
                            onAdd: { store.addComment(task: task, text: $0) }
                        )
                    }
                    .padding(24)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                    .onTapGesture { hideKeyboard() }
                }
                .scrollDismissesKeyboard(.interactively)
            } else {
                ContentUnavailableView(
                    "Inbox zero",
                    systemImage: "checkmark.circle",
                    description: Text("No tasks in this scope. Add one with +.")
                )
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var navigationActionBar: some View {
        HStack(spacing: 12) {
            actionButton("New task", systemImage: "plus.circle", tint: .accentColor) {
                showCreate = true
            }
            actionButton("Projects", systemImage: "folder", tint: .accentColor) {
                showProjects = true
            }
            actionButton("Archive", systemImage: "archivebox", tint: .accentColor) {
                showArchive = true
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(.bar)
    }

    private var actionBar: some View {
        HStack(spacing: 12) {
            actionButton("Complete", systemImage: "checkmark.circle.fill", tint: .green) {
                Task { await store.perform(.complete) }
            }
            actionButton("Snooze", systemImage: "moon.zzz", tint: .orange) {
                snoozeTask = store.currentTask
            }
            actionButton("Rotate", systemImage: "arrow.2.squarepath", tint: .blue) {
                Task { await store.perform(.rotate) }
            }
            actionButton("Cancel", systemImage: "xmark.circle", tint: .red) {
                Task { await store.perform(.cancel) }
            }
        }
        .padding()
        .disabled(store.currentTask == nil)
        .background(.bar)
    }

    private func actionButton(
        _ title: String,
        systemImage: String,
        tint: Color,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            VStack(spacing: 4) {
                Image(systemName: systemImage)
                    .font(.title2)
                Text(title)
                    .font(.caption2)
            }
            .foregroundStyle(tint)
            .frame(maxWidth: .infinity)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

struct SnoozeUndoBanner: View {
    let undo: SnoozeUndo
    let onUndo: () -> Void
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.2)) { context in
            VStack(spacing: 10) {
                let layout = dynamicTypeSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12))
                    : AnyLayout(HStackLayout(alignment: .center, spacing: 12))
                layout {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(undo.taskContent)
                            .font(.subheadline.weight(.semibold))
                            .lineLimit(1)
                        Text("Snoozed until \(undo.snoozedUntil, format: .dateTime.month(.abbreviated).day().hour().minute())")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Button("Undo", action: onUndo)
                        .font(.subheadline.weight(.semibold))
                        .buttonStyle(.borderedProminent)
                        .frame(minHeight: 44)
                        .disabled(context.date >= undo.deadline)
                        .accessibilityLabel("Undo snooze")
                        .accessibilityIdentifier("snooze-undo")
                }
                ProgressView(
                    value: max(0, min(undo.deadline.timeIntervalSince(undo.createdAt), undo.deadline.timeIntervalSince(context.date))),
                    total: max(0.1, undo.deadline.timeIntervalSince(undo.createdAt))
                )
                .tint(.orange)
                .accessibilityHidden(true)
            }
            .padding(16)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18))
            .overlay {
                RoundedRectangle(cornerRadius: 18)
                    .strokeBorder(Color(.separator).opacity(0.3), lineWidth: 1)
            }
        }
        .accessibilityIdentifier("snooze-undo-banner")
    }
}
