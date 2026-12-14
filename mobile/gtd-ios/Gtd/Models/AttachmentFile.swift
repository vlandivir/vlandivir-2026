import Foundation
import UniformTypeIdentifiers

enum AttachmentFormat {
    case markdown, text, image, pdf, audio, other
}

extension GtdAttachmentDTO {
    var addedAt: Date? { ISO8601.parse(createdAt) }
    var fileExtension: String { (originalName as NSString).pathExtension.lowercased() }
    private var normalizedMIMEType: String {
        mimeType.lowercased().split(separator: ";").first.map(String.init)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }

    var format: AttachmentFormat {
        if ["md", "markdown", "mdown", "mkd"].contains(fileExtension)
            || ["text/markdown", "text/x-markdown", "application/markdown"].contains(normalizedMIMEType) {
            return .markdown
        }
        if fileExtension == "mp3" || ["audio/mpeg", "audio/mp3", "audio/x-mp3"].contains(normalizedMIMEType) { return .audio }
        if normalizedMIMEType.hasPrefix("image/") { return .image }
        if normalizedMIMEType == "application/pdf" || fileExtension == "pdf" { return .pdf }
        if normalizedMIMEType.hasPrefix("text/")
            || ["application/json", "application/yaml", "application/x-yaml", "application/xml"].contains(normalizedMIMEType)
            || ["txt", "log", "csv", "json", "yaml", "yml", "xml", "toml", "ini"].contains(fileExtension) {
            return .text
        }
        return .other
    }

    var typeName: String {
        switch format {
        case .markdown: return "Markdown"
        case .audio: return "MP3"
        case .pdf: return "PDF"
        case .image: return fileExtension.isEmpty ? "Image" : fileExtension.uppercased()
        case .text: return fileExtension.isEmpty ? "Text" : fileExtension.uppercased()
        case .other: return fileExtension.isEmpty ? "File" : fileExtension.uppercased()
        }
    }

    var formattedSize: String {
        ByteCountFormatter.string(fromByteCount: Int64(max(0, size)), countStyle: .file)
    }

    var fileSymbol: String {
        switch format {
        case .markdown: return "doc.richtext"
        case .audio: return "waveform"
        case .text: return "doc.plaintext"
        case .image: return "photo"
        case .pdf: return "doc.text"
        case .other: return "doc"
        }
    }

    var previewExtension: String {
        fileExtension.isEmpty ? (UTType(mimeType: normalizedMIMEType)?.preferredFilenameExtension ?? "") : fileExtension
    }
}

enum AttachmentText {
    enum ReadError: LocalizedError {
        case unsupportedEncoding
        var errorDescription: String? {
            "This file couldn't be read as text. Try saving it as UTF-8."
        }
    }

    static func decode(_ data: Data) throws -> String {
        let encoding: String.Encoding
        if data.starts(with: [0xFF, 0xFE, 0x00, 0x00]) { encoding = .utf32LittleEndian }
        else if data.starts(with: [0x00, 0x00, 0xFE, 0xFF]) { encoding = .utf32BigEndian }
        else if data.starts(with: [0xFF, 0xFE]) { encoding = .utf16LittleEndian }
        else if data.starts(with: [0xFE, 0xFF]) { encoding = .utf16BigEndian }
        else { encoding = .utf8 }
        guard var text = String(data: data, encoding: encoding) else { throw ReadError.unsupportedEncoding }
        if text.first == "\u{FEFF}" { text.removeFirst() }
        return text
    }
}

/// Owns a private copy for Quick Look and sharing, removed when the reader closes.
final class AttachmentPreviewFile {
    let url: URL
    private let directory: URL

    init(data: Data, attachment: GtdAttachmentDTO) throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("GtdFile-\(UUID().uuidString)", isDirectory: true)
        let leaf = (attachment.originalName.replacingOccurrences(of: "\\", with: "/") as NSString).lastPathComponent
        let clean = String(leaf.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) })
        let stem = String((clean as NSString).deletingPathExtension.prefix(120))
        let ext = String(attachment.previewExtension.prefix(16).filter { $0.isASCII && ($0.isLetter || $0.isNumber) })
        let name = (stem.isEmpty || stem == "." || stem == ".." ? "Attachment" : stem) + (ext.isEmpty ? "" : ".\(ext)")
        url = directory.appendingPathComponent(name)
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try data.write(to: url, options: [.atomic, .completeFileProtection])
        } catch {
            try? FileManager.default.removeItem(at: directory)
            throw error
        }
    }

    deinit { try? FileManager.default.removeItem(at: directory) }
}
