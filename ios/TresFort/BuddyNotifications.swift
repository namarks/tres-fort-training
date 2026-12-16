import CryptoKit
import SwiftUI
import UserNotifications

/// The push carries only a category and an opaque reference. The signed-in
/// member's current feed supplies the participant, day and permitted action.
struct BuddyNotification: Identifiable {
    enum Category: String, CaseIterable {
        case encourage = "BUDDY_ENCOURAGE"
        case reply = "BUDDY_REPLY"
        case open = "BUDDY_OPEN"

        var messages: [String] {
            switch self {
            case .encourage: return BuddyNudge.allCases.map(\.rawValue)
            case .reply: return BuddyReply.allCases.map(\.rawValue)
            case .open: return []
            }
        }

        var registration: UNNotificationCategory {
            // Require an unlock and bring the app forward for feedback.
            let actions = messages.map { message in
                UNNotificationAction(identifier: rawValue + "." + message, title: message,
                                     options: [.authenticationRequired, .foreground])
            }
            return UNNotificationCategory(identifier: rawValue, actions: actions,
                                          intentIdentifiers: [], options: [])
        }
    }

    enum Destination { case today, buddies }
    let id = UUID()
    let reference: String
    let category: Category
    let message: String?

    init?(categoryID: String, reference: String?, actionID: String) {
        guard let category = Category(rawValue: categoryID), let reference,
              reference.utf8.count == 64,
              reference.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { return nil }
        self.category = category
        self.reference = reference
        if actionID == UNNotificationDefaultActionIdentifier {
            message = nil
        } else {
            guard let match = category.messages.first(where: { categoryID + "." + $0 == actionID }) else { return nil }
            message = match
        }
    }

    static func reference(for eventID: String) -> String {
        let digest = SHA256.hash(data: Data(("tresfort.buddy.v1:" + eventID).utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    /// One receipt per account and notification, including duplicate taps
    /// on different devices. A different choice conflicts with the first.
    func receipt(for account: String) -> String {
        let input = Data(("tresfort.buddy.action.v1:" + account + ":" + reference).utf8)
        var bytes = Array(SHA256.hash(data: input).prefix(16))
        bytes[6] = (bytes[6] & 0x0f) | 0x40
        bytes[8] = (bytes[8] & 0x3f) | 0x80
        return NSUUID(uuidBytes: bytes).uuidString.lowercased()
    }

    func action(for update: BuddyUpdate, pair: BuddyPair) -> BuddyAction? {
        guard let message, Self.reference(for: update.id) == reference,
              pair.id == update.pairID, pair.status == .active else { return nil }
        switch category {
        case .encourage:
            guard [.ask, .missed, .upcoming, .missedUpcoming].contains(update.kind),
                  update.kind != .ask || (pair.askedToday && pair.calendar?.today.status == .planned),
                  pair.role == .buddy, pair.calendar?.date == update.day, pair.nudgesToday < 3,
                  let nudge = BuddyNudge(rawValue: message) else { return nil }
            return .nudge(pairID: pair.id, day: update.day, message: nudge)
        case .reply:
            guard pair.canReply(to: update), let reply = BuddyReply(rawValue: message) else { return nil }
            return .reply(pairID: pair.id, nudgeID: update.id, day: update.day, message: reply)
        case .open:
            return nil
        }
    }

    @MainActor
    func handle(using buddies: BuddyModel) async -> Destination? {
        guard let userID = buddies.userID, buddies.hasCurrentSession, !Task.isCancelled else { return nil }
        let refreshed = await buddies.refresh(afterChange: true)
        guard buddies.hasCurrentSession, buddies.userID == userID, !Task.isCancelled else { return nil }
        buddies.notificationFeedback = nil
        guard refreshed else {
            buddies.notificationFeedback = "Couldn’t check this update. Nothing was sent."
            return .buddies
        }
        guard let update = buddies.state.updates.first(where: { Self.reference(for: $0.id) == reference }) else {
            buddies.notificationFeedback = "This buddy update is no longer available."
            return .buddies
        }
        let pair = buddies.state.pairs.first { $0.id == update.pairID }
        // Today shows just the newest unanswered message per person.
        // For an older tap open the full conversation in Buddies.
        let visibleOnToday = pair.flatMap { person in
            buddies.state.updates.first(where: person.canReply)
        }
        let destination: Destination = visibleOnToday?.id == update.id ? .today : .buddies
        guard let message else { return destination }
        guard let pair, let action = action(for: update, pair: pair) else {
            buddies.notificationFeedback = "This update no longer accepts that response."
            return .buddies
        }
        guard buddies.canSend else {
            buddies.notificationFeedback = "Finish your other buddy action first. Nothing new was sent."
            return .buddies
        }
        let sent = await buddies.send(action, id: receipt(for: userID))
        guard buddies.hasCurrentSession, buddies.userID == userID, !Task.isCancelled else { return nil }
        guard sent else {
            // Opening the destination can immediately trigger another GET.
            // Keep a definitive rejection visible across that refresh.
            if !buddies.canRetry { buddies.notificationFeedback = buddies.error }
            return .buddies
        }
        buddies.notice = nil
        buddies.notificationFeedback = "Sent “\(message)”."
        return destination
    }
}

/// A tap can cold-launch the app before onboarding or the signed-in tabs have
/// loaded. Keep it in memory until the tab shell can check the current feed.
@MainActor
final class BuddyNotificationInbox: ObservableObject {
    static let shared = BuddyNotificationInbox()
    static let foregroundUpdate = Notification.Name("TresFort.BuddyForegroundUpdate")
    @Published private var pending: [BuddyNotification] = []
    var first: BuddyNotification? { pending.first }

    func receive(_ tap: BuddyNotification) { pending.append(tap) }
    func consume(_ tap: BuddyNotification) { pending.removeAll { $0.id == tap.id } }
}

private struct BuddyNotifications: ViewModifier {
    @ObservedObject var buddies: BuddyModel
    @ObservedObject private var inbox = BuddyNotificationInbox.shared
    let open: (BuddyNotification.Destination) -> Void

    init(buddies: BuddyModel, open: @escaping (BuddyNotification.Destination) -> Void) {
        self.buddies = buddies
        self.open = open
    }

    func body(content: Content) -> some View {
        content
            .task(id: inbox.first?.id) { [tap = inbox.first] in
                guard let tap else { return }
                defer { inbox.consume(tap) }
                if let destination = await tap.handle(using: buddies) {
                    open(destination)
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: BuddyNotificationInbox.foregroundUpdate)) { _ in
                Task { await buddies.refresh(afterChange: true) }
            }
    }
}

extension View {
    func buddyNotifications(buddies: BuddyModel,
                            open: @escaping (BuddyNotification.Destination) -> Void) -> some View {
        modifier(BuddyNotifications(buddies: buddies, open: open))
    }
}

struct BuddyNotificationFeedback: View {
    @EnvironmentObject private var buddies: BuddyModel

    var body: some View {
        if let message = buddies.notificationFeedback, message != buddies.error {
            HStack(spacing: 12) {
                Text(message)
                    .font(.subheadline)
                    .foregroundStyle(Theme.text)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("buddy.notification.result")
                Button {
                    buddies.notificationFeedback = nil
                } label: {
                    Image(systemName: "xmark").frame(minWidth: 44, minHeight: 44)
                }
                .accessibilityLabel("Dismiss buddy update")
            }
            .padding(.leading, 16).padding(.trailing, 4).padding(.vertical, 8)
            .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 14))
        }
    }
}
