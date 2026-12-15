import SwiftUI

struct SnoozeView: View {
    let taskContent: String
    let onSnooze: (GtdAction) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var submittedAction: GtdAction?
    @ScaledMetric(relativeTo: .caption) private var weekdayMinWidth = 44.0

    private let hourActions: [GtdAction] = [.snoozeHour, .snoozeHours2, .snoozeHours4, .snoozeEvening]
    private let dayActions: [GtdAction] = [.snoozeTomorrow, .snoozeDays2, .snoozeDays7, .snoozeDays14, .snoozeDays30]

    var body: some View {
        NavigationStack {
            TimelineView(.periodic(from: .now, by: 60)) { context in
                ScrollView {
                    VStack(alignment: .leading, spacing: 24) {
                        introduction
                        taskPreview
                        optionGroup("Hours", symbol: "clock", actions: hourActions, now: context.date)
                        optionGroup("Days", symbol: "sunrise", actions: dayActions, now: context.date)
                        weekdays(now: context.date)
                    }
                    .padding(20)
                }
                .background(Color(.systemGroupedBackground))
            }
            .navigationTitle("Snooze")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .sensoryFeedback(.selection, trigger: submittedAction)
    }

    private var introduction: some View {
        HStack(spacing: 14) {
            if !dynamicTypeSize.isAccessibilitySize {
                Image(systemName: "moon.zzz.fill")
                    .font(.system(size: 25, weight: .medium))
                    .foregroundStyle(.orange)
                    .frame(width: 54, height: 54)
                    .background(.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 18))
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 5) {
                Text("When should it return?")
                    .font(dynamicTypeSize.isAccessibilitySize ? .headline : .title2.bold())
                if !dynamicTypeSize.isAccessibilitySize {
                    Text("One task at a time. This one can wait.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
            }
        }
    }

    private var taskPreview: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "text.alignleft")
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            Text(taskContent)
                .font(.subheadline)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(14)
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16))
        .accessibilityLabel("Task: \(taskContent)")
    }

    private func groupHeader(_ title: String, symbol: String) -> some View {
        Label(title, systemImage: symbol)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.secondary)
            .accessibilityAddTraits(.isHeader)
    }

    private func optionGroup(_ title: String, symbol: String, actions: [GtdAction], now: Date) -> some View {
        let count = dynamicTypeSize.isAccessibilitySize ? 1 : (dynamicTypeSize >= .xxLarge ? 2 : actions.count)
        return VStack(alignment: .leading, spacing: 10) {
            groupHeader(title, symbol: symbol)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: count), spacing: 8) {
                ForEach(actions) { action in
                    option(action, now: now)
                }
            }
        }
    }

    private func weekdays(now: Date) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            groupHeader("Next 7 days", symbol: "calendar")
            ViewThatFits(in: .horizontal) {
                weekdayRow(now: now)
                ScrollView(.horizontal) {
                    weekdayRow(now: now)
                }
                .scrollIndicators(.visible)
            }
        }
    }

    private func weekdayRow(now: Date) -> some View {
        HStack(spacing: 4) {
            ForEach(GtdAction.chronologicalWeekdays(from: now)) { action in
                option(action, now: now, weekday: true)
                    .frame(minWidth: max(44, weekdayMinWidth))
            }
        }
    }

    private func option(_ action: GtdAction, now: Date, weekday: Bool = false) -> some View {
        let selected = submittedAction == action
        let date = action.snoozeDate(from: now)
        return Button {
            guard submittedAction == nil else { return }
            submittedAction = action
            onSnooze(action)
            dismiss()
        } label: {
            VStack(spacing: 7) {
                Text(weekday ? date?.formatted(.dateTime.weekday(.abbreviated)) ?? shortTitle(for: action) : shortTitle(for: action))
                    .font(weekday ? .caption.weight(.medium) : .caption.weight(.semibold))
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
                    .minimumScaleFactor(0.85)
                if let date {
                    if weekday {
                        Text(date, format: .dateTime.day())
                            .font(.title3.weight(.semibold))
                        Text(date, format: .dateTime.month(.abbreviated))
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                        Text(date, format: .dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits))
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(.secondary)
                    } else {
                        Text(date, format: dateFormat(for: action))
                            .font(.caption2)
                            .foregroundStyle(selected ? Color.white.opacity(0.85) : .secondary)
                    }
                }
            }
            .foregroundStyle(selected ? Color.white : .primary)
            .frame(maxWidth: .infinity, minHeight: weekday ? 96 : 64)
            .padding(.horizontal, 4)
            .padding(.vertical, 4)
            .background(
                selected ? Color.accentColor : Color(.secondarySystemGroupedBackground),
                in: RoundedRectangle(cornerRadius: 14)
            )
            .overlay {
                RoundedRectangle(cornerRadius: 14)
                    .strokeBorder(selected ? Color.accentColor : Color(.separator).opacity(0.25), lineWidth: 1)
            }
            .contentShape(RoundedRectangle(cornerRadius: 14))
        }
        .buttonStyle(.plain)
        .disabled(submittedAction != nil)
        .accessibilityHint("Snoozes immediately. You can undo for a few seconds.")
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(weekday ? date?.formatted(.dateTime.weekday(.wide)) ?? accessibilityTitle(for: action) : accessibilityTitle(for: action))
        .accessibilityValue(date?.formatted(date: .complete, time: .shortened) ?? "")
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("snooze-\(action.rawValue)")
    }

    private func shortTitle(for action: GtdAction) -> String {
        switch action {
        case .snoozeHour: return "1 hour"
        case .snoozeHours2: return "2 hours"
        case .snoozeHours4: return "4 hours"
        case .snoozeMonday: return "Mon"
        case .snoozeTuesday: return "Tue"
        case .snoozeWednesday: return "Wed"
        case .snoozeThursday: return "Thu"
        case .snoozeFriday: return "Fri"
        case .snoozeSaturday: return "Sat"
        case .snoozeSunday: return "Sun"
        default: return action.title
        }
    }

    private func accessibilityTitle(for action: GtdAction) -> String {
        switch action {
        case .snoozeHour, .snoozeHours2, .snoozeHours4, .snoozeDays2, .snoozeDays7, .snoozeDays14, .snoozeDays30:
            return "In \(action.title)"
        default: return action.title
        }
    }

    private func dateFormat(for action: GtdAction) -> Date.FormatStyle {
        hourActions.contains(action) ? .dateTime.hour().minute() : .dateTime.month(.abbreviated).day()
    }
}
