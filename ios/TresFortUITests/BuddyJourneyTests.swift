import XCTest

final class BuddyJourneyTests: XCTestCase {
    private let pair = "00000000-0000-4000-8000-000000000001"
    private let nudge = "00000000-0000-4000-8000-000000000002"

    private func launch(_ scenario: String, permission: String, notificationReply: Bool = false,
                        inbox: Bool = false, largeText: Bool = false, link: String? = nil) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["TRESFORT_UI_FIXTURE"] = scenario
        app.launchEnvironment["TRESFORT_UI_REMINDER_PERMISSION"] = permission
        if notificationReply { app.launchEnvironment["TRESFORT_UI_BUDDY_REPLY"] = "1" }
        if inbox { app.launchEnvironment["TRESFORT_UI_BUDDY_INBOX"] = "1" }
        if largeText { app.launchEnvironment["TRESFORT_UI_LARGE_TEXT"] = "1" }
        if let link { app.launchEnvironment["TRESFORT_UI_BUDDY_LINK"] = link }
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        XCTAssertTrue(app.staticTexts["fixture.scenario"].waitForExistence(timeout: UITestWait.screen))
        return app
    }

    private func reveal(_ element: XCUIElement, in app: XCUIApplication) {
        _ = element.waitForExistence(timeout: UITestWait.screen)
        for _ in 0..<5 {
            if element.exists && element.isHittable && element.isEnabled { return }
            app.swipeUp()
        }
        XCTFail("Could not reach \(element)\n\(app.debugDescription)")
    }

    private func assertSharingSummary(in app: XCUIApplication) {
        let summary = app.staticTexts.matching(NSPredicate(
            format: "label CONTAINS %@ AND label CONTAINS %@",
            "Apple Health and Health Connect", "weights and load stay private"
        )).firstMatch
        XCTAssertTrue(summary.waitForExistence(timeout: UITestWait.screen))
        XCTAssertTrue(summary.isHittable)
    }

    private func capture(_ name: String) {
        let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        image.name = name
        image.lifetime = .keepAlways
        add(image)
    }

    func testAcceptAndEncourageEvenWithNotificationsDenied() {
        let app = launch("buddy-support", permission: "denied")
        // The request waits on the tab even with notifications off.
        let tab = app.tabBars.buttons["Buddies"]
        let waiting = NSPredicate(format: "value == '1 waiting'")
        expectation(for: waiting, evaluatedWith: tab)
        waitForExpectations(timeout: UITestWait.screen)
        capture("buddy-tab-badge")
        tab.tap()
        let review = app.buttons["buddies.review.\(pair)"]
        reveal(review, in: app)
        XCTAssertFalse(app.buttons["buddies.nudge.\(pair).0"].exists)
        capture("buddy-request")
        review.tap()
        assertSharingSummary(in: app)
        let accept = app.buttons["buddies.confirm"]
        reveal(accept, in: app)
        capture("buddy-review")
        accept.tap()
        let send = app.buttons["buddies.nudge.\(pair).0"]
        reveal(send, in: app)
        capture("buddy-support")
        send.tap()
        XCTAssertTrue(app.buttons["Sent 1 of 3 today · Send another"].waitForExistence(timeout: UITestWait.screen))
        // Answering the ask clears the badge.
        expectation(for: NSCompoundPredicate(notPredicateWithSubpredicate: waiting), evaluatedWith: tab)
        waitForExpectations(timeout: UITestWait.screen)
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "buddies.person.\(pair)").count, 1)
        reveal(app.descendants(matching: .any)["buddy.notifications.settings"].firstMatch, in: app)
        capture("buddy-settings")
    }

    func testPrivateCodeInvitationPreviewAndCancellation() {
        let app = launch("buddy-invite", permission: "granted")
        app.tabBars.buttons["Buddies"].tap()
        XCTAssertFalse(app.tabBars.buttons["Group"].exists)
        let invite = app.buttons["buddies.invite"]
        reveal(invite, in: app)
        capture("buddy-empty")
        invite.tap()
        let create = app.buttons["buddies.createCode"]
        reveal(create, in: app)
        create.tap()
        let revoke = app.buttons["buddies.revokeCode"]
        XCTAssertTrue(app.buttons["buddies.shareInvite"].waitForExistence(timeout: UITestWait.screen))
        reveal(revoke, in: app)
        capture("buddy-code")
        revoke.tap()
        XCTAssertTrue(create.waitForExistence(timeout: UITestWait.screen))
        let code = app.textFields["buddies.code"]
        reveal(code, in: app)
        code.tap()
        code.typeText("1234-5678-90AB-CDEF")
        let preview = app.buttons["buddies.preview"]
        reveal(preview, in: app)
        preview.tap()
        assertSharingSummary(in: app)
        let send = app.buttons["buddies.sendRequest"]
        reveal(send, in: app)
        capture("buddy-invite")
        send.tap()
        let cancel = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "buddies.cancel.")).firstMatch
        reveal(cancel, in: app)
        cancel.tap()
        XCTAssertTrue(cancel.waitForNonExistence(timeout: UITestWait.screen))
        XCTAssertTrue(invite.waitForExistence(timeout: UITestWait.screen))
    }

    /// The link a friend taps opens on their name and the sharing choices,
    /// with no code to type and nothing sent until Send request.
    func testInviteLinkOpensOnTheReviewAndSendsOnlyWhenConfirmed() {
        let app = launch("buddy-invite", permission: "granted",
                         link: "https://app.tresfort.app/buddy#1234-5678-90AB-CDEF")
        XCTAssertTrue(app.staticTexts["Sam"].waitForExistence(timeout: UITestWait.screen))
        XCTAssertFalse(app.textFields["buddies.code"].exists)
        assertSharingSummary(in: app)
        let send = app.buttons["buddies.sendRequest"]
        reveal(send, in: app)
        capture("buddy-link-review")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "buddies.cancel.")).firstMatch.exists)
        send.tap()
        // The sheet closes on Buddies, where the request now waits.
        XCTAssertTrue(send.waitForNonExistence(timeout: UITestWait.screen))
        reveal(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "buddies.cancel.")).firstMatch, in: app)
    }

    func testUnavailableInviteLinkExplainsItselfAndCloses() {
        let app = launch("buddy-invite", permission: "granted",
                         link: "https://app.tresfort.app/buddy#0000-0000-0000-0000")
        XCTAssertTrue(app.staticTexts["buddies.inviteProblem"].waitForExistence(timeout: UITestWait.screen))
        capture("buddy-link-unavailable")
        app.buttons["Close"].tapWhenReady()
        XCTAssertTrue(app.buttons["buddies.invite"].waitForExistence(timeout: UITestWait.screen))
    }

    func testEndingAMutualPairingRemovesTheCardAndTodayReply() {
        let app = launch("buddy-member", permission: "denied")
        let today = app.descendants(matching: .any)["buddies.today.\(pair)"]
        XCTAssertTrue(today.waitForExistence(timeout: UITestWait.screen))
        app.tabBars.buttons["Buddies"].tap()
        let sharing = app.buttons["buddies.sharing.\(pair)"]
        reveal(sharing, in: app)
        sharing.tap()
        let end = app.buttons["buddies.end.\(pair)"]
        reveal(end, in: app)
        end.tap()
        app.buttons.matching(NSPredicate(format: "label == %@", "End pairing")).firstMatch.tapWhenReady()
        XCTAssertTrue(end.waitForNonExistence(timeout: UITestWait.screen))
        XCTAssertTrue(app.staticTexts["Keep each other going"].waitForExistence(timeout: UITestWait.screen))
        XCTAssertFalse(sharing.exists)
        app.tabBars.buttons["Today"].tap()
        XCTAssertTrue(app.navigationBars["Today"].waitForExistence(timeout: UITestWait.screen))
        XCTAssertFalse(today.exists)
        XCTAssertFalse(app.buttons["buddies.reply.\(nudge).0"].exists)
    }

    func testColdLaunchNotificationReplyReachesToday() {
        let app = launch("buddy-member", permission: "granted", notificationReply: true)
        XCTAssertTrue(app.staticTexts["buddy.notification.result"].waitForExistence(timeout: UITestWait.screen))
        let row = app.descendants(matching: .any)["buddies.today.\(pair)"]
        XCTAssertTrue(row.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "You replied"))
            .firstMatch.waitForExistence(timeout: UITestWait.screen))
        XCTAssertFalse(app.buttons["buddies.reply.\(nudge).0"].exists)
    }

    func testMultipleBuddiesKeepIndependentAsksAndPromoteUnansweredPushes() {
        let app = launch("buddy-member", permission: "granted", inbox: true)
        let lee = "00000000-0000-4000-8000-000000000007"
        let earlier = app.buttons["buddies.reply.00000000-0000-4000-8000-000000000005.1"]
        let repeated = app.buttons["buddies.reply.00000000-0000-4000-8000-000000000008.1"]
        let reply = app.buttons["buddies.reply.\(nudge).0"]
        let ask = app.buttons["buddies.ask.\(pair)"]
        let details = app.buttons["buddies.details.\(pair)"]
        reveal(details, in: app)
        let rows = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'buddies.today.'"))
        XCTAssertEqual(rows.count, 2)
        XCTAssertTrue(app.staticTexts["Sam · 3 pushes"].exists)
        capture("buddy-today-inbox")
        XCTAssertTrue(rows["buddies.today.\(lee)"].buttons["buddies.ask.\(lee)"].exists)
        XCTAssertFalse(earlier.exists)
        XCTAssertFalse(repeated.exists)
        XCTAssertFalse(ask.exists)
        details.tap()
        reveal(ask, in: app)
        XCTAssertTrue(app.staticTexts["See all pushes in Buddies."].exists)
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "tomorrow")).firstMatch.exists)
        capture("buddy-today-details")
        details.tap()
        XCTAssertTrue(ask.waitForNonExistence(timeout: UITestWait.screen))
        details.tap()
        reveal(ask, in: app)
        ask.tap()
        XCTAssertTrue(ask.waitForNonExistence(timeout: UITestWait.screen))
        reveal(reply, in: app)
        reply.tap()
        reveal(repeated, in: app)
        XCTAssertFalse(reply.exists)
        XCTAssertTrue(app.staticTexts["Sam · 2 pushes"].exists)
        repeated.tap()
        reveal(earlier, in: app)
        XCTAssertTrue(app.staticTexts["Yesterday · Want company?"].exists)
        XCTAssertFalse(app.staticTexts["Sam · 2 pushes"].exists)
        earlier.tap()
        XCTAssertTrue(earlier.waitForNonExistence(timeout: UITestWait.screen))
        XCTAssertTrue(rows["buddies.today.\(pair)"].staticTexts["You replied"].exists)
        XCTAssertTrue(rows["buddies.today.\(pair)"].staticTexts["You asked Sam for a push"].exists)
        XCTAssertTrue(rows["buddies.today.\(lee)"].buttons["buddies.ask.\(lee)"].exists)
    }

    func testTodayRepliesAndAskAtLargestTextSize() {
        let app = launch("buddy-member", permission: "granted", largeText: true)
        let reply = app.buttons["buddies.reply.\(nudge).0"]
        UITestScrolling.reveal(reply, in: app, maxAttempts: 8)
        XCTAssertGreaterThanOrEqual(reply.frame.height, 44)
        XCTAssertTrue(app.buttons["buddies.reply.\(nudge).1"].exists)
        capture("buddy-today-large-text")
        reply.tap()
        let ask = app.buttons["buddies.ask.\(pair)"]
        UITestScrolling.reveal(ask, in: app, maxAttempts: 8)
        ask.tap()
        XCTAssertTrue(app.staticTexts["You asked Sam for a push"].waitForExistence(timeout: UITestWait.screen))
    }

    func testReplyAndAskOnToday() {
        let app = launch("buddy-member", permission: "granted")
        let reply = app.buttons["buddies.reply.\(nudge).0"]
        reveal(reply, in: app)
        capture("buddy-today")
        reply.tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "You replied"))
            .firstMatch.waitForExistence(timeout: UITestWait.screen))
        let ask = app.buttons["buddies.ask.\(pair)"].firstMatch
        reveal(ask, in: app)
        ask.tap()
        XCTAssertTrue(ask.waitForNonExistence(timeout: UITestWait.screen))
        app.tabBars.buttons["Buddies"].tap()
        let sharing = app.buttons["buddies.sharing.\(pair)"]
        reveal(sharing, in: app)
        sharing.tap()
        XCTAssertTrue(app.switches["buddies.names"].waitForExistence(timeout: UITestWait.screen))
        capture("buddy-sharing")
    }
}
