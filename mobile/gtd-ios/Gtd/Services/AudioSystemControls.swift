import Foundation

struct AudioNowPlaying: Equatable {
    let id: String
    let title: String
    let duration: TimeInterval
    let position: TimeInterval
    let isPlaying: Bool
    let repeating: Bool
}

enum AudioRemoteCommand: Sendable {
    case play, pause, toggle, seek(TimeInterval), skip(TimeInterval), repeatFile(Bool)
}

enum AudioSystemEvent: Sendable {
    case interruptionBegan, interruptionEnded(shouldResume: Bool)
    case routeDisconnected, mediaServicesLost, mediaServicesReset
}

@MainActor
protocol AudioSystemControlling: AnyObject {
    var onCommand: ((AudioRemoteCommand) -> Void)? { get set }
    var onEvent: ((AudioSystemEvent) -> Void)? { get set }
    func activate() throws
    func deactivate()
    func update(_ item: AudioNowPlaying?)
}

@MainActor
func makeAudioSystemControls() -> any AudioSystemControlling {
    #if os(iOS)
    return IOSAudioSystemControls()
    #else
    return NoopAudioSystemControls()
    #endif
}

// Standalone macOS checks don't take over the host's audio session or media keys.
@MainActor
private final class NoopAudioSystemControls: AudioSystemControlling {
    var onCommand: ((AudioRemoteCommand) -> Void)?
    var onEvent: ((AudioSystemEvent) -> Void)?
    func activate() throws {}
    func deactivate() {}
    func update(_ item: AudioNowPlaying?) {}
}

#if os(iOS)
import AVFAudio
import MediaPlayer
import UIKit

/// Commands can arrive off the main thread. A ticket invalidates queued commands
/// when Now Playing is cleared (switching files, removal, sign-out).
private final class AudioCommandGate: @unchecked Sendable {
    private let lock = NSLock()
    private var id: String?
    private var ticket = UUID()
    func update(id: String?) {
        lock.lock(); defer { lock.unlock() }
        if self.id != id { ticket = UUID(); self.id = id }
    }
    func current() -> UUID? { lock.lock(); defer { lock.unlock() }; return id == nil ? nil : ticket }
    func accepts(_ value: UUID) -> Bool { lock.lock(); defer { lock.unlock() }; return id != nil && ticket == value }
}

@MainActor
final class IOSAudioSystemControls: AudioSystemControlling {
    var onCommand: ((AudioRemoteCommand) -> Void)?
    var onEvent: ((AudioSystemEvent) -> Void)?
    private let session = AVAudioSession.sharedInstance()
    private let center = MPRemoteCommandCenter.shared()
    private let gate = AudioCommandGate()
    private var targets: [(MPRemoteCommand, Any)] = []
    private var observers: [NSObjectProtocol] = []
    // Reuse one artwork object instead of decoding the icon on each clock update.
    private let artwork: MPMediaItemArtwork? = UIImage(named: "AudioArtwork").map { image in
        MPMediaItemArtwork(boundsSize: image.size) { size in
            image.preparingThumbnail(of: size) ?? image
        }
    }

    init() {
        register(center.playCommand) { _ in .play }
        register(center.pauseCommand) { _ in .pause }
        register(center.stopCommand) { _ in .pause }
        register(center.togglePlayPauseCommand) { _ in .toggle }
        register(center.changePlaybackPositionCommand) { event in
            guard let event = event as? MPChangePlaybackPositionCommandEvent, event.positionTime.isFinite else { return nil }
            return .seek(event.positionTime)
        }
        center.skipForwardCommand.preferredIntervals = [15]
        center.skipBackwardCommand.preferredIntervals = [15]
        register(center.skipForwardCommand) { event in
            guard let event = event as? MPSkipIntervalCommandEvent, event.interval.isFinite else { return nil }
            return .skip(abs(event.interval))
        }
        register(center.skipBackwardCommand) { event in
            guard let event = event as? MPSkipIntervalCommandEvent, event.interval.isFinite else { return nil }
            return .skip(-abs(event.interval))
        }
        register(center.changeRepeatModeCommand) { event in
            guard let event = event as? MPChangeRepeatModeCommandEvent else { return nil }
            return .repeatFile(event.repeatType != .off)
        }
        center.nextTrackCommand.isEnabled = false
        center.previousTrackCommand.isEnabled = false
        center.seekForwardCommand.isEnabled = false
        center.seekBackwardCommand.isEnabled = false
        center.changePlaybackRateCommand.isEnabled = false
        center.changeShuffleModeCommand.isEnabled = false
        observe(AVAudioSession.interruptionNotification) { notification in
            guard let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: raw) else { return nil }
            if type == .began { return .interruptionBegan }
            let options = notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            return .interruptionEnded(shouldResume: AVAudioSession.InterruptionOptions(rawValue: options).contains(.shouldResume))
        }
        observe(AVAudioSession.routeChangeNotification) { notification in
            guard let reason = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
                  reason == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue else { return nil }
            return .routeDisconnected
        }
        observe(AVAudioSession.mediaServicesWereLostNotification) { _ in .mediaServicesLost }
        observe(AVAudioSession.mediaServicesWereResetNotification) { _ in .mediaServicesReset }
        update(nil)
    }

    func activate() throws {
        // Playback routes to Bluetooth/AirPlay normally, ignores the silent switch,
        // and doesn't mix with another music player. Never request microphone access.
        try session.setCategory(.playback, mode: .default, policy: .longFormAudio, options: [])
        try session.setActive(true)
    }
    func deactivate() { try? session.setActive(false, options: .notifyOthersOnDeactivation) }

    func update(_ item: AudioNowPlaying?) {
        gate.update(id: item?.id)
        for (command, _) in targets { command.isEnabled = item != nil }
        guard let item else { MPNowPlayingInfoCenter.default().nowPlayingInfo = nil; return }
        center.changeRepeatModeCommand.currentRepeatType = item.repeating ? .one : .off
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: item.title,
            MPMediaItemPropertyArtist: "GTD",
            MPMediaItemPropertyPlaybackDuration: item.duration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: item.position,
            MPNowPlayingInfoPropertyPlaybackRate: item.isPlaying ? 1.0 : 0.0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
            MPNowPlayingInfoPropertyIsLiveStream: false,
        ]
        if let artwork { info[MPMediaItemPropertyArtwork] = artwork }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    private func register(_ command: MPRemoteCommand, map: @escaping @Sendable (MPRemoteCommandEvent) -> AudioRemoteCommand?) {
        let gate = gate
        let target = command.addTarget { [weak self] event in
            guard let action = map(event) else { return .commandFailed }
            guard let ticket = gate.current() else { return .noSuchContent }
            Task { @MainActor [weak self] in
                guard gate.accepts(ticket) else { return }
                self?.onCommand?(action)
            }
            return .success
        }
        targets.append((command, target))
    }
    private func observe(_ name: Notification.Name, map: @escaping @Sendable (Notification) -> AudioSystemEvent?) {
        observers.append(NotificationCenter.default.addObserver(forName: name, object: session, queue: nil) { [weak self] notification in
            guard let event = map(notification) else { return }
            Task { @MainActor [weak self] in self?.onEvent?(event) }
        })
    }
    deinit {
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        for (command, target) in targets { command.removeTarget(target) }
    }
}
#endif
