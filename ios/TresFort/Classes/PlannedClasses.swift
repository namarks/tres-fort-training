import EventKit
import Foundation

/// A studio class on the member's plan (`planned_classes`, migration 0083).
struct PlannedClass: Codable, Identifiable, Equatable {
    let id: String
    let source: String
    let date: String
    let start_time: String
    let duration_min: Int
    let sport: String
    let title: String
    let studio: String?
    let attendance: String?
    let deleted_at: Int?

    var minutes: Int? { ScheduleTimes.minutes(from: start_time) }

    /// "6:00 PM · 60 min · Juniper Yoga".
    func detail(locale: Locale = .current) -> String {
        var parts: [String] = []
        if let minutes { parts.append(ScheduleTimes.display(minutes, locale: locale)) }
        parts.append("\(duration_min) min")
        if let studio, !studio.isEmpty { parts.append(studio) }
        return parts.joined(separator: " · ")
    }

    var glyph: String { Sports.sport(id: sport)?.glyph ?? "figure.mixed.cardio" }

    /// When the class ends, on this device's clock: the local start time on
    /// its date, plus its length (so a daylight-saving change that day
    /// doesn't move it).
    func end(calendar: Calendar = .current) -> Date? {
        let parts = date.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, let minutes else { return nil }
        let start = ClassMatching.gregorian(like: calendar).date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2],
                                                       hour: minutes / 60, minute: minutes % 60))
        return start.map { $0.addingTimeInterval(TimeInterval(duration_min * 60)) }
    }
}

private struct PlannedClassList: Decodable { let classes: [PlannedClass] }

extension APIClient {
    /// Sends one window's matched calendar classes; returns the window's
    /// classes as the server keeps them.
    func syncCalendarClasses(device: String, from: String, to: String, classes: [MatchedClass],
                             jwt: String) async throws -> [PlannedClass] {
        let body: [String: Any] = ["device": device, "from": from, "to": to, "classes": classes.map(\.body)]
        let list: PlannedClassList = try await put("api/classes/calendar", body: body, jwt: jwt)
        return list.classes
    }

    func plannedClasses(from: String, to: String, jwt: String) async throws -> [PlannedClass] {
        let list: PlannedClassList = try await get("api/classes?from=\(from)&to=\(to)", jwt: jwt)
        return list.classes
    }

    func setClassAttendance(id: String, attendance: String?, jwt: String) async throws -> PlannedClass {
        try await put("api/classes/\(id)/attendance", body: ["attendance": attendance ?? NSNull()], jwt: jwt)
    }

    func removeClass(id: String, jwt: String) async throws {
        let _: ClassRemovalResponse = try await delete("api/classes/\(id)", jwt: jwt)
    }
}

private struct ClassRemovalResponse: Decodable { let ok: Bool }

/// Today's view of the member's classes, and the automatic calendar sync.
/// The member's sources stay on this device per account; only matched
/// events leave it. One owner per account (MainTabModels).
@MainActor
final class ClassesModel: ObservableObject {
    @Published private(set) var classes: [PlannedClass] = []
    @Published private(set) var sources: ClassSources
    @Published private(set) var isSyncing = false
    @Published var errorMessage: String?

    let calendar: ClassCalendarReading
    private let accountID: String?
    private let jwt: () -> String?
    private let onUnauthorized: (String) -> Void
    private let api: APIClient
    private let defaults: UserDefaults
    private let now: () -> Date
    /// The calendar-change observer. Its block holds the model weakly, so a
    /// retired account's model simply stops answering.
    private var changeObserver: NSObjectProtocol?
    private var syncAgain = false
    private var forceAgain = false
    /// Went/Missed answers and removals the server confirmed while a sync
    /// was out: its answer may have been read before them, so they win
    /// over it until the sync loop ends.
    private var markedDuringSync: [String: PlannedClass] = [:]
    private var removedDuringSync: Set<String> = []

    static func sourcesKey(userID: String) -> String { "classes.sources.\(userID)" }
    static func deviceKey(userID: String) -> String { "classes.device.\(userID)" }

    /// This install's id for the account: the server removes only the
    /// classes this phone sent, so another phone's classes stay.
    private var deviceID: String? {
        guard let accountID else { return nil }
        let key = Self.deviceKey(userID: accountID)
        if let saved = defaults.string(forKey: key) { return saved }
        let id = UUID().uuidString.lowercased()
        defaults.set(id, forKey: key)
        return id
    }

    init(accountID: String?, jwt: @escaping () -> String?,
         onUnauthorized: @escaping (String) -> Void = { _ in },
         calendar: ClassCalendarReading = ClassCalendar(),
         api: APIClient = APIClient(), defaults: UserDefaults = .standard,
         now: @escaping () -> Date = Date.init) {
        self.accountID = accountID
        self.jwt = jwt
        self.onUnauthorized = onUnauthorized
        self.calendar = calendar
        self.api = api
        self.defaults = defaults
        self.now = now
        if let accountID, let data = defaults.data(forKey: Self.sourcesKey(userID: accountID)),
           let saved = try? JSONDecoder().decode(ClassSources.self, from: data) {
            sources = saved
        } else {
            sources = ClassSources()
        }
        // A booking app or mail that adds, moves or cancels a class changes
        // the calendar; follow it while the app runs.
        #if !APP_STORE_BUILD
        changeObserver = NotificationCenter.default.addObserver(
            forName: .EKEventStoreChanged, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in await self?.sync() }
            }
        #endif
    }

    /// Whether the member finished the class setup.
    var isSetUp: Bool { !sources.isEmpty }

    private var window: (start: Date, end: Date, from: String, to: String) {
        let cal = Calendar.current
        let today = cal.startOfDay(for: now())
        let start = cal.date(byAdding: .day, value: -ClassMatching.daysBack, to: today) ?? today
        let last = cal.date(byAdding: .day, value: ClassMatching.daysAhead, to: today) ?? today
        let end = cal.date(byAdding: .day, value: 1, to: last) ?? last
        return (start, end, CalendarProjection.dateString(start), CalendarProjection.dateString(last))
    }

    /// The sources setup offers, from the coming weeks' events.
    func candidates() -> [ClassMatching.Candidate] {
        let w = window
        return ClassMatching.candidates(calendar.events(from: w.start, to: w.end))
    }

    /// Classes the chosen sources would add, for the setup's preview.
    func preview(_ chosen: ClassSources) -> [MatchedClass] {
        let w = window
        return ClassMatching.matches(calendar.events(from: w.start, to: w.end), sources: chosen)
    }

    /// Saves the member's sources and syncs at once. Turning every source
    /// off removes the window's calendar classes on the next sync.
    func save(_ chosen: ClassSources) async {
        var next = chosen
        // Turning every source off clears this phone's classes, retried by
        // every sync until the server confirms it.
        next.pendingClear = chosen.isEmpty && (isSetUp || sources.pendingClear)
        persist(next)
        await sync(force: true)
    }

    private func persist(_ next: ClassSources) {
        sources = next
        guard let accountID, let data = try? JSONEncoder().encode(next) else { return }
        defaults.set(data, forKey: Self.sourcesKey(userID: accountID))
    }

    /// Reads the calendar window and sends its classes. Without Calendar
    /// access or setup it only refreshes what the server keeps.
    func sync(force: Bool = false) async {
        // A sync asked for while one runs (a saved setup, a calendar change)
        // runs once more after it, with the newest sources.
        guard !isSyncing else { syncAgain = true; forceAgain = forceAgain || force; return }
        isSyncing = true
        await runSync(force: force)
        while syncAgain {
            let again = forceAgain
            syncAgain = false
            forceAgain = false
            await runSync(force: again)
        }
        isSyncing = false
        markedDuringSync = [:]
        removedDuringSync = []
    }

    /// Takes a sync's answer, keeping edits confirmed since it was sent.
    private func apply(_ fetched: [PlannedClass]) {
        classes = fetched
            .filter { !removedDuringSync.contains($0.id) }
            .map { markedDuringSync[$0.id] ?? $0 }
    }

    private func runSync(force: Bool) async {
        guard let token = jwt(), let device = deviceID else { return }
        let w = window
        do {
            if sources.pendingClear {
                // No calendar needed: an empty window removes this phone's classes.
                apply(try await api.syncCalendarClasses(device: device, from: w.from, to: w.to, classes: [],
                                                        jwt: token))
                var cleared = sources
                cleared.pendingClear = false
                persist(cleared)
            } else if calendar.isAuthorized, isSetUp || force {
                let matched = ClassMatching.matches(calendar.events(from: w.start, to: w.end), sources: sources)
                // A busy calendar goes in several back-to-back windows,
                // each within the server's limit.
                let parts = ClassMatching.requests(matched, from: w.from, to: w.to)
                var fetched: [PlannedClass] = []
                for part in parts {
                    fetched = try await api.syncCalendarClasses(device: device, from: part.from, to: part.to,
                                                                classes: part.classes, jwt: token)
                }
                // After several windows, read the whole window once, so a
                // class a later window moved isn't shown twice.
                if parts.count > 1 {
                    fetched = try await api.plannedClasses(from: w.from, to: w.to, jwt: token)
                }
                apply(fetched)
            } else {
                apply(try await api.plannedClasses(from: w.from, to: w.to, jwt: token))
            }
            errorMessage = nil
        } catch APIError.http(401, _) {
            onUnauthorized(token)
        } catch {
            errorMessage = "Your classes couldn’t be updated."
        }
    }

    /// "went", "missed", or nil to clear.
    func mark(_ item: PlannedClass, attendance: String?) async {
        guard let token = jwt() else { return }
        do {
            let updated = try await api.setClassAttendance(id: item.id, attendance: attendance, jwt: token)
            classes = classes.map { $0.id == updated.id ? updated : $0 }
            if isSyncing { markedDuringSync[updated.id] = updated }
            errorMessage = nil
        } catch APIError.http(401, _) {
            onUnauthorized(token)
        } catch {
            errorMessage = "That class couldn’t be updated."
        }
    }

    /// Takes one class off the plan for good; the calendar keeps its event.
    func remove(_ item: PlannedClass) async {
        guard let token = jwt() else { return }
        do {
            try await api.removeClass(id: item.id, jwt: token)
            classes.removeAll { $0.id == item.id }
            if isSyncing { removedDuringSync.insert(item.id) }
            errorMessage = nil
        } catch APIError.http(404, _) {
            classes.removeAll { $0.id == item.id }
            if isSyncing { removedDuringSync.insert(item.id) }
        } catch APIError.http(401, _) {
            onUnauthorized(token)
        } catch {
            errorMessage = "That class couldn’t be removed."
        }
    }

    func classes(on date: String) -> [PlannedClass] {
        classes.filter { $0.date == date && $0.deleted_at == nil }
            .sorted { ($0.start_time, $0.id) < ($1.start_time, $1.id) }
    }

    /// Classes that ended in the last two days and still wait on Went or
    /// Missed.
    func awaitingAnswer() -> [PlannedClass] {
        let current = now()
        let today = CalendarProjection.dateString(current)
        return classes.filter { item in
            guard item.deleted_at == nil, item.attendance == nil, item.date <= today,
                  let end = item.end() else { return false }
            return end <= current
        }
        .sorted { ($0.date, $0.start_time) < ($1.date, $1.start_time) }
    }

    /// The next week's classes after today.
    func comingUp(days: Int = 7) -> [PlannedClass] {
        let cal = Calendar.current
        let today = cal.startOfDay(for: now())
        let first = CalendarProjection.dateString(cal.date(byAdding: .day, value: 1, to: today) ?? today)
        let last = CalendarProjection.dateString(cal.date(byAdding: .day, value: days, to: today) ?? today)
        return classes.filter { $0.deleted_at == nil && $0.date >= first && $0.date <= last }
            .sorted { ($0.date, $0.start_time) < ($1.date, $1.start_time) }
    }
}
