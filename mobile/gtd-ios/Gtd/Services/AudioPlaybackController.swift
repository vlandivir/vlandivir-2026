import Foundation
import Combine
import AVFAudio

enum AudioPlaybackFailure: LocalizedError {
    case invalidDownload, cannotPlay
    var errorDescription: String? {
        switch self {
        case .invalidDownload: return "The audio download is incomplete or too large. Please try again."
        case .cannotPlay: return "This MP3 couldn't be played. Try another audio file."
        }
    }
}

protocol AudioDownloadClient: Sendable {
    func downloadAudioAttachment(id: String, to url: URL, expectedSize: Int, progress: @escaping @Sendable (Double) -> Void) async throws
}

@MainActor
protocol AudioPlaybackEngine: AnyObject {
    var duration: TimeInterval { get }
    var currentTime: TimeInterval { get set }
    var isPlaying: Bool { get }
    var numberOfLoops: Int { get set }
    var didFinish: Bool { get }
    var onFinished: ((Bool) -> Void)? { get set }
    func play() -> Bool
    func pause()
    func stop()
}
@MainActor
final class NativeAudioPlaybackEngine: NSObject, AudioPlaybackEngine, AVAudioPlayerDelegate {
    private let player: AVAudioPlayer
    private(set) var didFinish = false
    var onFinished: ((Bool) -> Void)?
    init(contentsOf url: URL) throws {
        player = try AVAudioPlayer(contentsOf: url)
        super.init()
        player.delegate = self
    }
    var duration: TimeInterval { player.duration }
    var currentTime: TimeInterval {
        get { player.currentTime }
        set { didFinish = false; player.currentTime = newValue }
    }
    var isPlaying: Bool { player.isPlaying }
    var numberOfLoops: Int { get { player.numberOfLoops } set { player.numberOfLoops = newValue } }
    func play() -> Bool { didFinish = false; return player.play() }
    func pause() { player.pause() }
    func stop() { player.stop() }
    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor [weak self] in
            guard let self, !self.player.isPlaying else { return }
            self.didFinish = flag
            self.onFinished?(flag)
        }
    }
    nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        Task { @MainActor [weak self] in self?.onFinished?(false) }
    }
}

@MainActor
final class AudioPlaybackController: ObservableObject {
    @Published private(set) var attachment: GtdAttachmentDTO?
    @Published private(set) var isPlaying = false
    @Published private(set) var loading = false
    @Published private(set) var progress = 0.0
    @Published private(set) var position: TimeInterval = 0
    @Published private(set) var duration: TimeInterval = 0
    @Published private(set) var repeating = false
    @Published private(set) var errorMessage: String?
    let library: AudioLibrary
    private let downloader: any AudioDownloadClient
    private let makeEngine: @MainActor (URL) throws -> any AudioPlaybackEngine
    private var engine: (any AudioPlaybackEngine)?
    private var downloadTask: Task<Void, Never>?
    private var ticker: Task<Void, Never>?
    private var generation = UUID()
    private var lastSave = Date.distantPast

    init(library: AudioLibrary, downloader: any AudioDownloadClient,
         makeEngine: @escaping @MainActor (URL) throws -> any AudioPlaybackEngine = { try NativeAudioPlaybackEngine(contentsOf: $0) }) {
        self.library = library; self.downloader = downloader; self.makeEngine = makeEngine
    }

    var ready: Bool { engine != nil && !loading }
    var availableOffline: Bool { attachment.flatMap { library.fileURL($0.id) } != nil }

    func restore() {
        guard attachment == nil, let id = library.selectedID, let track = library.track(id), library.fileURL(id) != nil else { return }
        open(track.attachment)
    }

    func open(_ item: GtdAttachmentDTO) {
        if attachment?.id == item.id, ready || loading { return }
        persist()
        cancelWork()
        engine?.stop(); engine = nil
        attachment = item; position = 0; duration = 0; repeating = false; isPlaying = false; errorMessage = nil; progress = 0
        if let local = library.fileURL(item.id) {
            do { try prepareEngine(local, attachment: item) }
            catch { errorMessage = error.localizedDescription }
            return
        }
        guard item.size > 0, item.size <= maxAudioAttachmentBytes, item.format == .audio else {
            errorMessage = AudioPlaybackFailure.invalidDownload.localizedDescription
            return
        }
        loading = true
        let version = generation
        downloadTask = Task { [weak self, downloader, library, makeEngine] in
            var staged: URL?
            defer { if let staged { try? FileManager.default.removeItem(at: staged) } }
            do {
                let target = try library.stagingURL(); staged = target
                try await downloader.downloadAudioAttachment(id: item.id, to: target, expectedSize: item.size) { [weak self] value in
                    Task { @MainActor in
                        guard self?.generation == version, self?.loading == true else { return }
                        self?.progress = min(1, max(0, value))
                    }
                }
                try Task.checkCancellation()
                guard let self, self.generation == version else { return }
                // Validate the downloaded file before marking it available offline.
                let validation = try makeEngine(target)
                guard validation.duration.isFinite, validation.duration > 0 else { throw AudioPlaybackFailure.cannotPlay }
                validation.stop()
                try library.commit(target, attachment: item)
                guard let local = library.fileURL(item.id) else { throw AudioPlaybackFailure.invalidDownload }
                try self.prepareEngine(local, attachment: item)
                self.loading = false; self.progress = 1; self.downloadTask = nil
            } catch {
                guard let self, self.generation == version else { return }
                self.loading = false; self.downloadTask = nil
                if Task.isCancelled { return }
                self.errorMessage = error.localizedDescription
            }
        }
    }

    private func prepareEngine(_ file: URL, attachment: GtdAttachmentDTO) throws {
        let player = try makeEngine(file)
        guard player.duration.isFinite, player.duration > 0 else { throw AudioPlaybackFailure.cannotPlay }
        engine = player; duration = player.duration
        let identity = ObjectIdentifier(player)
        player.onFinished = { [weak self] success in
            guard let self, let current = self.engine, ObjectIdentifier(current) == identity, !current.isPlaying else { return }
            self.isPlaying = false
            self.ticker?.cancel(); self.ticker = nil
            if success { current.currentTime = self.duration; self.position = self.duration }
            else { self.errorMessage = AudioPlaybackFailure.cannotPlay.localizedDescription }
            self.persist()
        }
        let track = library.track(attachment.id)
        position = min(max(0, track?.position ?? 0), duration)
        repeating = track?.repeating ?? false
        player.currentTime = position
        player.numberOfLoops = repeating ? -1 : 0
        isPlaying = false
        persist()
    }

    func togglePlayback() {
        guard let engine, !loading else { return }
        if isPlaying { pause(); return }
        if engine.currentTime >= duration - 0.05 { engine.currentTime = 0; position = 0 }
        if engine.play() {
            isPlaying = true; errorMessage = nil
            startTicker()
        } else { errorMessage = AudioPlaybackFailure.cannotPlay.localizedDescription }
    }

    func pause() {
        engine?.pause()
        position = engine?.currentTime ?? position
        isPlaying = false; ticker?.cancel(); ticker = nil
        persist()
    }

    func seek(_ time: TimeInterval) {
        guard let engine, time.isFinite else { return }
        position = min(duration, max(0, time))
        engine.currentTime = position
        persist()
    }

    func setRepeating(_ enabled: Bool) {
        repeating = enabled
        engine?.numberOfLoops = enabled ? -1 : 0
        persist()
    }

    func persist() {
        guard let attachment, engine != nil else { return }
        position = engine?.currentTime ?? position
        do {
            try library.remember(id: attachment.id, position: position, duration: duration, repeating: repeating)
            lastSave = .now
        } catch { errorMessage = "Couldn't save the listening position. \(error.localizedDescription)" }
    }

    func cancelDownload() {
        guard loading else { return }
        cancelWork(); loading = false
        errorMessage = "Download canceled. Tap Retry to download the MP3 again."
    }

    func removeDownload(_ id: String) {
        if attachment?.id == id { stopAndClearSelection() }
        do { try library.remove(id) }
        catch { errorMessage = error.localizedDescription }
    }

    func clearDownloads() {
        stopAndClearSelection()
        do { try library.clear() }
        catch { errorMessage = error.localizedDescription }
    }

    func signOut() { clearDownloads() }

    // Step 4 will enable background playback. Until then, save and pause explicitly.
    func enterBackground() { pause(); cancelDownload() }

    private func stopAndClearSelection() {
        cancelWork(); ticker?.cancel(); ticker = nil
        engine?.stop(); engine = nil
        attachment = nil; isPlaying = false; loading = false; position = 0; duration = 0; repeating = false; errorMessage = nil
    }
    private func cancelWork() {
        generation = UUID(); downloadTask?.cancel(); downloadTask = nil
        ticker?.cancel(); ticker = nil
    }
    private func startTicker() {
        ticker?.cancel()
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
                self?.tick()
            }
        }
    }
    private func tick() {
        guard let engine else { return }
        position = min(duration, max(0, engine.currentTime))
        if !engine.isPlaying {
            isPlaying = false; ticker?.cancel(); ticker = nil
            if engine.didFinish, !repeating { position = duration; engine.currentTime = duration }
            persist()
        } else if Date().timeIntervalSince(lastSave) >= 15 { persist() }
    }
}
