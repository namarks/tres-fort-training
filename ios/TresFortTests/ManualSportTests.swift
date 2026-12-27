import XCTest
@testable import TresFort

final class ManualSportTests: XCTestCase {
    private func pending(_ draft: ManualSportDraft, connected: Bool = false) -> PendingActivity? {
        draft.pending(id: "test", date: "2026-09-08", start: "07:30", loggedAt: 1, connectedGeneration: connected ? 7 : nil)
    }

    func testPrioritizesPlannedAndRecentSportsBeforeSearchWithoutDuplicates() {
        let choices = ManualSportChoices.ordered(recent: ["hike", "run", "strength", "invalid"], planned: ["run", "tennis"])
        XCTAssertEqual(Array(choices.prefix(4)), ["run", "tennis", "hike", "lift"])
        XCTAssertEqual(choices.count, PendingActivity.kinds.count)
        XCTAssertEqual(Set(choices), Set(PendingActivity.kinds))
        XCTAssertEqual(ManualSportChoices.ordered(recent: ["table_tennis"], planned: [], query: " TenNis "),
                       ["table_tennis", "tennis"])
    }

    func testNoProviderRunPersistsSecondsDistanceEffortAndClock() throws {
        var draft = ManualSportDraft()
        XCTAssertNil(pending(draft))
        draft.select("run")
        draft.time = "25:04"
        draft.distance = "3,1"
        draft.unit = .mi
        draft.effort = 7
        draft.heartRate = "145"
        draft.copyGeneration = 7
        let entry = try XCTUnwrap(pending(draft))
        let details = try XCTUnwrap(entry.details)
        let body = details.body(for: entry)
        XCTAssertEqual(body["start_time"] as? String, "07:30")
        XCTAssertEqual(body["duration_s"] as? Int, 1504)
        XCTAssertEqual(body["avg_hr"] as? Int, 145)
        XCTAssertEqual(body["effort"] as? Int, 7)
        XCTAssertEqual(try XCTUnwrap(body["distance_m"] as? Double), 4988.9664, accuracy: 0.001)
        XCTAssertEqual(body["copy_to_intervals"] as? Bool, false)
        XCTAssertEqual(pending(draft, connected: true)?.details?.copy_to_intervals, true)
        XCTAssertEqual(pending(draft, connected: true)?.details?.copy_generation, 7)
        draft.copyGeneration = 8
        XCTAssertEqual(pending(draft, connected: true)?.details?.copy_to_intervals, false)
        XCTAssertEqual(try JSONDecoder().decode(PendingActivity.self, from: JSONEncoder().encode(entry)), entry)
    }

    func testSwimUnitsAndSwitchingSportDropsInapplicableFields() throws {
        var draft = ManualSportDraft()
        draft.select("swim")
        draft.unit = .yd
        draft.swimLocation = "pool"
        draft.poolLength = "25"
        XCTAssertNil(pending(draft))
        draft.lengths = "40"
        XCTAssertEqual(try XCTUnwrap(draft.meters), 914.4, accuracy: 0.001)
        let details = try XCTUnwrap(pending(draft)?.details)
        XCTAssertEqual(details.pool_unit, "yd")
        XCTAssertEqual(details.lengths, 40)
        XCTAssertNil(details.distance_m)
        draft.swimLocation = "open_water"
        draft.distance = "500"
        XCTAssertNil(pending(draft)?.details?.lengths)
        XCTAssertEqual(pending(draft)?.details?.swim_location, "open_water")
        draft.select("tennis")
        let tennis = try XCTUnwrap(pending(draft)?.details)
        XCTAssertNil(tennis.distance_m)
        XCTAssertNil(tennis.indoor)
        XCTAssertNil(tennis.swim_location)
        XCTAssertNil(tennis.pool_length_m)
    }

    func testOptionalCopyIsNeverRetriedUnboundOrAfterAmbiguousFailure() {
        let rejected = #"{"error":"invalid_fields","fields":["copy_generation"]}"#
        XCTAssertTrue(ManualSportReceipt.unsupportedCopy(APIError.http(400, rejected)))
        XCTAssertFalse(ManualSportReceipt.unsupportedCopy(APIError.http(500, rejected)))
        XCTAssertFalse(ManualSportReceipt.unsupportedCopy(APIError.http(400,
            #"{"error":"invalid_fields","fields":["copy_generation","sport"]}"#)))
        XCTAssertFalse(ManualSportReceipt.unsupportedCopy(URLError(.timedOut)))
    }

    func testValidationAndLegacyReplay() throws {
        var draft = ManualSportDraft(kind: "lift")
        let entry = try XCTUnwrap(pending(draft))
        XCTAssertEqual(entry.details?.body(for: entry)["sport"] as? String, "strength")
        draft.heartRate = "251"
        XCTAssertFalse(draft.canSave)
        draft.heartRate = "20"
        draft.time = "24:00:01"
        XCTAssertFalse(draft.canSave)
        draft.time = "24:00:00"
        XCTAssertTrue(draft.canSave)
        let old = Data(#"{"id":"old","date":"2026-09-08","type":"pilates","duration_minutes":35,"logged_at":1}"#.utf8)
        XCTAssertNil(try JSONDecoder().decode(PendingActivity.self, from: old).details)
    }
}
