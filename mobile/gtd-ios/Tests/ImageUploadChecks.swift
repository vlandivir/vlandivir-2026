import Foundation
import ImageIO
import UniformTypeIdentifiers
import CoreGraphics

private struct Failure: Error { let message: String }
private actor ImageClient: ImageUploadClient {
    var ids: [String] = []
    var fail = false
    var delay = false
    func configure(fail: Bool = false, delay: Bool = false) { self.fail = fail; self.delay = delay }
    func calls() -> [String] { ids }
    func uploadImage(taskId: String, file: ImageUploadFile, progress: @escaping @Sendable (Double) -> Void) async throws -> GtdTaskDTO {
        ids.append(taskId)
        guard FileManager.default.fileExists(atPath: file.url.path) else { throw Failure(message: "Upload file disappeared") }
        progress(0.5)
        if delay { try await Task.sleep(for: .seconds(1)) }
        if fail { throw URLError(.networkConnectionLost) }
        progress(1)
        return GtdTaskDTO(id: taskId, content: "Task", status: "ACTIVE", orderKey: "1")
    }
}
private final class ImageStub: URLProtocol {
    static var requests: [URLRequest] = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.requests.append(request)
        let body = Data("{\"id\":\"task\",\"content\":\"Task\",\"status\":\"ACTIVE\",\"orderKey\":\"1\",\"attachments\":[{\"id\":\"image\",\"originalName\":\"Image.png\",\"mimeType\":\"image/png\",\"size\":10}]}".utf8)
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 201, httpVersion: nil, headerFields: ["Content-Type":"application/json"])!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@main @MainActor
private enum ImageUploadChecks {
    static var checks = 0
    static func check(_ result: Bool, _ message: String) throws { guard result else { throw Failure(message: message) }; checks += 1 }
    static func wait(_ model: ImageAttachmentUpload, for phase: ImageAttachmentUpload.Phase) async throws {
        for _ in 0..<300 { if model.phase == phase { return }; try await Task.sleep(for: .milliseconds(10)) }
        throw Failure(message: "Phase \(phase) not reached: \(model.phase) \(model.errorMessage ?? "")")
    }
    static func main() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("gtd-image-check-\(UUID())")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let source = dir.appendingPathComponent("Снимок.JPG")
        let context = CGContext(data: nil, width: 1200, height: 800, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        context.setFillColor(CGColor(red: 0.2, green: 0.5, blue: 0.4, alpha: 1)); context.fill(CGRect(x: 0,y: 0,width: 1200,height: 800))
        let destination = CGImageDestinationCreateWithURL(source as CFURL, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(destination, context.makeImage()!, nil)
        try check(CGImageDestinationFinalize(destination), "PNG fixture could not be written")
        var staged: ImageUploadFile? = try ImageUploadFile(source: source)
        let path = staged!.url
        try check(staged!.name == "Снимок.png" && staged!.mimeType == "image/png", "MIME/extension must come from actual bytes")
        try check(staged!.url != source && (try Data(contentsOf: staged!.url)) == (try Data(contentsOf: source)), "Original bytes not preserved")
        let thumbnail = staged!.thumbnail()!
        try check(thumbnail.width <= 600 && thumbnail.height <= 600, "Thumbnail decoded at full resolution")
        let multipart = try staged!.multipart(boundary: "fixture-boundary")
        let headerEnd = multipart.range(of: Data("\r\n\r\n".utf8))!.upperBound
        let headers = String(data: multipart.prefix(upTo: headerEnd), encoding: .utf8) ?? ""
        try check(headers.contains("name=\"file\"") && headers.contains("filename*=UTF-8''%D0"), "Unicode filename or file field lost")
        try check(headers.contains("Content-Type: image/png\r\n\r\n"), "Multipart MIME incorrect")
        try multipart.write(to: URL(fileURLWithPath: "/private/tmp/gtd-image-multipart-fixture.bin"))
        staged = nil
        try check(!FileManager.default.fileExists(atPath: path.path), "Private staging file not cleaned")
        try check(FileManager.default.fileExists(atPath: source.path), "Original file removed")
        let invalid = dir.appendingPathComponent("fake.png"); try Data("not an image".utf8).write(to: invalid)
        do { _ = try ImageUploadFile(source: invalid); throw Failure(message: "Invalid image accepted") }
        catch ImageUploadFailure.invalidFile { checks += 1 }
        let empty = dir.appendingPathComponent("empty.png"); try Data().write(to: empty)
        do { _ = try ImageUploadFile(source: empty); throw Failure(message: "Empty image accepted") }
        catch ImageUploadFailure.invalidFile { checks += 1 }
        let huge = dir.appendingPathComponent("huge.png"); FileManager.default.createFile(atPath: huge.path, contents: nil)
        let handle = try FileHandle(forWritingTo: huge); try handle.truncate(atOffset: UInt64(maxImageAttachmentBytes + 1)); try handle.close()
        do { _ = try ImageUploadFile(source: huge); throw Failure(message: "Oversized image accepted") }
        catch ImageUploadFailure.tooLarge { checks += 1 }
        do { _ = try ImageUploadFile(source: dir); throw Failure(message: "Directory accepted") }
        catch ImageUploadFailure.invalidFile { checks += 1 }

        let model = ImageAttachmentUpload(), client = ImageClient()
        var refreshes = 0
        let refresh = { @MainActor in refreshes += 1 }
        model.prepare { try ImageUploadFile(source: source) }
        try await wait(model, for: .ready)
        try check(await client.calls().isEmpty, "Selecting an image sent it before confirmation")
        model.send(taskId: "local-task", client: client, onUploaded: refresh)
        try check(await client.calls().isEmpty, "Unsynced local task accepted upload")
        model.send(taskId: "original-task", client: client, onUploaded: refresh)
        model.send(taskId: "wrong-task", client: client, onUploaded: refresh)
        try await wait(model, for: .done)
        try check(await client.calls() == ["original-task"], "Duplicate tap changed task or uploaded twice")
        try check(refreshes == 1 && model.file == nil, "Success did not refresh or release file")

        let uncertain = ImageAttachmentUpload(), failedClient = ImageClient(); await failedClient.configure(fail: true)
        uncertain.prepare { try ImageUploadFile(source: source) }; try await wait(uncertain, for: .ready)
        uncertain.send(taskId: "task", client: failedClient, onUploaded: refresh)
        try await wait(uncertain, for: .failed)
        uncertain.send(taskId: "task", client: failedClient, onUploaded: refresh)
        try check(await failedClient.calls() == ["task"] && refreshes == 2, "Ambiguous failure retried POST or failed to refresh")
        uncertain.discard(); try check(uncertain.file == nil && uncertain.phase == .idle, "Discard retained failed image")

        let cancelled = ImageAttachmentUpload(), slowClient = ImageClient(); await slowClient.configure(delay: true)
        cancelled.prepare { try ImageUploadFile(source: source) }; try await wait(cancelled, for: .ready)
        cancelled.send(taskId: "old-task", client: slowClient, onUploaded: refresh)
        try await Task.sleep(for: .milliseconds(50)); cancelled.discard()
        try await Task.sleep(for: .milliseconds(50))
        try check(cancelled.phase == .idle && refreshes == 2, "Task switch produced late success")

        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [ImageStub.self]
        let api = APIClient(baseURL: URL(string: "https://image-check.invalid")!, tokenProvider: { "fixture-jwt" }, session: URLSession(configuration: config))
        let file = try ImageUploadFile(source: source)
        let result = try await api.uploadImage(taskId: "task", file: file, progress: { _ in })
        let request = ImageStub.requests.last!
        try check(request.url?.path == "/gtd-api/tasks/task/attachments" && request.httpMethod == "POST", "Wrong upload endpoint")
        try check(request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture-jwt", "Missing session auth")
        try check(request.value(forHTTPHeaderField: "Content-Type")?.hasPrefix("multipart/form-data; boundary=GtdImage-") == true, "Wrong HTTP content type")
        try check(result.attachments?.first?.id == "image", "Task with new attachment not decoded")
        print("Image upload checks passed: \(checks)")
    }
}
