import Foundation
import Combine
import ImageIO
import UniformTypeIdentifiers

let maxImageAttachmentBytes = 20 * 1024 * 1024

enum ImageUploadFailure: LocalizedError {
    case invalidFile, tooLarge, unsupportedFormat
    var errorDescription: String? {
        switch self {
        case .invalidFile: return "Choose a readable image file."
        case .tooLarge: return "Images can be up to 20 MiB."
        case .unsupportedFormat: return "Choose a JPEG, PNG, GIF, WebP, AVIF or HEIC image."
        }
    }
}

/// A bounded, validated private copy outlives Files/Photos provider access.
final class ImageUploadFile: @unchecked Sendable {
    let url: URL
    let name: String
    let mimeType: String
    let size: Int
    let uploadId = UUID()
    private let directory: URL

    init(source: URL) throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("GtdImageUpload-\(UUID().uuidString)", isDirectory: true)
        url = directory.appendingPathComponent("image")
        let destination = url
        let access = source.startAccessingSecurityScopedResource()
        defer { if access { source.stopAccessingSecurityScopedResource() } }
        var coordinatorError: NSError?
        var copyError: Error?
        var count = 0
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            NSFileCoordinator().coordinate(readingItemAt: source, options: [], error: &coordinatorError) { coordinated in
                do {
                    let values = try coordinated.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
                    guard values.isRegularFile == true, let bytes = values.fileSize, bytes > 0 else { throw ImageUploadFailure.invalidFile }
                    guard bytes <= maxImageAttachmentBytes else { throw ImageUploadFailure.tooLarge }
                    try FileManager.default.copyItem(at: coordinated, to: destination)
                    count = try destination.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
                    guard count > 0, count <= maxImageAttachmentBytes else { throw ImageUploadFailure.tooLarge }
                    #if os(iOS)
                    try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: destination.path)
                    #endif
                } catch { copyError = error }
            }
            if let error = coordinatorError ?? copyError { throw error }
            guard let sourceImage = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
                  CGImageSourceGetCount(sourceImage) > 0,
                  let identifier = CGImageSourceGetType(sourceImage),
                  let type = UTType(identifier as String),
                  let mime = type.preferredMIMEType,
                  let properties = CGImageSourceCopyPropertiesAtIndex(sourceImage, 0, nil) as? [CFString: Any],
                  (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue ?? 0 > 0,
                  (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue ?? 0 > 0
            else { throw ImageUploadFailure.invalidFile }
            guard ["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif", "image/heic", "image/heif"].contains(mime) else { throw ImageUploadFailure.unsupportedFormat }
            mimeType = mime
            size = count
            let clean = String(source.lastPathComponent.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) && $0 != "\"" && $0 != "\\" }.prefix(120))
            let stem = (clean as NSString).deletingPathExtension
            name = (stem.isEmpty ? "Image" : stem) + "." + (type.preferredFilenameExtension ?? "jpg")
        } catch {
            try? FileManager.default.removeItem(at: directory)
            throw error
        }
    }

    func thumbnail(maxPixelSize: Int = 600) -> CGImage? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
        ] as CFDictionary)
    }

    func multipart(boundary: String) throws -> Data {
        let safe = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
        let encoded = name.addingPercentEncoding(withAllowedCharacters: safe)!
        let fallback = "Image.\((name as NSString).pathExtension)"
        var data = Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(fallback)\"; filename*=UTF-8''\(encoded)\r\nContent-Type: \(mimeType)\r\n\r\n".utf8)
        data.append(try Data(contentsOf: url, options: .mappedIfSafe))
        data.append(Data("\r\n--\(boundary)--\r\n".utf8))
        return data
    }

    /// Use a compatible, bounded PNG for recognition; the saved attachment stays original.
    func suggestionMultipart(boundary: String) throws -> Data {
        guard let image = thumbnail(maxPixelSize: 2048) else { throw ImageUploadFailure.invalidFile }
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else { throw ImageUploadFailure.invalidFile }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination), data.length <= maxImageAttachmentBytes else { throw ImageUploadFailure.tooLarge }
        var body = Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"image.png\"\r\nContent-Type: image/png\r\n\r\n".utf8)
        body.append(data as Data)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        return body
    }

    deinit { try? FileManager.default.removeItem(at: directory) }
}

protocol ImageUploadClient: Sendable {
    func uploadImage(taskId: String, file: ImageUploadFile, progress: @escaping @Sendable (Double) -> Void) async throws -> GtdTaskDTO
}

@MainActor
final class ImageAttachmentUpload: ObservableObject {
    enum Phase { case idle, preparing, ready, uploading, done, failed }
    @Published private(set) var phase: Phase = .idle
    @Published private(set) var file: ImageUploadFile?
    @Published private(set) var thumbnail: CGImage?
    @Published private(set) var progress = 0.0
    @Published private(set) var errorMessage: String?
    private var operation: Task<Void, Never>?
    private var generation = UUID()
    var isBusy: Bool { phase == .preparing || phase == .uploading }

    func prepare(_ loader: @escaping @Sendable () async throws -> ImageUploadFile) {
        discard()
        let generation = self.generation
        phase = .preparing
        operation = Task { [weak self] in
            do {
                let file = try await loader()
                try Task.checkCancellation()
                guard let image = await Task.detached(operation: { file.thumbnail() }).value else { throw ImageUploadFailure.invalidFile }
                guard let self, self.generation == generation else { return }
                self.file = file; self.thumbnail = image; self.phase = .ready
            } catch {
                guard let self, self.generation == generation else { return }
                if Task.isCancelled { self.discard(); return }
                self.errorMessage = error.localizedDescription; self.phase = .failed
            }
        }
    }

    func send(taskId: String, client: any ImageUploadClient, onUploaded: @escaping @MainActor () async -> Void) {
        guard phase == .ready, let file, !taskId.hasPrefix("local-") else { return }
        let generation = self.generation
        phase = .uploading; progress = 0
        operation = Task { [weak self] in
            do {
                _ = try await client.uploadImage(taskId: taskId, file: file) { [weak self] value in
                    Task { @MainActor in
                        guard self?.generation == generation else { return }
                        self?.progress = value
                    }
                }
                guard let self, self.generation == generation else { return }
                self.phase = .done; self.file = nil; self.thumbnail = nil
                await onUploaded()
            } catch {
                guard let self, self.generation == generation else { return }
                if Task.isCancelled { return }
                self.phase = .failed
                self.errorMessage = "Couldn't confirm the upload. Check the task's files before attaching it again."
                // Multipart POST has no retry receipt: refresh without resending bytes.
                await onUploaded()
            }
        }
    }

    func discard() {
        generation = UUID(); operation?.cancel(); operation = nil
        file = nil; thumbnail = nil; errorMessage = nil; progress = 0; phase = .idle
    }
}
