import Foundation

enum PomodoroClock {
    static let duration: TimeInterval = 25 * 60

    static func elapsed(startedAt: Date, now: Date = .now) -> Int {
        max(0, Int(now.timeIntervalSince(startedAt).rounded(.down)))
    }

    static func remaining(startedAt: Date, now: Date = .now) -> Int {
        max(0, Int(duration) - elapsed(startedAt: startedAt, now: now))
    }

    static func label(seconds: Int) -> String {
        let clamped = max(0, seconds)
        return String(format: "%d:%02d", clamped / 60, clamped % 60)
    }

    static func spentLabel(seconds: Int) -> String {
        let clamped = max(0, seconds)
        if clamped < 60 { return "\(clamped)s" }
        let minutes = clamped / 60
        let rest = clamped % 60
        return rest == 0 ? "\(minutes)m" : "\(minutes)m \(rest)s"
    }

    static func tomatoMarks(done: Int, incompleteSeconds: Int, liveElapsed: Int = 0) -> [TomatoMark] {
        var marks = progressMarks(done: done, incompleteSeconds: incompleteSeconds)
        if liveElapsed > 0 {
            marks.append(sessionMark(liveElapsed: liveElapsed))
        }
        return marks
    }

    static func progressMarks(done: Int, incompleteSeconds: Int) -> [TomatoMark] {
        var marks = Array(repeating: TomatoMark(fill: 1, unfinished: false), count: max(0, done))
        var left = max(0, incompleteSeconds)
        let length = Int(duration)
        while left >= length {
            marks.append(TomatoMark(fill: 1, unfinished: true))
            left -= length
        }
        if left > 0 {
            marks.append(TomatoMark(fill: Double(left) / Double(length), unfinished: true))
        }
        return marks
    }

    static func sessionMark(liveElapsed: Int) -> TomatoMark {
        let length = Int(duration)
        return TomatoMark(
            fill: min(1, Double(max(0, liveElapsed)) / Double(length)),
            unfinished: true
        )
    }

    static func tomatoLabel(done: Int, incompleteSeconds: Int, liveElapsed: Int = 0) -> String {
        var parts: [String] = []
        if done > 0 { parts.append("\(done) done") }
        let unfinished = max(0, incompleteSeconds) + max(0, liveElapsed)
        if unfinished > 0 { parts.append("\(spentLabel(seconds: unfinished)) unfinished") }
        return parts.isEmpty ? "No tomatoes yet" : parts.joined(separator: ", ")
    }
}

struct TomatoMark: Equatable {
    var fill: Double
    var unfinished: Bool
}

struct PomodoroRun: Codable, Equatable {
    var taskId: String
    var clientId: String
    var startedAt: Date
    var title: String?

    init(taskId: String, clientId: String, startedAt: Date, title: String? = nil) {
        self.taskId = taskId
        self.clientId = clientId
        self.startedAt = startedAt
        self.title = title
    }
}

@MainActor
final class PomodoroController: ObservableObject {
    @Published private(set) var run: PomodoroRun?

    private let defaults: UserDefaults
    private let storageKey = "gtd.pomodoro.run"

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        if let data = defaults.data(forKey: storageKey) {
            run = try? JSONDecoder().decode(PomodoroRun.self, from: data)
        }
        if let run {
            PomodoroLiveActivity.sync(run: run, title: run.title)
            if PomodoroClock.remaining(startedAt: run.startedAt) > 0 {
                PomodoroSound.arm(
                    endsAt: run.startedAt.addingTimeInterval(PomodoroClock.duration),
                    title: run.title
                )
            }
        }
    }

    var isRunning: Bool { run != nil }

    func restoreLiveActivity(title: String? = nil) {
        guard let run else { return }
        if let title, !title.isEmpty {
            self.run?.title = title
            persist()
        }
        PomodoroLiveActivity.sync(run: self.run ?? run, title: title ?? run.title)
    }

    func start(taskId: String, title: String, now: Date = .now) {
        guard run == nil else { return }
        run = PomodoroRun(
            taskId: taskId,
            clientId: UUID().uuidString.lowercased(),
            startedAt: now,
            title: title
        )
        persist()
        if let run {
            PomodoroLiveActivity.sync(run: run, title: title)
            PomodoroSound.arm(
                endsAt: run.startedAt.addingTimeInterval(PomodoroClock.duration),
                title: title
            )
        }
    }

    /// Returns a finished or stopped record. Nil means nothing to save.
    func finish(now: Date = .now) -> (taskId: String, clientId: String, outcome: String, elapsedSeconds: Int)? {
        guard let run else { return nil }
        let elapsed = PomodoroClock.elapsed(startedAt: run.startedAt, now: now)
        self.run = nil
        persist()
        PomodoroLiveActivity.end()
        PomodoroSound.cancelScheduled()
        if elapsed >= Int(PomodoroClock.duration) {
            return (run.taskId, run.clientId, "completed", max(elapsed, Int(PomodoroClock.duration)))
        }
        if elapsed < 1 { return nil }
        return (run.taskId, run.clientId, "stopped", elapsed)
    }

    func discardIfTaskChanged(_ taskId: String?) {
        guard let run, run.taskId != taskId else { return }
        self.run = nil
        persist()
        PomodoroLiveActivity.end()
        PomodoroSound.cancelScheduled()
    }

    private func persist() {
        if let run, let data = try? JSONEncoder().encode(run) {
            defaults.set(data, forKey: storageKey)
        } else {
            defaults.removeObject(forKey: storageKey)
        }
    }
}
