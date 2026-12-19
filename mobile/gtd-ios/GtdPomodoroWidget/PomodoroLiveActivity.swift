import ActivityKit
import SwiftUI
import WidgetKit

struct PomodoroLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: PomodoroAttributes.self) { context in
            HStack(spacing: 12) {
                Text("🍅")
                    .font(.title2)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Pomodoro")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Text(context.attributes.taskTitle)
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(1)
                }
                Spacer(minLength: 8)
                countdown(until: context.state.endsAt)
                    .font(.title2.monospacedDigit().weight(.semibold))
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
                    countdown(until: context.state.endsAt)
                        .monospacedDigit()
                        .font(.title3.weight(.semibold))
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(context.attributes.taskTitle)
                        .font(.caption)
                        .lineLimit(1)
                }
            } compactLeading: {
                Text("🍅")
            } compactTrailing: {
                countdown(until: context.state.endsAt)
                    .monospacedDigit()
                    .font(.caption.weight(.semibold))
            } minimal: {
                countdown(until: context.state.endsAt)
                    .monospacedDigit()
                    .font(.caption2.weight(.semibold))
            }
        }
    }

    private func countdown(until endsAt: Date) -> Text {
        let start = Date.now
        if endsAt <= start {
            return Text("0:00")
        }
        return Text(timerInterval: start...endsAt, countsDown: true)
    }
}
