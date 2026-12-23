import XCTest
@testable import TresFort

/// Running and walking parts of a run (docs/plans/run-detail-charts P9). The
/// fixture is the contract with src/runParts.ts; every run is fictional.
@MainActor
final class RunPartsTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Case: Decodable {
            let name: String
            let legs: [[Double]]
            let moving_s: Double
            let distance_m: Double
            let parts: [RunPart]?
        }
        let cases: [Case]
    }

    /// Two miles run at 8:00 and a mile walked at 18:00.
    private let partsJSON = """
    [{"kind":"run","start_s":0,"moving_s":960,"distance_m":3218.7},
     {"kind":"walk","start_s":960,"moving_s":1080,"distance_m":1609.3}]
    """

    private func run(parts: String?, basis: String? = nil, name: String? = "Run",
                     seconds: Int = 2_040, meters: Double = 4_828, id: String = "r1") -> ExternalActivity {
        var a = ExternalActivity(
            id: id, source: "recording", external_id: id, date: "2026-10-24", kind: "run",
            name: name, moving_time_sec: seconds, elapsed_time_sec: nil, distance_m: meters,
            average_watts: nil, weighted_avg_watts: nil, average_hr: 150, max_hr: nil, training_load: nil,
            intensity: nil, calories: nil, elevation_gain_m: nil, synced_at: 1, deleted_at: nil)
        a.sport = "run"
        a.run_parts = parts
        a.pace_basis = basis
        return a
    }

    private func walk(basis: String? = nil, name: String? = "Run") -> ExternalActivity {
        run(parts: #"[{"kind":"walk","start_s":0,"moving_s":2700,"distance_m":3915}]"#, basis: basis, name: name,
            seconds: 2_700, meters: 3_915)
    }

    func testSharedTypeScriptSwiftFixtures() throws {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "RunParts", withExtension: "json"))
        let fixture = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
        XCTAssertFalse(fixture.cases.isEmpty)
        for c in fixture.cases {
            var track = [RunParts.Point(t: 0, d: 0)]
            var t = 0.0, d = 0.0
            for leg in c.legs {
                for _ in 0..<Int(leg[0]) {
                    t += 1
                    d += leg[1]
                    track.append(.init(t: t, d: d))
                }
            }
            XCTAssertEqual(RunParts.find(track, movingSeconds: c.moving_s, meters: c.distance_m), c.parts ?? [], c.name)
        }
    }

    func testARecordedRunFindsItsWalkFromGPSAndIgnoresAPause() throws {
        let start = Date(timeIntervalSince1970: 1_792_854_000)
        var points: [RecordedRun.RoutePoint] = []
        var meters = 0.0
        // 960 s run, a 100 s pause, then 600 s walked.
        for second in 0...1_660 {
            if second > 960 && second < 1_060 { continue }
            if second > 0 && second != 1_060 { meters += second <= 960 ? 3.35 : 1.4 }
            points.append(.init(timestamp: start.addingTimeInterval(Double(second)),
                                latitude: 45 + meters / 111_195, longitude: -122, altitude: nil, horizontalAccuracy: 5))
        }
        var run = RecordedRun(startedAt: start)
        run.endedAt = start.addingTimeInterval(1_660)
        run.movingSeconds = 1_560
        run.distanceMeters = meters
        run.points = points
        run.pauses = [.init(start: start.addingTimeInterval(960.5), end: start.addingTimeInterval(1_059.5))]
        let parts = RunParts.find(run)
        XCTAssertEqual(parts.map(\.kind), [.run, .walk])
        XCTAssertEqual(parts.reduce(0) { $0 + $1.moving_s }, 1_560)
        XCTAssertEqual(parts.reduce(0) { $0 + $1.distance_m }, meters, accuracy: 0.2)
        let summary = try XCTUnwrap(RunPaceSummary(parts: parts))
        XCTAssertEqual(try XCTUnwrap(summary.running?.pace(.miles)), 1_609.344 / 3.35, accuracy: 4)
        XCTAssertEqual(RunRecorderView.walkedNote(summary, seconds: 1_560, meters: meters, unit: .miles)?
            .hasSuffix("Whole workout 10:19 /mi."), true)
        XCTAssertNil(RunRecorderView.walkedNote(nil, seconds: 1_560, meters: meters, unit: .miles))
    }

    func testAPartlyWalkedRunLeadsWithItsRunningPaceAndKeepsTheWhole() throws {
        let a = run(parts: partsJSON)
        let summary = try XCTUnwrap(a.paceSummary)
        XCTAssertFalse(summary.isWalk)
        XCTAssertEqual(summary.running?.paceText(.miles), "8:00 /mi")
        XCTAssertEqual(a.displayTitle, "Run")
        XCTAssertEqual(EnduranceProgress.shownPace(a, unit: .miles), "8:00 /mi running")
        // The whole run's own figures don't move.
        XCTAssertEqual(EnduranceProgress.pace(a, unit: .miles), "11:20 /mi")
        XCTAssertEqual(RunPaceSection.whole(seconds: 2_040, meters: 4_828, unit: .miles), "3.00 mi · 34:00 · 11:20 /mi")
    }

    func testTheMembersChoiceAndASteadyRunKeepTheWholePace() {
        let chosen = run(parts: partsJSON, basis: "whole")
        XCTAssertNil(chosen.paceSummary)
        XCTAssertEqual(EnduranceProgress.shownPace(chosen, unit: .miles), "11:20 /mi")
        XCTAssertEqual(RunPaceBasisButton.title(chosen), "Lead with running pace")
        XCTAssertEqual(RunPaceBasisButton.title(run(parts: partsJSON)), "Not a walk? Lead with the whole workout")
        for none in [run(parts: nil), run(parts: "not json"), run(parts: "[]")] {
            XCTAssertNil(none.paceSummary)
            XCTAssertNil(RunPaceBasisButton.title(none))
            XCTAssertEqual(EnduranceProgress.shownPace(none, unit: .miles), "11:20 /mi")
        }
    }

    func testARecordingWalkedThroughoutIsAWalkWithNoRunningPace() {
        let a = walk()
        XCTAssertTrue(a.isWalkedRun)
        XCTAssertEqual(a.displayTitle, "Walk")
        XCTAssertEqual(a.glyph, "figure.walk")
        XCTAssertEqual(EnduranceProgress.shownPace(a, unit: .miles), "18:30 /mi")
        XCTAssertEqual(walk(name: "Forest Park").displayTitle, "Forest Park")
        XCTAssertEqual(walk(basis: "whole").displayTitle, "Run")
        XCTAssertEqual(RunPaceBasisButton.title(a), "This was a run")
    }

    func testPartsAreNamedByWhereTheySit() {
        func part(_ kind: RunPart.Kind, _ seconds: Double, _ mps: Double) -> RunPart {
            RunPart(kind: kind, start_s: 0, moving_s: seconds, distance_m: seconds * mps)
        }
        let parts = [part(.walk, 300, 1.4), part(.run, 900, 3.4), part(.walk, 120, 1.3), part(.run, 600, 3.4),
                     part(.walk, 60, 0.1), part(.run, 300, 3.4), part(.walk, 400, 1.4)]
        XCTAssertEqual(parts.indices.map { RunPaceSummary.title($0, of: parts) },
                       ["Warm-up walk", "Run 1", "Walking break", "Run 2", "Break", "Run 3", "Cool-down walk"])
        XCTAssertEqual(RunPaceSummary.title(0, of: [part(.run, 900, 3.4), part(.walk, 400, 1.4)]), "Run")
        XCTAssertEqual(RunPaceSummary.title(0, of: [part(.walk, 900, 1.4)]), "Walk")
        let rows = RunPaceSection.rows(parts, unit: .miles)
        XCTAssertEqual(rows[1].paceText, "7:53 /mi")
        XCTAssertEqual(rows[1].kind, .work)
        XCTAssertNil(rows[4].paceText)
    }

    func testHistoryAndHighlightsJudgeARunByWhatWasRun() {
        // Steady at 8:30, against 8:00 with a walked mile after it.
        let steady = run(parts: nil, seconds: 1_530, meters: 4_828, id: "steady")
        // Ten miles walked, recorded as a run.
        let walked = run(parts: #"[{"kind":"walk","start_s":0,"moving_s":11000,"distance_m":16093}]"#,
                         seconds: 11_000, meters: 16_093, id: "walk")
        let entries = ActivityHistory(sessions: [], activities: [steady, run(parts: partsJSON), walked], logged: [],
                                      today: "2026-10-24", unit: .miles, setCount: { _ in 0 },
                                      workout: { _ in nil }).entries
        XCTAssertTrue(entries.contains { $0.details == ["3.0 mi", "34m", "8:00 /mi running"] })
        let highlights = ActivityHighlights(entries: entries, today: "2026-10-24")
        XCTAssertEqual(highlights.fastestRun?.entryID, "activity:r1")
        XCTAssertEqual(highlights.fastestRun?.seconds, 960)
        XCTAssertNotNil(highlights.longestRun)
        XCTAssertNotEqual(highlights.longestRun?.entryID, "activity:walk")
    }

    func testAPlannedRunHoldsTheRunningPaceToItsTarget() throws {
        let plan = try XCTUnwrap(RunPlan(json: #"""
        [{"kind":"work","distance_m":3200,"target":{"type":"pace","fastest_s_per_km":290,"slowest_s_per_km":305}}]
        """#))
        let rows = PlannedRunRecord(run: run(parts: partsJSON), plan: plan, unit: .miles).rows
        let pace = try XCTUnwrap(rows.first { $0.id == "pace" })
        XCTAssertEqual(pace.label, "Running pace")
        XCTAssertEqual(pace.value, "8:00 /mi")
        XCTAssertEqual(pace.onTarget, true)
        XCTAssertEqual(rows.first { $0.id == "wholePace" }?.value, "11:20 /mi")
        XCTAssertEqual(rows.first { $0.id == "distance" }?.value, "3.00 mi")
    }

    func testAShareCardKeepsItsNumbersTogether() {
        let source = ShareCardSource(activity: run(parts: partsJSON), routeSegments: [])
        let running = ShareCardStats(source.runningOnly, unit: .miles, showHeartRate: true)
        XCTAssertEqual(running.headline.value, "2.00")
        XCTAssertEqual(running.figures.map(\.value), ["16:00", "8:00"])
        let whole = ShareCardStats(source, unit: .miles, showHeartRate: true)
        XCTAssertEqual(whole.headline.value, "3.00")
        XCTAssertEqual(whole.figures.map(\.value), ["34:00", "11:20", "150"])
        XCTAssertFalse(ShareCardOptions().wholeWorkout)
        let steady = ShareCardSource(activity: run(parts: nil), routeSegments: [])
        XCTAssertEqual(steady.runningOnly, steady)
    }

    func testARecordingWalkedThroughoutIsSharedAsAWalk() throws {
        let uploaded = ShareCardSource(activity: walk(), routeSegments: [])
        XCTAssertEqual(uploaded.title, "Walk")
        XCTAssertEqual(uploaded.kind, "walk")
        XCTAssertNil(uploaded.running)
        // The same from the summary right after the stop, before it uploads.
        var recorded = RecordedRun(startedAt: Date(timeIntervalSince1970: 1_792_854_000))
        recorded.movingSeconds = 2_700
        recorded.distanceMeters = 3_915
        let paces = try XCTUnwrap(walk().paceSummary)
        let source = ShareCardSource(recordedRun: recorded, paces: paces)
        XCTAssertEqual(source.title, "Walk")
        XCTAssertEqual(source.kind, "walk")
        XCTAssertEqual(ShareCardStats(source, unit: .miles, showHeartRate: true).figures.map(\.value), ["45:00", "18:30"])
        XCTAssertEqual(ShareCardSource(recordedRun: recorded).kind, "run")
    }
}
