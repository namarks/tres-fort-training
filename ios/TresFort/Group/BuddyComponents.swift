import SwiftUI

extension BuddyModel {
    /// Navigating to Buddies or changing alert settings never triggers a
    /// permission prompt. An exact retry can complete the same pairing.
    @discardableResult
    func pairFromScreen(_ action: BuddyAction, retrying: Bool = false) async -> Bool {
        let acknowledged = retrying ? await retry() : await send(action)
        guard acknowledged else { return false }
        switch action {
        case .connect, .confirm, .accept: await BuddyPermission.requestAfterPairing()
        default: break
        }
        return true
    }
}

extension View {
    func buddyCard() -> some View {
        padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
    }
}

struct BuddyPerson: View {
    let name: String
    let detail: String

    var body: some View {
        HStack(spacing: 12) {
            Avatar(initials: avatarInitials(from: name), color: Theme.accent)
                .frame(width: 36, height: 36).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(name).font(.headline).foregroundStyle(Theme.text)
                Text(detail).font(.subheadline).foregroundStyle(Theme.muted)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

struct BuddyActionStatus: View {
    @EnvironmentObject private var buddies: BuddyModel
    var onRetrySuccess: ((BuddyAction) -> Void)?

    var body: some View {
        if buddies.isSaving || (buddies.isLoading && buddies.isStale) {
            ProgressView(buddies.isSaving ? "Saving…" : "Loading buddies…")
                .font(.footnote).tint(Theme.accent).frame(maxWidth: .infinity)
        } else {
            if let notice = buddies.notice {
                Label(notice, systemImage: "checkmark.circle.fill")
                    .font(.subheadline).foregroundStyle(Theme.done)
            }
            if let error = buddies.error {
                VStack(alignment: .leading, spacing: 4) {
                    Text(error).font(.subheadline).foregroundStyle(Theme.danger)
                    if buddies.canRetry, let action = buddies.pendingAction {
                        Button("Retry same action") {
                            Task {
                                if await buddies.pairFromScreen(action, retrying: true) {
                                    onRetrySuccess?(action)
                                }
                            }
                        }
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("buddies.retry")
                    } else if buddies.isStale {
                        Button("Reload buddies") {
                            Task { await buddies.refresh() }
                        }
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("buddies.reload")
                    }
                }
            }
        }
    }
}

/// Keep all fixed choices visible. Let longer text wrap and use full-width
/// rows when the member needs larger labels.
struct BuddyMessageButtons<Message: RawRepresentable>: View where Message.RawValue == String {
    @EnvironmentObject private var buddies: BuddyModel
    @Environment(\.dynamicTypeSize) private var typeSize
    let messages: [Message]
    let recipient: String
    let identifier: String
    let send: (Message) -> Void

    var body: some View {
        let layout = typeSize >= .xxLarge
            ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
        layout {
            ForEach(messages.indices, id: \.self) { index in
                let message = messages[index]
                Button {
                    send(message)
                } label: {
                    Text(message.rawValue)
                        .font(.footnote.weight(.semibold))
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(4)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .foregroundStyle(Theme.accent)
                        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Send “\(message.rawValue)” to \(recipient)")
                .accessibilityIdentifier("\(identifier).\(index)")
            }
        }
        .disabled(!buddies.canSend)
    }
}

struct BuddyReplies: View {
    @EnvironmentObject private var buddies: BuddyModel
    let pair: BuddyPair
    var compact = false

    var body: some View {
        let nudges = buddies.state.updates.filter { $0.kind == .nudge && $0.pairID == pair.id }
        let unanswered = nudges.filter(pair.canReply)
        if !unanswered.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(compact ? Array(unanswered.prefix(1)) : unanswered) { update in
                    VStack(alignment: .leading, spacing: 4) {
                        Text("\(pair.name) · \(FeedDateFormat.relative(epochMs: Int(update.createdAt)))")
                            .font(.footnote).foregroundStyle(Theme.muted)
                        Text(update.message ?? "").font(.headline).foregroundStyle(Theme.text)
                    }
                    .accessibilityElement(children: .combine)
                    BuddyMessageButtons(messages: BuddyReply.allCases, recipient: pair.name,
                                        identifier: "buddies.reply.\(update.id)") { message in
                        Task {
                            await buddies.send(.reply(pairID: pair.id, nudgeID: update.id,
                                                       day: update.day, message: message))
                        }
                    }
                }
                Text("“Not today” says you’re skipping. Your plan stays the same.")
                    .font(.caption).foregroundStyle(Theme.muted)
                if compact && unanswered.count > 1 {
                    Text("See all pushes in Buddies.").font(.footnote).foregroundStyle(Theme.muted)
                }
            }
        } else if let latest = nudges.first, let reply = latest.reply, latest.day == pair.calendar?.date {
            Text("\(pair.name) sent “\(latest.message ?? "")” · You replied “\(reply.rawValue)”")
                .font(.subheadline).foregroundStyle(Theme.muted)
        }
    }
}
