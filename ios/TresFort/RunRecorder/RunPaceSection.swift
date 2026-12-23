import SwiftUI

/// The top of a run that was partly walked (docs/plans/run-detail-charts P9,
/// mock option A "running pace first"): the pace of what was run, the run's
/// shape, each part, then the whole workout, so nothing recorded is hidden.
struct RunPaceSection: View {
    let summary: RunPaceSummary
    let wholeSeconds: Double
    let wholeMeters: Double
    let unit: RunDistanceUnit
    /// Off when a planned run's own laps list the same stretches.
    var showsParts = true

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let running = summary.running, let pace = running.paceText(unit) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("RUNNING PACE")
                        .font(Theme.mono(11, .bold)).tracking(2)
                        .foregroundStyle(Theme.muted)
                    Text(pace)
                        .font(Theme.number(40))
                        .foregroundStyle(Theme.text)
                        .monospacedDigit()
                        .lineLimit(1).minimumScaleFactor(0.6)
                    Text("\(RunLapRow.distance(running.meters, unit: unit)) in \(RunFormat.duration(running.seconds))")
                        .font(Theme.mono(13))
                        .foregroundStyle(Theme.muted)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("activity.runningPace")
            }
            if showsParts, summary.parts.count > 1 {
                RunLapsView(rows: Self.rows(summary.parts, unit: unit), title: nil, id: "activity.runParts")
            }
            VStack(alignment: .leading, spacing: 2) {
                Text("WHOLE WORKOUT")
                    .font(Theme.mono(9, .bold)).tracking(1)
                    .foregroundStyle(Theme.muted)
                Text(Self.whole(seconds: wholeSeconds, meters: wholeMeters, unit: unit))
                    .font(Theme.mono(15, .bold))
                    .foregroundStyle(Theme.text)
                    .monospacedDigit()
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.surface2)
            .clipShape(RoundedRectangle(cornerRadius: 10))
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("activity.wholeWorkout")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// "4.50 mi · 43:40 · 9:42 /mi"
    static func whole(seconds: Double, meters: Double, unit: RunDistanceUnit) -> String {
        var out = [RunLapRow.distance(meters, unit: unit), RunFormat.duration(seconds)]
        if let pace = RunPaceSummary.Effort(seconds: seconds, meters: meters).paceText(unit) { out.append(pace) }
        return out.joined(separator: " · ")
    }

    /// The parts as laps read: a run in the accent color, a walk dimmed.
    static func rows(_ parts: [RunPart], unit: RunDistanceUnit) -> [RunLapRow] {
        parts.enumerated().map { index, part in
            let title = RunPaceSummary.title(index, of: parts)
            let effort = RunPaceSummary.Effort(seconds: part.moving_s, meters: part.distance_m)
            let pace = title == "Break" ? nil : effort.pace(unit)
            let paceText = title == "Break" ? nil : effort.paceText(unit)
            let details = [RunLapRow.distance(part.distance_m, unit: unit), RunFormat.duration(part.moving_s)]
            return RunLapRow(id: index, kind: part.kind == .run ? .work : nil, title: title, note: nil,
                             figures: (details + [paceText].compactMap { $0 }).joined(separator: " · "),
                             target: nil, verdict: nil, pace: pace, movingSeconds: part.moving_s,
                             paceText: paceText, details: details.joined(separator: " · "))
        }
    }
}

/// The member's correction under a run Tres Fort found walking in: lead with
/// the whole workout's pace, or go back to the running pace. Nothing for a
/// run with no walking in it.
struct RunPaceBasisButton: View {
    let activity: ExternalActivity
    /// Saves the choice; nil when saved, else a message to show.
    let save: (_ whole: Bool) async -> String?

    @State private var saving = false
    @State private var error: String?

    static func title(_ activity: ExternalActivity) -> String? {
        guard let found = RunPaceSummary(parts: activity.storedRunParts) else { return nil }
        if activity.pace_basis == "whole" {
            return found.isWalk ? "Show this as a walk" : "Lead with running pace"
        }
        return found.isWalk ? "This was a run" : "Not a walk? Lead with the whole workout"
    }

    var body: some View {
        if let title = Self.title(activity) {
            VStack(alignment: .leading, spacing: 4) {
                Button {
                    Task {
                        saving = true
                        error = await save(activity.pace_basis != "whole")
                        saving = false
                    }
                } label: {
                    Text(title)
                        .font(.footnote.weight(.semibold))
                        .multilineTextAlignment(.leading)
                        .frame(minHeight: 44)
                }
                .buttonStyle(.plain)
                .foregroundStyle(Theme.muted)
                .disabled(saving)
                .accessibilityIdentifier("activity.paceBasis")
                if let error {
                    Text(error)
                        .font(.caption)
                        .foregroundStyle(Theme.danger)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }
}
