import AVFoundation
import Foundation
import UIKit
import UserNotifications

@MainActor
enum PomodoroSound {
    nonisolated private static let notificationId = "gtd.pomodoro.done"
    private static let soundName = "pomodoro-done.wav"
    private static var player: AVAudioPlayer?
    private static let centerDelegate = ForegroundDelegate()

    static func prepare() {
        UNUserNotificationCenter.current().delegate = centerDelegate
    }

    static func arm(endsAt: Date, title: String?) {
        prepare()
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
        cancelScheduled()
        let content = UNMutableNotificationContent()
        content.title = "Pomodoro"
        content.body = (title?.isEmpty == false ? title! : "Timer finished")
        content.sound = UNNotificationSound(named: UNNotificationSoundName(soundName))
        let delay = max(1, endsAt.timeIntervalSinceNow)
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: delay, repeats: false)
        let request = UNNotificationRequest(identifier: notificationId, content: content, trigger: trigger)
        UNUserNotificationCenter.current().add(request)
    }

    static func cancelScheduled() {
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [notificationId])
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [notificationId])
    }

    static func playCompleted() {
        cancelScheduled()
        guard UIApplication.shared.applicationState == .active else { return }
        guard let url = Bundle.main.url(forResource: "pomodoro-done", withExtension: "wav") else { return }
        do {
            try AVAudioSession.sharedInstance().setCategory(.playback, options: [.mixWithOthers, .duckOthers])
            try AVAudioSession.sharedInstance().setActive(true)
            player = try AVAudioPlayer(contentsOf: url)
            player?.play()
        } catch {
            // The end cue is optional if audio cannot start.
        }
    }

    private final class ForegroundDelegate: NSObject, UNUserNotificationCenterDelegate {
        func userNotificationCenter(
            _ center: UNUserNotificationCenter,
            willPresent notification: UNNotification
        ) async -> UNNotificationPresentationOptions {
            notification.request.identifier == PomodoroSound.notificationId ? [] : [.banner, .sound]
        }
    }
}
