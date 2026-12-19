import SwiftUI

struct TaskCommentsView: View {
    let taskId: String
    let comments: [GtdCommentDTO]
    var draft: Binding<String>? = nil
    var onAdd: ((String) -> Bool)? = nil
    @State private var showAll = false
    @FocusState private var commentFocused: Bool

    private var sorted: [GtdCommentDTO] {
        comments.sorted {
            let left = ISO8601.parse($0.createdAt) ?? .distantPast
            let right = ISO8601.parse($1.createdAt) ?? .distantPast
            return left == right ? $0.id > $1.id : left > right
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Label("Comments", systemImage: "text.bubble")
                    .font(.subheadline.weight(.semibold))
                if !comments.isEmpty {
                    Text(comments.count.formatted())
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                }
            }
            if comments.isEmpty {
                Text("Keep quick thoughts and updates here.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            } else {
                VStack(alignment: .leading, spacing: 14) {
                    ForEach(showAll ? sorted : Array(sorted.prefix(3))) { comment in
                        VStack(alignment: .leading, spacing: 6) {
                            if let date = ISO8601.parse(comment.createdAt) {
                                Text(date, format: .dateTime.day().month(.abbreviated).year().hour().minute())
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            Text(comment.text)
                                .font(.subheadline)
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            if comment.isPending {
                                Label("Saved on this iPhone · awaiting sync", systemImage: "clock.arrow.circlepath")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .padding(14)
                        .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14))
                    }
                }
                if comments.count > 3 {
                    Button(showAll ? "Show less" : "Show all \(comments.count) comments") { showAll.toggle() }
                        .font(.subheadline)
                        .frame(minHeight: 44)
                }
            }
            if let draft, let onAdd {
                HStack(alignment: .bottom, spacing: 8) {
                    TextField("Add a comment…", text: draft, axis: .vertical)
                        .lineLimit(1...6)
                        .focused($commentFocused)
                        .padding(12)
                        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
                        .accessibilityIdentifier("comment-draft")
                    Button {
                        if onAdd(draft.wrappedValue) {
                            draft.wrappedValue = ""
                            commentFocused = false
                        }
                    } label: {
                        Image(systemName: "arrow.up.circle.fill")
                            .font(.title)
                            .frame(minWidth: 44, minHeight: 44)
                    }
                    .accessibilityLabel("Add comment")
                    .disabled(draft.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || draft.wrappedValue.utf16.count > 10_000)
                }
                if draft.wrappedValue.utf16.count > 10_000 {
                    Text("A comment can contain up to 10,000 characters.")
                        .font(.caption)
                        .foregroundStyle(.red)
                }
            }
        }
        .onChange(of: taskId) { _, _ in
            showAll = false
            commentFocused = false
        }
        .toolbar {
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") { commentFocused = false }
            }
        }
    }
}
