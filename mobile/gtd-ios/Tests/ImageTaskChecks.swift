import Foundation
import SwiftData
import ImageIO
import UniformTypeIdentifiers
import CoreGraphics

private struct Failure: Error { let message: String }
private final class ImageTaskStub: URLProtocol {
    static var requests: [URLRequest] = []
    static var creationBodies: [[String: Any]] = []
    static var suggestionBody = Data()
    static var png = Data()
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    static func body(_ request: URLRequest) -> Data {
        if let data = request.httpBody { return data }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open(); defer { stream.close() }
        var data = Data(), buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable { let count = stream.read(&buffer, maxLength: buffer.count); if count <= 0 { break }; data.append(buffer, count: count) }
        return data
    }
    override func startLoading() {
        Self.requests.append(request)
        let body: Data
        var mime = "application/json"
        let path = request.url!.path
        if path.hasSuffix("/thumbnail") { body = Self.png; mime = "image/png" }
        else if path.hasSuffix("/task-suggestions/image") {
            Self.suggestionBody = Self.body(request)
            body = Data("{\"content\":\"Подготовить рассказ об опыте\",\"context\":\"## Контекст\\nДве истории\"}".utf8)
        } else if path.hasSuffix("/tasks"), request.httpMethod == "POST" {
            Self.creationBodies.append((try? JSONSerialization.jsonObject(with: Self.body(request))) as? [String: Any] ?? [:])
            body = Data("{\"id\":\"server-task\",\"content\":\"Подготовить рассказ об опыте\",\"status\":\"ACTIVE\",\"orderKey\":\"1\"}".utf8)
        } else if path.hasSuffix("/projects") { body = Data("{\"projects\":[]}".utf8) }
        else { body = Data("{\"tasks\":[],\"nextCursor\":null}".utf8) }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": mime])!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body); client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@main @MainActor
private enum ImageTaskChecks {
    static var checks = 0
    static func check(_ condition: Bool, _ message: String) throws { guard condition else { throw Failure(message: message) }; checks += 1 }
    static func main() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("gtd-image-task-\(UUID())")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let source = directory.appendingPathComponent("Screen.png")
        let cg = CGContext(data: nil, width: 2500, height: 1000, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        let destination = CGImageDestinationCreateWithURL(source as CFURL, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(destination, cg.makeImage()!, nil)
        try check(CGImageDestinationFinalize(destination), "Could not create fixture")
        let original = try Data(contentsOf: source)
        let file = try ImageUploadFile(source: source)
        ImageTaskStub.png = original
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [ImageTaskStub.self]
        let api = APIClient(baseURL: URL(string: "https://fixture.invalid")!, tokenProvider: { "fixture-token" }, session: URLSession(configuration: config))
        let thumbnail = try await api.downloadThumbnail(id: "image")
        try check(thumbnail == original, "Thumbnail bytes lost")
        _ = try await api.downloadThumbnail(id: "image")
        try check(ImageTaskStub.requests.filter { $0.url!.path.hasSuffix("/thumbnail") }.count == 1, "Thumbnail cache not reused")
        try check(ImageTaskStub.requests[0].value(forHTTPHeaderField: "Authorization") == "Bearer fixture-token", "Thumbnail missing credentials")
        let suggestion = try await api.suggestTask(from: file)
        try check(suggestion.content == "Подготовить рассказ об опыте", "Suggestion lost Unicode")
        try check(ImageTaskStub.creationBodies.isEmpty, "Suggestion created a task before Save")
        let request = ImageTaskStub.requests.last!
        try check(request.url!.path == "/gtd-api/task-suggestions/image" && request.httpMethod == "POST", "Wrong suggestion route")
        try check(request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture-token", "Suggestion missing credentials")
        let body = ImageTaskStub.suggestionBody
        let headerEnd = body.range(of: Data("\r\n\r\n".utf8))!.upperBound
        let pngEnd = body.range(of: Data("\r\n--GtdSuggestion-".utf8), options: .backwards)!.lowerBound
        let imageData = body.subdata(in: headerEnd..<pngEnd)
        let normalized = CGImageSourceCreateWithData(imageData as CFData, nil)!
        let meta = CGImageSourceCopyPropertiesAtIndex(normalized, 0, nil) as! [CFString: Any]
        try check((meta[kCGImagePropertyPixelWidth] as! NSNumber).intValue == 2048, "Suggestion image not bounded")
        try check(CGImageSourceGetType(normalized)! as String == UTType.png.identifier, "Suggestion not compatible PNG")
        try check(try Data(contentsOf: file.url) == original, "Suggestion changed the original attachment")
        let old = try JSONDecoder().decode(CreateTaskPayload.self, from: Data("{\"localId\":\"local-old\",\"content\":\"Old task\"}".utf8))
        try check(old.context == nil, "Old outbox payload no longer decodes")
        let schema = Schema([LocalTask.self, LocalProject.self, PendingMutation.self, SyncMeta.self])
        let container = try ModelContainer(for: schema, configurations: [ModelConfiguration(schema: schema, isStoredInMemoryOnly: true)])
        let sync = SyncEngine(api: api, modelContext: ModelContext(container))
        let payload = CreateTaskPayload(localId: "local-image", content: suggestion.content, context: suggestion.context, contextName: "image-context.md")
        let restored = try JSONDecoder().decode(CreateTaskPayload.self, from: JSONEncoder().encode(payload))
        try check(restored.context == suggestion.context, "Outbox lost image details")
        try sync.enqueue(.createTask, payload: restored)
        await sync.syncNow()
        let posted = ImageTaskStub.creationBodies.last!
        try check(posted["content"] as? String == suggestion.content, "Saved task lost reviewed text")
        try check(posted["context"] as? String == suggestion.context, "Image details not saved as context")
        try check(posted["contextName"] as? String == "image-context.md", "Context filename missing")
        try check(sync.serverTaskId(for: "local-image") == "server-task", "Image attachment target cannot resolve")
        print("Image task checks passed: \(checks)")
    }
}
