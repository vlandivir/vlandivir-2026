import Foundation

/// Standalone checks, using the same expected instants as the backend's snooze tests.
/// Run the swiftc command in README.md from the repository root.
@main
enum SnoozeScheduleChecks {
    struct Failure: Error, CustomStringConvertible {
        let description: String
    }

    static func main() throws {
        let formatter = ISO8601DateFormatter()
        let baseline = "2026-07-31T20:15:00Z"
        let fixtures: [(GtdAction, String, String)] = [
            (.snoozeHour, baseline, "2026-07-31T21:15:00Z"),
            (.snoozeHours2, baseline, "2026-07-31T22:15:00Z"),
            (.snoozeHours4, baseline, "2026-08-01T00:15:00Z"),
            (.snoozeTomorrow, baseline, "2026-08-01T09:00:00Z"),
            (.snoozeDays2, baseline, "2026-08-02T09:00:00Z"),
            (.snoozeDays7, baseline, "2026-08-07T09:00:00Z"),
            (.snoozeDays14, baseline, "2026-08-14T09:00:00Z"),
            (.snoozeDays30, baseline, "2026-08-30T09:00:00Z"),
            (.snoozeMonday, baseline, "2026-08-03T09:00:00Z"),
            (.snoozeTuesday, baseline, "2026-08-04T09:00:00Z"),
            (.snoozeWednesday, baseline, "2026-08-05T09:00:00Z"),
            (.snoozeThursday, baseline, "2026-08-06T09:00:00Z"),
            (.snoozeFriday, baseline, "2026-08-07T09:00:00Z"),
            (.snoozeSaturday, baseline, "2026-08-01T09:00:00Z"),
            (.snoozeSunday, baseline, "2026-08-02T09:00:00Z"),
            (.snoozeMonday, "2026-08-03T08:15:00Z", "2026-08-03T09:00:00Z"),
            (.snoozeMonday, "2026-08-03T09:00:00Z", "2026-08-10T09:00:00Z"),
            (.snoozeEvening, "2026-08-06T10:00:00Z", "2026-08-06T18:00:00Z"),
            (.snoozeEvening, "2026-08-06T18:30:00Z", "2026-08-07T18:00:00Z"),
            (.snoozeEvening, "2026-01-15T10:00:00Z", "2026-01-15T19:00:00Z"),
            // The next evening crosses the spring/fall daylight-saving boundary.
            (.snoozeEvening, "2026-03-28T19:00:00Z", "2026-03-29T18:00:00Z"),
            (.snoozeEvening, "2026-10-24T18:00:00Z", "2026-10-25T19:00:00Z"),
            (.snoozeTomorrow, "2026-12-31T23:30:00Z", "2027-01-01T09:00:00Z"),
        ]

        let originalTimeZone = NSTimeZone.default
        defer { NSTimeZone.default = originalTimeZone }
        var checks = 0
        for zone in ["Europe/Belgrade", "America/Los_Angeles", "Asia/Tokyo", "Pacific/Honolulu"] {
            NSTimeZone.default = TimeZone(identifier: zone)!
            for (action, input, expected) in fixtures {
                let now = formatter.date(from: input)!
                let actual = action.snoozeDate(from: now)
                guard actual == formatter.date(from: expected) else {
                    throw Failure(description: "\(zone) \(action.rawValue): expected \(expected), got \(actual.map(formatter.string) ?? "nil")")
                }
                checks += 1
            }
            let now = formatter.date(from: baseline)!
            for action in GtdAction.snoozePresets {
                guard let date = action.snoozeDate(from: now), date > now else {
                    throw Failure(description: "\(action.rawValue) must return a future date")
                }
                checks += 1
            }
            for action in [GtdAction.complete, .cancel, .rotate] {
                guard action.snoozeDate(from: now) == nil else {
                    throw Failure(description: "\(action.rawValue) is not a snooze action")
                }
                checks += 1
            }
            let expectedWeekdays: Set<GtdAction> = [.snoozeMonday, .snoozeTuesday, .snoozeWednesday, .snoozeThursday, .snoozeFriday, .snoozeSaturday, .snoozeSunday]
            for (input, first) in [
                ("2026-12-15T08:59:59Z", GtdAction.snoozeTuesday),
                ("2026-12-15T09:00:00Z", .snoozeWednesday),
                ("2026-12-15T13:00:00Z", .snoozeWednesday),
                ("2026-12-19T13:00:00Z", .snoozeSunday),
                ("2026-12-31T23:59:59Z", .snoozeFriday),
                ("2026-03-29T08:00:00Z", .snoozeSunday),
            ] {
                let date = formatter.date(from: input)!
                let ordered = GtdAction.chronologicalWeekdays(from: date)
                guard ordered.count == 7, Set(ordered) == expectedWeekdays, ordered.first == first else {
                    throw Failure(description: "\(zone) \(input): invalid weekday order \(ordered)")
                }
                let returns = ordered.map { $0.snoozeDate(from: date)! }
                guard returns[0] > date, zip(returns, returns.dropFirst()).allSatisfy({ $1.timeIntervalSince($0) == 86_400 }) else {
                    throw Failure(description: "\(zone) \(input): weekday dates must be consecutive future instants")
                }
                checks += 2
            }
        }
        print("Snooze schedule: \(checks) checks passed across 4 device time zones.")
    }
}
