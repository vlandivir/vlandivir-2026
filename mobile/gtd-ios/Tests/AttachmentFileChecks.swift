import Foundation

@main
struct AttachmentFileChecks {
    static func main() throws {
        var checks = 0
        func check(_ value: @autoclosure () -> Bool, _ message: String) throws {
            guard value() else { throw Failure(description: message) }
            checks += 1
        }
        func attachment(_ name: String, _ mime: String = "application/octet-stream", _ date: String? = nil) -> GtdAttachmentDTO {
            GtdAttachmentDTO(id: "test", originalName: name, mimeType: mime, size: 128, createdAt: date)
        }
        for name in ["PLAN.MD", "plan.markdown", "plan.mdown", "plan.mkd"] {
            try check(attachment(name).format == .markdown, "Markdown extension: \(name)")
        }
        try check(attachment("plan", "Text/Markdown; charset=utf-8").format == .markdown, "Markdown MIME parameters")
        try check(attachment("plan.md", "text/plain").format == .markdown, "Markdown served as text/plain")
        try check(attachment("INTERVIEW.MP3").format == .audio, "MP3 extension")
        try check(attachment("audio", "audio/mpeg").format == .audio, "MP3 MIME")
        try check(attachment("data.json").format == .text, "JSON file")
        try check(attachment("photo.jpg", "image/jpeg").format == .image, "Photo file")
        try check(attachment("report.PDF").format == .pdf, "PDF extension")
        try check(attachment("archive.zip").format == .other, "Unknown file")
        try check(attachment("plan.md", "text/plain", "2026-12-14T10:15:00.123Z").addedAt != nil, "Fractional date")
        try check(attachment("plan.md", "text/plain", "2026-12-14T10:15:00Z").addedAt != nil, "Basic date")
        try check(attachment("plan.md", "text/plain", "invalid").addedAt == nil, "Invalid date stays unknown")
        try check(attachment("plan.md").addedAt == nil, "Missing date stays unknown")
        let sample = "# План\n\n- [ ] Одна задача за раз ✨"
        for (encoding, bom) in [(String.Encoding.utf8, [UInt8(0xEF), 0xBB, 0xBF]), (.utf16LittleEndian, [0xFF, 0xFE]), (.utf16BigEndian, [0xFE, 0xFF]), (.utf32LittleEndian, [0xFF, 0xFE, 0, 0]), (.utf32BigEndian, [0, 0, 0xFE, 0xFF])] {
            let decoded = try AttachmentText.decode(Data(bom) + sample.data(using: encoding)!)
            try check(decoded == sample, "Unicode decoding: \(encoding)")
        }
        let empty = try AttachmentText.decode(Data())
        try check(empty.isEmpty, "Empty text")
        do {
            _ = try AttachmentText.decode(Data([0xFF, 0x80]))
            throw Failure(description: "Invalid UTF-8 was accepted")
        } catch AttachmentText.ReadError.unsupportedEncoding { checks += 1 }
        let bytes = Data(sample.utf8)
        var first: AttachmentPreviewFile? = try AttachmentPreviewFile(data: bytes, attachment: attachment("../../secret.md"))
        let path = first!.url
        try check(path.lastPathComponent == "secret.md", "Path traversal removed")
        let saved = try Data(contentsOf: path)
        try check(saved == bytes, "Original bytes preserved")
        let second = try AttachmentPreviewFile(data: bytes, attachment: attachment("..\\secret.md"))
        try check(second.url != path, "Separate private preview directories")
        try check(second.url.lastPathComponent == "secret.md", "Windows traversal removed")
        let fallback = try AttachmentPreviewFile(data: bytes, attachment: attachment("report", "application/pdf"))
        try check(fallback.url.pathExtension == "pdf", "MIME fallback for Quick Look")
        let control = try AttachmentPreviewFile(data: bytes, attachment: attachment("a\n\t.md"))
        try check(control.url.lastPathComponent == "a.md", "Control characters removed")
        first = nil
        try check(!FileManager.default.fileExists(atPath: path.deletingLastPathComponent().path), "Private copy cleaned up")
        print("Passed \(checks) attachment checks")
    }
    struct Failure: Error, CustomStringConvertible { let description: String }
}
