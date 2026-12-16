import SwiftUI

private extension BuddyState {
    var requests: [BuddyPair] {
        pairs.filter { $0.status == .pending && $0.role == .buddy }
    }

    var supporting: [BuddyPair] {
        pairs.filter { $0.status == .active && $0.role == .buddy }
            .sorted { $0.wantsPush && !$1.wantsPush }
    }

    var mine: [BuddyPair] { pairs.filter { $0.role == .member } }
}

private extension BuddyPair {
    var wantsPush: Bool { askedToday && nudgesToday == 0 }
}

/// A single check-in above the group feed. Pairings span every group and
/// remain available even if the last group is gone.
struct BuddyGroupSection: View {
    @EnvironmentObject private var buddies: BuddyModel
    @Binding var showBuddies: Bool

    var body: some View {
        let state = buddies.state
        VStack(alignment: .leading, spacing: 8) {
            Button {
                showBuddies = true
            } label: {
                HStack(spacing: 12) {
                    Image(systemName: "person.2.fill").foregroundStyle(Theme.accent)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Buddies").font(.headline).foregroundStyle(Theme.text)
                        Text(subtitle)
                            .font(.footnote).foregroundStyle(Theme.muted)
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.bold)).foregroundStyle(Theme.accent)
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("buddies.open")

            if buddies.error != nil || buddies.isSaving || buddies.notice != nil {
                BuddyActionStatus()
            }
            if let request = state.requests.first {
                BuddyRequest(pair: request)
            } else if let pair = state.supporting.first {
                BuddySupport(pair: pair, showsManagement: false).id(pair.id)
            }
            if !state.pairs.isEmpty { BuddyPermissionView() }
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .todayCardShell()
        .readableColumn()
    }

    private var subtitle: String {
        let state = buddies.state
        if buddies.isStale { return "Check requests and updates" }
        if !state.requests.isEmpty { return "Private requests · View all" }
        if !state.supporting.isEmpty { return "Private check-ins · View all" }
        if !state.mine.isEmpty { return "Private check-ins · Manage sharing" }
        return "Ask a group member for one-on-one support"
    }
}

struct BuddyListView: View {
    @EnvironmentObject private var buddies: BuddyModel
    @State private var editor: BuddyEditor?

    var body: some View {
        let state = buddies.state
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                BuddyNotificationFeedback()
                BuddyActionStatus()
                if !state.requests.isEmpty {
                    section("Requests") {
                        ForEach(state.requests) { pair in
                            BuddyRequest(pair: pair).buddyCard()
                        }
                    }
                }
                if !state.pairs.isEmpty { BuddyPermissionView() }
                if !state.supporting.isEmpty {
                    section("People you support") {
                        ForEach(state.supporting) { pair in
                            BuddySupport(pair: pair).buddyCard()
                        }
                    }
                }
                if !buddies.isStale {
                    section("Your buddies") {
                        ForEach(state.mine) { pair in
                            mine(pair).buddyCard()
                        }
                        if state.mine.count < 3 {
                            if state.mine.isEmpty {
                                Text("Choose up to three people from your groups to check in if you miss a planned workout. You can also ask them for a push on Today.")
                                    .font(.subheadline).foregroundStyle(Theme.muted)
                            }
                            Button {
                                editor = .invite
                            } label: {
                                Label("Ask a buddy", systemImage: "person.badge.plus")
                                    .frame(maxWidth: .infinity, minHeight: 44)
                            }
                            .buttonStyle(.bordered)
                            .disabled(!buddies.canSend)
                            .accessibilityIdentifier("buddies.invite")
                        } else {
                            Text("You can have up to three buddies, including pending requests.")
                                .font(.footnote).foregroundStyle(Theme.muted)
                        }
                    }
                }
                if !state.updates.isEmpty {
                    section("Recent updates") {
                        VStack(alignment: .leading, spacing: 12) {
                            ForEach(state.updates) { update in
                                if update.id != state.updates.first?.id { Divider() }
                                BuddyUpdateLine(update: update)
                            }
                        }
                        .buddyCard()
                    }
                }
            }
            .readableColumn()
            .padding(16)
        }
        .background(Theme.background)
        .navigationTitle("Buddies")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    Task { await buddies.refresh() }
                } label: {
                    Label("Refresh buddies", systemImage: "arrow.clockwise")
                }
                .disabled(buddies.isLoading || buddies.isSaving || buddies.canRetry)
                .accessibilityIdentifier("buddies.refresh")
            }
        }
        .sheet(item: $editor) { item in
            BuddySharingView(editor: item)
        }
        .refreshable { await buddies.refresh() }
        .task { await buddies.refresh() }
    }

    private func section<Content: View>(_ heading: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            TodaySectionLabel(text: heading.uppercased()).accessibilityAddTraits(.isHeader)
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func mine(_ pair: BuddyPair) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            BuddyPerson(name: pair.name, detail: pair.status == .pending ? "Request pending" :
                (pair.settings.names ? "Workout status and names" : "Workout status only"))
            if pair.status == .pending {
                Button("Cancel request") {
                    Task { await buddies.send(.cancel(pairID: pair.id)) }
                }
                .frame(minHeight: 44)
                .disabled(!buddies.canSend)
                .accessibilityIdentifier("buddies.cancel.\(pair.id)")
            } else {
                BuddyReplies(pair: pair)
                HStack(spacing: 16) {
                    Button("Sharing") { editor = .edit(pair) }
                        .frame(minHeight: 44)
                        .disabled(!buddies.canSend)
                        .accessibilityLabel("Sharing with \(pair.name)")
                        .accessibilityIdentifier("buddies.sharing.\(pair.id)")
                    Spacer(minLength: 0)
                    BuddyEndButton(pair: pair)
                }
            }
        }
    }
}

private struct BuddyRequest: View {
    @EnvironmentObject private var buddies: BuddyModel
    let pair: BuddyPair

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            BuddyPerson(name: pair.name, detail: "Asked you to be their buddy")
            Text(pair.settings.names
                 ? "You’ll see their planned workout status, weekly count and workout names."
                 : "You’ll see their planned workout status and weekly count.")
                .font(.subheadline).foregroundStyle(Theme.muted)
            HStack(spacing: 8) {
                Button {
                    Task { await buddies.pairFromScreen(.accept(pairID: pair.id)) }
                } label: {
                    Text("Accept").frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .accessibilityLabel("Accept \(pair.name)’s request")
                .accessibilityIdentifier("buddies.accept.\(pair.id)")
                Button {
                    Task { await buddies.send(.decline(pairID: pair.id)) }
                } label: {
                    Text("Decline").frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.bordered)
                .accessibilityLabel("Decline \(pair.name)’s request")
                .accessibilityIdentifier("buddies.decline.\(pair.id)")
            }
            .disabled(!buddies.canSend)
        }
    }
}

private struct BuddySupport: View {
    @EnvironmentObject private var buddies: BuddyModel
    let pair: BuddyPair
    var showsManagement = true
    @State private var showMore = false

    var body: some View {
        if let calendar = pair.calendar {
            VStack(alignment: .leading, spacing: 12) {
                BuddyPerson(name: pair.name, detail: pair.wantsPush ? "Asked for a push" : "You’re their buddy")
                VStack(alignment: .leading, spacing: 4) {
                    Text(today).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text)
                    if calendar.planned > 0 {
                        Text("\(calendar.done) of \(calendar.planned) planned \(calendar.planned == 1 ? "day" : "days") done this week")
                            .font(.footnote).foregroundStyle(Theme.muted)
                    }
                }
                if let last = buddies.state.updates.first(where: { $0.pairID == pair.id }),
                   !(pair.wantsPush && last.kind == .ask) {
                    BuddyUpdateLine(update: last)
                }
                if pair.nudgesToday < 3 {
                    if pair.nudgesToday == 0 || showMore {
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
                if showsManagement { BuddyEndButton(pair: pair) }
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

private struct BuddyEndButton: View {
    @EnvironmentObject private var buddies: BuddyModel
    let pair: BuddyPair
    @State private var confirming = false

    var body: some View {
        Button("End pairing") { confirming = true }
            .frame(minHeight: 44)
            .disabled(!buddies.canSend)
            .accessibilityLabel("End pairing with \(pair.name)")
            .accessibilityIdentifier("buddies.end.\(pair.id)")
            .confirmationDialog(pair.role == .member
                ? "Stop sharing your updates with \(pair.name)?"
                : "Stop supporting \(pair.name)?", isPresented: $confirming, titleVisibility: .visible) {
                Button("End pairing", role: .destructive) {
                    Task { await buddies.send(.end(pairID: pair.id)) }
                }
                .accessibilityIdentifier("buddies.confirmEnd")
                Button("Cancel", role: .cancel) {}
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
        case .request: return "asked you to be their buddy."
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
