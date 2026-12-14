import SwiftUI
import QuickLook
import MarkdownUI

struct AttachmentDetailView: View {
    let attachment: GtdAttachmentDTO
    let api: APIClient
    @Environment(\.dismiss) private var dismiss
    @State private var file: AttachmentPreviewFile?
    @State private var text: String?
    @State private var markdown: MarkdownContent?
    @State private var error: String?
    @State private var loading = true
    @State private var showSource = false
    @State private var attempt = 0

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                header
                Divider()
                content
            }
            .background(Color(uiColor: .systemGroupedBackground))
            .navigationTitle("File")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
                ToolbarItem(placement: .primaryAction) {
                    if let file {
                        ShareLink(item: file.url) { Image(systemName: "square.and.arrow.up") }
                            .accessibilityLabel("Share file")
                    }
                }
            }
            .task(id: attempt) { await load() }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(alignment: .top, spacing: 14) {
                AttachmentFileIcon(attachment: attachment).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 6) {
                    Text(attachment.originalName)
                        .font(.headline).textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                    Text("\(attachment.typeName) · \(attachment.formattedSize)")
                        .font(.caption).foregroundStyle(.secondary)
                    AttachmentAddedDate(attachment: attachment)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if markdown != nil {
                Picker("View", selection: $showSource) {
                    Text("Reader").tag(false)
                    Text("Source").tag(true)
                }
                .pickerStyle(.segmented)
            }
        }
        .padding(20)
    }

    @ViewBuilder private var content: some View {
        if loading {
            ProgressView("Loading file…").frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let error {
            ContentUnavailableView {
                Label("Couldn't open file", systemImage: "doc.badge.ellipsis")
            } description: {
                Text(error)
            } actions: {
                Button("Try again") { attempt += 1 }.buttonStyle(.bordered)
            }
        } else if let text {
            ScrollView {
                Group {
                    if !showSource, !text.isEmpty, let markdown {
                        Markdown(markdown)
                            .markdownTextStyle(\.text) {
                                FontSize(17)
                                ForegroundColor(.primary)
                                BackgroundColor(nil)
                            }
                            .markdownTextStyle(\.link) { ForegroundColor(.accentColor) }
                            .markdownBlockStyle(\.table) { configuration in
                                ScrollView(.horizontal) {
                                    configuration.label
                                        .markdownTableBorderStyle(.init(color: Color(uiColor: .separator)))
                                        .markdownTableBackgroundStyle(.alternatingRows(.clear, Color(uiColor: .tertiarySystemFill)))
                                }
                                .markdownMargin(top: 0, bottom: 18)
                            }
                            .markdownBlockStyle(\.codeBlock) { configuration in
                                VStack(alignment: .leading, spacing: 0) {
                                    if let language = configuration.language, !language.isEmpty {
                                        Text(language.uppercased())
                                            .font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
                                            .padding(.horizontal, 14).padding(.top, 12)
                                    }
                                    ScrollView(.horizontal) {
                                        configuration.label
                                            .markdownTextStyle {
                                                FontFamilyVariant(.monospaced)
                                                FontSize(.em(0.85))
                                                BackgroundColor(nil)
                                            }
                                            .padding(14)
                                    }
                                }
                                .background(Color(uiColor: .tertiarySystemFill), in: RoundedRectangle(cornerRadius: 12))
                                .markdownMargin(top: 0, bottom: 18)
                            }
                            .markdownTheme(.gitHub)
                            .environment(\.openURL, OpenURLAction { url in
                                ["https", "http", "mailto"].contains(url.scheme?.lowercased() ?? "") ? .systemAction(url) : .discarded
                            })
                    } else {
                        Text(text.isEmpty ? "Empty file" : text)
                            .font(.system(.body, design: .monospaced))
                            .foregroundStyle(text.isEmpty ? .secondary : .primary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .textSelection(.enabled)
                .padding(22)
            }
            .background(Color(uiColor: .systemBackground))
        } else if let file, QLPreviewController.canPreview(file.url as NSURL) {
            AttachmentQuickLook(file: file)
        } else {
            ContentUnavailableView("Preview unavailable", systemImage: "doc", description: Text("Use Share to open this file in another app."))
        }
    }

    @MainActor private func load() async {
        loading = true
        error = nil
        do {
            let data = try await api.downloadAttachment(id: attachment.id)
            try Task.checkCancellation()
            file = try AttachmentPreviewFile(data: data, attachment: attachment)
            if attachment.format == .markdown || attachment.format == .text {
                // Parse once off the main thread; changes to Reader/Source reuse the result.
                let isMarkdown = attachment.format == .markdown
                let result = try await Task.detached(priority: .userInitiated) {
                    let decoded = try AttachmentText.decode(data)
                    return (decoded, isMarkdown ? MarkdownContent(decoded) : nil)
                }.value
                try Task.checkCancellation()
                text = result.0
                markdown = result.1
            }
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled else { return }
            self.error = error.localizedDescription
        }
        loading = false
    }
}

private struct AttachmentQuickLook: UIViewControllerRepresentable {
    let file: AttachmentPreviewFile

    func makeCoordinator() -> Coordinator { Coordinator(file: file) }
    func makeUIViewController(context: Context) -> QLPreviewController {
        let controller = QLPreviewController()
        controller.dataSource = context.coordinator
        return controller
    }
    func updateUIViewController(_ controller: QLPreviewController, context: Context) {}

    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        // Keep the private file alive until Quick Look has finished using it.
        let file: AttachmentPreviewFile
        init(file: AttachmentPreviewFile) { self.file = file }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
            file.url as NSURL
        }
    }
}
