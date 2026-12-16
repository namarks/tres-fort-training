import Foundation

@MainActor
protocol BuddyAPI {
    func getBuddies(jwt: String) async throws -> BuddyState
    func previewBuddy(code: String, jwt: String) async throws -> String
    func sendBuddyAction(_ action: BuddyAction, id: String, jwt: String) async throws
}

extension APIClient: BuddyAPI {
    func getBuddies(jwt: String) async throws -> BuddyState {
        try await get("api/buddies", jwt: jwt)
    }

    func previewBuddy(code: String, jwt: String) async throws -> String {
        struct Preview: Decodable { let name: String }
        let preview: Preview = try await post("api/buddies/preview", body: ["code": code], jwt: jwt)
        return preview.name
    }

    func sendBuddyAction(_ action: BuddyAction, id: String, jwt: String) async throws {
        struct Receipt: Decodable { let ok: Bool }
        let receipt: Receipt = try await post("api/buddies", body: action.body(id: id), jwt: jwt)
        guard receipt.ok else { throw APIError.decoding("Buddy action unconfirmed") }
    }
}

private extension BuddySettings {
    var fields: [String: Any] {
        ["missed": missed, "upcoming": upcoming, "finished": finished, "names": names, "hour": hour]
    }
}

extension BuddyAction {
    /// Each action has its own closed set of fields. Preserve the complete
    /// previously reviewed settings so a stale edit cannot re-enable sharing.
    func body(id: String) -> [String: Any] {
        switch self {
        case .invite:
            return ["id": id, "action": "invite"]
        case let .revokeInvite(inviteID):
            return ["id": id, "action": "revoke_invite", "invite_id": inviteID]
        case let .connect(code, settings):
            return ["id": id, "action": "connect", "code": code, "settings": settings.fields]
        case let .confirm(pairID, settings):
            return ["id": id, "action": "confirm", "pair_id": pairID, "settings": settings.fields]
        case let .request(buddyID, settings):
            return ["id": id, "action": "request", "buddy_id": buddyID, "settings": settings.fields]
        case let .accept(pairID):
            return ["id": id, "action": "accept", "pair_id": pairID]
        case let .decline(pairID):
            return ["id": id, "action": "decline", "pair_id": pairID]
        case let .cancel(pairID):
            return ["id": id, "action": "cancel", "pair_id": pairID]
        case let .end(pairID):
            return ["id": id, "action": "end", "pair_id": pairID]
        case let .settings(pairID, expected, settings):
            return ["id": id, "action": "settings", "pair_id": pairID,
                    "expected": expected.fields, "settings": settings.fields]
        case let .ask(pairID, day):
            return ["id": id, "action": "ask", "pair_id": pairID, "day": day]
        case let .nudge(pairID, day, message):
            return ["id": id, "action": "nudge", "pair_id": pairID, "day": day, "message": message.rawValue]
        case let .reply(pairID, nudgeID, day, message):
            return ["id": id, "action": "reply", "pair_id": pairID, "nudge_id": nudgeID,
                    "day": day, "message": message.rawValue]
        }
    }
}
