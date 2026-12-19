import SwiftUI

struct PomodoroView: View {
    let task: GtdTaskDTO
    @ObservedObject var pomodoro: PomodoroController
    let onFinished: () -> Void

    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.5)) { context in
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text(summary)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    Spacer()
                    if let run = pomodoro.run, run.taskId == task.id {
                        Text(PomodoroClock.label(seconds: PomodoroClock.remaining(startedAt: run.startedAt, now: context.date)))
                            .font(.title3.monospacedDigit().weight(.semibold))
                            .accessibilityIdentifier("pomodoro-remaining")
                    }
                }
                if pomodoro.run?.taskId == task.id {
                    Button("Stop timer") {
                        onFinished()
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("pomodoro-stop")
                } else {
                    Button("Start 25 min") {
                        pomodoro.start(taskId: task.id)
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(pomodoro.isRunning)
                    .accessibilityIdentifier("pomodoro-start")
                }
            }
            .onChange(of: PomodoroClock.remaining(startedAt: pomodoro.run?.startedAt ?? context.date, now: context.date)) { _, remaining in
                if pomodoro.run?.taskId == task.id, remaining == 0 {
                    onFinished()
                }
            }
        }
        .accessibilityElement(children: .contain)
    }

    private var summary: String {
        let done = task.pomodoroCompletedCount ?? 0
        let spent = task.pomodoroIncompleteSeconds ?? 0
        if done == 0 && spent == 0 { return "Pomodoro" }
        if spent == 0 { return "Pomodoro · \(done) done" }
        return "Pomodoro · \(done) done · \(PomodoroClock.spentLabel(seconds: spent)) unfinished"
    }
}
