import EventKit
import Foundation

/// Reads the phone's calendar for studio classes (classes-on-the-plan P0).
/// Reading existing events needs full access on iOS 17; Très Fort only asks
/// when the member starts the class setup, never on its own.
protocol ClassCalendarReading: AnyObject {
    var isAuthorized: Bool { get }
    /// Whether the member already answered the Calendar prompt with no.
    var isDenied: Bool { get }
    func requestAccess() async -> Bool
    func events(from start: Date, to end: Date) -> [CalendarEventSnapshot]
}

final class ClassCalendar: ClassCalendarReading {
    private let store = EKEventStore()

    var isAuthorized: Bool { EKEventStore.authorizationStatus(for: .event) == .fullAccess }

    var isDenied: Bool {
        switch EKEventStore.authorizationStatus(for: .event) {
        case .denied, .restricted, .writeOnly: return true
        default: return false
        }
    }

    func requestAccess() async -> Bool {
        if isAuthorized { return true }
        do { return try await store.requestFullAccessToEvents() } catch { return false }
    }

    func events(from windowStart: Date, to windowEnd: Date) -> [CalendarEventSnapshot] {
        guard isAuthorized else { return [] }
        let predicate = store.predicateForEvents(withStart: windowStart, end: windowEnd, calendars: nil)
        return store.events(matching: predicate).compactMap { event -> CalendarEventSnapshot? in
            guard let calendar = event.calendar, let start = event.startDate, let end = event.endDate else { return nil }
            // EventKit also returns events that only overlap the window; a
            // class belongs to the day it starts, which must be inside it.
            guard start >= windowStart, start < windowEnd else { return nil }
            // A cancelled booking some calendars keep is no class: leaving
            // it out lets the next sync take it off the plan.
            guard event.status != .canceled else { return nil }
            let identifier = event.calendarItemExternalIdentifier ?? event.eventIdentifier ?? event.calendarItemIdentifier
            return CalendarEventSnapshot(
                identifier: identifier,
                // A one-off event's occurrence date is its start, which moves
                // with it; only a repeating event needs the occurrence.
                occurrence: event.hasRecurrenceRules || event.isDetached ? event.occurrenceDate : nil,
                start: start, end: end,
                title: event.title ?? "",
                location: event.location,
                calendarID: calendar.calendarIdentifier,
                calendarTitle: calendar.title,
                isAllDay: event.isAllDay)
        }
    }
}
