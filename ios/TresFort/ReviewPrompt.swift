import Foundation
import Combine

/// When Tres Fort asks for an App Store rating: after the member's third
/// finished workout or recorded run, across at least two different days, and
/// at most once per app version. StoreKit adds its own limit (three prompts a
/// year, none once the member turns requests off) and shows nothing in
/// TestFlight, so asking is a request the system may decline.
struct ReviewPromptPolicy: Codable, Equatable {
    static let completionsNeeded = 3
    static let daysNeeded = 2
    /// Only the latest few completions matter for the rule.
    static let remembered = 10

    /// Device-local `YYYY-MM-DD` dates of finished workouts and runs, oldest
    /// first.
    private(set) var completions: [String] = []
    /// The app version the member was last asked in.
    private(set) var askedVersion: String?

    mutating func noteCompletion(on date: String) {
        completions.append(date)
        if completions.count > Self.remembered {
            completions.removeFirst(completions.count - Self.remembered)
        }
    }

    func isDue(appVersion: String) -> Bool {
        completions.count >= Self.completionsNeeded
            && Set(completions).count >= Self.daysNeeded
            && askedVersion != appVersion
    }

    mutating func markAsked(appVersion: String) {
        askedVersion = appVersion
    }
}

/// Keeps the policy on this device and says when a rating request is due.
/// The tab shell asks once nothing is in progress (see `MainTabView`).
@MainActor
final class ReviewPromptModel: ObservableObject {
    static let defaultsKey = "reviewPrompt.v1"

    @Published private(set) var isDue: Bool
    private var policy: ReviewPromptPolicy
    private let preferences: UserDefaults
    private let appVersion: String

    init(preferences: UserDefaults,
         appVersion: String = Bundle.main.object(
            forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "") {
        self.preferences = preferences
        self.appVersion = appVersion
        let saved = preferences.data(forKey: Self.defaultsKey)
            .flatMap { try? JSONDecoder().decode(ReviewPromptPolicy.self, from: $0) }
        policy = saved ?? ReviewPromptPolicy()
        isDue = false
    }

    /// A workout or run the member just finished, on its device-local date.
    func noteCompletion(on date: String) {
        policy.noteCompletion(on: date)
        save()
        if policy.isDue(appVersion: appVersion) { isDue = true }
    }

    /// A run's end time as the device-local date it counts for.
    func noteRunFinished(at endedAt: Date, timeZone: TimeZone = .current) {
        noteCompletion(on: RecordedRun.civilDate(endedAt, timeZone: timeZone))
    }

    /// The request was made (or deliberately skipped in a debug build), so
    /// this version won't ask again.
    func markAsked() {
        policy.markAsked(appVersion: appVersion)
        save()
        isDue = false
    }

    private func save() {
        guard let data = try? JSONEncoder().encode(policy) else { return }
        preferences.set(data, forKey: Self.defaultsKey)
    }
}
