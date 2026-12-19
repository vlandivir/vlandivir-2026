import ActivityKit
import SwiftUI
import WidgetKit

struct PomodoroLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: PomodoroAttributes.self) { context in
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 12) {
                    Text("🍅")
                        .font(.title2)
                    Text("Pomodoro")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Spacer(minLength: 8)
                    countdown(for: context.state)
                        .font(.title2.monospacedDigit().weight(.semibold))
                        .minimumScaleFactor(0.7)
                }
                Text(context.attributes.taskTitle)
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(16)
            .activityBackgroundTint(Color.black.opacity(0.35))
            .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Text("🍅")
                }
                DynamicIslandExpandedRegion(.trailing) {
                    countdown(for: context.state)
                        .monospacedDigit()
                        .font(.title3.weight(.semibold))
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(context.attributes.taskTitle)
                        .font(.caption)
                        .lineLimit(2)
                }
            } compactLeading: {
                Text("🍅")
            } compactTrailing: {
                countdown(for: context.state)
                    .monospacedDigit()
                    .font(.caption.weight(.semibold))
                    .minimumScaleFactor(0.6)
            } minimal: {
                countdown(for: context.state)
                    .monospacedDigit()
                    .font(.caption2.weight(.semibold))
                    .minimumScaleFactor(0.5)
            }
        }
    }

    private func countdown(for state: PomodoroAttributes.ContentState) -> Text {
        let start = state.startedAt ?? state.endsAt.addingTimeInterval(-25 * 60)
        if state.endsAt <= start {
            return Text("0:00")
        }
        return Text(timerInterval: start...state.endsAt, countsDown: true, showsHours: false)
    }
}
