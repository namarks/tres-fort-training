import XCTest

final class BuddyJourneyTests: XCTestCase {
    private let pair = "00000000-0000-4000-8000-000000000001"
    private let nudge = "00000000-0000-4000-8000-000000000002"

    private func launch(_ scenario: String, permission: String, notificationReply: Bool = false) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["TRESFORT_UI_FIXTURE"] = scenario
        app.launchEnvironment["TRESFORT_UI_REMINDER_PERMISSION"] = permission
        if notificationReply { app.launchEnvironment["TRESFORT_UI_BUDDY_REPLY"] = "1" }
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
        app.tabBars.buttons["Buddies"].tap()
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

    func testColdLaunchNotificationReplyReachesToday() {
        let app = launch("buddy-member", permission: "granted", notificationReply: true)
        XCTAssertTrue(app.staticTexts["buddy.notification.result"].waitForExistence(timeout: UITestWait.screen))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "You replied"))
            .firstMatch.waitForExistence(timeout: UITestWait.screen))
        XCTAssertFalse(app.buttons["buddies.reply.\(nudge).0"].exists)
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
