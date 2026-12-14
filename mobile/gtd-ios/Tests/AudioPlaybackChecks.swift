import Foundation

private struct Failure: Error, CustomStringConvertible { let description: String }

@MainActor
private final class FakeEngine: AudioPlaybackEngine {
    var duration: TimeInterval = 600
    var currentTime: TimeInterval = 0
    var isPlaying = false
    var numberOfLoops = 0
    var didFinish = false
    var onFinished: ((Bool) -> Void)?
    var stops = 0
    func play() -> Bool { didFinish = false; isPlaying = true; return true }
    func pause() { isPlaying = false }
    func stop() { isPlaying = false; stops += 1 }
    func finish() { currentTime = 0; didFinish = true; isPlaying = false; onFinished?(true) }
}
private actor FakeDownloader: AudioDownloadClient {
    let bytes = Data([1, 2, 3])
    var calls: [String] = []
    var delayed = Set<String>()
    var offline = false
    var wrongSize = false
    func configure(delayed: Set<String> = [], offline: Bool = false, wrongSize: Bool = false) {
        self.delayed = delayed; self.offline = offline; self.wrongSize = wrongSize
    }
    func count() -> Int { calls.count }
    func downloadAudioAttachment(id: String, to url: URL, expectedSize: Int, progress: @escaping @Sendable (Double) -> Void) async throws {
        calls.append(id)
        if offline { throw URLError(.notConnectedToInternet) }
        if delayed.contains(id) {
            // Intentionally ignore cancellation to exercise stale-completion protection.
            try? await Task.sleep(for: .milliseconds(200))
        }
        progress(0.5)
        try (wrongSize ? Data([1]) : bytes).write(to: url)
        progress(1)
    }
}

@main
@MainActor
struct AudioPlaybackChecks {
    static func main() async throws {
        var checks = 0
        func check(_ condition: Bool, _ message: String) throws {
            guard condition else { throw Failure(description: message) }; checks += 1
        }
        func settled(_ controller: AudioPlaybackController) async throws {
            for _ in 0..<300 {
                if !controller.loading { return }
                try await Task.sleep(for: .milliseconds(10))
            }
            throw Failure(description: "Download did not finish")
        }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("gtd-playback-checks-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let library = AudioLibrary(root: root)
        let downloader = FakeDownloader()
        var engines: [FakeEngine] = []
        let factory: @MainActor (URL) throws -> any AudioPlaybackEngine = { _ in
            let engine = FakeEngine(); engines.append(engine); return engine
        }
        let player = AudioPlaybackController(library: library, downloader: downloader, makeEngine: factory)
        func item(_ id: String = "a", size: Int = 3) -> GtdAttachmentDTO {
            GtdAttachmentDTO(id: id, taskId: "task", originalName: "Interview-\(id).mp3", mimeType: "audio/mpeg", size: size)
        }
        player.open(item())
        try await settled(player)
        try check(player.ready && player.availableOffline && !player.isPlaying, "Opening downloads and prepares audio paused")
        try check(await downloader.count() == 1 && library.tracks.count == 1, "Downloaded once and catalogued")
        try check(library.fileURL("a") != nil && library.totalBytes == 3, "Private disk file and storage size recorded")
        try check(engines.count == 2, "Download is validated before committing and then opened from its permanent path")
        player.togglePlayback()
        try check(player.isPlaying && engines.last!.isPlaying, "Play starts the selected engine")
        player.seek(123)
        player.setRepeating(true)
        try check(engines.last!.numberOfLoops == -1, "Repeat loops this file indefinitely")
        player.open(item())
        let countAfterReopen = await downloader.count()
        try check(player.isPlaying && player.position == 123 && countAfterReopen == 1, "Reopening the same file preserves playback")
        player.pause()
        try check(!player.isPlaying && library.track("a")?.position == 123 && library.track("a")?.repeating == true, "Pause persists position and repeat")

        let reloaded = AudioLibrary(root: root)
        let offline = FakeDownloader(); await offline.configure(offline: true)
        let restored = AudioPlaybackController(library: reloaded, downloader: offline, makeEngine: factory)
        restored.restore()
        try check(restored.ready && restored.position == 123 && restored.repeating && !restored.isPlaying, "Restart restores the file, position and repeat paused")
        try check(await offline.count() == 0, "Restoring downloaded audio makes no network request")
        restored.seek(-10); try check(restored.position == 0, "Seeking clamps negative positions")
        restored.seek(900); try check(restored.position == 600, "Seeking clamps beyond the end")
        restored.seek(.nan); try check(restored.position == 600, "Invalid seek values are ignored")
        restored.setRepeating(false)
        restored.togglePlayback()
        try check(restored.position == 0 && restored.isPlaying, "Play at the end restarts from zero")
        engines.last!.finish()
        try check(!restored.isPlaying && restored.position == 600 && reloaded.track("a")?.position == 600, "Natural completion persists the end position")
        restored.seek(42); restored.togglePlayback(); restored.enterBackground()
        try check(restored.isPlaying && reloaded.track("a")?.position == 42, "Backgrounding saves position and keeps downloaded audio playing")
        restored.pause()

        player.open(item("b"))
        try await settled(player)
        player.togglePlayback()
        try check(engines.filter(\.isPlaying).count == 1, "Only one audio engine plays after switching tracks")
        player.removeDownload("a")
        try check(player.isPlaying && library.fileURL("b") != nil && library.fileURL("a") == nil, "Removing another file keeps the current track playing")
        player.removeDownload("b")
        try check(player.attachment == nil && !player.isPlaying && library.tracks.isEmpty, "Removing the current download stops and clears playback")

        await downloader.configure(offline: true)
        player.open(item("offline")); try await settled(player)
        try check(!player.ready && player.errorMessage != nil && library.tracks.isEmpty, "Offline download failure leaves no fake offline file")
        await downloader.configure()
        player.open(item("offline")); try await settled(player)
        try check(player.ready && library.track("offline") != nil, "Retry after reconnect downloads normally")
        player.clearDownloads()
        await downloader.configure(wrongSize: true)
        player.open(item("wrong")); try await settled(player)
        try check(!player.ready && library.tracks.isEmpty, "Wrong byte count never becomes an offline download")
        await downloader.configure()
        let invalid = AudioPlaybackController(library: library, downloader: downloader)
        invalid.open(item("invalid-mp3")); try await settled(invalid)
        try check(!invalid.ready && invalid.errorMessage != nil && library.tracks.isEmpty, "Undecodable audio is rejected before caching")

        await downloader.configure(delayed: ["slow"])
        player.open(item("slow"))
        try await Task.sleep(for: .milliseconds(20))
        player.open(item("fast")); try await settled(player)
        try await Task.sleep(for: .milliseconds(250))
        try check(player.attachment?.id == "fast" && library.track("slow") == nil && library.track("fast") != nil, "Late canceled download cannot replace a newer track")
        player.clearDownloads()
        player.open(item("slow")); try await Task.sleep(for: .milliseconds(20))
        player.signOut()
        try await Task.sleep(for: .milliseconds(250))
        try check(player.attachment == nil && library.tracks.isEmpty && library.selectedID == nil, "Sign-out clears selection, downloads and preferences")
        let leftovers = try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
        try check(leftovers.allSatisfy { $0.lastPathComponent == "library.json" }, "Late callback after sign-out cannot repopulate disk cache")

        let staged = try library.stagingURL(); try Data([1, 2, 3]).write(to: staged)
        try library.commit(staged, attachment: item("../../outside"))
        try check(library.fileURL("../../outside")!.deletingLastPathComponent().standardizedFileURL.path == root.standardizedFileURL.path, "Attachment identifiers cannot escape the cache directory")
        let orphan = try library.stagingURL(); try Data([4]).write(to: orphan)
        _ = AudioLibrary(root: root)
        try check(!FileManager.default.fileExists(atPath: orphan.path), "Interrupted download fragments are cleaned on restart")
        try FileManager.default.removeItem(at: library.fileURL("../../outside")!)
        let missing = AudioLibrary(root: root)
        try check(missing.tracks.isEmpty && missing.selectedID == nil, "Missing files are pruned from the offline catalog")
        try Data("broken index".utf8).write(to: root.appendingPathComponent("library.json"))
        let corrupted = AudioLibrary(root: root)
        try check(corrupted.errorMessage != nil, "Corrupt catalog is recoverable rather than fatal")
        try corrupted.clear()
        try check(corrupted.errorMessage == nil && AudioLibrary(root: root).tracks.isEmpty, "Clearing downloads repairs a corrupt catalog")
        print("Passed \(checks) playback and offline-library checks")
    }
}
