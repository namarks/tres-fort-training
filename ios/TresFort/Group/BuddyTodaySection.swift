import SwiftUI

private extension BuddyState {
    /// The ask belongs to a person and their whole day, never a single
    /// workout row. Use the member day the server actually returned.
    func myBuddies(on date: String) -> [BuddyPair] {
        pairs.filter { $0.role == .member && $0.status == .active && $0.calendar?.date == date }
    }
}

/// A mutual connection has two directions. Only pushes addressed to the
/// signed-in member belong on Today. Preserve the same newest-first order
/// BuddyNotification uses to decide which push opens here.
struct TodayBuddy: Identifiable {
    let pair: BuddyPair
    let pending: [BuddyUpdate]
    let message: BuddyUpdate?
    var id: String { pair.id }
    var planned: Bool { pair.calendar?.today.status == .planned }

    static func rows(in state: BuddyState, on today: String) -> [TodayBuddy] {
        state.myBuddies(on: today).compactMap { pair in
            let nudges = state.updates.filter { $0.pairID == pair.id && $0.kind == .nudge }
            let pending = nudges.filter(pair.canReply)
            let message = pending.first ?? nudges.first { $0.day == today }
            guard pair.calendar?.today.status == .planned || message != nil else { return nil }
            return TodayBuddy(pair: pair, pending: pending, message: message)
        }
    }
}

struct BuddyTodaySection: View {
    @EnvironmentObject private var buddies: BuddyModel
    let today: String

    var body: some View {
        let mine = TodayBuddy.rows(in: buddies.state, on: today)

        BuddyNotificationFeedback()
        if !mine.isEmpty || (buddies.error != nil && !buddies.refreshFailed) || buddies.notice != nil {
            VStack(alignment: .leading, spacing: 4) {
                if buddies.error != nil || buddies.isSaving || mine.isEmpty {
                    BuddyActionStatus()
                }
                ForEach(mine) { row in
                    if row.id != mine.first?.id { Divider() }
                    TodayBuddyRow(row: row, today: today)
                }
            }
            .padding(.leading, 16).padding(.trailing, 8).padding(.vertical, 8)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
        }
    }
}

/// Keep the current exchange next to the workout. Extra context stays one tap away.
private struct TodayBuddyRow: View {
    let row: TodayBuddy
    let today: String
    @State private var expanded = false

    private var pair: BuddyPair { row.pair }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    identity.fixedSize(horizontal: true, vertical: false)
                    Spacer(minLength: 0)
                    actions.fixedSize(horizontal: true, vertical: false)
                    detailsButton
                }
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        identity
                        Spacer(minLength: 0)
                        detailsButton
                    }
                    actions
                }
            }
            if expanded {
                VStack(alignment: .leading, spacing: 8) {
                    if !row.pending.isEmpty {
                        Text("“Not today” tells \(pair.name) you’re skipping. Your plan stays the same.")
                        if row.pending.count > 1 { Text("See all pushes in Buddies.") }
                    }
                    if row.planned {
                        Text(stake)
                        if !row.pending.isEmpty { BuddyAskButton(pair: pair, today: today) }
                    }
                }
                .font(.footnote).foregroundStyle(Theme.muted)
                .padding(.trailing, 8).padding(.bottom, 4)
            }
        }
        .onChange(of: row.pending.first?.id) { _, _ in expanded = false }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("buddies.today.\(pair.id)")
    }

    private var identity: some View {
        HStack(spacing: 12) {
            Avatar(initials: avatarInitials(from: pair.name), color: Theme.accent)
                .frame(width: 32, height: 32).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                // Two consecutive pushes can have the same text. Make progress
                // visible even when the next reply buttons look identical.
                Text(row.pending.count > 1 ? "\(pair.name) · \(row.pending.count) pushes" : pair.name)
                    .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text)
                if let message = row.message {
                    Group {
                        if message.reply != nil {
                            // The newest push need not be the last one answered.
                            Label("You replied", systemImage: "checkmark")
                        } else if message.day != today {
                            Text("Yesterday · \(message.message ?? "")")
                        } else {
                            Text(message.message ?? "")
                        }
                    }
                    .font(.footnote).foregroundStyle(Theme.muted)
                }
            }
        }
    }

    @ViewBuilder private var actions: some View {
        if let update = row.pending.first {
            BuddyReplyButtons(update: update, compact: true)
        } else if row.planned {
            BuddyAskButton(pair: pair, today: today, compact: true)
        }
    }

    @ViewBuilder private var detailsButton: some View {
        if row.planned || !row.pending.isEmpty {
            Button {
                expanded.toggle()
            } label: {
                Image(systemName: expanded ? "chevron.up" : "info.circle")
                    .font(.body).foregroundStyle(Theme.muted)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel(expanded ? "Hide details for \(pair.name)" : "Show details for \(pair.name)")
            .accessibilityValue(expanded ? "Expanded" : "Collapsed")
            .accessibilityIdentifier("buddies.details.\(pair.id)")
        }
    }

    private var stake: String {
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
    var compact = false

    var body: some View {
        if pair.askedToday {
            Label(compact ? "Push requested" : "You asked \(pair.name) for a push", systemImage: "checkmark.circle")
                .accessibilityLabel("You asked \(pair.name) for a push")
                .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.done)
        } else {
            Button {
                Task { await buddies.send(.ask(pairID: pair.id, day: today)) }
            } label: {
                Label(compact ? "Ask for a push" : "Ask \(pair.name) for a push", systemImage: "hand.wave")
                    .accessibilityLabel("Ask \(pair.name) for a push")
                    .font(.subheadline.weight(.semibold))
                    .frame(minHeight: 44)
            }
            .disabled(!buddies.canSend)
            .accessibilityIdentifier("buddies.ask.\(pair.id)")
        }
    }
}
