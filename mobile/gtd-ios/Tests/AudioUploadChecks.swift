import Foundation

private actor FakeAudioClient: AudioUploadClient {
    var prepares = 0, sends = 0, completes = 0
    var failStorage = false
    var failSend = false, failCompletion = false, expireCompletion = false, conflictCompletion = false
    var delaySend = false
    func configure(send: Bool = false, complete: Bool = false, expired: Bool = false, conflict: Bool = false, delay: Bool = false, storage: Bool = false) {
        failStorage = storage
        failSend = send; failCompletion = complete; expireCompletion = expired; conflictCompletion = conflict; delaySend = delay
    }
    func counts() -> [Int] { [prepares, sends, completes] }
    func prepareAudioUpload(taskId: String, name: String, size: Int) async throws -> AudioUploadTicket {
        prepares += 1
        return AudioUploadTicket(uploadId: "ticket-\(prepares)", method: "PUT", uploadUrl: URL(string: "https://fra1.digitaloceanspaces.com/private?signature=test")!, headers: ["Content-Type": "audio/mpeg", "Content-Length": String(size), "x-amz-acl": "private"], expiresAt: ISO8601.format(.now.addingTimeInterval(900)))
    }
    func sendAudioFile(_ file: AudioUploadFile, ticket: AudioUploadTicket, progress: @escaping @Sendable (Double) -> Void) async throws {
        sends += 1
        _ = try ticket.request(size: file.size)
        guard FileManager.default.fileExists(atPath: file.url.path) else { throw Failure(description: "Disk copy disappeared during transfer") }
        if failStorage { failStorage = false; throw AudioUploadFailure.storageRejected(403) }
        if failSend { failSend = false; throw URLError(.notConnectedToInternet) }
        progress(0.5)
        if delaySend { delaySend = false; try await Task.sleep(for: .seconds(2)) }
        progress(1)
    }
    func completeAudioUpload(id: String) async throws -> GtdAttachmentDTO {
        completes += 1
        if failCompletion { failCompletion = false; throw URLError(.networkConnectionLost) }
        if expireCompletion { expireCompletion = false; throw APIError.http(410, "Expired") }
        if conflictCompletion { conflictCompletion = false; throw APIError.http(409, "Busy") }
        return GtdAttachmentDTO(id: id, originalName: "test.mp3", mimeType: "audio/mpeg", size: 3)
    }
}
private struct Failure: Error, CustomStringConvertible { let description: String }

private final class StubProtocol: URLProtocol {
    static let lock = NSLock()
    static var requests: [URLRequest] = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.lock.lock(); Self.requests.append(request); Self.lock.unlock()
        let data: Data
        if request.url!.path.hasSuffix("/attachment-uploads") {
            data = try! JSONEncoder().encode(AudioUploadTicket(uploadId: "real-ticket", method: "PUT", uploadUrl: URL(string: "https://fra1.digitaloceanspaces.com/test?signature=private")!, headers: ["Content-Type": "audio/mpeg", "Content-Length": "3", "x-amz-acl": "private"], expiresAt: ISO8601.format(.now.addingTimeInterval(900))))
        } else if request.url!.path.hasSuffix("/complete") {
            data = Data("{\"attachment\":{\"id\":\"a\",\"originalName\":\"test.mp3\",\"mimeType\":\"audio/mpeg\",\"size\":3}}".utf8)
        } else { data = Data() }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@main
@MainActor
struct AudioUploadChecks {
    static func main() async throws {
        var checks = 0
        func check(_ result: Bool, _ message: String) throws {
            guard result else { throw Failure(description: message) }; checks += 1
        }
        func wait(_ model: AudioAttachmentUpload, for expected: AudioAttachmentUpload.Phase) async throws {
            for _ in 0..<400 {
                if model.phase == expected { return }
                try await Task.sleep(for: .milliseconds(10))
            }
            throw Failure(description: "Timed out waiting for phase \(expected); got \(model.phase): \(model.errorMessage ?? "")")
        }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("gtd-audio-checks-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let source = directory.appendingPathComponent("Интервью.MP3")
        try Data([1, 2, 3]).write(to: source)
        var staged: AudioUploadFile? = try AudioUploadFile(source: source)
        let privateURL = staged!.url
        try check(staged!.name == "Интервью.MP3" && staged!.size == 3, "Name and byte count are preserved")
        try check(privateURL != source && (try Data(contentsOf: privateURL)) == Data([1, 2, 3]), "Upload uses a private disk copy")
        staged = nil
        try check(!FileManager.default.fileExists(atPath: privateURL.path), "Temporary copy is removed when released")
        let wrong = directory.appendingPathComponent("wrong.wav")
        try Data([1]).write(to: wrong)
        do { _ = try AudioUploadFile(source: wrong); throw Failure(description: "Non-MP3 accepted") }
        catch AudioUploadFailure.invalidFile { checks += 1 }
        let empty = directory.appendingPathComponent("empty.mp3")
        try Data().write(to: empty)
        do { _ = try AudioUploadFile(source: empty); throw Failure(description: "Empty MP3 accepted") }
        catch AudioUploadFailure.invalidFile { checks += 1 }
        let huge = directory.appendingPathComponent("huge.mp3")
        FileManager.default.createFile(atPath: huge.path, contents: nil)
        let handle = try FileHandle(forWritingTo: huge)
        try handle.truncate(atOffset: UInt64(maxAudioAttachmentBytes + 1)); try handle.close()
        do { _ = try AudioUploadFile(source: huge); throw Failure(description: "Oversized MP3 accepted") }
        catch AudioUploadFailure.tooLarge { checks += 1 }

        for mode in ["send", "complete", "expired", "conflict", "storage"] {
            let client = FakeAudioClient()
            await client.configure(send: mode == "send", complete: mode == "complete", expired: mode == "expired", conflict: mode == "conflict", storage: mode == "storage")
            let model = AudioAttachmentUpload()
            var refreshed = 0
            let refresh = { @MainActor in refreshed += 1 }
            model.select(source, taskId: "task", client: client, onUploaded: refresh)
            if mode != "conflict" {
                try await wait(model, for: .failed)
                try check(model.canRetry, "\(mode): original file retained for Retry")
                model.retry(taskId: "task", client: client, onUploaded: refresh)
            }
            try await wait(model, for: .done)
            let counts = await client.counts()
            let expected = mode == "send" ? [1, 2, 1] : mode == "expired" ? [2, 2, 2] : mode == "storage" ? [2, 2, 1] : [1, 1, 2]
            try check(counts == expected, "\(mode): retry preserves upload ticket and avoids duplicate transfer/finalization")
            try check(refreshed == 1, "\(mode): task refresh happens once after success")
        }
        let delayed = FakeAudioClient(); await delayed.configure(delay: true)
        let cancelled = AudioAttachmentUpload()
        cancelled.select(source, taskId: "original-task", client: delayed, onUploaded: {})
        try await wait(cancelled, for: .uploading)
        cancelled.cancel()
        try check(cancelled.phase == .cancelled && cancelled.canRetry, "Cancel keeps a retryable file")
        try await Task.sleep(for: .milliseconds(50))
        try check(await delayed.counts() == [1, 1, 0], "Cancel never starts finalization")
        cancelled.retry(taskId: "original-task", client: delayed, onUploaded: {})
        try await wait(cancelled, for: .done)
        try check(await delayed.counts() == [1, 2, 1], "Retry after cancellation uses the existing ticket")

        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [StubProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://gtd-checks.invalid")!, tokenProvider: { "session-secret" }, session: URLSession(configuration: config), audioSession: URLSession(configuration: config))
        let file = try AudioUploadFile(source: source)
        let ticket = try await api.prepareAudioUpload(taskId: "task", name: file.name, size: file.size)
        try await api.sendAudioFile(file, ticket: ticket, progress: { _ in })
        _ = try await api.completeAudioUpload(id: ticket.uploadId)
        let requests = StubProtocol.requests
        try check(requests.count == 3, "Real API client performs prepare, raw PUT, complete")
        let put = requests.first { $0.httpMethod == "PUT" }!
        try check(put.value(forHTTPHeaderField: "Authorization") == nil && put.value(forHTTPHeaderField: "Cookie") == nil, "GTD credentials never go to Spaces")
        try check(put.value(forHTTPHeaderField: "Content-Length") == "3" && put.value(forHTTPHeaderField: "Content-Type") == "audio/mpeg", "Raw PUT uses signed byte count and MIME")
        try check(requests.filter { $0.httpMethod == "POST" }.allSatisfy { $0.value(forHTTPHeaderField: "Authorization") == "Bearer session-secret" }, "Only GTD endpoints receive authentication")
        let bad = AudioUploadTicket(uploadId: "x", method: "PUT", uploadUrl: URL(string: "https://other.invalid/file")!, headers: ticket.headers, expiresAt: ticket.expiresAt)
        do { _ = try bad.request(size: 3); throw Failure(description: "Untrusted upload host accepted") }
        catch AudioUploadFailure.invalidTicket { checks += 1 }
        var headers = ticket.headers; headers["Authorization"] = "must-not-forward"
        let leaking = AudioUploadTicket(uploadId: "x", method: "PUT", uploadUrl: ticket.uploadUrl, headers: headers, expiresAt: ticket.expiresAt)
        do { _ = try leaking.request(size: 3); throw Failure(description: "Unexpected credential header accepted") }
        catch AudioUploadFailure.invalidTicket { checks += 1 }
        print("Passed \(checks) native audio upload checks")
    }
}
