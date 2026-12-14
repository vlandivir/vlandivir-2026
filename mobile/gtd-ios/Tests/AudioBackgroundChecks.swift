import Foundation

private struct Failure: Error, CustomStringConvertible { let description: String }
@MainActor
private final class System: AudioSystemControlling {
    var onCommand: ((AudioRemoteCommand) -> Void)?
    var onEvent: ((AudioSystemEvent) -> Void)?
    var item: AudioNowPlaying?
    var activations = 0
    var deactivations = 0
    var fails = false
    func activate() throws { activations += 1; if fails { throw Failure(description: "session refused") } }
    func deactivate() { deactivations += 1 }
    func update(_ item: AudioNowPlaying?) { self.item = item }
    func send(_ command: AudioRemoteCommand) { onCommand?(command) }
    func event(_ event: AudioSystemEvent) { onEvent?(event) }
}
@MainActor
private final class Engine: AudioPlaybackEngine {
    let duration: TimeInterval = 600
    var currentTime: TimeInterval = 0
    var isPlaying = false
    var numberOfLoops = 0
    var didFinish = false
    var onFinished: ((Bool) -> Void)?
    var refusesPlay = false
    func play() -> Bool { isPlaying = !refusesPlay; return isPlaying }
    func pause() { isPlaying = false }
    func stop() { isPlaying = false }
    func finish() { isPlaying = false; didFinish = true; onFinished?(true) }
}
private struct Offline: AudioDownloadClient {
    func downloadAudioAttachment(id: String, to url: URL, expectedSize: Int, progress: @escaping @Sendable (Double) -> Void) async throws { throw URLError(.notConnectedToInternet) }
}
@main
@MainActor
struct AudioBackgroundChecks {
    static func main() async throws {
        var checks = 0
        func check(_ value: Bool, _ description: String) throws {
            guard value else { throw Failure(description: description) }; checks += 1
        }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("gtd-background-checks-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let library = AudioLibrary(root: root)
        func attachment(_ id: String) throws -> GtdAttachmentDTO {
            let file = try library.stagingURL(); try Data([1, 2, 3]).write(to: file)
            let item = GtdAttachmentDTO(id: id, originalName: "Interview-\(id).mp3", mimeType: "audio/mpeg", size: 3)
            try library.commit(file, attachment: item); return item
        }
        let a = try attachment("a"), b = try attachment("b")
        let system = System()
        var engines: [Engine] = []
        let player = AudioPlaybackController(library: library, downloader: Offline(), system: system, makeEngine: { _ in
            let engine = Engine(); engines.append(engine); return engine
        })
        player.open(a)
        try check(player.ready && !player.isPlaying && system.activations == 0 && system.item == nil, "Opening a file doesn't activate audio or claim Now Playing")
        player.play(); player.seek(42); player.setRepeating(true)
        try check(system.activations == 1 && player.isPlaying && engines.last!.numberOfLoops == -1, "Explicit Play activates the session and starts looping audio")
        try check(system.item == AudioNowPlaying(id: "a", title: a.originalName, duration: 600, position: 42, isPlaying: true, repeating: true), "Now Playing publishes title, clock, duration, rate and repeat")
        player.enterBackground()
        try check(player.isPlaying && engines.last!.isPlaying && library.track("a")?.position == 42, "Screen-off/background transition persists without pausing the engine")
        system.send(.play)
        try check(system.activations == 1 && player.isPlaying, "Duplicate remote Play does not toggle or reactivate")
        system.send(.pause)
        try check(!player.isPlaying && system.item?.isPlaying == false && system.deactivations > 0, "Remote Pause stops the clock, updates metadata and releases the session")
        system.send(.pause)
        try check(!player.isPlaying, "Duplicate remote Pause never starts playback")
        system.send(.seek(100)); system.send(.skip(15))
        try check(player.position == 115 && !player.isPlaying, "Remote scrubbing and skip preserve paused state")
        system.send(.skip(-200)); try check(player.position == 0, "Remote backward skip clamps at zero")
        system.send(.seek(999)); try check(player.position == 600, "Remote seek clamps at duration")
        system.send(.seek(.nan)); system.send(.skip(.infinity))
        try check(player.position == 600, "Non-finite remote positions are ignored")
        system.send(.repeatFile(false)); try check(!player.repeating && engines.last!.numberOfLoops == 0, "Remote repeat changes the actual engine and metadata")
        system.send(.toggle); try check(player.isPlaying && player.position == 0, "Headset toggle at the end restarts the file")
        system.send(.toggle); try check(!player.isPlaying, "Headset toggle pauses")

        system.fails = true; player.play()
        try check(!player.isPlaying && !engines.last!.isPlaying && player.errorMessage != nil, "Session activation failure never starts unconfigured audio")
        system.fails = false; player.play(); player.seek(123)
        let beforeInterruption = system.deactivations
        system.event(.interruptionBegan)
        try check(!player.isPlaying && player.position == 123 && system.item?.isPlaying == false, "Interruption pauses and persists the listening point")
        try check(system.deactivations == beforeInterruption, "System interruption doesn't redundantly deactivate its session")
        system.event(.interruptionBegan); system.send(.play)
        try check(!player.isPlaying, "Duplicate interruption and remote Play can't start sound during a call")
        system.event(.interruptionEnded(shouldResume: true))
        try check(player.isPlaying && player.position == 123, "Resumable interruption reactivates and continues only previously playing audio")
        // Reproduce the OS stopping its engine before the notification reaches us.
        engines.last!.pause()
        try await Task.sleep(for: .milliseconds(350))
        try check(!player.isPlaying, "Ticker observes an OS-paused engine before the interruption notification")
        system.event(.interruptionBegan); system.event(.interruptionEnded(shouldResume: true))
        try check(player.isPlaying, "Delayed interruption notification preserves playback intent and resumes safely")
        let activeDeactivations = system.deactivations
        system.event(.interruptionEnded(shouldResume: false))
        try check(player.isPlaying && system.deactivations == activeDeactivations, "A stale interruption end cannot deactivate a current playing session")
        system.event(.interruptionBegan); system.event(.interruptionEnded(shouldResume: false))
        try check(!player.isPlaying, "Missing shouldResume keeps playback paused")
        system.event(.interruptionBegan); system.event(.interruptionEnded(shouldResume: true))
        try check(!player.isPlaying, "An already paused file doesn't start after a call")
        player.play(); system.event(.interruptionBegan); player.pause(); system.event(.interruptionEnded(shouldResume: true))
        try check(!player.isPlaying, "Manual Pause during interruption cancels automatic resumption")
        player.play(); system.event(.routeDisconnected)
        try check(!player.isPlaying && system.item?.isPlaying == false, "Disconnecting headphones or car audio pauses instead of switching to speaker")
        system.event(.interruptionEnded(shouldResume: true))
        try check(!player.isPlaying, "An unmatched interruption end can't resume after disconnect")
        player.play(); system.event(.interruptionBegan); system.event(.routeDisconnected); system.event(.interruptionEnded(shouldResume: true))
        try check(!player.isPlaying, "Route disconnect during a call suppresses subsequent resumption")
        player.play(); system.event(.interruptionBegan); player.open(b); system.event(.interruptionEnded(shouldResume: true))
        try check(player.attachment?.id == "b" && !player.isPlaying && system.item == nil, "Changing files during a call invalidates resume intent and old metadata")
        player.play(); player.seek(77); player.setRepeating(true)
        let engineCount = engines.count
        system.event(.mediaServicesLost)
        try check(!player.ready && !player.isPlaying && system.item == nil && library.track("b")?.position == 77, "Media-server loss stops stale engines, clears controls and preserves progress")
        system.event(.mediaServicesReset)
        try check(player.ready && !player.isPlaying && player.position == 77 && player.repeating && engines.count == engineCount + 1, "Media-server reset rebuilds a paused engine with saved state")
        try check(system.item == nil, "Reset doesn't claim Now Playing or autoplay")
        system.send(.play)
        try check(player.isPlaying && engines.last!.numberOfLoops == -1, "Playback works explicitly after reset")
        engines.last!.finish()
        try check(!player.isPlaying && player.position == 600 && system.item?.isPlaying == false && system.item?.position == 600, "Completion publishes a paused end position")
        engines.last!.refusesPlay = true; player.play()
        try check(!player.isPlaying && player.errorMessage != nil, "An engine refusing Play releases the session without a false playing state")
        engines.last!.refusesPlay = false; player.play(); system.event(.interruptionBegan); player.signOut()
        system.event(.interruptionEnded(shouldResume: true)); system.send(.play)
        try check(player.attachment == nil && library.tracks.isEmpty && system.item == nil && !player.isPlaying, "Sign-out clears controls and late events/commands cannot resume audio")
        system.event(.interruptionBegan) // A queued begin from the old signed-out session.
        let c = try attachment("c"); player.open(c); player.play()
        try check(player.isPlaying, "A late interruption begin after sign-out cannot block the next valid selection")
        player.signOut()
        print("Passed \(checks) background, remote-control and interruption checks")
    }
}
