import ActivityKit
import Foundation

enum PomodoroLiveActivity {
    static func sync(run: PomodoroRun, title: String?) {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        let endsAt = run.startedAt.addingTimeInterval(PomodoroClock.duration)
        let attributes = PomodoroAttributes(taskTitle: title?.isEmpty == false ? title! : "Pomodoro")
        let state = PomodoroAttributes.ContentState(endsAt: endsAt, startedAt: run.startedAt)
        let content = ActivityContent(state: state, staleDate: endsAt)

        if let current = Activity<PomodoroAttributes>.activities.first {
            Task { await current.update(content) }
            return
        }

        do {
            _ = try Activity.request(attributes: attributes, content: content, pushType: nil)
        } catch {
            // Lock Screen timers stay optional if Live Activities are unavailable.
        }
    }

    static func end() {
        let activities = Activity<PomodoroAttributes>.activities
        guard !activities.isEmpty else { return }
        Task {
            for activity in activities {
                await activity.end(nil, dismissalPolicy: .immediate)
            }
        }
    }
}
