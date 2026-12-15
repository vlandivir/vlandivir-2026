import SwiftUI
import UIKit

struct TaskAttachmentsView: View {
    let attachments: [GtdAttachmentDTO]
    let api: APIClient
    @State private var opened: GtdAttachmentDTO?

    private var sortedAttachments: [GtdAttachmentDTO] {
        attachments.enumerated().sorted {
            let left = $0.element.addedAt ?? .distantPast
            let right = $1.element.addedAt ?? .distantPast
            return left == right ? $0.offset < $1.offset : left > right
        }.map(\.element)
    }

    var body: some View {
        if !attachments.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 8) {
                    Label("Files", systemImage: "paperclip")
                        .font(.subheadline.weight(.semibold))
                    Text(attachments.count.formatted())
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 7).padding(.vertical, 3)
                        .background(.quaternary, in: Capsule())
                }
                VStack(spacing: 0) {
                    ForEach(Array(sortedAttachments.enumerated()), id: \.element.id) { index, attachment in
                        Button { opened = attachment } label: {
                            AttachmentFileRow(attachment: attachment, api: api)
                                .padding(14)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("Opens file preview")
                        .accessibilityIdentifier("attachment-\(attachment.id)")
                        if index < attachments.count - 1 {
                            Divider().padding(.leading, 72)
                        }
                    }
                }
                .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 18))
                .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(Color(uiColor: .separator).opacity(0.25)))
            }
            .sheet(item: $opened) { attachment in
                if attachment.format == .audio {
                    AudioPlayerView(attachment: attachment)
                } else {
                    AttachmentDetailView(attachment: attachment, api: api)
                }
            }
        }
    }
}

private struct AttachmentFileRow: View {
    let attachment: GtdAttachmentDTO
    let api: APIClient
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Group {
                if attachment.isImage {
                    AttachmentImageThumbnail(attachment: attachment, api: api)
                } else {
                    AttachmentFileIcon(attachment: attachment, size: 46)
                }
            }
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 6) {
                Text(attachment.originalName)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.primary)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 2)
                    .multilineTextAlignment(.leading)
                Text("\(attachment.typeName) · \(attachment.formattedSize)")
                    .font(.caption).foregroundStyle(.secondary)
                AttachmentAddedDate(attachment: attachment)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                .padding(.top, 3).accessibilityHidden(true)
        }
        .accessibilityElement(children: .combine)
    }
}

private struct AttachmentImageThumbnail: View {
    let attachment: GtdAttachmentDTO
    let api: APIClient
    @State private var image: UIImage?
    var body: some View {
        Group {
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                AttachmentFileIcon(attachment: attachment, size: 46)
            }
        }
        .frame(width: 46, height: 46)
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Color(uiColor: .separator).opacity(0.25)))
        .task(id: attachment.id) {
            image = nil
            guard let bytes = try? await api.downloadThumbnail(id: attachment.id), !Task.isCancelled else { return }
            image = UIImage(data: bytes)
        }
    }
}

struct AttachmentAddedDate: View {
    let attachment: GtdAttachmentDTO
    var body: some View {
        Group {
            if let date = attachment.addedAt {
                Text("Added \(date, format: .dateTime.day().month(.abbreviated).year().hour().minute())")
            } else {
                Text("Date unavailable")
            }
        }
        .font(.caption).foregroundStyle(.secondary)
    }
}

struct AttachmentFileIcon: View {
    let attachment: GtdAttachmentDTO
    var size: CGFloat = 54
    var body: some View {
        Image(systemName: attachment.fileSymbol)
            .font(.system(size: size * 0.43, weight: .medium))
            .foregroundStyle(Color.accentColor)
            .frame(width: size, height: size)
            .background(Color.accentColor.opacity(0.12), in: RoundedRectangle(cornerRadius: size * 0.26))
    }
}
