#if DEBUG && targetEnvironment(simulator)
import Foundation

/// Fictional private connections without any group membership.
struct BuddyFixture {
    static let friendCode = "1234567890ABCDEF"
    private let pair = "00000000-0000-4000-8000-000000000001"
    private let nudge = "00000000-0000-4000-8000-000000000002"
    private let earlierNudge = "00000000-0000-4000-8000-000000000005"
    private let repeatedNudge = "00000000-0000-4000-8000-000000000008"
    private let inbox = ProcessInfo.processInfo.environment["TRESFORT_UI_BUDDY_INBOX"] == "1"
    private let day = "2026-09-08"
    private var accepted = false
    private var ended = false
    private var asked = false
    private var sent = 0
    private var replies: [String: String] = [:]
    private var invite: [String: Any]?
    private var pending: [String: Any]?

    func state(for scenario: UIFixtureScenario) -> [String: Any] {
        guard scenario.isBuddy, !ended else { return ["pairs": [], "candidates": [], "updates": []] }
        if scenario == .buddyInvite {
            var result: [String: Any] = ["pairs": pending.map { [$0] } ?? [], "updates": [], "candidates": []]
            result["invite"] = invite
            return result
        }
        let member = scenario == .buddyMember
        let active = member || accepted
        let calendar: [String: Any] = [
            "date": day, "done": 1, "planned": 2,
            "today": ["name": "Workout A", "status": "planned"],
            "yesterday": ["status": "done"]
        ]
        var relationship: [String: Any] = [
            "id": pair, "connection_id": pair, "name": "Sam", "role": member ? "member" : "buddy",
            "status": active ? "active" : "pending", "asked_today": member ? asked : (accepted && sent == 0),
            "nudges_today": member ? (inbox ? 2 : 1) : sent,
            "settings": ["missed": true, "upcoming": true, "finished": false, "names": true, "hour": 8] as [String: Any]
        ]
        if active { relationship["calendar"] = calendar }
        var update: [String: Any] = [
            "id": member ? nudge : "00000000-0000-4000-8000-000000000003",
            "pair_id": pair, "day": day, "created_at": 1_788_912_000_000,
            "name": "Sam", "kind": member ? "nudge" : accepted ? "ask" : "request"
        ]
        if member {
            update["message"] = "You got this"
            update["reply"] = replies[nudge]
        }
        var pairs = [relationship]
        var updates = [update]
        if active {
            var reverse = relationship
            reverse["id"] = "00000000-0000-4000-8000-000000000004"
            reverse["role"] = member ? "buddy" : "member"
            reverse["asked_today"] = false
            reverse["nudges_today"] = 0
            pairs.append(reverse)
            if member && inbox {
                var repeated = update
                repeated["id"] = repeatedNudge
                repeated["created_at"] = 1_788_911_000_000
                repeated["reply"] = replies[repeatedNudge]
                updates.append(repeated)

                var earlier = update
                earlier["id"] = earlierNudge
                earlier["day"] = "2026-09-07"
                earlier["created_at"] = 1_788_825_600_000
                earlier["message"] = "Want company?"
                earlier["reply"] = replies[earlierNudge]
                updates.append(earlier)

                // Lee's supporting direction comes first. Only the member
                // direction owns an ask, even though both share a connection.
                let connection = "00000000-0000-4000-8000-000000000006"
                reverse["name"] = "Lee"
                reverse["connection_id"] = connection
                reverse["id"] = connection
                pairs.append(reverse)
                reverse["id"] = "00000000-0000-4000-8000-000000000007"
                reverse["role"] = "member"
                pairs.append(reverse)
            }
        }
        return ["pairs": pairs, "updates": updates, "candidates": []]
    }

    mutating func apply(_ body: [String: Any], for scenario: UIFixtureScenario) -> Bool {
        guard let id = body["id"] as? String, UUID(uuidString: id) != nil else { return false }
        if scenario == .buddyInvite {
            switch body["action"] as? String {
            case "invite":
                invite = ["id": id, "code": "ABCD1234EFAB5678",
                          "expires_at": Int64(Date().addingTimeInterval(86400).timeIntervalSince1970 * 1000)]
            case "revoke_invite" where invite != nil && body["invite_id"] as? String == invite?["id"] as? String:
                invite = nil
            case "connect" where body["code"] as? String == Self.friendCode:
                guard let settings = body["settings"] as? [String: Any] else { return false }
                pending = ["id": id, "connection_id": id, "name": "Sam", "role": "member", "status": "pending",
                           "asked_today": false, "nudges_today": 0, "settings": settings]
            case "cancel" where pending != nil && body["pair_id"] as? String == pending?["id"] as? String:
                pending = nil
            default: return false
            }
            return true
        }
        guard body["pair_id"] as? String == pair else { return false }
        let currentDay = body["day"] as? String == day
        switch (scenario, body["action"] as? String) {
        case (.buddySupport, "confirm") where !accepted && body["settings"] != nil: accepted = true
        case (.buddySupport, "nudge") where accepted && currentDay && body["message"] as? String == "You got this":
            sent += 1
        case (.buddyMember, "end") where !inbox: ended = true
        case (.buddyMember, "ask") where currentDay && !asked: asked = true
        case (.buddyMember, "reply"):
            guard let target = body["nudge_id"] as? String, replies[target] == nil,
                  let message = body["message"] as? String, BuddyReply(rawValue: message) != nil else { return false }
            let todayPush = currentDay && (target == nudge || (inbox && target == repeatedNudge))
            let yesterdayPush = inbox && target == earlierNudge && body["day"] as? String == "2026-09-07"
            guard todayPush || yesterdayPush else { return false }
            replies[target] = message
        default: return false
        }
        return true
    }
}
#endif
