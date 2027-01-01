import XCTest
@testable import TresFort

@MainActor
final class BuddyModelTests: XCTestCase {
    @MainActor
    private final class FakeAPI: BuddyAPI {
        var snapshot = BuddyState(candidates: [.init(id: "sam", name: "Sam", groups: ["Runners"])],
                                  pairs: [], updates: [])
        var onRead: (() async throws -> Void)?
        var onPreview: (() async throws -> String)?
        var onWrite: (() async throws -> Void)?
        var reads: [String] = []
        var previews: [(code: String, bearer: String)] = []
        var writes: [(action: BuddyAction, id: String, bearer: String)] = []

        func getBuddies(jwt: String) async throws -> BuddyState {
            reads.append(jwt)
            let result = snapshot
            try await onRead?()
            return result
        }

        func previewBuddy(code: String, jwt: String) async throws -> String {
            previews.append((code, jwt))
            return try await onPreview?() ?? "Sam"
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
        XCTAssertNil(state.invite)
        XCTAssertNil(pair.connectionID)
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

    func testTodayShowsOnlyTheMembersDirectionAndPromotesTheNextReplyablePush() throws {
        let today = "2026-09-08"
        func pair(_ id: String, role: BuddyPair.Role = .member, day: String = "2026-09-08",
                  status: BuddyDay.Status = .planned, connection: String? = nil) -> BuddyPair {
            let calendar = BuddyCalendar(date: day, planned: 1, done: 0,
                                         today: BuddyDay(status: status, name: nil),
                                         yesterday: BuddyDay(status: .rest, name: nil))
            return BuddyPair(id: id, role: role, status: .active, name: "Sam", settings: BuddySettings(),
                             calendar: calendar, askedToday: false, nudgesToday: 0, connectionID: connection)
        }
        func push(_ id: String, _ day: String, reply: BuddyReply? = nil) -> BuddyUpdate {
            BuddyUpdate(id: id, pairID: "mine", name: "Sam", day: day, kind: .nudge,
                        createdAt: 0, message: "You got this", reply: reply)
        }
        let pairs = [pair("theirs", role: .buddy, connection: "mutual"),
                     pair("mine", status: .done, connection: "mutual"),
                     pair("legacy"), pair("rest", status: .rest), pair("old", day: "2026-09-07")]
        func rows(_ updates: [BuddyUpdate]) -> [TodayBuddy] {
            TodayBuddy.rows(in: BuddyState(candidates: [], pairs: pairs, updates: updates), on: today)
        }
        let earlier = push("earlier", "2026-09-07")
        let inbox = rows([push("new", today), earlier, push("expired", "2026-09-06")])
        XCTAssertEqual(inbox.map(\.id), ["mine", "legacy"])
        XCTAssertEqual(inbox.first?.pending.map(\.id), ["new", "earlier"])
        XCTAssertEqual(inbox.first?.message?.id, "new")
        XCTAssertFalse(try XCTUnwrap(inbox.first).planned)
        XCTAssertNil(inbox.last?.message)
        let answered = push("new", today, reply: .onIt)
        XCTAssertEqual(rows([answered, earlier]).first?.message, earlier)
        XCTAssertEqual(rows([answered]).first?.message, answered)
        XCTAssertEqual(rows([push("earlier", "2026-09-07", reply: .notToday)]).map(\.id), ["legacy"])
    }

    func testMutualConnectionAndPersonalCodeDecodeAlongsideOlderPairs() throws {
        let json = #"""
        {"candidates":[],"updates":[],
         "invite":{"id":"i","code":"ABCD0123456789EF","expires_at":1835479000000},
         "pairs":[{"id":"a","connection_id":"c","role":"member","status":"active","name":"Sam",
                   "settings":{"missed":true,"upcoming":true,"finished":false,"names":false,"hour":8},
                   "calendar":null,"asked_today":false,"nudges_today":0},
                  {"id":"b","connection_id":"c","role":"buddy","status":"active","name":"Sam",
                   "settings":{"missed":false,"upcoming":false,"finished":true,"names":true,"hour":9},
                   "calendar":null,"asked_today":false,"nudges_today":0}]}
        """#
        let state = try JSONDecoder().decode(BuddyState.self, from: Data(json.utf8))
        let invite = try XCTUnwrap(state.invite)
        XCTAssertEqual(invite.id, "i")
        XCTAssertEqual(invite.expiresAt, 1_835_479_000_000)
        XCTAssertEqual(invite.formattedCode, "ABCD-0123-4567-89EF")
        XCTAssertEqual(BuddyInvite.normalized(invite.formattedCode), invite.code)
        XCTAssertEqual(state.pairs.compactMap(\.connectionID), ["c", "c"])
        XCTAssertEqual(state.pairs.map(\.role), [.member, .buddy])
        XCTAssertEqual(state.pairs.map { $0.settings.names }, [false, true])
        XCTAssertEqual(state.contacts.map(\.id), ["c"])
        XCTAssertEqual(state.contacts.first?.sharing, state.pairs[0])
        XCTAssertEqual(state.contacts.first?.supporting, state.pairs[1])
        XCTAssertTrue(state.hasRoomForBuddy)
    }

    func testInviteLinkCarriesTheCodeWhereNoServerSeesIt() throws {
        let code = "ABCD0123456789EF"
        let link = BuddyInvite(id: "i", code: code, expiresAt: 1).link
        XCTAssertEqual(link.absoluteString, "https://app.tresfort.app/buddy#ABCD-0123-4567-89EF")
        XCTAssertEqual(link.path, "/buddy")
        XCTAssertNil(link.query)
        XCTAssertEqual(BuddyInvite.code(from: link), code)
        XCTAssertEqual(BuddyInvite.normalized(link.absoluteString), code)
        XCTAssertEqual(BuddyInvite.normalized("Be my workout buddy? \(link.absoluteString)\nSam"), code)
        // The /buddy page opens the installed app this way.
        XCTAssertEqual(BuddyInvite.code(from: URL(string: "tresfort://buddy?code=" + code)!), code)
        for bad in ["https://app.tresfort.app/buddy", "https://app.tresfort.app/buddy#ABCD", "https://app.tresfort.app/buddy?code=" + code,
                    "https://app.tresfort.app/join/ABC234#" + code, "https://example.com/buddy#" + code, "https://tresfort.app/buddy#" + code,
                    "http://app.tresfort.app/buddy#" + code, "https://app.tresfort.app.example.com/buddy#" + code,
                    "tresfort://buddy?code=ABCD", "tresfort://buddy?code=\(code)&x=1", "tresfort://station?code=" + code] {
            XCTAssertNil(BuddyInvite.code(from: URL(string: bad)!), bad)
        }
    }

    func testOnlyDirectConnectionsCombineAndPendingDirectRequestsReserveSpace() {
        func pair(_ id: String, _ role: BuddyPair.Role, _ connection: String? = nil,
                  pending: Bool = false) -> BuddyPair {
            BuddyPair(id: id, role: role, status: pending ? .pending : .active, name: "Sam",
                      settings: BuddySettings(), calendar: nil, askedToday: false,
                      nudgesToday: 0, connectionID: connection)
        }
        let existing = [
            pair("old-1", .member), pair("old-2", .buddy),
            pair("direct-1", .buddy, "both"), pair("direct-2", .member, "both"),
            pair("old-request", .buddy, pending: true)
        ]
        let state = BuddyState(candidates: [], pairs: existing, updates: [])
        XCTAssertEqual(Set(state.contacts.map(\.id)), ["old-1", "old-2", "both"])
        XCTAssertNil(state.contacts.first { $0.id == "old-1" }?.supporting)
        XCTAssertNil(state.contacts.first { $0.id == "old-2" }?.sharing)
        XCTAssertTrue(state.hasRoomForBuddy)
        for role in [BuddyPair.Role.member, .buddy] {
            let pending = pair("new", role, "new", pending: true)
            let full = BuddyState(candidates: [], pairs: existing + [pending], updates: [])
            XCTAssertFalse(full.hasRoomForBuddy)
            XCTAssertEqual(full.contacts.map(\.id), state.contacts.map(\.id))
        }
    }

    func testHourChoicesStopBeforeQuietHoursButKeepASavedOne() {
        XCTAssertEqual(BuddySettings().hourChoices, Array(0...20))
        XCTAssertEqual(BuddySettings(hour: 22).hourChoices, Array(0...20) + [22])
    }

    func testTheTabCountsOnlyWhatThisMemberCanAnswerNow() {
        let day = "2026-09-08"
        let calendar = BuddyCalendar(date: day, planned: 1, done: 0,
                                     today: .init(status: .planned, name: nil), yesterday: .init(status: .rest, name: nil))
        func pair(_ id: String, _ role: BuddyPair.Role, pending: Bool = false,
                  asked: Bool = false, sent: Int = 0) -> BuddyPair {
            BuddyPair(id: id, role: role, status: pending ? .pending : .active, name: "Sam",
                      settings: BuddySettings(), calendar: pending ? nil : calendar,
                      askedToday: asked, nudgesToday: sent)
        }
        func update(_ id: String, _ pair: String, _ kind: BuddyUpdate.Kind, reply: BuddyReply? = nil,
                    on date: String = "2026-09-08") -> BuddyUpdate {
            BuddyUpdate(id: id, pairID: pair, name: "Sam", day: date, kind: kind, createdAt: 1,
                        message: kind == .nudge ? "You got this" : nil, reply: reply)
        }
        func count(_ pairs: [BuddyPair], _ updates: [BuddyUpdate] = []) -> Int {
            BuddyState(candidates: [], pairs: pairs, updates: updates).attention
        }
        XCTAssertEqual(BuddyState.empty.attention, 0)
        // A request to review counts. One still waiting on them does not.
        XCTAssertEqual(count([pair("in", .buddy, pending: true)]), 1)
        XCTAssertEqual(count([pair("out", .member, pending: true)]), 0)
        // An ask counts until the day's last push. My own ask never does.
        XCTAssertEqual(count([pair("b", .buddy, asked: true, sent: 2)]), 1)
        XCTAssertEqual(count([pair("b", .buddy, asked: true, sent: 3)]), 0)
        XCTAssertEqual(count([pair("m", .member, asked: true)]), 0)
        // Each push still open to a reply counts. Past updates do not.
        XCTAssertEqual(count([pair("m", .member), pair("b", .buddy)], [
            update("1", "m", .nudge), update("2", "m", .nudge, on: "2026-09-07"),
            update("3", "m", .nudge, reply: .onIt), update("4", "m", .nudge, on: "2026-09-06"),
            update("5", "b", .missed), update("6", "b", .finished)
        ]), 2)
    }

    func testMutualActionsUseSeparateReceiptsAndTheReviewedSharingChoices() {
        XCTAssertEqual(BuddyAction.invite.body(id: "first") as? [String: String],
                       ["id": "first", "action": "invite"])
        XCTAssertEqual(BuddyAction.revokeInvite(inviteID: "old").body(id: "next") as? [String: String],
                       ["id": "next", "action": "revoke_invite", "invite_id": "old"])
        let settings = BuddySettings(names: false, hour: 19)
        let choices = ["missed": true, "upcoming": true, "finished": false, "names": false, "hour": 19] as NSDictionary
        let connect = BuddyAction.connect(code: "ABCD0123456789EF", settings: settings)
        XCTAssertEqual(connect.body(id: "request") as NSDictionary, [
            "id": "request", "action": "connect", "code": "ABCD0123456789EF", "settings": choices
        ] as NSDictionary)
        let confirm = BuddyAction.confirm(pairID: "p", settings: settings)
        XCTAssertEqual(confirm.body(id: "accept") as NSDictionary, [
            "id": "accept", "action": "confirm", "pair_id": "p", "settings": choices
        ] as NSDictionary)
    }

    func testCodePreviewRequiresASessionAndACompleteCodeWithoutWriting() async {
        let api = FakeAPI()
        let model = BuddyModel(api: api)
        _ = await model.preview(code: "ABCD0123456789EF")
        model.setSession(jwt: "first", userID: "me")
        for code in ["", "ABCD0123456789E", "ABCD0123456789EG", "ABCD0123456789EF1", "ＡBCD0123456789EF"] {
            let result = await model.preview(code: code)
            XCTAssertNil(result)
            XCTAssertNotNil(model.previewError)
        }
        XCTAssertTrue(api.previews.isEmpty)
        let name = await model.preview(code: " abcd-0123 4567-89ef\n")
        XCTAssertEqual(name, "Sam")
        XCTAssertNil(model.previewError)
        XCTAssertEqual(api.previews.map(\.code), ["ABCD0123456789EF"])
        XCTAssertEqual(api.previews.map(\.bearer), ["first"])
        XCTAssertTrue(api.writes.isEmpty)
    }

    func testChangingCodeOrAccountDiscardsPreviewNameAndFailure() async {
        let api = FakeAPI()
        let model = await ready(api)
        api.onPreview = { [weak model] in
            model?.clearPreview()
            return "Previous code"
        }
        let discarded = await model.preview(code: "ABCD0123456789EF")
        XCTAssertNil(discarded)
        api.onPreview = { [weak model] in
            model?.setSession(jwt: "other", userID: "other")
            return "Previous account"
        }
        let switched = await model.preview(code: "ABCD0123456789EF")
        XCTAssertNil(switched)
        api.onPreview = { [weak model] in
            model?.invalidate()
            throw APIError.http(404, "unavailable")
        }
        let unavailable = await model.preview(code: "ABCD0123456789EF")
        XCTAssertNil(unavailable)
        XCTAssertNil(model.previewError)
        XCTAssertFalse(model.isPreviewing)
        XCTAssertTrue(api.writes.isEmpty)
    }

    func testUnavailablePreviewDoesNotEchoPrivateInputOrRetireValidFeed() async {
        let api = FakeAPI()
        let model = await ready(api)
        api.onPreview = { throw APIError.http(404, "private input ABCD0123456789EF") }
        let name = await model.preview(code: "ABCD0123456789EF")
        XCTAssertNil(name)
        XCTAssertEqual(model.previewError, "This invite has expired or was already used. Ask your friend for a new one.")
        XCTAssertTrue(model.canSend)
        XCTAssertEqual(model.state, api.snapshot)
        XCTAssertFalse(model.canRetry)
        XCTAssertTrue(api.writes.isEmpty)
    }

    func testPreviewPostsTheCodeToTheSignedInEndpoint() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [BuddyPreviewProtocol.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let api = APIClient(baseURL: URL(string: "https://buddy.test")!, transport: session)
        let name = try await api.previewBuddy(code: "ABCD0123456789EF", jwt: "fixture")
        XCTAssertEqual(name, "Sam")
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

private final class BuddyPreviewProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        XCTAssertEqual(request.url?.absoluteString, "https://buddy.test/api/buddies/preview")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fixture")
        let body: Any?
        if let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            body = try? JSONSerialization.jsonObject(with: stream)
        } else {
            body = try? JSONSerialization.jsonObject(with: request.httpBody ?? Data())
        }
        XCTAssertEqual(body as? [String: String], ["code": "ABCD0123456789EF"])
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200,
            httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(#"{"name":"Sam"}"#.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
