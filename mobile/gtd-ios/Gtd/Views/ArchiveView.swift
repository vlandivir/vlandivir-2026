import SwiftUI

struct ArchiveView: View {
    @ObservedObject var store: GtdStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                ForEach(store.archiveTasks) { task in
                    NavigationLink {
                        ArchiveTaskDetailView(store: store, task: task)
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(task.content)
                                .lineLimit(3)
                            HStack {
                                Text(statusLabel(task.status))
                                    .font(.caption.weight(.semibold))
                                if let updated = task.updatedAt {
                                    Text(updated.prefix(16))
                                        .font(.caption2)
                                        .foregroundStyle(.secondary)
                                }
                            }
                        }
                        .padding(.vertical, 4)
                    }
                }
                if store.archiveNextCursor != nil {
                    Button {
                        Task { await store.loadArchive(more: true) }
                    } label: {
                        HStack {
                            Text("Show more")
                            if store.isLoadingArchive { ProgressView() }
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .disabled(store.isLoadingArchive)
                }
            }
            .overlay {
                if store.archiveTasks.isEmpty {
                    if store.isLoadingArchive { ProgressView() }
                    else { ContentUnavailableView("Archive empty", systemImage: "archivebox") }
                }
            }
            .refreshable { await store.loadArchive() }
            .navigationTitle("Archive")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .task { await store.loadArchive() }
        }
    }
}

struct ArchiveTaskDetailView: View {
    @ObservedObject var store: GtdStore
    let task: GtdTaskDTO
    @Environment(\.dismiss) private var dismiss

    @State private var details: TaskDetailsResponse?
    @State private var loadError: String?
    @State private var isLoading = true
    @State private var isRestoring = false
    @State private var restoreError: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text(statusLabel(task.status))
                    .font(.caption.weight(.semibold))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(Color(.secondarySystemBackground))
                    .clipShape(Capsule())

                Text(task.content)
                    .font(.title3.weight(.semibold))
                    .frame(maxWidth: .infinity, alignment: .leading)

                Button {
                    guard !isRestoring else { return }
                    isRestoring = true
                    Task {
                        defer { isRestoring = false }
                        do {
                            try await store.restoreTask(task)
                            dismiss()
                        } catch {
                            if let apiError = error as? APIError, case .http(409, _) = apiError {
                                restoreError = "The task or pending changes have changed. Return to the archive, refresh it, and try again."
                            } else {
                                restoreError = "Could not restore the task. Check your connection and try again."
                            }
                        }
                    }
                } label: {
                    HStack {
                        if isRestoring { ProgressView() }
                        else { Image(systemName: "arrow.uturn.backward") }
                        Text("Restore task")
                    }
                    .frame(maxWidth: .infinity, minHeight: 36)
                }
                .buttonStyle(.borderedProminent)
                .disabled(isRestoring)

                Text("Return to the start of your active queue. Attachments and history are kept. Internet connection required.")
                    .font(.caption)
                    .foregroundStyle(.secondary)

                let done = details?.pomodoroCompletedCount ?? task.pomodoroCompletedCount ?? 0
                let spent = details?.pomodoroIncompleteSeconds ?? task.pomodoroIncompleteSeconds ?? 0
                if done > 0 || spent > 0 {
                    Text(spent == 0
                         ? "Pomodoro · \(done) done"
                         : "Pomodoro · \(done) done · \(PomodoroClock.spentLabel(seconds: spent)) unfinished")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }

                TaskAttachmentsView(
                    attachments: details?.attachments ?? task.attachments ?? [],
                    api: store.api
                )

                Divider()

                if let comments = details?.comments ?? task.comments, !comments.isEmpty {
                    TaskCommentsView(taskId: task.id, comments: comments)
                    Divider()
                }

                Text("History")
                    .font(.headline)

                if isLoading && details == nil {
                    ProgressView()
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 24)
                } else if let loadError, details == nil {
                    Text(loadError)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                } else if let details {
                    if details.events.isEmpty {
                        Text("No events")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    } else {
                        VStack(alignment: .leading, spacing: 12) {
                            ForEach(details.events) { event in
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(event.title)
                                        .font(.subheadline.weight(.semibold))
                                    Text(event.formattedDate)
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                .padding(.leading, 10)
                                .overlay(alignment: .leading) {
                                    Rectangle()
                                        .fill(Color(.separator))
                                        .frame(width: 2)
                                }
                            }
                        }
                    }
                }
            }
            .padding(20)
        }
        .navigationTitle("Task")
        .navigationBarTitleDisplayMode(.inline)
        .alert("Could not restore", isPresented: Binding(get: { restoreError != nil }, set: { if !$0 { restoreError = nil } })) {
            Button("OK", role: .cancel) { restoreError = nil }
        } message: {
            Text(restoreError ?? "")
        }
        .task {
            isLoading = true
            defer { isLoading = false }
            do {
                details = try await store.api.taskDetails(id: task.id)
            } catch {
                loadError = error.localizedDescription
            }
        }
    }
}

private func statusLabel(_ status: String) -> String {
    switch status {
    case "COMPLETED": return "Completed"
    case "CANCELED": return "Canceled"
    default: return status
    }
}
