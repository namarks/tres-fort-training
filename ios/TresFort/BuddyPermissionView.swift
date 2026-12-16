import SwiftUI
import UserNotifications

/// Share the reminder permission states, including quiet delivery and
/// Settings recovery. Notification permission never gates the pairing.
@MainActor
enum BuddyPermission {
    static let model: ScheduleReminderPermissionModel = {
        #if DEBUG && targetEnvironment(simulator)
        if UIFixtureScenario.selected != nil,
           !["granted", "denied"].contains(ProcessInfo.processInfo.environment["TRESFORT_UI_REMINDER_PERMISSION"] ?? "") {
            return ScheduleReminderPermissionModel(readStatus: { .authorized }, requestPermission: { true })
        }
        #endif
        return .live()
    }()

    static func requestAfterPairing(
        permission: ScheduleReminderPermissionModel? = nil,
        register: @MainActor () async -> Void = { await PushRegistration.shared.refresh() }
    ) async {
        let permission = permission ?? model
        guard !Task.isCancelled else { return }
        // enable() supersedes any in-flight status read as the screen opens.
        // The reminder coordinator prompts only for .notDetermined.
        await permission.enable()
        if permission.state == .allowed || permission.state == .quiet { await register() }
    }
}

struct BuddyPermissionView: View {
    @EnvironmentObject private var buddies: BuddyModel
    @Environment(\.scenePhase) private var scenePhase
    @ObservedObject private var permission = BuddyPermission.model

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            // Merely receiving a request shouldn't prompt for permission.
            if buddies.state.pairs.contains(where: { $0.status == .active || $0.role == .member }) {
                switch permission.state {
                case .denied, .quiet:
                    Text(permission.state == .denied
                         ? "Notifications are off. Your buddy updates are still here."
                         : "Buddy notifications arrive quietly in Notification Center.")
                        .font(.footnote)
                        .foregroundStyle(Theme.muted)
                    if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                        Link("Open notification settings", destination: url)
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("buddy.notifications.settings")
                    }
                case .notRequested, .failed:
                    Button("Enable buddy notifications") {
                        Task { await BuddyPermission.requestAfterPairing() }
                    }
                    .disabled(permission.requesting)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("buddy.notifications.enable")
                case .checking, .allowed:
                    EmptyView()
                }
            }
        }
        .task(id: scenePhase) {
            if scenePhase == .active { await permission.refresh() }
        }
    }
}
