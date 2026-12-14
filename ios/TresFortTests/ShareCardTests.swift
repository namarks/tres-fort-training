import CoreLocation
import UIKit
import XCTest
@testable import TresFort

/// Story share cards (docs/plans/share-cards P0): which activities offer
/// Share, what the card says, how the route is trimmed and fitted, and that
/// a card renders at 1080 × 1920.
@MainActor
final class ShareCardTests: XCTestCase {
    private func activity(source: String = "intervals", kind: String = "run", meters: Double? = 8_079,
                          seconds: Int? = 2_321, hr: Double? = 158, deleted: Int? = nil,
                          attribution: String? = nil) -> ExternalActivity {
        var a = ExternalActivity(
            id: "a1", source: source, external_id: "x1", date: "2026-12-13", kind: kind,
            name: "Tempo run", moving_time_sec: seconds, elapsed_time_sec: nil, distance_m: meters,
            average_watts: nil, weighted_avg_watts: nil, average_hr: hr, max_hr: nil, training_load: nil,
            intensity: nil, calories: nil, elevation_gain_m: nil, synced_at: 1, deleted_at: deleted)
        a.source_attribution = attribution
        return a
    }

    /// A line going north then east, about 1.1 km in all, starting at a
    /// fictional point.
    private let line: [[ShareCardSource.Point]] = [
        (0...10).map { ShareCardSource.Point(latitude: 45.0 + Double($0) * 0.0005, longitude: -122.0) }
            + (1...10).map { ShareCardSource.Point(latitude: 45.005, longitude: -122.0 + Double($0) * 0.0007) },
    ]

    func testShareIsOfferedForMeasuredActivitiesButNotWhoopOrDirectGarmin() {
        XCTAssertTrue(ShareCard.canShare(activity()))
        XCTAssertTrue(ShareCard.canShare(activity(source: "healthkit")))
        XCTAssertTrue(ShareCard.canShare(activity(source: "recording")))
        XCTAssertTrue(ShareCard.canShare(activity(meters: nil)))
        XCTAssertFalse(ShareCard.canShare(activity(source: "whoop")))
        XCTAssertFalse(ShareCard.canShare(activity(source: "garmin")))
        XCTAssertFalse(ShareCard.canShare(activity(deleted: 5)))
        XCTAssertFalse(ShareCard.canShare(activity(meters: nil, seconds: nil)))
    }

    func testRunCardLeadsWithDistanceThenTimePaceAndHeartRate() {
        let source = ShareCardSource(activity: activity(), routeSegments: [])
        let stats = ShareCardStats(source, unit: .miles, showHeartRate: true)
        XCTAssertEqual(stats.headline, .init(label: "Distance", value: "5.02", unit: "mi"))
        XCTAssertEqual(stats.figures.map(\.label), ["Time", "Pace", "Heart rate"])
        XCTAssertEqual(stats.figures[0].value, "38:41")
        XCTAssertEqual(stats.figures[1].value, "7:42")
        XCTAssertEqual(stats.figures[1].unit, "/mi")
        XCTAssertEqual(stats.figures[2].value, "158")
        XCTAssertTrue(stats.kicker.hasPrefix("TEMPO RUN · "))
    }

    func testHeartRateCanBeLeftOff() {
        let source = ShareCardSource(activity: activity(), routeSegments: [])
        let stats = ShareCardStats(source, unit: .kilometers, showHeartRate: false)
        XCTAssertEqual(stats.headline.unit, "km")
        XCTAssertFalse(stats.figures.contains { $0.label == "Heart rate" })
    }

    func testRideShowsSpeedAndTimedWorkoutLeadsWithTime() {
        let ride = ShareCardStats(ShareCardSource(activity: activity(kind: "ride", meters: 32_187, seconds: 3_600),
                                                  routeSegments: []),
                                  unit: .miles, showHeartRate: false)
        XCTAssertEqual(ride.figures.last, .init(label: "Speed", value: "20.0", unit: "mph"))
        let soccer = ShareCardStats(ShareCardSource(activity: activity(kind: "other", meters: nil, seconds: 5_400),
                                                    routeSegments: []),
                                    unit: .miles, showHeartRate: true)
        XCTAssertEqual(soccer.headline, .init(label: "Time", value: "1:30:00", unit: ""))
        XCTAssertEqual(soccer.figures.map(\.label), ["Heart rate"])
    }

    func testDateReadsWithoutMovingADay() {
        let label = ShareCardStats.dateLabel("2026-12-13", locale: Locale(identifier: "en_US"))
        XCTAssertEqual(label, "Sun, Dec 13")
        XCTAssertNil(ShareCardStats.dateLabel("not a date"))
    }

    func testTrimCutsBothEndsAlongTheRoute() {
        let total = zip(line[0], line[0].dropFirst()).reduce(0) { $0 + ShareRoute.distance($1.0, $1.1) }
        let trimmed = ShareRoute.trimmed(line, meters: 160)
        let kept = trimmed.flatMap { $0 }
        XCTAssertFalse(kept.isEmpty)
        XCTAssertNotEqual(kept.first, line[0].first)
        XCTAssertNotEqual(kept.last, line[0].last)
        XCTAssertGreaterThanOrEqual(ShareRoute.distance(line[0][0], kept[0]), 150)
        XCTAssertLessThan(Double(kept.count), Double(line[0].count))
        XCTAssertGreaterThan(total, 320)
    }

    func testTrimMeasuresOnlyWhatWasRunNotTheGapAcrossAPause() {
        let a = (0...8).map { ShareCardSource.Point(latitude: 45.0 + Double($0) * 0.0005, longitude: -122.0) }
        let b = (0...8).map { ShareCardSource.Point(latitude: 45.05 + Double($0) * 0.0005, longitude: -122.0) }
        let trimmed = ShareRoute.trimmed([a, b], meters: 160)
        // About 890 m were run in two stretches: the first loses its start
        // and the second its finish. Counting the 5 km jump between them
        // would have kept the second stretch's finish.
        XCTAssertEqual(trimmed.count, 2)
        let kept = trimmed.flatMap { $0 }
        XCTAssertGreaterThanOrEqual(ShareRoute.distance(a[0], kept[0]), 150)
        XCTAssertGreaterThanOrEqual(ShareRoute.distance(kept.last!, b.last!), 150)
    }

    func testRouteTooShortForTheTrimShowsNothing() {
        XCTAssertTrue(ShareRoute.trimmed(line, meters: 5_000).isEmpty)
        XCTAssertEqual(ShareRoute.trimmed(line, meters: 0), line)
    }

    func testFittedRouteStaysInsideItsBoxWithNorthUp() {
        let box = CGSize(width: 100, height: 80)
        let fitted = ShareRoute.fitted(line, in: box, padding: 4)
        let points = fitted.flatMap { $0 }
        XCTAssertEqual(points.count, line[0].count)
        for p in points {
            XCTAssertGreaterThanOrEqual(p.x, 3.999); XCTAssertLessThanOrEqual(p.x, 96.001)
            XCTAssertGreaterThanOrEqual(p.y, 3.999); XCTAssertLessThanOrEqual(p.y, 76.001)
        }
        // The route starts south (low on the card) and ends east (right).
        XCTAssertGreaterThan(points[0].y, points[10].y)
        XCTAssertGreaterThan(points.last!.x, points[10].x)
    }

    func testNavyBackgroundAlwaysUsesWhiteInk() {
        var options = ShareCardOptions(background: .navy, ink: .navy)
        XCTAssertEqual(options.ink(hasPhoto: true), .white)
        options.background = .photo
        XCTAssertEqual(options.ink(hasPhoto: false), .white)
        XCTAssertEqual(options.ink(hasPhoto: true), .navy)
        options.background = .clear
        XCTAssertEqual(options.ink(hasPhoto: false), .navy)
    }

    func testInstagramGetsTheLinkCopiedInstead() {
        XCTAssertTrue(ShareCardLinkItem.copiesInstead(UIActivity.ActivityType("com.burbn.instagram.shareextension")))
        XCTAssertFalse(ShareCardLinkItem.copiesInstead(.message))
    }

    func testCardRendersAtStorySize() throws {
        let source = ShareCardSource(activity: activity(attribution: "Garmin Forerunner 945"),
                                     routeSegments: [line[0].map { CLLocationCoordinate2D(latitude: $0.latitude, longitude: $0.longitude) }])
        for layout in ShareCardLayout.allCases {
            for background in [ShareCardBackground.navy, .clear] {
                let options = ShareCardOptions(layout: layout, background: background)
                let data = try XCTUnwrap(ShareCardRenderer.pngData(source: source, options: options, unit: .miles, photo: nil))
                let image = try XCTUnwrap(UIImage(data: data))
                XCTAssertEqual(image.size.width * image.scale, 1_080, accuracy: 1)
                XCTAssertEqual(image.size.height * image.scale, 1_920, accuracy: 1)
            }
        }
    }
}
