import UserNotifications
import XCTest
@testable import TresFort

@MainActor
final class BuddyNotificationTests: XCTestCase {
    // Same synthetic event as the Worker APNs contract.
    private let eventID = "00000000-0000-4000-8000-000000000002"
    private let reference = "3c7df49cba6d3bf2fe8f830f60396ae6f2fd1008f51a715aa6efc2e1fdf6df29"
    private let pairID = "00000000-0000-4000-8000-000000000001"
    private let day = "2026-12-16"

    private func notification(_ category: BuddyNotification.Category,
                              message: String? = nil) -> BuddyNotification {
        BuddyNotification(categoryID: category.rawValue, reference: reference,
                          actionID: message.map { category.rawValue + "." + $0 }
                              ?? UNNotificationDefaultActionIdentifier)!
    }

    private func update(_ kind: BuddyUpdate.Kind, day: String? = nil,
                        reply: BuddyReply? = nil) -> BuddyUpdate {
        BuddyUpdate(id: eventID, pairID: pairID, name: "Sam", day: day ?? self.day, kind: kind,
                    createdAt: 1_797_422_400_000, message: kind == .nudge ? "You got this" : nil, reply: reply)
    }

    private func pair(_ role: BuddyPair.Role, status: BuddyPair.Status = .active, sent: Int = 0,
                      asked: Bool = true, today: BuddyDay.Status = .planned) -> BuddyPair {
        let calendar = BuddyCalendar(date: day, planned: 2, done: 1,
                                     today: BuddyDay(status: today, name: nil),
                                     yesterday: BuddyDay(status: .missed, name: nil))
        return BuddyPair(id: pairID, role: role, status: status, name: "Sam", settings: BuddySettings(),
                         calendar: calendar, askedToday: asked, nudgesToday: sent)
    }

    func testCategoriesExposeOnlyAuthenticatedForegroundChoices() {
        let categories = BuddyNotification.Category.allCases.map(\.registration)
        XCTAssertEqual(categories.map(\.identifier), ["BUDDY_ENCOURAGE", "BUDDY_REPLY", "BUDDY_OPEN"])
        XCTAssertEqual(categories.map { $0.actions.map(\.title) },
                       [["You got this", "Go do it today", "Want company?"], ["On it", "Not today"], []])
        for category in categories {
            for action in category.actions {
                XCTAssertTrue(action.options.contains([.foreground, .authenticationRequired]))
                let parsed = BuddyNotification(categoryID: category.identifier, reference: reference,
                                               actionID: action.identifier)
                XCTAssertEqual(parsed?.message, action.title)
            }
        }
        XCTAssertNil(BuddyNotification(categoryID: "BUDDY_REPLY", reference: reference,
                                       actionID: "BUDDY_ENCOURAGE.You got this"))
        XCTAssertNil(BuddyNotification(categoryID: "BUDDY_REPLY", reference: reference,
                                       actionID: UNNotificationDismissActionIdentifier))
        XCTAssertNil(BuddyNotification(categoryID: "BUDDY_OPEN", reference: eventID,
                                       actionID: UNNotificationDefaultActionIdentifier))
    }

    func testReferenceAndReceiptRemainStableForAnExactRetry() {
        XCTAssertEqual(BuddyNotification.reference(for: eventID), reference)
        XCTAssertEqual(BuddyNotification.reference(for: "morning:\(pairID):\(day)"),
                       "876dea8d5e290c2ea49d56273f0a8e59594d8174968248eff92e857fcfd235f7")
        let receipt = notification(.reply, message: "On it").receipt(for: "member")
        XCTAssertNotNil(UUID(uuidString: receipt))
        XCTAssertEqual(notification(.reply, message: "On it").receipt(for: "member"), receipt)
        XCTAssertNotEqual(notification(.reply, message: "On it").receipt(for: "another"), receipt)
    }

    func testEncouragementRequiresCurrentMemberDayRoleAndRemainingAllowance() {
        let button = notification(.encourage, message: "Want company?")
        for kind in [BuddyUpdate.Kind.ask, .missed, .upcoming, .missedUpcoming] {
            XCTAssertEqual(button.action(for: update(kind), pair: pair(.buddy, sent: 2)),
                           .nudge(pairID: pairID, day: day, message: .wantCompany))
        }
        XCTAssertNil(button.action(for: update(.ask), pair: pair(.buddy, sent: 3)))
        XCTAssertNil(button.action(for: update(.ask), pair: pair(.buddy, sent: 1, asked: false)))
        XCTAssertNil(button.action(for: update(.ask), pair: pair(.buddy, today: .done)))
        XCTAssertNil(button.action(for: update(.ask), pair: pair(.member)))
        XCTAssertNil(button.action(for: update(.ask), pair: pair(.buddy, status: .pending)))
        XCTAssertNil(button.action(for: update(.ask, day: "2026-12-15"), pair: pair(.buddy)))
        XCTAssertNil(button.action(for: update(.finished), pair: pair(.buddy)))
    }

    func testRepliesStayOnTheOriginalDayAndCannotReplaceAReply() {
        let button = notification(.reply, message: "Not today")
        XCTAssertEqual(button.action(for: update(.nudge, day: "2026-12-15"), pair: pair(.member)),
                       .reply(pairID: pairID, nudgeID: eventID, day: "2026-12-15", message: .notToday))
        XCTAssertNil(button.action(for: update(.nudge, day: "2026-12-14"), pair: pair(.member)))
        XCTAssertNil(button.action(for: update(.nudge, reply: .onIt), pair: pair(.member)))
        XCTAssertNil(button.action(for: update(.nudge), pair: pair(.buddy)))
        XCTAssertNil(button.action(for: update(.request), pair: pair(.member)))
    }

    @MainActor private final class FakeAPI: BuddyAPI {
        var feed: BuddyState = .empty
        var reading: (() -> Void)?
        var failRead = false
        var writes: [(BuddyAction, String)] = []
        func previewBuddy(code: String, jwt: String) async throws -> String {
            XCTFail("Notification actions must never look up an invite")
            throw URLError(.badURL)
        }
        func getBuddies(jwt: String) async throws -> BuddyState {
            reading?()
            if failRead { throw URLError(.notConnectedToInternet) }
            return feed
        }
        func sendBuddyAction(_ action: BuddyAction, id: String, jwt: String) async throws {
            writes.append((action, id))
        }
    }

    func testColdStartOpensWithoutSendingThenAButtonUsesFreshFeed() async {
        let inbox = BuddyNotificationInbox()
        inbox.receive(notification(.reply))
        let button = notification(.reply, message: "On it")
        inbox.receive(button)
        let api = FakeAPI()
        let model = BuddyModel(api: api)
        model.setSession(jwt: "fixture", userID: "member")
        api.feed = BuddyState(candidates: [], pairs: [pair(.member)], updates: [update(.nudge)])
        let open = inbox.first!
        let destination = await open.handle(using: model)
        XCTAssertEqual(destination, .today)
        XCTAssertTrue(api.writes.isEmpty)
        inbox.consume(open)
        XCTAssertEqual(inbox.first?.id, button.id)
        let result = await button.handle(using: model)
        XCTAssertEqual(result, .today)
        XCTAssertEqual(api.writes.map { $0.0 }, [.reply(pairID: pairID, nudgeID: eventID, day: day, message: .onIt)])
        XCTAssertEqual(api.writes.first?.1, button.receipt(for: "member"))
        XCTAssertTrue(model.notificationFeedback?.contains("On it") == true)
    }

    func testOlderUnansweredMessageOpensTheFullList() async {
        let api = FakeAPI()
        let model = BuddyModel(api: api)
        model.setSession(jwt: "fixture", userID: "member")
        let newer = BuddyUpdate(id: "newer", pairID: pairID, name: "Sam", day: day, kind: .nudge,
                                createdAt: 1_797_422_500_000, message: "Want company?", reply: nil)
        api.feed = BuddyState(candidates: [], pairs: [pair(.member)], updates: [newer, update(.nudge)])
        let destination = await notification(.reply).handle(using: model)
        XCTAssertEqual(destination, .buddies)
        XCTAssertTrue(api.writes.isEmpty)
    }

    func testLostAccessOfflineAndSwitchedSessionsNeverUseAnEarlierFeed() async {
        let api = FakeAPI()
        let model = BuddyModel(api: api)
        model.setSession(jwt: "fixture", userID: "member")
        let feed = BuddyState(candidates: [], pairs: [pair(.buddy)], updates: [update(.ask)])
        api.feed = feed
        await model.refresh()
        let button = notification(.encourage, message: "Go do it today")
        api.feed = .empty
        let withdrawn = await button.handle(using: model)
        XCTAssertEqual(withdrawn, .buddies)
        XCTAssertNotNil(model.notificationFeedback)
        api.feed = feed
        await model.refresh()
        api.failRead = true
        let offline = await button.handle(using: model)
        XCTAssertEqual(offline, .buddies)
        api.failRead = false
        api.reading = { [weak model] in model?.setSession(jwt: "other-fixture", userID: "other") }
        let switched = await button.handle(using: model)
        XCTAssertNil(switched)
        XCTAssertTrue(api.writes.isEmpty)
        XCTAssertNil(model.notificationFeedback)
    }

    @MainActor private final class NotificationCenterStub: WorkoutReminderCenter {
        var status = UNAuthorizationStatus.notDetermined
        var prompts = 0
        func authorizationStatus() async -> UNAuthorizationStatus { status }
        func requestAuthorization() async -> Bool {
            prompts += 1
            status = .authorized
            return true
        }
        func add(_ request: UNNotificationRequest) async throws {}
        func pendingIdentifiers() async -> [String] { [] }
        func deliveredIdentifiers() async -> [String] { [] }
        func removePending(_ identifiers: [String]) {}
        func removeDelivered(_ identifiers: [String]) {}
    }

    func testPairingPromptsOnceAndRespectsDeniedOrQuietSettings() async {
        let center = NotificationCenterStub()
        let coordinator = WorkoutReminderCoordinator(center: center)
        var registrations = 0
        let permission = ScheduleReminderPermissionModel(
            readStatus: { await coordinator.authorizationStatus() },
            requestPermission: { await coordinator.requestAuthorization() },
            didChange: {})
        let refresh = Task { await permission.refresh() }
        await BuddyPermission.requestAfterPairing(permission: permission) { registrations += 1 }
        await refresh.value
        XCTAssertEqual(permission.state, .allowed)
        XCTAssertEqual(registrations, 1)
        center.status = .denied
        await BuddyPermission.requestAfterPairing(permission: permission) { registrations += 1 }
        XCTAssertEqual(permission.state, .denied)
        XCTAssertEqual(registrations, 1)
        center.status = .provisional
        await BuddyPermission.requestAfterPairing(permission: permission) { registrations += 1 }
        XCTAssertEqual(permission.state, .quiet)
        XCTAssertEqual(registrations, 2)
        XCTAssertEqual(center.prompts, 1)
    }
}
