import XCTest
@testable import TresFort

/// Finding studio classes in calendar events (classes-on-the-plan P0).
/// Fictional studios and classes only.
final class ClassMatchingTests: XCTestCase {
    private var calendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "America/Los_Angeles")!
        return c
    }

    private func at(_ day: Int, _ hour: Int, _ minute: Int = 0) -> Date {
        calendar.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute))!
    }

    private func event(_ title: String, day: Int = 15, hour: Int = 18, minutes: Double = 60,
                       location: String? = nil, calendarID: String = "cal-home", calendarTitle: String = "Home",
                       allDay: Bool = false, id: String? = nil) -> CalendarEventSnapshot {
        let start = at(day, hour)
        return CalendarEventSnapshot(identifier: id ?? "\(title)-\(day)", occurrence: start, start: start,
                                     end: start.addingTimeInterval(minutes * 60), title: title, location: location,
                                     calendarID: calendarID, calendarTitle: calendarTitle, isAllDay: allDay)
    }

    func testSportComesFromClassWordsAsWholeWords() {
        XCTAssertEqual(ClassMatching.sport(in: "Vinyasa Flow"), "yoga")
        XCTAssertEqual(ClassMatching.sport(in: "REFORMER Pilates 50"), "pilates")
        XCTAssertEqual(ClassMatching.sport(in: "Spin: Rhythm Ride"), "ride")
        XCTAssertEqual(ClassMatching.sport(in: "Barre"), "barre")
        XCTAssertNil(ClassMatching.sport(in: "Yinka's birthday"))
        XCTAssertNil(ClassMatching.sport(in: "Dentist"))
    }

    func testStudioAndNameComeFromTitleThenLocation() {
        let titled = event("Vinyasa Flow at Juniper Yoga", location: "123 Main St")
        XCTAssertEqual(ClassMatching.studio(of: titled), "Juniper Yoga")
        XCTAssertEqual(ClassMatching.className(of: titled), "Vinyasa Flow")
        let located = event("Reformer 50", location: "Northline Pilates, 9 Oak Ave\nPortland")
        XCTAssertEqual(ClassMatching.studio(of: located), "Northline Pilates")
        XCTAssertEqual(ClassMatching.className(of: located), "Reformer 50")
        XCTAssertNil(ClassMatching.studio(of: event("Yoga")))
    }

    func testOnlyChosenSourcesOrClassWordsMatch() {
        let events = [
            event("Vinyasa Flow at Juniper Yoga", day: 15),
            event("Flow 60", day: 16, location: "Juniper Yoga, 123 Main St"),
            event("Dentist", day: 16, hour: 9),
            event("Barre", day: 17, hour: 7),
            event("Yoga retreat", day: 18, allDay: true),
            event("Pilates marathon", day: 19, minutes: 900),
        ]
        XCTAssertEqual(ClassMatching.matches(events, sources: ClassSources(), calendar: calendar), [])

        let studio = ClassMatching.matches(events, sources: ClassSources(enabled: ["studio:juniper yoga"]),
                                           calendar: calendar)
        XCTAssertEqual(studio.map(\.title), ["Vinyasa Flow", "Flow 60"])
        // A studio whose class title names no sport takes the studio's.
        XCTAssertEqual(studio.map(\.sport), ["yoga", "yoga"])
        XCTAssertEqual(studio.first?.date, "2026-12-15")
        XCTAssertEqual(studio.first?.startTime, "18:00")
        XCTAssertEqual(studio.first?.durationMin, 60)

        let words = ClassMatching.matches(events, sources: ClassSources(classWords: true), calendar: calendar)
        XCTAssertEqual(words.map(\.title), ["Vinyasa Flow", "Barre"])

        let wholeCalendar = ClassMatching.matches(
            [event("Rhythm Ride", calendarID: "cal-rally", calendarTitle: "Rally Cycle")],
            sources: ClassSources(enabled: ["calendar:cal-rally"]), calendar: calendar)
        XCTAssertEqual(wholeCalendar.map(\.sport), ["ride"])
    }

    func testSourceKeyIsADigestThatFollowsTheOccurrence() {
        let original = event("Barre", day: 17, hour: 7, id: "booking-1")
        var moved = original
        moved.start = at(17, 9)
        moved.end = at(17, 10)
        let key = ClassMatching.sourceKey(original)
        XCTAssertEqual(key.count, 64)
        XCTAssertFalse(key.contains("booking-1"))
        XCTAssertEqual(ClassMatching.sourceKey(moved), key)
        var nextWeek = original
        nextWeek.occurrence = at(24, 7)
        XCTAssertNotEqual(ClassMatching.sourceKey(nextWeek), key)
        XCTAssertEqual(ClassMatching.matched(moved, calendar: calendar).startTime, "09:00")
    }

    func testAOneOffEventKeepsItsKeyWhenItMoves() {
        var booking = event("Reformer 50", day: 16, hour: 8, id: "booking-2")
        booking.occurrence = nil
        var moved = booking
        moved.start = at(18, 10)
        moved.end = at(18, 11)
        XCTAssertEqual(ClassMatching.sourceKey(moved), ClassMatching.sourceKey(booking))
        var other = booking
        other.identifier = "booking-3"
        XCTAssertNotEqual(ClassMatching.sourceKey(other), ClassMatching.sourceKey(booking))
    }

    func testAClassEndsByItsLengthOnADaylightSavingDay() throws {
        let json = #"{"id":"c1","source":"calendar","date":"2026-03-08","start_time":"18:00","duration_min":60,"sport":"yoga","title":"Vinyasa Flow","studio":null,"attendance":null,"deleted_at":null}"#
        let item = try JSONDecoder().decode(PlannedClass.self, from: Data(json.utf8))
        let end = try XCTUnwrap(item.end(calendar: calendar))
        let parts = calendar.dateComponents([.hour, .minute], from: end)
        XCTAssertEqual(parts.hour, 19)
        XCTAssertEqual(parts.minute, 0)
    }

    func testSavedSourcesWithoutNewerFieldsStillDecode() throws {
        let old = Data(#"{"enabled":["studio:juniper yoga"],"classWords":true}"#.utf8)
        let sources = try JSONDecoder().decode(ClassSources.self, from: old)
        XCTAssertEqual(sources, ClassSources(enabled: ["studio:juniper yoga"], classWords: true))
        XCTAssertFalse(sources.pendingClear)
    }

    func testSetupOffersStudiosThatLookLikeClasses() {
        let events = [
            event("Vinyasa Flow at Juniper Yoga", day: 15),
            event("Yin at Juniper Yoga", day: 17),
            event("Lunch at Café Rosa", day: 16, hour: 12),
            event("Yoga", day: 18, calendarID: "cal-home", calendarTitle: "Home"),
        ]
        let found = ClassMatching.candidates(events)
        XCTAssertEqual(found.map(\.id), ["studio:juniper yoga"])
        XCTAssertEqual(found.first?.count, 2)
        XCTAssertEqual(found.first?.name, "Juniper Yoga")
        XCTAssertEqual(found.first?.wholeCalendar, false)
    }

    func testAWholeCalendarIsOfferedOnlyWhenEveryEventInItIsAClass() {
        let mixed = [
            event("Yoga", day: 15, calendarID: "cal-home", calendarTitle: "Home"),
            event("Dentist", day: 16, hour: 9, calendarID: "cal-home", calendarTitle: "Home"),
        ]
        XCTAssertEqual(ClassMatching.candidates(mixed), [])
        // Turning that calendar on would add the dentist too.
        XCTAssertEqual(ClassMatching.matches(mixed, sources: ClassSources(enabled: ["calendar:cal-home"]),
                                             calendar: calendar).count, 2)

        let booking = [
            event("Reformer 50", day: 15, calendarID: "cal-book", calendarTitle: "Bookings"),
            event("Barre", day: 17, hour: 7, calendarID: "cal-book", calendarTitle: "Bookings"),
            event("Flow 60", day: 18, location: "Juniper Yoga, 123 Main St",
                  calendarID: "cal-book", calendarTitle: "Bookings"),
        ]
        let found = ClassMatching.candidates(booking)
        let whole = found.first { $0.id == "calendar:cal-book" }
        XCTAssertEqual(whole?.wholeCalendar, true)
        // The count is every event the calendar would add.
        XCTAssertEqual(whole?.count, ClassMatching.matches(
            booking, sources: ClassSources(enabled: ["calendar:cal-book"]), calendar: calendar).count)
        XCTAssertEqual(whole?.count, 3)
    }

    func testClassDatesAreGregorianWhateverTheIPhoneCalendar() throws {
        var buddhist = Calendar(identifier: .buddhist)
        buddhist.timeZone = calendar.timeZone
        let match = ClassMatching.matched(event("Barre", day: 15, hour: 7), calendar: buddhist)
        XCTAssertEqual(match.date, "2026-12-15")
        XCTAssertEqual(match.startTime, "07:00")

        let json = #"{"id":"c1","source":"calendar","date":"2026-12-15","start_time":"07:00","duration_min":60,"sport":"barre","title":"Barre","studio":null,"attendance":null,"deleted_at":null}"#
        let item = try JSONDecoder().decode(PlannedClass.self, from: Data(json.utf8))
        XCTAssertEqual(item.end(calendar: buddhist), at(15, 8))
    }

    func testABusyWindowSplitsIntoBackToBackRequestsWithinTheLimit() {
        func item(_ date: String, _ n: Int) -> MatchedClass {
            MatchedClass(sourceKey: "\(date)-\(n)", date: date, startTime: "07:00", durationMin: 60,
                         sport: "yoga", title: "Flow", studio: nil)
        }
        let classes = (0..<3).map { item("2026-12-15", $0) } + (0..<3).map { item("2026-12-31", $0) }
            + (0..<2).map { item("2027-01-02", $0) }
        let parts = ClassMatching.requests(classes, from: "2026-12-13", to: "2027-01-10", limit: 4)
        XCTAssertEqual(parts.map { $0.from }, ["2026-12-13", "2026-12-31", "2027-01-02"])
        XCTAssertEqual(parts.map { $0.to }, ["2026-12-30", "2027-01-01", "2027-01-10"])
        XCTAssertEqual(parts.map { $0.classes.count }, [3, 3, 2])
        // Every class is sent once, and the windows cover every day.
        XCTAssertEqual(parts.flatMap { $0.classes }.count, classes.count)

        let quiet = ClassMatching.requests([], from: "2026-12-13", to: "2027-01-10")
        XCTAssertEqual(quiet.count, 1)
        XCTAssertEqual(quiet.first?.from, "2026-12-13")
        XCTAssertEqual(quiet.first?.to, "2027-01-10")
        XCTAssertEqual(ClassMatching.civilDay("2027-03-01", adding: -1), "2027-02-28")
    }

    func testRequestBodyCarriesOnlyTheMatchedClass() {
        let match = ClassMatching.matched(event("Vinyasa Flow at Juniper Yoga"), calendar: calendar)
        let body = match.body
        XCTAssertEqual(Set(body.keys), ["source_key", "date", "start_time", "duration_min", "sport", "title", "studio"])
        XCTAssertEqual(body["studio"] as? String, "Juniper Yoga")
        let noStudio = ClassMatching.matched(event("Yoga"), calendar: calendar).body
        XCTAssertTrue(noStudio["studio"] is NSNull)
    }
}
