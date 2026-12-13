import SwiftUI
import UserNotifications

/// TestFlight only: checks that the server can reach this iPhone before any
/// buddy alert depends on it (docs/plans/accountability-buddies P0). The
/// member's own tap asks for notification permission, as the reminder
/// toggles do.
struct PushTestSection: View {
    @ObservedObject var auth: AuthModel
    var api: any PushAPI = APIClient()

    @State private var sending = false
    @State private var message: String?
    @State private var permissionDenied = false

    var body: some View {
        Section {
            Button {
                Task { await sendTest() }
            } label: {
                if sending {
                    HStack {
                        ProgressView().controlSize(.small)
                        Text("Sending…")
                    }
                } else {
                    Text("Send a test notification")
                }
            }
            .disabled(sending || auth.featureJWT == nil)
            .accessibilityIdentifier("profile.push.test")
            if let message {
                Text(message)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("profile.push.result")
            }
            if permissionDenied, let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                Link("Open notification settings", destination: url)
            }
        } header: {
            Text("Notifications")
        } footer: {
            Text("Sends one notification to your iPhone to check that Très Fort can reach it, at most once every 10 minutes. Only in TestFlight builds.")
        }
    }

    private func sendTest() async {
        guard let jwt = auth.featureJWT else { return }
        sending = true
        defer { sending = false }
        message = nil
        permissionDenied = false
        let reminders = WorkoutReminderCoordinator.shared
        if await reminders.authorizationStatus() == .notDetermined {
            _ = await reminders.requestAuthorization()
        }
        let status = await reminders.authorizationStatus()
        guard PushRegistration.allowsNotifications(status) else {
            permissionDenied = true
            message = "Notifications are off for Très Fort. Turn them on in Settings, then try again."
            return
        }
        let registration = PushRegistration.shared
        await registration.refresh()
        guard await registration.waitUntilRegistered() else {
            message = registration.apnsRegistrationFailed
                ? "Apple didn't give this iPhone a notification address. Try again later."
                : "Couldn't register this iPhone with Très Fort. Check your connection and try again."
            return
        }
        do {
            message = try await api.sendTestPush(jwt: jwt).message
        } catch {
            message = "Couldn't reach Très Fort. Check your connection and try again."
        }
    }
}
