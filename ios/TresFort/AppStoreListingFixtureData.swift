#if DEBUG && targetEnvironment(simulator)
import Foundation

/// Fictional training for the 1.2 App Store screenshots
/// (docs/plans/app-store-submission): a Tuesday with a lift, a planned
/// interval run and a ride, a run recorded in the app with its map and
/// charts, and a private group of four fictional members. Used only with
/// the `app-store` fixture and `TRESFORT_UI_STORE_LISTING=1`, so the other
/// tests on that fixture keep their data. No person, place they train,
/// provider record or recommendation is represented.
enum AppStoreListingFixtureData {
    static var isEnabled: Bool {
        ProcessInfo.processInfo.environment["TRESFORT_UI_STORE_LISTING"] == "1"
    }

    static let displayName = "Alex"
    static let runWorkoutID = "listing-run"
    static let rideWorkoutID = "listing-ride"
    static let recordedRunID = "listing-recorded-run"
    static let rideActivityID = "listing-ride-activity"

    // MARK: Plan

    /// Tuesday (the fixture's today, 2026-09-08) holds Strength A at 7 AM,
    /// an interval run at noon and a ride in the evening.
    static let meta = #"{"schedule":{"version":1,"week":{"tue":"synthetic-day","thu":"strength-b","sat":"synthetic-day","sun":"listing-run"},"extras":{"tue":["listing-run","listing-ride"],"thu":["listing-ride"]},"times":{"tue":{"synthetic-day":"07:00","listing-run":"12:15","listing-ride":"18:30"}}}}"#

    /// 10 min warm-up, 5 × (3 min at 4:30–4:45 per km, 2 min easy), 10 min
    /// cool-down: the run the recorder screenshot and the map follow.
    static let runSteps = #"[{"duration_s":600,"kind":"warmup"},{"repeat":5,"steps":[{"duration_s":180,"kind":"work","target":{"fastest_s_per_km":270,"slowest_s_per_km":285,"type":"pace"}},{"duration_s":120,"kind":"recovery"}]},{"duration_s":600,"kind":"cooldown"}]"#

    static var workouts: [[String: Any]] {
        [["id": runWorkoutID, "name": "Interval run", "order_index": 2,
          "exercises": [["id": "listing-run-slot", "exercise_id": RunPlan.exerciseID,
                         "exercise_name": "Outdoor Run", "exercise_unit": "lb",
                         "exercise_modality": "cardio", "order_index": 0,
                         "target_sets": 1, "target_reps": 1, "rest_seconds": 0,
                         "run_steps": runSteps] as [String: Any]]],
         ["id": rideWorkoutID, "name": "60 min ride", "order_index": 3, "exercises": []]]
    }

    // MARK: Recorded run

    private struct Sample {
        let t: Double, distance: Double, speed: Double, heartRate: Double
        let elevation: Double, lat: Double, lon: Double
    }

    /// (seconds, metres per second, heart rate it settles at) per step.
    private static let phases: [(Double, Double, Double)] = {
        var out: [(Double, Double, Double)] = [(600, 2.78, 136)]
        for _ in 0..<5 { out += [(180, 3.62, 171), (120, 2.6, 147)] }
        return out + [(600, 2.74, 140)]
    }()

    /// A loop shaped like a large city park's ring road, ten-second samples.
    private static let samples: [Sample] = {
        // Ellipse 1.95 km by 0.33 km, its long axis 49.5° north of east.
        let centerLat = 40.7825, centerLon = -73.9657
        let a = 1950.0, b = 330.0, angle = 49.5 * Double.pi / 180
        let metresPerDegreeLat = 111_320.0
        let metresPerDegreeLon = 111_320.0 * cos(centerLat * Double.pi / 180)
        let steps = 4000
        var ring: [(east: Double, north: Double, along: Double)] = []
        var along = 0.0
        for i in 0...steps {
            let theta = Double.pi + 2 * Double.pi * Double(i) / Double(steps)
            let x = a * cos(theta), y = b * sin(theta)
            let east = x * cos(angle) - y * sin(angle)
            let north = x * sin(angle) + y * cos(angle)
            if let last = ring.last { along += hypot(east - last.east, north - last.north) }
            ring.append((east, north, along))
        }
        let loop = along
        func position(_ distance: Double) -> (Double, Double) {
            let d = distance.truncatingRemainder(dividingBy: loop)
            var low = 0, high = ring.count - 1
            while high - low > 1 {
                let mid = (low + high) / 2
                if ring[mid].along <= d { low = mid } else { high = mid }
            }
            let span = max(ring[high].along - ring[low].along, 0.001)
            let f = (d - ring[low].along) / span
            let east = ring[low].east + (ring[high].east - ring[low].east) * f
            let north = ring[low].north + (ring[high].north - ring[low].north) * f
            return (centerLat + north / metresPerDegreeLat, centerLon + east / metresPerDegreeLon)
        }
        var out: [Sample] = []
        var t = 0.0, distance = 0.0, heartRate = 118.0
        var phaseStart = 0.0
        for (duration, speed, settle) in phases {
            while t < phaseStart + duration {
                // Pace wanders a little; heart rate drifts toward the step's level.
                let wobble = 0.06 * sin(t / 37) + 0.03 * sin(t / 11)
                let current = speed + wobble
                heartRate += (settle - heartRate) * 0.22
                let (lat, lon) = position(distance)
                let elevation = 32 + 7 * sin(distance / 900) + 3 * sin(distance / 260)
                out.append(Sample(t: t, distance: distance, speed: current,
                                  heartRate: heartRate.rounded(), elevation: elevation,
                                  lat: lat, lon: lon))
                distance += current * 10
                t += 10
            }
            phaseStart += duration
        }
        return out
    }()

    static var totalDistance: Double { (samples.last?.distance ?? 0).rounded() }
    static var movingSeconds: Int { Int(samples.last?.t ?? 0) + 10 }
    static var elevationGain: Double {
        var gain = 0.0
        for (previous, next) in zip(samples, samples.dropFirst()) where next.elevation > previous.elevation {
            gain += next.elevation - previous.elevation
        }
        return gain.rounded()
    }

    /// 2026-09-06 07:30 as a wall clock written as UTC (`start_date_local_ms`).
    private static let runStartLocalMs = 1_788_679_800_000
    /// The same moment in UTC for a member four hours behind it.
    private static let runStartMs = runStartLocalMs + 4 * 3_600_000

    static var externalActivities: [[String: Any]] {
        let heartRates = samples.map(\.heartRate)
        return [
            ["id": recordedRunID, "source": "recording", "external_id": "listing-recording",
             "date": "2026-09-06", "kind": "run", "sport": "run", "name": "Interval run",
             "moving_time_sec": movingSeconds, "elapsed_time_sec": movingSeconds + 40,
             "distance_m": totalDistance, "average_hr": (heartRates.reduce(0, +) / Double(heartRates.count)).rounded(),
             "max_hr": Int(heartRates.max() ?? 0), "elevation_gain_m": elevationGain,
             "effective_load": 64, "load_method": "heart_rate",
             "start_date_local_ms": runStartLocalMs, "synced_at": runStartMs + 3_000_000],
            ["id": rideActivityID, "source": "intervals", "external_id": "listing-ride-1",
             "date": "2026-09-05", "kind": "ride", "sport": "ride", "name": "Endurance ride",
             "moving_time_sec": 3600, "elapsed_time_sec": 3720, "distance_m": 30_400.0,
             "average_watts": 168.0, "weighted_avg_watts": 176.0, "average_hr": 138.0,
             "training_load": 52, "elevation_gain_m": 180.0,
             "start_date_local_ms": runStartLocalMs - 86_400_000 + 3 * 3_600_000,
             "synced_at": runStartMs - 80_000_000]]
    }

    /// `GET /api/activities/:id/route` for the recorded run.
    static var route: [String: Any] {
        var dt: [Int] = [], dlat: [Int] = [], dlon: [Int] = [], alt: [Any] = []
        var lastT = 0, lastLat = 0, lastLon = 0
        for (index, sample) in samples.enumerated() {
            let t = Int(sample.t * 1000)
            let lat = Int((sample.lat * 1_000_000).rounded())
            let lon = Int((sample.lon * 1_000_000).rounded())
            dt.append(index == 0 ? 0 : t - lastT)
            dlat.append(lat - lastLat)
            dlon.append(lon - lastLon)
            alt.append(Int((sample.elevation * 10).rounded()))
            lastT = t; lastLat = lat; lastLon = lon
        }
        return ["activity_id": recordedRunID, "source": "recording", "recording_id": "listing-recording",
                "route": ["v": 1, "start_ms": runStartMs, "dt": dt, "dlat": dlat, "dlon": dlon,
                          "alt": alt, "breaks": [Int]()] as [String: Any]]
    }

    /// `GET /api/activities/:id/streams` for the recorded run.
    static var streams: [String: Any] {
        ["activity_id": recordedRunID, "source": "recording",
         "streams": ["v": 1, "t": samples.map(\.t), "distance_m": samples.map(\.distance),
                     "speed_mps": samples.map(\.speed), "heart_rate": samples.map(\.heartRate),
                     "elevation_m": samples.map(\.elevation), "lat": samples.map(\.lat),
                     "lon": samples.map(\.lon), "moving_s": Double(movingSeconds),
                     "total_distance_m": totalDistance, "elevation_gain_m": elevationGain] as [String: Any]]
    }

    // MARK: Group

    private static let members: [(id: String, name: String)] = [
        ("listing-sam", "Sam"), ("listing-jordan", "Jordan"), ("listing-riley", "Riley")]

    static func group(me userID: String) -> [String: Any] {
        var rows: [[String: Any]] = [["group_id": "synthetic-group", "user_id": userID,
            "display_name": displayName, "effective_display_name": displayName, "joined_at": 1]]
        for (index, member) in members.enumerated() {
            rows.append(["group_id": "synthetic-group", "user_id": member.id, "display_name": member.name,
                         "effective_display_name": member.name, "joined_at": index + 2])
        }
        return ["id": "synthetic-group", "name": "Morning Crew", "created_by": userID,
                "created_at": 1, "members": rows]
    }

    /// Noon UTC on a September 2026 date.
    private static func noon(_ day: Int) -> Int { 1_788_652_800_000 + (day - 6) * 86_400_000 + 12 * 3_600_000 }

    static func feed(me userID: String, serverTime: Int) -> [String: Any] {
        let items: [[String: Any]] = [
            ["type": "session", "id": "listing-feed-sam", "user_id": "listing-sam",
             "user_display_name": "Sam", "is_me": false, "date": "2026-09-08", "occurred_at": noon(8) - 4 * 3_600_000,
             "session": ["day_name": "Upper body", "day_label": "Upper body", "duration_sec": 2880, "set_count": 15,
                         "top_sets": [["exercise": "Bench Press", "weight": 155, "reps": 6, "unit": "lb",
                                       "modality": "barbell", "is_timed": false, "est_1rm": 186],
                                      ["exercise": "Dumbbell Row", "weight": 55, "reps": 10, "unit": "lb",
                                       "modality": "dumbbell", "is_timed": false, "est_1rm": 73]] as [[String: Any]]] as [String: Any]],
            ["type": "ride", "id": "listing-feed-jordan", "user_id": "listing-jordan",
             "user_display_name": "Jordan", "is_me": false, "date": "2026-09-07", "occurred_at": noon(7) + 5 * 3_600_000,
             "ride": ["kind": "ride", "sport": "ride", "name": "Hill repeats", "distance_m": 32_200.0,
                      "moving_time_sec": 4_620, "average_watts": 191.0, "training_load": 78,
                      "elevation_gain_m": 640.0] as [String: Any]],
            ["type": "ride", "id": "listing-feed-riley", "user_id": "listing-riley",
             "user_display_name": "Riley", "is_me": false, "date": "2026-09-07", "occurred_at": noon(7) - 3 * 3_600_000,
             "ride": ["kind": "run", "sport": "run", "name": "Easy run", "distance_m": 6_450.0,
                      "moving_time_sec": 2_160, "average_watts": NSNull(), "training_load": 34,
                      "elevation_gain_m": 28.0] as [String: Any]],
            ["type": "ride", "id": "listing-feed-me", "user_id": userID,
             "user_display_name": displayName, "is_me": true, "date": "2026-09-06", "occurred_at": runStartMs,
             "ride": ["kind": "run", "sport": "run", "name": "Interval run", "distance_m": totalDistance,
                      "moving_time_sec": movingSeconds, "average_watts": NSNull(), "training_load": 64,
                      "elevation_gain_m": elevationGain] as [String: Any]],
            ["type": "activity", "id": "listing-feed-riley-yoga", "user_id": "listing-riley",
             "user_display_name": "Riley", "is_me": false, "date": "2026-09-06", "occurred_at": noon(6) - 5 * 3_600_000,
             "activity": ["kind": "yoga", "title": "Yoga", "duration_min": 45, "notes": NSNull()] as [String: Any]]]
        // No older page, so the feed never asks for more.
        return ["group_id": "synthetic-group", "items": items, "next_since": NSNull(),
                "next_since_id": NSNull(), "server_time": serverTime]
    }

    static func stats(me userID: String) -> [String: Any] {
        let rows: [(String, String, String, Bool, Int, Int)] = [
            (userID, displayName, "A", true, 4, 3), ("listing-sam", "Sam", "S", false, 5, 4),
            ("listing-jordan", "Jordan", "J", false, 3, 2), ("listing-riley", "Riley", "R", false, 4, 3)]
        return ["group_id": "synthetic-group", "range": "7d", "members": rows.enumerated().map { index, row in
            ["user_id": row.0, "display_name": row.1, "avatar_initials": row.2, "is_me": row.3,
             "workout_count": row.4, "streak_days": row.5, "last_active": noon(8 - index % 2) - 12 * 3_600_000] as [String: Any]
        }]
    }

    static func activity(me userID: String, serverTime: Int) -> [String: Any] {
        func day(_ date: String, sessions: Int = 0, rides: Int = 0, _ activities: [String: Int] = [:]) -> [String: Any] {
            ["date": date, "sessions": sessions, "rides": rides, "activities": activities]
        }
        let series: [(String, [[String: Any]])] = [
            (userID, [day("2026-09-01", sessions: 1), day("2026-09-03", sessions: 1),
                      day("2026-09-05", sessions: 1, rides: 1), day("2026-09-06", rides: 1)]),
            ("listing-sam", [day("2026-09-02", sessions: 1), day("2026-09-04", sessions: 1),
                             day("2026-09-06", sessions: 1), day("2026-09-08", sessions: 1)]),
            ("listing-jordan", [day("2026-09-03", rides: 1), day("2026-09-05", rides: 1), day("2026-09-07", rides: 1)]),
            ("listing-riley", [day("2026-09-02", rides: 1), day("2026-09-04", sessions: 1),
                               day("2026-09-06", ["yoga": 1]), day("2026-09-07", rides: 1)])]
        return ["group_id": "synthetic-group", "days": 371, "server_time": serverTime,
                "members": series.map { ["user_id": $0.0, "days": $0.1] as [String: Any] }]
    }
}
#endif
