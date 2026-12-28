import SwiftUI
import UserNotifications

@main
struct TresFortApp: App {
    @UIApplicationDelegateAdaptor(TresFortAppDelegate.self) private var appDelegate
    @StateObject private var model: AuthModel

    init() {
#if DEBUG && targetEnvironment(simulator)
        if UIFixtureScenario.selected != nil {
            _model = StateObject(wrappedValue: UIFixtureModel.makeAuth())
            return
        }
#endif
        _model = StateObject(wrappedValue: AuthModel())
    }

    var body: some Scene {
        WindowGroup {
#if DEBUG && targetEnvironment(simulator)
            if let scenario = UIFixtureScenario.selected {
                UIFixtureView(auth: model, scenario: scenario)
            } else {
                RootView().environmentObject(model)
            }
#else
            RootView().environmentObject(model)
#endif
        }
    }
}

final class TresFortAppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        // Installed before launch finishes so a reminder that cold-launches
        // the app is still routed.
        let center = UNUserNotificationCenter.current()
        center.delegate = WorkoutReminderNotificationDelegate.shared
        center.setNotificationCategories(Set(BuddyNotification.Category.allCases.map(\.registration)))
        // Someone waiting for an answer is a next action: brand orange, not
        // the system's red. SwiftUI has no badge color of its own.
        let tabItem = UITabBarItem.appearance()
        tabItem.badgeColor = UIColor(Theme.signalFill)
        tabItem.setBadgeTextAttributes([.foregroundColor: UIColor(Theme.onSignal)], for: .normal)
        // A tap on the Apple Watch can launch the app in the background.
        // Start the Watch session now so that tap gets an answer.
        _ = WatchDayLink.shared
        return true
    }

    func application(_ application: UIApplication,
                     didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Task { @MainActor in PushRegistration.shared.didRegister(deviceToken: deviceToken) }
    }

    func application(_ application: UIApplication,
                     didFailToRegisterForRemoteNotificationsWithError error: Error) {
        Task { @MainActor in PushRegistration.shared.didFailToRegister() }
    }
}

/// Routes a tapped workout reminder to Today. Local notifications stay
/// suppressed in the foreground, as if `willPresent` were not implemented:
/// the rest cue relies on a delivered notification meaning the app was not
/// active at its deadline. Pushes from the server show as a banner, since
/// one may arrive while the member has the app open.
final class WorkoutReminderNotificationDelegate: NSObject, UNUserNotificationCenterDelegate {
    static let shared = WorkoutReminderNotificationDelegate()

    static func foregroundOptions(isRemote: Bool) -> UNNotificationPresentationOptions {
        isRemote ? [.banner, .list, .sound] : []
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        let remote = notification.request.trigger is UNPushNotificationTrigger
        if remote, BuddyNotification.Category(rawValue: notification.request.content.categoryIdentifier) != nil {
            DispatchQueue.main.async {
                NotificationCenter.default.post(name: BuddyNotificationInbox.foregroundUpdate, object: nil)
            }
        }
        completionHandler(Self.foregroundOptions(isRemote: remote))
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        let request = response.notification.request
        let identifier = request.identifier
        let tap = request.trigger is UNPushNotificationTrigger ? BuddyNotification(
            categoryID: request.content.categoryIdentifier,
            reference: request.content.userInfo["buddy_event"] as? String,
            actionID: response.actionIdentifier) : nil
        DispatchQueue.main.async {
            if let tap {
                BuddyNotificationInbox.shared.receive(tap)
            } else if WorkoutReminderPlan.isReminderID(identifier) {
                NotificationCenter.default.post(name: TrainingAgendaLink.openToday, object: nil)
            }
            completionHandler()
        }
    }
}
