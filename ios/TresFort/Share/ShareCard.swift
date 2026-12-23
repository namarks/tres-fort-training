import CoreGraphics
import CoreLocation
import Foundation

/// A finished activity as a story share card shows it (docs/plans/share-cards
/// P0): what it was, its numbers and its route. Built on the iPhone from data
/// the app already holds; nothing is uploaded to make a card.
struct ShareCardSource: Identifiable, Equatable {
    struct Point: Equatable {
        var latitude: Double
        var longitude: Double
    }

    let id: String
    let title: String
    /// Device-local civil date, `YYYY-MM-DD`.
    let date: String
    /// ride / run / walk / hike / swim / other.
    let kind: String
    let meters: Double?
    let seconds: Int?
    let averageHeartRate: Double?
    /// The route in order, one array per stretch between pauses.
    let route: [[Point]]
    /// "Garmin Forerunner 945" and the like, printed on the card whenever the
    /// activity's own views show it.
    let attribution: String?
    /// The part of a partly walked run that was run (run-detail-charts P9);
    /// nil for any other activity.
    var running: RunPaceSummary.Effort? = nil

    /// The activity with the numbers of its running part alone, so the
    /// distance, time and pace on a card always belong together. Heart rate
    /// is left off: only the whole workout's average is known.
    var runningOnly: ShareCardSource {
        guard let running else { return self }
        return ShareCardSource(id: id, title: title, date: date, kind: kind, meters: running.meters,
                               seconds: Int(running.seconds.rounded()), averageHeartRate: nil,
                               route: route, attribution: attribution, running: running)
    }
}

extension ShareCardSource {
    init(activity a: ExternalActivity, routeSegments: [[CLLocationCoordinate2D]]) {
        self.init(id: a.id, title: a.displayTitle, date: a.date, kind: a.isWalkedRun ? "walk" : a.kind,
                  meters: a.distance_m, seconds: a.moving_time_sec ?? a.elapsed_time_sec,
                  averageHeartRate: a.average_hr,
                  route: routeSegments.map { $0.map { Point(latitude: $0.latitude, longitude: $0.longitude) } },
                  attribution: a.source_attribution, running: a.paceSummary?.running)
    }

    /// A run just recorded in the app, from the summary after the stop;
    /// `paces` is there when any of it was walked. One walked throughout is
    /// shared as the walk it was, named as `ExternalActivity.displayTitle`
    /// names it once it has uploaded.
    init(recordedRun run: RecordedRun, paces: RunPaceSummary? = nil) {
        let isWalk = paces?.isWalk == true
        let name = run.name ?? "Run"
        let moving = run.movingSeconds > 0 ? run.movingSeconds : 0
        self.init(id: run.uploadID, title: isWalk && name == "Run" ? "Walk" : name, date: run.date,
                  kind: isWalk ? "walk" : "run",
                  meters: run.distanceMeters, seconds: moving > 0 ? Int(moving.rounded()) : nil,
                  averageHeartRate: run.averageHeartRate,
                  // The moving stretches the upload keeps: points inside a
                  // pause dropped, a new segment after each one.
                  route: RecordedRunTCX.segments(run).map { $0.map { Point(latitude: $0.latitude, longitude: $0.longitude) } },
                  attribution: nil, running: paces?.running)
    }
}

enum ShareCard {
    /// Where the link that travels with a card goes. The App Store page until
    /// the `tresfort.app` link that opens the app (P2) is live.
    static let link = URL(string: "https://apps.apple.com/app/id6772375823")!

    /// Whether an activity offers Share. WHOOP workouts stay out of anything
    /// shown to others under WHOOP's terms. Workouts from the direct Garmin
    /// connection wait until Garmin has had the mockups for 30 days.
    static func canShare(_ a: ExternalActivity) -> Bool {
        guard !a.isDeleted, !excludedSources.contains(a.source) else { return false }
        return (a.distance_m ?? 0) > 0 || (a.moving_time_sec ?? a.elapsed_time_sec ?? 0) > 0
    }

    static let excludedSources: Set<String> = ["whoop", "garmin"]

    /// How much of each end of the route "Hide start and finish" cuts off.
    static func trimMeters(_ unit: RunDistanceUnit) -> Double { unit == .miles ? 160.934 : 150 }
}

/// What a card says, worded once for every layout.
struct ShareCardStats: Equatable {
    struct Figure: Equatable {
        let label: String
        let value: String
        let unit: String
    }

    /// The big number: distance when there is one, else the time.
    let headline: Figure
    /// The rest, in order: time, pace or speed, heart rate.
    let figures: [Figure]
    /// "TEMPO RUN · SAT, DEC 13"
    let kicker: String

    /// `progress` (0 to 1) counts the distance and time up from zero for
    /// the animated story; every other word stays as it ends, so the card
    /// never changes shape while it plays.
    init(_ source: ShareCardSource, unit: RunDistanceUnit, showHeartRate: Bool, progress: Double = 1) {
        let counted = progress.isFinite ? min(max(progress, 0), 1) : 1
        let distance = Self.distance(source, unit: unit, counted: counted)
        let time = source.seconds.flatMap {
            $0 > 0 ? Figure(label: "Time", value: RunFormat.duration(Double($0) * counted), unit: "") : nil
        }
        var rest: [Figure] = []
        if let distance {
            headline = distance
            if let time { rest.append(time) }
        } else {
            headline = time ?? Figure(label: "Time", value: "–", unit: "")
        }
        if let pace = Self.pace(source, unit: unit) { rest.append(pace) }
        if showHeartRate, let hr = source.averageHeartRate, hr.isFinite, hr > 0 {
            rest.append(Figure(label: "Heart rate", value: "\(Int(hr.rounded()))", unit: "bpm"))
        }
        figures = rest
        kicker = [source.title, Self.dateLabel(source.date)].compactMap { $0 }.joined(separator: " · ").uppercased()
    }

    /// Two decimals in the member's unit; swims in yards or meters.
    /// `counted` is the share of the distance shown so far (see `init`).
    static func distance(_ source: ShareCardSource, unit: RunDistanceUnit, counted: Double = 1) -> Figure? {
        guard let total = source.meters, total.isFinite, total > 0 else { return nil }
        let meters = total * counted
        if source.kind == "swim" {
            let yards = unit == .miles
            guard (yards ? total / 0.9144 : total) < 1e9 else { return nil }
            let value = yards ? meters / 0.9144 : meters
            return Figure(label: "Distance", value: Int(value.rounded()).formatted(), unit: yards ? "yd" : "m")
        }
        return Figure(label: "Distance", value: RunFormat.distance(meters, in: unit), unit: unit.abbreviation)
    }

    /// Pace for runs, walks and hikes, speed for rides, nothing for others.
    static func pace(_ source: ShareCardSource, unit: RunDistanceUnit) -> Figure? {
        guard let meters = source.meters, meters > 0, let seconds = source.seconds, seconds > 0 else { return nil }
        let units = meters / unit.meters
        switch source.kind {
        case "run", "walk", "hike":
            let pace = Double(seconds) / units
            guard pace < 3600 else { return nil }
            return Figure(label: "Pace", value: RunFormat.pace(pace), unit: "/\(unit.abbreviation)")
        case "ride":
            let speed = units / (Double(seconds) / 3600)
            guard speed.isFinite else { return nil }
            return Figure(label: "Speed", value: String(format: "%.1f", speed), unit: unit == .miles ? "mph" : "km/h")
        default:
            return nil
        }
    }

    /// "Sat, Dec 13" from a civil date, read without a time zone so it never
    /// moves a day.
    static func dateLabel(_ civil: String, locale: Locale = .current) -> String? {
        let parser = DateFormatter()
        parser.calendar = Calendar(identifier: .gregorian)
        parser.locale = Locale(identifier: "en_US_POSIX")
        parser.timeZone = TimeZone(identifier: "UTC")
        parser.dateFormat = "yyyy-MM-dd"
        guard let date = parser.date(from: civil) else { return nil }
        let out = DateFormatter()
        out.calendar = parser.calendar
        out.timeZone = parser.timeZone
        out.locale = locale
        out.setLocalizedDateFormatFromTemplate("EEE MMM d")
        return out.string(from: date)
    }
}

/// The route as a line on the card: optionally trimmed at both ends, then
/// fitted into a box with north up. No map and no coordinates reach the image.
enum ShareRoute {
    /// The route without its first and last `meters`, measured along the
    /// whole route. Empty when the route is too short to keep anything after
    /// the trim, so a short route never shows where it started.
    static func trimmed(_ segments: [[ShareCardSource.Point]], meters: Double) -> [[ShareCardSource.Point]] {
        let segments = segments.filter { !$0.isEmpty }
        guard meters > 0 else { return segments }
        // Distance along the route at every point.
        // The gap across a pause doesn't count: it wasn't run.
        var along: [[Double]] = []
        var total = 0.0
        for segment in segments {
            var marks: [Double] = []
            var last: ShareCardSource.Point?
            for point in segment {
                if let last { total += distance(last, point) }
                marks.append(total)
                last = point
            }
            along.append(marks)
        }
        guard total > 2 * meters else { return [] }
        var out: [[ShareCardSource.Point]] = []
        for (segment, marks) in zip(segments, along) {
            let kept = zip(segment, marks).filter { $0.1 >= meters && $0.1 <= total - meters }.map { $0.0 }
            if kept.count > 1 { out.append(kept) }
        }
        return out
    }

    /// The segments fitted, centered, into `size` with `padding` on every
    /// side, keeping the route's shape (east-west scaled by latitude).
    static func fitted(_ segments: [[ShareCardSource.Point]], in size: CGSize, padding: CGFloat = 0) -> [[CGPoint]] {
        let drawable = segments.filter { $0.count > 1 }
        let all = drawable.flatMap { $0 }
        guard !all.isEmpty else { return [] }
        let meanLat = all.map(\.latitude).reduce(0, +) / Double(all.count)
        let xScale = cos(meanLat * .pi / 180)
        let xs = all.map { $0.longitude * xScale }, ys = all.map(\.latitude)
        guard let x0 = xs.min(), let x1 = xs.max(), let y0 = ys.min(), let y1 = ys.max() else { return [] }
        let width = max(x1 - x0, 1e-9), height = max(y1 - y0, 1e-9)
        let boxW = max(1, Double(size.width - 2 * padding)), boxH = max(1, Double(size.height - 2 * padding))
        let scale = min(boxW / width, boxH / height)
        let offsetX = Double(padding) + (boxW - width * scale) / 2
        let offsetY = Double(padding) + (boxH - height * scale) / 2
        return drawable.map { segment in
            segment.map { p in
                CGPoint(x: offsetX + (p.longitude * xScale - x0) * scale,
                        y: offsetY + (y1 - p.latitude) * scale)
            }
        }
    }

    /// Meters between two points (haversine).
    static func distance(_ a: ShareCardSource.Point, _ b: ShareCardSource.Point) -> Double {
        let r = 6_371_000.0
        let dLat = (b.latitude - a.latitude) * .pi / 180
        let dLon = (b.longitude - a.longitude) * .pi / 180
        let h = sin(dLat / 2) * sin(dLat / 2)
            + cos(a.latitude * .pi / 180) * cos(b.latitude * .pi / 180) * sin(dLon / 2) * sin(dLon / 2)
        return 2 * r * asin(min(1, sqrt(h)))
    }
}
