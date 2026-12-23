import Foundation

/// The running and walking parts of a run (docs/plans/run-detail-charts P9),
/// found from its own distance over moving time, planned or not, so a walked
/// last mile doesn't bury the pace of the miles that were run. Tres Fort
/// finds them for every stored run (src/runParts.ts); this finds the same
/// parts for a run just recorded, before it uploads.
/// `Fixtures/RunParts.json` is the contract between the two.
struct RunPart: Codable, Equatable {
    enum Kind: String, Codable {
        case run, walk
    }

    let kind: Kind
    /// Moving seconds from the start of the run.
    let start_s: Double
    let moving_s: Double
    let distance_m: Double
}

enum RunParts {
    /// Meters covered by `t` moving seconds after the start.
    struct Point: Equatable {
        var t: Double
        var d: Double
    }

    // RUN_PARTS_RULES in src/runParts.ts explains each.
    static let stepSeconds = 5.0
    static let windowSeconds = 20.0
    static let fastestWalk = 2.1
    static let walkShareOfRunning = 0.75
    static let slowestRun = 1.8
    static let shortestRunSeconds = 20.0
    static let shortestWalkSeconds = 45.0
    static let leastRunningSeconds = 60.0
    static let leastSeconds = 120.0
    static let leastMeters = 200.0
    static let totalsTolerance = 0.1
    static let mostParts = 100
    private static let fasterRunning = 0.9

    /// The parts in order, adding up to the run's own time and distance.
    /// Empty when it has none worth telling apart: run throughout, too
    /// short, or a track that doesn't match its totals. A recording walked
    /// throughout is one walking part.
    static func find(_ points: [Point], movingSeconds: Double, meters: Double) -> [RunPart] {
        var track = [Point(t: 0, d: 0)]
        for p in points where p.t.isFinite && p.d.isFinite {
            let last = track[track.count - 1]
            if p.t <= last.t || p.d < last.d { continue }
            track.append(p)
        }
        let end = track[track.count - 1]
        guard movingSeconds.isFinite, meters.isFinite, movingSeconds >= leastSeconds, meters >= leastMeters,
              end.t >= leastSeconds, end.d >= leastMeters,
              abs(end.t / movingSeconds - 1) <= totalsTolerance,
              abs(end.d / meters - 1) <= totalsTolerance else { return [] }

        // Meters at any moving second, read in order.
        var cursor = 0
        func metersAt(_ t: Double) -> Double {
            if t <= 0 { return 0 }
            if t >= end.t { return end.d }
            while track[cursor].t > t { cursor -= 1 }
            while track[cursor + 1].t < t { cursor += 1 }
            let a = track[cursor], b = track[cursor + 1]
            return a.d + (b.d - a.d) * ((t - a.t) / (b.t - a.t))
        }

        let count = max(1, Int(end.t / stepSeconds))
        var speeds: [Double] = []
        speeds.reserveCapacity(count)
        for i in 0..<count {
            let middle = (Double(i) + 0.5) * stepSeconds
            let from = max(0, middle - windowSeconds / 2), to = min(end.t, middle + windowSeconds / 2)
            speeds.append((metersAt(to) - metersAt(from)) / (to - from))
        }
        let faster = speeds.sorted()[min(count - 1, Int(Double(count) * fasterRunning))]
        let walk = [RunPart(kind: .walk, start_s: 0, moving_s: movingSeconds.rounded(), distance_m: tenth(meters))]
        if faster < slowestRun { return walk }

        let limit = min(fastestWalk, walkShareOfRunning * faster)
        var walking = speeds.map { $0 < limit }
        // Bursts first, so a walk with a GPS jump in it stays one walk.
        absorb(&walking, value: false, cells: shortestRunSeconds / stepSeconds)
        absorb(&walking, value: true, cells: shortestWalkSeconds / stepSeconds)
        guard walking.contains(true) else { return [] }
        if Double(walking.filter { !$0 }.count) * stepSeconds < leastRunningSeconds { return walk }

        let starts = sharpen(walking) { cell in
            (metersAt(Double(cell + 1) * stepSeconds) - metersAt(Double(cell) * stepSeconds)) / stepSeconds
        }
        var parts: [RunPart] = []
        var startS = 0.0, startM = 0.0
        for (p, start) in starts.enumerated() {
            let last = p + 1 == starts.count
            let t = last ? end.t : Double(starts[p + 1].cell) * stepSeconds
            let endS = last ? movingSeconds.rounded() : (t * (movingSeconds / end.t)).rounded()
            let endM = tenth(last ? meters : metersAt(t) * (meters / end.d))
            parts.append(RunPart(kind: start.kind, start_s: startS, moving_s: endS - startS,
                                 distance_m: tenth(endM - startM)))
            startS = endS
            startM = endM
        }
        return parts.count <= mostParts ? parts : []
    }

    /// The parts of a run recorded on this iPhone, from its GPS points.
    static func find(_ run: RecordedRun) -> [RunPart] {
        find(points(run), movingSeconds: run.movingSeconds, meters: run.distanceMeters)
    }

    /// Meters along the recorded route by moving time. Ground covered across
    /// a pause isn't counted, and neither is a leg faster than a person.
    static func points(_ run: RecordedRun) -> [Point] {
        var out: [Point] = []
        var meters = 0.0, moving = 0.0
        for segment in RecordedRunTCX.segments(run) {
            guard let first = segment.first else { continue }
            moving = max(moving, RunLaps.movingSeconds(run, at: first.timestamp))
            out.append(Point(t: moving, d: meters))
            var last = first
            for point in segment.dropFirst() {
                let seconds = point.timestamp.timeIntervalSince(last.timestamp)
                let leg = RecordedRunTCX.meters(last, point)
                guard seconds > 0, leg <= fastestLeg * max(1, seconds) else { continue }
                meters += leg
                moving += seconds
                out.append(Point(t: moving, d: meters))
                last = point
            }
        }
        return out
    }

    /// MAX_SPEED_MPS in src/activityStreams.ts.
    private static let fastestLeg = 30.0

    /// Stored parts as the server sends them, JSON text; empty when there
    /// are none or they can't be read.
    static func decode(_ json: String?) -> [RunPart] {
        guard let data = json?.data(using: .utf8) else { return [] }
        return (try? JSONDecoder().decode([RunPart].self, from: data)) ?? []
    }

    private static func tenth(_ value: Double) -> Double { (value * 10).rounded() / 10 }

    /// Moves each change up to two cells to where the unblurred speeds split
    /// best, so a walk's last seconds don't slow the repeat after it.
    private static func sharpen(_ walking: [Bool],
                                speed: (Int) -> Double) -> [(kind: RunPart.Kind, cell: Int)] {
        var starts: [(kind: RunPart.Kind, cell: Int)] = []
        for (i, w) in walking.enumerated() where i == 0 || w != walking[i - 1] {
            starts.append((kind: w ? .walk : .run, cell: i))
        }
        func spread(_ from: Int, _ to: Int) -> Double {
            var sum = 0.0, squares = 0.0
            for i in from..<to {
                let v = speed(i)
                sum += v
                squares += v * v
            }
            return squares - (sum * sum) / Double(to - from)
        }
        for p in starts.indices.dropFirst() {
            let at = starts[p].cell
            let from = max(starts[p - 1].cell, at - 4)
            let to = min(p + 1 < starts.count ? starts[p + 1].cell : walking.count, at + 4)
            var best = at
            var least = Double.infinity
            for shift in [0, -1, 1, -2, 2] {
                let cell = at + shift
                if cell <= from || cell >= to { continue }
                let error = spread(from, cell) + spread(cell, to)
                // A tie, as rounding leaves it, keeps the smaller move.
                if error < least - 1e-6 {
                    least = error
                    best = cell
                }
            }
            starts[p].cell = best
        }
        return starts
    }

    /// Flips each stretch of `value` shorter than `cells` to its surroundings.
    private static func absorb(_ walking: inout [Bool], value: Bool, cells: Double) {
        var i = 0
        while i < walking.count {
            var j = i
            while j < walking.count, walking[j] == walking[i] { j += 1 }
            if walking[i] == value, Double(j - i) < cells, j - i < walking.count {
                for k in i..<j { walking[k] = !value }
            }
            i = j
        }
    }
}

/// How a run with walking in it reads: the pace of what was run, beside the
/// whole workout it belongs to. Only made when part of it was walked.
struct RunPaceSummary: Equatable {
    struct Effort: Equatable {
        var seconds: Double
        var meters: Double

        /// Seconds per mile or kilometer; nil for almost no distance.
        func pace(_ unit: RunDistanceUnit) -> Double? {
            RunPace.average(movingSeconds: seconds, meters: meters, unit: unit)
        }

        /// "7:20 /mi"
        func paceText(_ unit: RunDistanceUnit) -> String? {
            pace(unit).map { RunFormat.pace($0) + " /\(unit.abbreviation)" }
        }
    }

    let parts: [RunPart]
    /// Everything that was run; nil when it was walked throughout.
    let running: Effort?
    /// The longest stretch run without a walk, which a fastest pace can
    /// fairly be judged by.
    let longestRun: Effort?

    init?(parts: [RunPart]) {
        guard parts.contains(where: { $0.kind == .walk }) else { return nil }
        self.parts = parts
        let run = parts.filter { $0.kind == .run }
        running = run.isEmpty ? nil : Effort(seconds: run.reduce(0) { $0 + $1.moving_s },
                                            meters: run.reduce(0) { $0 + $1.distance_m })
        longestRun = run.max { $0.distance_m < $1.distance_m }
            .map { Effort(seconds: $0.moving_s, meters: $0.distance_m) }
    }

    /// Walked throughout, so nothing in it is a running pace.
    var isWalk: Bool { running == nil }

    /// "Run 2", "Warm-up walk", "Walking break", "Cool-down walk", by where
    /// a part sits: nothing here needs a plan. Standing still is a "Break".
    static func title(_ index: Int, of parts: [RunPart]) -> String {
        let part = parts[index]
        if part.kind == .run {
            let runs = parts.indices.filter { parts[$0].kind == .run }
            guard runs.count > 1, let number = runs.firstIndex(of: index) else { return "Run" }
            return "Run \(number + 1)"
        }
        if parts.count == 1 { return "Walk" }
        if part.moving_s > 0, part.distance_m / part.moving_s < standing { return "Break" }
        if index == 0 { return "Warm-up walk" }
        return index == parts.count - 1 ? "Cool-down walk" : "Walking break"
    }

    /// Slower than this, in meters a second, nobody was walking anywhere.
    static let standing = 0.4
}

extension ExternalActivity {
    /// The stored parts, whatever pace the member chose to lead with.
    var storedRunParts: [RunPart] { kind == "run" ? RunParts.decode(run_parts) : [] }

    /// Nil for a run with no walking in it, and for one the member said
    /// leads with its whole pace.
    var paceSummary: RunPaceSummary? {
        pace_basis == "whole" ? nil : RunPaceSummary(parts: storedRunParts)
    }

    /// A recording started as a run and walked throughout. It's shown as the
    /// walk it was; what was recorded doesn't change.
    var isWalkedRun: Bool { paceSummary?.isWalk == true }
}

/// `PUT /api/activities/:id/pace`; the app reads the run through the next
/// state pull.
struct ActivityPaceResponse: Decodable {
    struct Activity: Decodable {
        let id: String
        let pace_basis: String?
    }
    let activity: Activity
}

extension APIClient {
    /// Leads a run with its whole pace, or with its running pace again.
    func setRunPaceBasis(activityID: String, whole: Bool, jwt: String) async throws -> ActivityPaceResponse {
        let allowed = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))
        let id = activityID.addingPercentEncoding(withAllowedCharacters: allowed) ?? activityID
        let value: Any = whole ? "whole" : NSNull()
        return try await put("api/activities/\(id)/pace", body: ["basis": value], jwt: jwt)
    }
}
