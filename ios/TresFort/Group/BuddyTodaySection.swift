import SwiftUI

private extension BuddyState {
    /// The ask belongs to a person and their whole day, never a single
    /// workout row. Use the member day the server actually returned.
    func myBuddies(on date: String) -> [BuddyPair] {
        pairs.filter { $0.role == .member && $0.status == .active && $0.calendar?.date == date }
    }
}

struct BuddyTodaySection: View {
    @EnvironmentObject private var buddies: BuddyModel
    let today: String

    var body: some View {
        let state = buddies.state
        let mine = state.myBuddies(on: today).filter { pair in
            pair.calendar?.today.status == .planned || state.updates.contains {
                $0.pairID == pair.id && $0.kind == .nudge && ($0.day == today || pair.canReply(to: $0))
            }
        }

        BuddyNotificationFeedback()
        if !mine.isEmpty || (buddies.error != nil && !buddies.refreshFailed) || buddies.notice != nil {
            VStack(alignment: .leading, spacing: 4) {
                TodaySectionLabel(text: "BUDDIES").accessibilityAddTraits(.isHeader)
                if buddies.error != nil || buddies.isSaving || mine.isEmpty {
                    BuddyActionStatus()
                }
                ForEach(mine) { pair in
                    if pair.id != mine.first?.id { Divider().padding(.vertical, 4) }
                    BuddyReplies(pair: pair, compact: true)
                    if pair.calendar?.today.status == .planned {
                        BuddyAskButton(pair: pair, today: today)
                        Text(stake(pair)).font(.footnote).foregroundStyle(Theme.muted)
                    }
                }
            }
            .buddyCard()
        }
    }

    private func stake(_ pair: BuddyPair) -> String {
        guard pair.settings.missed else { return "Missed workout alerts are off for \(pair.name)." }
        let time = ScheduleTimes.display(pair.settings.hour * 60)
        return "\(pair.name) hears around \(time) tomorrow if you miss today’s workout."
    }
}

/// Today's ••• menu offers the same one-per-day action as the card.
struct BuddyAskChoices: View {
    @EnvironmentObject private var buddies: BuddyModel
    let today: String

    var body: some View {
        let mine = buddies.state.myBuddies(on: today).filter { $0.calendar?.today.status == .planned }
        if !mine.isEmpty || buddies.canRetry {
            Section("Buddies") {
                BuddyActionStatus()
                ForEach(mine) { pair in
                    BuddyAskButton(pair: pair, today: today)
                }
            }
        }
    }
}

private struct BuddyAskButton: View {
    @EnvironmentObject private var buddies: BuddyModel
    let pair: BuddyPair
    let today: String

    var body: some View {
        if pair.askedToday {
            Label("You asked \(pair.name) for a push", systemImage: "checkmark.circle")
                .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.done)
        } else {
            Button {
                Task { await buddies.send(.ask(pairID: pair.id, day: today)) }
            } label: {
                Label("Ask \(pair.name) for a push", systemImage: "hand.wave")
                    .font(.subheadline.weight(.semibold))
                    .frame(minHeight: 44)
            }
            .disabled(!buddies.canSend)
            .accessibilityIdentifier("buddies.ask.\(pair.id)")
        }
    }
}
