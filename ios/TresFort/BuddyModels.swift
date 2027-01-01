import Foundation

// Matches src/buddies.ts. A mutual connection has two directional rows
// with independent sharing settings and calendars.
struct BuddySettings: Decodable, Equatable {
    var missed = true
    var upcoming = true
    var finished = false
    var names = true
    var hour = 8

    /// The hours to offer. A morning alert lasts only for its own day, and
    /// quiet hours hold anything from 9 PM until the next one. A later hour
    /// saved before stays selectable. Matches `buddyHours` on the server.
    var hourChoices: [Int] { (0..<24).filter { $0 <= 20 || $0 == hour } }
}

struct BuddyCandidate: Decodable, Identifiable, Equatable {
    let id: String
    let name: String
    let groups: [String]
}

struct BuddyInvite: Decodable, Identifiable, Equatable {
    let id: String
    let code: String
    let expiresAt: Int64

    enum CodingKeys: String, CodingKey {
        case id, code
        case expiresAt = "expires_at"
    }

    var formattedCode: String {
        stride(from: 0, to: code.count, by: 4)
            .map { String(code.dropFirst($0).prefix(4)) }.joined(separator: "-")
    }

    /// The link to send a friend. The code follows the `#`, which browsers
    /// and link previews never send, so no server's log holds it. Without the
    /// app it opens the web app's /buddy page. App Store versions before 1.2
    /// claim `tresfort.app` links but can't open an invite, so this uses a
    /// host only later builds claim. Matches `buddyInviteLink` in
    /// src/buddies.ts.
    var link: URL { URL(string: "https://app.tresfort.app/buddy#\(formattedCode)")! }

    /// The code in an invite link, or in `tresfort://buddy?code=`, which the
    /// /buddy page's own button uses because a link to the site a page is on
    /// never leaves the browser.
    static func code(from url: URL) -> String? {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.port == nil, parts.user == nil, parts.password == nil else { return nil }
        switch (parts.scheme, parts.host) {
        case ("https", "app.tresfort.app"):
            guard ["/buddy", "/buddy/"].contains(parts.percentEncodedPath) else { return nil }
            return parts.fragment.flatMap(normalized)
        case ("tresfort", "buddy"):
            guard ["", "/"].contains(parts.percentEncodedPath), let items = parts.queryItems,
                  items.count == 1, items[0].name == "code" else { return nil }
            return items[0].value.flatMap(normalized)
        default:
            return nil
        }
    }

    /// A typed code, or a pasted invite link or message that holds one.
    static func normalized(_ input: String) -> String? {
        var input = input
        if let link = input.range(of: "tresfort\\.app/buddy/?#[0-9A-Fa-f-]+", options: .regularExpression) {
            input = String(input[link].drop { $0 != "#" }.dropFirst())
        }
        let code = input.filter { !$0.isWhitespace && $0 != "-" }
        guard code.count == 16, code.allSatisfy({ $0.isASCII && $0.isHexDigit }) else { return nil }
        return code.uppercased()
    }
}

struct BuddyDay: Decodable, Equatable {
    enum Status: String, Decodable {
        case planned, rest, done, skipped, missed, silent
    }

    let status: Status
    let name: String?
}

struct BuddyCalendar: Decodable, Equatable {
    /// The supported member's civil day, even when their buddy is in another time zone.
    let date: String
    let planned: Int
    let done: Int
    let today: BuddyDay
    let yesterday: BuddyDay
}

struct BuddyPair: Decodable, Equatable, Identifiable {
    enum Role: String, Decodable {
        case member // They support me.
        case buddy  // I support them.
    }

    enum Status: String, Decodable {
        case active, pending
    }

    let id: String
    let role: Role
    let status: Status
    let name: String
    let settings: BuddySettings
    let calendar: BuddyCalendar?
    let askedToday: Bool
    let nudgesToday: Int
    /// Shared by both directions of a code connection. Legacy pairs have none.
    var connectionID: String? = nil

    enum CodingKeys: String, CodingKey {
        case id, role, status, name, settings, calendar
        case askedToday = "asked_today"
        case nudgesToday = "nudges_today"
        case connectionID = "connection_id"
    }

    /// They asked for a push today and this member has one left to send.
    var wantsPush: Bool { role == .buddy && status == .active && askedToday && nudgesToday < 3 }

    func canReply(to update: BuddyUpdate) -> Bool {
        guard role == .member, status == .active, update.pairID == id,
              update.kind == .nudge, update.reply == nil, let today = calendar?.date else { return false }
        return update.day == today || update.day == ProgramEditing.addingDays(-1, to: today)
    }
}

enum BuddyNudge: String, CaseIterable, Identifiable {
    case youGotThis = "You got this"
    case goDoItToday = "Go do it today"
    case wantCompany = "Want company?"

    var id: String { rawValue }
}

enum BuddyReply: String, Decodable, CaseIterable, Identifiable {
    case onIt = "On it"
    case notToday = "Not today"

    var id: String { rawValue }
}

struct BuddyUpdate: Decodable, Equatable, Identifiable {
    enum Kind: String, Decodable {
        case request, accepted, declined, ended, ask, nudge, reply, missed, skipped, upcoming, finished
        case missedUpcoming = "missed_upcoming"
    }

    let id: String
    let pairID: String
    let name: String
    let day: String
    let kind: Kind
    let createdAt: Int64
    let message: String?
    let reply: BuddyReply?

    enum CodingKeys: String, CodingKey {
        case id, name, day, kind, message, reply
        case pairID = "pair_id"
        case createdAt = "created_at"
    }
}

struct BuddyState: Decodable, Equatable {
    let candidates: [BuddyCandidate]
    let pairs: [BuddyPair]
    let updates: [BuddyUpdate]
    var invite: BuddyInvite? = nil

    static let empty = BuddyState(candidates: [], pairs: [], updates: [])
}

enum BuddyAction: Equatable {
    case invite
    case revokeInvite(inviteID: String)
    case connect(code: String, settings: BuddySettings)
    case confirm(pairID: String, settings: BuddySettings)
    case request(buddyID: String, settings: BuddySettings)
    case accept(pairID: String)
    case decline(pairID: String)
    case cancel(pairID: String)
    case end(pairID: String)
    case settings(pairID: String, expected: BuddySettings, settings: BuddySettings)
    case ask(pairID: String, day: String)
    case nudge(pairID: String, day: String, message: BuddyNudge)
    case reply(pairID: String, nudgeID: String, day: String, message: BuddyReply)
}
