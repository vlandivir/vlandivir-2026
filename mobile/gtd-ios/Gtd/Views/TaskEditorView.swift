import SwiftUI

struct TaskEditorView: View {
    enum Mode {
        case create
        case edit(GtdTaskDTO)
    }

    @ObservedObject var store: GtdStore
    let mode: Mode
    var attachmentsOnly = false
    @Environment(\.dismiss) private var dismiss
    @StateObject private var draft = TaskAttachmentDraft()
    @State private var content = ""
    @State private var projectId: String?
    @State private var dueDateEnabled = false
    @State private var dueDate = Date()
    @State private var loaded = false
    @State private var saving = false
    @State private var savedReference: String?
    @State private var existingAttachments: [GtdAttachmentDTO] = []
    @State private var saveError: String?
    @State private var confirmDiscard = false
    @State private var saveOperation: Task<Void, Never>?
    @State private var suggesting = false
    @State private var suggestionOperation: Task<Void, Never>?
    @State private var suggestionGeneration = UUID()
    @State private var imageContext = ""

    private var busy: Bool { saving || suggesting || draft.isBusy }

    var body: some View {
        NavigationStack {
            Form {
                if !attachmentsOnly {
                    Section("Task") {
                        TextField("What needs doing?", text: $content, axis: .vertical)
                            .lineLimit(4...10)
                    }
                    .disabled(busy || savedReference != nil)
                    if !imageContext.isEmpty {
                        Section("Image details") {
                            TextField("Details from the image", text: $imageContext, axis: .vertical)
                                .lineLimit(3...10)
                        }
                        .disabled(busy || savedReference != nil)
                    }
                    Section("Project") {
                        Picker("Project", selection: $projectId) {
                            Text("Inbox").tag(String?.none)
                            ForEach(store.projects.filter { !($0.archived ?? false) }) { project in
                                Text(project.name).tag(Optional(project.id))
                            }
                        }
                    }
                    .disabled(busy || savedReference != nil)
                    Section("Due date") {
                        Toggle("Set due date", isOn: $dueDateEnabled)
                        if dueDateEnabled {
                            DatePicker("Due", selection: $dueDate, displayedComponents: .date)
                        }
                    }
                    .disabled(busy || savedReference != nil)
                }
                Section("Attachments") {
                    if savedReference != nil && !attachmentsOnly {
                        Text("Task saved. Finish attaching your selected files.")
                            .font(.subheadline).foregroundStyle(.secondary)
                    }
                    TaskAttachmentComposerView(
                        draft: draft, disabled: saving || suggesting,
                        onCancelUpload: { saveOperation?.cancel() },
                        onSuggestImage: canSuggest ? suggestImage : nil
                    )
                    if suggesting {
                        HStack { ProgressView().controlSize(.small); Text("Reading image…") }
                        Button("Cancel reading", role: .cancel) { cancelSuggestion() }
                    }
                }
                if !existingAttachments.isEmpty {
                    Section("Saved files") {
                        TaskAttachmentsView(attachments: existingAttachments, api: store.api)
                    }
                }
                if let saveError {
                    Section { Text(saveError).font(.subheadline).foregroundStyle(.red) }
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(savedReference == nil ? "Cancel" : "Done") {
                        if draft.hasPending { confirmDiscard = true } else { dismiss() }
                    }
                    .disabled(busy)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(action: save) {
                        if busy { ProgressView().controlSize(.small) }
                        else { Text(saveTitle) }
                    }
                    .disabled(busy || content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || draft.hasUncertain || (attachmentsOnly && !draft.hasPending))
                    .accessibilityLabel(saveTitle)
                    .accessibilityIdentifier("task-editor-save")
                }
            }
            .interactiveDismissDisabled(busy || draft.hasPending)
            .confirmationDialog("Leave without attaching selected files?", isPresented: $confirmDiscard, titleVisibility: .visible) {
                Button("Discard selected files", role: .destructive) { dismiss() }
                Button("Keep editing", role: .cancel) { }
            } message: {
                Text(savedReference == nil ? "The task has not been saved." : "Your saved task and attached files will be kept.")
            }
            .onAppear(perform: load)
            .onDisappear { saveOperation?.cancel(); cancelSuggestion(); draft.clear() }
        }
    }

    private var canSuggest: Bool {
        if case .create = mode { return savedReference == nil }
        return false
    }

    private func suggestImage(_ file: ImageUploadFile) {
        guard !busy, canSuggest else { return }
        let generation = UUID(); suggestionGeneration = generation
        suggesting = true; saveError = nil
        suggestionOperation = Task {
            defer { if suggestionGeneration == generation { suggesting = false } }
            do {
                let result = try await store.api.suggestTask(from: file)
                guard !Task.isCancelled, suggestionGeneration == generation else { return }
                content = result.content; imageContext = result.context
            } catch {
                if !Task.isCancelled, suggestionGeneration == generation {
                    saveError = "Couldn't read this image. Try again or enter the task yourself."
                }
            }
        }
    }

    private func cancelSuggestion() {
        suggestionGeneration = UUID(); suggestionOperation?.cancel(); suggesting = false
    }

    private var title: String {
        if attachmentsOnly { return "Attach files" }
        switch mode {
        case .create: return "New task"
        case .edit: return "Edit task"
        }
    }

    private var saveTitle: String {
        if savedReference != nil && !attachmentsOnly { return draft.hasPending ? "Retry upload" : "Done" }
        return attachmentsOnly ? "Attach" : "Save"
    }

    private func load() {
        guard !loaded else { return }
        loaded = true
        switch mode {
        case .create: break
        case .edit(let task):
            content = task.content
            projectId = task.projectId
            existingAttachments = task.attachments ?? []
            if let due = task.dueDate, let parsed = ISO8601.parse(due) {
                dueDateEnabled = true; dueDate = parsed
            }
            if attachmentsOnly { savedReference = task.id }
        }
    }

    private func save() {
        guard !busy else { return }
        saving = true; saveError = nil
        let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
        let due: String? = dueDateEnabled ? Self.dueString(dueDate) : nil
        saveOperation = Task {
            defer { saving = false }
            if savedReference == nil {
                switch mode {
                case .create:
                    guard let reference = await store.createTask(content: trimmed, projectId: projectId, dueDate: due, context: imageContext.isEmpty ? nil : imageContext) else {
                        saveError = store.errorMessage ?? "Couldn't save the task."; store.errorMessage = nil
                        return
                    }
                    savedReference = reference
                case .edit(let task):
                    guard await store.updateTask(id: task.id, content: trimmed, projectId: projectId, dueDate: due) else {
                        saveError = store.errorMessage ?? "Couldn't save the task."; store.errorMessage = nil
                        return
                    }
                    savedReference = task.id
                }
            }
            guard !Task.isCancelled else { return }
            if draft.hasPending, let reference = savedReference {
                guard let taskId = await store.attachmentTaskId(for: reference) else {
                    saveError = AttachmentDraftFailure.notSynced.localizedDescription
                    return
                }
                let uploaded = await draft.upload(taskId: taskId, client: store.api)
                if let details = try? await store.api.taskDetails(id: taskId) {
                    existingAttachments = details.attachments ?? []
                }
                await store.bootstrap()
                guard uploaded, !Task.isCancelled else { return }
            }
            dismiss()
        }
    }

    private static func dueString(_ date: Date) -> String {
        let c = Calendar.current.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }
}
