import SwiftUI

struct PomodoroView: View {
    let task: GtdTaskDTO
    @ObservedObject var pomodoro: PomodoroController
    let onFinished: () -> Void

    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.5)) { context in
            let running = pomodoro.run?.taskId == task.id
            let liveElapsed = running ? PomodoroClock.elapsed(startedAt: pomodoro.run?.startedAt ?? context.date, now: context.date) : 0
            let remaining = running ? PomodoroClock.remaining(startedAt: pomodoro.run?.startedAt ?? context.date, now: context.date) : Int(PomodoroClock.duration)
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .center, spacing: 8) {
                    TomatoMarkView(mark: PomodoroClock.sessionMark(liveElapsed: liveElapsed))
                    Text(PomodoroClock.label(seconds: remaining))
                        .font(.body.monospacedDigit().weight(.semibold))
                        .accessibilityIdentifier("pomodoro-remaining")
                    Spacer(minLength: 0)
                    if running {
                        Button(action: onFinished) {
                            Image(systemName: "stop.fill")
                                .font(.caption.weight(.bold))
                                .frame(width: 32, height: 32)
                        }
                        .buttonStyle(.bordered)
                        .accessibilityLabel("Stop pomodoro")
                        .accessibilityIdentifier("pomodoro-stop")
                    } else {
                        Button {
                            pomodoro.start(taskId: task.id, title: task.content)
                        } label: {
                            Image(systemName: "play.fill")
                                .font(.caption.weight(.bold))
                                .frame(width: 32, height: 32)
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(pomodoro.isRunning)
                        .accessibilityLabel("Start 25 min pomodoro")
                        .accessibilityIdentifier("pomodoro-start")
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityLabel(running ? "Pomodoro timer" : "Pomodoro, 25 minutes")
                TomatoRow(
                    marks: PomodoroClock.progressMarks(
                        done: task.pomodoroCompletedCount ?? 0,
                        incompleteSeconds: task.pomodoroIncompleteSeconds ?? 0
                    ),
                    label: PomodoroClock.tomatoLabel(
                        done: task.pomodoroCompletedCount ?? 0,
                        incompleteSeconds: task.pomodoroIncompleteSeconds ?? 0
                    )
                )
            }
            .onChange(of: PomodoroClock.remaining(startedAt: pomodoro.run?.startedAt ?? context.date, now: context.date)) { _, remaining in
                if pomodoro.run?.taskId == task.id, remaining == 0 {
                    onFinished()
                }
            }
        }
        .accessibilityElement(children: .contain)
    }
}

struct TomatoRow: View {
    let marks: [TomatoMark]
    let label: String

    var body: some View {
        if marks.isEmpty {
            EmptyView()
        } else {
            TomatoWrap(spacing: 4) {
                ForEach(Array(marks.enumerated()), id: \.offset) { _, mark in
                    TomatoMarkView(mark: mark)
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(label)
        }
    }
}

struct TomatoMarkView: View {
    let mark: TomatoMark

    var body: some View {
        let fill = min(1, max(0, mark.fill))
        ZStack {
            Image(fill >= 0.999 ? "TomatoBodyRipe" : "TomatoBodyPale")
                .resizable()
                .scaledToFit()
            if fill > 0 && fill < 0.999 {
                Image("TomatoBodyRipe")
                    .resizable()
                    .scaledToFit()
                    .mask {
                        GeometryReader { geo in
                            let bodyTop = geo.size.height * 28 / 128
                            let bodyBottom = geo.size.height * 120 / 128
                            let bodyHeight = bodyBottom - bodyTop
                            VStack(spacing: 0) {
                                Spacer(minLength: 0)
                                Rectangle()
                                    .frame(height: bodyHeight * fill)
                                Color.clear
                                    .frame(height: max(0, geo.size.height - bodyBottom))
                            }
                        }
                    }
            }
            Image("TomatoCalyx")
                .resizable()
                .scaledToFit()
        }
        .frame(width: 32, height: 32)
        .accessibilityHidden(true)
    }
}

private struct TomatoWrap: Layout {
    var spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        layout(proposal: proposal, subviews: subviews).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let placed = layout(proposal: ProposedViewSize(width: bounds.width, height: bounds.height), subviews: subviews)
        for (index, origin) in placed.origins.enumerated() {
            subviews[index].place(
                at: CGPoint(x: bounds.minX + origin.x, y: bounds.minY + origin.y),
                proposal: .unspecified
            )
        }
    }

    private func layout(proposal: ProposedViewSize, subviews: Subviews) -> (size: CGSize, origins: [CGPoint]) {
        let maxWidth = proposal.width ?? .infinity
        var origins: [CGPoint] = []
        var x: CGFloat = 0
        var y: CGFloat = 0
        var rowHeight: CGFloat = 0
        var width: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > 0 && x + size.width > maxWidth {
                x = 0
                y += rowHeight + spacing
                rowHeight = 0
            }
            origins.append(CGPoint(x: x, y: y))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
            width = max(width, x - spacing)
        }
        return (CGSize(width: width, height: subviews.isEmpty ? 0 : y + rowHeight), origins)
    }
}
