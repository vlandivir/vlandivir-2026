import Foundation

private struct Failure: Error, CustomStringConvertible { let description: String }
private final class ProgressValues: @unchecked Sendable {
    private let lock = NSLock()
    private var values: [Double] = []
    func add(_ value: Double) { lock.lock(); values.append(value); lock.unlock() }
    func snapshot() -> [Double] { lock.lock(); defer { lock.unlock() }; return values }
}

@main
@MainActor
struct AudioDownloadChecks {
    static func main() async throws {
        guard CommandLine.arguments.count == 2 else { throw Failure(description: "Pass a small test MP3 path; start the isolated download fixture on 127.0.0.1:5193") }
        let sample = URL(fileURLWithPath: CommandLine.arguments[1])
        let bytes = try Data(contentsOf: sample)
        var checks = 0
        func check(_ condition: Bool, _ message: String) throws { guard condition else { throw Failure(description: message) }; checks += 1 }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("gtd-download-checks-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let cache = AudioLibrary(root: root)
        let api = APIClient(baseURL: URL(string: "http://127.0.0.1:5193")!, tokenProvider: { "download-session" })
        let progress = ProgressValues()
        let staged = try cache.stagingURL()
        try await api.downloadAudioAttachment(id: "good", to: staged, expectedSize: bytes.count, progress: { progress.add($0) })
        let downloaded = try Data(contentsOf: staged)
        try check(downloaded == bytes, "Authenticated download preserves the original MP3 on disk")
        try check(progress.snapshot().allSatisfy { $0 >= 0 && $0 <= 1 } && !progress.snapshot().isEmpty, "Disk download reports bounded progress")
        let attachment = GtdAttachmentDTO(id: "good", originalName: "interview.mp3", mimeType: "audio/mpeg", size: bytes.count)
        try cache.commit(staged, attachment: attachment)
        let player = AudioPlaybackController(library: cache, downloader: api)
        player.open(attachment)
        try check(player.ready && player.duration > 0 && player.duration < 10 && !player.isPlaying, "Native AVAudioPlayer decodes the actual MP3 and opens paused")
        player.seek(player.duration / 2); player.setRepeating(true); player.persist()
        let restored = AudioPlaybackController(library: AudioLibrary(root: root), downloader: api)
        restored.restore()
        try check(restored.ready && restored.repeating && !restored.isPlaying && abs(restored.position - player.position) < 0.1, "Actual MP3 restores position and repeat without autoplay")
        for id in ["short", "unauthorized", "missing", "redirect"] {
            let file = try cache.stagingURL()
            do {
                try await api.downloadAudioAttachment(id: id, to: file, expectedSize: bytes.count, progress: { _ in })
                throw Failure(description: "Unexpected successful download: \(id)")
            } catch is Failure { throw Failure(description: "Unexpected successful download: \(id)") }
            catch { try check(!FileManager.default.fileExists(atPath: file.path), "\(id): failed response never becomes a cached file") }
        }
        let excessive = try cache.stagingURL()
        do {
            try await api.downloadAudioAttachment(id: "good", to: excessive, expectedSize: 1, progress: { _ in })
            throw Failure(description: "Oversized response was accepted")
        } catch AudioPlaybackFailure.invalidDownload { checks += 1 }
        try check(!FileManager.default.fileExists(atPath: excessive.path), "Over-limit response is not moved into the library")
        let cancelled = try cache.stagingURL()
        let task = Task { try await api.downloadAudioAttachment(id: "slow", to: cancelled, expectedSize: bytes.count, progress: { _ in }) }
        try await Task.sleep(for: .milliseconds(50)); task.cancel()
        do { try await task.value; throw Failure(description: "Canceled transfer completed") }
        catch is Failure { throw Failure(description: "Canceled transfer completed") }
        catch { try check(!FileManager.default.fileExists(atPath: cancelled.path), "Cancel leaves no offline file") }
        let (stats, _) = try await URLSession.shared.data(from: URL(string: "http://127.0.0.1:5193/stats")!)
        let json = try JSONSerialization.jsonObject(with: stats) as! [String: Int]
        try check(json["redirects"] == 0, "Authenticated audio download never follows redirects")
        try check((json["authorized"] ?? 0) >= 7, "Audio requests carry authentication only to the API endpoint")
        try check(cache.tracks.count == 1 && cache.fileURL("good") != nil, "Failed transfers preserve the existing offline recording")
        player.signOut(); restored.signOut()
        print("Passed \(checks) real disk-download and native MP3 checks")
    }
}
