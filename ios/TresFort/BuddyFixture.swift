#if DEBUG && targetEnvironment(simulator)
import Foundation

/// Two views of the same fictional pair. The supporter starts with an
/// invitation, the member with an unanswered message. All HTTP stays local.
struct BuddyFixture {
    private let pair = "00000000-0000-4000-8000-000000000001"
    private let nudge = "00000000-0000-4000-8000-000000000002"
    private let day = "2026-09-08"
    private var accepted = false
    private var asked = false
    private var sent = 0
    private var reply: String?
    private var reciprocal: (id: String, settings: [String: Any])?

    func state(for scenario: UIFixtureScenario) -> [String: Any] {
        guard scenario.isBuddy else { return ["pairs": [], "candidates": [], "updates": []] }
        let member = scenario == .buddyMember
        let active = member || accepted
        let calendar: [String: Any] = [
            "date": day, "done": 1, "planned": 2,
            "today": ["name": "Workout A", "status": "planned"],
            "yesterday": ["status": "done"]
        ]
        var relationship: [String: Any] = [
            "id": pair, "name": "Sam", "role": member ? "member" : "buddy",
            "status": active ? "active" : "pending", "asked_today": member ? asked : accepted,
            "nudges_today": member ? 1 : sent,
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
            update["reply"] = reply
        }
        var pairs = [relationship]
        var candidates = [[String: Any]]()
        if let reciprocal {
            pairs.append(["id": reciprocal.id, "name": "Sam", "role": "member", "status": "pending",
                          "asked_today": false, "nudges_today": 0, "settings": reciprocal.settings])
        } else if !member {
            candidates.append(["id": "synthetic-ui-user", "name": "Sam", "groups": ["Synthetic Crew"]])
        }
        return ["pairs": pairs, "updates": [update], "candidates": candidates]
    }

    mutating func apply(_ body: [String: Any], for scenario: UIFixtureScenario) -> Bool {
        guard let id = body["id"] as? String, UUID(uuidString: id) != nil else { return false }
        if scenario == .buddySupport, body["action"] as? String == "request", reciprocal == nil,
           body["buddy_id"] as? String == "synthetic-ui-user",
           let settings = body["settings"] as? [String: Any], settings["missed"] as? Bool == true,
           settings["finished"] as? Bool == false, settings["hour"] as? Int == 8 {
            reciprocal = (id, settings)
            return true
        }
        if let reciprocal, body["action"] as? String == "cancel", body["pair_id"] as? String == reciprocal.id {
            self.reciprocal = nil
            return true
        }
        guard body["pair_id"] as? String == pair else { return false }
        let currentDay = body["day"] as? String == day
        switch (scenario, body["action"] as? String) {
        case (.buddySupport, "accept") where !accepted: accepted = true
        case (.buddySupport, "nudge") where accepted && currentDay && body["message"] as? String == "You got this":
            sent += 1
        case (.buddyMember, "ask") where currentDay && !asked: asked = true
        case (.buddyMember, "reply") where currentDay && body["nudge_id"] as? String == nudge && body["message"] as? String == "On it":
            reply = "On it"
        default: return false
        }
        return true
    }
}
#endif
