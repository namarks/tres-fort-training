import SwiftUI

/// Only the explicit shared ID joins two directions. Earlier agreements
/// remain independent, even when two people have the same display name.
struct BuddyContact: Identifiable {
    let id: String
    let name: String
    let sharing: BuddyPair?
    let supporting: BuddyPair?

    var wantsPush: Bool { supporting?.wantsPush ?? false }
}

extension BuddyState {
    var contacts: [BuddyContact] {
        let active = pairs.filter { $0.status == .active }
        return Dictionary(grouping: active) { $0.connectionID ?? $0.id }
            .compactMap { id, rows -> BuddyContact? in
                guard let first = rows.first else { return nil }
                return BuddyContact(id: id, name: first.name,
                                    sharing: rows.first { $0.role == .member },
                                    supporting: rows.first { $0.role == .buddy })
            }
            .sorted {
                if $0.wantsPush != $1.wantsPush { return $0.wantsPush }
                return $0.name == $1.name ? $0.id < $1.id : $0.name.localizedStandardCompare($1.name) == .orderedAscending
            }
    }

    /// Requests, asks and pushes this member can answer now, for the tab's
    /// badge. Never a count of past events. Matches `attentionCount` on the web.
    var attention: Int {
        pairs.reduce(0) { count, pair in
            if pair.role == .buddy {
                return count + (pair.status == .pending || pair.wantsPush ? 1 : 0)
            }
            return count + updates.filter(pair.canReply).count
        }
    }

    var hasRoomForBuddy: Bool {
        pairs.filter { $0.role == .member || ($0.connectionID != nil && $0.status == .pending) }.count < 3
    }
}

struct BuddyListView: View {
    @EnvironmentObject private var buddies: BuddyModel
    @State private var editor: BuddyEditor?

    var body: some View {
        let state = buddies.state
        let requests = state.pairs.filter { $0.status == .pending }
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                BuddyNotificationFeedback()
                BuddyActionStatus()
                if !buddies.isStale {
                    if !requests.isEmpty {
                        TodaySectionLabel(text: "REQUESTS").accessibilityAddTraits(.isHeader)
                        ForEach(requests) { pair in
                            BuddyRequest(pair: pair) { editor = .review(pair) }.buddyCard()
                        }
                    }
                    ForEach(state.contacts) { person in
                            BuddyCard(person: person) { editor = .edit($0) }
                            .buddyCard()
                            .accessibilityElement(children: .contain)
                            .accessibilityIdentifier("buddies.person.\(person.id)")
                    }
                    if state.pairs.isEmpty {
                        VStack(alignment: .leading, spacing: 12) {
                            Image(systemName: "person.2.fill").font(.title).foregroundStyle(Theme.accent)
                                .accessibilityHidden(true)
                            Text("Keep each other going").font(.title2.bold()).foregroundStyle(Theme.text)
                            Text("Pair up privately with a friend. You can check in after a missed workout or ask for a push on Today.")
                                .font(.body).foregroundStyle(Theme.text)
                            addButton.buttonStyle(WorkoutPrimaryButtonStyle()).padding(.top, 4)
                        }
                        .heroCard()
                        Text("You each choose what to share. Workout updates start when you both agree.")
                            .font(.subheadline).foregroundStyle(Theme.muted)
                    } else {
                        if state.hasRoomForBuddy || state.invite != nil {
                            addButton.buttonStyle(.bordered).controlSize(.large)
                        } else {
                            Text("You can have up to three buddies, including pending requests.")
                                .font(.footnote).foregroundStyle(Theme.muted)
                        }
                        BuddyPermissionView()
                    }
                    let past = state.updates.filter { $0.kind == .declined || $0.kind == .ended }
                    if !past.isEmpty {
                        BuddyHistory(updates: past, title: "Past connections")
                    }
                }
            }
            .readableColumn()
            .padding(16)
        }
        .background(Theme.background)
        .navigationTitle("Buddies")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $editor) { item in
            BuddySharingView(editor: item)
        }
        .refreshable { await buddies.refresh() }
    }

    private var addButton: some View {
        let hasInvite = buddies.state.invite != nil
        return Button {
            editor = .invite
        } label: {
            Label(hasInvite ? "View invite link" : "Add a buddy",
                  systemImage: hasInvite ? "link" : "person.badge.plus")
                .frame(maxWidth: .infinity)
        }
        .disabled(!buddies.canSend)
        .accessibilityIdentifier("buddies.invite")
    }
}

private struct BuddyRequest: View {
    @EnvironmentObject private var buddies: BuddyModel
    let pair: BuddyPair
    let review: () -> Void

    var body: some View {
        let mutual = pair.connectionID != nil
        VStack(alignment: .leading, spacing: 8) {
            if pair.role == .member {
                BuddyPerson(name: pair.name, detail: "Waiting for a response")
                if let connection = pair.connectionID {
                    Text("Request #\(connection.prefix(6).uppercased())")
                        .font(.footnote).foregroundStyle(Theme.muted)
                }
                Button("Cancel request") {
                    Task { await buddies.send(.cancel(pairID: pair.id)) }
                }
                .frame(minHeight: 44)
                .accessibilityIdentifier("buddies.cancel.\(pair.id)")
            } else {
                BuddyPerson(name: pair.name, detail: mutual ? "Wants to be buddies" : "Asked for your support")
                if let connection = pair.connectionID {
                    Text("Request #\(connection.prefix(6).uppercased()) · Review what you’ll share before you accept.")
                        .font(.subheadline).foregroundStyle(Theme.muted)
                } else {
                    Text("You’ll see their planned workout status and weekly count. Accepting shares none of your training.")
                        .font(.subheadline).foregroundStyle(Theme.muted)
                }
                HStack(spacing: 8) {
                    Button {
                        if mutual {
                            review()
                        } else {
                            Task { await buddies.pairFromScreen(.accept(pairID: pair.id)) }
                        }
                    } label: {
                        Text(mutual ? "Review" : "Accept").frame(maxWidth: .infinity, minHeight: 44)
                    }
                    .buttonStyle(.borderedProminent)
                    .accessibilityLabel(mutual ? "Review \(pair.name)’s request" : "Accept \(pair.name)’s request")
                    .accessibilityIdentifier(mutual ? "buddies.review.\(pair.id)" : "buddies.accept.\(pair.id)")
                    Button {
                        Task { await buddies.send(.decline(pairID: pair.id)) }
                    } label: {
                        Text("Decline").frame(maxWidth: .infinity, minHeight: 44)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityLabel("Decline \(pair.name)’s request")
                    .accessibilityIdentifier("buddies.decline.\(pair.id)")
                }
            }
        }
        .disabled(!buddies.canSend)
    }
}

private struct BuddyCard: View {
    @EnvironmentObject private var buddies: BuddyModel
    let person: BuddyContact
    let edit: (BuddyPair) -> Void

    var body: some View {
        let updates = buddies.state.updates.filter { $0.pairID == person.sharing?.id || $0.pairID == person.supporting?.id }
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                BuddyPerson(name: person.name, detail: subtitle)
                Spacer(minLength: 0)
                if let pair = person.sharing {
                    Button("Sharing") { edit(pair) }
                        .frame(minHeight: 44)
                        .disabled(!buddies.canSend)
                        .accessibilityLabel("Sharing with \(person.name)")
                        .accessibilityIdentifier("buddies.sharing.\(pair.id)")
                }
            }
            if let pair = person.sharing {
                BuddyReplies(pair: pair)
            }
            if let pair = person.supporting {
                BuddySupport(pair: pair, last: updates.first { $0.pairID == pair.id })
                if person.sharing == nil { BuddyEndButton(pair: pair) }
            }
            if !updates.isEmpty {
                BuddyHistory(updates: updates, title: "Recent updates")
            }
        }
    }

    private var subtitle: String {
        if person.wantsPush { return "Asked for a push" }
        if person.sharing == nil { return "You support them" }
        if person.supporting == nil { return "Supports you" }
        return "You support each other"
    }
}

private struct BuddySupport: View {
    @EnvironmentObject private var buddies: BuddyModel
    let pair: BuddyPair
    let last: BuddyUpdate?
    @State private var showMore = false

    var body: some View {
        if let calendar = pair.calendar {
            VStack(alignment: .leading, spacing: 4) {
                Text(today).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text)
                if calendar.planned > 0 {
                    Text("\(calendar.done) of \(calendar.planned) planned \(calendar.planned == 1 ? "day" : "days") done this week")
                        .font(.footnote).foregroundStyle(Theme.muted)
                }
            }
            if let last, last.kind != .ask {
                BuddyUpdateLine(update: last)
            }
            if pair.nudgesToday < 3 {
                if pair.askedToday || pair.nudgesToday == 0 || showMore {
                    BuddyMessageButtons(messages: BuddyNudge.allCases, recipient: pair.name,
                                        identifier: "buddies.nudge.\(pair.id)") { message in
                        showMore = false
                        Task {
                            await buddies.send(.nudge(pairID: pair.id, day: calendar.date, message: message))
                        }
                    }
                } else {
                    Button("Sent \(pair.nudgesToday) of 3 today · Send another") { showMore = true }
                        .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
                }
            } else {
                Text("You’ve sent all three pushes for today.").font(.footnote).foregroundStyle(Theme.muted)
            }
        }
    }

    private var today: String {
        let day = pair.calendar?.today
        let workout = pair.settings.names ? day?.name ?? "Workout" : "Workout"
        switch day?.status {
        case .done: return "\(workout) done today"
        case .planned: return "\(workout) planned today"
        default: return "No workout update for today"
        }
    }
}

private struct BuddyHistory: View {
    let updates: [BuddyUpdate]
    let title: String

    var body: some View {
        DisclosureGroup {
            VStack(alignment: .leading, spacing: 12) {
                ForEach(updates) { update in
                    Divider()
                    BuddyUpdateLine(update: update)
                }
            }
        } label: {
            Text(title).font(.footnote.weight(.semibold)).foregroundStyle(Theme.muted).frame(minHeight: 44)
        }
    }
}

private struct BuddyUpdateLine: View {
    let update: BuddyUpdate

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("\(update.name) \(description)").font(.subheadline).foregroundStyle(Theme.text)
            Text(FeedDateFormat.relative(epochMs: Int(update.createdAt)))
                .font(.caption).foregroundStyle(Theme.muted)
        }
        .accessibilityElement(children: .combine)
    }

    private var description: String {
        switch update.kind {
        case .request: return "sent you a buddy request."
        case .accepted: return "accepted your request."
        case .declined: return "declined your request."
        case .ended: return "ended your pairing."
        case .ask: return "asked for a push."
        case .nudge:
            return "sent “\(update.message ?? "")”" + (update.reply.map { " · You replied “\($0.rawValue)”" } ?? "")
        case .reply: return "replied “\(update.message ?? "")”"
        case .missed: return "missed a workout."
        case .skipped: return "skipped a workout."
        case .upcoming: return "has a workout coming up."
        case .missedUpcoming: return "missed a workout and has another one coming up."
        case .finished: return "finished a workout."
        }
    }
}
