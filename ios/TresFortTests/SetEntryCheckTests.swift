import XCTest
@testable import TresFort

/// Mistyped sets ask before they save; ordinary changes never do
/// (docs/plans/app-design-pass P35).
final class SetEntryCheckTests: XCTestCase {
    private func question(weight: Double = 95, from previousWeight: Double? = 95, stored: WeightUnit = .lb,
                          shown: WeightUnit = .lb, count: Int = 8, countFrom previousCount: Int = 8,
                          timed: Bool = false) -> SetEntryCheck.Question? {
        SetEntryCheck.question(weight: weight, previousWeight: previousWeight, storedUnit: stored, unit: shown,
                               count: count, previousCount: previousCount, timed: timed)
    }

    func testAnExtraDigitAsksAndNamesBothValues() {
        XCTAssertEqual(question(weight: 10095), .init(
            title: "Save 10095 lb?", message: "It was 95 lb. Check for an extra digit."))
        XCTAssertEqual(question(count: 58), .init(
            title: "Save 58 reps?", message: "It was 8 reps. Check for an extra digit."))
        XCTAssertNotNil(question(weight: 1135, from: 135))
        XCTAssertNotNil(question(count: 3030, countFrom: 30, timed: true))
    }

    func testOrdinaryChangesSaveWithoutAQuestion() {
        XCTAssertNil(question())
        XCTAssertNil(question(weight: 100))
        XCTAssertNil(question(weight: 225, from: 45), "From an empty bar to two plates")
        XCTAssertNil(question(weight: 50, from: 5), "Light loads jump by a lot of times but few pounds")
        XCTAssertNil(question(weight: -40, from: 0), "Assistance")
        XCTAssertNil(question(count: 20))
        XCTAssertNil(question(count: 120, countFrom: 30, timed: true), "A longer hold")
    }

    func testAnUnknownLoadIsOnlyQuestionedWhenItIsHuge() {
        XCTAssertNil(question(weight: 315, from: nil))
        XCTAssertEqual(question(weight: 3155, from: nil)?.message, "That's unusually high. Check for an extra digit.")
    }

    func testAValueThatWasAlreadyThereIsNotQuestionedAgain() {
        XCTAssertNil(question(weight: 1600, from: 1600, count: 9))
        XCTAssertNil(question(weight: 100, count: 150, countFrom: 150))
    }

    func testKilogramsAreComparedAndNamedInTheUnitShown() {
        XCTAssertNil(question(weight: 600, from: 500, stored: .kg, shown: .kg), "600 kg is under the pound limit")
        XCTAssertEqual(question(weight: 1000, from: 100, stored: .kg, shown: .kg)?.title, "Save 1000 kg?")
        XCTAssertEqual(question(weight: 1000, from: 100, stored: .kg, shown: .lb)?.message,
                       "It was 220.462 lb. Check for an extra digit.")
    }
}
