import Foundation

extension GtdAction {
    static func chronologicalWeekdays(from now: Date) -> [GtdAction] {
        [GtdAction.snoozeMonday, .snoozeTuesday, .snoozeWednesday, .snoozeThursday,
         .snoozeFriday, .snoozeSaturday, .snoozeSunday].sorted {
            $0.snoozeDate(from: now)! < $1.snoozeDate(from: now)!
        }
    }

    /// Match the API's schedule: elapsed hours, 09:00 UTC mornings, and 20:00 Berlin evenings.
    func snoozeDate(from now: Date) -> Date? {
        switch self {
        case .snoozeHour: return now.addingTimeInterval(3_600)
        case .snoozeHours2: return now.addingTimeInterval(7_200)
        case .snoozeHours4: return now.addingTimeInterval(14_400)
        case .snoozeEvening:
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = TimeZone(identifier: "Europe/Berlin")!
            return calendar.nextDate(
                after: now,
                matching: DateComponents(hour: 20, minute: 0, second: 0),
                matchingPolicy: .nextTime
            )
        default: break
        }

        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let days: Int?
        switch self {
        case .snoozeTomorrow: days = 1
        case .snoozeDays2: days = 2
        case .snoozeDays7: days = 7
        case .snoozeDays14: days = 14
        case .snoozeDays30: days = 30
        default: days = nil
        }
        if let days {
            return calendar.date(
                byAdding: DateComponents(day: days, hour: 9),
                to: calendar.startOfDay(for: now)
            )
        }

        let weekday: Int
        switch self {
        case .snoozeSunday: weekday = 1
        case .snoozeMonday: weekday = 2
        case .snoozeTuesday: weekday = 3
        case .snoozeWednesday: weekday = 4
        case .snoozeThursday: weekday = 5
        case .snoozeFriday: weekday = 6
        case .snoozeSaturday: weekday = 7
        default: return nil
        }
        return calendar.nextDate(
            after: now,
            matching: DateComponents(hour: 9, minute: 0, second: 0, weekday: weekday),
            matchingPolicy: .nextTime
        )
    }
}
