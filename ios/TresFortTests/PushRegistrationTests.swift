import UserNotifications
import XCTest
@testable import TresFort

/// Server push, the iPhone half of docs/plans/accountability-buddies P0:
/// which APNs gateway a token belongs to, when the token reaches the Worker,
/// and how a server push shows while the app is open.
@MainActor
final class PushRegistrationTests: XCTestCase {
    @MainActor
    private final class FakePushAPI: PushAPI {
        var registered: [(token: String, environment: PushEnvironment, jwt: String)] = []
        var failNext = false
        var holdNext = false
        private(set) var holding = false

        func release() { holding = false }

        func registerPushToken(_ token: String, environment: PushEnvironment, jwt: String) async throws {
            if holdNext {
                holdNext = false
                holding = true
                while holding { try? await Task.sleep(nanoseconds: 10_000_000) }
            }
            if failNext {
                failNext = false
                throw URLError(.notConnectedToInternet)
            }
            registered.append((token, environment, jwt))
        }

        func sendTestPush(jwt: String) async throws -> PushTestResult {
            PushTestResult(status: "sent", devices: 1)
        }
    }

    private func jwt(sub: String, sid: String, exp: Int = 2_000_000_000) -> String {
        let payload = try! JSONSerialization.data(withJSONObject: ["sub": sub, "sid": sid, "exp": exp])
        let encoded = payload.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        return "eyJhbGciOiJIUzI1NiJ9.\(encoded).signature"
    }

    /// A provisioning profile is a signed envelope around an XML plist.
    private func profile(apsEnvironment: String?) -> Data {
        var entitlements: [String: Any] = ["application-identifier": "TEAM.com.nmarkspdx.tresfort"]
        if let apsEnvironment { entitlements["aps-environment"] = apsEnvironment }
        let plist = try! PropertyListSerialization.data(
            fromPropertyList: ["Name": "Tres Fort", "Entitlements": entitlements], format: .xml, options: 0)
        return Data([0x30, 0x82, 0x12, 0x34]) + plist + Data([0xA0, 0x82, 0x00])
    }

    private let token = Data([0xAB, 0x01, 0xFF] + Array(repeating: 0x10, count: 29))

    private func makeRegistration(_ api: FakePushAPI) -> PushRegistration {
        PushRegistration(api: api, environment: { .production },
                         authorizationStatus: { .authorized }, registerWithAPNs: {})
    }

    func testTestFlightAndAppStoreCopiesUseProduction() {
        XCTAssertEqual(PushEnvironment.from(provisioningProfile: nil), .production)
    }

    func testDevelopmentAndAdHocProfilesNameTheirGateway() {
        XCTAssertEqual(PushEnvironment.from(provisioningProfile: profile(apsEnvironment: "development")), .sandbox)
        XCTAssertEqual(PushEnvironment.from(provisioningProfile: profile(apsEnvironment: "production")), .production)
        XCTAssertEqual(PushEnvironment.from(provisioningProfile: profile(apsEnvironment: nil)), .sandbox)
        XCTAssertEqual(PushEnvironment.from(provisioningProfile: Data("not a profile".utf8)), .sandbox)
    }

    func testTokensTravelAsLowercaseHex() {
        let hex = PushDeviceToken.hex(token)
        XCTAssertEqual(hex.count, 64)
        XCTAssertTrue(hex.hasPrefix("ab01ff1010"))
    }

    func testTheTokenReachesTheServerOncePerSession() async {
        let api = FakePushAPI()
        let registration = makeRegistration(api)
        registration.didRegister(deviceToken: token)
        XCTAssertFalse(registration.isRegistered, "no session yet")

        let first = jwt(sub: "member-a", sid: "session-1")
        registration.setSession(jwt: first, userID: "member-a")
        let registered = await registration.waitUntilRegistered(timeout: 2)
        XCTAssertTrue(registered)
        XCTAssertEqual(api.registered.count, 1)
        XCTAssertEqual(api.registered.first?.token, PushDeviceToken.hex(token))
        XCTAssertEqual(api.registered.first?.environment, .production)

        // A renewed bearer keeps its app session, and APNs repeats the token
        // at every launch: neither sends it again.
        registration.setSession(jwt: jwt(sub: "member-a", sid: "session-1", exp: 2_100_000_000), userID: "member-a")
        registration.didRegister(deviceToken: token)
        _ = await registration.waitUntilRegistered(timeout: 2)
        XCTAssertEqual(api.registered.count, 1)

        // Signing out and in again starts a new app session on the server.
        registration.setSession(jwt: nil, userID: nil)
        XCTAssertFalse(registration.isRegistered)
        let second = jwt(sub: "member-a", sid: "session-2")
        registration.setSession(jwt: second, userID: "member-a")
        _ = await registration.waitUntilRegistered(timeout: 2)
        XCTAssertEqual(api.registered.map { $0.jwt }, [first, second])
    }

    /// The owner's "Try setup as a new member" switches sessions and back.
    /// The Worker gives the token to whichever session registered last, so a
    /// return during the test account's upload registers the owner again.
    func testReturningToASessionDuringAnotherUploadRegistersItAgain() async {
        let api = FakePushAPI()
        let registration = makeRegistration(api)
        let owner = jwt(sub: "owner", sid: "owner-session")
        let test = jwt(sub: "test-member", sid: "test-session")
        registration.didRegister(deviceToken: token)
        registration.setSession(jwt: owner, userID: "owner")
        _ = await registration.waitUntilRegistered(timeout: 2)

        api.holdNext = true
        registration.setSession(jwt: test, userID: "test-member")
        for _ in 0..<100 where !api.holding { await Task.yield() }
        XCTAssertTrue(api.holding, "the test account's upload is in flight")
        registration.setSession(jwt: owner, userID: "owner")
        XCTAssertFalse(registration.isRegistered)
        api.release()

        let registered = await registration.waitUntilRegistered(timeout: 2)
        XCTAssertTrue(registered)
        XCTAssertEqual(api.registered.map { $0.jwt }, [owner, test, owner])
    }

    func testAFailedUploadIsRetriedLater() async {
        let api = FakePushAPI()
        api.failNext = true
        let registration = makeRegistration(api)
        registration.setSession(jwt: jwt(sub: "member-a", sid: "session-1"), userID: "member-a")
        registration.didRegister(deviceToken: token)
        let firstTry = await registration.waitUntilRegistered(timeout: 0.5)
        XCTAssertFalse(firstTry)
        XCTAssertTrue(api.registered.isEmpty)

        await registration.refresh()
        let secondTry = await registration.waitUntilRegistered(timeout: 2)
        XCTAssertTrue(secondTry)
        XCTAssertEqual(api.registered.count, 1)
    }

    func testOnlyAllowedNotificationsRegister() {
        XCTAssertTrue(PushRegistration.allowsNotifications(.authorized))
        XCTAssertTrue(PushRegistration.allowsNotifications(.provisional))
        XCTAssertFalse(PushRegistration.allowsNotifications(.denied))
        XCTAssertFalse(PushRegistration.allowsNotifications(.notDetermined))
    }

    func testServerPushesShowInTheForegroundButLocalOnesStayQuiet() {
        XCTAssertEqual(WorkoutReminderNotificationDelegate.foregroundOptions(isRemote: true), [.banner, .list, .sound])
        XCTAssertEqual(WorkoutReminderNotificationDelegate.foregroundOptions(isRemote: false), [])
    }

    func testTestSendResultsReadPlainly() throws {
        let sent = try JSONDecoder().decode(PushTestResult.self, from: Data(#"{"status":"sent","devices":1}"#.utf8))
        XCTAssertEqual(sent.message, "Sent. It should arrive in a few seconds.")
        XCTAssertTrue(PushTestResult(status: "duplicate", devices: 1).message.contains("10 minutes"))
        XCTAssertTrue(PushTestResult(status: "disabled", devices: 0).message.contains("can't send"))
        XCTAssertTrue(PushTestResult(status: "uncertain", devices: 1).message.contains("didn't confirm"))
    }
}
