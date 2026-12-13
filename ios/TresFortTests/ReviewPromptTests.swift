import XCTest
@testable import TresFort

/// When the app asks for an App Store rating: the third finished workout or
/// run, on at least two different days, once per app version.
final class ReviewPromptTests: XCTestCase {
    func testThirdCompletionAcrossTwoDaysIsDue() {
        var policy = ReviewPromptPolicy()
        policy.noteCompletion(on: "2026-12-01")
        policy.noteCompletion(on: "2026-12-01")
        XCTAssertFalse(policy.isDue(appVersion: "1.2"))
        policy.noteCompletion(on: "2026-12-02")
        XCTAssertTrue(policy.isDue(appVersion: "1.2"))
    }

    func testThreeCompletionsOnOneDayAreNotEnough() {
        var policy = ReviewPromptPolicy()
        for _ in 0..<3 { policy.noteCompletion(on: "2026-12-01") }
        XCTAssertFalse(policy.isDue(appVersion: "1.2"))
        policy.noteCompletion(on: "2026-12-03")
        XCTAssertTrue(policy.isDue(appVersion: "1.2"))
    }

    func testAsksOncePerVersion() {
        var policy = ReviewPromptPolicy()
        ["2026-12-01", "2026-12-02", "2026-12-03"].forEach { policy.noteCompletion(on: $0) }
        policy.markAsked(appVersion: "1.2")
        policy.noteCompletion(on: "2026-12-04")
        XCTAssertFalse(policy.isDue(appVersion: "1.2"))
        XCTAssertTrue(policy.isDue(appVersion: "1.3"))
    }

    func testKeepsOnlyRecentCompletions() {
        var policy = ReviewPromptPolicy()
        for day in 1...15 { policy.noteCompletion(on: String(format: "2026-12-%02d", day)) }
        XCTAssertEqual(policy.completions.count, ReviewPromptPolicy.remembered)
        XCTAssertEqual(policy.completions.first, "2026-12-06")
        XCTAssertEqual(policy.completions.last, "2026-12-15")
    }

    @MainActor
    func testModelKeepsProgressAcrossLaunchesAndClearsWhenAsked() throws {
        let suite = "ReviewPromptTests.\(UUID().uuidString)"
        let preferences = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { preferences.removePersistentDomain(forName: suite) }

        let first = ReviewPromptModel(preferences: preferences, appVersion: "1.2")
        first.noteCompletion(on: "2026-12-01")
        first.noteCompletion(on: "2026-12-02")
        XCTAssertFalse(first.isDue)

        // A relaunch keeps the count; nothing is due until the next finish.
        let second = ReviewPromptModel(preferences: preferences, appVersion: "1.2")
        XCTAssertFalse(second.isDue)
        second.noteCompletion(on: "2026-12-03")
        XCTAssertTrue(second.isDue)
        second.markAsked()
        XCTAssertFalse(second.isDue)

        let third = ReviewPromptModel(preferences: preferences, appVersion: "1.2")
        third.noteCompletion(on: "2026-12-04")
        XCTAssertFalse(third.isDue, "Asked once in 1.2 already")

        let nextVersion = ReviewPromptModel(preferences: preferences, appVersion: "1.3")
        nextVersion.noteCompletion(on: "2026-12-05")
        XCTAssertTrue(nextVersion.isDue)
    }

    @MainActor
    func testRunCountsOnItsLocalDate() throws {
        let suite = "ReviewPromptTests.\(UUID().uuidString)"
        let preferences = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { preferences.removePersistentDomain(forName: suite) }
        let model = ReviewPromptModel(preferences: preferences, appVersion: "1.2")
        let pacific = try XCTUnwrap(TimeZone(identifier: "America/Los_Angeles"))
        // 2026-12-02 05:30 UTC is still December 1 in Pacific time.
        let endedAt = Date(timeIntervalSince1970: 1_796_189_400)
        model.noteCompletion(on: "2026-12-01")
        model.noteCompletion(on: "2026-12-01")
        model.noteRunFinished(at: endedAt, timeZone: pacific)
        XCTAssertFalse(model.isDue, "The run fell on December 1, so it's still one day")
        model.noteRunFinished(at: endedAt.addingTimeInterval(24 * 3600), timeZone: pacific)
        XCTAssertTrue(model.isDue)
    }
}
