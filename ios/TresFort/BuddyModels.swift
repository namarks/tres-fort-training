import Foundation

// Matches src/buddies.ts. A pair is directional. A reciprocal agreement
// has its own ID, settings and calendar.
struct BuddySettings: Decodable, Equatable {
    var missed = true
    var upcoming = true
    var finished = false
    var names = true
    var hour = 8
}

struct BuddyCandidate: Decodable, Identifiable, Equatable {
    let id: String
    let name: String
    let groups: [String]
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

    enum CodingKeys: String, CodingKey {
        case id, role, status, name, settings, calendar
        case askedToday = "asked_today"
        case nudgesToday = "nudges_today"
    }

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

    static let empty = BuddyState(candidates: [], pairs: [], updates: [])
}

enum BuddyAction: Equatable {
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
