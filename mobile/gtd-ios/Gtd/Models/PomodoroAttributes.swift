import ActivityKit
import Foundation

struct PomodoroAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var endsAt: Date
        var startedAt: Date?
    }

    var taskTitle: String
}
