import CryptoKit
import Foundation

/// One calendar event as the class matcher sees it. Built from EventKit by
/// `ClassCalendar`; plain values so the rules stay pure and testable.
struct CalendarEventSnapshot: Equatable {
    /// The event's identifier (EventKit's external identifier when it has
    /// one, so the same booking reads the same on every device).
    var identifier: String
    /// For a repeating event, when this occurrence was first scheduled: a
    /// moved occurrence keeps it, so the class keeps its identity. Nil for a
    /// one-off event, whose identifier alone names it, so moving it keeps
    /// its identity too.
    var occurrence: Date?
    var start: Date
    var end: Date
    var title: String
    var location: String?
    var calendarID: String
    var calendarTitle: String
    var isAllDay: Bool
}

/// A class found in the calendar, ready for `PUT /api/classes/calendar`.
struct MatchedClass: Equatable {
    var sourceKey: String
    var date: String
    var startTime: String
    var durationMin: Int
    var sport: String
    var title: String
    var studio: String?

    var body: [String: Any] {
        var b: [String: Any] = [
            "source_key": sourceKey, "date": date, "start_time": startTime,
            "duration_min": durationMin, "sport": sport, "title": title,
        ]
        b["studio"] = studio ?? NSNull()
        return b
    }
}

/// Where classes come from, as the member chose at setup: a studio found in
/// event titles or locations, or a whole calendar (a booking app's own).
/// Kept on this device per account; matching runs on the phone.
struct ClassSources: Codable, Equatable {
    /// Source ids the member turned on: "studio:<name>" or "calendar:<id>".
    var enabled: Set<String> = []
    /// Also add any event whose title is a class word (yoga, pilates…).
    var classWords = false
    /// The member turned every source off and the server hasn't yet removed
    /// this phone's classes; each sync retries until it does.
    var pendingClear = false

    var isEmpty: Bool { enabled.isEmpty && !classWords }

    init(enabled: Set<String> = [], classWords: Bool = false, pendingClear: Bool = false) {
        self.enabled = enabled
        self.classWords = classWords
        self.pendingClear = pendingClear
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        enabled = try c.decodeIfPresent(Set<String>.self, forKey: .enabled) ?? []
        classWords = try c.decodeIfPresent(Bool.self, forKey: .classWords) ?? false
        pendingClear = try c.decodeIfPresent(Bool.self, forKey: .pendingClear) ?? false
    }
}

/// The pure rules for finding studio classes in calendar events
/// (classes-on-the-plan P0). Only matched events ever leave the phone.
enum ClassMatching {
    /// Words that name a class, and the sport each means (`src/sports.ts`).
    /// Matched as whole words, case and accents ignored.
    static let classWords: [(word: String, sport: String)] = [
        ("yoga", "yoga"), ("vinyasa", "yoga"), ("hatha", "yoga"), ("ashtanga", "yoga"),
        ("yin", "yoga"), ("bikram", "yoga"), ("kundalini", "yoga"),
        ("pilates", "pilates"), ("reformer", "pilates"), ("lagree", "pilates"),
        ("barre", "barre"),
        ("spin", "ride"), ("spinning", "ride"), ("cycle", "ride"), ("cycling", "ride"),
        ("hiit", "hiit"), ("bootcamp", "hiit"),
        ("boxing", "boxing"), ("kickboxing", "boxing"),
        ("zumba", "dance"), ("dance", "dance"),
        ("stretch", "flexibility"), ("mobility", "flexibility"),
    ]

    /// How far ahead the phone reads, and how far back (yesterday's class
    /// can still be marked went or missed).
    static let daysAhead = 56
    static let daysBack = 2

    private static func words(_ text: String) -> [String] {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_US_POSIX"))
            .split { !$0.isLetter }
            .map(String.init)
    }

    /// The sport a title (or studio name) names, or nil.
    static func sport(in text: String) -> String? {
        let found = Set(words(text))
        return classWords.first { found.contains($0.word) }?.sport
    }

    /// The studio an event names: the part after " at " or " @ " in its
    /// title, else its location's first line before a comma.
    static func studio(of event: CalendarEventSnapshot) -> String? {
        for marker in [" @ ", " at "] {
            if let range = event.title.range(of: marker, options: [.caseInsensitive, .backwards]) {
                let after = clean(String(event.title[range.upperBound...]))
                if let after { return after }
            }
        }
        if let location = event.location {
            let first = location.split(whereSeparator: { $0 == "\n" || $0 == "," }).first.map(String.init)
            if let first, let studio = clean(first) { return studio }
        }
        return nil
    }

    /// The class's name: the title before " at " or " @ " when that names
    /// the studio.
    static func className(of event: CalendarEventSnapshot) -> String {
        for marker in [" @ ", " at "] {
            if let range = event.title.range(of: marker, options: [.caseInsensitive, .backwards]),
               let before = clean(String(event.title[..<range.lowerBound])) {
                return before
            }
        }
        return clean(event.title) ?? "Class"
    }

    private static func clean(_ text: String, max: Int = 120) -> String? {
        let collapsed = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard !collapsed.isEmpty else { return nil }
        return String(collapsed.prefix(max))
    }

    /// The source ids an event belongs to.
    static func sourceIDs(of event: CalendarEventSnapshot) -> [String] {
        var ids = ["calendar:" + event.calendarID]
        if let studio = studio(of: event) { ids.append("studio:" + studio.lowercased()) }
        return ids
    }

    /// Whether an event can be a class at all: timed, 5 to 600 minutes.
    static func isClassShaped(_ event: CalendarEventSnapshot) -> Bool {
        guard !event.isAllDay else { return false }
        let minutes = event.end.timeIntervalSince(event.start) / 60
        return minutes >= 5 && minutes <= 600
    }

    /// The events a member's sources pick up, as classes.
    static func matches(_ events: [CalendarEventSnapshot], sources: ClassSources,
                        calendar: Calendar = .current) -> [MatchedClass] {
        guard !sources.isEmpty else { return [] }
        var seen: Set<String> = []
        return events.compactMap { event -> MatchedClass? in
            guard isClassShaped(event) else { return nil }
            let fromSource = sourceIDs(of: event).contains { sources.enabled.contains($0) }
            let fromWord = sources.classWords && sport(in: event.title) != nil
            guard fromSource || fromWord else { return nil }
            let match = matched(event, calendar: calendar)
            guard seen.insert(match.sourceKey).inserted else { return nil }
            return match
        }
        .sorted { ($0.date, $0.startTime, $0.sourceKey) < ($1.date, $1.startTime, $1.sourceKey) }
    }

    /// A Gregorian calendar in `calendar`'s time zone: class dates are
    /// civil `YYYY-MM-DD` dates like the rest of the API, whatever calendar
    /// the iPhone is set to (Buddhist, Japanese…).
    static func gregorian(like calendar: Calendar) -> Calendar {
        var g = Calendar(identifier: .gregorian)
        g.timeZone = calendar.timeZone
        return g
    }

    static func matched(_ event: CalendarEventSnapshot, calendar: Calendar = .current) -> MatchedClass {
        let studio = studio(of: event)
        let parts = gregorian(like: calendar).dateComponents([.year, .month, .day, .hour, .minute], from: event.start)
        let date = String(format: "%04ld-%02ld-%02ld", parts.year ?? 1970, parts.month ?? 1, parts.day ?? 1)
        let time = String(format: "%02ld:%02ld", parts.hour ?? 0, parts.minute ?? 0)
        let minutes = Int((event.end.timeIntervalSince(event.start) / 60).rounded())
        return MatchedClass(
            sourceKey: sourceKey(event),
            date: date, startTime: time,
            durationMin: min(600, max(5, minutes)),
            sport: sport(in: event.title) ?? studio.flatMap(sport(in:)) ?? sport(in: event.calendarTitle) ?? "other",
            title: className(of: event),
            studio: studio)
    }

    /// Most classes one sync request may carry (the server's limit).
    static let classesPerRequest = 300

    /// Splits a window's classes into back-to-back windows of whole days
    /// that each fit one request, together covering from...to, so a busy
    /// calendar still reconciles every day without leaving any class out.
    static func requests(_ classes: [MatchedClass], from: String, to: String,
                         limit: Int = ClassMatching.classesPerRequest) -> [(from: String, to: String, classes: [MatchedClass])] {
        let byDate = Dictionary(grouping: classes, by: \.date)
        var parts: [(from: String, to: String, classes: [MatchedClass])] = []
        var start = from
        var current: [MatchedClass] = []
        for date in byDate.keys.sorted() {
            let day = byDate[date] ?? []
            if !current.isEmpty, current.count + day.count > limit, let before = civilDay(date, adding: -1) {
                parts.append((from: start, to: before, classes: current))
                start = date
                current = []
            }
            current += day
        }
        parts.append((from: start, to: to, classes: current))
        return parts
    }

    /// A civil YYYY-MM-DD date moved by whole days, with no time zone.
    static func civilDay(_ date: String, adding days: Int) -> String? {
        let parts = date.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(identifier: "UTC")!
        guard let day = utc.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])),
              let moved = utc.date(byAdding: .day, value: days, to: day) else { return nil }
        let c = utc.dateComponents([.year, .month, .day], from: moved)
        return String(format: "%04ld-%02ld-%02ld", c.year ?? 1970, c.month ?? 1, c.day ?? 1)
    }

    /// A digest of the event (and, for a repeating one, the occurrence): the
    /// server keys a class on it, and the event's own identifier never
    /// leaves the phone.
    static func sourceKey(_ event: CalendarEventSnapshot) -> String {
        let name = event.occurrence.map { "\(event.identifier)|\(Int($0.timeIntervalSince1970.rounded()))" }
            ?? event.identifier
        let digest = SHA256.hash(data: Data(name.utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    /// What setup offers: each source that holds a class-shaped event, with
    /// how many events it would add and one example, studios that name a
    /// class first. A whole calendar is offered only when every timed event
    /// in it names a class (a booking app's own calendar), and its count is
    /// every event it would add, so turning it on never quietly adds the
    /// rest of a personal calendar. A class word in a mixed calendar is left
    /// to "Other class words".
    struct Candidate: Identifiable, Equatable {
        var id: String
        var name: String
        var count: Int
        var example: String
        var looksLikeClasses: Bool
        var wholeCalendar = false
    }

    static func candidates(_ events: [CalendarEventSnapshot]) -> [Candidate] {
        var byID: [String: Candidate] = [:]
        for event in events where isClassShaped(event) {
            let studio = studio(of: event)
            let named = sport(in: event.title) != nil || studio.flatMap(sport(in:)) != nil
            if let studio {
                let id = "studio:" + studio.lowercased()
                var c = byID[id] ?? Candidate(id: id, name: studio, count: 0, example: className(of: event),
                                              looksLikeClasses: false)
                c.count += 1
                c.looksLikeClasses = c.looksLikeClasses || named
                byID[id] = c
            }
            // Every timed event counts toward its calendar, since turning the
            // calendar on would add each one.
            let id = "calendar:" + event.calendarID
            var c = byID[id] ?? Candidate(id: id, name: event.calendarTitle, count: 0,
                                          example: className(of: event), looksLikeClasses: true,
                                          wholeCalendar: true)
            c.count += 1
            c.looksLikeClasses = c.looksLikeClasses && named
            byID[id] = c
        }
        return byID.values
            .filter(\.looksLikeClasses)
            .sorted { ($0.count, $1.name) > ($1.count, $0.name) }
    }
}
