import Foundation

/// Values fixed at enqueue, including where an optional copy should go.
/// Legacy activities have no details and replay on their original endpoint.
struct ManualSportDetails: Codable, Equatable {
    let start_time: String
    let duration_s: Int
    let distance_m: Double?
    let avg_hr: Int?
    let effort: Int?
    let indoor: Bool?
    let swim_location: String?
    let pool_length_m: Double?
    let pool_unit: String?
    let lengths: Int?
    let notes: String?
    let copy_generation: Int?
    var copy_to_intervals: Bool { copy_generation != nil }

    func body(for entry: PendingActivity) -> [String: Any] {
        var body: [String: Any] = [
            "id": entry.id, "date": entry.date,
            "sport": entry.type == "lift" ? "strength" : entry.type,
            "duration_s": duration_s, "start_time": start_time,
            "copy_to_intervals": copy_to_intervals
        ]
        if let title = entry.title { body["title"] = title }
        if let copy_generation { body["copy_generation"] = copy_generation }
        if let notes { body["notes"] = notes }
        if let distance_m { body["distance_m"] = distance_m }
        if let avg_hr { body["avg_hr"] = avg_hr }
        if let effort { body["effort"] = effort }
        if let indoor { body["indoor"] = indoor }
        if let swim_location { body["swim_location"] = swim_location }
        if let pool_length_m { body["pool_length_m"] = pool_length_m }
        if let pool_unit { body["pool_unit"] = pool_unit }
        if let lengths { body["lengths"] = lengths }
        return body
    }
}

struct ManualSportReceipt: Decodable {
    let ok: Bool
    let activity_id: String
    let intervals_copy: String?

    /// A Worker that doesn't understand the account binding rejects this
    /// field before any write. Never send that Worker an unbound copy.
    static func unsupportedCopy(_ error: Error) -> Bool {
        guard let api = error as? APIError, api.httpStatus == 400,
              let data = api.httpBody?.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              object["error"] as? String == "invalid_fields" else { return false }
        return object["fields"] as? [String] == ["copy_generation"]
    }

    /// A failed or uncertain copy never asks the member to re-log a saved workout.
    var notice: String? {
        switch intervals_copy {
        case "unsupported": return "Saved in Très Fort. Copying to intervals.icu isn’t available yet."
        case "not_connected", "disconnected": return "Saved in Très Fort. Connect intervals.icu to copy future activities."
        case "unconfirmed": return "Saved in Très Fort. Check intervals.icu to see if the copy arrived."
        default: return nil
        }
    }
}

struct ManualSportDraft {
    static let distanceSports: Set<String> = [
        "run", "ride", "swim", "walk", "hike", "row", "elliptical", "skating",
        "downhill_ski", "cross_country_ski", "snowboard", "paddling", "surfing", "sailing"
    ]
    var kind = ""
    var title = ""
    var notes = ""
    var time = "45"
    var distance = ""
    var unit: EnduranceEntry.DistanceUnit = RunDistanceUnit.preferred() == .miles ? .mi : .km
    var heartRate = ""
    var effort: Int?
    var indoor = false
    var swimLocation = ""
    var poolLength = ""
    var lengths = ""
    var copyGeneration: Int?

    mutating func select(_ choice: String) {
        guard choice != kind else { return }
        if !kind.isEmpty && title == PendingActivity.defaultTitle(for: kind) { title = "" }
        kind = choice
        unit = choice == "swim" ? (RunDistanceUnit.preferred() == .miles ? .yd : .m)
            : (RunDistanceUnit.preferred() == .miles ? .mi : .km)
        distance = ""
        indoor = false
        swimLocation = ""
        poolLength = ""
        lengths = ""
        copyGeneration = nil
    }

    var hasDistance: Bool { Self.distanceSports.contains(kind) }
    var permitsIndoor: Bool { ["run", "ride", "walk"].contains(kind) }
    var pool: Bool { kind == "swim" && swimLocation == "pool" }
    var countLengths: Bool { pool && (!poolLength.isEmpty || !lengths.isEmpty) }
    var poolMeters: Double? { EnduranceEntry.meters(from: poolLength, unit: unit) }
    var meters: Double? {
        guard hasDistance else { return nil }
        if countLengths {
            guard let m = poolMeters, let n = Int(lengths), (1...2000).contains(n) else { return nil }
            return m * Double(n)
        }
        return EnduranceEntry.meters(from: distance, unit: unit)
    }
    var seconds: Int? {
        guard let s = EnduranceEntry.seconds(from: time), s <= 86_400 else { return nil }
        return s
    }
    var distanceError: String? {
        if countLengths {
            guard let m = poolMeters, (10...100).contains(m),
                  let n = Int(lengths), (1...2000).contains(n) else {
                return "Enter a pool length of 10–100 meters (or equivalent in yards) and 1–2,000 lengths."
            }
        } else if hasDistance && !distance.trimmingCharacters(in: .whitespaces).isEmpty {
            guard let meters, meters <= 2_000_000 else {
                return "Enter a distance from 1 meter to 2,000 km, or leave it empty."
            }
        }
        return nil
    }
    var heartRateValid: Bool { heartRate.isEmpty || (20...250).contains(Int(heartRate) ?? 0) }
    var canSave: Bool {
        PendingActivity.kinds.contains(kind) && seconds != nil && distanceError == nil && heartRateValid
            && title.utf16.count <= 200 && notes.utf16.count <= 4000
    }

    func pending(id: String, date: String, start: String, loggedAt: Int, connectedGeneration: Int?) -> PendingActivity? {
        guard canSave, let seconds else { return nil }
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let text = notes.trimmingCharacters(in: .whitespacesAndNewlines)
        let details = ManualSportDetails(
            start_time: start, duration_s: seconds, distance_m: countLengths ? nil : meters,
            avg_hr: Int(heartRate), effort: effort, indoor: permitsIndoor ? indoor : nil,
            swim_location: kind == "swim" && !swimLocation.isEmpty ? swimLocation : nil,
            pool_length_m: countLengths ? poolMeters : nil, pool_unit: countLengths ? unit.rawValue : nil,
            lengths: countLengths ? Int(lengths) : nil,
            notes: text.isEmpty ? nil : text,
            copy_generation: copyGeneration == connectedGeneration && EnduranceEntry.kinds.contains(kind)
                ? copyGeneration : nil)
        return PendingActivity(id: id, date: date, type: kind,
                               title: trimmed.isEmpty ? PendingActivity.defaultTitle(for: kind) : trimmed,
                               duration_minutes: seconds / 60, notes: nil,
                               logged_at: loggedAt, details: details)
    }
}

enum ManualSportChoices {
    static func ordered(recent: [String], planned: [String], query: String = "") -> [String] {
        var seen = Set<String>()
        let search = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return (planned + recent + PendingActivity.kinds).map { $0 == "strength" ? "lift" : $0 }
            .filter { kind in
                PendingActivity.kinds.contains(kind) && seen.insert(kind).inserted &&
                    (search.isEmpty || PendingActivity.label(for: kind).localizedStandardContains(search)
                        || (kind == "lift" && "Strength".localizedStandardContains(search)))
            }
    }

    @MainActor static func suggestions(sync: SyncModel) -> [String] {
        let today = sync.todayString
        var planned: [String] = []
        if let start = CalendarProjection.date(from: today) {
            for offset in 0..<7 {
                guard let date = CalendarProjection.calendar.date(byAdding: .day, value: offset, to: start) else { continue }
                let day = CalendarProjection.dateString(date)
                let workouts = [sync.previewWorkout(forDateString: day, today: today)].compactMap { $0 }
                    + sync.plannedExtras(on: day, today: today)
                for workout in workouts {
                    if PlannedActivity.isActivity(workout) {
                        planned.append(PlannedActivity.kind(for: workout.name))
                    } else if workout.exercises.contains(where: { $0.exercise_id == "ex_outdoor_run" }) {
                        planned.append("run")
                    }
                }
            }
        }
        let synced = sync.activities.filter { !$0.isDeleted && $0.source != "garmin" }
            .map { ($0.date, $0.start_date_local_ms ?? 0, $0.sport ?? $0.kind) }
        let logged = sync.manualActivities.filter { $0.deleted_at == nil }.map { ($0.date, $0.logged_at, $0.type) }
        let recent = (synced + logged).sorted { a, b in
            a.0 == b.0 ? a.1 > b.1 : a.0 > b.0
        }.prefix(12).map { $0.2 }
        return ordered(recent: recent, planned: planned)
    }
}
