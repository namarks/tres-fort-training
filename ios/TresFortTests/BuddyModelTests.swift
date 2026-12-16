import XCTest
@testable import TresFort

@MainActor
final class BuddyModelTests: XCTestCase {
    @MainActor
    private final class FakeAPI: BuddyAPI {
        var snapshot = BuddyState(candidates: [.init(id: "sam", name: "Sam", groups: ["Runners"])],
                                  pairs: [], updates: [])
        var onRead: (() async throws -> Void)?
        var onWrite: (() async throws -> Void)?
        var reads: [String] = []
        var writes: [(action: BuddyAction, id: String, bearer: String)] = []

        func getBuddies(jwt: String) async throws -> BuddyState {
            reads.append(jwt)
            let result = snapshot
            try await onRead?()
            return result
        }

        func sendBuddyAction(_ action: BuddyAction, id: String, jwt: String) async throws {
            writes.append((action, id, jwt))
            try await onWrite?()
        }
    }

    private let request = BuddyAction.request(buddyID: "sam", settings: BuddySettings())

    private func ready(_ api: FakeAPI) async -> BuddyModel {
        let model = BuddyModel(api: api)
        model.setSession(jwt: "first", userID: "me")
        await model.refresh()
        XCTAssertTrue(model.canSend)
        return model
    }

    func testWireProjectionAndReplyWindowFollowTheMembersCivilDay() throws {
        let json = #"""
        {"candidates":[{"id":"kim","name":"Kim","groups":["Team"]}],
         "pairs":[{"id":"p","role":"member","status":"active","name":"Sam",
                   "settings":{"missed":true,"upcoming":true,"finished":false,"names":true,"hour":8},
                   "calendar":{"date":"2028-03-01","planned":2,"done":1,
                               "today":{"status":"planned","name":"Run"},"yesterday":{"status":"silent","name":null}},
                   "asked_today":true,"nudges_today":1}],
         "updates":[{"id":"n","pair_id":"p","name":"Sam","day":"2028-02-29","kind":"nudge",
                     "created_at":1835478000000,"message":"Want company?","reply":null},
                    {"id":"morning:p:2028-03-01","pair_id":"p","name":"Sam","day":"2028-03-01",
                     "kind":"missed_upcoming","created_at":1835479000000,"message":null,"reply":null}]}
        """#
        let state = try JSONDecoder().decode(BuddyState.self, from: Data(json.utf8))
        let pair = try XCTUnwrap(state.pairs.first)
        XCTAssertEqual(pair.settings, BuddySettings())
        XCTAssertEqual(pair.calendar?.yesterday.status, .silent)
        XCTAssertTrue(pair.askedToday)
        XCTAssertEqual(pair.nudgesToday, 1)
        XCTAssertEqual(state.updates.last?.kind, .missedUpcoming)
        XCTAssertTrue(pair.canReply(to: state.updates[0]))
        XCTAssertFalse(pair.canReply(to: state.updates[1]))
        for replacement in [("2028-02-29", "2028-02-28"), ("member", "buddy"), ("active", "pending"),
                            (#""reply":null"#, #""reply":"On it""#), (#""pair_id":"p""#, #""pair_id":"other""#)] {
            let data = Data(json.replacingOccurrences(of: replacement.0, with: replacement.1).utf8)
            let changed = try JSONDecoder().decode(BuddyState.self, from: data)
            XCTAssertFalse(changed.pairs[0].canReply(to: changed.updates[0]))
        }
    }

    func testWireActionsPreserveExpectedSharingAndOnlySendFixedMessages() {
        let settings = BuddySettings(names: false, hour: 0)
        let update = BuddyAction.settings(pairID: "p", expected: BuddySettings(), settings: settings)
        let body = update.body(id: "key")
        XCTAssertEqual(Set(body.keys), ["id", "action", "pair_id", "expected", "settings"])
        XCTAssertEqual(body["expected"] as? NSDictionary, request.body(id: "key")["settings"] as? NSDictionary)
        XCTAssertEqual(body["settings"] as? NSDictionary, [
            "missed": true, "upcoming": true, "finished": false, "names": false, "hour": 0
        ] as NSDictionary)
        let nudge = BuddyAction.nudge(pairID: "p", day: "2026-12-16", message: .goDoItToday)
        XCTAssertEqual(nudge.body(id: "key") as? [String: String],
                       ["id": "key", "action": "nudge", "pair_id": "p", "day": "2026-12-16", "message": "Go do it today"])
        let reply = BuddyAction.reply(pairID: "p", nudgeID: "n", day: "2026-12-16", message: .notToday)
        XCTAssertEqual(reply.body(id: "key") as? [String: String],
                       ["id": "key", "action": "reply", "pair_id": "p", "nudge_id": "n",
                        "day": "2026-12-16", "message": "Not today"])
    }

    func testUncertainSendPreservesExactReceiptAndBlocksOtherActionsUntilRetry() async {
        let api = FakeAPI()
        let model = await ready(api)
        api.onWrite = { throw URLError(.timedOut) }
        let sent = await model.send(request)
        XCTAssertFalse(sent)
        XCTAssertTrue(model.canRetry)
        XCTAssertEqual(model.pendingAction, request)
        XCTAssertNotNil(UUID(uuidString: api.writes[0].id))
        await model.refresh()
        await model.send(.end(pairID: "other"))
        XCTAssertEqual(api.writes.count, 1)
        XCTAssertEqual(api.reads.count, 1)
        api.onWrite = nil
        let retried = await model.retry()
        XCTAssertTrue(retried)
        XCTAssertEqual(api.writes.map(\.action), [request, request])
        XCTAssertEqual(api.writes[0].id, api.writes[1].id)
        XCTAssertFalse(model.canRetry)
        XCTAssertTrue(model.canSend)
    }

    func testAcknowledgedWriteNeverRepeatsAfterFailedRead() async {
        let api = FakeAPI()
        let model = await ready(api)
        api.onRead = { throw URLError(.notConnectedToInternet) }
        let sent = await model.send(request, id: "original")
        XCTAssertTrue(sent)
        XCTAssertEqual(model.notice, "Request sent.")
        XCTAssertNotNil(model.error)
        XCTAssertEqual(model.state, .empty)
        XCTAssertTrue(model.isStale)
        XCTAssertFalse(model.canRetry)
        await model.retry()
        await model.send(request)
        api.onRead = nil
        await model.refresh()
        XCTAssertEqual(api.writes.map(\.id), ["original"])
        XCTAssertEqual(api.reads.count, 3)
        XCTAssertTrue(model.canSend)
    }

    func testRejectedWriteReloadsAndExplainsWithoutOfferingRetry() async {
        let api = FakeAPI()
        let model = await ready(api)
        api.onWrite = { throw APIError.http(429, #"{"error":"daily_limit"}"#) }
        api.snapshot = .empty
        let sent = await model.send(request)
        XCTAssertFalse(sent)
        XCTAssertEqual(model.state, .empty)
        XCTAssertTrue(model.error?.contains("24 hours") == true)
        XCTAssertFalse(model.canRetry)
        XCTAssertTrue(model.canSend)
    }

    func testPushDuringAnOlderReadWaitsForAFeedThatCanIncludeIt() async throws {
        let api = FakeAPI()
        let model = await ready(api)
        var resume: CheckedContinuation<Void, Never>?
        api.onRead = { await withCheckedContinuation { resume = $0 } }
        let oldRead = Task { await model.refresh() }
        for _ in 0..<100 where resume == nil { await Task.yield() }
        let continuation = try XCTUnwrap(resume)
        api.onRead = nil
        api.snapshot = .empty
        Task { @MainActor in continuation.resume() }
        let fresh = await model.refresh(afterChange: true)
        _ = await oldRead.value
        XCTAssertTrue(fresh)
        XCTAssertEqual(api.reads.count, 3)
        XCTAssertEqual(model.state, .empty)
        XCTAssertTrue(model.canSend)
    }

    func testGroupSafetyChangeFencesOldReadEvenIfTransportIgnoresCancellation() async {
        let api = FakeAPI()
        let model = await ready(api)
        api.onRead = { [weak model] in model?.invalidate() }
        let loaded = await model.refresh()
        XCTAssertFalse(loaded)
        XCTAssertEqual(model.state, .empty)
        XCTAssertFalse(model.canSend)
        XCTAssertFalse(model.isLoading)
    }

    func testSignOutAndBackDuringSendFencesTheOldWriteAndItsRefresh() async {
        let api = FakeAPI()
        let model = await ready(api)
        api.onWrite = { [weak model] in
            model?.setSession(jwt: nil, userID: nil)
            model?.setSession(jwt: "first", userID: "me")
        }
        let sent = await model.send(request)
        XCTAssertFalse(sent)
        XCTAssertEqual(api.reads.count, 1)
        XCTAssertNil(model.notice)
        XCTAssertNil(model.error)
        XCTAssertFalse(model.canRetry)
        XCTAssertFalse(model.canSend)
    }

    func testRenewalKeepsExactReceiptAndAChangedAccountCannotRetry() async {
        let api = FakeAPI()
        let model = BuddyModel(api: api)
        let claims = Data(#"{"sub":"me","sid":"session-a"}"#.utf8).base64EncodedString()
        let first = "header." + claims + ".first"
        let renewed = "header." + claims + ".renewed"
        model.setSession(jwt: first, userID: "me")
        await model.refresh()
        api.onWrite = { throw URLError(.networkConnectionLost) }
        await model.send(request)
        model.setSession(jwt: renewed, userID: "me")
        await model.retry()
        XCTAssertEqual(api.writes.map(\.bearer), [first, renewed])
        XCTAssertEqual(Set(api.writes.map(\.id)).count, 1)
        model.setSession(jwt: renewed, userID: "someone-else")
        XCTAssertFalse(model.hasCurrentSession)
        XCTAssertNil(model.pendingAction)
        await model.retry()
        XCTAssertEqual(api.writes.count, 2)
    }

    func testRetiredModelCannotSendOrPublishRead() async {
        let api = FakeAPI()
        var current = true
        let model = BuddyModel(api: api, isCurrent: { current })
        model.setSession(jwt: "first", userID: "me")
        api.onRead = { current = false }
        let loaded = await model.refresh()
        XCTAssertFalse(loaded)
        XCTAssertEqual(model.state, .empty)
        await model.send(request)
        XCTAssertTrue(api.writes.isEmpty)
    }
}
