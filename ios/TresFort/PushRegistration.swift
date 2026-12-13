import Foundation
import UIKit
import UserNotifications

// Server push, the iPhone half of P0 in docs/plans/accountability-buddies.
// The app hands its APNs device token to the Worker for the signed-in app
// session (`PUT /api/me/push-token`). Signing out revokes that session on the
// server, which removes the token with it, and account deletion removes every
// token, so there is no separate unregister call. Registering never asks the
// member for permission: it only runs once notifications are already allowed.

/// Which APNs gateway this copy of the app's device token belongs to.
enum PushEnvironment: String {
    case production
    case sandbox

    static var current: PushEnvironment {
        #if targetEnvironment(simulator)
        return .sandbox
        #else
        let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision")
        return from(provisioningProfile: url.flatMap { try? Data(contentsOf: $0) })
        #endif
    }

    /// TestFlight and App Store copies carry no provisioning profile and use
    /// the production gateway. A development or ad hoc build carries the
    /// profile it was signed with, whose entitlements name its gateway.
    static func from(provisioningProfile data: Data?) -> PushEnvironment {
        guard let data else { return .production }
        guard let start = data.range(of: Data("<?xml".utf8)),
              let end = data.range(of: Data("</plist>".utf8), in: start.lowerBound..<data.endIndex),
              let profile = try? PropertyListSerialization.propertyList(
                  from: data.subdata(in: start.lowerBound..<end.upperBound), format: nil) as? [String: Any],
              let entitlements = profile["Entitlements"] as? [String: Any]
        else { return .sandbox }
        return entitlements["aps-environment"] as? String == "production" ? .production : .sandbox
    }
}

enum PushDeviceToken {
    /// APNs tokens travel as lowercase hex, the form the Worker accepts.
    static func hex(_ data: Data) -> String {
        data.map { String(format: "%02x", $0) }.joined()
    }
}

struct PushTestResult: Decodable, Equatable {
    let status: String
    let devices: Int

    /// What the test row says after `POST /api/me/push/test`.
    var message: String {
        switch status {
        case "sent":
            return "Sent. It should arrive in a few seconds."
        case "duplicate":
            return "A test notification already went out in the last 10 minutes. Try again later."
        case "disabled":
            return "Très Fort can't send notifications yet. Nothing was sent."
        case "no_device":
            return "Très Fort doesn't know this iPhone yet. Try again in a moment."
        default:
            return "Apple didn't confirm the notification. Try again later."
        }
    }
}

@MainActor
protocol PushAPI {
    func registerPushToken(_ token: String, environment: PushEnvironment, jwt: String) async throws
    func sendTestPush(jwt: String) async throws -> PushTestResult
}

extension APIClient: PushAPI {
    func registerPushToken(_ token: String, environment: PushEnvironment, jwt: String) async throws {
        struct Receipt: Decodable { let ok: Bool }
        let receipt: Receipt = try await put(
            "api/me/push-token", body: ["token": token, "environment": environment.rawValue], jwt: jwt)
        guard receipt.ok else { throw APIError.decoding("push token not saved") }
    }

    func sendTestPush(jwt: String) async throws -> PushTestResult {
        try await post("api/me/push/test", body: [String: Any](), jwt: jwt)
    }
}

/// Keeps the Worker's copy of this iPhone's device token bound to the
/// signed-in app session. RootView reports the session; the app delegate
/// reports the token APNs hands out.
@MainActor
final class PushRegistration {
    static let shared = PushRegistration()

    private struct Session {
        let jwt: String
        /// Account and app session: a renewed bearer keeps the same key.
        let key: String
    }

    private let api: any PushAPI
    private let environment: @MainActor () -> PushEnvironment
    private let authorizationStatus: () async -> UNAuthorizationStatus
    private let registerWithAPNs: @MainActor () -> Void

    private var session: Session?
    private var deviceToken: String?
    private var uploadedKey: String?
    private var uploading = false
    private(set) var apnsRegistrationFailed = false

    init(api: any PushAPI = APIClient(),
         environment: @escaping @MainActor () -> PushEnvironment = { PushEnvironment.current },
         authorizationStatus: @escaping () async -> UNAuthorizationStatus = {
             await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
         },
         registerWithAPNs: @escaping @MainActor () -> Void = { UIApplication.shared.registerForRemoteNotifications() }) {
        self.api = api
        self.environment = environment
        self.authorizationStatus = authorizationStatus
        self.registerWithAPNs = registerWithAPNs
    }

    /// The signed-in feature session, or nil when there is none.
    func setSession(jwt: String?, userID: String?) {
        guard let jwt, let userID else {
            session = nil
            uploadedKey = nil
            return
        }
        session = Session(jwt: jwt, key: userID + "|" + (AuthModel.sessionID(of: jwt) ?? jwt))
        uploadIfNeeded()
    }

    /// At launch and on every return to the foreground: APNs may issue a new
    /// token, so ask for it whenever notifications are already allowed.
    func refresh() async {
#if DEBUG && targetEnvironment(simulator)
        // UI fixtures run without a server; their sessions are fictional.
        if UIFixtureScenario.selected != nil { return }
#endif
        let status = await authorizationStatus()
        guard Self.allowsNotifications(status) else { return }
        registerWithAPNs()
        uploadIfNeeded()
    }

    func didRegister(deviceToken data: Data) {
        apnsRegistrationFailed = false
        deviceToken = PushDeviceToken.hex(data)
        uploadIfNeeded()
    }

    func didFailToRegister() {
        apnsRegistrationFailed = true
    }

    /// The Worker holds this iPhone's current token for the current session.
    var isRegistered: Bool {
        guard let key = currentKey else { return false }
        return key == uploadedKey
    }

    /// Waits for the token to reach the Worker, for the test row.
    func waitUntilRegistered(timeout: TimeInterval = 10) async -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        uploadIfNeeded()
        while !isRegistered {
            guard Date() < deadline, !Task.isCancelled else { return false }
            try? await Task.sleep(nanoseconds: 250_000_000)
        }
        return true
    }

    nonisolated static func allowsNotifications(_ status: UNAuthorizationStatus) -> Bool {
        status == .authorized || status == .provisional || status == .ephemeral
    }

    private var currentKey: String? {
        guard let session, let deviceToken else { return nil }
        return [session.key, deviceToken, environment().rawValue].joined(separator: "|")
    }

    /// One upload at a time. A failure waits for the next activation; a
    /// session or token that changed during the upload is sent right after.
    private func uploadIfNeeded() {
        guard !uploading, let session, let token = deviceToken,
              let key = currentKey, key != uploadedKey else { return }
        uploading = true
        // The Worker moves the token to whichever session registers it last,
        // so the earlier acknowledgement no longer holds once this starts:
        // returning to that session must register again.
        uploadedKey = nil
        let gateway = self.environment()
        Task { @MainActor [weak self] in
            var saved = false
            do {
                try await self?.api.registerPushToken(token, environment: gateway, jwt: session.jwt)
                saved = true
            } catch {}
            guard let self else { return }
            self.uploading = false
            if saved, self.currentKey == key {
                self.uploadedKey = key
            } else if self.currentKey != key {
                self.uploadIfNeeded()
            }
        }
    }
}
