import XCTest

/// Asset capture through real screens and controls, using only the isolated
/// simulator transport. Images remain drafts until checked against the final
/// selected candidate. This test does not upload anything to App Store Connect.
/// The 1.2 order the owner approved on 2026-12-13
/// (docs/plans/app-store-submission): 01 Today with a lift, a run and a ride,
/// 02 the run recorder on iPhone, 03 the lifting runner, 04 the Plan
/// tab, 05 a recorded run's map and charts, 06 the group feed, and 07 iPad
/// Station on iPad only. `AppStoreListingFixtureData` holds the fictional data.
final class AppStoreScreenshotTests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
    }

    override func tearDownWithError() throws {
        XCUIDevice.shared.orientation = .portrait
        if (testRun?.failureCount ?? 0) > 0 { print(XCUIApplication().debugDescription) }
    }

    private func launch() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["TRESFORT_UI_FIXTURE"] = "app-store"
        app.launchEnvironment["TRESFORT_UI_STORE_LISTING"] = "1"
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US",
                               "-restAudioCuesEnabled", "NO"]
        app.launch()
        XCTAssertTrue(app.navigationBars["Today"].waitForExistence(timeout: UITestWait.screen))
        XCTAssertTrue(app.buttons["today.startWorkout"].waitForExistence(timeout: UITestWait.screen))
        XCTAssertFalse(app.staticTexts["fixture.scenario"].exists)
        if UIDevice.current.userInterfaceIdiom == .phone {
            XCTAssertTrue(app.tabBars.buttons["Today"].exists)
            XCTAssertTrue(app.buttons["today.moreWaysToTrain"].exists,
                          "Freestyle, activity logging and partner training stay one tap away")
            XCTAssertFalse(app.buttons["today.partner"].exists,
                           "Train together is not a persistent row without a saved partner lane")
        } else {
            XCTAssertTrue(app.buttons["today.station"].exists)
        }
        return app
    }

    private func capture(_ name: String) {
        // A freshly created iOS 26 simulator can announce Apple Intelligence.
        // Wait for that transient banner to disappear. Swiping its text can
        // open Settings, so capture must also require the app in foreground.
        let banner = XCUIApplication(bundleIdentifier: "com.apple.springboard")
            .staticTexts["Ready for Apple Intelligence"]
        if banner.exists {
            let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: banner)
            XCTAssertEqual(XCTWaiter.wait(for: [gone], timeout: 15), .completed)
        }
        XCTAssertEqual(XCUIApplication().state, .runningForeground)
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = "app-store-\(name)"
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// Any element whose label contains `text`, in any case: Today and the
    /// feed combine a row's words into one element, and the group title is
    /// shown in capitals.
    private func labeled(_ text: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", text)).firstMatch
    }

    /// The iPhone's tab bar, or the iPad's tab bar at the top of the screen.
    private func openTab(_ name: String, in app: XCUIApplication) {
        let tab = app.tabBars.buttons[name]
        tap(tab.waitForExistence(timeout: 2) ? tab : app.buttons[name].firstMatch, in: app)
    }

    /// Map tiles load on their own after the map appears; give them time
    /// before the capture.
    private func settle(seconds: TimeInterval) {
        let never = XCTestExpectation(description: "settle")
        _ = XCTWaiter.wait(for: [never], timeout: seconds)
    }

    private func tap(_ element: XCUIElement, in app: XCUIApplication) {
        XCTAssertTrue(element.waitForExistence(timeout: UITestWait.screen))
        for _ in 0..<5 where !element.isHittable { app.swipeUp() }
        XCTAssertTrue(element.isHittable)
        element.tap()
    }

    func testSavedPartnerSetupCanBeCancelled() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom != .phone, "Partner lane recovery belongs to its iPhone")
        let app = XCUIApplication()
        app.launchEnvironment["TRESFORT_UI_FIXTURE"] = "app-store"
        app.launchEnvironment["TRESFORT_UI_PARTNER_READY"] = "1"
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let recovery = app.buttons["today.partner"]
        XCTAssertTrue(recovery.waitForExistence(timeout: UITestWait.screen))
        XCTAssertEqual(recovery.label, "Partner workout setup")
        let start = app.buttons["today.startWorkout"]
        XCTAssertTrue(start.waitForExistence(timeout: UITestWait.screen))
        XCTAssertFalse(start.isEnabled, "A saved ready lane reserves ordinary Today until closed")
        recovery.tap()
        let cancel = app.buttons["Cancel empty start"]
        XCTAssertTrue(cancel.waitForExistence(timeout: UITestWait.screen))
        cancel.tap()
        let released = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "exists == true AND enabled == true"), object: start)
        XCTAssertEqual(XCTWaiter.wait(for: [released], timeout: UITestWait.screen), .completed)
        let rowGone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: recovery)
        XCTAssertEqual(XCTWaiter.wait(for: [rowGone], timeout: UITestWait.screen), .completed,
                       "A closed lane leaves no partner row on Today")
        // The public candidate includes manual partner training from the menu.
        app.buttons["today.moreWaysToTrain"].tap()
        XCTAssertTrue(app.buttons["today.trainTogether"].waitForExistence(timeout: UITestWait.screen))
    }

    func testCaptureIntervalOnIPhone() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom != .phone, "Recording requires iPhone")
        let app = XCUIApplication()
        app.launchEnvironment["TRESFORT_UI_FIXTURE"] = "app-store"
        app.launchEnvironment["TRESFORT_UI_STORE_LISTING"] = "1"
        app.launchEnvironment["TRESFORT_UI_STORE_INTERVAL"] = "1"
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        // The countdown and its caption form one accessibility element.
        XCTAssertTrue(labeled("LEFT OF 3:00", in: app).waitForExistence(timeout: UITestWait.screen))
        XCTAssertTrue(labeled("Rep 3 of 5", in: app).waitForExistence(timeout: UITestWait.screen))
        XCTAssertTrue(app.buttons["runRecorder.skipStep"].isHittable)
        capture("02-recorder")
    }

    func testCaptureManualStationOnIPad() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom != .pad, "Native iPad screenshot")
        #if APP_STORE_BUILD
        let app = launch()
        tap(app.buttons["today.station"], in: app)
        XCTAssertTrue(app.staticTexts["station.manualSetup"].waitForExistence(timeout: UITestWait.screen))
        XCTAssertTrue(app.buttons["station.done"].isHittable)
        XCTAssertFalse(app.buttons["station.enableCamera"].exists)
        XCTAssertFalse(app.buttons["station.recordTest"].exists)
        capture("07-station")
        #else
        throw XCTSkip("Public manual Station is captured with APP_STORE_BUILD=1")
        #endif
    }

    /// Profile and Shared activity share a centered sheet on iPad. The
    /// usual scroll helper drags at the screen's edge, outside that sheet.
    private func revealInProfileSheet(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<8 where !element.exists || !element.isHittable {
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.65))
            let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
            start.press(forDuration: 0.1, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.3)
        }
    }

    func testCaptureTodayPlanActivityAndGroup() {
        let app = launch()
        // One day, three sports: the lift leads, the run and ride follow.
        XCTAssertTrue(labeled("Strength A", in: app).waitForExistence(timeout: UITestWait.screen))
        XCTAssertTrue(labeled("Interval run", in: app).waitForExistence(timeout: UITestWait.screen))
        XCTAssertTrue(labeled("60 min ride", in: app).waitForExistence(timeout: UITestWait.screen))
        capture("01-today")

        openTab("Plan", in: app)
        XCTAssertTrue(app.navigationBars["Plan"].waitForExistence(timeout: UITestWait.screen))
        XCTAssertTrue(labeled("Interval run", in: app).waitForExistence(timeout: UITestWait.screen))
        capture("04-plan")

        openTab("Activity", in: app)
        let run = app.buttons["activity.recent.activity:\(listingRunID)"]
        tap(run, in: app)
        let map = app.descendants(matching: .any)["activity.routeMap"]
        XCTAssertTrue(map.waitForExistence(timeout: UITestWait.screen))
        XCTAssertTrue(app.descendants(matching: .any)["activity.charts"].waitForExistence(timeout: UITestWait.screen))
        settle(seconds: 4)
        capture("05-activity")

        // The existing feed is reached from Profile. The Buddies root
        // is a separate private check-in and shows no feed data.
        openTab("Buddies", in: app)
        tap(app.buttons["profile.open"].firstMatch, in: app)
        let shared = app.buttons["profile.sharedActivity"]
        XCTAssertTrue(app.navigationBars["Profile"].waitForExistence(timeout: UITestWait.screen))
        if UIDevice.current.userInterfaceIdiom == .pad {
            revealInProfileSheet(shared, in: app)
        } else {
            XCTAssertTrue(app.scroll(toReveal: shared))
        }
        shared.tapWhenReady()
        XCTAssertTrue(labeled("Morning Crew", in: app).waitForExistence(timeout: UITestWait.screen))
        let ride = labeled("Hill repeats", in: app)
        if UIDevice.current.userInterfaceIdiom == .pad {
            // The lazy feed begins below the member rows in the shorter sheet.
            revealInProfileSheet(ride, in: app)
            XCTAssertTrue(ride.waitUntilTappable(), "Show the ride in the iPad capture")
        } else {
            XCTAssertTrue(ride.waitForExistence(timeout: UITestWait.screen))
        }
        capture("06-group")
    }

    /// `AppStoreListingFixtureData.recordedRunID`, which the UI test target
    /// can't import.
    private let listingRunID = "listing-recorded-run"

    func testCaptureRunnerAndFeedback() {
        let app = launch()
        tap(app.buttons["today.startWorkout"], in: app)
        let log = app.buttons["LOG SET 1"]
        XCTAssertTrue(log.waitForExistence(timeout: UITestWait.screen))
        XCTAssertTrue(log.isHittable, "Logging must be available without scrolling")
        XCTAssertFalse(app.tabBars.firstMatch.exists)
        XCTAssertTrue(app.frame.contains(log.frame))
        capture("03-runner")
        tap(app.buttons["today.workoutActions"], in: app)
        tap(app.buttons["Finish workout"], in: app)
        // Finishing early lands on the same finish screen as the last set.
        XCTAssertTrue(app.buttons["FINISH"].waitForExistence(timeout: UITestWait.screen))
        XCTAssertTrue(app.buttons["FINISH"].isHittable)
        XCTAssertFalse(app.textViews["feedback.note"].exists)
        capture("review-finish-summary")
        tap(app.buttons["feedback.open"], in: app)
        // The feedback Form's note editor is lazy and appears only after
        // scrolling the foreground Form, not the finish screen beneath it.
        let toolbar = app.navigationBars["Feedback"]
        XCTAssertTrue(toolbar.waitForExistence(timeout: UITestWait.screen))
        XCTAssertEqual(app.collectionViews.count, 1)
        let form = app.collectionViews.firstMatch
        UITestScrolling.reveal(app.textViews["feedback.note"], in: app,
                               maxAttempts: 6, surface: form)
        XCTAssertTrue(app.textViews["feedback.note"].waitForExistence(timeout: UITestWait.screen))
        tap(app.textViews["feedback.note"], in: app)
        app.textViews["feedback.note"].typeText("Steady reps today. Keep this weight next time.")
        if app.buttons["Done"].isHittable { app.buttons["Done"].tap() }
        XCTAssertEqual(app.textViews["feedback.note"].value as? String,
                       "Steady reps today. Keep this weight next time.")
        // The keyboard can leave the Form scrolled beneath its toolbar. Restore
        // the privacy note before capturing, without scrolling the screen
        // underneath the sheet or the note's TextEditor.
        let privacy = app.staticTexts["Optional. Saved feedback is shared with your coach and kept out of group feeds."]
        XCTAssertTrue(privacy.waitForExistence(timeout: UITestWait.screen))
        XCTAssertTrue(form.exists)
        for _ in 0..<4 {
            let top = max(form.frame.minY, toolbar.frame.maxY) + 12
            if privacy.isHittable && privacy.frame.minY >= top { break }
            let bottom = form.frame.maxY - 12
            let height = bottom - top
            guard height > 80 else { break }
            let distance = min(height * 0.3, max(32, top - privacy.frame.minY))
            let origin = app.coordinate(withNormalizedOffset: .zero)
            let start = origin.withOffset(CGVector(dx: form.frame.minX + 12, dy: top + 24))
            let end = origin.withOffset(CGVector(dx: form.frame.minX + 12, dy: top + 24 + distance))
            start.press(forDuration: 0.1, thenDragTo: end,
                        withVelocity: .slow, thenHoldForDuration: 0.5)
        }
        XCTAssertTrue(privacy.isHittable)
        XCTAssertGreaterThanOrEqual(privacy.frame.minY, toolbar.frame.maxY + 8)
        capture("review-feedback")
    }
}
